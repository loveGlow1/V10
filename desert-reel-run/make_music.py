#!/usr/bin/env python3
"""Makes candidate music tracks with ACE-Step 1.5 (open source, MIT) from refs/music_prompt.txt (JSON).

  {"caption": "...", "duration": 12, "bpm": 100, "keyscale": "D minor", "seeds": [11, 22, 33]}

Runs from the ACE-Step environment. Writes out/music/s<seed>/*.wav. API as documented in the repository's
docs/en/INFERENCE.md (GenerationParams, GenerationConfig, generate_music).
"""
import json
import os
import sys
import time
from pathlib import Path

ROOT = Path.home() / "ACE-Step-1.5"
W = Path(os.environ["DR_WORK"])
sys.path.insert(0, str(ROOT))
os.chdir(ROOT)

from acestep.handler import AceStepHandler  # noqa: E402
from acestep.inference import GenerationConfig, GenerationParams, generate_music  # noqa: E402
from acestep.llm_inference import LLMHandler  # noqa: E402

spec = json.loads((W / "refs/music_prompt.txt").read_text())
t0 = time.time()
dit = AceStepHandler()
llm = LLMHandler()
print("[music] loading the diffusion model ...", flush=True)
dit.initialize_service(project_root=str(ROOT), config_path="acestep-v15-turbo", device="cuda")
print("[music] loading the language model ...", flush=True)
llm.initialize(checkpoint_dir=str(ROOT / "checkpoints"), lm_model_path="acestep-5Hz-lm-1.7B", backend="pt", device="cuda")
print(f"[music] loaded in {time.time() - t0:.0f}s", flush=True)

out = W / "out" / "music"
out.mkdir(parents=True, exist_ok=True)
for seed in spec["seeds"]:
    t = time.time()
    params = GenerationParams(
        caption=spec["caption"], lyrics="[Instrumental]", instrumental=True,
        bpm=spec.get("bpm"), keyscale=spec.get("keyscale", ""), duration=float(spec["duration"]),
        inference_steps=8, seed=int(seed), thinking=True,
    )
    config = GenerationConfig(batch_size=1, audio_format="wav")
    result = generate_music(dit, llm, params, config, save_dir=str(out / f"s{seed}"))
    if not result.success:
        print(f"[music] seed {seed} FAILED: {result.error}", flush=True)
        sys.exit(5)
    import shutil
    for a in result.audios:
        dst = W / "out" / f"music_{seed}.wav"
        shutil.copy(a["path"], dst)
        print(f"[music] seed {seed} done in {time.time() - t:.0f}s -> {dst.name}", flush=True)
print("[music] all done", flush=True)
