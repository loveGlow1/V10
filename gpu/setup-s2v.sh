#!/usr/bin/env bash
# Adds Wan 2.2 S2V lip sync to the GPU engine: a local ComfyUI (its own Python
# environment) with the four S2V model files, run as the `qs-comfy` service.
# Once it is up, /v1/lipsync uses Wan 2.2 S2V (the whole face moves with the
# line) instead of LatentSync. LatentSync stays as the fallback.
#
#   cd ~/V10 && git pull && bash gpu/setup-s2v.sh
#
# About 30 GB (S2V 16 GB, text encoder 7 GB, audio encoder 0.6 GB, ComfyUI and
# its libraries). Safe to run again. GPU_LIPSYNC_ENGINE=latentsync in
# ~/qs-gpu/qs-gpu.env turns S2V off again without uninstalling anything.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APP=~/qs-gpu
COMFY="$APP/ComfyUI"
mkdir -p "$APP"
cp "$HERE/server.py" "$HERE/s2v.py" "$APP/"

free=$(df --output=avail -BG "$APP" | tail -1 | tr -dc 0-9)
if [ "$free" -lt 40 ]; then
  echo "Only ${free}G free on the disk; S2V needs about 30G plus room to work. Nothing installed."
  exit 1
fi

sudo apt-get install -y ffmpeg git >/dev/null
[ -d "$COMFY" ] || git clone --depth 1 https://github.com/comfyanonymous/ComfyUI "$COMFY"
cd "$COMFY"
[ -d venv ] || python3 -m venv venv
. venv/bin/activate
pip install -q -U pip wheel
pip install -q torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128
pip install -q -r requirements.txt

H=https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files
H21=https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files
dl() { [ -s "$2" ] || curl -fL -C - --retry 5 -o "$2" "$1"; ls -la "$2"; }
mkdir -p models/diffusion_models models/text_encoders models/vae models/audio_encoders
dl "$H/diffusion_models/wan2.2_s2v_14B_fp8_scaled.safetensors" models/diffusion_models/wan2.2_s2v_14B_fp8_scaled.safetensors
dl "$H/audio_encoders/wav2vec2_large_english_fp16.safetensors" models/audio_encoders/wav2vec2_large_english_fp16.safetensors
dl "$H/vae/wan_2.1_vae.safetensors" models/vae/wan_2.1_vae.safetensors
dl "$H21/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors" models/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors

# --disable-smart-memory: the model leaves the GPU after each job, so the
# diffusers pipelines in server.py get the memory back.
sudo tee /etc/systemd/system/qs-comfy.service >/dev/null <<UNIT
[Unit]
Description=QuickStark ComfyUI (Wan 2.2 S2V lip sync)
After=network-online.target

[Service]
User=$USER
WorkingDirectory=$COMFY
ExecStart=$COMFY/venv/bin/python main.py --listen 127.0.0.1 --port 8188 --disable-smart-memory
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now qs-comfy
sudo systemctl restart qs-gpu
sleep 10
curl -fsS localhost:8000/health && echo
echo "Done. \"lipsync_engine\":\"s2v\" above means lip sync now uses Wan 2.2 S2V."
