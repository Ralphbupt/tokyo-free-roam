#!/usr/bin/env bash
# Renders every baked shot to frames, then joins them into one video. For the render machine:
#
#   tools/render-trailer.sh <blender> <root> <out> [more arguments for blender_scene.py]
#
# <root> holds city.glb, scene.json, models/ and shots/*.json (from tools/export-blender.mjs and
# tools/bake-shots.mjs). Each shot becomes <out>/<shot>/00000.png ... and <out>/<shot>.mp4, and all of
# them together <out>/trailer.mp4. It can be stopped and run again: finished frames are kept.
#
#   tools/render-trailer.sh ~/blender/blender job out --width 2560 --height 1440 --samples 128
#   tools/render-trailer.sh ~/blender/blender job preview --width 640 --height 360 --samples 16 --frames ::4
set -euo pipefail
BLENDER=$1 ROOT=$2 OUT=$3
shift 3
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$OUT"
: > "$OUT/shots.txt"
step=1
for ((i = 1; i <= $#; i++)); do
  if [[ ${!i} == --frames ]]; then
    j=$((i + 1))
    last=${!j##*:}
    [[ ${!j} == *:*:* && -n $last ]] && step=$last
  fi
done
for shot in "$ROOT"/shots/*.json; do
  name=$(basename "$shot" .json)
  echo "== $name"
  if ! "$BLENDER" -b --python "$HERE/blender_scene.py" -- --root "$ROOT" --shot "$shot" --out-dir "$OUT/$name" "$@" > "$OUT/$name.log" 2>&1; then
    tail -n 25 "$OUT/$name.log"
    exit 1
  fi
  grep '^\[scene' "$OUT/$name.log" | tail -n 3
  fps=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["fps"] / int(sys.argv[2]))' "$shot" "$step")
  ffmpeg -y -loglevel error -framerate "$fps" -pattern_type glob -i "$OUT/$name/*.png" -vf "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p" -c:v libx264 -crf 14 -preset slow -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv "$OUT/$name.mp4"
  echo "file '$name.mp4'" >> "$OUT/shots.txt"
done
ffmpeg -y -loglevel error -f concat -safe 0 -i "$OUT/shots.txt" -c copy "$OUT/trailer.mp4"
echo "done: $OUT/trailer.mp4"
