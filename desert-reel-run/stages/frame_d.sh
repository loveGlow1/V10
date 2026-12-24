#!/usr/bin/env bash
set -euo pipefail
[ -f "$DR_WORK/images/frame_c.png" ] || { echo "frame D needs the chosen frame C (images/frame_c.png)"; exit 4; }
"$HOME/venvs/qwen/bin/python" "$DR_SRC/frame_edit.py" --id d --n 4 --mode single
