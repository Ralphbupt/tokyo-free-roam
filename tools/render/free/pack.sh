#!/usr/bin/env bash
# 把成片要用的所有区的导出包 + 渲染脚本打成一个 .tar.zst，用来传成 Kaggle 私有数据集，或者放进 Google Drive。
# 在本机运行（先 npm run export 五个区、npm run bake，见 tools/render/README.md 第 0 步）：
#
#   tools/render/free/pack.sh                          → export/free/tokyo-render.tar.zst（剪辑表里的全部区）
#   tools/render/free/pack.sh /path/to/out.tar.zst     指定输出文件
#   AREAS="shibuya" tools/render/free/pack.sh export/free/tokyo-shibuya.tar.zst   只打某几个区（小包，试跑用）
#   EXPORT=export      导出在哪（默认 export，按区分目录：export/<区>/city.glb scene.json shots/ ...）
#   LEVEL=10           zstd 压缩级别（默认 10；GLB 是浮点数据，再高也省不了多少，只是更慢）
#
# 区的列表默认按 shots/tokyo/film.json 里第一次出现的顺序（tower shibuya shinjuku marunouchi asakusa）。
#
# 包里的布局（和 Vast.ai 上 upload.sh 传出来的 /root/work/render 一样，notebook 解压后直接调用里面的脚本）：
#   render/tools/blender_*.py               渲染器
#   render/tools/render/                    整个渲染工具目录（render-film.sh、shotlist.py、sun.json ……，不含 __pycache__）
#   render/job/film.json                    剪辑表
#   render/job/models/                      public/models（车、树）
#   render/job/<区>/                        export/<区>/ 的全部内容（city.glb scene.json signs/ street/ trains.glb shots/ ……）
#                                           models -> ../models（符号链接）
#   render/public/signs/ render/public/street/   public/signs、public/street（贴图源文件，渲染脚本要用时在这里）
#   render/MANIFEST.txt                     打包时间、区、每个文件的大小
#
# 用 tar 而不用 zip：Kaggle 会自动解开上传的 .zip，符号链接会丢；.tar.zst 原样保留，由 notebook 自己解。
set -euo pipefail
cd "$(dirname "$0")/../../.."
EXPORT=${EXPORT:-export}
OUT=${1:-export/free/tokyo-render.tar.zst}
LEVEL=${LEVEL:-10}
if [ -z "${AREAS:-}" ]; then
  AREAS=$(python3 -c "
import json
seen = []
for c in json.load(open('shots/tokyo/film.json'))['clips']:
    if c['area'] not in seen: seen.append(c['area'])
print(' '.join(seen))")
fi

command -v zstd >/dev/null || { echo "✗ 没有 zstd：brew install zstd"; exit 1; }
for a in $AREAS; do
  for f in city.glb scene.json; do
    [ -f "$EXPORT/$a/$f" ] || { echo "✗ $EXPORT/$a/$f 不存在，先导出：AREA=$a EXPORT_DIR=$EXPORT/$a npm run export"; exit 1; }
  done
  ls "$EXPORT/$a/shots"/*.json >/dev/null 2>&1 || { echo "✗ $EXPORT/$a/shots 里没有镜头文件，先 npm run bake"; exit 1; }
done

STAGE=$(mktemp -d "${TMPDIR:-/tmp}/pack-render.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT
R=$STAGE/render
mkdir -p "$R/tools/render" "$R/job" "$R/public"
cp tools/blender_*.py "$R/tools/"
rsync -a --exclude '__pycache__' --exclude 'free/' tools/render/ "$R/tools/render/"
cp shots/tokyo/film.json "$R/job/film.json"
cp -RL public/models "$R/job/models"
for d in signs street; do [ -d "public/$d" ] && cp -RL "public/$d" "$R/public/$d"; done
for a in $AREAS; do
  mkdir -p "$R/job/$a"
  # -L：导出目录里如果有链接，换成真文件；已有的 models 链接跳过，下面统一重建
  rsync -aL --exclude 'models' "$EXPORT/$a/" "$R/job/$a/"
  ln -s ../models "$R/job/$a/models"
done

{
  echo "packed: $(date '+%Y-%m-%d %H:%M:%S %z')"
  echo "areas: $AREAS"
  echo "blender: 5.2.3"
  for a in $AREAS; do echo "shots $a: $(cd "$R/job/$a/shots" && ls *.json | sed 's/\.json$//' | tr '\n' ' ')"; done
  echo
  (cd "$STAGE" && find render -type f -print0 | xargs -0 ls -l | awk '{printf "%12d  %s\n", $5, $9}' | sort -k2)
} > "$R/MANIFEST.txt"

mkdir -p "$(dirname "$OUT")"
RAW=$(du -sk "$R" | cut -f1)
# COPYFILE_DISABLE / --no-mac-metadata：不把 macOS 的 ._ 附属文件和扩展属性打进去（Linux 的 tar 会报警告）
COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs -C "$STAGE" -cf - render | zstd -q -T0 -"$LEVEL" -f -o "$OUT"
SIZE=$(wc -c < "$OUT" | tr -d ' ')
echo "✓ $OUT"
echo "  区：$AREAS"
echo "  解压前 $((RAW / 1024)) MB，压缩后 $((SIZE / 1048576)) MB（$SIZE 字节）"
echo "  sha256 $(shasum -a 256 "$OUT" | cut -d' ' -f1)"
for a in $AREAS; do echo "  $a: $(du -sh "$R/job/$a" | cut -f1)"; done
