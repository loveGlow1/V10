#!/usr/bin/env bash
set -euo pipefail
mode=$(cat "$DR_WORK/.state/c_mode" 2>/dev/null || echo single)
"$HOME/venvs/qwen/bin/python" "$DR_SRC/frame_edit.py" --id c --n 4 --mode "$mode"
