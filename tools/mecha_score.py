# The mecha film's score and sound, made from nothing but arithmetic (no samples, no downloads): about 30 s
# of driving synth music at 192 BPM whose bar lines fall on the cuts (every shot is 5 s, four bars, from a
# downbeat at 0.25 s), with a drop at the dash (4 s) and the final burst (25.25 s), and the mecha's own
# sounds timed from the shots: the unfold, its thrusters (louder and nearer as it comes to the camera,
# panned where it is on screen, pitched by its speed and its closing speed), the whoosh as it passes the
# camera, the air brake, and the fireworks.
#
#   python3 tools/mecha_score.py [--cues shots/mecha/cues.json] [--out renders/mecha/score.wav] [--lufs -14]
#
# The cues come from `node tools/mecha-film.mjs plan`. Writes a 48 kHz stereo 24-bit wav and, beside it,
# <out>.json: its peak, its loudness (ITU-R BS.1770 / EBU R128) and, for every cut, where the loudest
# onset near it actually is in the mix.
import argparse
import json
import os
import wave

import numpy as np
from scipy.signal import butter, fftconvolve, lfilter, lfilter_zi, resample_poly, sosfilt

ap = argparse.ArgumentParser()
ap.add_argument("--cues", default="shots/mecha/cues.json")
ap.add_argument("--out", default="renders/mecha/score.wav")
ap.add_argument("--lufs", type=float, default=-14.0, help="integrated loudness to master to")
ap.add_argument("--peak", type=float, default=-1.0, help="ceiling, dB true peak (4x oversampled)")
ap.add_argument("--seed", type=int, default=7)
args = ap.parse_args()

SR = 48000
CUES = json.load(open(args.cues))
LENGTH = float(CUES.get("length", 30))
N = int(round(LENGTH * SR))
BPM = 192.0
BEAT = 60.0 / BPM          # 0.3125 s
BAR = 4 * BEAT             # 1.25 s: a shot of 5 s is four bars
GRID0 = 0.25               # a downbeat: then the cuts (4, 9, 14, 19, 24) and the final burst (25.25) are too
rng = np.random.default_rng(args.seed)


def bar(k, beat=0.0):
    return GRID0 + k * BAR + beat * BEAT


for c in CUES["cuts"]:
    k = (c - GRID0) / BAR
    if abs(k - round(k)) > 1e-6:
        print("warning: the cut at %.3f s is not on a bar line (bar %.3f)" % (c, k))

# ---------------------------------------------------------------- building blocks
mtof = lambda m: 440.0 * 2 ** ((m - 69) / 12.0)


def tt(n):
    return np.arange(n) / SR


def env(n, attack=0.002, decay=0.3, hold=0.0):
    t = tt(n)
    e = np.minimum(1.0, t / max(attack, 1e-4)) * np.exp(-np.maximum(t - attack - hold, 0) / decay)
    return e


def saw(f, n, top=9000.0, phase=0.0):
    """Band-limited saw (additive) at f Hz (f may be an array the length n: a glide)."""
    t = tt(n)
    f0 = float(np.max(f)) if np.ndim(f) else f
    k_max = max(1, min(48, int(top / max(f0, 1.0))))
    ph = 2 * np.pi * (np.cumsum(f) / SR if np.ndim(f) else f * t) + phase
    out = np.zeros(n)
    for k in range(1, k_max + 1):
        out += np.sin(k * ph) / k
    return out * (2 / np.pi)


def square(f, n, top=7000.0):
    t = tt(n)
    out = np.zeros(n)
    for k in range(1, max(2, min(31, int(top / f))) + 1, 2):
        out += np.sin(2 * np.pi * k * f * t) / k
    return out * (4 / np.pi)


def noise(n):
    return rng.standard_normal(n)


def filt(x, kind, f, order=2):
    f = np.clip(np.atleast_1d(f), 20, SR / 2 * 0.95)
    sos = butter(order, f if len(f) > 1 else f[0], btype=kind, fs=SR, output="sos")
    return sosfilt(sos, x)


def sweep(x, kind, f_of_t, block=256):
    """A filter whose cut-off moves (an array, one value per sample), done in blocks with the state carried."""
    out = np.empty_like(x)
    zi = None
    for i in range(0, len(x), block):
        fc = float(np.clip(f_of_t[min(i + block // 2, len(f_of_t) - 1)], 30, SR * 0.45))
        b, a = butter(2, fc, btype=kind, fs=SR)
        if zi is None:
            zi = lfilter_zi(b, a) * x[0]
        out[i:i + block], zi = lfilter(b, a, x[i:i + block], zi=zi)
    return out


def pan_gains(p):
    a = (np.clip(p, -1, 1) + 1) * np.pi / 4
    return np.cos(a), np.sin(a)


class Bus:
    def __init__(self):
        self.x = np.zeros((2, N))

    def add(self, at, sig, gain=1.0, pan=0.0):
        """sig mono (n,) or stereo (2, n), at seconds (may start before 0); pan a number or an array."""
        s = int(round(at * SR))
        sig = np.asarray(sig, dtype=np.float64)
        if sig.ndim == 1:
            gl, gr = pan_gains(pan)
            sig = np.vstack([sig * gl, sig * gr])
        a, b = max(0, s), min(N, s + sig.shape[1])
        if b > a:
            self.x[:, a:b] += gain * sig[:, a - s:b - s]


drums, bass, synth, fx, sends = Bus(), Bus(), Bus(), Bus(), Bus()

# ---------------------------------------------------------------- instruments
def kick(gain=1.0, big=False):
    n = int(SR * (0.9 if big else 0.42))
    t = tt(n)
    f = 46 + 110 * np.exp(-t / 0.035) + 40 * np.exp(-t / 0.006)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / (0.42 if big else 0.2))
    click = filt(noise(n), "highpass", 2500) * np.exp(-t / 0.004) * 0.35
    return np.tanh(1.6 * (body + click)) * gain


def snare(gain=1.0, tone=190.0):
    n = int(SR * 0.3)
    t = tt(n)
    body = np.sin(2 * np.pi * tone * t) * np.exp(-t / 0.05) * 0.6
    rattle = filt(noise(n), "bandpass", [1500, 9000]) * np.exp(-t / 0.13)
    return (body + rattle) * gain


def hat(gain=1.0, open_=False):
    n = int(SR * (0.32 if open_ else 0.06))
    return filt(noise(n), "highpass", 7500) * np.exp(-tt(n) / (0.12 if open_ else 0.018)) * gain


def crash(gain=1.0, length=2.2):
    n = int(SR * length)
    t = tt(n)
    x = filt(noise(n), "highpass", 3800) * np.exp(-t / 0.7)
    shimmer = sum(np.sin(2 * np.pi * f * t + rng.uniform(0, 6)) for f in (3120, 4410, 5370, 6930)) * 0.05 * np.exp(-t / 0.9)
    return (x + shimmer) * gain


def impact(gain=1.0, length=2.5):
    """A cut's hit: a deep boom, a kick, a crash and a falling sub."""
    n = int(SR * length)
    t = tt(n)
    sub = np.sin(2 * np.pi * np.cumsum(30 + 50 * np.exp(-t / 0.25)) / SR) * np.exp(-t / 0.9)
    thump = filt(noise(n), "lowpass", 220) * np.exp(-t / 0.18) * 1.2
    out = 0.9 * sub + thump
    k = kick(1.0, big=True)
    out[:len(k)] += k
    c = crash(0.7, length)
    return np.tanh(out * 1.2) * gain, c * gain


def reverse_swell(length, top=9000.0, gain=1.0):
    """Noise rising into a downbeat (it ends at the hit): a reverse cymbal and a riser."""
    n = int(SR * length)
    t = tt(n)
    shape = (t / length) ** 2.6
    x = sweep(noise(n), "lowpass", 300 + (top - 300) * (t / length) ** 2)
    x = filt(x, "highpass", 250)
    return x * shape * gain


def riser_tone(length, f0, f1, gain=1.0):
    n = int(SR * length)
    t = tt(n)
    f = f0 * (f1 / f0) ** (t / length) ** 1.5
    return saw(f, n, top=6000) * (t / length) ** 1.8 * gain


def pad(chord, length, cutoff, gain=1.0):
    """A wide supersaw chord; cutoff: a number or an array (Hz) over its length."""
    n = int(SR * length)
    left, right = np.zeros(n), np.zeros(n)
    for m in chord:
        for d, side in ((-0.11, 0), (0.0, 2), (0.12, 1)):
            v = saw(mtof(m + d), n, top=5000, phase=rng.uniform(0, 6.28))
            if side in (0, 2):
                left += v
            if side in (1, 2):
                right += v
    cut = np.broadcast_to(np.atleast_1d(cutoff), (n,)) if np.ndim(cutoff) else np.full(n, cutoff)
    a = np.minimum(1, tt(n) / 0.04) * np.minimum(1, (n - np.arange(n)) / (0.06 * SR))
    return np.vstack([sweep(left, "lowpass", cut), sweep(right, "lowpass", cut)]) * a * gain / (len(chord) * 3)


def bass_note(m, length, gain=1.0, bright=900.0):
    n = int(SR * length)
    t = tt(n)
    f = mtof(m)
    x = 0.7 * saw(f, n, top=4000) + 0.5 * np.sin(2 * np.pi * f * t) + 0.3 * np.sin(np.pi * f * t)
    x = filt(x, "lowpass", bright)
    e = np.minimum(1, t / 0.003) * np.exp(-t / 0.5) * np.minimum(1, (n - np.arange(n)) / (0.01 * SR))
    return np.tanh(1.4 * x * e) * gain


def pluck(m, length, gain=1.0, bright=4500.0):
    n = int(SR * length)
    t = tt(n)
    x = 0.6 * square(mtof(m), n, top=bright) + 0.4 * saw(mtof(m) * 1.003, n, top=bright)
    return x * np.exp(-t / 0.11) * np.minimum(1, t / 0.002) * gain


def lead(m, length, gain=1.0):
    n = int(SR * length)
    t = tt(n)
    vib = 1 + 0.004 * np.sin(2 * np.pi * 5.5 * t) * np.minimum(1, t / 0.2)
    x = saw(mtof(m) * vib, n, top=7000) + 0.6 * saw(mtof(m) * 1.007 * vib, n, top=7000)
    x = filt(x, "lowpass", 3200)
    e = np.minimum(1, t / 0.006) * (0.55 + 0.45 * np.exp(-t / 0.12)) * np.minimum(1, (n - np.arange(n)) / (0.02 * SR))
    return x * e * gain * 0.5


def bell(m, length=2.0, gain=1.0):
    n = int(SR * length)
    t = tt(n)
    f = mtof(m)
    x = sum(a * np.sin(2 * np.pi * f * r * t) * np.exp(-t / (d)) for r, a, d in ((1, 1, 1.2), (2.76, 0.5, 0.5), (5.4, 0.25, 0.25), (8.93, 0.12, 0.12)))
    return x * gain


# ---------------------------------------------------------------- the harmony: one chord a bar
D, F, A, Bb, C, E, G = 50, 53, 57, 46, 48, 52, 55  # (D3 .. ; the bass plays an octave or two down)
CHORDS = {
    "Dm": [D, F, A], "Bb": [Bb, D, F], "F": [F, A, C + 12], "C": [C, E, G], "Gm": [G - 12, Bb, D],
}
ROOT = {"Dm": 38, "Bb": 34, "F": 41, "C": 36, "Gm": 43}
PLAN = ["Dm", "Bb", "C"] + ["Dm", "Bb", "F", "C"] * 2 + ["Dm", "Bb", "F", "C"] + ["Bb", "Bb", "C", "C"] + ["C", "Dm", "Bb", "F", "F"]
# bars: 0-2 intro, 3-6 dash, 7-10 Shinjuku (the dive), 11-14 the Skytree (the hush, lifting), 15-18 Tokyo Tower (the orbit, the riser), 19 the stop, 20-23 the finale
assert len(PLAN) == 24


def section(k):
    return ("intro" if k < 3 else "dash" if k < 7 else "towers" if k < 11 else "spiral" if k < 15 else
            "sumida" if k < 19 else "stop" if k == 19 else "finale" if k < 22 else "tail")


HITS = []  # (time, what): the hits the music puts on the cuts and the big moments


def hit(at, gain, what):
    boom, c = impact(gain)
    drums.add(at, boom, 0.9)
    drums.add(at, np.vstack([c, np.roll(c, 211)]), 0.5)
    sends.add(at, c, 0.25)
    HITS.append((round(at, 3), what))


# the pads: through the whole film, the filter opening with the energy
for k, name in enumerate(PLAN):
    s = section(k)
    n_len = BAR + (2.6 if s == "tail" and k == 23 else 0.05)
    if s == "intro":
        cut = np.linspace(260 + 900 * k, 260 + 900 * (k + 1), int(SR * n_len))
        gain = 0.55
    elif s == "sumida":
        cut = 520.0 if k < 17 else np.linspace(600 + 1500 * (k - 17), 2100 + 2000 * (k - 17), int(SR * n_len))
        gain = 0.6
    elif s == "spiral":
        cut = 1800 + 1600 * np.sin(np.linspace(0, np.pi, int(SR * n_len))) ** 2  # a swell each bar (the legs sweeping)
        gain = 0.5
    elif s == "stop":
        cut = np.linspace(700, 3500, int(SR * n_len))
        gain = 0.55
    elif s == "tail":
        if k == 23:
            continue
        n_len = 2 * BAR + 2.2
        cut = np.linspace(4200, 900, int(SR * n_len))
        gain = 0.75
    else:
        cut, gain = 2600.0, 0.42
    p = pad(CHORDS[name], n_len, cut, gain)
    synth.add(bar(k), p)
    sends.add(bar(k), p, 0.35)

# the intro: a filtered pulse that opens up, a snare roll and a riser into the drop at 4 s
for k in range(3):
    for j in range(8):
        at = bar(k, j / 2)
        n = pluck(ROOT[PLAN[k]] + 24, BEAT / 2 * 0.95, 0.22 + 0.12 * k, bright=900 + 1300 * k + 160 * j)
        synth.add(at, n, pan=-0.25 if j % 2 else 0.25)
# a pickup in the first quarter second: one low swell up to the first downbeat
synth.add(0.0, riser_tone(GRID0, 60, 110, 0.18))
roll_t = bar(2, 0)
for i in range(24):
    # closer and closer together, and louder
    frac = i / 24
    at = roll_t + min(frac ** 0.6, 0.995) * (4.0 - roll_t)
    drums.add(at, snare(0.08 + 0.42 * frac ** 1.6, 180 + 80 * frac), pan=0.1)
drums.add(4.0 - 2.75, reverse_swell(2.75, 11000, 0.35))
synth.add(4.0 - 2.5, riser_tone(2.5, 110, 880, 0.12))
fx.add(4.0 - 0.9, reverse_swell(0.9, 7000, 0.4), pan=-0.2)
hit(4.0, 1.0, "the drop: the dash")

# the grooves
def groove(k, kick_on=True, snare_on=True, hats=1.0, bass_on=True, fill=False, arp=False, stabs=False, breath=False):
    """breath: the bar's last beat left without its kick, so the hit on the next bar's cut stands out"""
    name = PLAN[k]
    for b in range(4):
        if kick_on and not (breath and b == 3):
            drums.add(bar(k, b), kick(0.95))
        if snare_on and b in (1, 3):
            drums.add(bar(k, b), snare(0.55))
            sends.add(bar(k, b), snare(0.15))
    for j in range(16):
        if hats > 0:
            o = j % 4 == 2
            drums.add(bar(k, j / 4), hat((0.22 if o else 0.11) * hats, open_=o), pan=0.35 if j % 2 else -0.15)
    if bass_on:
        for j in range(8):
            m = ROOT[name] + (12 if j % 2 else 0)
            bass.add(bar(k, j / 2), bass_note(m, BEAT / 2 * 0.92, 0.5, bright=700 + 500 * (j % 2)))
    if fill:
        for j in range(4):
            drums.add(bar(k, 3 + j / 4), snare(0.25 + 0.1 * j, 210 + 30 * j), pan=-0.3 + 0.2 * j)
    if arp:
        tones = sorted(CHORDS[name])
        for j in range(16):
            m = tones[j % 3] + 12 * (1 + j // 6) + 12 * ((k - 11) // 2)
            p = pluck(m, BEAT / 4 * 1.6, 0.16 + 0.006 * j)
            synth.add(bar(k, j / 4), p, pan=np.sin(j * 0.9) * 0.6)
            sends.add(bar(k, j / 4), p, 0.4)
    if stabs:
        top = [m + 12 for m in CHORDS[name]]
        for at_beat, g in ((0, 0.5), (1.5, 0.35), (3, 0.3)):
            for m in top:
                l = lead(m, BEAT * 0.45, g / 3)
                synth.add(bar(k, at_beat), l)
                sends.add(bar(k, at_beat), l, 0.5)


# the hook over the drop: a short figure a bar on the chord's tones
HOOK = [(0, 0, 0.75), (0.75, 1, 0.5), (1.5, 2, 0.5), (2, 1, 0.5), (2.5, 2, 0.75), (3.5, 1, 0.5)]


def hook(k, gain=0.5):
    tones = sorted(CHORDS[PLAN[k]])
    for at_beat, deg, dur in HOOK:
        m = tones[deg] + 24
        l = lead(m, dur * BEAT, gain)
        synth.add(bar(k, at_beat), l, pan=0.1)
        sends.add(bar(k, at_beat), l, 0.45)


for k in range(3, 7):
    groove(k, stabs=True)
    hook(k, 0.32)
for k in range(7, 11):
    groove(k, fill=k in (8, 10))
    hook(k, 0.22)
# the Skytree (14-19 s): a hush for the low angle, the bass, snare and kick out, the hats and the hook thin;
# the hush lifts on the top-down cut (16.5 s): the kick back, then the snare and the bass on the bar before 19 s
for k in range(11, 15):
    groove(k, kick_on=k >= 13, snare_on=k == 14, hats=0.6 if k < 13 else 0.9, bass_on=k == 14)
for k in (7, 11, 13, 15):
    hit(bar(k), {7: 0.6, 11: 0.9, 13: 0.55, 15: 0.75}[k], {7: "cut: Shinjuku, the dive", 11: "cut: the Skytree, from the street", 13: "cut: the Skytree, from above", 15: "cut: Tokyo Tower, the orbit"}[k])
# Tokyo Tower (19-24 s): the arpeggio over the full groove; from the break-out of the spiral (21.5 s) a riser
# and a snare roll into the finale
for k in range(15, 19):
    groove(k, arp=True)
pull = bar(17)  # (it breaks out of the spiral towards the camera, 21.6 s)
drums.add(pull - 0.05, reverse_swell(24.0 - pull + 0.05, 12000, 0.45))
synth.add(pull, riser_tone(24.0 - pull, 98, 1175, 0.12))
for i in range(16):
    frac = i / 16
    drums.add(bar(17, 2) + (bar(19) - bar(17, 2)) * frac ** 0.7, snare(0.1 + 0.4 * frac ** 1.5, 200 + 100 * frac))
hit(24.0, 1.0, "cut: the finale (it shoots past and brakes)")
# the stop: a bar of air, a reverse cymbal into the final drop
fx.add(25.25 - 1.0, reverse_swell(1.0, 12000, 0.5))
hit(25.25, 1.15, "the final drop: the first big burst")
for k in (20, 21):
    groove(k, stabs=True, fill=k == 21)
    hook(k, 0.36)
# 28.375 (two beats after the bar at 27.75): the last chord, as the title comes up on black, ringing out under it
END = bar(22, 2)
hit(END, 0.8, "the last chord: the title comes up")
for m in CHORDS["F"] + [F + 24]:
    l = lead(m, 2.0, 0.22)
    synth.add(END, l * np.exp(-tt(len(l)) / 0.9))
    sends.add(END, l, 0.8)
synth.add(END, bell(F + 36, 2.2, 0.15))
sends.add(END, bell(F + 36, 2.2, 0.15), 0.8)

# ---------------------------------------------------------------- the mecha's own sounds, from the cues
# (the columns, in the order of cues.json "columns": film time, thruster, speed, distance, closing speed
# (negative: nearing), screen x, air brake)
F_ = np.array(CUES["frames"], dtype=np.float64)
ci = {c: i for i, c in enumerate(["t", "thruster", "speed", "distance", "closing", "x", "brake"])}
ts = F_[:, ci["t"]]
T = tt(N)
lerp_col = lambda c: np.interp(T, ts, F_[:, ci[c]])
thrust, speed, dist, closing, sx = (lerp_col(c) for c in ("thruster", "speed", "distance", "closing", "x"))
near = np.clip(12.0 / np.maximum(dist, 3.0), 0.08, 2.2)
doppler = 343.0 / (343.0 + np.clip(closing, -150, 150))
# the thrusters: a jet roar (noise through a band that climbs with speed) and a turbine whine
roar = sweep(noise(N), "lowpass", 500 + 22 * speed * doppler)
roar = filt(roar, "highpass", 90)
whine_f = (420 + 6.0 * speed) * doppler
whine = np.sin(2 * np.pi * np.cumsum(whine_f) / SR) * 0.12 + np.sin(2 * np.pi * np.cumsum(whine_f * 2.01) / SR) * 0.05
rumble = filt(noise(N), "lowpass", 90) * 1.4
level = thrust * near
jet = (0.55 * roar + whine + 0.6 * rumble) * level * 0.32
gl, gr = pan_gains(sx * 0.8)
fx.x += np.vstack([jet * gl, jet * gr])
# the whoosh when it passes the camera (distance at a minimum, near and fast)
d_frames = F_[:, ci["distance"]]
for i in range(1, len(F_) - 1):
    if d_frames[i] < d_frames[i - 1] and d_frames[i] <= d_frames[i + 1] and d_frames[i] < 11 and F_[i, ci["speed"]] > 25:
        at = F_[i, ci["t"]]
        n = int(SR * 1.4)
        t = tt(n)
        shape = np.exp(-((t - 0.7) / 0.22) ** 2)
        w = sweep(noise(n), "lowpass", 900 + 5200 * np.exp(-((t - 0.62) / 0.18) ** 2))
        pan = np.tanh((t - 0.7) * 6) * 0.9  # left to right across the camera
        g_l, g_r = pan_gains(pan)
        fx.add(at - 0.7, np.vstack([w * shape * g_l, w * shape * g_r]), 0.9)
        HITS.append((round(at, 3), "whoosh: it passes the camera (%.1f m)" % d_frames[i]))
# the unfold: servos and the plates locking, the flash's chime
for u in CUES["unfold"]:
    n = int(SR * 0.55)
    t = tt(n)
    servo = np.sin(2 * np.pi * np.cumsum(260 + 900 * (t / 0.55) ** 1.4) / SR) * 0.25 * np.minimum(1, t / 0.02) * np.exp(-t / 0.5)
    fx.add(u, servo, 0.6, pan=0.15)
    for j, (dt_, pitch) in enumerate(((0.06, 1.0), (0.21, 1.25), (0.36, 0.9), (0.52, 1.5))):
        m = int(SR * 0.25)
        tm = tt(m)
        clank = sum(np.sin(2 * np.pi * f * pitch * tm) * a for f, a in ((610, 1), (1430, 0.6), (2860, 0.35), (4170, 0.2))) * np.exp(-tm / 0.05)
        clank += filt(noise(m), "highpass", 3000) * np.exp(-tm / 0.012) * 0.6
        fx.add(u + dt_, clank, 0.35, pan=(-0.4, 0.4, -0.2, 0.3)[j])
    chime = bell(D + 36, 1.8, 0.25) + bell(A + 36, 1.8, 0.18)
    synth.add(u, chime)
    sends.add(u, chime, 0.7)
    kk = kick(0.5)
    drums.add(u, kk)
    HITS.append((round(u, 3), "unfold"))
# the air brake: a hiss falling in pitch and the wings slamming open
for b in CUES["brake"]:
    n = int(SR * 1.0)
    t = tt(n)
    hiss = sweep(noise(n), "lowpass", 300 + 5000 * np.exp(-t / 0.25)) * np.exp(-t / 0.35) * np.minimum(1, t / 0.01)
    fx.add(b - 0.03, hiss, 0.55, pan=0.2)
    m = int(SR * 0.4)
    tm = tt(m)
    slam = sum(np.sin(2 * np.pi * f * tm) * a for f, a in ((180, 1), (410, 0.5), (1230, 0.3))) * np.exp(-tm / 0.09)
    fx.add(b, np.tanh(2 * slam), 0.4, pan=0.2)
    HITS.append((round(b, 3), "air brake"))
# the fireworks: a boom (on the picture: the sound's 2 s flight over 600 m is left out, as films do) and
# the crackle of the willows
for bu in CUES["bursts"]:
    at, size = bu["t"], bu.get("size", 150)
    n = int(SR * 2.4)
    t = tt(n)
    boom = filt(noise(n), "lowpass", 160) * np.exp(-t / 0.5) * 1.6 + np.sin(2 * np.pi * np.cumsum(38 + 40 * np.exp(-t / 0.08)) / SR) * np.exp(-t / 0.6)
    g = 0.35 * (size / 150) ** 0.5
    p = float(np.clip((bu["at"][0] - 300) / 300, -0.7, 0.7)) * -1
    fx.add(at, np.tanh(boom * 1.4), g, pan=p)
    sends.add(at, boom, g * 0.4)
    if bu.get("type") in ("kamuro", "shin", "kiku"):
        m = int(SR * 2.2)
        cr = np.zeros(m)
        for _ in range(int(140 * size / 150)):
            s0 = min(int(rng.uniform(0.25, 2.1) ** 1.3 / 2.1 ** 0.3 * SR), m - 300)  # (thinning out)
            cr[s0:s0 + 300] += filt(noise(300), "highpass", 2500) * np.exp(-np.arange(300) / 40) * rng.uniform(0.3, 1)
        fx.add(at + 0.15, np.vstack([cr, np.roll(cr, 97)]) * np.exp(-tt(m) / 1.4), 0.25)
    HITS.append((round(at, 3), "firework: %s" % bu.get("type")))

# ---------------------------------------------------------------- the mix
# the kick pumps the pads and the bass (sidechain)
pump = np.ones(N)
for k in range(24):
    if section(k) in ("dash", "towers", "spiral", "finale"):
        for b in range(4):
            s = int(bar(k, b) * SR)
            n = int(BEAT * SR)
            seg = 1 - 0.55 * np.exp(-tt(n) / 0.09)
            pump[s:s + n] = np.minimum(pump[s:s + n], seg[:max(0, min(n, N - s))])
synth.x *= pump
bass.x *= 0.6 + 0.4 * pump
# the reverb: a stereo hall made from decaying noise
irn = int(SR * 2.4)
ir_t = tt(irn)
ir = np.vstack([filt(noise(irn), "lowpass", 6000) * np.exp(-ir_t / 0.55), filt(noise(irn), "lowpass", 6000) * np.exp(-ir_t / 0.55)])
ir /= np.sqrt(np.sum(ir ** 2, axis=1, keepdims=True))
wet = np.vstack([fftconvolve(sends.x[c], ir[c])[:N] for c in range(2)])
music = drums.x * 0.9 + bass.x * 1.0 + synth.x * 0.8 + wet * 0.5
mix = music + fx.x * 0.9
mix = np.vstack([filt(mix[c], "highpass", 28) for c in range(2)])
# fades: in over 0.05 s, out over the last 1.5 s (assemble.mjs fades the picture too)
mix[:, :int(0.05 * SR)] *= np.linspace(0, 1, int(0.05 * SR))
fo = int(1.5 * SR)
mix[:, -fo:] *= np.linspace(1, 0, fo) ** 1.5


# ---------------------------------------------------------------- loudness (ITU-R BS.1770-4) and peaks
def k_weight(x):
    # the two stages at 48 kHz, as the standard gives them
    b1, a1 = [1.53512485958697, -2.69169618940638, 1.19839281085285], [1.0, -1.69065929318241, 0.73248077421585]
    b2, a2 = [1.0, -2.0, 1.0], [1.0, -1.99004745483398, 0.99007225036621]
    return lfilter(b2, a2, lfilter(b1, a1, x))


def loudness(x):
    kw = np.vstack([k_weight(x[c]) for c in range(2)])
    step, win = int(0.1 * SR), int(0.4 * SR)
    blocks = np.array([np.sum(np.mean(kw[:, i:i + win] ** 2, axis=1)) for i in range(0, x.shape[1] - win + 1, step)])
    lk = -0.691 + 10 * np.log10(np.maximum(blocks, 1e-12))
    gated = blocks[lk > -70]
    rel = -0.691 + 10 * np.log10(np.mean(gated)) - 10
    final = blocks[(lk > -70) & (lk > rel)]
    integrated = -0.691 + 10 * np.log10(np.mean(final))
    win3 = int(3 * SR)
    short = [-0.691 + 10 * np.log10(max(np.sum(np.mean(kw[:, i:i + win3] ** 2, axis=1)), 1e-12)) for i in range(0, x.shape[1] - win3 + 1, step)]
    return integrated, max(short)


def true_peak(x):
    return max(np.max(np.abs(resample_poly(x[c], 4, 1))) for c in range(2))


def limit(x, ceiling):
    """A look-ahead peak limiter (5 ms look-ahead, 80 ms release)."""
    look = int(0.005 * SR)
    peak = np.max(np.abs(x), axis=0)
    need = np.minimum(1.0, ceiling / np.maximum(peak, 1e-9))
    # the gain has to be down before the peak: a running minimum over the look-ahead
    from scipy.ndimage import minimum_filter1d
    g = minimum_filter1d(need, size=2 * look + 1, origin=0)
    # smooth: instant attack (already ahead), exponential release
    rel = np.exp(-1 / (0.08 * SR))
    out = np.empty_like(g)
    cur = 1.0
    for i in range(len(g)):
        cur = g[i] if g[i] < cur else g[i] + (cur - g[i]) * rel
        out[i] = cur
    return x * out


ceiling = 10 ** ((args.peak - 0.3) / 20)
gain_db = 0.0
for _ in range(4):
    y = limit(mix * 10 ** (gain_db / 20), ceiling)
    lufs, _ = loudness(y)
    gain_db += args.lufs - lufs
    if abs(args.lufs - lufs) < 0.1:
        break
y = limit(mix * 10 ** (gain_db / 20), ceiling)
tp = true_peak(y)
if tp > 10 ** (args.peak / 20):
    y *= 10 ** (args.peak / 20) / tp
lufs, short_max = loudness(y)
peak = np.max(np.abs(y))
tp = true_peak(y)

# ---------------------------------------------------------------- write (24 bit)
os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
dither = (rng.random(y.shape) - rng.random(y.shape)) / (2 ** 23)
pcm = np.clip(np.round((y + dither) * (2 ** 23 - 1)), -2 ** 23, 2 ** 23 - 1).astype("<i4").T.ravel()
raw = pcm.view(np.uint8).reshape(-1, 4)[:, :3].tobytes()
with wave.open(args.out, "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(3)
    w.setframerate(SR)
    w.writeframes(raw)


# ---------------------------------------------------------------- where the hits are, measured from the mix
LOW = None


def onsets(x, at, reach=0.1):
    """Where the hit is heard near `at`: in the low band (under 150 Hz, the booms and kicks), 1 ms frames,
    the moment the level first reaches half (-6 dB) of its peak within reach; and how far it jumps over the
    level just before."""
    global LOW
    if LOW is None:
        LOW = np.abs(filt(x[0] + x[1], "lowpass", 150, order=4))
    hop = int(0.001 * SR)
    a, b = max(0, int((at - reach) * SR)), min(N, int((at + reach) * SR))
    lev = LOW[a:b][: (b - a) // hop * hop].reshape(-1, hop).max(axis=1)
    p = int(np.argmax(lev))
    j = p
    while j > 0 and lev[j - 1] >= 0.5 * lev[p]:
        j -= 1
    before = np.median(lev[max(0, j - 60):max(1, j - 10)])
    return round(a / SR + j * hop / SR - at, 4), round(float(20 * np.log10(lev[p] / max(before, 1e-6))), 1)


report = {
    "file": args.out, "seconds": round(N / SR, 3), "rate": SR, "bpm": BPM, "bar": BAR, "downbeat": GRID0,
    "integrated_lufs": round(lufs, 2), "short_term_max_lufs": round(short_max, 2),
    "sample_peak_dbfs": round(20 * np.log10(peak), 2), "true_peak_dbtp": round(20 * np.log10(tp), 2),
    "gain_db": round(gain_db, 2),
    "cuts": [], "hits": [],
}
for c in CUES["cuts"] + [25.25]:
    off, rise = onsets(y, c)
    report["cuts"].append({"at": c, "onset_offset_ms": round(off * 1000, 1), "rise_db": rise})
for at, what in sorted(HITS):
    report["hits"].append({"at": at, "what": what})
with open(os.path.splitext(args.out)[0] + ".json", "w") as f:
    json.dump(report, f, indent=1, ensure_ascii=False)
print("%s: %.2f s, %d Hz stereo 24-bit" % (args.out, N / SR, SR))
print("loudness %.1f LUFS integrated (short-term max %.1f), sample peak %.2f dBFS, true peak %.2f dBTP" % (lufs, short_max, report["sample_peak_dbfs"], report["true_peak_dbtp"]))
for c in report["cuts"]:
    print("  cut %6.2f s: onset %+6.1f ms (rise %.0f dB)" % (c["at"], c["onset_offset_ms"], c["rise_db"]))
for h in report["hits"]:
    print("  %6.2f s  %s" % (h["at"], h["what"]))
