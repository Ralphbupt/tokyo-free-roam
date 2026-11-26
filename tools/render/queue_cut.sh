#!/usr/bin/env bash
# Renders just the frames a cut uses, one shot after another, on a machine with an NVIDIA card.
# Run it in the render folder (the one that holds job/); progress goes to logs/queue.log there.
#
#   [BLENDER=/path/to/blender] [SAMPLES=128] [SHUTTER=0.5] [EXTRA="--noise 0.015"] queue_cut.sh <item> ...
#       item = <shots folder>/<shot name>:<first frame>:<end frame>:<output folder>
#       e.g.   job/shots-t3/05-park-burst:30:270:out
#
# ROOT (default job) is the folder with city.glb, scene.json, ads.png and models/.
# It waits for room on the card before each start (NEED MiB free at CHECKS checks in a row, 20 seconds
# apart), gives way when the card fills up (under FLOOR MiB free), and stops for as long as a file named
# PAUSE exists in the render folder:   touch PAUSE   to stop,   rm PAUSE   to go on.
# Finished frames are kept, so it always continues where it stopped. When a shot's frames are all there
# they are joined into <output folder>/<shot name>.cut.mp4. Needs nvidia-smi, python3 and ffmpeg.
HERE=$(cd "$(dirname "$0")" && pwd)
BLENDER=${BLENDER:-blender}; ROOT=${ROOT:-job}
W=${W:-2560}; H=${H:-1440}; NEED=${NEED:-16000}; FLOOR=${FLOOR:-300}; SAMPLES=${SAMPLES:-96}
mkdir -p logs
say() { echo "$(date "+%m-%d %H:%M:%S") $*" >> logs/queue.log; }
free() { nvidia-smi --query-gpu=memory.total,memory.used --format=csv,noheader,nounits | awk -F", " "{print \$1 - \$2}"; }
have() { python3 - "$1" "$2" "$3" <<"PY"
import os, sys
folder, a, b = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
print(sum(os.path.exists(os.path.join(folder, "%05d.png" % i)) for i in range(a, b)))
PY
}
drop_broken() { python3 - "$1" <<"PY"
import os, sys
folder = sys.argv[1]
files = sorted(f for f in os.listdir(folder) if f.endswith(".png")) if os.path.isdir(folder) else []
for name in files:
    path = os.path.join(folder, name)
    if os.path.getmtime(path) < __import__("time").time() - 900:
        continue  # only frames written in the last quarter of an hour can be half-written
    with open(path, "rb") as f:
        f.seek(max(0, os.path.getsize(path) - 12))
        if b"IEND" not in f.read():
            os.remove(path)
            print("removed unfinished frame", name)
PY
}
hold() { while [ -e PAUSE ]; do sleep 20; done; }
wait_for_room() {
  local ok=0
  while [ $ok -lt "${CHECKS:-15}" ]; do
    hold
    if [ "$(free)" -ge "$NEED" ]; then ok=$((ok + 1)); else ok=0; fi
    sleep 20
  done
}
say "cut queue started: $*"
for item in "$@"; do
  IFS=: read -r shot first end out <<< "$item"
  name=$(basename "$shot"); total=$((end - first)); dir="$out/$name"; mkdir -p "$dir"
  tries=0
  while [ "$(have "$dir" "$first" "$end")" -lt "$total" ]; do
    tries=$((tries + 1))
    if [ $tries -gt 60 ]; then say "$name: giving up after 60 starts"; break; fi
    [ -e PAUSE ] && say "$name: paused (PAUSE file) at $(have "$dir" "$first" "$end")/$total frames"
    say "$name: $(have "$dir" "$first" "$end")/$total frames; waiting for room ($(free) MiB free now)"
    wait_for_room
    say "$name: starting Blender ($(free) MiB free)"
    "$BLENDER" -b --python "$HERE/../blender_scene.py" -- --root "$ROOT" --shot "$shot.json" --shutter "${SHUTTER:-0}" $EXTRA --out-dir "$dir" --frames "$first:$end:1" --width "$W" --height "$H" --samples "$SAMPLES" >> "logs/cut-$name.log" 2>&1 &
    pid=$!; low=0; stopped=0
    while kill -0 $pid 2>/dev/null; do
      sleep 5
      if [ -e PAUSE ]; then say "$name: PAUSE file found: stopping at $(have "$dir" "$first" "$end")/$total frames"; kill $pid; stopped=1; break; fi
      if [ "$(free)" -lt "$FLOOR" ]; then low=$((low + 1)); else low=0; fi
      if [ $low -ge 3 ]; then say "$name: the card is full ($(free) MiB free): giving way at $(have "$dir" "$first" "$end")/$total frames"; kill $pid; stopped=1; break; fi
    done
    wait $pid 2>/dev/null
    drop_broken "$dir" >> logs/queue.log 2>&1
    if [ $stopped -eq 0 ] && [ "$(have "$dir" "$first" "$end")" -lt "$total" ]; then
      say "$name: Blender stopped by itself at $(have "$dir" "$first" "$end")/$total frames: $(grep -a -E "Error|Traceback|memory" "logs/cut-$name.log" | tail -n 1 | cut -c1-160)"
      sleep 120
    fi
  done
  if [ "$(have "$dir" "$first" "$end")" -ge "$total" ]; then
    fps=$(python3 -c "import json, sys; print(json.load(open(sys.argv[1]))[\"fps\"])" "$shot.json")
    ffmpeg -y -loglevel error -framerate "$fps" -start_number "$first" -i "$dir/%05d.png" -frames:v "$total" -vf "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p" -c:v libx264 -crf 14 -preset slow -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv -movflags +faststart "$out/$name.cut.mp4" >> logs/queue.log 2>&1
    say "$name: done, frames $first-$((end - 1)) -> $out/$name.cut.mp4"
  fi
done
say "cut queue finished"
