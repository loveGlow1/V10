#!/usr/bin/env bash
# Installs the QuickStark GPU engine on a fresh GPU box (the Brev H200) and
# starts it as a service on port 8000. Safe to run again.
#
#   git clone -b claude/gpu-open-models https://github.com/loveGlow1/V10 && bash V10/gpu/setup.sh
#
# Downloads about 400 GB of open model weights (needs a 500 GB disk); on a fast
# link, 30–60 minutes. GPU_ENABLE_HUNYUAN=0 in qs-gpu.env skips HunyuanVideo 1.5 (53 GB).
# Prints the GPU_ENGINE_TOKEN to set on the app at the end.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APP=~/qs-gpu
mkdir -p "$APP"
cp "$HERE/server.py" "$HERE/requirements.txt" "$HERE/music_runner.py" "$HERE/s2v.py" "$APP/"

sudo apt-get update -y
sudo apt-get install -y python3-venv python3-dev ffmpeg git espeak-ng
# cloudflared: the box's own tunnel to the internet (see server.py, Tunnel).
if ! command -v cloudflared >/dev/null; then
  curl -fsSL -o /tmp/cloudflared.deb https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb
  sudo dpkg -i /tmp/cloudflared.deb && rm -f /tmp/cloudflared.deb
fi

cd "$APP"
[ -d .venv ] || python3 -m venv .venv
. .venv/bin/activate
pip install -U pip wheel
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu128
pip install -r requirements.txt

# The token the app sends. Kept across re-runs.
if [ ! -f "$APP/qs-gpu.env" ]; then
  echo "GPU_ENGINE_TOKEN=$(openssl rand -hex 32)" > "$APP/qs-gpu.env"
  chmod 600 "$APP/qs-gpu.env"
fi

# Weights, ahead of the first job so nobody waits on a download.
export HF_HUB_ENABLE_HF_TRANSFER=1
# Models this box no longer uses, from an earlier setup: HunyuanVideo (replaced
# by 1.5) and FLUX.1-schnell (Qwen-Image does all pictures). Freed first.
for old in models--hunyuanvideo-community--HunyuanVideo models--black-forest-labs--FLUX.1-schnell; do
  rm -rf ~/.cache/huggingface/hub/$old
done
REPOS="Wan-AI/Wan2.2-T2V-A14B-Diffusers Wan-AI/Wan2.2-I2V-A14B-Diffusers Lightricks/LTX-Video Qwen/Qwen-Image"
grep -q '^GPU_ENABLE_HUNYUAN=0' "$APP/qs-gpu.env" 2>/dev/null || REPOS="$REPOS hunyuanvideo-community/HunyuanVideo-1.5-Diffusers-720p_t2v"
for repo in $REPOS; do
  echo "== $repo"
  case "$repo" in
    # Only the diffusers layout, not the single-file checkpoints at the repo's
    # root (225 GB of them for LTX).
    Lightricks/LTX-Video)
      hf download "$repo" --exclude "*.safetensors" >/dev/null
      hf download "$repo" --include "*/*.safetensors" >/dev/null ;;
    *) hf download "$repo" >/dev/null ;;
  esac
  df -h ~ | tail -1
done

# The voice model (Kokoro, ~330 MB), and a first line in each language so its
# pronunciation dictionaries are in place before anyone waits on them.
hf download hexgrad/Kokoro-82M >/dev/null
python - <<'PY' || echo "Voice warm-up failed; voices will load on first use."
from server import speak
for v in ["af_heart", "bf_emma", "ef_dora", "ff_siwis", "hf_alpha", "pf_dora"]:
    print(v, len(speak("Hello, this is a test.", v, 1.0)), "bytes")
PY

sudo tee /etc/systemd/system/qs-gpu.service >/dev/null <<EOF
[Unit]
Description=QuickStark GPU engine
After=network-online.target

[Service]
User=$USER
WorkingDirectory=$APP
EnvironmentFile=$APP/qs-gpu.env
Environment=HF_HUB_ENABLE_HF_TRANSFER=1
ExecStart=$APP/.venv/bin/uvicorn server:app --host 0.0.0.0 --port 8000 --workers 1
Restart=always
RestartSec=5
# A restart waits for the scene on the GPU to finish (server.py, drain).
TimeoutStopSec=1260

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
# From now on the server updates itself from the repo each time it starts.
bash "$HERE/enable-auto-update.sh"
sudo systemctl enable --now qs-gpu
sudo systemctl restart qs-gpu

sleep 5
curl -fsS localhost:8000/health && echo
# Lip sync and music, in their own environments (skips itself if the disk is short).
bash "$HERE/setup-audio.sh" || echo "Lip sync and music were not installed; see above."

echo
echo "Done. Set these on the app (Vercel → Settings → Environment Variables):"
echo "  GPU_ENGINE_URL=<the https address Brev gives port 8000>"
grep GPU_ENGINE_TOKEN "$APP/qs-gpu.env" | sed 's/^/  /'
