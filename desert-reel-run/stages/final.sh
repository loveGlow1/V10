#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
python3 "$DR_SRC/make_clips.py" --kind final --only "${DR_ONLY:-b,a,cd}"
