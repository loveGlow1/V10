#!/usr/bin/env python3
"""Makes N options of frame C or D with Qwen-Image-Edit-2511 (diffusers QwenImageEditPlusPipeline).

Usage (from the qwen venv):  frame_edit.py --id c|d --n 4 --mode single|twopass
Reads prompts.json and the reference images in order, writes options/frame_<id>_<k>.png.
"""
import argparse
import json
import os
import time
from pathlib import Path

import torch
from diffusers import QwenImageEditPlusPipeline
from PIL import Image

W = Path(os.environ["DR_WORK"])
WIDTH, HEIGHT = 864, 1536  # exactly 9:16, multiples of 16
NEG = " "

# Two-pass for frame C, if four references confuse the model (the brief's fallback):
# pass 1 the scene, car and body (no face), pass 2 only the face.
PASS1 = (
    "Create a vertical 9:16 photorealistic handheld iPhone shot.\n"
    "Image 1 is his exact outfit: dark brown hood and scarf, sand-colored top, layered leather belts, ragged mustard-yellow waist cloth, tan shorts, black wristbands, white socks, worn brown boots.\n"
    "Image 2 is the exact car, with the hood, driver door and rear body all open.\n"
    "Image 3 is only for the location, sky and light.\n\n"
    "A man stands in the center foreground, in front of the car, facing the camera in a boxing guard: both bare fists up near his chin, knees slightly bent, one foot forward, intense stare. Hood up. One long brown braid hangs from the hood over the front of his chest. A thin flexible black breathing tube runs under his nose, not glasses. Short curly dark beard. Full body visible, including his boots.\n\n"
    "The gold car is a few steps behind him, seen from the front three-quarter: its nose and raised hood to the left of him, the upright door just behind him, the rear wheel, lifted rear body and gold wing to the right. Only one car and one person in the scene.\n\n"
    "Gray asphalt, flat desert dunes, pale blue sky with light golden clouds filling the top third, warm low sun. Natural phone photo, everything in focus. No text, no logos, no license plate."
)
# Pull the camera back on a chosen frame C so the WHOLE car is inside the frame (the owner asked for the car to show full).
WIDE = (
    "Edit image 1: pull the camera back so the shot is wider. The entire gold car (image 2 shows its exact design) must be completely inside the frame: "
    "the nose and the raised hood, the upright door, both wheels, the lifted rear body and the gold wing at the top. Nothing of the car may be cut off by any edge of the picture. "
    "The man from image 1 stays in the center foreground in the same boxing guard, hood up, the same outfit, the same face (image 3 is his exact face), now smaller in the frame, "
    "full body visible including his boots, with open space around him. The car stands a few steps behind him, seen from the front three-quarter, only one car and one person. "
    "Keep the desert: gray asphalt, flat dunes, pale blue sky with light golden clouds, warm low sun. Natural phone photo, everything in focus. No text, no logos, no license plate."
)
# Frame D came out with one car; the story needs a second, closed gold car beside the first (the clip reveals it).
ADDCAR = (
    "Edit image 1. Keep the man (seen from behind, both fists raised, the braid down his back, his outfit) and the open gold car exactly as they are. "
    "Pull the camera back slightly and add a SECOND gold car parked beside the first, on the left: it is the car in image 2 (the \"16\" grille), seen from the front, fully closed, "
    "facing the camera, headlights off, the same gold paint as the first car. The open gold car from image 3 stays on the right with its hood and rear body raised. "
    "Both cars are completely inside the frame, nothing cropped, and they do not merge or share parts. Bright, high-key daylight, a highly luxurious high-end commercial look. "
    "Gray asphalt, flat desert dunes, pale blue sky with light golden clouds. Natural phone photo, blank license plates, no text."
)
PASS2 = (
    "Edit image 1. Keep everything exactly as it is: the pose, the outfit, the car, the background and the light. "
    "Change only the man's face so that it is clearly the exact face in image 2: short curly dark hair with shaved, faded sides, straight heavy brows, broad nose, full lips, thick rounded dark beard, small hoop earrings. "
    "Keep the hood up and the breathing tube under his nose."
)


def load(rel):
    return Image.open(W / rel).convert("RGB")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--id", required=True, choices=["c", "d"])
    ap.add_argument("--n", type=int, default=4)
    ap.add_argument("--mode", default="single", choices=["single", "twopass", "wide", "addcar"])
    ap.add_argument("--steps", type=int, default=40)
    ap.add_argument("--start", type=int, default=1, help="number of the first option (so new options do not overwrite old ones)")
    a = ap.parse_args()

    spec = next(x for x in json.loads((W / "prompts.json").read_text())["images"] if x["id"] == f"frame_{a.id}")
    refs = spec["references_in_order"]
    missing = [r for r in refs if not (W / r).is_file()]
    if missing:
        raise SystemExit(f"missing reference images: {missing}")
    print(f"[frame_{a.id}] loading Qwen-Image-Edit-2511 ...", flush=True)
    t0 = time.time()
    pipe = QwenImageEditPlusPipeline.from_pretrained(str(Path.home() / "models/qwen-edit"), torch_dtype=torch.bfloat16)
    if os.environ.get("DR_OFFLOAD") == "1":
        pipe.enable_model_cpu_offload()
    else:
        pipe.to("cuda")
    pipe.set_progress_bar_config(disable=True)
    print(f"[frame_{a.id}] loaded in {time.time() - t0:.0f}s", flush=True)
    (W / "options").mkdir(exist_ok=True)

    def run(images, prompt, seed):
        with torch.inference_mode():
            out = pipe(image=images, prompt=prompt, generator=torch.manual_seed(seed), true_cfg_scale=4.0,
                       negative_prompt=NEG, num_inference_steps=a.steps, guidance_scale=1.0, num_images_per_prompt=1,
                       width=WIDTH, height=HEIGHT)
        return out.images[0]

    for k in range(a.start, a.start + a.n):
        t = time.time()
        seed = 1000 + k
        if a.id == "d" and a.mode == "addcar":
            img = run([load("images/frame_d.png"), load("refs/chiron_3_three_quarter.jpg"), load("images/gold_car_open.jpg")], ADDCAR, seed)
        elif a.id == "c" and a.mode == "wide":
            img = run([load("images/frame_c.png"), load("images/gold_car_open.jpg"), load("refs/desert_5_face_front.jpg")], WIDE, seed)
        elif a.id == "c" and a.mode == "twopass":
            face, outfit, car, loc = (load(r) for r in refs)
            first = run([outfit, car, loc], PASS1, seed)
            img = run([first, face], PASS2, seed)
        else:
            img = run([load(r) for r in refs], spec["prompt"], seed)
        path = W / "options" / f"frame_{a.id}_{k}.png"
        img.save(path)
        print(f"[frame_{a.id}] option {k} saved ({time.time() - t:.0f}s, seed {seed})", flush=True)
    print(f"[frame_{a.id}] done", flush=True)


if __name__ == "__main__":
    main()
