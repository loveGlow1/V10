#!/usr/bin/env bash
# Adds the face check (insightface) to the GPU engine: after a clip is animated
# from a picture of a person, the server compares the face in it with the
# picture and makes the clip again when it has drifted into someone else.
# Small (about 1 GB with the model) and CPU-only; safe to run again.
#
#   cd ~/V10 && git pull && bash gpu/setup-face.sh
#
# update.sh runs it by itself when the environment is missing.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APP=~/qs-gpu
ENV="$APP/envs/faceid"
mkdir -p "$APP/envs"
cp "$HERE/face_runner.py" "$APP/"

[ -x "$ENV/bin/python" ] || python3 -m venv "$ENV"
"$ENV/bin/pip" install -q -U pip wheel
# A prebuilt wheel when there is one; the compiler is only a fallback.
"$ENV/bin/pip" install -q --only-binary=:all: insightface onnxruntime opencv-python-headless numpy \
  || { sudo -n apt-get install -y build-essential python3-dev >/dev/null; "$ENV/bin/pip" install -q insightface onnxruntime opencv-python-headless numpy; }

# The model (about 280 MB), fetched now rather than on the first clip.
"$ENV/bin/python" - <<PY
import os
from insightface.app import FaceAnalysis
app = FaceAnalysis(name="buffalo_l", root="$APP/faceid-models", providers=["CPUExecutionProvider"])
app.prepare(ctx_id=-1, det_size=(640, 640))
print("face model ready")
PY
echo "Face check installed."
