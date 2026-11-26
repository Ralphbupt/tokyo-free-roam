#!/usr/bin/env bash
# Renders the eleven clips of the 60-second film with the settings the finished film used:
# 2560x1440, 60 frames a second, no motion blur. Run it in the render folder (the one that holds job/):
#
#   BLENDER=/path/to/blender /path/to/tools/render/film.sh [output folder, default out]
#
# job/ holds city.glb, scene.json, ads.png, models/, shots-t3/ and shots-ls4/ (see the README).
# Each clip lands in <output folder>/<shot>.cut.mp4. It can be stopped (touch PAUSE, or Ctrl-C) and
# started again: finished frames are kept. About 3,450 frames in all.
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${1:-out}
export CHECKS=${CHECKS:-2} SHUTTER=0
# by day the glass towers mirror a bright sky, which stays grainy at 96 samples
SAMPLES=128 EXTRA="--noise 0.015" "$HERE/queue_cut.sh" \
  job/shots-t3/01-dive-in:0:300:$OUT job/shots-t3/02-empire-whip:0:270:$OUT \
  job/shots-t3/03-avenue-run:0:360:$OUT job/shots-t3/05-park-burst:30:270:$OUT \
  job/shots-t3/08-bridge-run:30:270:$OUT
SAMPLES=96 EXTRA="" "$HERE/queue_cut.sh" \
  job/shots-t3/09-night-skyline:30:270:$OUT job/shots-t3/11-night-street:45:285:$OUT \
  job/shots-ls4/01-light-show-ignition:18:438:$OUT job/shots-ls4/02-light-show-canyon:120:360:$OUT \
  job/shots-ls4/03-light-show-finale:0:600:$OUT
# Times Square at night reads better with a dimmer sky fill and dimmer street lamps
SAMPLES=96 EXTRA="--night-sky 0.6 --lamp-glow 300" "$HERE/queue_cut.sh" \
  job/shots-t3/10-night-times-square-skim:30:330:$OUT
