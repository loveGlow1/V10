#!/usr/bin/env python3
"""Dewlo demo: stock Kokoro voices read the three script lines. Writes out/dewlo/voice/<voice>_shot<n>.wav (24 kHz)."""
import json
import os
from pathlib import Path

import numpy as np
import soundfile as sf
import subprocess
import sys

try:
    import spacy
    spacy.load("en_core_web_sm")
except Exception:
    import spacy
    v = ".".join(spacy.__version__.split(".")[:2])
    ver = {"3.7": "3.7.1", "3.8": "3.8.0"}.get(v, v + ".0")
    url = f"https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-{ver}/en_core_web_sm-{ver}-py3-none-any.whl"
    print("[voice] installing the English text model", url, flush=True)
    env = dict(os.environ, VIRTUAL_ENV=str(Path.home() / "venvs/wan"))
    subprocess.run([str(Path.home() / ".local/bin/uv"), "pip", "install", "-q", url], check=True, env=env)
from kokoro import KPipeline

W = Path(os.environ["DR_WORK"])
job = json.loads((W / "refs/dw_job.json").read_text())["voice"]
LINES = {1: "Skin feeling tight by lunchtime? Watch this.",
         2: "This is Dewlo, a light everyday moisturiser.",
         3: "Try it as the last step of your morning routine."}
out = W / "out/dewlo/voice"
out.mkdir(parents=True, exist_ok=True)
pipe = KPipeline(lang_code=job.get("lang", "a"))
for voice in job["voices"]:
    for n, text in LINES.items():
        chunks = [np.asarray(a) for _, _, a in pipe(text, voice=voice, speed=job.get("speed", 1.0))]
        audio = np.concatenate(chunks)
        sf.write(out / f"{voice}_shot{n}.wav", audio, 24000)
        print(f"[voice] {voice} shot {n}: {len(audio) / 24000:.1f}s", flush=True)
print("[voice] done", flush=True)
