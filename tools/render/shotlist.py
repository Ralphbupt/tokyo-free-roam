#!/usr/bin/env python3
"""Which frames of which baked shot to render: the one place that knows the shot layout.

    python3 shotlist.py [job folder, default job] [--film job/film.json] [--middle]

Layout it expects (what tools/bake-shots.mjs writes, copied under job/):
    job/<area>/city.glb, scene.json, signs/, models -> ../models
    job/<area>/shots/NN-<shot>.json      (first line: the shot's meta, then "frame":[ one frame a line ])
    job/film.json                         (optional: shots/tokyo/film.json, the cut: clips with area, shot,
                                          start and end in seconds, time = day / dusk / night)

Prints one line per clip, tab separated:
    area  shot_json  first  end  fps  night  name
first/end are frame numbers (end exclusive). With film.json only the frames the cut uses are listed (plus
6 frames of handle each side, clamped); without it every frame of every baked shot. --middle lists only
the middle frame of each clip (for sign-off stills).
"""
import glob
import json
import os
import sys

HANDLE = 6


def header(path):
    """The shot's meta without reading its (large) frame list."""
    with open(path) as f:
        line = f.readline()
    key = ',"frame":['
    if key in line:
        return json.loads(line[: line.index(key)] + "}")
    data = json.load(open(path))
    data["frames"] = len(data.get("frame", []))
    data.pop("frame", None)
    return data


def clips(job, film=None):
    if film and os.path.exists(film):
        cut = json.load(open(film))
        for i, c in enumerate(cut["clips"]):
            found = sorted(glob.glob(os.path.join(job, c["area"], "shots", "*-%s.json" % c["shot"])))
            if not found:
                sys.stderr.write("shotlist: no baked shot for %s/%s\n" % (c["area"], c["shot"]))
                continue
            meta = header(found[0])
            fps, n = meta["fps"], meta.get("frames", 0)
            first = max(0, int(round(c.get("start", 0) * fps)) - HANDLE)
            end = min(n, int(round(c.get("end", n / fps) * fps)) + HANDLE) if n else int(round(c["end"] * fps))
            yield c["area"], found[0], first, end, fps, meta.get("night", 0) or 0, "%02d-%s-%s" % (i + 1, c["area"], c["shot"])
    else:
        for path in sorted(glob.glob(os.path.join(job, "*", "shots", "*.json"))):
            area = path.split(os.sep)[-3]
            meta = header(path)
            yield area, path, 0, meta.get("frames", 0), meta["fps"], meta.get("night", 0) or 0, "%s-%s" % (area, os.path.basename(path)[:-5])


if __name__ == "__main__":
    a = sys.argv[1:]
    job = a[0] if a and not a[0].startswith("--") else "job"
    film = a[a.index("--film") + 1] if "--film" in a else os.path.join(job, "film.json")
    for area, path, first, end, fps, night, name in clips(job, film):
        if "--middle" in a:
            mid = (first + end) // 2
            first, end = mid, mid + 1
        print("\t".join(str(v) for v in (area, path, first, end, fps, night, name)))
