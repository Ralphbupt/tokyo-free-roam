#!/usr/bin/env bash
# 渲整部片：剪辑表里每个镜头用到的帧（前后各多 6 帧余量），可以中断续渲，多卡自动分工，每个镜头渲完压成一条
# 高码率中间片（10-bit HEVC），只需要把这些小文件拉回本机。在 render/ 里运行（最好在 tmux 里）：
#
#   tools/render/render-film.sh [输出目录，默认 out/film] [-- 其他 blender_scene.py 参数]
#   W=2560 H=1440 SAMPLES=256    默认值；改小可以先出一版低清整片
#   ONLY="02-shibuya-scramble-descent"   只渲某几个镜头
#   ONLY=13-tower-finale RANGE=425:500    只渲某个镜头的一段（测试用）
#   touch PAUSE                  当前帧渲完后暂停（删掉 PAUSE 继续）；Ctrl-C / kill 也行，已渲的帧都保留
#
# 每个镜头（多卡时：每个镜头的每一段）是一个 Blender 进程，场景只搭一次，逐帧渲（blender_scene.py 的 --shot
# 模式：帧先写临时名再改名，所以被打断的帧不会被当成渲好了）。帧留在 <输出目录>/<镜头>/00000.png ...，
# 等确认成片没问题再删。进度和预计剩余时间：tail -f <输出目录>/progress.log
HERE=$(cd "$(dirname "$0")" && pwd)
BLENDER=${BLENDER:-blender}
OUT=${1:-out/film}; shift || true
[ "${1:-}" = "--" ] && shift
W=${W:-2560}; H=${H:-1440}; SAMPLES=${SAMPLES:-256}
mkdir -p "$OUT/logs"
python3 "$HERE/shotlist.py" job > "$OUT/shots.tsv" || exit 1
# RANGE=first:end (with ONLY = one clip): only these frames of it, for a test (e.g. RANGE=425:500)
if [ -n "${RANGE:-}" ]; then
  awk -F'\t' -v OFS='\t' -v r="$RANGE" 'BEGIN { split(r, a, ":") } { $3 = a[1]; $4 = a[2]; print }' "$OUT/shots.tsv" > "$OUT/shots.tmp" && mv "$OUT/shots.tmp" "$OUT/shots.tsv"
fi
GPUS=$(nvidia-smi -L 2>/dev/null | wc -l); [ "$GPUS" -ge 1 ] || GPUS=1
say() { echo "$(date '+%m-%d %H:%M:%S') $*" | tee -a "$OUT/progress.log"; }

# the work: one line per (clip, chunk, gpu); a clip is cut into GPUS contiguous chunks
python3 - "$OUT/shots.tsv" "$GPUS" "${ONLY:-}" > "$OUT/work.tsv" <<'PY'
import sys
rows = [l.rstrip("\n").split("\t") for l in open(sys.argv[1]) if l.strip()]
gpus, only = int(sys.argv[2]), sys.argv[3].split()
for area, shot, first, end, fps, night, name in rows:
    if only and name not in only:
        continue
    first, end = int(first), int(end)
    step = -(-(end - first) // gpus)
    for g in range(gpus):
        a, b = first + g * step, min(end, first + (g + 1) * step)
        if a < b:
            print("\t".join(map(str, (g, area, shot, a, b, name))))
PY
TOTAL=$(awk -F'\t' '{s += $5 - $4} END {print s}' "$OUT/work.tsv")
say "film: $(cut -f6 "$OUT/work.tsv" | sort -u | wc -l) clips, $TOTAL frames, ${W}x${H} @ $SAMPLES samples, $GPUS GPU(s)"

worker() {  # one GPU works through its chunks in order
  local g=$1; shift  # (the rest: extra blender_scene.py arguments)
  while IFS=$'\t' read -r gpu area shot a b name <&4; do
    [ "$gpu" = "$g" ] || continue
    while [ -e PAUSE ]; do sleep 20; done
    mkdir -p "$OUT/$name"
    local missing=0 i
    for ((i = a; i < b; i++)); do [ -e "$(printf '%s/%05d.png' "$OUT/$name" $i)" ] || [ -e "$(printf '%s/%05d.exr' "$OUT/$name" $i)" ] || missing=$((missing + 1)); done
    [ $missing -eq 0 ] && continue  # (this chunk is done: do not build the scene for nothing)
    CUDA_VISIBLE_DEVICES=$g "$BLENDER" -b --python "$HERE/../blender_scene.py" -- --root "job/$area" --shot "$shot" \
        --frames "$a:$b:1" --out-dir "$OUT/$name" --width "$W" --height "$H" --samples "$SAMPLES" \
        --timing "$OUT/timing.jsonl" "$@" < /dev/null >> "$OUT/logs/$name.gpu$g.log" 2>&1 &
    local pid=$!
    while kill -0 $pid 2>/dev/null; do
      if [ -e PAUSE ]; then  # let the frame in hand finish, then stop
        local n0; n0=$(ls "$OUT/$name" | grep -c '^[0-9]')
        while kill -0 $pid 2>/dev/null && [ "$(ls "$OUT/$name" | grep -c '^[0-9]')" = "$n0" ]; do sleep 2; done
        kill $pid 2>/dev/null
      fi
      sleep 5
    done
    wait $pid || say "gpu$g $name ($a-$b): Blender exited with an error, see $OUT/logs/$name.gpu$g.log"
  done 4< "$OUT/work.tsv"
}

progress() {
  local start; start=$(date +%s); local base; base=$(find "$OUT" -name '[0-9]*.png' -o -name '[0-9]*.exr' | wc -l)
  while true; do
    sleep 60
    local done_; done_=$(find "$OUT" -name '[0-9]*.png' -o -name '[0-9]*.exr' | wc -l)
    local rate; rate=$(echo "($done_ - $base) / ($(date +%s) - $start + 1)" | bc -l)
    local left; left=$(echo "if ($rate > 0) ($TOTAL - $done_) / $rate / 60 else 0" | bc)
    say "progress: $done_ / $TOTAL frames; about $left min left; GPU: $(nvidia-smi --query-gpu=utilization.gpu,memory.used --format=csv,noheader | tr '\n' ' ')"
  done
}

progress & PROG=$!
trap 'kill $PROG 2>/dev/null' EXIT
pids=()
for ((g = 0; g < GPUS; g++)); do worker $g "$@" & pids+=($!); done
wait "${pids[@]}"
kill $PROG 2>/dev/null

# the mezzanine: each clip as 10-bit HEVC (no banding in the night sky), high quality, small enough to pull
ENC="-c:v libx265 -preset medium -crf 12 -pix_fmt yuv420p10le -tag:v hvc1 -x265-params log-level=error"
ffmpeg -hide_banner -encoders 2>/dev/null | grep -q libx265 || ENC="-c:v libx264 -preset slow -crf 10 -pix_fmt yuv444p10le"
while IFS=$'\t' read -r area shot first end fps night name <&4; do
  if [ -n "${ONLY:-}" ] && ! echo " $ONLY " | grep -q " $name "; then continue; fi
  ext=png; ls "$OUT/$name"/*.exr >/dev/null 2>&1 && ext=exr
  have=$(ls "$OUT/$name" 2>/dev/null | grep -c "^[0-9]*\.$ext$")
  if [ "$have" -lt $((end - first)) ]; then say "$name: $have of $((end - first)) frames, not encoded"; continue; fi
  ffmpeg -nostdin -loglevel error -y -framerate "$fps" -start_number "$first" -i "$OUT/$name/%05d.$ext" -frames:v $((end - first)) \
      $ENC -colorspace bt709 -color_primaries bt709 -color_trc bt709 "$OUT/$name.mov" \
    && say "$name: encoded -> $OUT/$name.mov ($(du -h "$OUT/$name.mov" | cut -f1))"
done 4< "$OUT/shots.tsv"
say "film done. Pull: rsync <machine>:render/$OUT/*.mov  (frames stay on the machine until you delete them)"
