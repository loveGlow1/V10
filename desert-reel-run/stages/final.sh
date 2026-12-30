#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
if grep -q '"s2v"' "$DR_WORK/refs/dw_job.json" 2>/dev/null; then
  "$HOME/venvs/wan/bin/python" "$DR_SRC/dewlo/run_s2v.py"; exit 0
fi
if grep -q '"clips"' "$DR_WORK/refs/ch_job.json" 2>/dev/null; then
  python3 "$DR_SRC/champagne/ch_clips.py"; exit 0
fi
python3 "$DR_SRC/make_clips.py" --kind final --only "${DR_ONLY:-b,a,cd}"
