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
# The terminal's python3 can be a venv without pip, so nothing here uses pip: uv installs the Hugging Face CLI.
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
command -v uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | sh
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
uv tool install -q "huggingface_hub[cli]" || echo "(could not install the hf CLI now; setup installs it later)"
pkill -f dr_server.py 2>/dev/null || true
PY=/usr/bin/python3; [ -x "$PY" ] || PY=python3
DR_WORK="$W" nohup "$PY" "$R/desert-reel-run/dr_server.py" > "$W/logs/server.log" 2>&1 &
sleep 2
curl -fsS localhost:8000/health && echo
echo "Server is up. Next, log in to Hugging Face once (paste your token when it asks):  ~/.local/bin/hf auth login"
