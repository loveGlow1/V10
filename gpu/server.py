"""QuickStark GPU engine: open-source video and image models on one GPU box.

Runs on the Brev H200 (see gpu/README.md). The app talks to it with a bearer
token (GPU_ENGINE_TOKEN) and it answers in the same shapes as the hosted
engines, so the clip router and the flier art chain treat it like any other:

  GET  /health                 what is installed, and the queue
  POST /v1/video               queue a clip     -> {"id"}
  GET  /v1/jobs/{id}           where it is      -> {"status": running|done|failed, "path"?, "error"?}
  POST /v1/image               pictures, synchronous -> {"images": [base64 PNG, ...]}
  POST /v1/speech              a voice line -> MP3 bytes (Kokoro, on the CPU)
  GET  /files/{name}           a finished clip (unguessable name, no token)

Video models (all open weights, diffusers):
  wan       Wan 2.2 A14B: text-to-video, and image-to-video from a first frame. 720p, 16 fps.
  hunyuan   HunyuanVideo: text-to-video. 720p, 24 fps.
  ltx       LTX-Video: fast text- and image-to-video. ~720p, 24 fps.
Image models:
  qwen      Qwen-Image (20B): posters, layouts, and the best open lettering.
  flux      FLUX.1-schnell: fast photographic stills, 4 steps.
Voice:
  kokoro    Kokoro-82M: voice-overs in English, Spanish, French, Portuguese and
            Hindi. Runs on the CPU, so a voice line never waits behind a clip.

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


def frames_for(model: str, seconds: float) -> int:
    fps = FPS[model]
    if model == "wan":  # 4k+1, trained at 81
        n = max(33, min(81, int(round(seconds * fps))))
        return (n - 1) // 4 * 4 + 1
    if model == "hunyuan":  # 4k+1, up to 129
        n = max(33, min(129, int(round(seconds * fps))))
        return (n - 1) // 4 * 4 + 1
    n = max(41, min(257, int(round(seconds * fps))))  # ltx: 8k+1
    return (n - 1) // 8 * 8 + 1


# ── Pipelines ─────────────────────────────────────────────────────────────


def _load(name: str):
    import diffusers as D

    bf16 = torch.bfloat16
    if name in ("wan", "wan-i2v"):
        repo = "Wan-AI/Wan2.2-T2V-A14B-Diffusers" if name == "wan" else "Wan-AI/Wan2.2-I2V-A14B-Diffusers"
        vae = D.AutoencoderKLWan.from_pretrained(repo, subfolder="vae", torch_dtype=torch.float32)
        cls = D.WanPipeline if name == "wan" else D.WanImageToVideoPipeline
        return cls.from_pretrained(repo, vae=vae, torch_dtype=bf16)
    if name == "hunyuan":
        repo = "hunyuanvideo-community/HunyuanVideo"
        transformer = D.HunyuanVideoTransformer3DModel.from_pretrained(repo, subfolder="transformer", torch_dtype=bf16)
        pipe = D.HunyuanVideoPipeline.from_pretrained(repo, transformer=transformer, torch_dtype=torch.float16)
        pipe.vae.enable_tiling()
        return pipe
    if name == "ltx":
        return D.LTXPipeline.from_pretrained("Lightricks/LTX-Video", torch_dtype=bf16)
    if name == "ltx-i2v":
        return D.LTXImageToVideoPipeline.from_pretrained("Lightricks/LTX-Video", torch_dtype=bf16)
    if name == "qwen":
        return D.DiffusionPipeline.from_pretrained("Qwen/Qwen-Image", torch_dtype=bf16)
    if name == "flux":
        return D.FluxPipeline.from_pretrained("black-forest-labs/FLUX.1-schnell", torch_dtype=bf16)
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


def render_video(job: dict) -> Path:
    from diffusers.utils import export_to_video

    model, prompt, aspect = job["model"], job["prompt"], job["aspect"]
    image = fetch_image(job["image_url"]) if job.get("image_url") else None
    width, height = SIZES[model][aspect]
    if image is not None:
        # From a frame, the frame decides the shape: keep its orientation.
        w, h = image.size
        width, height = (SIZES[model]["16:9"] if w > h * 1.15 else SIZES[model]["9:16"] if h > w * 1.15 else SIZES[model]["1:1"])
        image = fit_frame(image, width, height)
    frames = frames_for(model, float(job["seconds"]))
    g = torch.Generator("cuda").manual_seed(int(job.get("seed") or time.time()) % (2**31))

    if model == "wan":
        pipe = PIPES.get("wan-i2v" if image is not None else "wan")
        kw = dict(prompt=prompt, negative_prompt=NEGATIVE, height=height, width=width, num_frames=frames, num_inference_steps=40, generator=g)
        if image is not None:
            out = pipe(image=image, guidance_scale=3.5, **kw)
        else:
            out = pipe(guidance_scale=4.0, guidance_scale_2=3.0, **kw)
    elif model == "hunyuan":
        pipe = PIPES.get("hunyuan")
        out = pipe(prompt=prompt, height=height, width=width, num_frames=frames, num_inference_steps=50, generator=g)
    else:
        pipe = PIPES.get("ltx-i2v" if image is not None else "ltx")
        kw = dict(prompt=prompt, negative_prompt=NEGATIVE, height=height, width=width, num_frames=frames, num_inference_steps=50, generator=g)
        out = pipe(image=image, **kw) if image is not None else pipe(**kw)

    path = OUT / f"{job['id']}.mp4"
    export_to_video(out.frames[0], str(path), fps=FPS[model])
    return path


def render_images(model: str, prompt: str, width: int, height: int, n: int, negative: str) -> list[bytes]:
    g = torch.Generator("cuda").manual_seed(int(time.time()) % (2**31))
    if model == "qwen":
        pipe = PIPES.get("qwen")
        images = pipe(prompt=prompt, negative_prompt=negative or " ", width=width, height=height, num_inference_steps=40, true_cfg_scale=4.0, num_images_per_prompt=n, generator=g).images
    else:
        pipe = PIPES.get("flux")
        images = pipe(prompt=prompt, width=width, height=height, num_inference_steps=4, guidance_scale=0.0, max_sequence_length=256, num_images_per_prompt=n, generator=g).images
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
_SPEECH_LOCK = threading.Lock()


def speech_pipeline(lang: str):
    from kokoro import KPipeline

    if lang not in _SPEECH:
        try:
            _SPEECH[lang] = KPipeline(lang_code=lang, repo_id="hexgrad/Kokoro-82M", device="cpu")
        except TypeError:  # an older kokoro without device/repo_id
            _SPEECH[lang] = KPipeline(lang_code=lang)
    return _SPEECH[lang]


def speak(text: str, voice: str, speed: float) -> bytes:
    import subprocess

    import numpy as np

    with _SPEECH_LOCK:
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


def worker() -> None:
    while True:
        job_id = QUEUE.get()
        job = JOBS.get(job_id)
        if not job or job["status"] != "running":
            continue
        started = time.time()
        try:
            with GPU_LOCK:
                path = render_video(job)
            job.update(status="done", path=f"/files/{path.name}")
            log.info("job %s done in %.0fs", job_id, time.time() - started)
        except Exception as e:
            traceback.print_exc()
            job.update(status="failed", error=f"{type(e).__name__}: {e}"[:500])
            torch.cuda.empty_cache()
        job["finished_at"] = time.time()
        save_jobs()
        threading.Thread(target=notify, args=(dict(job),), daemon=True).start()


def sweeper() -> None:
    while True:
        cutoff = time.time() - KEEP_HOURS * 3600
        for job_id, job in list(JOBS.items()):
            if job.get("finished_at", time.time()) < cutoff:
                (OUT / f"{job_id}.mp4").unlink(missing_ok=True)
                JOBS.pop(job_id, None)
        save_jobs()
        time.sleep(3600)


# ── HTTP ──────────────────────────────────────────────────────────────────

app = FastAPI(title="QuickStark GPU engine")


def auth(authorization: str = Header(default="")) -> None:
    if not TOKEN:
        raise HTTPException(503, "GPU_ENGINE_TOKEN is not set on the GPU box.")
    if not hmac.compare_digest(authorization.encode(), f"Bearer {TOKEN}".encode()):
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
    return {"ok": True, "gpu": gpu, "video": video, "voice": ["kokoro"], "image": ["qwen", "flux"], "on_gpu": PIPES.on_gpu, "queued": waiting}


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


@app.get("/v1/jobs/{job_id}", dependencies=[Depends(auth)])
def job_status(job_id: str) -> dict:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "No such job.")
    return {k: job.get(k) for k in ("id", "status", "path", "error", "model")}


@app.post("/v1/image", dependencies=[Depends(auth)])
def make_images(body: ImageIn) -> dict:
    width, height = body.width // 16 * 16, body.height // 16 * 16
    # Waits behind a clip that is rendering; the app's own timeout decides how long.
    with GPU_LOCK:
        images = render_images(body.model, body.prompt, width, height, body.n, body.negative)
    return {"images": [base64.b64encode(b).decode() for b in images]}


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
    if not name.endswith(".mp4") or "/" in name or ".." in name or len(name) != 36:
        raise HTTPException(404)
    path = OUT / name
    if not path.exists():
        raise HTTPException(404)
    return FileResponse(path, media_type="video/mp4")


load_jobs()
threading.Thread(target=worker, daemon=True).start()
threading.Thread(target=sweeper, daemon=True).start()
