#!/usr/bin/env python3
"""Makes the LTX-2.5 clips with its own pipelines package, one after another.

  make_clips.py --kind draft --seeds 1,2,3 --only b,a,cd     drafts at 576x1024 into clips/drafts/
  make_clips.py --kind final --only a,b,cd                    finals at 1088x1920 into clips/ (seeds from .state/seeds.json)

Two-stage generation: height and width are the FINAL size (half is generated, then upscaled x2) and
must be multiples of 64 -- which is why the draft is 576x1024 (exactly 9:16), not 544x960.
Frames are 24 fps, 8*k+1: 3 s = 73, 6 s = 145, 7 s = 169. The first frame is pinned at index 0 and the
last at index N-1 with the `guide` binding (the card's own example).
"""
import argparse
import json
import os
import shlex
import subprocess
import sys
import time
from pathlib import Path

W = Path(os.environ["DR_WORK"])
HOME = Path.home()
LTX = HOME / "LTX-2"
M = HOME / "models/ltx-2.5"
SIZES = {"draft": (576, 1024), "final": (1088, 1920)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--kind", required=True, choices=["draft", "final"])
    ap.add_argument("--seeds", default="1")
    ap.add_argument("--only", default="a,b,cd")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--force", action="store_true", help="make a clip again even if its file exists; the old file is kept as clip_x_prev_<n>.mp4")
    a = ap.parse_args()

    spec = {c["id"].removeprefix("clip_"): c for c in json.loads((W / "prompts.json").read_text())["clips"]}
    flags = shlex.split((W / ".state/ltx_flags").read_text()) if (W / ".state/ltx_flags").exists() else []
    chosen = json.loads((W / ".state/seeds.json").read_text()) if (W / ".state/seeds.json").exists() else {}
    width, height = SIZES[a.kind]
    for cid in [x for x in a.only.split(",") if x]:
        c = spec[cid]
        frames = int(c["seconds"]) * 24 + 1
        seeds = [int(s) for s in a.seeds.split(",")] if a.kind == "draft" else [int(chosen.get(cid, 1))]
        for seed in seeds:
            out = W / ("clips/drafts" if a.kind == "draft" else "clips") / (f"clip_{cid}_s{seed}.mp4" if a.kind == "draft" else Path(c["output"]).name)
            out.parent.mkdir(parents=True, exist_ok=True)
            if a.force and out.is_file():
                n = 1
                while (out.parent / f"{out.stem}_prev_{n}.mp4").exists():
                    n += 1
                out.rename(out.parent / f"{out.stem}_prev_{n}.mp4")
            cmd = [str(LTX / ".venv/bin/python"), "-m", "ltx_pipelines.distilled",
                   "--transformer-path", str(M / "diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors"),
                   "--text-encoder-path", str(M / "text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors"),
                   "--video-vae-path", str(M / "vae/ltx-2.5-video-vae-bf16.safetensors"),
                   "--audio-vae-path", str(M / "vae/ltx-2.5-audio-vae-bf16.safetensors"),
                   "--spatial-upsampler-path", str(M / "latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors"),
                   "--height", str(height), "--width", str(width), "--num-frames", str(frames), "--frame-rate", "24",
                   "--image", str(W / c["start"]), "0", "1.0"]
            if c.get("end"):
                cmd += ["--image", str(W / c["end"]), str(frames - 1), "1.0", "guide"]
            cmd += ["--prompt", c["prompt"], "--seed", str(seed), "--output-path", str(out)] + flags
            print(f"[{a.kind}] clip_{cid} seed {seed}: {width}x{height}, {frames} frames -> {out.relative_to(W)}", flush=True)
            if a.dry_run:
                print("   ", " ".join(shlex.quote(x) for x in cmd[:12]), "...", flush=True)
                continue
            t = time.time()
            r = subprocess.run(cmd, cwd=str(LTX))
            if r.returncode != 0 or not out.is_file():
                print(f"[{a.kind}] clip_{cid} seed {seed} FAILED (exit {r.returncode}) after {time.time() - t:.0f}s", flush=True)
                sys.exit(r.returncode or 5)
            print(f"[{a.kind}] clip_{cid} seed {seed} done in {time.time() - t:.0f}s ({out.stat().st_size // 1024} KB)", flush=True)
    print(f"[{a.kind}] all done", flush=True)


if __name__ == "__main__":
    main()
