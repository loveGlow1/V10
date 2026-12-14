"""Lip sync with Wan 2.2 S2V (sound-to-video), driven through a local ComfyUI.

LatentSync repaints a 512 px patch around the mouth of a finished clip, which
reads as robotic: the rest of the face stays still. Wan 2.2 S2V makes the whole
shot from a still of the character plus the voice line, so the face, the eyes
and the body move with the speech.

The server (gpu/server.py) calls `render()`. ComfyUI runs as its own service
(gpu/setup-s2v.sh installs it) so its models never share a Python environment
with the diffusers pipelines.

Hard-won rules, all applied here:
  * The first ~0.2 s of an S2V clip is a settling glitch: the line gets 0.25 s
    of silence in front of it and that much is cut off the picture, so the glitch
    never reaches the screen and no word is lost.
  * The video keeps moving the mouth for half a second AFTER the voice ends:
    the clip is cut at the last word (plus a tiny tail), the voice fades out.
  * A serious prompt stops the model smiling through every line.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

COMFY_URL = os.environ.get("GPU_COMFY_URL", "http://127.0.0.1:8188")
COMFY_HOME = Path(os.environ.get("GPU_COMFY_HOME", str(Path.home() / "qs-gpu" / "ComfyUI")))
STEPS = int(os.environ.get("GPU_S2V_STEPS", "30"))
CFG = float(os.environ.get("GPU_S2V_CFG", "4.5"))
FPS = 16
PAD = 0.25                 # silence put before the line: the first ~0.2 s of every S2V clip is a settling glitch, and it eats this instead of the first word
TAIL = 0.08                # seconds kept after the last word
MAX_SECONDS = float(os.environ.get("GPU_S2V_MAX_SECONDS", "12"))

MODELS = {
    "unet": "wan2.2_s2v_14B_fp8_scaled.safetensors",
    "clip": "umt5_xxl_fp8_e4m3fn_scaled.safetensors",
    "vae": "wan_2.1_vae.safetensors",
    "audio": "wav2vec2_large_english_fp16.safetensors",
}

NEGATIVE = (
    "blurry, low quality, distorted face, deformed mouth, extra fingers, frozen face, static, "
    "subtitles, watermark, text, cartoon, video game render, CGI look, smiling, grinning, laughing"
)
POSITIVE = (
    "A cinematic close-up of a real person speaking firmly, grave and serious expression, no smiling, "
    "natural controlled lip movement, subtle realistic micro-expressions, natural blinking, small steady "
    "head movement, shallow depth of field, film look"
)


def installed() -> bool:
    """True when ComfyUI answers and holds the four S2V model files."""
    if not all((COMFY_HOME / sub / name).exists() for sub, name in (
        ("models/diffusion_models", MODELS["unet"]),
        ("models/text_encoders", MODELS["clip"]),
        ("models/vae", MODELS["vae"]),
        ("models/audio_encoders", MODELS["audio"]),
    )):
        return False
    try:
        urllib.request.urlopen(COMFY_URL + "/system_stats", timeout=3).read()
        return True
    except Exception:
        return False


# ── Timing ────────────────────────────────────────────────────────────────

def speech_end(audio: Path) -> float:
    """Seconds into the audio where the last word ends. Silence at the tail is
    ignored, and so is a short blip after it (a breath or an encoder artefact
    under 0.18 s: the mouth must not keep moving for it)."""
    out = subprocess.run(
        ["ffmpeg", "-hide_banner", "-i", str(audio), "-af", "silencedetect=n=-42dB:d=0.1", "-f", "null", "-"],
        capture_output=True, text=True,
    ).stderr
    m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", out)
    if not m:
        return 0.0
    total = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    # Sound = what lies between the silences.
    events = sorted(
        [(float(t), "start") for t in re.findall(r"silence_start: ([\d.]+)", out)]
        + [(float(t), "end") for t in re.findall(r"silence_end: ([\d.]+)", out)]
    )
    sound, cursor = [], 0.0
    for t, kind in events:
        if kind == "start":
            if t - cursor > 0.001:
                sound.append((cursor, t))
        else:
            cursor = t
    if total - cursor > 0.001:
        sound.append((cursor, total))
    kept = [(a, b) for a, b in sound if b - a >= 0.18]
    return kept[-1][1] if kept else 0.0


def frames_for(seconds: float) -> int:
    """S2V length in frames: 16 fps, a multiple of 4, never under 24."""
    return max(24, int(-(-seconds * FPS // 4) * 4))


# ── ComfyUI ───────────────────────────────────────────────────────────────

def workflow(image: str, audio: str, width: int, height: int, length: int, seed: int, prefix: str, prompt: str | None = None) -> dict:
    return {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": MODELS["unet"], "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": MODELS["clip"], "type": "wan"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": MODELS["vae"]}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt or POSITIVE, "clip": ["2", 0]}},
        "5": {"class_type": "CLIPTextEncode", "inputs": {"text": NEGATIVE, "clip": ["2", 0]}},
        "6": {"class_type": "AudioEncoderLoader", "inputs": {"audio_encoder_name": MODELS["audio"]}},
        "7": {"class_type": "LoadAudio", "inputs": {"audio": audio}},
        "8": {"class_type": "AudioEncoderEncode", "inputs": {"audio_encoder": ["6", 0], "audio": ["7", 0]}},
        "9": {"class_type": "LoadImage", "inputs": {"image": image}},
        "10": {"class_type": "ModelSamplingSD3", "inputs": {"model": ["1", 0], "shift": 8.0}},
        "11": {"class_type": "WanSoundImageToVideo", "inputs": {
            "positive": ["4", 0], "negative": ["5", 0], "vae": ["3", 0], "width": width, "height": height,
            "length": length, "batch_size": 1, "audio_encoder_output": ["8", 0], "ref_image": ["9", 0]}},
        "12": {"class_type": "KSampler", "inputs": {
            "model": ["10", 0], "positive": ["11", 0], "negative": ["11", 1], "latent_image": ["11", 2],
            "seed": seed, "steps": STEPS, "cfg": CFG, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}},
        "14": {"class_type": "VAEDecode", "inputs": {"samples": ["12", 0], "vae": ["3", 0]}},
        "15": {"class_type": "CreateVideo", "inputs": {"images": ["14", 0], "fps": FPS, "audio": ["7", 0]}},
        "16": {"class_type": "SaveVideo", "inputs": {"video": ["15", 0], "filename_prefix": prefix, "format": "mp4", "codec": "h264"}},
    }


def run_comfy(graph: dict, timeout: float) -> Path:
    req = urllib.request.Request(COMFY_URL + "/prompt", json.dumps({"prompt": graph}).encode(), {"Content-Type": "application/json"})
    try:
        pid = json.load(urllib.request.urlopen(req, timeout=30))["prompt_id"]
    except urllib.error.HTTPError as e:
        raise RuntimeError("ComfyUI refused the lip sync job: " + e.read().decode()[:400]) from None
    deadline = time.time() + timeout
    while time.time() < deadline:
        hist = json.load(urllib.request.urlopen(f"{COMFY_URL}/history/{pid}", timeout=30))
        if pid in hist:
            status = hist[pid]["status"]
            if status.get("status_str") == "error":
                raise RuntimeError("ComfyUI lip sync failed: " + json.dumps(status)[-400:])
            for node in hist[pid]["outputs"].values():
                for kind in ("images", "videos", "gifs"):
                    for f in node.get(kind, []):
                        path = COMFY_HOME / "output" / f.get("subfolder", "") / f["filename"]
                        if path.exists():
                            return path
        time.sleep(4)
    raise RuntimeError("ComfyUI lip sync timed out.")


# ── The job ───────────────────────────────────────────────────────────────

def probe_size(path: Path) -> tuple[int, int]:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", str(path)],
        capture_output=True, text=True, check=True,
    ).stdout.strip().split(",")
    return int(out[0]), int(out[1])


def ff(*args: str) -> None:
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], check=True, timeout=600)


def render(clip: Path, audio: Path, out: Path, work: Path, seed: int | None = None, image: Path | None = None) -> float:
    """Make the talking shot: `clip` (the scene's own video) gives the character
    (its first frame is the reference still, unless `image` is given) and the
    framing; `audio` is the line. Writes `out` (MP4, picture + the line) and
    returns its length in seconds."""
    line_end = min(speech_end(audio), MAX_SECONDS)
    if line_end <= 0.2:
        raise RuntimeError("The voice line is silent; nothing to lip sync.")
    # The picture is cut at the last word; the settling glitch is cut off the head.
    keep = line_end + TAIL
    length = frames_for(keep + PAD)

    ref = work / "ref.png"
    if image is not None:
        shutil.copy(image, ref)
    else:
        ff("-i", str(clip), "-frames:v", "1", str(ref))
    w, h = probe_size(ref)
    portrait = h >= w
    width, height = (720, 1280) if portrait else (1280, 720)

    wav = work / "line.wav"
    ff("-i", str(audio), "-af", f"adelay={int(PAD * 1000)}:all=1", "-ar", "16000", "-ac", "1", str(wav))

    name = "s2v_" + uuid.uuid4().hex[:10]
    inputs = COMFY_HOME / "input"
    inputs.mkdir(parents=True, exist_ok=True)
    shutil.copy(ref, inputs / f"{name}.png")
    shutil.copy(wav, inputs / f"{name}.wav")
    try:
        made = run_comfy(
            workflow(f"{name}.png", f"{name}.wav", width, height, length,
                     seed if seed is not None else int(time.time()) % (2**31), "s2v/" + name),
            timeout=3600,
        )
    finally:
        for ext in ("png", "wav"):
            (inputs / f"{name}.{ext}").unlink(missing_ok=True)
    try:
        # Picture: from PAD (past the settling glitch) to the last word; the voice is the
        # original line, which starts at 0 there, at full quality, faded out over its
        # last 80 ms so the cut does not click.
        ff("-ss", f"{PAD:.3f}", "-i", str(made), "-i", str(audio), "-map", "0:v", "-map", "1:a", "-t", f"{keep:.3f}",
           "-af", f"afade=t=out:st={max(0.0, keep - 0.08):.3f}:d=0.08",
           "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", str(out))
    finally:
        made.unlink(missing_ok=True)
    return keep
