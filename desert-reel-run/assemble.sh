#!/usr/bin/env bash
# Joins the three clips with hard cuts into out/final.mp4 (1080x1920, 30 fps).
# Each value is "start seconds:length to keep". Override like: B=0.8:4 ./assemble.sh
set -euo pipefail
cd "$(dirname "$0")"
A=${A:-0:2}; B=${B:-1:4}; CD=${CD:-0:7}
# Clip A starts from the in-car window shot, whose tinted glass makes it dark (41% of its pixels). Lift it a little: "not dark, highly luxurious".
GRADE_A=${GRADE_A:-eq=gamma=1.28:brightness=0.035:saturation=1.08:contrast=1.04}
mkdir -p out .parts; : > .parts/list.txt
part(){ # name start:length
  local f="clips/$1.mp4" s="${2%%:*}" d="${2##*:}" v="scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1,format=yuv420p"
  [ "$1" = clip_a ] && v="scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1,$GRADE_A,format=yuv420p"
  [ -f "$f" ] || { echo "Missing $f" >&2; exit 1; }
  if [ -n "$(ffprobe -v error -select_streams a -show_entries stream=index -of csv=p=0 "$f")" ]; then
    ffmpeg -v error -y -ss "$s" -i "$f" -t "$d" -vf "$v" -af "aresample=48000,apad" -ac 2 -c:v libx264 -crf 16 -c:a aac -b:a 192k ".parts/$1.mp4"
  else
    ffmpeg -v error -y -ss "$s" -i "$f" -f lavfi -i anullsrc=r=48000:cl=stereo -t "$d" -map 0:v -map 1:a -vf "$v" -c:v libx264 -crf 16 -c:a aac -b:a 192k ".parts/$1.mp4"
  fi
  echo "file '$1.mp4'" >> .parts/list.txt
}
part clip_a "$A"; part clip_b "$B"; part clip_cd "$CD"
ffmpeg -v error -y -f concat -safe 0 -i .parts/list.txt -c:v libx264 -crf 17 -preset slow -pix_fmt yuv420p -af "loudnorm=I=-16:TP=-1.5:LRA=11" -c:a aac -b:a 192k -ar 48000 -movflags +faststart out/final.mp4
ffprobe -v error -show_entries format=duration:stream=codec_type,width,height,r_frame_rate -of compact out/final.mp4
