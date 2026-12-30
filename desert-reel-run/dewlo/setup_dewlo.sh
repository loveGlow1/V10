#!/usr/bin/env bash
# Dewlo demo ad: Wan 2.2 S2V-14B (Apache-2.0) + Kokoro-82M (Apache-2.0). Clears other model weights first (117 GB disk).
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
say(){ echo "[dewlo-setup] $(date -u +%T) $*"; }
HF="$HOME/.local/bin/hf"
say "disk before: $(df -h / | tail -1)"
rm -rf "$HOME/models/ltx-2.5" "$HOME/.dr_ltx_dl_ok" "$HOME/LTX-2/.venv" "$HOME/.dr_ltx_env_ok" "$HOME/ACE-Step-1.5/.venv" "$HOME/.dr_ace_env_ok" "$HOME/models/qwen-edit" "$HOME/venvs/qwen" "$HOME/.cache/uv"
say "disk after clearing: $(df -h / | tail -1)"
command -v espeak-ng >/dev/null || { say "installing espeak-ng and ffmpeg"; sudo -n apt-get install -y -qq espeak-ng ffmpeg libsndfile1 >/dev/null; }
[ -d "$HOME/Wan2.2" ] || git clone -q --depth 1 https://github.com/Wan-Video/Wan2.2.git "$HOME/Wan2.2"
if [ ! -f "$HOME/.dw_env_ok" ]; then
  say "building the Wan environment"
  [ -x "$HOME/venvs/wan/bin/python" ] || uv venv -q --python 3.12 "$HOME/venvs/wan"
  export VIRTUAL_ENV="$HOME/venvs/wan"
  uv pip install -q torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128
  grep -v -i "flash_attn" "$HOME/Wan2.2/requirements.txt" > /tmp/wan_req.txt
  uv pip install -q -r /tmp/wan_req.txt
  uv pip install -q librosa decord einops peft soundfile "huggingface_hub[cli]" hf_transfer kokoro
  "$HOME/venvs/wan/bin/python" -c "import torch;x=torch.zeros(1).cuda();print('wan env: torch',torch.__version__,'cuda ok',torch.cuda.get_device_capability(0))"
  "$HOME/venvs/wan/bin/python" -c "import decord, librosa, kokoro; print('decord/librosa/kokoro import ok')"
  touch "$HOME/.dw_env_ok"
fi
if [ ! -f "$HOME/.dw_dl_ok" ]; then
  say "downloading Wan2.2-S2V-14B (about 49 GB)"
  HF_HUB_ENABLE_HF_TRANSFER=1 "$HF" download Wan-AI/Wan2.2-S2V-14B --local-dir "$HOME/models/wan-s2v" >/dev/null
  touch "$HOME/.dw_dl_ok"
fi
say "downloading Kokoro-82M (0.4 GB)"
HF_HUB_ENABLE_HF_TRANSFER=1 "$HF" download hexgrad/Kokoro-82M >/dev/null
say "READY. disk: $(df -h / | tail -1)"
