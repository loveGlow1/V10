#!/usr/bin/env bash
# Champagne reel: trims each shot as refs/ch_trim.json says ({"1": [start, length], ...}), hard cuts, 1080x1920 30 fps.
# Optional refs/ch_music.wav is mixed under the shots (the shots' own sound stays).
set -euo pipefail
cd "$DR_WORK"; mkdir -p out/ch
python3 - <<'PY'
import json, subprocess, os
trim = json.load(open("refs/ch_trim.json"))
order = [str(i) for i in range(1, 11)]
ins, parts = [], []
for k, n in enumerate(order):
    st, ln = trim[n]
    src = f"clips/ch_{n}.mp4"
    seg = f"out/ch/seg_{n}.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(st), "-t", str(ln), "-i", src,
                    "-vf", "scale=1080:1920:flags=lanczos,fps=30,setsar=1", "-af", "aresample=48000,aformat=channel_layouts=stereo",
                    "-c:v", "libx264", "-crf", "16", "-preset", "slow", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", seg], check=True)
    parts.append(seg)
open("out/ch/list.txt", "w").write("".join(f"file '{os.path.abspath(p)}'\n" for p in parts))
PY
ffmpeg -v error -y -f concat -safe 0 -i out/ch/list.txt -c copy out/ch/reel_nomusic.mp4
if [ -f refs/ch_music.wav ]; then
  D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 out/ch/reel_nomusic.mp4)
  ffmpeg -v error -y -i out/ch/reel_nomusic.mp4 -i refs/ch_music.wav -filter_complex "[1:a]atrim=0:$D,asetpts=PTS-STARTPTS[m];[0:a][m]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-15:TP=-1.5:LRA=9[a]" -map 0:v -map "[a]" -c:v copy -c:a aac -b:a 192k -movflags +faststart out/ch/reel.mp4
else
  ffmpeg -v error -y -i out/ch/reel_nomusic.mp4 -af "loudnorm=I=-16:TP=-1.5:LRA=11" -c:v copy -c:a aac -b:a 192k -movflags +faststart out/ch/reel.mp4
fi
ffprobe -v error -show_entries stream=codec_type,width,height,duration -of compact out/ch/reel.mp4
