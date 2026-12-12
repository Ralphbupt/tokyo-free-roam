// Measures the festival fireworks' sound in a real (headless) Chrome with the dev server running, all rendered
// offline at 48 kHz: the live recipe (firework-sound.js scheduled shot by shot) against the pre-rendered bank the
// game plays; peaks through the output bus (audio.js makeOutputBus) and how far a burst ducks the other sounds;
// the nodes each way creates and how long it takes to render; and WAVs (with spectrograms, if ffmpeg is there).
//   node tools/audio-measure.mjs [out dir=renders/audio] [--url http://localhost:5183] [--only 01234]
//     [--original <audio.js from before the bank>]   (part 0: the recipe moved sample for sample)
//   --only echo [--no-wav] [--echo-d 150,900,4000]: only the A/B of the echoes (fireworkBang's `echo`), and its WAVs
// Writes <out>/measure.json, <out>/wav/*.wav, <out>/wav/*.png.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { url: { type: 'string', default: 'http://localhost:5183' }, only: { type: 'string', default: '' }, original: { type: 'string', default: '' }, 'no-wav': { type: 'boolean', default: false }, 'echo-d': { type: 'string', default: '' } } });
const out = positionals[0] || 'renders/audio';
mkdirSync(join(out, 'wav'), { recursive: true });
const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'].find(existsSync);
const dir = mkdtempSync(join(tmpdir(), 'tokyo-audio-'));
const browser = spawn(chrome, ['--headless=new', `--user-data-dir=${dir}`, '--remote-debugging-port=0', '--no-first-run', '--mute-audio', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let log = '';
const port = await new Promise((ok) => browser.stderr.on('data', (c) => { log += c; const m = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//); if (m) ok(Number(m[1])); }));
let page;
for (let i = 0; i < 50 && !page; i++) { page = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())).find((t) => t.type === 'page'); await sleep(200); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const wait = new Map(), errors = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  const w = wait.get(m.id);
  if (w) { wait.delete(m.id); w(m); }
};
const send = (method, params = {}) => new Promise((ok) => { const i = ++id; wait.set(i, ok); ws.send(JSON.stringify({ id: i, method, params })); });
const run = async (e) => {
  const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
};

// ---------------------------------------------------------------- in the page
async function setup() {
  const A = await import('/src/audio.js');
  // the very module audio.js uses (after an edit the dev server serves it as ...?t=), so the bank is the game's
  const served = await fetch('/src/audio.js').then((r) => r.text());
  const FS = await import(served.match(/from\s*["']([^"']*firework-sound\.js[^"']*)["']/)[1]);
  const RATE = 48000, MASTER = 0.5;
  const db = (x) => (x > 0 ? 20 * Math.log10(x) : -999);
  const level = (d, radius = 150) => (0.5 / (1 + (d / 700) ** 1.5)) * Math.min(1.4, Math.max(0.5, radius / 150));
  const bank = await FS.fireworkBank();

  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const p = i + k, q = p + len / 2;
          const tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
          re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
          const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
        }
      }
    }
  }
  const BANDS = [[0, 120], [120, 500], [500, 2000], [2000, 8000], [8000, 20000]];
  // levels of a stereo signal [left, right] from sample `from` on, the two channels' energy summed: peak (either
  // channel), RMS over 4 s, RMS of the first 50 ms, each band's share of that 4 s; and the channels' correlation
  function metrics([x, y], from) {
    const L = 4 * RATE, N = 1 << 18, dB = (e) => 10 * Math.log10(Math.max(1e-30, e));
    let peak = 0, sum = 0, sum50 = 0, xy = 0, xx = 0, yy = 0, mx = 0, my = 0;
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]), Math.abs(y[i]));
    const bandE = BANDS.map(() => 0);
    for (const ch of [x, y]) {
      const re = new Float64Array(N), im = new Float64Array(N);
      for (let i = 0; i < L; i++) {
        const v = ch[from + i] || 0;
        sum += v * v;
        if (i < 0.05 * RATE) sum50 += v * v;
        re[i] = v;
      }
      fft(re, im);
      BANDS.forEach(([lo, hi], b) => {
        for (let k = Math.max(1, Math.ceil((lo * N) / RATE)); k < Math.min(N / 2, (hi * N) / RATE); k++) bandE[b] += re[k] * re[k] + im[k] * im[k];
      });
    }
    for (let i = from; i < from + L; i++) { mx += x[i] || 0; my += y[i] || 0; }
    mx /= L; my /= L;
    for (let i = from; i < from + L; i++) { const a = (x[i] || 0) - mx, b = (y[i] || 0) - my; xy += a * b; xx += a * a; yy += b * b; }
    return { peak: db(peak), rms: dB(sum / L), rms50: dB(sum50 / (0.05 * RATE)), bands: bandE.map((e) => dB((2 * e) / N / L)), corr: xy / Math.sqrt(xx * yy || 1) };
  }

  // nodes created by the shots, and when each lives (created at the call, gone when its source ends)
  function instrument(ctx, rec) {
    for (const name of ['createGain', 'createBiquadFilter', 'createOscillator', 'createBufferSource']) {
      const orig = ctx[name].bind(ctx);
      ctx[name] = (...args) => {
        const node = orig(...args);
        rec.nodes++;
        rec.pending++;
        if (node.start) {
          const start = node.start.bind(node), stop = node.stop.bind(node);
          node.start = (...a) => {
            const when = a[0] || 0, offset = a[1] || 0;
            node.__v = { born: rec.call, n: rec.pending, end: when + (node.buffer ? node.buffer.duration - offset : Infinity), delay: rec.delay };
            rec.pending = 0;
            rec.voices.push(node.__v);
            start(...a);
          };
          node.stop = (when) => { node.__v.end = Math.min(node.__v.end, when); stop(when); };
        }
        return node;
      };
    }
  }
  function peakAlive(rec) {
    const ev = [];
    for (const v of rec.voices) { ev.push([v.born, v.n]); ev.push([v.end + v.delay, -v.n]); }
    ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let now = 0, most = 0;
    for (const [, n] of ev) { now += n; most = Math.max(most, now); }
    return most;
  }

  // the slots rule of GameAudio.firework: no more than five booms begin within any tenth of a second
  function admit(times) {
    let slots = [];
    const kept = [];
    for (const start of times) {
      slots = slots.filter((t) => t > start - 0.1);
      if (slots.length >= 5) continue;
      slots.push(start);
      kept.push(start);
    }
    return kept;
  }

  // a band-limited noise at -26 dBFS RMS (an engine and the city), deterministic
  async function bedNoise(seconds) {
    const ctx = new OfflineAudioContext(1, Math.ceil(seconds * RATE), RATE);
    const white = ctx.createBuffer(1, ctx.length, RATE);
    const w = white.getChannelData(0);
    let s = 12345;
    for (let i = 0; i < w.length; i++) { s = (s * 1103515245 + 12345) >>> 0; w[i] = s / 2 ** 31 - 1; }
    const src = ctx.createBufferSource();
    src.buffer = white;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 80;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1500;
    src.connect(hp); hp.connect(lp); lp.connect(ctx.destination);
    src.start(0);
    const buf = await ctx.startRendering();
    const x = buf.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
    const k = 10 ** (-26 / 20) / Math.sqrt(sum / x.length);
    for (let i = 0; i < x.length; i++) x[i] *= k;
    return buf;
  }

  // One offline render through the game's output bus. Shots at `times` (s; the travel delay left out, it is
  // the same for each), `mode` 'old' (the recipe live) or 'new' (the bank). Taps: 0 compressor input (after the
  // master gain of 0.5), 1 compressor output, 2 limiter output, 3 master input; each tap is [left, right].
  async function render({ mode, d, times, noise = null, seconds, pick = null, rec = null }) {
    const ctx = new OfflineAudioContext(8, Math.ceil(seconds * RATE), RATE);
    const merger = ctx.createChannelMerger(8);
    merger.connect(ctx.destination);
    const tap = (node, k) => { const s = ctx.createChannelSplitter(2); node.connect(s); s.connect(merger, 0, 2 * k); s.connect(merger, 1, 2 * k + 1); };
    const limiterOut = ctx.createGain();
    const bus = A.makeOutputBus(ctx, limiterOut);
    bus.master.gain.value = MASTER;
    const input = ctx.createGain();
    input.connect(bus.master);
    tap(bus.master, 0); tap(bus.compressor, 1); tap(limiterOut, 2); tap(input, 3);
    if (noise) { const s = ctx.createBufferSource(); s.buffer = noise; s.connect(input); s.start(0); }
    const lv = level(d);
    const stereoNoise = mode === 'old' ? FS.makeNoise(ctx, 2) : null;
    if (rec) { instrument(ctx, rec); rec.delay = d / 340; }
    const t0 = performance.now();
    const random = Math.random;
    times.forEach((start, i) => {
      if (rec) rec.call = start - 0.02;
      if (mode === 'old') {
        const clarity = FS.fireworkClarity(d);
        FS.fireworkBang(ctx, input, stereoNoise, start, clarity, lv);
        if (d < 2500) FS.fireworkCrackle(ctx, input, stereoNoise, start, clarity, lv);
      } else {
        if (pick !== null) Math.random = () => ((pick + i) % 6 + 0.5) / 6; // each take in turn, of two or three
        try { FS.playFirework(ctx, input, bank, d, lv, start); } finally { Math.random = random; }
      }
    });
    const buf = await ctx.startRendering();
    const ms = performance.now() - t0;
    return { ms, ch: [0, 1, 2, 3].map((k) => [buf.getChannelData(2 * k), buf.getChannelData(2 * k + 1)]) };
  }

  // interleaved 16-bit stereo
  const toWav16 = ([x, y]) => {
    const b = new Uint8Array(x.length * 4);
    const v = new DataView(b.buffer);
    const q = (s) => Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
    for (let i = 0; i < x.length; i++) { v.setInt16(i * 4, q(x[i]), true); v.setInt16(i * 4 + 2, q(y[i]), true); }
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(s);
  };

  const seeded = (seed) => () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // The echo A/B: the live recipe with echo 'A' or 'B2' (firework-sound.js), each shot seeded on its own
  // (bang and crackle apart), so the variants differ in their echoes only. Taps: [master input, limiter output].
  async function echoRender({ variant, d, shots, seed, seconds }) {
    const ctx = new OfflineAudioContext(4, Math.ceil(seconds * RATE), RATE);
    const merger = ctx.createChannelMerger(4);
    merger.connect(ctx.destination);
    const tap = (node, k) => { const s = ctx.createChannelSplitter(2); node.connect(s); s.connect(merger, 0, 2 * k); s.connect(merger, 1, 2 * k + 1); };
    const limiterOut = ctx.createGain();
    const bus = A.makeOutputBus(ctx, limiterOut);
    bus.master.gain.value = MASTER;
    const input = ctx.createGain();
    input.connect(bus.master);
    tap(input, 0); tap(limiterOut, 1);
    const random = Math.random, lv = level(d), clarity = FS.fireworkClarity(d);
    let echoes;
    try {
      Math.random = seeded(seed);
      const noise = FS.makeNoise(ctx, 2);
      shots.forEach((start, j) => {
        Math.random = seeded(seed * 1000 + j);
        const t = FS.fireworkBang(ctx, input, noise, start, clarity, lv, variant);
        echoes ??= t;
        Math.random = seeded(seed * 1000 + j + 500);
        if (d < 2500) FS.fireworkCrackle(ctx, input, noise, start, clarity, lv);
      });
    } finally { Math.random = random; }
    const buf = await ctx.startRendering();
    return { echoes, ch: [0, 1].map((k) => [buf.getChannelData(2 * k), buf.getChannelData(2 * k + 1)]) };
  }
  // one shot's levels: peak, the first 50 ms, each echo's window (from its start to the next's; the last 0.4 s)
  // with three bands, and the channels' correlation over 4 s
  function echoMetrics([x, y], from, echoes) {
    const dB = (e) => 10 * Math.log10(Math.max(1e-30, e));
    const m = metrics([x, y], from);
    const N = 1 << 15, bands = [[0, 120], [120, 500], [500, 2000]];
    const windows = echoes.map((t, i) => {
      const a = Math.round(t * RATE), b = Math.round((i < 3 ? echoes[i + 1] : t + 0.4) * RATE), len = b - a;
      let sum = 0;
      const e = bands.map(() => 0);
      for (const ch of [x, y]) {
        const re = new Float64Array(N), im = new Float64Array(N);
        for (let k = 0; k < len; k++) { const v = ch[a + k] || 0; sum += v * v; re[k] = v; }
        fft(re, im);
        bands.forEach(([lo, hi], j) => { for (let k = Math.max(1, Math.ceil((lo * N) / RATE)); k < (hi * N) / RATE; k++) e[j] += re[k] * re[k] + im[k] * im[k]; });
      }
      return { rms: dB(sum / len), bands: e.map((v) => dB((2 * v) / N / len)) };
    });
    return { peak: m.peak, rms50: m.rms50, corr: m.corr, windows };
  }

  window.__m = { FS, A, RATE, bank, db, level, metrics, render, admit, bedNoise, peakAlive, toWav16, seeded, echoRender, echoMetrics };
  const info = (b) => ({ rate: b.sampleRate, channels: b.numberOfChannels, seconds: b.duration });
  return { tiers: bank.tiers.map((t) => ({ top: t.top, clarity: t.clarity, air: t.air, takes: t.buffers.length, ...info(t.buffers[0]) })),
    crackle: bank.crackle.map((c) => ({ ticks: c.ticks, takes: c.buffers.length, ...info(c.buffers[0]) })), bytes: bank.bytes, ms: bank.ms };
}

// 1. old against new at the master input, `runs` renders each
async function compare(d, runs) {
  const { render, metrics, RATE } = window.__m;
  const res = { old: [], new: [] };
  for (const mode of ['old', 'new']) {
    for (let i = 0; i < runs; i++) {
      const r = await render({ mode, d, times: [0.05], seconds: 4.1, pick: i });
      res[mode].push(metrics(r.ch[3], Math.round(0.05 * RATE)));
    }
  }
  return res;
}

// 2. peaks through the bus, and the duck of a steady -26 dBFS bed under it
async function busCase(d, times, seconds) {
  const { render, bedNoise, db, RATE } = window.__m;
  const bed = await bedNoise(seconds);
  const fw = await render({ mode: 'new', d, times, seconds, pick: 0 });
  const peak = (pair) => { let p = 0; for (const x of pair) for (const v of x) p = Math.max(p, Math.abs(v)); return db(p); };
  let over = 0; // (samples of either channel)
  for (const x of fw.ch[1]) for (const v of x) if (Math.abs(v) > 0.7) over++;
  const alone = await render({ mode: 'new', d, times: [], noise: bed, seconds });
  const mix = await render({ mode: 'new', d, times, noise: bed, seconds, pick: 0 });
  // the compressor is a gain on its input delayed by its lookahead: find the delay on the bed alone, then the
  // gain each 10 ms window applies (least squares, out against delayed in), and compare it with the bed alone
  const lagOf = (inp, outp) => {
    let best = 0, bestC = -Infinity;
    for (let lag = 0; lag < 1024; lag++) {
      let c = 0;
      for (let i = RATE; i < RATE + 24000; i++) c += outp[i] * inp[i - lag];
      if (c > bestC) { bestC = c; best = lag; }
    }
    return best;
  };
  const lag = lagOf(alone.ch[0][0], alone.ch[1][0]);
  const W = 0.01 * RATE;
  const gains = (r) => {
    const g = [];
    for (let w = 0; (w + 1) * W + lag < r.ch[0][0].length; w++) {
      let xy = 0, xx = 0;
      for (let i = w * W + lag; i < (w + 1) * W + lag; i++) { const x = r.ch[0][0][i - lag]; xy += r.ch[1][0][i] * x; xx += x * x; }
      g.push(xx > 0 ? xy / xx : NaN);
    }
    return g;
  };
  const g0 = gains(alone).slice(50).filter(Number.isFinite).sort((a, b) => a - b);
  const base = g0[g0.length >> 1];
  const spread = db(g0[Math.floor(g0.length * 0.95)] / g0[Math.floor(g0.length * 0.05)]);
  const gm = gains(mix);
  let duck = 0, over3 = 0;
  gm.forEach((g, w) => { if (w * 0.01 < times[0] - 0.05 || !Number.isFinite(g)) return; const x = -db(g / base); duck = Math.max(duck, x); if (x > 3) over3++; });
  return {
    shots: times.length, pre: peak(fw.ch[0]), master: peak(fw.ch[3]), comp: peak(fw.ch[1]), lim: peak(fw.ch[2]),
    over07: over / (2 * fw.ch[1][0].length), over07ms: (over / 2 / RATE) * 1000,
    duckMax: duck, duckOver3s: over3 * 0.01, lagSamples: lag, bedGainSpread95: spread,
  };
}

// 3. nodes and render time
async function cost(mode, d, times, seconds, reps) {
  const { render, peakAlive } = window.__m;
  const rec = { nodes: 0, pending: 0, voices: [], call: 0, delay: 0 };
  await render({ mode, d, times, seconds, pick: 0, rec });
  const ms = [];
  for (let i = 0; i < reps; i++) ms.push((await render({ mode, d, times, seconds, pick: 0 })).ms);
  ms.sort((a, b) => a - b);
  return { nodes: rec.nodes, peakAlive: peakAlive(rec), ms: ms[reps >> 1], msAll: ms };
}

// 4. what to listen to: the limiter's output
async function wav(mode, d, times, seconds) {
  const { render, toWav16 } = window.__m;
  const r = await render({ mode, d, times, seconds, pick: 0 });
  return toWav16(r.ch[2]);
}

// 0. the move itself: the pre-change audio.js's firework() and the recipe as firework-sound.js schedules it, with
// the same seeded Math.random, through the same bus; and the new GameAudio.firework() against playFirework directly
async function transcription(source, d) {
  const { FS, A, RATE, level } = window.__m;
  const seeded = (seed) => () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const seconds = d / 340 + 3.5, random = Math.random, Real = globalThis.AudioContext;
  const offline = () => new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
  // a GameAudio on an offline context that says it is running
  async function viaClass(GameAudio) {
    let ctx;
    globalThis.AudioContext = function () { ctx = offline(); Object.defineProperty(ctx, 'state', { get: () => 'running' }); return ctx; };
    Math.random = seeded(7);
    try {
      const game = new GameAudio();
      game.unlock();
      game.firework(d, 150);
      await new Promise((r) => setTimeout(r, 50)); // (the new one plays once its bank promise settles)
    } finally { globalThis.AudioContext = Real; Math.random = random; }
    const b = await ctx.startRendering();
    return [b.getChannelData(0), b.getChannelData(1)];
  }
  async function viaModule(draw) {
    const ctx = offline();
    Math.random = seeded(7);
    try {
      const bus = A.makeOutputBus(ctx);
      bus.master.gain.setTargetAtTime(0.5, 0, 0.025);
      const noise = FS.makeNoise(ctx, 2);
      Math.random(); // (unlock's draw for the first distant car)
      draw(ctx, bus.master, noise, 0.02 + d / 340, FS.fireworkClarity(d), level(d));
    } finally { Math.random = random; }
    const b = await ctx.startRendering();
    return [b.getChannelData(0), b.getChannelData(1)];
  }
  const differ = (a, b) => {
    let peak = 0, diff = 0;
    for (const c of [0, 1]) for (let i = 0; i < a[c].length; i++) { peak = Math.max(peak, Math.abs(a[c][i])); diff = Math.max(diff, Math.abs(a[c][i] - b[c][i])); }
    return { peak: 20 * Math.log10(peak), diff: diff ? 20 * Math.log10(diff / peak) : -999 }; // (-999: identical)
  };
  const original = await import(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
  const recipe = differ(await viaClass(original.GameAudio), await viaModule((ctx, out, noise, start, c, lv) => {
    FS.fireworkBang(ctx, out, noise, start, c, lv);
    if (d < 2500) FS.fireworkCrackle(ctx, out, noise, start, c, lv);
  }));
  const game = differ(await viaClass(A.GameAudio), await viaModule((ctx, out, noise, start, c, lv) => FS.playFirework(ctx, out, window.__m.bank, d, lv, start)));
  return { recipe, game };
}

// echo: A and B2 with the same seeds, one shot, `runs` seeds
async function echoCompare(d, runs) {
  const { echoRender, echoMetrics, RATE } = window.__m;
  const out = { A: [], B2: [] };
  for (let i = 0; i < runs; i++) {
    for (const variant of ['A', 'B2']) {
      const r = await echoRender({ variant, d, shots: [0.05], seed: 101 + i, seconds: 4.1 });
      out[variant].push(echoMetrics(r.ch[0], Math.round(0.05 * RATE), r.echoes));
    }
  }
  return out;
}
async function echoWav(variant, d, shots, seconds) {
  const { echoRender, toWav16 } = window.__m;
  return toWav16((await echoRender({ variant, d, shots, seed: 7, seconds })).ch[1]);
}

// ---------------------------------------------------------------- driving it
const call = (fn, ...args) => run(`(${fn})(${args.map((a) => JSON.stringify(a)).join(', ')})`);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const f1 = (x) => (x <= -900 ? '-inf' : x.toFixed(1));
const writeWav = (file, b64) => {
  const data = Buffer.from(b64, 'base64');
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(48000, 24);
  h.writeUInt32LE(192000, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([h, data]));
};
const part = (n) => !values.only || (values.only !== 'echo' && values.only.includes(String(n)));
const RUNS = 24;
const ECHO_RUNS = 16; // the bang's random spread is +-1.5 dB a shot; eight renders left a median +-1 dB of chance
const DISTANCES = [150, 400, 900, 2000, 4000, 8000];
const LOADS = {
  '1 shot': [0.2], '5 in 0.1 s': [0.2, 0.22, 0.24, 0.26, 0.28],
  '8/s x 4 s': Array.from({ length: 32 }, (_, i) => 0.2 + i * 0.125), '50/s x 4 s': Array.from({ length: 200 }, (_, i) => 0.2 + i * 0.02),
};
const result = { url: values.url, rate: 48000, radius: 150 };

async function partEcho(admitted) {
  const dir = join(out, 'wav');
  const distances = values['echo-d'] ? values['echo-d'].split(',').map(Number) : [150, 900, 4000];
  console.log(`\necho A/B: the live recipe, one shot, radius 150, at the master input, stereo; median of ${ECHO_RUNS} seeds (the same for each variant), dB; corr = left/right correlation`);
  console.log('  the line: |B2-A| <= 0.5 dB on peak and rms 50ms, <= 1.5 dB on each echo window\'s RMS (the bands are for information)');
  result.echo = {};
  const over = [];
  for (const d of distances) {
    const r = await call(echoCompare, d, ECHO_RUNS);
    const rows = [['peak', (m) => m.peak, 0.5], ['rms 50ms', (m) => m.rms50, 0.5], ['corr', (m) => m.corr, null]];
    for (let w = 0; w < 4; w++) {
      rows.push([`echo ${w + 1} rms`, (m) => m.windows[w].rms, 1.5]);
      ['<120', '120-500', '500-2k'].forEach((b, j) => rows.push([`echo ${w + 1} ${b}`, (m) => m.windows[w].bands[j], null]));
    }
    console.log(`  ${d} m${' '.repeat(18)}|      A |     B2 (B2-A)`);
    result.echo[d] = {};
    for (const [name, get, line] of rows) {
      const a = median(r.A.map(get)), b = median(r.B2.map(get));
      const f = (x) => (name === 'corr' ? x.toFixed(3) : x.toFixed(1));
      const df = (x) => (x >= 0 ? '+' : '') + (name === 'corr' ? x.toFixed(3) : x.toFixed(2));
      const flag = line !== null && Math.abs(b - a) > line ? '!' : ' ';
      if (flag === '!') over.push(`${d} m ${name} ${df(b - a)}`);
      result.echo[d][name] = { A: a, B2: b };
      console.log(`    ${name.padEnd(20)} | ${f(a).padStart(6)} | ${f(b).padStart(6)} (${df(b - a)})${flag}`);
    }
  }
  result.echoOver = over;
  console.log(over.length ? `  OVER THE LINE: ${over.join('; ')}` : '  all within the line');
  if (values['no-wav']) return;
  const ff = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find(existsSync);
  result.echoWav = [];
  const sets = [['echo-150', 150, [0.1], 3.5], ['echo-900', 900, [0.1], 3.5], ['echo-4000', 4000, [0.1], 3.5], ['echo-8ps-4s-900', 900, admitted['8/s x 4 s'], 7.5]];
  for (const [name, d, shots, seconds] of sets) {
    for (const variant of ['A', 'B2']) {
      const file = join(dir, `${name}-${variant}.wav`);
      writeWav(file, await call(echoWav, variant, d, shots, seconds));
      const entry = { wav: file };
      if (ff && spawnSync(ff, ['-y', '-loglevel', 'error', '-i', file, '-lavfi', 'showspectrumpic=s=1024x400:legend=1', file.replace(/\.wav$/, '.png')]).status === 0) entry.png = file.replace(/\.wav$/, '.png');
      result.echoWav.push(entry);
    }
  }
  console.log(`  ${result.echoWav.length} WAVs (limiter output, 16-bit stereo, seed 7 for every variant)${ff ? ' with spectrograms' : ''} in ${dir}`);
}

async function part0() {
  if (!values.original) return console.log('\n0. (no --original: the transcription check is skipped)');
  const source = readFileSync(values.original, 'utf8');
  console.log(`\n0. transcription, seeded, through the bus, peak and max |difference| relative to it (dB): ${values.original} firework() vs fireworkBang+Crackle; new GameAudio.firework() vs playFirework`);
  result.transcription = {};
  for (const d of [150, 900, 4000]) {
    const r = await call(transcription, source, d);
    result.transcription[d] = r;
    console.log(`  ${String(d).padStart(5)} m | recipe: peak ${r.recipe.peak.toFixed(1)}, diff ${f1(r.recipe.diff)} | game path: peak ${r.game.peak.toFixed(1)}, diff ${f1(r.game.diff)}`);
  }
}

async function part1(B) {
  // each band's middle (rendered there: the shelf is flat) and its far edge (the shelf at its deepest)
  const dOf = (c) => Math.round(900 * (1 / c - 1));
  const middles = B.tiers.map((t) => dOf(t.clarity));
  const edges = B.tiers.slice(1).map((t) => dOf(t.top) - 1).concat([10200]);
  const kind = (d) => (DISTANCES.includes(d) ? ' ' : middles.includes(d) ? 'm' : 'e');
  console.log(`\n1. old (live recipe) vs new (bank) at the master input, one shot, radius 150, stereo (both channels' energy); median of ${RUNS} [min..max], dB; corr = left/right correlation`);
  console.log('   d m   | what        | old                          | new                      | new-old');
  const fields = [['peak', (m) => m.peak], ['rms 4s', (m) => m.rms], ['rms 50ms', (m) => m.rms50],
    ['<120', (m) => m.bands[0]], ['120-500', (m) => m.bands[1]], ['500-2k', (m) => m.bands[2]], ['2k-8k', (m) => m.bands[3]], ['8k-20k', (m) => m.bands[4]], ['corr', (m) => m.corr]];
  const gated = ['peak', 'rms 50ms', '<120', '120-500', '500-2k', '2k-8k', '8k-20k'];
  result.compare = {};
  const failures = [];
  const fmt = (name, x) => (name === 'corr' ? x.toFixed(3) : f1(x));
  for (const d of [...DISTANCES, ...middles, ...edges]) {
    const r = await call(compare, d, RUNS);
    const row = {};
    for (const [name, get] of fields) {
      const o = r.old.map(get), n = r.new.map(get);
      const diff = median(n) - median(o);
      // (a band the old one has below -90 dBFS is under 16-bit noise: not judged)
      const judged = name === 'corr' || !gated.includes(name) ? name === 'corr' : median(o) > -90;
      const over = judged && Math.abs(diff) > (name === 'corr' ? 0.1 : 1.5);
      row[name] = { old: median(o), oldMin: Math.min(...o), oldMax: Math.max(...o), new: median(n), newMin: Math.min(...n), newMax: Math.max(...n), diff, judged, over };
      if (over) failures.push(`${d} m ${name} ${diff >= 0 ? '+' : ''}${name === 'corr' ? diff.toFixed(3) : diff.toFixed(2) + ' dB'}`);
      const note = gated.includes(name) && !judged ? '  n/a' : over ? '  OVER' : '';
      console.log(`  ${String(d).padStart(6)}${kind(d)}| ${name.padEnd(11)} | ${fmt(name, median(o)).padStart(6)} [${fmt(name, Math.min(...o))}..${fmt(name, Math.max(...o))}]`.padEnd(61) +
        `| ${fmt(name, median(n)).padStart(6)} [${fmt(name, Math.min(...n))}..${fmt(name, Math.max(...n))}]`.padEnd(27) + `| ${diff >= 0 ? '+' : ''}${name === 'corr' ? diff.toFixed(3) : diff.toFixed(2)}${note}`);
    }
    result.compare[d] = row;
  }
  console.log('  (m = the middle of a bank band, e = its far edge; the gate: |new-old| <= 1.5 dB on peak, rms 50ms and each band whose old level is above -90 dBFS (n/a below), <= 0.1 on corr)');
  result.compareFailures = failures;
  console.log(failures.length ? `  OVER THE LINE: ${failures.join('; ')}` : '  all within the line');
}

async function part2(admitted) {
  console.log('\n2. peaks through the bus (new bank), dBFS; comp in = after the master gain of 0.5; >0.7 = compressor output samples past the limiter knee; duck = how far a steady -26 dBFS bed is pulled down');
  console.log('  load          d m  | shots | master in | comp in | comp out | limiter | >0.7 %   (ms) | duck max | duck>3dB s');
  result.bus = {};
  for (const [name, times] of Object.entries(admitted)) {
    for (const d of [150, 900, 4000]) {
      const r = await call(busCase, d, times, times[times.length - 1] + 3.4);
      result.bus[`${name} @ ${d}`] = r;
      console.log(`  ${name.padEnd(12)} ${String(d).padStart(5)} | ${String(r.shots).padStart(5)} | ${f1(r.master).padStart(9)} | ${f1(r.pre).padStart(7)} | ${f1(r.comp).padStart(8)} | ${f1(r.lim).padStart(7)} | ${(r.over07 * 100).toFixed(3).padStart(6)} ${r.over07ms.toFixed(1).padStart(6)} | ${r.duckMax.toFixed(1).padStart(8)} | ${r.duckOver3s.toFixed(2).padStart(9)}`);
    }
  }
  const any = Object.values(result.bus)[0];
  console.log(`  (compressor lookahead found: ${any.lagSamples} samples; the bed alone's gain estimate varies ${any.bedGainSpread95.toFixed(2)} dB 5-95%, the error of the duck figures)`);
}

async function part3(admitted, B) {
  console.log('\n3. cost: AudioNodes created by the shots, the most alive at once (made at the call, gone when the source ends, the travel delay included), and offline render time (ms, median of 5, 48 kHz, through the bus)');
  console.log('  load          d m  | old nodes | old alive | new nodes | new alive | old ms | new ms');
  result.cost = {};
  for (const name of ['1 shot', '8/s x 4 s', '50/s x 4 s']) {
    const times = admitted[name];
    for (const d of [150, 900, 4000]) {
      const seconds = times[times.length - 1] + 3.4, reps = d === 900 ? 5 : 1;
      const o = await call(cost, 'old', d, times, seconds, reps);
      const n = await call(cost, 'new', d, times, seconds, reps);
      result.cost[`${name} @ ${d}`] = { old: o, new: n };
      const ms = (x) => (d === 900 ? x.ms.toFixed(0) : '-').padStart(6);
      console.log(`  ${name.padEnd(12)} ${String(d).padStart(5)} | ${String(o.nodes).padStart(9)} | ${String(o.peakAlive).padStart(9)} | ${String(n.nodes).padStart(9)} | ${String(n.peakAlive).padStart(9)} | ${ms(o)} | ${ms(n)}`);
    }
  }
  console.log(`  bank: rendered once in ${B.ms.toFixed(0)} ms, ${B.tiers.length * B.tiers[0].takes + B.crackle.length * B.crackle[0].takes} buffers, ${B.bytes} bytes`);
}

async function part4(admitted) {
  result.wav = [];
  const ff = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find(existsSync);
  const sets = [['1shot-150', 150, [0.1], 3.5], ['1shot-900', 900, [0.1], 3.5], ['1shot-4000', 4000, [0.1], 3.5], ['8ps-4s-900', 900, admitted['8/s x 4 s'], 7.5]];
  for (const [name, d, times, seconds] of sets) {
    for (const mode of ['old', 'new']) {
      const file = join(out, 'wav', `${name}-${mode}.wav`);
      writeWav(file, await call(wav, mode, d, times, seconds));
      const entry = { wav: file };
      if (ff) {
        const png = file.replace(/\.wav$/, '.png');
        const p = spawnSync(ff, ['-y', '-loglevel', 'error', '-i', file, '-lavfi', 'showspectrumpic=s=1024x400:legend=1', png]);
        if (p.status === 0) entry.png = png;
      }
      result.wav.push(entry);
    }
  }
  console.log(`\n4. ${result.wav.length} WAVs (limiter output, 16-bit stereo)${ff ? ' with spectrograms' : ', no ffmpeg: no spectrograms'} in ${join(out, 'wav')}`);
}

try {
  await send('Runtime.enable');
  await send('Page.enable');
  // any page of the dev server's origin will do; the modules are imported into it
  await send('Page.navigate', { url: `${values.url}/src/firework-sound.js` });
  await sleep(1500);
  const B = (result.bank = await call(setup));
  console.log(`bank: ${B.tiers.length} bands x ${B.tiers[0].takes} takes + ${B.crackle.length} crackle densities x ${B.crackle[0].takes}, stereo, ${(B.bytes / 1048576).toFixed(2)} MB, rendered in ${B.ms.toFixed(0)} ms`);
  for (const t of B.tiers) console.log(`  band clarity <= ${t.top}: rendered at clarity ${t.clarity.toFixed(3)} (air ${t.air.toFixed(0)} Hz), ${t.rate} Hz, ${t.seconds.toFixed(2)} s`);
  for (const c of B.crackle) console.log(`  crackle ${c.ticks} ticks: ${c.rate} Hz, ${c.seconds.toFixed(2)} s`);
  const admitted = {};
  for (const [name, times] of Object.entries(LOADS)) admitted[name] = await call((t) => window.__m.admit(t), times);
  if (values.only === 'echo') await partEcho(admitted);
  else if (part(0)) await part0();
  if (part(1)) await part1(B);
  if (part(2)) await part2(admitted);
  if (part(3)) await part3(admitted, B);
  if (part(4)) await part4(admitted);
  result.errors = errors;
  writeFileSync(join(out, 'measure.json'), JSON.stringify(result, null, 1));
  console.log(`\n${join(out, 'measure.json')}; page errors: ${errors.length}${errors.length ? '\n  ' + errors.join('\n  ') : ''}`);
} finally {
  ws.close();
  browser.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true });
}
