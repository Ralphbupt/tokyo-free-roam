# A stand-in soundtrack for the sample film, made from nothing but arithmetic (no samples, no downloads):
# a synthesised music bed that follows the cut (day, night, light show, title), with the narration laid
# over it and the music ducked under each line. Meant to be replaced by real music and a real voice.
#
#   python3 tools/placeholder_bgm.py <folder with vo1.wav ... (48 kHz mono)> <out.wav>
#
# The timings below belong to shots/sample3-cut.json.
import sys
import wave

import numpy as np

SR = 48000
NIGHT, SHOW, WORD, END, TOTAL = 22.7, 35.7, 51.0, 56.7, 60.7  # where the film turns
VOICE = [1.2, 5.6, 10.3, 16.0, 24.0, 34.3, 52.6]  # when each narration line starts
BAR = SHOW / 15  # fifteen bars up to the light show: 2.38 s a bar, about 101 beats a minute
BEAT = BAR / 4
rng = np.random.default_rng(7)

NOTE = {"C": 0, "C#": 1, "D": 2, "D#": 3, "E": 4, "F": 5, "F#": 6, "G": 7, "G#": 8, "A": 9, "A#": 10, "B": 11}
hz = lambda name, octave: 440.0 * 2 ** ((NOTE[name] + 12 * (octave - 4) - 9) / 12)
CHORDS = {"D": ("D", "F#", "A"), "Bm": ("B", "D", "F#"), "G": ("G", "B", "D"), "A": ("A", "C#", "E")}
DAY, DUSK = ["D", "Bm", "G", "A"], ["Bm", "G", "D", "A"]


def chord_at(t):
    bar = int(t / BAR)
    return CHORDS[(DAY if t < NIGHT or t >= SHOW else DUSK)[bar % 4]]


def tone(freq, seconds, partials, detune=0.0):
    t = np.arange(int(seconds * SR)) / SR
    out = np.zeros_like(t)
    for n, level in enumerate(partials, 1):
        out += level * np.sin(2 * np.pi * freq * n * (1 + detune) * t + n)
    return out


def envelope(n, attack, release):
    env = np.ones(n)
    a, r = min(n, int(attack * SR)), min(n, int(release * SR))
    env[:a] = np.linspace(0, 1, a)
    env[n - r:] *= np.linspace(1, 0, r)
    return env


def put(bus, at, left, right=None):
    i = int(at * SR)
    if i >= bus.shape[1]:
        return
    n = min(len(left), bus.shape[1] - i)
    bus[0, i:i + n] += left[:n]
    bus[1, i:i + n] += (left if right is None else right)[:n]


soft = [1 / n ** 1.7 for n in range(1, 7)]
pluck = [1, 0.5, 0.25, 0.12]
bright = [1, 0.7, 0.5, 0.4, 0.3, 0.22, 0.15, 0.1]
size = int(TOTAL * SR)
wet, dry = np.zeros((2, size)), np.zeros((2, size))  # what gets a hall around it, and what stays close

# the chords: a slow soft pad, one chord a bar, a little wider and brighter in the light show
t = 0.0
while t < TOTAL - 0.1:
    names = chord_at(min(t, END - 0.01)) if t < END else CHORDS["D"]
    length = BAR + 0.9 if t < END else TOTAL - t
    level = 0.05 if t < NIGHT else 0.036 if t < SHOW else 0.062
    for k, name in enumerate(names):
        for octave in ((3, 4) if t < SHOW else (3, 4, 5)):
            f = hz(name, octave)
            env = envelope(int(length * SR), 0.7, 0.9)
            put(wet, t, tone(f, length, soft, -0.0025) * env * level, tone(f, length, soft, 0.0025) * env * level)
    t += BAR if t < END else TOTAL

# the broken chord over it: eighth notes by day, quarter notes at night, sixteenths in the show
t, step = BAR, 0
while t < END:
    gap = BEAT / 2 if t < NIGHT else BEAT if t < SHOW else BEAT / 4
    names = chord_at(t)
    pattern = [0, 1, 2, 1, 3, 2, 1, 2] if t < SHOW else [0, 2, 1, 3, 2, 4, 3, 5]
    idx = pattern[step % len(pattern)]
    f = hz(names[idx % 3], (4 if t < NIGHT else 3 if t < SHOW else 4) + idx // 3)
    n = int(0.9 * SR)
    note = tone(f, 0.9, pluck if t < SHOW else bright) * np.exp(-np.arange(n) / SR / (0.22 if t >= SHOW else 0.32))
    level = (0.07 if t < NIGHT else 0.05 if t < SHOW else 0.055) * (1.25 if t >= WORD else 1)
    pan = 0.5 + 0.35 * np.sin(step * 1.3)
    for echo, drop in ((0.0, 1.0), (BEAT * 0.75, 0.38), (BEAT * 1.5, 0.15)):
        put(wet, t + echo, note * level * drop * (1 - pan), note * level * drop * pan)
        pan = 1 - pan
    t += gap
    step += 1

# the low end: a long root by day and night, driving eighths in the show
t = 0.0
while t < END:
    root = chord_at(t)[0]
    if t < SHOW:
        n = int(BAR * SR)
        put(dry, t, tone(hz(root, 2), BAR, [1, 0.3]) * envelope(n, 0.15, 0.5) * (0.085 if t < NIGHT else 0.11))
        t += BAR
    else:
        n = int(BEAT / 2 * SR)
        put(dry, t, tone(hz(root, 2), BEAT / 2, [1, 0.45, 0.2]) * np.exp(-np.arange(n) / SR / 0.16) * 0.15)
        t += BEAT / 2

# drums, only in the show: a kick on every beat, a hat between
t = SHOW
while t < END - 0.05:
    n = int(0.4 * SR)
    s = np.arange(n) / SR
    put(dry, t, np.sin(2 * np.pi * (45 * s + 90 * 0.03 * (1 - np.exp(-s / 0.03)))) * np.exp(-s / 0.16) * 0.42)
    hat = np.diff(rng.standard_normal(int(0.08 * SR) + 1)) * np.exp(-np.arange(int(0.08 * SR)) / SR / 0.02) * 0.11
    put(dry, t + BEAT / 2, hat * 0.7, hat)
    t += BEAT

# a rise into the show, and a boom where it starts, where the word stands complete, and on the title
n = int(3.4 * SR)
s = np.arange(n) / SR
rise = (np.convolve(rng.standard_normal(n), np.ones(24) / 24, "same") * 0.5 + np.sin(2 * np.pi * (180 * s + 200 * s ** 2)) * 0.25) * (s / 3.4) ** 2.2 * 0.11
put(wet, SHOW - 3.4, rise)
for at, level in ((SHOW, 1.0), (WORD, 0.8), (END, 0.6)):
    n = int(2.6 * SR)
    s = np.arange(n) / SR
    boom = np.sin(2 * np.pi * (38 * s + 30 * 0.08 * (1 - np.exp(-s / 0.08)))) * np.exp(-s / 0.7) * 0.5
    crash = np.diff(rng.standard_normal(n + 1)) * np.exp(-s / 0.5) * 0.05
    put(dry, at, boom * level)
    put(wet, at, crash * level, np.roll(crash, 37) * level)

# a hall around the pad, the broken chords and the crashes: an echo of decaying noise
tail = int(2.2 * SR)
room = rng.standard_normal((2, tail)) * np.exp(-np.arange(tail) / SR / 0.55) * 0.012
n_fft = 1 << int(np.ceil(np.log2(size + tail)))
for ch in range(2):
    wet[ch] += np.fft.irfft(np.fft.rfft(wet[ch], n_fft) * np.fft.rfft(room[ch], n_fft), n_fft)[:size] * 0.6
music = wet + dry
music *= np.concatenate([np.linspace(0, 1, SR), np.ones(size - 4 * SR), np.linspace(1, 0, 3 * SR) ** 1.5])[None, :size]

# the narration over it, the music pulled down under each line
gain, voice = np.ones(size), np.zeros(size)
for i, at in enumerate(VOICE, 1):
    with wave.open("%s/vo%d.wav" % (sys.argv[1], i)) as f:
        assert f.getframerate() == SR and f.getnchannels() == 1 and f.getsampwidth() == 2
        line = np.frombuffer(f.readframes(f.getnframes()), dtype=np.int16) / 32768.0
    a = int(at * SR)
    voice[a:a + len(line)] += line[:size - a]
    ramp = int(0.25 * SR)
    lo, hi = max(0, a - ramp), min(size, a + len(line) + ramp)
    dip = np.ones(hi - lo) * 0.5
    dip[:ramp] = np.linspace(1, 0.5, ramp)
    dip[-ramp:] = np.linspace(0.5, 1, ramp)
    gain[lo:hi] = np.minimum(gain[lo:hi], dip)
voice *= 0.5 / max(1e-6, np.sqrt(np.mean(voice[voice != 0] ** 2))) * 0.2  # an even speaking level
mix = music * gain[None, :] * (0.9 / max(1e-6, np.abs(music).max())) * 0.55 + voice[None, :]
mix = np.tanh(mix * 1.4) / np.tanh(1.4)  # a soft ceiling
with wave.open(sys.argv[2], "wb") as f:
    f.setnchannels(2)
    f.setsampwidth(2)
    f.setframerate(SR)
    f.writeframes((np.clip(mix.T, -1, 1) * 32767).astype(np.int16).tobytes())
print("%s: %.1f s, peak %.2f, music %.3f rms, voice %.3f rms" % (sys.argv[2], size / SR, np.abs(mix).max(), np.sqrt(np.mean((music * gain) ** 2)), np.sqrt(np.mean(voice[voice != 0] ** 2))))
