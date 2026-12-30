#!/usr/bin/env bash
# Installs the two model stacks ONE AT A TIME, because this instance's disk (117 GB) cannot hold both.
#   Phase 1 (no chosen frames yet):  Qwen-Image-Edit-2511 environment + weights, for frames C and D.
#   Phase 2 (frames C and D chosen): deletes Qwen to free the room, then LTX-2.5 environment + weights, for the clips.
# Safe to run again: downloads resume.
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
W="${DR_WORK:-$HOME/desert-reel}"
say(){ echo "[setup] $(date -u +%T) $*"; }
HF="$HOME/.local/bin/hf"; [ -x "$HF" ] || HF="$HOME/venvs/qwen/bin/hf"
say "GPU:  $(nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader)"
say "disk: $(df -h / | tail -1)"
command -v ffmpeg >/dev/null || { say "installing ffmpeg"; sudo -n apt-get install -y -qq ffmpeg >/dev/null; }
command -v uv >/dev/null || { say "installing uv"; curl -LsSf https://astral.sh/uv/install.sh | sh; }
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"

if grep -q caption "$W/refs/music_prompt.txt" 2>/dev/null; then
  say "PHASE 3: music (ACE-Step 1.5, open source, MIT)"
  # Room: the video ENVIRONMENT goes (it is rebuilt in a few minutes if ever needed; the video weights stay) and the package cache.
  rm -rf "$HOME/LTX-2/.venv" "$HOME/.dr_ltx_env_ok" "$HOME/.cache/uv"
  say "disk after clearing: $(df -h / | tail -1)"
  [ -d "$HOME/ACE-Step-1.5" ] || git clone -q --depth 1 https://github.com/ACE-Step/ACE-Step-1.5.git "$HOME/ACE-Step-1.5"
  if [ ! -f "$HOME/.dr_ace_env_ok" ]; then
    say "building the ACE-Step environment (uv sync)"
    (cd "$HOME/ACE-Step-1.5" && uv sync -q)
    "$HOME/ACE-Step-1.5/.venv/bin/python" -c "import torch;x=torch.zeros(1).cuda();print('ace env: torch',torch.__version__,'cuda ok',torch.cuda.get_device_capability(0))"
    touch "$HOME/.dr_ace_env_ok"
  fi
  if [ ! -f "$HOME/.dr_ace_dl_ok" ]; then
    say "downloading ACE-Step 1.5 (about 10 GB)"
    HF_HUB_ENABLE_HF_TRANSFER=1 "$HF" download ACE-Step/Ace-Step1.5 --local-dir "$HOME/ACE-Step-1.5/checkpoints" >/dev/null
    touch "$HOME/.dr_ace_dl_ok"
  fi
  say "PHASE 3 READY (music). disk: $(df -h / | tail -1)"
  exit 0
fi

PH=$(cat "$W/refs/ch_phase.txt" 2>/dev/null || true)
if [ "$PH" = "dewlo" ]; then bash "$DR_SRC/dewlo/setup_dewlo.sh"; exit 0; fi
if [ "$PH" = "frames" ]; then
  say "CHAMPAGNE PHASE: frames. Clearing the video weights and the music environment to make room for Qwen"
  rm -rf "$HOME/models/ltx-2.5" "$HOME/.dr_ltx_dl_ok" "$HOME/LTX-2/.venv" "$HOME/.dr_ltx_env_ok" "$HOME/ACE-Step-1.5/.venv" "$HOME/.dr_ace_env_ok" "$HOME/.cache/uv"
  say "disk: $(df -h / | tail -1)"
fi
if [ "$PH" = "clips" ] || { [ -z "$PH" ] && [ -f "$W/images/frame_c.png" ] && [ -f "$W/images/frame_d.png" ]; }; then
  say "PHASE 2: frames C and D are chosen, so the image model is no longer needed"
  # the music environment (about 8 GB) goes to make room for the video one; the music weights stay
  rm -rf "$HOME/ACE-Step-1.5/.venv" "$HOME/.dr_ace_env_ok" "$HOME/.cache/uv"
  rm -rf "$HOME/models/qwen-edit" "$HOME/venvs/qwen" "$HOME/.dr_qwen_env_ok" "$HOME/.dr_qwen_dl_ok" "$HOME/.cache/huggingface/hub"
  say "disk after clearing Qwen: $(df -h / | tail -1)"
  [ -d "$HOME/LTX-2" ] || git clone -q --depth 1 https://github.com/Lightricks/LTX-2 "$HOME/LTX-2"
  if [ ! -f "$HOME/.dr_ltx_env_ok" ]; then
    # `uv sync` cannot resolve this repo today: it pins the optional natten speed-up to a wheel server (whl.natten.org)
    # that now answers 404. natten is optional (the VAE falls back to another decoder), so the two packages are
    # installed straight into their own environment, and the pipeline is run from it (not through `uv run`, which syncs).
    say "building the LTX environment (the two packages, without the optional natten)"
    cd "$HOME/LTX-2"
    [ -x .venv/bin/python ] || uv venv -q --python 3.12 .venv
    VIRTUAL_ENV="$PWD/.venv" uv pip install -q -e packages/ltx-core -e packages/ltx-pipelines
    if ! .venv/bin/python -c "import torch;x=torch.zeros(1).cuda();print('ltx env: torch',torch.__version__,'cuda ok',torch.cuda.get_device_capability(0))"; then
      say "this torch has no kernels for this GPU: installing the CUDA 12.8 build into the LTX environment"
      VIRTUAL_ENV="$PWD/.venv" uv pip install -q --reinstall torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128
      .venv/bin/python -c "import torch;x=torch.zeros(1).cuda();print('ltx env after fix: torch',torch.__version__,'cuda ok')"
    fi
    .venv/bin/python -c "import ltx_pipelines.distilled; print('ltx_pipelines imports ok')"
    cd "$HOME"
    touch "$HOME/.dr_ltx_env_ok"
  fi
  # A token handed over once, as a file (refs/hf_token.txt): log in with it, then delete the file at once.
  if [ -f "$W/refs/hf_token.txt" ]; then
    say "logging in to Hugging Face with the token that was handed over (the file is deleted right after)"
    "$HF" auth login --token "$(tr -d '[:space:]' < "$W/refs/hf_token.txt")" >/dev/null 2>&1 || say "that token was not accepted"
    rm -f "$W/refs/hf_token.txt"
  fi
  if ! "$HF" auth whoami >/dev/null 2>&1; then
    say "NEEDS_HF_LOGIN: run  ~/.local/bin/hf auth login  in the terminal, then start this stage again"; exit 3
  fi
  if [ ! -f "$HOME/.dr_ltx_dl_ok" ]; then
    say "downloading LTX-2.5 (about 71 GB)"
    HF_HUB_ENABLE_HF_TRANSFER=1 "$HF" download Lightricks/LTX-2.5 \
      diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors \
      text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors \
      vae/ltx-2.5-video-vae-bf16.safetensors vae/ltx-2.5-audio-vae-bf16.safetensors \
      latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors \
      --local-dir "$HOME/models/ltx-2.5" >/dev/null
    touch "$HOME/.dr_ltx_dl_ok"
  fi
  say "PHASE 2 READY (LTX-2.5). disk: $(df -h / | tail -1)"
  exit 0
fi

say "PHASE 1: Qwen-Image-Edit-2511 for the frames"
if [ ! -f "$HOME/.dr_qwen_env_ok" ]; then
  say "building the Qwen environment"
  [ -x "$HOME/venvs/qwen/bin/python" ] || uv venv -q --python 3.12 "$HOME/venvs/qwen"
  VIRTUAL_ENV="$HOME/venvs/qwen" uv pip install -q torch torchvision --index-url https://download.pytorch.org/whl/cu128
  VIRTUAL_ENV="$HOME/venvs/qwen" uv pip install -q "git+https://github.com/huggingface/diffusers" transformers accelerate safetensors sentencepiece pillow "huggingface_hub[cli]" hf_transfer
  "$HOME/venvs/qwen/bin/python" -c "import torch;x=torch.zeros(1).cuda();print('qwen env: torch',torch.__version__,'cuda ok on',torch.cuda.get_device_name(0),torch.cuda.get_device_capability(0))"
  touch "$HOME/.dr_qwen_env_ok"
fi
if [ ! -f "$HOME/.dr_qwen_dl_ok" ]; then
  say "downloading Qwen-Image-Edit-2511 (about 57 GB)"
  HF_HUB_ENABLE_HF_TRANSFER=1 "$HF" download Qwen/Qwen-Image-Edit-2511 --local-dir "$HOME/models/qwen-edit" >/dev/null
  touch "$HOME/.dr_qwen_dl_ok"
fi
say "PHASE 1 READY (Qwen-Image-Edit, $(du -sh "$HOME/models/qwen-edit" | cut -f1)). disk: $(df -h / | tail -1)"
