#!/usr/bin/env python3
"""Champagne reel: makes options of start frames with Qwen-Image-Edit-2511 from the character/location/tray references.

Reads (all data, uploaded):  refs/ch_shots.json  (frames: id -> prompt + reference names)
                             refs/ch_job.json    {"frames": {"ids": ["1s", ...], "n": 2, "start": 1}}
                             refs/ch_picks.json  {"ballroom": "ballroom2_1"}  -> use that option instead of the original reference
Writes options/ch_<id>_<k>.png (864x1536, 9:16).
"""
import json
import os
import time
from pathlib import Path

import torch
from diffusers import QwenImageEditPlusPipeline
from PIL import Image

W = Path(os.environ["DR_WORK"])
WIDTH, HEIGHT = 864, 1536
job = json.loads((W / "refs/ch_job.json").read_text())["frames"]
spec = json.loads((W / "refs/ch_shots.json").read_text())["frames"]
picks = json.loads((W / "refs/ch_picks.json").read_text()) if (W / "refs/ch_picks.json").exists() else {}


def ref_path(name):
    if name in picks:
        return W / "options" / f"ch_{picks[name]}.png"
    return W / "refs" / f"ch_{name}.png"


def load(p):
    im = Image.open(p).convert("RGB")
    return im


t0 = time.time()
print("[ch_frames] loading Qwen-Image-Edit-2511 ...", flush=True)
pipe = QwenImageEditPlusPipeline.from_pretrained(str(Path.home() / "models/qwen-edit"), torch_dtype=torch.bfloat16)
pipe.to("cuda")
pipe.set_progress_bar_config(disable=True)
print(f"[ch_frames] loaded in {time.time() - t0:.0f}s", flush=True)
(W / "options").mkdir(exist_ok=True)
def gen(imgs, prompt, seed):
    with torch.inference_mode():
        out = pipe(image=imgs, prompt=prompt, generator=torch.manual_seed(seed), true_cfg_scale=4.0, negative_prompt=" ",
                   num_inference_steps=40, guidance_scale=1.0, num_images_per_prompt=1, width=WIDTH, height=HEIGHT)
    return out.images[0]


def chain(fid, s, k, seed):
    """Builds a frame in passes: each step edits the previous picture (image 1) and may bring in reference sheets (images 2..)."""
    cur = None
    for i, st in enumerate(s["steps"]):
        base = st.get("base", "prev")
        first = cur if (base == "prev" and cur is not None) else load(ref_path(base))
        imgs = [first] + [load(ref_path(n)) for n in st.get("add", [])]
        t = time.time()
        cur = gen(imgs, st["prompt"], seed + i)
        cur.save(W / "options" / f"ch_{fid}_{k}_step{i + 1}.png")
        print(f"[ch_frames] {fid} option {k} step {i + 1}/{len(s['steps'])} ({time.time() - t:.0f}s)", flush=True)
    return cur


for fid in job["ids"]:
    s = spec[fid]
    if "steps" in s:
        for k in range(job.get("start", 1), job.get("start", 1) + job.get("n", 1)):
            img = chain(fid, s, k, 2000 + 17 * k)
            img.save(W / "options" / f"ch_{fid}_{k}.png")
            print(f"[ch_frames] {fid} option {k} saved (chain)", flush=True)
        continue
    imgs = []
    order = []
    for r in s["refs"]:
        p = ref_path(r)
        if not p.is_file():
            raise SystemExit(f"missing reference {p}")
        imgs.append(load(p))
        order.append(r)
    # Qwen reads the prompt against the images by number: say which is which.
    legend = " ".join(f"Image {i + 1} is the {n}." for i, n in enumerate(order))
    prompt = (legend + "\n\n" + s["prompt"]) if len(order) > 1 or fid != "ballroom2" else s["prompt"]
    for k in range(job.get("start", 1), job.get("start", 1) + job.get("n", 2)):
        t = time.time()
        seed = 2000 + 17 * k
        with torch.inference_mode():
            out = pipe(image=imgs, prompt=prompt, generator=torch.manual_seed(seed), true_cfg_scale=4.0, negative_prompt=" ",
                       num_inference_steps=40, guidance_scale=1.0, num_images_per_prompt=1, width=WIDTH, height=HEIGHT)
        path = W / "options" / f"ch_{fid}_{k}.png"
        out.images[0].save(path)
        print(f"[ch_frames] {fid} option {k} saved ({time.time() - t:.0f}s, seed {seed}, refs {order})", flush=True)
print("[ch_frames] done", flush=True)
