#!/usr/bin/env bash
# 把 render-film.sh 渲好的各段（<输出目录>/<段>.mov）按剪辑表接成整片，配上音乐。在 render/ 里运行：
#
#   tools/render/assemble-film.sh <音乐文件> [输出目录，默认 out/film] [成片文件，默认 <输出目录>/film.mp4]
#
# 剪辑表用 job/film.json（和渲染时同一份）：每段的起止秒数换算到中间片里（中间片从 shotlist.py 给的第一帧开始，
# 前后各带 6 帧余量），叠化、淡入淡出、片尾字幕、音乐都交给项目自己的 tools/assemble.mjs（需要 node 和中文字体，
# remote-setup.sh 会装）。尺寸取中间片的（2560x1440）。
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
AUDIO=${1:?音乐文件（例如 job/soundtrack.mp3）}
OUT=${2:-out/film}
FILM=${3:-$OUT/film.mp4}
python3 - "$HERE" "$OUT" "$AUDIO" > "$OUT/cut-blender.json" <<'PY'
import json, os, subprocess, sys
here, out, audio = sys.argv[1:4]
film = json.load(open("job/film.json"))
rows = subprocess.run([sys.executable, os.path.join(here, "shotlist.py"), "job"], capture_output=True, text=True, check=True).stdout.splitlines()
first_of = {}
for line in rows:
    area, shot, first, end, fps, night, name = line.split("\t")
    first_of[name] = (int(first), float(fps))
clips = []
for i, c in enumerate(film["clips"]):
    name = "%02d-%s-%s" % (i + 1, c["area"], c["shot"])
    first, fps = first_of[name]
    c = dict(c)
    c["file"] = os.path.join(out, name + ".mov")
    c["start"] = round(c["start"] - first / fps, 5)
    c["end"] = round(c["end"] - first / fps, 5)
    clips.append(c)
film["clips"] = clips
film["size"] = [2560, 1440]
film["audio"] = dict(film.get("audio") or {}, file=audio)
print(json.dumps(film, ensure_ascii=False, indent=1))
PY
node "$HERE/../assemble.mjs" "$OUT/cut-blender.json" --out "$FILM" --crf 16
ls -la "$FILM"
