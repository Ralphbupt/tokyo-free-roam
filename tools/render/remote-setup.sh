#!/usr/bin/env bash
# 在租来的 Linux + NVIDIA 机器上装好渲染环境（gpu up render 之后跑一次）。
#
#   bash remote-setup.sh            # 装到 /root/blender，已装过会跳过
#   BLENDER_VERSION=5.2.3 bash remote-setup.sh
#
# 做的事：装 Blender 无界面运行需要的系统库和 ffmpeg；下载官方 linux-x64 版 Blender（和本机同一版本，
# 校验 sha256）；把 Cycles 设成 OptiX（不行就 CUDA），用上所有显卡；打印 nvidia-smi 和 Blender 版本。
set -euo pipefail
BLENDER_VERSION=${BLENDER_VERSION:-5.2.3}
SERIES=${BLENDER_VERSION%.*}                       # 5.2
DEST=${BLENDER_DIR:-/root/blender}
NAME=blender-${BLENDER_VERSION}-linux-x64
URL=https://download.blender.org/release/Blender${SERIES}/${NAME}.tar.xz
SUM=https://download.blender.org/release/Blender${SERIES}/blender-${BLENDER_VERSION}.sha256

echo "== 显卡"
nvidia-smi --query-gpu=index,name,memory.total,driver_version --format=csv,noheader

echo "== 系统库（Blender 无界面也要 X11/GL 的几个库）和 ffmpeg"
export DEBIAN_FRONTEND=noninteractive
need=""
for p in libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 libice6 libgl1 libegl1 libglu1-mesa \
         libxext6 libx11-6 libxkbcommon-x11-0 libwayland-client0 libdbus-1-3 xz-utils ffmpeg python3 rsync tmux bc \
         nodejs fonts-noto-cjk; do   # (node + a CJK font: tools/assemble.mjs, the film's title)
  dpkg -s "$p" >/dev/null 2>&1 || need="$need $p"
done
if [ -n "$need" ]; then
  apt-get update -qq
  apt-get install -y -qq $need >/dev/null
fi

echo "== Blender $BLENDER_VERSION"
if [ ! -x "$DEST/blender" ] || ! "$DEST/blender" --version 2>/dev/null | grep -q "Blender $BLENDER_VERSION"; then
  mkdir -p /root/dl && cd /root/dl
  [ -f "$NAME.tar.xz" ] || curl -fL --retry 3 -o "$NAME.tar.xz" "$URL"
  if curl -fsL -m 30 "$SUM" -o sums.txt; then
    grep "$NAME.tar.xz" sums.txt | sha256sum -c - || { echo "✗ sha256 不对，删掉重下"; rm -f "$NAME.tar.xz"; exit 1; }
  else
    echo "（拿不到 sha256 文件，跳过校验）"
  fi
  rm -rf "$DEST" "$NAME"
  tar -xf "$NAME.tar.xz"
  mv "$NAME" "$DEST"
fi
ln -sf "$DEST/blender" /usr/local/bin/blender
blender --version | head -1

echo "== Cycles：OptiX，所有显卡"
cat > /root/cycles_gpu.py <<'PY'
import bpy
prefs = bpy.context.preferences.addons["cycles"].preferences
for kind in ("OPTIX", "CUDA"):
    try:
        prefs.compute_device_type = kind
        prefs.get_devices()
    except Exception as e:
        print("no", kind, e)
        continue
    devs = [d for d in prefs.devices if d.type == kind]
    if devs:
        for d in prefs.devices:
            d.use = d.type == kind
        print("CYCLES DEVICE", kind, ", ".join(d.name for d in devs))
        break
else:
    print("CYCLES DEVICE none: CPU only")
bpy.ops.wm.save_userpref()
PY
blender -b --factory-startup --python /root/cycles_gpu.py 2>&1 | grep -E "CYCLES DEVICE|Error" || true
echo "✓ 渲染环境就绪：blender = $(command -v blender)"
