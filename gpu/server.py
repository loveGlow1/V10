"""QuickStark GPU engine: open-source video and image models on one GPU box.

Runs on the Brev H200 (see gpu/README.md). The app talks to it with a bearer
token (GPU_ENGINE_TOKEN) and it answers in the same shapes as the hosted
engines, so the clip router and the flier art chain treat it like any other:

  GET  /health                 what is installed, and the queue
  POST /v1/video               queue a clip     -> {"id"}
  GET  /v1/jobs/{id}           where it is      -> {"status": running|done|failed, "path"?, "error"?}
  POST /v1/image               pictures, synchronous -> {"images": [base64 PNG, ...]}
  POST /v1/speech              a voice line -> MP3 bytes (Kokoro, on the CPU)
  POST /v1/lipsync             lip sync a clip to its voice line -> {"id"}   (Wan 2.2 S2V, else LatentSync)
  POST /v1/music               an instrumental score             -> {"id"}   (ACE-Step)
  GET  /files/{name}           a finished clip (unguessable name, no token)

Video models (all open weights, diffusers):
  wan       Wan 2.2 A14B: text-to-video, and image-to-video from a first frame. 720p, 16 fps.
  hunyuan   HunyuanVideo 1.5 (8.3B): text-to-video. 720p, 24 fps.
  ltx       LTX-Video: fast text- and image-to-video. ~720p, 24 fps.
Image models:
  qwen      Qwen-Image (20B): posters, layouts, and the best open lettering.
  flux      kept as a name for the app's fast tier: Qwen-Image at fewer steps
            (FLUX.1-schnell was dropped to make room on a 500 GB disk).
Sound (each in its own Python environment under ~/qs-gpu/envs, run per job;
installed by gpu/setup-audio.sh):
  s2v         Wan 2.2 S2V (via a local ComfyUI, gpu/setup-s2v.sh): the whole talking shot,
              face and body moving with the line. Preferred for lip sync when installed.
  latentsync  LatentSync 1.6: lip sync a clip to a voice line, 512px faces (the fallback).
  acestep     ACE-Step v1 3.5B: instrumental music up to 4 minutes.
Voice:
  kokoro    Kokoro-82M: voice-overs in English, Spanish, French, Portuguese and
            Hindi. Runs on the GPU beside the video model (it is tiny) and
            outside the GPU lock, so a voice line never waits behind a clip.

Idle stop: with BREV_API_KEY in qs-gpu.env, the box stops itself through
Brev after GPU_IDLE_STOP_MINUTES (default 120) with no job and no call from the
app, so the GPU is billed only while it is used. The app wakes it again
(lib/gpu-engine.ts wakeGpu). /health does not count as use: a board polling
it never keeps the box awake.

One GPU, one job at a time. Pipelines not in use are parked in CPU memory so a
switch takes seconds, not a reload from disk.
"""

from __future__ import annotations

import base64
import gc
import hmac
import io
import json
import logging
import os
import queue
import threading
import time
import traceback
import urllib.request
import uuid
from collections import OrderedDict
from pathlib import Path
from typing import Literal, Optional

# Let PyTorch grow and reuse GPU memory in segments, so a fragmented GPU still
# fits the next allocation. Set before torch touches CUDA.
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

import torch
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

log = logging.getLogger("qs-gpu")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

TOKEN = os.environ.get("GPU_ENGINE_TOKEN", "")
OUT = Path(os.environ.get("GPU_OUT_DIR", str(Path.home() / "qs-gpu-out")))
OUT.mkdir(parents=True, exist_ok=True)
# Pipelines kept parked in CPU RAM besides the one on the GPU.
PARKED = int(os.environ.get("GPU_PARKED_MODELS", "2"))
# Finished clips are deleted after this many hours (the app copies them into its own storage).
KEEP_HOURS = float(os.environ.get("GPU_KEEP_HOURS", "48"))

NEGATIVE = (
    "blurry, low quality, distorted face, warped hands, extra fingers, deformed, jpeg artifacts, "
    "text, watermark, logo, subtitles, static frame, worst quality"
)

# Width x height per aspect. Wan and Hunyuan want multiples of 16, LTX of 32.
SIZES = {
    "wan": {"16:9": (1280, 720), "9:16": (720, 1280), "1:1": (960, 960), "4:5": (832, 1040)},
    "hunyuan": {"16:9": (1280, 720), "9:16": (720, 1280), "1:1": (960, 960), "4:5": (832, 1040)},
    "ltx": {"16:9": (1280, 704), "9:16": (704, 1280), "1:1": (960, 960), "4:5": (768, 960)},
}
FPS = {"wan": 16, "hunyuan": 24, "ltx": 24}

# Wan renders at 480p by default: with the 4-step LoRA a clip takes well under
# a minute, and the app's cut scales it up. GPU_WAN_RES=720 for full 720p.
if os.environ.get("GPU_HUNYUAN_RES", "480") != "720":
    SIZES["hunyuan"] = {"16:9": (848, 480), "9:16": (480, 848), "1:1": (640, 640), "4:5": (576, 720)}
if os.environ.get("GPU_WAN_RES", "480") != "720":
    SIZES["wan"] = {"16:9": (832, 480), "9:16": (480, 832), "1:1": (624, 624), "4:5": (544, 672)}


def frames_for(model: str, seconds: float) -> int:
    fps = FPS[model]
    if model == "wan":  # 4k+1, trained at 81
        n = max(33, min(81, int(round(seconds * fps))))
        return min(81, -(-(n - 1) // 4) * 4 + 1)
    if model == "hunyuan":  # 4k+1, up to 129
        n = max(33, min(129, int(round(seconds * fps))))
        return min(129, -(-(n - 1) // 4) * 4 + 1)
    n = max(41, min(257, int(round(seconds * fps))))  # ltx: 8k+1
    return min(257, -(-(n - 1) // 8) * 8 + 1)


# ── Pipelines ─────────────────────────────────────────────────────────────


HUNYUAN_REPO = "hunyuanvideo-community/HunyuanVideo-1.5-Diffusers-720p_t2v"


# Wan 2.2 Lightning (lightx2v, Apache-2.0): a step-distilled LoRA for each
# expert, so a clip takes 4 steps without CFG instead of 40 with it — minutes
# become about a tenth. GPU_WAN_FAST=0 keeps the full 40-step render.
LIGHTNING = {
    "wan": "Wan2.2-T2V-A14B-4steps-lora-250928",
    "wan-i2v": "Wan2.2-I2V-A14B-4steps-lora-rank64-Seko-V1",
}


def _lightning(pipe, name: str) -> bool:
    if os.environ.get("GPU_WAN_FAST", "1") == "0":
        return False
    folder = LIGHTNING[name]
    try:
        pipe.load_lora_weights("lightx2v/Wan2.2-Lightning", weight_name=f"{folder}/high_noise_model.safetensors", adapter_name="fast_high")
        pipe.load_lora_weights("lightx2v/Wan2.2-Lightning", weight_name=f"{folder}/low_noise_model.safetensors", adapter_name="fast_low", load_into_transformer_2=True)
        log.info("%s: Lightning 4-step LoRA loaded", name)
        return True
    except Exception as e:  # the full render still works without it
        log.warning("%s: Lightning LoRA not loaded (%s); using 40 steps", name, e)
        try:
            pipe.unload_lora_weights()
        except Exception:
            pass
        return False


# What the GPU is doing now, for /v1/queue: the job, and its denoising step.
CURRENT: dict = {"id": None, "ids": [], "step": 0, "total": 0, "started": 0.0}


# No job holds the GPU longer than this (the model's own run, not its load):
# past it the job is stopped and fails, and the app hands the scene to its
# next engine — one slow scene can never freeze everyone behind it.
JOB_MAX_SECONDS = float(os.environ.get("GPU_JOB_MAX_SECONDS", "300"))


class TookTooLong(RuntimeError):
    pass


def run_pipe(pipe, total: int, **kw):
    """Calls a pipeline with a step callback that reports progress and enforces the time limit."""
    batch = len(kw["prompt"]) if isinstance(kw.get("prompt"), list) else 1
    budget = JOB_MAX_SECONDS + 15 * (batch - 1)
    began = time.time()
    CURRENT.update(step=0, total=total)

    def on_step(_pipe, i, _t, kwargs):
        CURRENT["step"] = i + 1
        if JOB_MAX_SECONDS > 0 and time.time() - began > budget:
            raise TookTooLong(f"Took longer than {max(1, round(budget / 60))} min on the GPU; stopped so others are not held up.")
        return kwargs

    try:
        return pipe(callback_on_step_end=on_step, **kw)
    except TypeError:
        return pipe(**kw)


def _load(name: str):
    import diffusers as D

    bf16 = torch.bfloat16
    if name in ("wan", "wan-i2v"):
        repo = "Wan-AI/Wan2.2-T2V-A14B-Diffusers" if name == "wan" else "Wan-AI/Wan2.2-I2V-A14B-Diffusers"
        vae = D.AutoencoderKLWan.from_pretrained(repo, subfolder="vae", torch_dtype=torch.float32)
        cls = D.WanPipeline if name == "wan" else D.WanImageToVideoPipeline
        pipe = cls.from_pretrained(repo, vae=vae, torch_dtype=bf16)
        # A batch's videos are decoded one at a time, in tiles: decoding five
        # at once in float32 was what ran the GPU out of memory at the end.
        try:
            pipe.vae.enable_slicing()
            pipe.vae.enable_tiling()
        except Exception:
            pass
        pipe._qs_fast = _lightning(pipe, name)
        return pipe
    if name == "hunyuan":
        pipe = D.HunyuanVideo15Pipeline.from_pretrained(HUNYUAN_REPO, torch_dtype=bf16)
        try:
            pipe.vae.enable_tiling()
        except Exception:
            pass
        return pipe
    if name == "ltx":
        return D.LTXPipeline.from_pretrained("Lightricks/LTX-Video", torch_dtype=bf16)
    if name == "ltx-i2v":
        return D.LTXImageToVideoPipeline.from_pretrained("Lightricks/LTX-Video", torch_dtype=bf16)
    if name == "qwen":
        return D.DiffusionPipeline.from_pretrained("Qwen/Qwen-Image", torch_dtype=bf16)
    raise ValueError(f"unknown model {name}")


class Pipes:
    """One pipeline on the GPU, a few parked in CPU RAM, the rest on disk."""

    def __init__(self) -> None:
        self.cache: "OrderedDict[str, object]" = OrderedDict()
        self.on_gpu: Optional[str] = None

    def get(self, name: str):
        if self.on_gpu == name:
            self.cache.move_to_end(name)
            return self.cache[name]
        if self.on_gpu is not None:
            self.cache[self.on_gpu].to("cpu")
            self.on_gpu = None
        if name not in self.cache:
            log.info("loading %s", name)
            self.cache[name] = _load(name)
        self.cache.move_to_end(name)
        while len(self.cache) > PARKED + 1:
            old, _ = self.cache.popitem(last=False)
            log.info("unloading %s", old)
        gc.collect()
        torch.cuda.empty_cache()
        self.cache[name].to("cuda")
        self.on_gpu = name
        return self.cache[name]


    def release(self) -> None:
        """Moves the pipeline off the GPU, for a job that runs in its own process."""
        if self.on_gpu is not None:
            self.cache[self.on_gpu].to("cpu")
            self.on_gpu = None
            gc.collect()
            torch.cuda.empty_cache()


PIPES = Pipes()
GPU_LOCK = threading.Lock()


def fetch_image(url: str):
    from PIL import Image

    req = urllib.request.Request(url, headers={"User-Agent": "qs-gpu"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read(25 * 1024 * 1024)
    return Image.open(io.BytesIO(data)).convert("RGB")


def fit_frame(image, width: int, height: int):
    """Cover-crop a first frame to the clip's exact size."""
    from PIL import ImageOps

    return ImageOps.fit(image, (width, height))


# ── The same person, checked ────────────────────────────────────────────────
#
# A clip animated from a picture of a person (the creator keyframe) can drift:
# as the head moves the face slowly becomes someone else. After each one, the
# face in it is compared with the face in the picture (face_runner.py,
# insightface in its own environment). A clip that does not match is made
# again with another seed — up to GPU_FACE_RETRIES more times — and the best
# one is kept; nothing ever fails because of this check. Without the face
# environment (setup-face.sh) or without a face to judge, it does nothing.

FACE_MIN = float(os.environ.get("GPU_FACE_MIN", "0.35"))  # same person >= ~0.5, a different one <= ~0.1
FACE_RETRIES = int(os.environ.get("GPU_FACE_RETRIES", "2"))


def face_installed() -> bool:
    return (ENVS / "faceid" / "bin" / "python").exists() and (HOME / "face_runner.py").exists()


def install_face_check() -> None:
    """Sets the face check up in the background the first time the server starts without it
    (gpu/setup-face.sh from the repo checkout): small, CPU-only, and a failure only means clips are
    not checked. GPU_FACE_AUTOINSTALL=0 leaves it to be run by hand."""
    script = Path.home() / "V10" / "gpu" / "setup-face.sh"
    if face_installed() or os.environ.get("GPU_FACE_AUTOINSTALL") == "0" or not script.exists():
        return
    log.info("installing the face check (%s)", script)
    try:
        done = subprocess.run(["bash", str(script)], capture_output=True, text=True, timeout=1200)
        log.info("face check: %s", "installed" if done.returncode == 0 else f"could not be installed: {(done.stderr or done.stdout)[-300:]}")
    except Exception as e:
        log.warning("face check could not be installed (%s)", e)


def face_info(clip: Path, reference=None) -> dict:
    """What the face check sees in a clip: {"score": how much it looks like the reference picture (1 = the same face),
    "size": the face's share of the frame's width, ...}. Empty when it cannot be told."""
    try:
        with tempfile.TemporaryDirectory() as tmp:
            args = ["--video", str(clip), "--models", str(HOME / "faceid-models")]
            if reference is not None:
                ref = Path(tmp) / "ref.png"
                reference.save(ref)
                args += ["--reference", str(ref)]
            done = subprocess.run(
                [str(ENVS / "faceid" / "bin" / "python"), str(HOME / "face_runner.py"), *args],
                capture_output=True, text=True, timeout=180, env=sound_env(),
            )
            return json.loads(done.stdout.strip().splitlines()[-1])
    except Exception as e:
        log.warning("face check failed (%s); keeping the clip", e)
        return {}


def face_score(reference, clip: Path) -> float | None:
    """How much the person in the clip looks like the one in the picture (1 = the same face), or None when it cannot be told."""
    return face_info(clip, reference).get("score")


def render_video(job: dict) -> Path:
    model, aspect = job["model"], job["aspect"]
    image = fetch_image(job["image_url"]) if job.get("image_url") else None
    width, height = SIZES[model][aspect]
    if image is not None:
        # From a frame, the frame decides the shape: keep its orientation.
        w, h = image.size
        width, height = (SIZES[model]["16:9"] if w > h * 1.15 else SIZES[model]["9:16"] if h > w * 1.15 else SIZES[model]["1:1"])
        image = fit_frame(image, width, height)
    final = OUT / f"{job['id']}.mp4"
    if image is None or FACE_RETRIES < 1 or not face_installed():
        return render_video_once(job, image, width, height, int(job.get("seed") or time.time()), final)

    base = int(job.get("seed") or time.time())
    best: tuple[float, Path] | None = None
    for attempt in range(FACE_RETRIES + 1):
        path = final if attempt == 0 else OUT / f"{job['id']}.try{attempt}.mp4"
        render_video_once(job, image, width, height, base + attempt * 7919, path)
        score = face_score(image, path)
        log.info("job %s, take %d: face match %s", job["id"], attempt + 1, "n/a" if score is None else f"{score:.2f}")
        if score is None:
            # Nothing to judge (no face, or the check could not run): the first take stands.
            if best is None:
                best = (0.0, path)
            elif best[1] != path:
                path.unlink(missing_ok=True)
            break
        if best is None or score > best[0]:
            if best is not None and best[1] != path:
                best[1].unlink(missing_ok=True)
            best = (score, path)
        else:
            path.unlink(missing_ok=True)
        job["face"] = round(best[0], 3)
        if best[0] >= FACE_MIN:
            break
    if best[1] != final:
        best[1].replace(final)
    return final


def render_video_once(job: dict, image, width: int, height: int, seed: int, path: Path) -> Path:
    from diffusers.utils import export_to_video

    model, prompt = job["model"], job["prompt"]
    frames = frames_for(model, float(job["seconds"]))
    g = torch.Generator("cuda").manual_seed(seed % (2**31))

    if model == "wan":
        pipe = PIPES.get("wan-i2v" if image is not None else "wan")
        fast = getattr(pipe, "_qs_fast", False)
        steps = 4 if fast else 40
        kw = dict(prompt=prompt, negative_prompt=NEGATIVE, height=height, width=width, num_frames=frames, num_inference_steps=steps, generator=g)
        if image is not None:
            out = run_pipe(pipe, steps, image=image, guidance_scale=1.0 if fast else 3.5, **kw)
        else:
            out = run_pipe(pipe, steps, guidance_scale=1.0 if fast else 4.0, guidance_scale_2=1.0 if fast else 3.0, **kw)
    elif model == "hunyuan":
        pipe = PIPES.get("hunyuan")
        steps = int(os.environ.get("GPU_HUNYUAN_STEPS", "30"))
        out = run_pipe(pipe, steps, prompt=prompt, height=height, width=width, num_frames=frames, num_inference_steps=steps, generator=g)
    else:
        pipe = PIPES.get("ltx-i2v" if image is not None else "ltx")
        kw = dict(prompt=prompt, negative_prompt=NEGATIVE, height=height, width=width, num_frames=frames, num_inference_steps=40, generator=g)
        out = run_pipe(pipe, 40, image=image, **kw) if image is not None else run_pipe(pipe, 40, **kw)

    export_to_video(out.frames[0], str(path), fps=FPS[model])
    return path


def render_images(model: str, prompt: str, width: int, height: int, n: int, negative: str) -> list[bytes]:
    g = torch.Generator("cuda").manual_seed(int(time.time()) % (2**31))
    # "flux" is the fast tier: the same Qwen-Image, at half the steps.
    pipe = PIPES.get("qwen")
    steps = 40 if model == "qwen" else 20
    images = pipe(prompt=prompt, negative_prompt=negative or " ", width=width, height=height, num_inference_steps=steps, true_cfg_scale=4.0, num_images_per_prompt=n, generator=g).images
    out = []
    for image in images:
        buf = io.BytesIO()
        image.save(buf, format="PNG")
        out.append(buf.getvalue())
    return out


# ── Voice ─────────────────────────────────────────────────────────────────

# Kokoro's voices are named <language><gender>_<name>; the first letter is the
# language its pipeline speaks: American and British English, Spanish, French,
# Hindi, Portuguese.
VOICE_LANGS = set("abefhp")
_SPEECH: dict[str, object] = {}
VOICE_DEVICE = os.environ.get("GPU_VOICE_DEVICE") or ("cuda" if torch.cuda.is_available() else "cpu")
_SPEECH_LOCK = threading.Lock()


def speech_pipeline(lang: str):
    from kokoro import KPipeline

    if lang not in _SPEECH:
        try:
            # On the GPU (330 MB): on the CPU it starved whenever a large
            # model was loading — every core busy — and no line finished.
            _SPEECH[lang] = KPipeline(lang_code=lang, repo_id="hexgrad/Kokoro-82M", device=VOICE_DEVICE)
        except TypeError:  # an older kokoro without device/repo_id
            _SPEECH[lang] = KPipeline(lang_code=lang)
    return _SPEECH[lang]


def speak(text: str, voice: str, speed: float) -> bytes:
    import subprocess

    import numpy as np

    with _SPEECH_LOCK:
        try:
            pipe = speech_pipeline(voice[0])
            chunks = [np.asarray(audio, dtype=np.float32) for _, _, audio in pipe(text, voice=voice, speed=speed) if audio is not None]
        except Exception as e:  # a pipeline that loaded badly: load it again, once
            log.warning("voice %s failed (%s); reloading it", voice, e)
            _SPEECH.pop(voice[0], None)
            gc.collect()
            pipe = speech_pipeline(voice[0])
            chunks = [np.asarray(audio, dtype=np.float32) for _, _, audio in pipe(text, voice=voice, speed=speed) if audio is not None]
    if not chunks:
        raise ValueError("Kokoro produced no audio.")
    pcm = (np.clip(np.concatenate(chunks), -1, 1) * 32767).astype("<i2").tobytes()
    mp3 = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", "24000", "-ac", "1", "-i", "pipe:0",
         "-ar", "44100", "-b:a", "128k", "-f", "mp3", "pipe:1"],
        input=pcm, capture_output=True, check=True, timeout=120,
    )
    return mp3.stdout


# ── Lip sync and music (separate environments) ─────────────────────────────

import shutil
import subprocess
import tempfile

HOME = Path(__file__).resolve().parent
ENVS = HOME / "envs"
LATENTSYNC = HOME / "LatentSync"


def latentsync_installed() -> bool:
    return (ENVS / "latentsync" / "bin" / "python").exists() and (LATENTSYNC / "checkpoints" / "latentsync_unet.pt").exists()


def lipsync_engine() -> str | None:
    """Which model lip syncs: GPU_LIPSYNC_ENGINE=s2v|latentsync forces one; by
    default Wan 2.2 S2V when it is installed and running, else LatentSync."""
    try:
        from s2v import installed as s2v_installed
    except ImportError:  # s2v.py not copied to this box yet (update.sh copies it): LatentSync as before
        def s2v_installed() -> bool:
            return False

    want = os.environ.get("GPU_LIPSYNC_ENGINE", "auto").lower()
    if want in ("s2v", "auto") and s2v_installed():
        return "s2v"
    if want in ("latentsync", "auto") and latentsync_installed():
        return "latentsync"
    return None


def audio_installed() -> dict:
    return {
        "lipsync": lipsync_engine() is not None,
        "lipsync_engine": lipsync_engine(),
        "face": face_installed(),
        "music": (ENVS / "acestep" / "bin" / "python").exists(),
    }


def download(url: str, path: Path) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "qs-gpu"})
    with urllib.request.urlopen(req, timeout=120) as r, open(path, "wb") as f:
        shutil.copyfileobj(r, f, length=1 << 20)


def seconds_of(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True)
    return float(out.stdout.strip())


def ff(*args: str) -> None:
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], check=True, timeout=600)


def sound_env() -> dict:
    """The environment for the lip sync and music processes. Without the fast
    downloader setting: their own Python has no hf_transfer, and with it on,
    every model they fetch on first use fails to download."""
    env = dict(os.environ)
    env.pop("HF_HUB_ENABLE_HF_TRANSFER", None)
    return env


LIPSYNC_STEPS = os.environ.get("GPU_LIPSYNC_STEPS", "30")
LIPSYNC_GUIDANCE = os.environ.get("GPU_LIPSYNC_GUIDANCE", "2.0")
# DeepCache roughly halves the time but softens the mouth; off unless asked.
LIPSYNC_FAST = os.environ.get("GPU_LIPSYNC_DEEPCACHE") == "1"
# A line up to this much longer than its clip slows the clip to fit (smooth,
# no seam); longer than that, the clip loops.
LIPSYNC_MAX_SLOW = float(os.environ.get("GPU_LIPSYNC_MAX_SLOW", "1.6"))


def to_25fps(src: Path, dst: Path, slow: float = 1.0, loop_to: float | None = None) -> None:
    """The clip at the 25 fps LatentSync works in. The video models film at 16
    fps; repeating frames to reach 25 makes the face (and the mouth drawn on
    it) move in stutters, so the missing frames are made by motion
    interpolation. `slow` stretches the clip first (a line a little longer
    than its clip), `loop_to` loops it to that many seconds (a much longer
    one). Falls back to plain frame repetition if interpolation fails."""
    head = ["-stream_loop", "-1", "-i", str(src), "-t", f"{loop_to:.3f}"] if loop_to else ["-i", str(src)]
    pre = f"setpts=PTS*{slow:.4f}," if slow > 1.001 else ""
    tail = ["-an", "-c:v", "libx264", "-preset", "fast", "-crf", "14", "-pix_fmt", "yuv420p", str(dst)]
    try:
        ff(*head, "-vf", f"{pre}minterpolate=fps=25:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1", *tail)
    except Exception as e:
        log.warning("motion interpolation failed (%s); repeating frames instead", e)
        ff(*head, "-vf", f"{pre}fps=25", *tail)


def render_lipsync_s2v(job: dict) -> Path:
    """The talking shot made by Wan 2.2 S2V from the clip's first frame and the
    voice line: the whole face moves with the speech, and the picture ends on
    the last word (no mouth movement after the voice stops)."""
    import s2v

    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        download(job["video_url"], t / "in.mp4")
        download(job["audio_url"], t / "in.audio")
        out = OUT / f"{job['id']}.mp4"
        seconds = s2v.render(t / "in.mp4", t / "in.audio", out, t)
        log.info("lip sync %s (Wan 2.2 S2V): %.1f s", job["id"], seconds)
    return out


def render_lipsync(job: dict) -> Path:
    if lipsync_engine() == "s2v":
        try:
            return render_lipsync_s2v(job)
        except Exception as e:
            # S2V is the better picture; if it fails (ComfyUI down, out of memory), the job still gets its lip sync.
            if os.environ.get("GPU_LIPSYNC_ENGINE", "auto").lower() == "s2v" or not latentsync_installed():
                raise
            log.warning("S2V lip sync %s failed (%s); using LatentSync", job["id"], e)
    return render_lipsync_latentsync(job)


def render_lipsync_latentsync(job: dict) -> Path:
    """The clip's mouth moved to its own voice line. Never "bounce": a line a
    little longer than its clip slows the picture smoothly to fit, before the
    mouth is drawn, so the sync is made on the picture as it will play; a much
    longer one loops it forward; a shorter one is padded with silence, so the
    scene keeps its length."""
    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        download(job["video_url"], t / "in.mp4")
        download(job["audio_url"], t / "in.audio")
        clip, line = seconds_of(t / "in.mp4"), seconds_of(t / "in.audio")
        if line > clip + 0.05 and line / clip <= LIPSYNC_MAX_SLOW:
            to_25fps(t / "in.mp4", t / "video.mp4", slow=line / clip)
            length = line
        elif job.get("mode") == "loop" and line > clip:
            to_25fps(t / "in.mp4", t / "video.mp4", loop_to=line)
            length = line
        else:
            to_25fps(t / "in.mp4", t / "video.mp4")
            length = clip
        ff("-i", str(t / "in.audio"), "-af", f"apad,atrim=0:{length:.3f}", "-ar", "16000", "-ac", "1", str(t / "audio.wav"))
        if face_installed():
            # LatentSync redraws the mouth on a 512 px crop of the face: a face that is a fifth of the frame is stretched five times.
            size = face_info(t / "video.mp4").get("size")
            if size is None:
                log.warning("lip sync %s: no face found in the clip, so the mouth will not be moved", job["id"])
            else:
                log.info("lip sync %s: the face is %.0f%% of the frame width%s", job["id"], size * 100, "" if size >= 0.28 else " (small: the mouth will look soft; the scene needs a closer shot)")
        out = OUT / f"{job['id']}.mp4"
        subprocess.run(
            [str(ENVS / "latentsync" / "bin" / "python"), "-m", "scripts.inference",
             "--unet_config_path", "configs/unet/stage2_512.yaml",
             "--inference_ckpt_path", "checkpoints/latentsync_unet.pt",
             "--inference_steps", LIPSYNC_STEPS, "--guidance_scale", LIPSYNC_GUIDANCE,
             *(["--enable_deepcache"] if LIPSYNC_FAST else []),
             "--video_path", str(t / "video.mp4"), "--audio_path", str(t / "audio.wav"), "--video_out_path", str(t / "out.mp4")],
            cwd=LATENTSYNC, check=True, timeout=3600, capture_output=True, text=True, env=sound_env(),
        )
        # Re-encoded with the line at full quality, the way the app's cut
        # expects it; the picture at a high quality so the mouth stays sharp.
        ff("-i", str(t / "out.mp4"), "-i", str(t / "in.audio"), "-map", "0:v", "-map", "1:a", "-t", f"{length:.3f}",
           "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-af", "apad", str(out))
    return out


def render_music(job: dict) -> Path:
    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        subprocess.run(
            [str(ENVS / "acestep" / "bin" / "python"), str(HOME / "music_runner.py"),
             "--prompt", job["prompt"], "--seconds", str(job["seconds"]), "--out", str(t)],
            check=True, timeout=3600, capture_output=True, text=True, env=sound_env(),
        )
        made = sorted((p for p in t.rglob("*") if p.suffix.lower() in (".wav", ".flac", ".mp3", ".ogg")), key=lambda p: p.stat().st_mtime)
        if not made:
            raise RuntimeError("ACE-Step made no audio file.")
        out = OUT / f"{job['id']}.mp3"
        ff("-i", str(made[-1]), "-t", str(job["seconds"]), "-ar", "44100", "-b:a", "192k", str(out))
    return out


def run_job(job: dict) -> Path:
    kind = job.get("kind", "video")
    if kind == "video":
        return render_video(job)
    PIPES.release()  # the sound models run in their own process and need the room
    try:
        return render_lipsync(job) if kind == "lipsync" else render_music(job)
    except subprocess.CalledProcessError as e:
        raise RuntimeError(((e.stderr or "") + (e.stdout or ""))[-400:] or str(e)) from None


# ── Jobs ──────────────────────────────────────────────────────────────────

JOBS: dict[str, dict] = {}
JOBS_FILE = OUT / "jobs.json"
QUEUE: "queue.Queue[str]" = queue.Queue()


def save_jobs() -> None:
    tmp = JOBS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(JOBS))
    tmp.replace(JOBS_FILE)


def load_jobs() -> None:
    if not JOBS_FILE.exists():
        return
    try:
        JOBS.update(json.loads(JOBS_FILE.read_text()))
    except Exception:
        return
    for job_id, job in JOBS.items():
        # A restart mid-render: run it again rather than leave it hanging.
        if job["status"] == "running":
            QUEUE.put(job_id)


def notify(job: dict) -> None:
    url = job.get("webhook_url")
    if not url:
        return
    body = json.dumps({"request_id": job["id"], "status": job["status"]}).encode()
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
            urllib.request.urlopen(req, timeout=30).read()
            return
        except Exception as e:  # the app also polls, so a lost webhook is recovered
            log.warning("webhook %s failed (%s)", job["id"], e)
            time.sleep(5 * (attempt + 1))


# ── Batching: a video's scenes, made together ──────────────────────────────
#
# A render sends all its scenes within a second or two. Text-to-video Wan
# scenes of the same shape and length are made in ONE pipeline call — every
# scene of a video on the GPU at once, all finishing together, the way a
# hosted studio fans a video out — instead of one after another. A batch that
# does not fit in memory is split in half until it does. GPU_BATCH (default
# 10) caps a batch; GPU_BATCH=1 makes scenes one at a time again.

from collections import deque

BATCH_MAX = max(1, int(os.environ.get("GPU_BATCH", "10")))
GATHER_SECONDS = 2.0
PENDING: "deque[str]" = deque()


def batch_key(job: dict):
    if job.get("kind", "video") != "video" or job.get("model") != "wan" or job.get("image_url"):
        return None
    return (job["aspect"], frames_for("wan", float(job["seconds"])))


def render_wan_batch(jobs: list) -> list:
    """Wan text-to-video for several scenes in one call; one MP4 per scene, in order."""
    from diffusers.utils import export_to_video

    try:
        pipe = PIPES.get("wan")
        fast = getattr(pipe, "_qs_fast", False)
        steps = 4 if fast else 40
        aspect, frames = batch_key(jobs[0])
        width, height = SIZES["wan"][aspect]
        g = torch.Generator("cuda").manual_seed(int(time.time()) % (2**31))
        out = run_pipe(
            pipe, steps,
            prompt=[j["prompt"] for j in jobs], negative_prompt=[NEGATIVE] * len(jobs),
            height=height, width=width, num_frames=frames, num_inference_steps=steps, generator=g,
            guidance_scale=1.0 if fast else 4.0, guidance_scale_2=1.0 if fast else 3.0,
        )
    except torch.cuda.OutOfMemoryError:
        if len(jobs) == 1:
            raise
        torch.cuda.empty_cache()
        half = len(jobs) // 2
        log.warning("batch of %d did not fit; splitting", len(jobs))
        return render_wan_batch(jobs[:half]) + render_wan_batch(jobs[half:])
    paths = []
    for job, video in zip(jobs, out.frames):
        path = OUT / f"{job['id']}.mp4"
        export_to_video(video, str(path), fps=FPS["wan"])
        paths.append(path)
    return paths


def finish(job: dict, path=None, error: str = "") -> None:
    if path is not None:
        job.update(status="done", path=f"/files/{path.name}")
    else:
        job.update(status="failed", error=error[:500])
    job["finished_at"] = time.time()
    t = threading.Thread(target=notify, args=(dict(job),), daemon=True)
    NOTIFYING.append(t)
    t.start()


# Fair turns: each video waits its turn, not behind another video's whole
# queue. The next job is the oldest one from the video served longest ago;
# same-shape Wan scenes from every video still share its batch.
LAST_SERVED: dict = {}


def group_of(job: dict) -> str:
    import re as _re

    m = _re.search(r"/api/video/([0-9a-f-]{36})/", job.get("webhook_url") or "")
    return m.group(1) if m else job["id"]


def pick_fair():
    live = [jid for jid in PENDING if JOBS.get(jid, {}).get("status") == "running"]
    for jid in list(PENDING):
        if jid not in live:
            PENDING.remove(jid)
    if not live:
        return None
    jid = min(live, key=lambda j: (LAST_SERVED.get(group_of(JOBS[j]), 0.0), live.index(j)))
    PENDING.remove(jid)
    LAST_SERVED[group_of(JOBS[jid])] = time.time()
    return JOBS[jid]


# Graceful restart: on shutdown (systemctl restart/stop, an update) the box
# takes no new job, lets the one on the GPU finish and report, then exits.
# A half-made scene is never thrown away; the jobs still waiting are picked
# up again when it comes back. GPU_DRAIN_SECONDS caps the wait (default 20
# min); systemd's TimeoutStopSec must be at least as long (setup.sh sets it).
DRAINING = threading.Event()
DRAIN_SECONDS = float(os.environ.get("GPU_DRAIN_SECONDS", "1200"))
NOTIFYING: list = []


def worker() -> None:
    import queue as q

    while True:
        if DRAINING.is_set():
            time.sleep(1)
            continue
        if not PENDING:
            PENDING.append(QUEUE.get())
            time.sleep(GATHER_SECONDS)  # let the rest of a render's scenes arrive
        while True:
            try:
                PENDING.append(QUEUE.get_nowait())
            except q.Empty:
                break
        job = pick_fair()
        if not job:
            continue
        batch = [job]
        key = batch_key(job)
        if key is not None and BATCH_MAX > 1:
            for other_id in list(PENDING):
                other = JOBS.get(other_id)
                if len(batch) < BATCH_MAX and other and other["status"] == "running" and batch_key(other) == key:
                    batch.append(other)
                    PENDING.remove(other_id)
        started = time.time()
        for j in batch:
            LAST_SERVED[group_of(j)] = started
        CURRENT.update(id=job["id"], ids=[j["id"] for j in batch], step=0, total=0, started=started)
        try:
            with GPU_LOCK:
                paths = render_wan_batch(batch) if len(batch) > 1 else [run_job(job)]
            for j, path in zip(batch, paths):
                finish(j, path)
            log.info("%d job(s) done in %.0fs", len(batch), time.time() - started)
        except Exception as e:
            traceback.print_exc()
            for j in batch:
                finish(j, error=f"{type(e).__name__}: {e}")
            torch.cuda.empty_cache()
        CURRENT.update(id=None, ids=[], step=0, total=0)
        touch()
        save_jobs()


def sweeper() -> None:
    while True:
        cutoff = time.time() - KEEP_HOURS * 3600
        for job_id, job in list(JOBS.items()):
            if job.get("finished_at", time.time()) < cutoff:
                (OUT / f"{job_id}.mp4").unlink(missing_ok=True)
                (OUT / f"{job_id}.mp3").unlink(missing_ok=True)
                JOBS.pop(job_id, None)
        save_jobs()
        time.sleep(3600)


# ── HTTP ──────────────────────────────────────────────────────────────────

app = FastAPI(title="QuickStark GPU engine")


@app.on_event("shutdown")
def drain() -> None:
    DRAINING.set()
    began = time.time()
    if CURRENT["id"]:
        log.info("shutting down: letting the job on the GPU finish first (up to %.0f min)", DRAIN_SECONDS / 60)
    while CURRENT["id"] and time.time() - began < DRAIN_SECONDS:
        time.sleep(2)
    for t in NOTIFYING:  # the finished scenes' webhooks go out before the box does
        t.join(timeout=30)
    save_jobs()
    log.info("drained in %.0fs", time.time() - began)


def auth(authorization: str = Header(default="")) -> None:
    if not TOKEN:
        raise HTTPException(503, "GPU_ENGINE_TOKEN is not set on the GPU box.")
    if not hmac.compare_digest(authorization.encode(), f"Bearer {TOKEN}".encode()):
        raise HTTPException(401, "Unauthorised.")
    touch()


def auth_quiet(authorization: str = Header(default="")) -> None:
    """The same check, without counting as use: a board watching progress never keeps the box awake."""
    if not TOKEN or not hmac.compare_digest(authorization.encode(), f"Bearer {TOKEN}".encode()):
        raise HTTPException(401, "Unauthorised.")


class VideoIn(BaseModel):
    model: Literal["wan", "hunyuan", "ltx"]
    prompt: str = Field(min_length=1, max_length=4000)
    seconds: float = Field(default=5, ge=1, le=12)
    aspect: Literal["16:9", "9:16", "1:1", "4:5"] = "16:9"
    image_url: Optional[str] = None
    webhook_url: Optional[str] = None
    key: Optional[str] = None
    seed: Optional[int] = None


class ImageIn(BaseModel):
    model: Literal["qwen", "flux"] = "qwen"
    prompt: str = Field(min_length=1, max_length=4000)
    width: int = Field(default=1024, ge=256, le=2048)
    height: int = Field(default=1024, ge=256, le=2048)
    n: int = Field(default=1, ge=1, le=4)
    negative: str = ""


@app.get("/health")
def health() -> dict:
    gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else None
    waiting = sum(1 for j in JOBS.values() if j["status"] == "running")
    video = ["wan", "ltx"] + (["hunyuan"] if os.environ.get("GPU_ENABLE_HUNYUAN") != "0" else [])
    stop_in = max(0, int(IDLE_MINUTES * 60 - (time.time() - LAST_USE["t"]))) if brev_stop_configured() and not busy() else None
    return {"ok": True, "tunnel": TUNNEL["url"], "gpu": gpu, "video": video, "voice": ["kokoro"], **audio_installed(), "image": ["qwen", "flux"], "on_gpu": PIPES.on_gpu, "queued": waiting, "idle_stop_in": stop_in}


@app.post("/v1/video", dependencies=[Depends(auth)])
def submit_video(body: VideoIn) -> dict:
    if body.model == "hunyuan" and os.environ.get("GPU_ENABLE_HUNYUAN") == "0":
        # Turned off on this box; the app hands the scene to its next engine.
        raise HTTPException(400, "HunyuanVideo is not installed on this box.")
    if body.model == "hunyuan" and body.image_url:
        raise HTTPException(400, "HunyuanVideo here is text-to-video only.")
    if body.image_url and not body.image_url.startswith("https://"):
        raise HTTPException(400, "image_url must be https.")
    if body.webhook_url and not body.webhook_url.startswith("https://"):
        raise HTTPException(400, "webhook_url must be https.")
    # The same key twice is the same job (a retried submit), never a second render.
    if body.key:
        for job in JOBS.values():
            if job.get("key") == body.key and job["status"] != "failed":
                return {"id": job["id"]}
    job_id = uuid.uuid4().hex
    JOBS[job_id] = {**body.model_dump(), "id": job_id, "status": "running", "created_at": time.time()}
    save_jobs()
    QUEUE.put(job_id)
    return {"id": job_id}


@app.get("/v1/queue", dependencies=[Depends(auth_quiet)])
def queue_state() -> dict:
    """What the GPU is doing and what waits behind it, in order: real progress for the app's board."""
    cur = CURRENT["id"]
    ids = CURRENT.get("ids") or ([cur] if cur else [])
    waiting = sorted((j for j in JOBS.values() if j["status"] == "running" and j["id"] not in ids), key=lambda j: j.get("created_at", 0))
    return {
        "current": {"id": cur, "ids": ids, "step": CURRENT["step"], "total": CURRENT["total"], "elapsed": int(time.time() - CURRENT["started"]) if cur else 0} if cur else None,
        "waiting": [j["id"] for j in waiting],
    }


@app.get("/v1/jobs/{job_id}", dependencies=[Depends(auth)])
def job_status(job_id: str) -> dict:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "No such job.")
    return {k: job.get(k) for k in ("id", "status", "path", "error", "model", "kind")}


@app.post("/v1/image", dependencies=[Depends(auth)])
def make_images(body: ImageIn) -> dict:
    width, height = body.width // 16 * 16, body.height // 16 * 16
    # Waits behind a clip that is rendering; the app's own timeout decides how long.
    with GPU_LOCK:
        images = render_images(body.model, body.prompt, width, height, body.n, body.negative)
    return {"images": [base64.b64encode(b).decode() for b in images]}


class LipsyncIn(BaseModel):
    video_url: str
    audio_url: str
    mode: Literal["cut_off", "loop"] = "cut_off"
    webhook_url: Optional[str] = None
    key: Optional[str] = None


class MusicIn(BaseModel):
    prompt: str = Field(min_length=1, max_length=1000)
    seconds: float = Field(default=30, ge=5, le=240)
    webhook_url: Optional[str] = None
    key: Optional[str] = None


def queue_job(kind: str, fields: dict) -> dict:
    for name in ("video_url", "audio_url", "webhook_url"):
        value = fields.get(name)
        if value and not str(value).startswith("https://"):
            raise HTTPException(400, f"{name} must be https.")
    key = fields.get("key")
    if key:
        for job in JOBS.values():
            if job.get("key") == key and job["status"] != "failed":
                return {"id": job["id"]}
    job_id = uuid.uuid4().hex
    JOBS[job_id] = {**fields, "kind": kind, "id": job_id, "status": "running", "created_at": time.time()}
    save_jobs()
    QUEUE.put(job_id)
    return {"id": job_id}


@app.post("/v1/lipsync", dependencies=[Depends(auth)])
def submit_lipsync(body: LipsyncIn) -> dict:
    if not audio_installed()["lipsync"]:
        raise HTTPException(400, "Lip sync is not installed on this box (gpu/setup-s2v.sh or gpu/setup-audio.sh).")
    return queue_job("lipsync", body.model_dump())


@app.post("/v1/music", dependencies=[Depends(auth)])
def submit_music(body: MusicIn) -> dict:
    if not audio_installed()["music"]:
        raise HTTPException(400, "Music is not installed on this box (gpu/setup-audio.sh).")
    return queue_job("music", body.model_dump())


class SpeechIn(BaseModel):
    text: str = Field(min_length=1, max_length=3000)
    voice: str = Field(pattern=r"^[abefhp][fm]_[a-z]+$")
    speed: float = Field(default=1.0, ge=0.5, le=2.0)


@app.post("/v1/speech", dependencies=[Depends(auth)])
def make_speech(body: SpeechIn):
    from fastapi.responses import Response

    try:
        return Response(speak(body.text, body.voice, body.speed), media_type="audio/mpeg")
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(500, f"{type(e).__name__}: {e}"[:300])


@app.get("/files/{name}")
def files(name: str):
    if not (name.endswith(".mp4") or name.endswith(".mp3")) or "/" in name or ".." in name or len(name) != 36:
        raise HTTPException(404)
    path = OUT / name
    if not path.exists():
        raise HTTPException(404)
    return FileResponse(path, media_type="video/mp4" if name.endswith(".mp4") else "audio/mpeg")


# ── Idle stop ─────────────────────────────────────────────────────────────

IDLE_MINUTES = float(os.environ.get("GPU_IDLE_STOP_MINUTES", "120"))
BREV_API = os.environ.get("BREV_API_URL", "https://brevapi.us-west-2-prod.control-plane.brev.dev")
LAST_USE = {"t": time.time()}


def touch() -> None:
    LAST_USE["t"] = time.time()


def brev_instance() -> str:
    import socket

    name = os.environ.get("BREV_INSTANCE_ID") or socket.gethostname()
    return name[5:] if name.startswith("brev-") else name


def brev_stop_configured() -> bool:
    return bool(os.environ.get("BREV_API_KEY")) and IDLE_MINUTES > 0


def busy() -> bool:
    return any(j["status"] == "running" for j in JOBS.values()) or GPU_LOCK.locked() or _SPEECH_LOCK.locked()


def idle_stopper() -> None:
    if not brev_stop_configured():
        log.info("idle stop is off (no BREV_API_KEY)")
        return
    log.info("idle stop: after %.0f minutes without use, instance %s", IDLE_MINUTES, brev_instance())
    while True:
        time.sleep(60)
        if busy():
            touch()
            continue
        if time.time() - LAST_USE["t"] < IDLE_MINUTES * 60:
            continue
        log.info("idle for %.0f minutes: stopping this instance through Brev", IDLE_MINUTES)
        try:
            req = urllib.request.Request(
                f"{BREV_API}/api/workspaces/{brev_instance()}/stop",
                method="PUT",
                headers={"Authorization": f"Bearer {os.environ['BREV_API_KEY']}", "Content-Type": "application/json"},
                data=b"{}",
            )
            urllib.request.urlopen(req, timeout=30).read()
        except Exception as e:
            log.warning("idle stop failed (%s); trying again later", e)
        touch()  # once asked, wait a full idle period before asking again


# ── Tunnel ────────────────────────────────────────────────────────────────
#
# The app reaches the box through a Cloudflare quick tunnel of the box's own
# (cloudflared, installed by setup.sh), not Brev's gateway, which refused
# requests from the app's servers. Its address changes each time it starts,
# so the box reports it to the app (/api/gpu/register, signed with the GPU
# token) when it comes up and every few minutes after. GPU_TUNNEL=0 turns it off.

import re

APP_URL = os.environ.get("QS_APP_URL", "https://www.quickstark.tech").rstrip("/")
TUNNEL = {"url": None}


def report_address() -> None:
    url = TUNNEL["url"]
    if not url or not TOKEN:
        return
    try:
        req = urllib.request.Request(
            f"{APP_URL}/api/gpu/register",
            method="POST",
            data=json.dumps({"url": url}).encode(),
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {TOKEN}", "User-Agent": "qs-gpu"},
        )
        urllib.request.urlopen(req, timeout=20).read()
        log.info("reported %s to %s", url, APP_URL)
    except Exception as e:
        log.warning("could not report the tunnel address (%s)", e)


def tunnel() -> None:
    if os.environ.get("GPU_TUNNEL") == "0" or not shutil.which("cloudflared"):
        log.info("tunnel off (GPU_TUNNEL=0 or cloudflared missing)")
        return
    found = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")
    while True:
        proc = subprocess.Popen(
            ["cloudflared", "tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:8000"],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        for line in proc.stdout:  # type: ignore[union-attr]
            m = found.search(line)
            if m and m.group(0) != TUNNEL["url"]:
                TUNNEL["url"] = m.group(0)
                log.info("tunnel up at %s", TUNNEL["url"])
                report_address()
        proc.wait()
        log.warning("tunnel exited (%s); starting it again", proc.returncode)
        TUNNEL["url"] = None
        time.sleep(5)


def heartbeat() -> None:
    while True:
        time.sleep(300)
        report_address()


def warm_voice() -> None:
    """Loads the voice model (Kokoro, on the CPU) as the box starts, so the
    first video's lines never wait for it — they all arrive at once."""
    try:
        for voice in ("af_heart", "bf_emma"):
            speak("Ready.", voice, 1.0)
        log.info("voice model warm")
    except Exception as e:
        log.warning("voice warm-up failed (%s); it loads on first use", e)


load_jobs()
threading.Thread(target=warm_voice, daemon=True).start()
threading.Thread(target=install_face_check, daemon=True).start()
threading.Thread(target=tunnel, daemon=True).start()
threading.Thread(target=heartbeat, daemon=True).start()
threading.Thread(target=worker, daemon=True).start()
threading.Thread(target=sweeper, daemon=True).start()
threading.Thread(target=idle_stopper, daemon=True).start()
