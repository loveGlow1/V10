#!/usr/bin/env python3
"""Dewlo demo: Wan 2.2 S2V-14B makes the talking shot from an approved still plus the voice file.
refs/dw_job.json: {"s2v": {"shot": 1, "voice": "af_heart", "res": "test"|"final", "seed": 1}}
Writes clips/dw_shot<n>_<res>.mp4 (16 fps)."""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

W = Path(os.environ["DR_WORK"])


def patch_attention():
    """This GPU has no flash-attn build: make Wan's flash_attention() use PyTorch's built-in attention instead (same maths, no padding mask for batch 1)."""
    f = Path.home() / "Wan2.2/wan/modules/attention.py"
    s = f.read_text()
    if "DW_SDPA_FALLBACK" in s:
        return
    marker = "    half_dtypes = (torch.float16, torch.bfloat16)\n    assert dtype in half_dtypes\n"
    assert s.count(marker) == 1, "attention.py changed upstream"
    fallback = (
        "    # DW_SDPA_FALLBACK\n"
        "    if not (FLASH_ATTN_2_AVAILABLE or FLASH_ATTN_3_AVAILABLE):\n"
        "        _q, _k, _v = (x.transpose(1, 2).to(dtype) for x in (q, k, v))\n"
        "        _o = torch.nn.functional.scaled_dot_product_attention(_q, _k, _v, attn_mask=None, is_causal=causal, dropout_p=dropout_p, scale=softmax_scale)\n"
        "        return _o.transpose(1, 2).contiguous().type(q.dtype)\n"
    )
    f.write_text(s.replace(marker, fallback + marker))
    print("[dw_s2v] patched Wan attention to use PyTorch attention", flush=True)


HOME = Path.home()
job = json.loads((W / "refs/dw_job.json").read_text())["s2v"]
res = job.get("res", "test")
size = "480*832" if res == "test" else "720*1280"
ACTION = {
    1: "She leans toward the camera and touches her cheek with her fingertips while she speaks.",
    2: "She holds up the pale green pump bottle beside her face with one hand and dabs a dot of cream on her cheek with the other while she speaks.",
    3: "She smiles warmly with the pale green pump bottle held beside her face while she speaks.",
}
CHAR = ("A 27-year-old Ghanaian woman with deep brown skin, short natural coily hair, small gold hoop earrings and a plain cream t-shirt, in a bright white-tiled bathroom. "
        "Photorealistic, shot on a phone front camera, natural window light, real skin texture, casual UGC look, waist-up, vertical 9:16. ")
def run(n):
    prompt = CHAR + ACTION[n] + " Natural small head movements and expressions, mouth in sync with the speech. Her face, hands and the bottle stay stable and undistorted."
    img = next((W / "refs" / f"dw_shot{n}{e}" for e in (".png", ".jpg", ".jpeg") if (W / "refs" / f"dw_shot{n}{e}").is_file()), None)
    audio = W / "out/dewlo/voice" / f"{job['voice']}_shot{n}.wav"
    if img is None or not audio.is_file():
        sys.exit(f"missing input: image={img} audio={audio}")
    out = W / "clips" / f"dw_shot{n}_{res}.mp4"
    (W / "clips").mkdir(exist_ok=True)
    cmd = [str(HOME / "venvs/wan/bin/python"), "generate.py", "--task", "s2v-14B", "--size", size, "--ckpt_dir", str(HOME / "models/wan-s2v"),
           "--offload_model", "True", "--convert_model_dtype", "--prompt", prompt, "--image", str(img), "--audio", str(audio),
           "--base_seed", str(job.get("seed", 1)), "--save_file", str(out)]
    if job.get("num_clip"):
        cmd += ["--num_clip", str(job["num_clip"])]
    patch_attention()
    print(f"[dw_s2v] shot {n} {res} {size} voice {job['voice']}", flush=True)
    t = time.time()
    r = subprocess.run(cmd, cwd=str(HOME / "Wan2.2"))
    if r.returncode != 0 or not out.is_file():
        print(f"[dw_s2v] FAILED exit {r.returncode}", flush=True)
        sys.exit(r.returncode or 5)
    print(f"[dw_s2v] done in {time.time() - t:.0f}s -> {out.name}", flush=True)


for _n in ([int(job["shot"])] if "shot" in job else [int(x) for x in job["shots"]]):
    run(_n)
