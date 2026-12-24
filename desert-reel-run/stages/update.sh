#!/usr/bin/env bash
set -euo pipefail
git -C "$HOME/dr-src" pull -q && echo "scripts updated to $(git -C "$HOME/dr-src" rev-parse --short HEAD)"
[ -f "$HOME/dr-src/desert-reel-run/stages/report.sh" ] && bash "$HOME/dr-src/desert-reel-run/stages/report.sh" || true
