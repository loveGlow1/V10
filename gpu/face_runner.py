"""How much the person in a clip still looks like the person in a picture.

Runs in its own small Python environment (envs/faceid, see setup-face.sh) so
its libraries never touch the video models'. Prints one JSON line:

  {"score": 0.71, "frames": 6, "faces": 6}

score is the median ArcFace similarity (insightface buffalo_l, 1.0 = the same
face, a different person is usually under 0.3) between the largest face in the
reference picture and the largest face in each sampled frame; null when there
is no face to judge (a product shot, a face turned away): nothing to decide.
"""
import argparse
import json
import os
import sys

import cv2
import numpy as np


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--reference", required=True)
    ap.add_argument("--video", required=True)
    ap.add_argument("--models", required=True)
    ap.add_argument("--samples", type=int, default=6)
    args = ap.parse_args()

    from insightface.app import FaceAnalysis

    app = FaceAnalysis(name="buffalo_l", root=args.models, providers=["CPUExecutionProvider"])
    app.prepare(ctx_id=-1, det_size=(640, 640))

    def face_of(image):
        faces = app.get(image)
        if not faces:
            return None
        return max(faces, key=lambda f: (f.bbox[2] - f.bbox[0]) * (f.bbox[3] - f.bbox[1]))

    ref_image = cv2.imread(args.reference)
    ref = face_of(ref_image) if ref_image is not None else None
    cap = cv2.VideoCapture(args.video)
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    scores, frames = [], 0
    if ref is not None and total > 0:
        for k in range(args.samples):
            cap.set(cv2.CAP_PROP_POS_FRAMES, int((k + 0.5) * total / args.samples))
            ok, frame = cap.read()
            if not ok:
                continue
            frames += 1
            face = face_of(frame)
            if face is not None:
                scores.append(float(np.dot(ref.normed_embedding, face.normed_embedding)))
    cap.release()
    # Two faces seen at least, or there is not enough to judge by.
    score = round(float(np.median(scores)), 3) if len(scores) >= 2 else None
    print(json.dumps({"score": score, "frames": frames, "faces": len(scores)}))


if __name__ == "__main__":
    main()
