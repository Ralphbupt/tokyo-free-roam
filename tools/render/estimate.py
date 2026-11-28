#!/usr/bin/env python3
"""How long the film takes on a rented card, and what it costs.

    python3 tools/render/estimate.py --price 0.70                      # from the shot list in job/ and measured timings
    python3 tools/render/estimate.py --price 0.70 --job export --film shots/tokyo/film.json   # on this Mac, before renting
    python3 tools/render/estimate.py --price 0.70 --timing out/stills/timing.jsonl
    python3 tools/render/estimate.py --price 0.70 --day 5.2 --night 8.0 --build 15 --gpus 1 --frames 1900

Seconds per frame: --day / --night if given, else the median of measured frames in --timing (render_s;
"day" = shots with night 0, "night" = the rest), else the numbers measured on 2026-11-27 (RTX 5090, 2560x1440,
256 samples, adaptive 0.02: 5.2 s day, 8.0 s night/dusk; scene build 12-28 s per shot).
Frames: --frames, else counted from tools/render/shotlist.py (job/film.json: the cut's frames plus handles).
Adds --overhead hours (setup, upload, sign-off stills, encoding) and --retake share (re-renders).
"""
import argparse
import json
import os
import statistics
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser()
ap.add_argument("--price", type=float, required=True, help="dollars an hour for the machine (with disk), as gpu find shows")
ap.add_argument("--gpus", type=int, default=1)
ap.add_argument("--day", type=float, default=None)
ap.add_argument("--night", type=float, default=None)
ap.add_argument("--build", type=float, default=20.0, help="seconds to build a scene, once per clip and GPU")
ap.add_argument("--frames", type=int, default=None)
ap.add_argument("--job", default="job", help="the folder with <area>/shots/ (on this Mac: export)")
ap.add_argument("--film", default=None, help="the cut (default <job>/film.json; on this Mac: shots/tokyo/film.json)")
ap.add_argument("--timing", default=None)
ap.add_argument("--overhead", type=float, default=0.5, help="hours on top: setup, uploads, stills, encoding")
ap.add_argument("--retake", type=float, default=0.3, help="share of frames rendered twice (fixes)")
ap.add_argument("--download-gb", type=float, default=2.0, help="GB pulled back (mezzanine clips)")
ap.add_argument("--download-price", type=float, default=0.0, help="dollars per GB downloaded (gpu find shows it)")
a = ap.parse_args()

day_s, night_s = a.day, a.night
# measured 2026-11-27 on an RTX 5090 at 2560x1440, 256 samples, film v4 (13 clips): day 5.8-7.3 s, dusk 5.4-5.8 s,
# night 6.4-12.3 s (Kabukicho street the slowest). The street-level detail (street_* meshes, trains) came
# after that measurement: +15 % until measured again.
day_s = day_s or 6.3 * 1.15
night_s = night_s or 8.5 * 1.15

clips = []
if a.frames is None:
    try:
        cmd = [sys.executable, os.path.join(HERE, "shotlist.py"), a.job] + (["--film", a.film] if a.film else [])
        out = subprocess.run(cmd, capture_output=True, text=True, check=True).stdout
        for line in out.splitlines():
            area, shot, first, end, fps, night, name = line.split("\t")
            clips.append((name, int(end) - int(first), night not in ("0", "False", "0.0"), shot))
    except Exception as e:
        sys.exit("no shot list (%s): give --frames" % e)
    frames = sum(c[1] for c in clips)
    # measured per shot (timing.jsonl rows carry the shot's name), where there are measurements
    per_shot = {}
    if a.timing and os.path.exists(a.timing):
        for r in (json.loads(l) for l in open(a.timing) if l.strip()):
            if r.get("shot") and r.get("render_s") and r.get("width", 0) >= 2560:
                per_shot.setdefault(r["shot"], []).append(r["render_s"])
    def secs(nt, path):
        name = json.loads(open(path).readline().split(',"frame":[')[0] + "}").get("name", "") if per_shot else ""
        return statistics.median(per_shot[name]) if name in per_shot else (night_s if nt else day_s)
    clips = [(name, n, nt, secs(nt, path)) for name, n, nt, path in clips]
    seconds = sum(n * sf for _, n, _, sf in clips)
else:
    frames = a.frames
    seconds = frames * (day_s + night_s) / 2
    clips = [("all", frames, False, (day_s + night_s) / 2)]

# a clip is split over the cards, each part building its own scene
render_h = seconds * (1 + a.retake) / a.gpus / 3600 + len(clips) * a.build / 3600
total_h = render_h + a.overhead
money = total_h * a.price + a.download_gb * a.download_price
print("frames %d in %d clips; s/frame measured per shot where --timing has it (else %.1f day / %.1f night); %d GPU(s)" % (frames, len(clips), day_s, night_s, a.gpus))
for name, n, nt, sf in clips:
    print("  %-38s %5d frames  %5.1f s/frame  %5.1f min" % (name, n, sf, n * sf / 60 / a.gpus))
print("render %.2f h (incl. %.0f%% retakes) + %.2f h overhead = %.2f h" % (render_h, a.retake * 100, a.overhead, total_h))
print("cost at $%.2f/h: $%.2f%s" % (a.price, money, " (incl. download)" if a.download_price else ""))
