#!/bin/zsh
# Fetch → convert → purge, one municipality at a time: PLATEAU CityGML → data/raw/plateau-bin/<code>.bin.
#
# PLATEAU 2025's bldg GML is almost entirely LOD2 solids and texture coordinates, and only lod0RoofEdge
# and measuredHeight are read, so the raw download is ~300x the data kept (the 23 wards: ~42 GB of GML
# for ~140 MB of .bin). Here the raw for one municipality exists only between its fetch and its
# conversion, so peak extra disk is one municipality's GML (at most ~6 GB, Chuo/Chiyoda) whatever the
# list length.
#
# The purge is conditional: the raw directory goes only after the .bin exists and is non-trivial. A
# failed convert leaves the download in place to retry.
#
# Run from the repository root:
#   tools/fetch-convert-purge.sh 13101 13102 ...
#   tools/fetch-convert-purge.sh $(node tools/fetch-plateau.mjs --codes far)
# Needs data/raw/plateau-ckan.json first: node tools/fetch-plateau.mjs --list
#
# Copied in 2026-12 from the deleted ~/tokyo-nights project (MIT, same author); paths changed and a
# per-municipality timing and raw-size line added.   出典：国土交通省 Project PLATEAU
set -u
mkdir -p data/raw/plateau-bin
for code in "$@"; do
  bin="data/raw/plateau-bin/${code}.bin"
  if [[ -s "$bin" ]]; then echo "$code: already converted, skipping"; continue; fi
  t0=$SECONDS
  echo "=== $code: fetching ==="
  node tools/fetch-plateau.mjs --get "$code" >/dev/null 2>&1 || { echo "$code: FETCH FAILED"; continue; }
  raw="data/raw/plateau-gml/${code}"
  [[ -d "$raw" ]] || { echo "$code: no raw directory after fetch"; continue; }
  rawsize=$(du -sh "$raw" | cut -f1)
  t1=$SECONDS
  node --max-old-space-size=8192 tools/convert-citygml.mjs "$raw" "$bin" 2>&1 | grep '^Total' | sed "s|^|$code |"
  # 1 kB is far below any real municipality and well above an empty TNB1 header.
  if [[ -s "$bin" ]] && [[ $(stat -f%z "$bin") -gt 1024 ]]; then
    rm -rf "$raw"
    echo "$code: raw $rawsize purged, $(du -h "$bin" | cut -f1) kept, fetch $((t1 - t0)) s, convert $((SECONDS - t1)) s, $(df -h /System/Volumes/Data | tail -1 | awk '{print $4}') free"
  else
    echo "$code: CONVERT PRODUCED NOTHING — raw kept for retry"
  fi
done
