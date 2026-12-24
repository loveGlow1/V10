#!/usr/bin/env bash
# Repurposed (the separate draft pass was skipped): RE-ROLL a final clip with the seed set by POST /seed/<clip>/<n>.
# Default is clip B; the previous file is kept as clips/clip_b_prev_<n>.mp4.
set -euo pipefail
python3 "$DR_SRC/make_clips.py" --kind final --only "${DR_ONLY:-b}" --force
