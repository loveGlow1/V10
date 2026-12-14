#!/usr/bin/env bash
# Adds open-source lip sync (LatentSync 1.6) and music (ACE-Step v1) to the
# GPU engine. Run after gpu/setup.sh; safe to run again.
#
#   cd ~/V10 && git pull && bash gpu/setup-audio.sh
#
# Each gets its own Python 3.10 environment under ~/qs-gpu/envs, so their
# pinned libraries never touch the video models'. uv hard-links the one copy
# of PyTorch they share. About 25 GB in all.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APP=~/qs-gpu
cp "$HERE/server.py" "$HERE/music_runner.py" "$HERE/s2v.py" "$APP/"

free=$(df --output=avail -BG "$APP" | tail -1 | tr -dc 0-9)
if [ "$free" -lt 30 ]; then
  echo "Only ${free}G free on the disk; lip sync and music need about 25G plus room to work. Nothing installed."
  exit 1
fi

sudo apt-get install -y libgl1 >/dev/null
. "$APP/.venv/bin/activate"
pip install -q uv
export UV_LINK_MODE=hardlink UV_INDEX_STRATEGY=unsafe-best-match
uv python install 3.10
mkdir -p "$APP/envs"
TORCH="torch==2.5.1 torchvision==0.20.1 torchaudio==2.5.1 --index-url https://download.pytorch.org/whl/cu121"

echo "== LatentSync (lip sync)"
[ -d "$APP/LatentSync" ] || git clone --depth 1 https://github.com/bytedance/LatentSync "$APP/LatentSync"
[ -d "$APP/envs/latentsync" ] || uv venv -q --python 3.10 "$APP/envs/latentsync"
VIRTUAL_ENV="$APP/envs/latentsync" uv pip install -q $TORCH
# LatentSync pins mediapipe 0.10.11, which PyPI no longer has; the nearest
# published release takes its place.
echo "mediapipe==0.10.21" > "$APP/envs/latentsync-overrides.txt"
VIRTUAL_ENV="$APP/envs/latentsync" uv pip install -q -r "$APP/LatentSync/requirements.txt" --override "$APP/envs/latentsync-overrides.txt"
(cd "$APP/LatentSync" && hf download ByteDance/LatentSync-1.6 whisper/tiny.pt latentsync_unet.pt --local-dir checkpoints >/dev/null)
# The VAE LatentSync fetches on first use, ahead of time.
hf download stabilityai/sd-vae-ft-mse >/dev/null
df -h ~ | tail -1

echo "== ACE-Step (music)"
[ -d "$APP/envs/acestep" ] || uv venv -q --python 3.10 "$APP/envs/acestep"
VIRTUAL_ENV="$APP/envs/acestep" uv pip install -q $TORCH
VIRTUAL_ENV="$APP/envs/acestep" uv pip install -q "git+https://github.com/ace-step/ACE-Step.git"
# A first, short piece: downloads its weights (~8 GB) and proves it works.
rm -rf /tmp/qs-music-test && mkdir -p /tmp/qs-music-test
if "$APP/envs/acestep/bin/python" "$APP/music_runner.py" --prompt "calm acoustic guitar" --seconds 10 --out /tmp/qs-music-test >/tmp/qs-music-test.log 2>&1; then
  echo "Music test: $(find /tmp/qs-music-test -type f | head -1)"
else
  echo "Music test failed:"; tail -20 /tmp/qs-music-test.log
fi
df -h ~ | tail -1

sudo systemctl restart qs-gpu
sleep 8
curl -fsS localhost:8000/health && echo
echo "Done. \"lipsync\":true and \"music\":true above mean both are live."
