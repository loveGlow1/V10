#!/usr/bin/env python3
"""Control server for the desert-reel run: one small HTTP API on the GPU instance (stdlib only).

It is not a shell. It can only: report status and logs, serve the finished files, take uploads of
images and JSON, record a choice, and start one of a FIXED list of stages (stages/*.sh, which come
from the repository checkout, never from an upload). Every call needs the run's token.
"""
from __future__ import annotations

import hmac
import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

W = Path(os.environ.get("DR_WORK", Path.home() / "desert-reel")).resolve()
SRC = Path(__file__).resolve().parent
STATE = W / ".state"
TOKEN = (STATE / "token").read_text().strip()
STAGES = ("setup", "update", "frame_c", "frame_d", "draft", "final", "assemble")
READ_DIRS = ("images", "refs", "clips", "out", "logs", "options")
UP_DIRS = ("images", "refs")
UP_TOP = ("prompts.json", "CLAUDE.md")
UP_EXT = {".jpg", ".jpeg", ".png", ".json", ".md", ".txt"}
MAX_UPLOAD = 40 * 1024 * 1024
SAFE_FLAGS = re.compile(r"^[-A-Za-z0-9_= .:/]{0,200}$")  # no ; | & $ ` quotes or newlines
SAFE_TRIM = re.compile(r"^\d+(\.\d+)?:\d+(\.\d+)?$")
RUN = {"proc": None, "name": None, "started": None}
LOCK = threading.Lock()


def inside(rel: str, dirs: tuple) -> Path | None:
    if not rel or rel.startswith("/") or ".." in Path(rel).parts:
        return None
    p = (W / rel).resolve()
    if W not in p.parents:
        return None
    return p if p.relative_to(W).parts[0] in dirs else None


def running() -> bool:
    return RUN["proc"] is not None and RUN["proc"].poll() is None


def tail(path: Path, n: int = 40) -> list:
    try:
        data = path.read_bytes()[-12000:].decode("utf8", "replace").splitlines()
        return data[-n:]
    except OSError:
        return []


def listing() -> dict:
    out = {}
    for d in READ_DIRS:
        base = W / d
        if base.is_dir():
            out[d] = {str(p.relative_to(base)): p.stat().st_size for p in sorted(base.rglob("*")) if p.is_file()}
    return out


def sh(cmd: list) -> str:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=10).stdout.strip()
    except Exception:
        return ""


def start(name: str):
    log = W / "logs" / f"{name}.log"
    exitf = STATE / f"{name}.exit"
    exitf.unlink(missing_ok=True)
    env = dict(os.environ, DR_WORK=str(W), DR_SRC=str(SRC))
    fh = open(log, "ab", buffering=0)
    fh.write(f"\n===== {name} started {time.strftime('%H:%M:%S')} UTC =====\n".encode())
    proc = subprocess.Popen(["bash", str(SRC / "stages" / f"{name}.sh")], cwd=str(W), env=env, stdout=fh, stderr=subprocess.STDOUT, start_new_session=True)
    RUN.update(proc=proc, name=name, started=time.time())

    def waiter():
        code = proc.wait()
        exitf.write_text(str(code))
        fh.write(f"\n===== {name} finished, exit {code} =====\n".encode())

    threading.Thread(target=waiter, daemon=True).start()


class H(BaseHTTPRequestHandler):
    server_version = "dr/1"

    def log_message(self, *a):  # quiet
        pass

    def send_json(self, code: int, obj) -> None:
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authed(self, q: dict) -> bool:
        sent = self.headers.get("Authorization", "").removeprefix("Bearer ").strip() or (q.get("t") or [""])[0]
        return bool(sent) and hmac.compare_digest(sent, TOKEN)

    def route(self, method: str):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        path = unquote(u.path)
        if path == "/health":
            return self.send_json(200, {"ok": True})
        if not self.authed(q):
            return self.send_json(401, {"error": "token"})
        try:
            return getattr(self, f"do_{method}_")(path, q)
        except Exception as e:  # never take the server down
            return self.send_json(500, {"error": str(e)[:300]})

    def do_GET(self):
        self.route("GET")

    def do_PUT(self):
        self.route("PUT")

    def do_POST(self):
        self.route("POST")

    # ── reads ─────────────────────────────────────────────
    def do_GET_(self, path, q):
        if path == "/status":
            name = RUN["name"]
            last = {s: (STATE / f"{s}.exit").read_text() for s in STAGES if (STATE / f"{s}.exit").exists()}
            return self.send_json(200, {
                "running": running(), "stage": name, "elapsed": round(time.time() - RUN["started"]) if running() else None,
                "exit_codes": last, "log": tail(W / "logs" / f"{name}.log") if name else [],
                "gpu": sh(["nvidia-smi", "--query-gpu=name,memory.used,memory.total,utilization.gpu", "--format=csv,noheader"]),
                "disk": sh(["df", "-h", str(Path.home())]).splitlines()[-1:],
                "files": listing(), "now": time.strftime("%H:%M:%S"),
            })
        if path.startswith("/log/"):
            n = path[5:]
            return self.send_json(200, {"log": tail(W / "logs" / f"{n}.log", 200)}) if re.fullmatch(r"[a-z_]+", n) else self.send_json(400, {"error": "name"})
        if path.startswith("/file/"):
            p = inside(path[6:], READ_DIRS)
            if not p or not p.is_file():
                return self.send_json(404, {"error": "no such file"})
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(p.stat().st_size))
            self.end_headers()
            with open(p, "rb") as f:
                shutil.copyfileobj(f, self.wfile, 1 << 20)
            return
        return self.send_json(404, {"error": "route"})

    # ── uploads: data only (images, json, text); never a script ──
    def do_PUT_(self, path, q):
        if not path.startswith("/upload/"):
            return self.send_json(404, {"error": "route"})
        rel = path[8:]
        p = inside(rel, UP_DIRS) if "/" in rel else ((W / rel) if rel in UP_TOP else None)
        if not p or p.suffix.lower() not in UP_EXT:
            return self.send_json(400, {"error": "not an allowed upload path or type"})
        n = int(self.headers.get("Content-Length", "0"))
        if n <= 0 or n > MAX_UPLOAD:
            return self.send_json(400, {"error": "size"})
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(p.suffix + ".part")
        with open(tmp, "wb") as f:
            left = n
            while left:
                chunk = self.rfile.read(min(1 << 20, left))
                if not chunk:
                    break
                f.write(chunk)
                left -= len(chunk)
        tmp.replace(p)
        return self.send_json(200, {"saved": rel, "bytes": n})

    # ── actions ───────────────────────────────────────────
    def do_POST_(self, path, q):
        parts = [x for x in path.split("/") if x]
        with LOCK:
            if parts[:1] == ["stage"] and len(parts) == 2:
                if parts[1] not in STAGES:
                    return self.send_json(400, {"error": "unknown stage", "stages": STAGES})
                if running():
                    return self.send_json(409, {"error": f"{RUN['name']} is still running"})
                start(parts[1])
                return self.send_json(200, {"started": parts[1]})
            if parts == ["stop"]:
                if running():
                    os.killpg(RUN["proc"].pid, signal.SIGTERM)
                return self.send_json(200, {"stopped": RUN["name"]})
            if parts[:1] == ["choose"] and len(parts) == 3 and parts[1] in ("c", "d") and parts[2].isdigit():
                src = W / "options" / f"frame_{parts[1]}_{parts[2]}.png"
                if not src.is_file():
                    return self.send_json(404, {"error": "no such option"})
                shutil.copyfile(src, W / "images" / f"frame_{parts[1]}.png")
                return self.send_json(200, {"chosen": src.name})
            if parts[:1] == ["seed"] and len(parts) == 3 and parts[1] in ("a", "b", "cd") and parts[2].isdigit():
                f = STATE / "seeds.json"
                d = json.loads(f.read_text()) if f.exists() else {}
                d[parts[1]] = int(parts[2])
                f.write_text(json.dumps(d))
                return self.send_json(200, d)
            if parts == ["flags"]:
                v = (q.get("v") or [""])[0]
                if not SAFE_FLAGS.match(v):
                    return self.send_json(400, {"error": "flags may only use letters, digits and - _ = . : /"})
                (STATE / "ltx_flags").write_text(v)
                return self.send_json(200, {"ltx_flags": v})
            if parts == ["mode"]:
                v = (q.get("v") or [""])[0]
                if v not in ("single", "twopass"):
                    return self.send_json(400, {"error": "single|twopass"})
                (STATE / "c_mode").write_text(v)
                return self.send_json(200, {"c_mode": v})
            if parts == ["trim"]:
                keep = {k: (q.get(k) or [""])[0] for k in ("A", "B", "CD")}
                if any(v and not SAFE_TRIM.match(v) for v in keep.values()):
                    return self.send_json(400, {"error": "use start:length, e.g. 1:4"})
                (STATE / "trim.env").write_text("".join(f"export {k}={v}\n" for k, v in keep.items() if v))
                return self.send_json(200, keep)
        return self.send_json(404, {"error": "route"})


if __name__ == "__main__":
    port = int(os.environ.get("DR_PORT", "8000"))
    print(f"desert-reel control server on :{port}, work dir {W}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", port), H).serve_forever()
