#!/usr/bin/env bash
# This instance has a 117 GB disk and ships FOUR CUDA toolkits (about 40 GB). PyTorch brings its own CUDA runtime,
# so keep only 12.8 (the build the cu128 wheels match, and the compiler if an extension has to be built).
set -uo pipefail
echo "[trim] before: $(df -h / | tail -1)"
for v in 12.9 13.0 13.2; do
  if [ -d "/usr/local/cuda-$v" ]; then echo "[trim] removing /usr/local/cuda-$v ($(du -sh /usr/local/cuda-$v 2>/dev/null | cut -f1))"; sudo -n rm -rf "/usr/local/cuda-$v"; fi
done
sudo -n find /usr/local -maxdepth 1 -xtype l -print -delete 2>/dev/null | sed 's/^/[trim] dangling link removed: /'
[ -d /usr/local/cuda-12.8 ] && sudo -n ln -sfn /usr/local/cuda-12.8 /usr/local/cuda && echo "[trim] /usr/local/cuda -> $(readlink /usr/local/cuda)"
sudo -n apt-get clean 2>/dev/null; sudo -n journalctl --vacuum-size=50M >/dev/null 2>&1
echo "[trim] after:  $(df -h / | tail -1)"
nvidia-smi --query-gpu=name,driver_version --format=csv,noheader
