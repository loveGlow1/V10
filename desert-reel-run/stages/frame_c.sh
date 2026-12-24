#!/usr/bin/env bash
set -euo pipefail
# Once a frame C has been chosen (images/frame_c.png exists), running this again WIDENS it: same man, camera pulled back so the whole car shows.
if [ -f "$DR_WORK/images/frame_c.png" ]; then
  "$HOME/venvs/qwen/bin/python" "$DR_SRC/frame_edit.py" --id c --n 2 --mode wide --start 5
else
  mode=$(cat "$DR_WORK/.state/c_mode" 2>/dev/null || echo single)
  "$HOME/venvs/qwen/bin/python" "$DR_SRC/frame_edit.py" --id c --n 4 --mode "$mode"
fi
