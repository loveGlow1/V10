#!/usr/bin/env bash
# One command, run once in the instance's Jupyter terminal:
#   DR_TOKEN=<token> bash <(curl -fsSL https://raw.githubusercontent.com/loveGlow1/v10/claude/desert-reel-run/desert-reel-run/bootstrap.sh)
# Fetches the scripts, starts the control server on port 8000, and puts the Hugging Face CLI on the path.
set -euo pipefail
: "${DR_TOKEN:?set DR_TOKEN=<the token you were given>}"
W="$HOME/desert-reel"; R="$HOME/dr-src"
mkdir -p "$W"/{images,refs,clips,out,logs,options,.state}
if [ -d "$R/.git" ]; then git -C "$R" pull -q; else git clone -q --depth 1 -b claude/desert-reel-run https://github.com/loveGlow1/v10 "$R"; fi
umask 077; printf '%s' "$DR_TOKEN" > "$W/.state/token"; umask 022
python3 -m pip install -q --user --break-system-packages huggingface_hub 2>/dev/null || python3 -m pip install -q --user huggingface_hub
export PATH="$HOME/.local/bin:$PATH"
pkill -f dr_server.py 2>/dev/null || true
DR_WORK="$W" nohup python3 "$R/desert-reel-run/dr_server.py" > "$W/logs/server.log" 2>&1 &
sleep 2
curl -fsS localhost:8000/health && echo
echo "Server is up. Next, log in to Hugging Face once (paste your token when it asks):  ~/.local/bin/hf auth login"
