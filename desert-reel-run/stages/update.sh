#!/usr/bin/env bash
set -euo pipefail
git -C "$HOME/dr-src" pull -q && echo "scripts updated to $(git -C "$HOME/dr-src" rev-parse --short HEAD)"
bash "$HOME/dr-src/desert-reel-run/stages/trim.sh" || true
bash "$HOME/dr-src/desert-reel-run/stages/report.sh" 2>/dev/null | sed -n '/== df/,/== top of/p' || true
