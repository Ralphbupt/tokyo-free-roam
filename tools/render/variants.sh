#!/usr/bin/env bash
# 看样用：同一个机位按几组参数各渲一张小图，转成 JPEG，方便并排比较。在 render/ 里运行：
#   tools/render/variants.sh <区> <机位文件> <机位名> <输出目录> <宽> <高> <采样> "标签|参数..." ...
#   例：tools/render/variants.sh shibuya views/shibuya.json 01-aerial out/v 960 540 32 "base|" "punchy|--look 'AgX - Punchy'"
HERE=$(cd "$(dirname "$0")" && pwd)
AREA=$1; VIEWS=$2; NAME=$3; OUT=$4; W=$5; H=$6; S=$7; shift 7
mkdir -p "$OUT"
for v in "$@"; do
  label=${v%%|*}; extra=${v#*|}
  eval "blender -b --python '$HERE/../blender_scene.py' -- --root 'job/$AREA' --view '$VIEWS' --view-name '$NAME' --out '$OUT/$NAME-$label.png' --width $W --height $H --samples $S $extra" > "$OUT/$NAME-$label.log" 2>&1 || { echo "$label FAILED"; grep -a -A5 Traceback "$OUT/$NAME-$label.log" | tail -6; }
  ffmpeg -loglevel error -y -i "$OUT/$NAME-$label.png" -q:v 3 "$OUT/$NAME-$label.jpg"
  echo "$label: $(grep -a -o 'exposure [^(]*' "$OUT/$NAME-$label.log" | tail -1)"
done
