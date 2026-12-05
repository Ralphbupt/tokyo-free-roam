#!/usr/bin/env bash
# 在本机运行：从当前租的机器拉回小文件（不拉逐帧原图）。
#
#   tools/render/pull.sh stills    定稿单帧：out/stills/*.jpg 和 timing → renders/blender/gpu/stills/
#   tools/render/pull.sh film      整片中间片：out/film/*.mov 和 progress.log → renders/blender/gpu/film/
#   tools/render/pull.sh <远端路径> <本地目录>
#
# 注意：gpu down 只会拉回 train 档的 logs/，不会拉渲染结果。销毁机器之前先跑这个，确认文件都在本机了。
set -euo pipefail
cd "$(dirname "$0")/../.."
ST=~/.config/gpu/current.json
HOST=$(python3 -c "import json; print(json.load(open('$ST'))['host'])")
PORT=$(python3 -c "import json; print(json.load(open('$ST'))['port'])")
SSH="ssh -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -o ConnectTimeout=20 -o LogLevel=ERROR -p $PORT"
case "${1:-}" in
  stills) SRC=out/stills; DST=renders/blender/gpu/stills; INC=(--include '*.jpg' --include '*.tsv' --include '*.jsonl' --include '*.log');;
  film)   SRC=out/film;   DST=renders/blender/gpu/film;   INC=(--include '*.mov' --include '*.mp4' --include '*.log' --include '*.jsonl' --include 'cut-blender.json');;
  *)      SRC=$1; DST=$2; INC=();;
esac
mkdir -p "$DST"
rsync -az --exclude '*/' ${INC[@]+"${INC[@]}"} ${INC:+--exclude '*'} -e "$SSH" "root@$HOST:/root/work/render/$SRC/" "$DST/"
ls -la "$DST" | tail -20
