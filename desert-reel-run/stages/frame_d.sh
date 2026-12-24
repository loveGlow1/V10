#!/usr/bin/env bash
set -euo pipefail
[ -f "$DR_WORK/images/frame_c.png" ] || { echo "frame D needs the chosen frame C (images/frame_c.png)"; exit 4; }
# Once a frame D has been chosen (images/frame_d.png exists), running this again ADDS the second car to it.
if [ -f "$DR_WORK/images/frame_d.png" ]; then
  "$HOME/venvs/qwen/bin/python" "$DR_SRC/frame_edit.py" --id d --n 2 --mode addcar --start 3
else
  "$HOME/venvs/qwen/bin/python" "$DR_SRC/frame_edit.py" --id d --n 2 --mode single
fi
