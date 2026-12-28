#!/usr/bin/env bash
set -euo pipefail
if [ -f "$DR_WORK/refs/ch_trim.json" ]; then bash "$DR_SRC/champagne/ch_assemble.sh"; exit 0; fi
cp "$DR_SRC/assemble.sh" "$DR_WORK/assemble.sh"
[ -f "$DR_WORK/.state/trim.env" ] && . "$DR_WORK/.state/trim.env"
cd "$DR_WORK" && bash assemble.sh
