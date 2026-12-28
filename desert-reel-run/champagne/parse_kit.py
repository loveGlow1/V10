#!/usr/bin/env python3
"""Turns Champagne_tray_reel_kit.md into ch_shots.json (frames + shots). Run locally; the result is uploaded as data."""
import json, re, sys
md = open(sys.argv[1]).read()
LEN = {1: 4, 2: 4, 3: 4, 4: 3, 5: 3, 6: 6, 7: 4, 8: 4, 9: 6, 10: 4}
KEEP = {1: 2.2, 2: 2.3, 3: 1.7, 4: 1.3, 5: 0.7, 6: 3.2, 7: 2.5, 8: 2.4, 9: 2.9, 10: 1.6}
frames, shots = {}, []
for m in re.finditer(r"### Shot (\d+): (.*?)\n(.*?)(?=\n### Shot |\n## Cut it together)", md, re.S):
    n, title, body = int(m.group(1)), m.group(2), m.group(3)
    attach = re.search(r"Attach: (.*?)\. In Flow", body).group(1)
    refs = [x.strip().lower() for x in attach.split(",")]
    refs = [{"the tray": "tray"}.get(r, r) for r in refs]
    blocks = re.findall(r"\*\*(Start frame|End frame|Motion)\*\*\n\n```\n(.*?)\n```", body, re.S)
    d = {k: v for k, v in blocks}
    frames[f"{n}s"] = {"prompt": d["Start frame"], "refs": refs}
    if "End frame" in d:
        frames[f"{n}e"] = {"prompt": d["End frame"], "refs": refs}
    shots.append({"n": n, "title": title, "motion": d["Motion"], "seconds": LEN[n], "keep": KEEP[n], "end": "End frame" in d})
frames["ballroom2"] = {"refs": ["ballroom"], "prompt": (
    "Edit image 1. Keep the whole art-deco ballroom exactly as it is: the teal walls, brass sunburst, mirrors, chandeliers, marble floor, orchids, candles and the guests. "
    "Only change the woman in the gold sequin gown in the middle: dress her in a long black velvet gown instead, so nobody in the room wears gold. Keep the camera angle and the open marble floor in the foreground. "
    "Photorealistic, vertical 9:16, no text.")}
json.dump({"frames": frames, "shots": shots}, open(sys.argv[2], "w"), indent=1)
print(len(frames), "frames,", len(shots), "shots:", sorted(frames))
