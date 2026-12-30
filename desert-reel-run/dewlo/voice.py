#!/usr/bin/env python3
"""Dewlo demo: stock Kokoro voices read the three script lines. Writes out/dewlo/voice/<voice>_shot<n>.wav (24 kHz)."""
import json
import os
from pathlib import Path

import numpy as np
import soundfile as sf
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
