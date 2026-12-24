#!/usr/bin/env bash
# Repurposed (the separate draft pass was skipped): RE-ROLL a final clip with the seed set by POST /seed/<clip>/<n>.
# Default is clip C+D (the turn-around needs another try); the previous file is kept as clips/clip_cd_prev_<n>.mp4.
set -euo pipefail
python3 "$DR_SRC/make_clips.py" --kind final --only "${DR_ONLY:-cd}" --force
