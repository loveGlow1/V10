#!/usr/bin/env bash
# Run once on the box: from now on the GPU server updates itself from the repo
# every time it starts (including when the app wakes the box). Safe to run again.
#
#   cd ~/V10 && git pull -q && bash gpu/enable-auto-update.sh
#
# To undo: sudo rm /etc/systemd/system/qs-gpu.service.d/auto-update.conf && sudo systemctl daemon-reload
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
APP=~/qs-gpu
mkdir -p "$APP"
install -m 755 "$HERE/update.sh" "$APP/update.sh"
sudo mkdir -p /etc/systemd/system/qs-gpu.service.d
sudo tee /etc/systemd/system/qs-gpu.service.d/auto-update.conf >/dev/null <<UNIT
[Service]
# The leading "-" lets the server start even if the update fails.
ExecStartPre=-$APP/update.sh
# Room for a first pip install of new libraries.
TimeoutStartSec=900
UNIT
sudo systemctl daemon-reload
echo "Auto-update is on: the server now updates itself from the repo each time it starts."
