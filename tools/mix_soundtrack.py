# Lays music tracks and narration lines on the film's timeline and writes one stereo WAV.
#
#   python3 tools/mix_soundtrack.py <plan.json> <out.wav>
#
# plan.json: { "length": seconds,
#              "music": [ { "file": wav, "at": second of the film it starts at, "gain": dB,
#                           "from": seconds into the file to start from (default 0),
#                           "ride": [[second of the film, dB], ...] the level ridden over time (straight
#                                   lines between the points; added to "gain"),
#                           "in": seconds of fade-in, "out": seconds of fade-out,
#                           "until": second of the film it is cut at (default: its own end),
#                           "ring": seconds of echo left hanging after it stops (default 0) }, ... ],
#              "voice": [ { "file": wav, "at": second }, ... ], "voice_level": dB (RMS of the speech),
#              "duck": dB the music drops under each line }
# Paths are relative to the plan's folder.
import json
import os
import sys
import wave

import numpy as np

SR = 48000


def load(path):
    with wave.open(path) as f:
        n, ch, sr, sw = f.getnframes(), f.getnchannels(), f.getframerate(), f.getsampwidth()
        x = np.frombuffer(f.readframes(n), dtype={2: np.int16, 4: np.int32}[sw]).reshape(-1, ch).astype(np.float64) / float(2 ** (8 * sw - 1))
    if sr != SR:  # (plain linear resampling: fine for a rate change this small or none)
        x = np.stack([np.interp(np.arange(0, len(x), sr / SR), np.arange(len(x)), x[:, c]) for c in range(ch)], axis=1)
    return np.repeat(x, 2, axis=1) if ch == 1 else x[:, :2]


plan = json.load(open(sys.argv[1]))
here = os.path.dirname(os.path.abspath(sys.argv[1]))
size = int(plan["length"] * SR)
music = np.zeros((size, 2))
rng = np.random.default_rng(3)
for m in plan["music"]:
    x = load(os.path.join(here, m["file"])) * 10 ** (m.get("gain", 0) / 20)
    heard = np.nonzero(np.abs(x).max(axis=1) > np.abs(x).max() * 10 ** (-50 / 20))[0]
    x = x[:heard[-1] + SR // 20]  # a file may end in silence: the track ends where its sound does
    x = x[int(m.get("from", 0) * SR):]
    if "until" in m:
        x = x[:max(0, int((m["until"] - m["at"]) * SR))]
    fi, fo = int(m.get("in", 0) * SR), int(m.get("out", 0) * SR)
    if fi:
        x[:fi] *= np.linspace(0, 1, fi)[:, None] ** 1.5
    if fo:
        x[-fo:] *= np.linspace(1, 0, fo)[:, None] ** 1.5
    if m.get("ring", 0) > 0:  # let the last moments echo on: the track's end convolved with decaying noise
        tail = int(m["ring"] * SR)
        last = x[-int(1.5 * SR):]
        room = rng.standard_normal((tail, 2)) * np.exp(-np.arange(tail) / SR / (m["ring"] / 4.5))[:, None]
        n_fft = 1 << int(np.ceil(np.log2(len(last) + tail)))
        echo = np.stack([np.fft.irfft(np.fft.rfft(last[:, c], n_fft) * np.fft.rfft(room[:, c], n_fft), n_fft)[:len(last) + tail] for c in range(2)], axis=1)
        echo *= 0.5 * np.sqrt(np.mean(last ** 2)) / max(1e-9, np.sqrt(np.mean(echo[len(last):len(last) + SR // 2] ** 2)))
        x = np.concatenate([x, np.zeros((tail, 2))])
        x[-len(echo):] += echo * np.concatenate([np.linspace(0, 1, len(last)), np.ones(tail)])[:, None]
    a = int(m["at"] * SR)
    n = min(len(x), size - a)
    if m.get("ride"):
        points = sorted(m["ride"])
        when = a / SR + np.arange(n) / SR
        x = x[:n] * (10 ** (np.interp(when, [q[0] for q in points], [q[1] for q in points]) / 20))[:, None]
    music[a:a + n] += x[:n]

gain, voice = np.ones(size), np.zeros(size)
duck, ramp = 10 ** (-plan.get("duck", 7) / 20), int(0.3 * SR)
for v in plan.get("voice", []):
    line = load(os.path.join(here, v["file"]))[:, 0]
    a = int(v["at"] * SR)
    voice[a:a + len(line)] += line[:size - a]
    lo, hi = max(0, a - ramp), min(size, a + len(line) + ramp)
    dip = np.full(hi - lo, duck)
    dip[:ramp] = np.linspace(1, duck, ramp)
    dip[-ramp:] = np.linspace(duck, 1, ramp)
    gain[lo:hi] = np.minimum(gain[lo:hi], dip)
spoken = voice[np.abs(voice) > 1e-4]
if len(spoken):
    voice *= 10 ** (plan.get("voice_level", -20) / 20) / np.sqrt(np.mean(spoken ** 2))
mix = music * gain[:, None] + voice[:, None]
end = int(0.4 * SR)
mix[-end:] *= np.linspace(1, 0, end)[:, None]
mix = np.tanh(mix * 1.25) / 1.25  # a soft ceiling instead of clipping: nothing passes 0.8
with wave.open(sys.argv[2], "wb") as f:
    f.setnchannels(2)
    f.setsampwidth(2)
    f.setframerate(SR)
    f.writeframes((np.clip(mix, -1, 1) * 32767).astype(np.int16).tobytes())
db = lambda a, b: 20 * np.log10(np.sqrt(np.mean(mix[int(a * SR):int(b * SR)] ** 2)) + 1e-9)
print("%s: %.1f s, peak %.2f" % (sys.argv[2], size / SR, np.abs(mix).max()))
print("level every 4 s (dB):", " ".join("%.0f" % db(t, t + 4) for t in range(0, int(plan["length"]) - 3, 4)))
