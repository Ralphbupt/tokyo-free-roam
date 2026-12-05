#!/usr/bin/env bash
# 在本机运行：把渲染要用的东西传到当前租的机器（gpu up render 之后；地址读 ~/.config/gpu/current.json）。
#
#   tools/render/upload.sh                 传五个区的导出、镜头、剪辑表、模型和脚本
#   AREAS="shibuya tower" tools/render/upload.sh
#   EXPORT=export tools/render/upload.sh   导出在哪（默认 export：npm run export / npm run bake 的输出，按区分目录）
#
# 远端布局（/root/work/render）：
#   tools/blender_scene.py blender_facade.py blender_street.py blender_extras.py  tools/render/* (incl. sun.json)
#   job/models/            public/models（车、树，约 8 MB）
#   job/<区>/city.glb scene.json signs/ street/ trains.glb shots/   每区约 380-420 MB（有街道细节后）；models -> ../models
#   job/film.json          shots/tokyo/film.json（剪辑表；shotlist.py 按它决定渲哪些帧）
# 总共约 1.3 GB，上传一般 1 分钟以内（不收上传流量费）。
set -euo pipefail
cd "$(dirname "$0")/../.."
ST=~/.config/gpu/current.json
HOST=$(python3 -c "import json; print(json.load(open('$ST'))['host'])")
PORT=$(python3 -c "import json; print(json.load(open('$ST'))['port'])")
SSH="ssh -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -o ConnectTimeout=20 -o LogLevel=ERROR -p $PORT"
R=root@$HOST:/root/work/render
EXPORT=${EXPORT:-export}
$SSH root@$HOST "mkdir -p /root/work/render/tools/render /root/work/render/job"
rsync -az -e "$SSH" tools/blender_scene.py tools/blender_facade.py tools/blender_street.py tools/blender_extras.py tools/assemble.mjs $R/tools/
rsync -az -e "$SSH" tools/render/ $R/tools/render/
rsync -az -e "$SSH" public/models/ $R/job/models/
[ -f shots/tokyo/film.json ] && rsync -az -e "$SSH" shots/tokyo/film.json $R/job/film.json
for a in ${AREAS:-shibuya shinjuku tower marunouchi asakusa}; do
  [ -f "$EXPORT/$a/city.glb" ] || { echo "（$EXPORT/$a/city.glb 不存在，跳过：AREA=$a EXPORT_DIR=$EXPORT/$a npm run export）"; continue; }
  rsync -az --exclude 'shots' -e "$SSH" "$EXPORT/$a/" $R/job/$a/
  [ -d "$EXPORT/$a/shots" ] && rsync -az --delete -e "$SSH" "$EXPORT/$a/shots/" $R/job/$a/shots/
  $SSH root@$HOST "ln -sfn ../models /root/work/render/job/$a/models"
  echo "✓ $a"
done
$SSH root@$HOST "cd /root/work/render && du -sh job/* && python3 tools/render/shotlist.py job | wc -l | xargs echo 镜头数："
