#!/usr/bin/env bash
set -euo pipefail
cp "$DR_SRC/assemble.sh" "$DR_WORK/assemble.sh"
[ -f "$DR_WORK/.state/trim.env" ] && . "$DR_WORK/.state/trim.env"
cd "$DR_WORK" && bash assemble.sh
