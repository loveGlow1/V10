#!/usr/bin/env bash
# Installs both model stacks and downloads the weights. Safe to run again: it resumes.
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
say(){ echo "[setup] $(date -u +%T) $*"; }
say "GPU:  $(nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader)"
say "disk: $(df -h "$HOME" | tail -1)"
command -v ffmpeg >/dev/null || { say "installing ffmpeg"; sudo -n apt-get install -y -qq ffmpeg >/dev/null; }
command -v uv >/dev/null || { say "installing uv"; curl -LsSf https://astral.sh/uv/install.sh | sh; }
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"

# 1. Image editing: Qwen-Image-Edit-2511 (needs diffusers from git, per its model card)
if [ ! -f "$HOME/.dr_qwen_env_ok" ]; then
  say "building the Qwen environment"
  [ -x "$HOME/venvs/qwen/bin/python" ] || uv venv -q --python 3.12 "$HOME/venvs/qwen"
  VIRTUAL_ENV="$HOME/venvs/qwen" uv pip install -q torch torchvision --index-url https://download.pytorch.org/whl/cu128
  VIRTUAL_ENV="$HOME/venvs/qwen" uv pip install -q "git+https://github.com/huggingface/diffusers" transformers accelerate safetensors sentencepiece pillow "huggingface_hub[cli]" hf_transfer
  "$HOME/venvs/qwen/bin/python" -c "import torch;x=torch.zeros(1).cuda();print('qwen env: torch',torch.__version__,'cuda ok on',torch.cuda.get_device_name(0),torch.cuda.get_device_capability(0))"
  touch "$HOME/.dr_qwen_env_ok"
fi
HF="$HOME/venvs/qwen/bin/hf"
if [ ! -f "$HOME/models/qwen-edit/model_index.json" ] || [ ! -f "$HOME/.dr_qwen_dl_ok" ]; then
  say "downloading Qwen-Image-Edit-2511"
  HF_HUB_ENABLE_HF_TRANSFER=1 "$HF" download Qwen/Qwen-Image-Edit-2511 --local-dir "$HOME/models/qwen-edit" >/dev/null
  touch "$HOME/.dr_qwen_dl_ok"
fi
say "Qwen-Image-Edit ready ($(du -sh "$HOME/models/qwen-edit" | cut -f1))"

# 2. Video: LTX-2.5 through its own pipelines package
[ -d "$HOME/LTX-2" ] || git clone -q --depth 1 https://github.com/Lightricks/LTX-2 "$HOME/LTX-2"
if [ ! -f "$HOME/.dr_ltx_env_ok" ]; then
  say "building the LTX environment (uv sync)"
  (cd "$HOME/LTX-2" && uv sync -q)
  if ! (cd "$HOME/LTX-2" && uv run python -c "import torch;x=torch.zeros(1).cuda();print('ltx env: torch',torch.__version__,'cuda ok',torch.cuda.get_device_capability(0))"); then
    say "this torch has no kernels for this GPU: installing the CUDA 12.8 build into the LTX environment"
    (cd "$HOME/LTX-2" && uv pip install -q --reinstall torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128)
    (cd "$HOME/LTX-2" && uv run python -c "import torch;x=torch.zeros(1).cuda();print('ltx env after fix: torch',torch.__version__,'cuda ok')")
  fi
  touch "$HOME/.dr_ltx_env_ok"
fi

# 3. LTX-2.5 weights are gated: they need the owner's Hugging Face login and accepted terms
if ! "$HF" auth whoami >/dev/null 2>&1; then
  say "NEEDS_HF_LOGIN: run  ~/.local/bin/hf auth login  in the terminal, accept the terms at https://huggingface.co/Lightricks/LTX-2.5 , then start this stage again"
  exit 3
fi
if [ ! -f "$HOME/.dr_ltx_dl_ok" ]; then
  say "downloading LTX-2.5 (about 72 GB)"
  HF_HUB_ENABLE_HF_TRANSFER=1 "$HF" download Lightricks/LTX-2.5 \
    diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors \
    text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors \
    vae/ltx-2.5-video-vae-bf16.safetensors \
    vae/ltx-2.5-audio-vae-bf16.safetensors \
    latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors \
    --local-dir "$HOME/models/ltx-2.5" >/dev/null
  touch "$HOME/.dr_ltx_dl_ok"
fi
say "ALL READY. disk: $(df -h "$HOME" | tail -1)"
