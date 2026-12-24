#!/usr/bin/env bash
# Two uses of one stage name (the server's list is fixed):
#  - refs/music_prompt.txt exists:  make candidate music tracks with ACE-Step 1.5 (out/music/s<seed>/*.wav)
#  - otherwise:                     RE-ROLL a final video clip with the seed from POST /seed/<clip>/<n> (default clip C+D)
set -euo pipefail
if grep -q caption "$DR_WORK/refs/music_prompt.txt" 2>/dev/null; then
  PYTHONPATH="$HOME/ACE-Step-1.5" "$HOME/ACE-Step-1.5/.venv/bin/python" "$DR_SRC/make_music.py"
else
  python3 "$DR_SRC/make_clips.py" --kind final --only "${DR_ONLY:-cd}" --force
fi
