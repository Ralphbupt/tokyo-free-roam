#!/usr/bin/env bash
# 按"检查机位"文件（tools/still.mjs 的格式：[{name,pos,yaw,pitch,fov,night}]）渲单帧，记录耗时和显存峰值。
# 在 render/ 目录里运行：
#
#   tools/render/render-views.sh <区> <机位文件> <输出目录> [宽 高 采样] [-- 其他 blender_scene.py 参数]
#   例：tools/render/render-views.sh shibuya views/shibuya.json out/views 1280 720 64
#       ONLY="01-aerial 03-meiji-oblique" tools/render/render-views.sh ...   只渲其中几个
#
# 每个机位一个 Blender 进程（每个都要重新搭场景，所以这里量到的"搭场景时间"每个镜头只付一次）。
# 结果：<输出目录>/<机位>.png，日志 <输出目录>/<机位>.log，汇总追加到 <输出目录>/timing.tsv：
#   机位  宽x高  采样  搭场景秒  渲染秒  显存峰值MiB  总秒
HERE=$(cd "$(dirname "$0")" && pwd)
BLENDER=${BLENDER:-blender}
AREA=$1; VIEWS=$2; OUT=$3; shift 3
W=${1:-1280}; H=${2:-720}; SAMPLES=${3:-64}
[ $# -ge 3 ] && shift 3 || shift $#
[ "${1:-}" = "--" ] && shift
mkdir -p "$OUT"
names=$(python3 -c "import json,sys; print(' '.join(v['name'] for v in json.load(open(sys.argv[1]))))" "$VIEWS")
for name in ${ONLY:-$names}; do
  log="$OUT/$name.log"
  peak=0
  start=$(date +%s.%N)
  "$BLENDER" -b --python "$HERE/../blender_scene.py" -- --root "job/$AREA" --view "$VIEWS" --view-name "$name" \
      --out "$OUT/$name.png" --width "$W" --height "$H" --samples "$SAMPLES" "$@" > "$log" 2>&1 &
  pid=$!
  while kill -0 $pid 2>/dev/null; do
    used=$(nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits | sort -n | tail -1)
    [ "${used:-0}" -gt "$peak" ] && peak=$used
    sleep 1
  done
  wait $pid; code=$?
  total=$(echo "$(date +%s.%N) - $start" | bc)
  ready=$(sed -n 's/^\[scene *\([0-9.]*\)s\] scene ready.*/\1/p' "$log" | tail -1)
  done_at=$(sed -n 's/^\[scene *\([0-9.]*\)s\] rendered.*/\1/p' "$log" | tail -1)
  rtime=$(echo "${done_at:-0} - ${ready:-0}" | bc)
  printf "%s\t%sx%s\t%s\t%s\t%s\t%s\t%.0f\texit=%s\n" "$name" "$W" "$H" "$SAMPLES" "${ready:-?}" "$rtime" "$peak" "$total" "$code" | tee -a "$OUT/timing.tsv"
  [ $code -ne 0 ] && grep -a -E "Error|Traceback|error" "$log" | tail -5
done
