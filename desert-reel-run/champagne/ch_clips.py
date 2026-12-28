#!/usr/bin/env python3
"""Champagne reel: LTX-2.5 clips from the chosen start frames.

refs/ch_job.json  {"clips": {"ids": ["1","2"], "seed": 1, "res": "final"|"draft"}}
refs/ch_picks.json {"1s": "1s_2", "1e": "1e_1", ...}  chosen option per frame
Writes clips/ch_<n>_s<seed>.mp4 and keeps clips/ch_<n>.mp4 as the newest take.
"""
import json
import os
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

W = Path(os.environ["DR_WORK"])
HOME = Path.home()
LTX = HOME / "LTX-2"
M = HOME / "models/ltx-2.5"
job = json.loads((W / "refs/ch_job.json").read_text())["clips"]
shots = {str(s["n"]): s for s in json.loads((W / "refs/ch_shots.json").read_text())["shots"]}
picks = json.loads((W / "refs/ch_picks.json").read_text())
flags = shlex.split((W / ".state/ltx_flags").read_text()) if (W / ".state/ltx_flags").exists() else []
width, height = (576, 1024) if job.get("res") == "draft" else (1088, 1920)
seed = int(job.get("seed", 1))
(W / "clips").mkdir(exist_ok=True)
for cid in job["ids"]:
    s = shots[cid]
    seconds = int(job.get("seconds", {}).get(cid, s["seconds"]))
    frames = seconds * 24 + 1
    start = W / "options" / f"ch_{picks[cid + 's']}.png"
    out = W / "clips" / f"ch_{cid}_s{seed}.mp4"
    cmd = [str(LTX / ".venv/bin/python"), "-m", "ltx_pipelines.distilled",
           "--transformer-path", str(M / "diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors"),
           "--text-encoder-path", str(M / "text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors"),
           "--video-vae-path", str(M / "vae/ltx-2.5-video-vae-bf16.safetensors"),
           "--audio-vae-path", str(M / "vae/ltx-2.5-audio-vae-bf16.safetensors"),
           "--spatial-upsampler-path", str(M / "latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors"),
           "--height", str(height), "--width", str(width), "--num-frames", str(frames), "--frame-rate", "24",
           "--image", str(start), "0", "1.0"]
    if s.get("end"):
        cmd += ["--image", str(W / "options" / f"ch_{picks[cid + 'e']}.png"), str(frames - 1), "1.0", "guide"]
    cmd += ["--prompt", s["motion"], "--seed", str(seed), "--output-path", str(out)] + flags
    print(f"[ch_clips] shot {cid} seed {seed}: {width}x{height}, {frames} frames", flush=True)
    t = time.time()
    r = subprocess.run(cmd, cwd=str(LTX))
    if r.returncode != 0 or not out.is_file():
        print(f"[ch_clips] shot {cid} FAILED (exit {r.returncode})", flush=True)
        sys.exit(r.returncode or 5)
    shutil.copy(out, W / "clips" / f"ch_{cid}.mp4")
    print(f"[ch_clips] shot {cid} seed {seed} done in {time.time() - t:.0f}s -> clips/ch_{cid}_s{seed}.mp4", flush=True)
print("[ch_clips] all done", flush=True)
