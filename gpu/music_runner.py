"""One instrumental score with ACE-Step v1 (3.5B), run inside ~/qs-gpu/envs/acestep.

  python music_runner.py --prompt "warm lo-fi beat, piano" --seconds 45 --out DIR

Writes an audio file into DIR; gpu/server.py picks it up and encodes the MP3.
The weights (ACE-Step/ACE-Step-v1-3.5B) download on first use into the
Hugging Face cache, which setup-audio.sh fills ahead of time.
"""

import argparse
import os

from acestep.pipeline_ace_step import ACEStepPipeline

parser = argparse.ArgumentParser()
parser.add_argument("--prompt", required=True)
parser.add_argument("--seconds", type=float, required=True)
parser.add_argument("--out", required=True)
args = parser.parse_args()

# ACE-Step reads the prompt as comma-separated tags; "[instrumental]" as the
# lyrics keeps it free of vocals, which would talk over the voice-over.
tags = f"{args.prompt}, instrumental, background score, clean mix"
pipe = ACEStepPipeline(checkpoint_dir=None, dtype="bfloat16", torch_compile=False)
pipe(
    audio_duration=max(5.0, min(240.0, args.seconds)),
    prompt=tags,
    lyrics="[instrumental]",
    infer_step=60,
    guidance_scale=15.0,
    save_path=os.path.join(args.out, "music.wav"),
)
