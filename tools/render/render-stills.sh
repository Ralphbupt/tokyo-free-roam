#!/usr/bin/env bash
# 定稿用：每个镜头渲一帧（片中用到那段的中间一帧），全分辨率、成片采样，记录耗时和显存。在 render/ 里运行：
#
#   tools/render/render-stills.sh [输出目录，默认 out/stills] [-- 其他 blender_scene.py 参数]
#   W=1280 H=720 SAMPLES=64 tools/render/render-stills.sh out/quick      先出小图快速看
#   ONLY="02-shibuya-scramble-descent" tools/render/render-stills.sh ...  只渲某几个
#   FRAME=first|middle|last|<帧号>                                         取哪一帧（默认 middle；给帧号时只对 ONLY 里的镜头有意义，文件名带 -f<帧号>）
#
# 镜头清单来自 tools/render/shotlist.py（有 job/film.json 就按剪辑表，否则 job/*/shots/ 里的全部）。
# 每个镜头一个 Blender 进程；结果 <输出目录>/<镜头>.png，再转一份 .jpg（92%）方便拉回本机看。
# 汇总写进 <输出目录>/timing.tsv：镜头 宽x高 采样 搭场景秒 渲染秒 显存峰值MiB
HERE=$(cd "$(dirname "$0")" && pwd)
BLENDER=${BLENDER:-blender}
OUT=${1:-out/stills}; shift || true
[ "${1:-}" = "--" ] && shift
W=${W:-2560}; H=${H:-1440}; SAMPLES=${SAMPLES:-256}; FRAME=${FRAME:-middle}
mkdir -p "$OUT"
python3 "$HERE/shotlist.py" job > "$OUT/shots.tsv" || exit 1
while IFS=$'\t' read -r area shot first end fps night name <&3; do
  if [ -n "${ONLY:-}" ] && ! echo " $ONLY " | grep -q " $name "; then continue; fi
  tag=$name
  case $FRAME in first) f=$first;; last) f=$((end - 1));; middle) f=$(((first + end) / 2));; *) f=$FRAME; tag="$name-f$FRAME";; esac
  dir="$OUT/.frames-$tag"; mkdir -p "$dir"; rm -f "$dir"/*
  peak=0
  "$BLENDER" -b --python "$HERE/../blender_scene.py" -- --root "job/$area" --shot "$shot" --frames "$f:$((f + 1)):1" \
      --out-dir "$dir" --width "$W" --height "$H" --samples "$SAMPLES" --timing "$OUT/timing.jsonl" "$@" < /dev/null > "$OUT/$tag.log" 2>&1 &
  pid=$!
  while kill -0 $pid 2>/dev/null; do
    used=$(nvidia-smi </dev/null --query-gpu=memory.used --format=csv,noheader,nounits | sort -n | tail -1)
    [ "${used:-0}" -gt "$peak" ] && peak=$used
    sleep 1
  done
  wait $pid; code=$?
  img=$(ls "$dir"/0*.* 2>/dev/null | head -1)
  if [ -n "$img" ]; then
    mv "$img" "$OUT/$tag.${img##*.}"
    ffmpeg -nostdin -loglevel error -y -i "$OUT/$tag.${img##*.}" -q:v 2 "$OUT/$tag.jpg"
  fi
  rmdir "$dir" 2>/dev/null
  t=$(tail -1 "$OUT/timing.jsonl" 2>/dev/null)
  printf "%s\t%sx%s\t%s\tframe %s\t%s\tpeak %s MiB\texit=%s\n" "$tag" "$W" "$H" "$SAMPLES" "$f" "$t" "$peak" "$code" | tee -a "$OUT/timing.tsv"
  [ $code -ne 0 ] && grep -a -A6 Traceback "$OUT/$tag.log" | tail -8
done 3< "$OUT/shots.tsv"
