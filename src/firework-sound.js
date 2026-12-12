// The sound of a festival firework (audio.js plays it): the recipe, which schedules on any BaseAudioContext
// (an OfflineAudioContext included), and a bank of it pre-rendered offline, so that a shot in the game costs
// a buffer source, a lowpass and a gain instead of thirty-odd live nodes.

function envelope(param, start, attack, peak, duration) {
  const end = start + duration;
  param.cancelScheduledValues(start);
  param.setValueAtTime(0, start);
  param.linearRampToValueAtTime(peak, start + attack);
  param.exponentialRampToValueAtTime(peak * 0.002, end - 0.012);
  param.linearRampToValueAtTime(0, end);
}

// four seconds of white noise, one independent channel per output channel. At a lower rate than 48 kHz the
// same power would crowd into a narrower band, so it is turned down to keep the density of 48 kHz noise.
export function makeNoise(context, channels = 2) {
  const buffer = context.createBuffer(channels, 4 * context.sampleRate, context.sampleRate);
  const scale = Math.sqrt(Math.min(1, context.sampleRate / 48000));
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * scale;
  }
  return buffer;
}

// the same voices as GameAudio's #voice / #tone / #noiseHit, into `output`
function voice(context, output, source, start, peak, attack, duration, filter, offset, after = null) {
  const gain = context.createGain();
  gain.gain.value = 0;
  gain.connect(output);
  if (filter) (after || filter).connect(gain);
  source.connect(filter || gain);
  envelope(gain.gain, start, attack, peak, duration);
  source.onended = () => {
    source.disconnect();
    if (filter) filter.disconnect();
    if (after) after.disconnect();
    gain.disconnect();
    source.onended = null;
  };
  if (offset === undefined) source.start(start);
  else source.start(start, offset);
  source.stop(start + duration + 0.025);
}

function tone(context, output, start, type, from, to, sweep, peak, attack, duration, cutoff = 0) {
  const source = context.createOscillator();
  source.type = type;
  source.frequency.setValueAtTime(from, start);
  source.frequency.exponentialRampToValueAtTime(to, start + sweep);
  const filter = cutoff ? context.createBiquadFilter() : null;
  if (filter) {
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    filter.Q.value = 0.707;
  }
  voice(context, output, source, start, peak, attack, duration, filter);
}

// cutoff: if given, a further fixed lowpass after the swept filter (what the air leaves of a distant sound)
function noiseHit(context, output, noise, start, type, from, to, peak, attack, duration, cutoff = 0) {
  const source = context.createBufferSource();
  source.buffer = noise;
  const filter = context.createBiquadFilter();
  filter.type = type;
  filter.Q.value = 0.707;
  filter.frequency.setValueAtTime(from, start);
  filter.frequency.exponentialRampToValueAtTime(to, start + duration * 0.8);
  let air = null;
  if (cutoff) {
    air = context.createBiquadFilter();
    air.type = 'lowpass';
    air.frequency.value = cutoff;
    air.Q.value = 0.707;
    filter.connect(air);
  }
  const offset = Math.random() * (source.buffer.duration - duration - 0.03);
  voice(context, output, source, start, peak, attack, duration, filter, offset, air);
}

export const fireworkClarity = (distance) => 1 / (1 + distance / 900);
// what the air leaves of the top end
export const fireworkAir = (clarity) => 500 + 9000 * clarity * clarity;
export const crackleTicks = (clarity) => Math.round(10 * clarity) + 3;

// How the echoes are made (an option of fireworkBang; the bank renders BANK_ECHO):
//   A   four independent bursts of band-passed noise (the earlier sound)
//   B2  the body smeared: convolved with a made-up response that has a short cluster of noise at each of the
//       four echo times (later ones longer and duller), the two channels' noise independent
// B2's gains (dB, one per echo) set each echo's window to A's loudness at these distances, linear in `far`
// between them (tools/audio-measure.mjs --only echo).
// B2 leaves its nodes (the body's bus, the convolver) connected: it is only ever rendered into the bank's
// OfflineAudioContext, which goes with them; nothing live calls fireworkBang (the game plays the bank).
const ECHO_POINTS = [
  { d: 150, db: [-20.2, -24, -28.3, -32.8] },
  { d: 900, db: [-25.3, -31.1, -34.3, -38.1] },
  { d: 4000, db: [-32.7, -39.5, -41.5, -44.1] },
  { d: 7000, db: [-36.1, -42.5, -43.1, -45.2] },
  { d: 10200, db: [-36.1, -43.3, -44.3, -45.2] },
];
function echoGains(far) {
  const P = ECHO_POINTS.map((p) => ({ far: 1 - 1 / (1 + p.d / 900), db: p.db }));
  const f = Math.min(P[P.length - 1].far, Math.max(P[0].far, far));
  let k = 0;
  while (k < P.length - 2 && f > P[k + 1].far) k++;
  const t = (f - P[k].far) / (P[k + 1].far - P[k].far);
  return P[k].db.map((a, i) => 10 ** ((a + (P[k + 1].db[i] - a) * t) / 20));
}

function diffuseCopies(context, body, output, start, echoes) {
  const rate = context.sampleRate;
  const last = echoes[echoes.length - 1];
  const response = context.createBuffer(2, Math.ceil((last.at - start + last.duration + 0.02) * rate), rate);
  for (let channel = 0; channel < 2; channel++) {
    const samples = response.getChannelData(channel);
    for (const e of echoes) {
      const from = Math.round((e.at - start) * rate), n = Math.round(e.duration * rate), rise = Math.max(1, Math.round(e.attack * rate));
      // noise under the voices' envelope (a linear rise, then down to 0.002), through two one-pole lowpasses
      const cluster = new Float32Array(n);
      const k = Math.exp((-2 * Math.PI * e.cutoff) / rate), fall = Math.log(0.002) / Math.max(1, n - rise);
      let y1 = 0, y2 = 0, energy = 0;
      for (let i = 0; i < n; i++) {
        const env = i < rise ? i / rise : Math.exp(fall * (i - rise));
        y1 = (1 - k) * (Math.random() * 2 - 1) * env + k * y1;
        y2 = (1 - k) * y1 + k * y2;
        cluster[i] = y2;
        energy += y2 * y2;
      }
      // (each cluster carries `gain` times the body's energy, whatever its length and cutoff)
      const scale = e.gain / Math.sqrt(energy || 1);
      for (let i = 0; i < n && from + i < samples.length; i++) samples[from + i] += cluster[i] * scale;
    }
  }
  const convolver = context.createConvolver();
  convolver.normalize = false;
  convolver.buffer = response;
  body.connect(convolver);
  convolver.connect(output);
}

// The bang at `start`, heard with `clarity` (1 near, towards 0 far): near, a sharp broadband crack over a punchy
// 80-300 Hz body; the further it travelled the more of its top the air has taken (the crack's cutoff falls from
// ~5 kHz to under 1 kHz) and the softer its front, but it keeps a bang's fast onset in the band small speakers
// can play. noise: a buffer of white noise (makeNoise). echo: 'A' or 'B2' (above; B2 offline only).
// Returns the four echoes' start times.
export function fireworkBang(context, output, noise, start, clarity, level, echo = 'A') {
  const far = 1 - clarity;
  const air = fireworkAir(clarity);
  // (for a copied echo the body's four voices meet on a bus the copies are taken from)
  const body = echo === 'A' ? output : context.createGain();
  if (body !== output) body.connect(output);
  // the crack: a few ms of broadband noise, its front blunted with distance
  noiseHit(context, body, noise, start, 'lowpass', air, air * 0.35, level * 1.5 * Math.sqrt(4000 / air),
    0.0012 + 0.004 * far * far, 0.035 + 0.09 * far, air);
  // the body: a punchy low-mid thump (a triangle's overtones carry it on small speakers) and a broad noise boom
  tone(context, body, start, 'triangle', 165 - 35 * far, 82, 0.12, level * 0.4, 0.002 + 0.003 * far, 0.45 + 0.4 * far,
    300 + 700 * clarity);
  noiseHit(context, body, noise, start, 'bandpass', 330 + 450 * clarity, 140, level * 2.0, 0.002 + 0.006 * far,
    0.45 + 0.45 * far, air * 0.6);
  // a little weight underneath, for headphones; kept well below the rest
  tone(context, body, start, 'sine', 70, 42, 0.3, level * 0.14, 0.006, 0.7 + 0.5 * far);
  // the echoes: duller, later copies off buildings and the river banks, then a soft rolling tail
  let at = start + 0.1 + 0.08 * Math.random();
  const echoes = [], times = [], gains = echo === 'A' ? null : echoGains(far);
  for (let i = 0; i < 4; i++) {
    times.push(at);
    const attack = 0.008 + 0.02 * far + 0.01 * i, duration = 0.32 + 0.12 * i + 0.25 * far;
    if (echo === 'A') {
      noiseHit(context, output, noise, at, 'bandpass', 260 + air * 0.2 * 0.7 ** i, 180, level * 0.7 * 0.68 ** i,
        attack, duration, air * 0.4);
    } else {
      echoes.push({ at, attack, duration, cutoff: air * 0.4 * 0.7 ** i, gain: gains[i] });
      Math.random(); // (the draw A's echo takes for its noise: the times and the tail stay A's)
    }
    at += 0.14 + 0.22 * Math.random() + 0.06 * i;
  }
  noiseHit(context, output, noise, start + 0.06, 'bandpass', 420 + 300 * clarity, 150, level * 0.35, 0.22,
    1.9 + 1.0 * far, air * 0.3);
  if (echo === 'B2') diffuseCopies(context, body, output, start, echoes);
  return times;
}

// The crackle of a near one's stars: short dry ticks scattered over the second or two after the bang at `start`.
export function fireworkCrackle(context, output, noise, start, clarity, level, ticks = crackleTicks(clarity)) {
  for (let i = 0; i < ticks; i++) {
    const at = start + 0.5 + Math.random() * 1.6;
    noiseHit(context, output, noise, at, 'highpass', 2600 + 2000 * Math.random(), 1800, level * 0.16 * clarity, 0.002, 0.05);
  }
}

// ---------------------------------------------------------------- the pre-rendered bank

// Bangs come in bands of clarity whose `air` steps about 1.45x (9.5 kHz down to the farthest audible shot's,
// 0.56 kHz at 10.2 km), each rendered at the geometric middle of its band's `air`, at level 1, in stereo (the
// noise independent in each channel, as live). At play a high shelf tilts the top to the shot's own `air`:
// up for a shot nearer than the middle, down for a farther one, flat at the middle. A far band has no top end,
// so a lower rate (four times its brightest `air`). The crackle comes at three densities, nearest one played.
const BANK_EDGES = [1, 0.82, 0.668, 0.54, 0.428, 0.33, 0.24, 0.151, 0.081];
const BANK_TAKES = 3;
// the echoes the bank is rendered with; 'A' brings back the earlier ones (not yet compared by ear)
const BANK_ECHO = 'B2';
const CRACKLE_DENSITIES = [6, 9, 13];
const CRACKLE_TAKES = 2;
// the shelf's corner: at the band's middle `air` (measured against the live recipe at 0.25-2x it: lower cut the
// 500-2k band and the peak at a band's edges, higher left far shots too bright there)
const SHELF_AT = 1;
let bank = null;

const clarityOfAir = (air) => Math.sqrt((air - 500) / 9000);

function bankRate(air) {
  return [16000, 24000, 32000, 48000].find((rate) => rate >= 4 * air) || 48000;
}

async function renderTake(rate, seconds, draw) {
  const Offline = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext;
  let context;
  try {
    context = new Offline(2, Math.ceil(seconds * rate), rate);
  } catch {
    // (some browsers only render offline at the usual rates)
    context = new Offline(2, Math.ceil(seconds * 48000), 48000);
  }
  draw(context, context.destination, makeNoise(context, 2));
  return context.startRendering();
}

// Renders once per page, the first time it is asked for; resolves to { tiers, crackle, bytes, ms }.
export function fireworkBank() {
  bank ??= (async () => {
    const begun = performance.now();
    const tiers = [];
    for (let i = 0; i + 1 < BANK_EDGES.length; i++) {
      const top = BANK_EDGES[i];
      const air = Math.sqrt(fireworkAir(top) * fireworkAir(BANK_EDGES[i + 1]));
      const clarity = clarityOfAir(air);
      const seconds = 0.06 + 1.9 + 1.0 * (1 - clarity) + 0.03;
      const buffers = [];
      for (let take = 0; take < BANK_TAKES; take++) {
        buffers.push(await renderTake(bankRate(fireworkAir(top)), seconds,
          (context, output, noise) => fireworkBang(context, output, noise, 0, clarity, 1, BANK_ECHO)));
      }
      tiers.push({ top, clarity, air, buffers });
    }
    // (the ticks fall from 0.5 s after the bang on: the buffers start there)
    const crackle = [];
    for (const ticks of CRACKLE_DENSITIES) {
      const buffers = [];
      for (let take = 0; take < CRACKLE_TAKES; take++) {
        buffers.push(await renderTake(48000, 1.6 + 0.05 + 0.03,
          (context, output, noise) => fireworkCrackle(context, output, noise, -0.5, 1, 1, ticks)));
      }
      crackle.push({ ticks, buffers });
    }
    let bytes = 0;
    for (const buffer of [...tiers, ...crackle].flatMap((t) => t.buffers)) bytes += buffer.length * buffer.numberOfChannels * 4;
    return { tiers, crackle, bytes, ms: performance.now() - begun };
  })();
  return bank;
}

// filter: [type, frequency, gain] of a biquad between the source and the gain, or null
function play(context, output, buffer, start, gainValue, filter) {
  const source = context.createBufferSource();
  source.buffer = buffer;
  const gain = context.createGain();
  gain.gain.value = gainValue;
  gain.connect(output);
  let shelf = null;
  if (filter) {
    shelf = context.createBiquadFilter();
    shelf.type = filter[0];
    shelf.frequency.value = filter[1];
    shelf.gain.value = filter[2];
    shelf.connect(gain);
  }
  source.connect(shelf || gain);
  source.onended = () => {
    source.disconnect();
    if (shelf) shelf.disconnect();
    gain.disconnect();
    source.onended = null;
  };
  source.start(start);
}

// One firework from a ready bank: the bang of its band, tilted to this shot's own `air`, and for a near one
// the crackle of the nearest density, scaled to this distance's count of ticks. At most five nodes.
export function playFirework(context, output, ready, distance, level, start) {
  const clarity = fireworkClarity(distance);
  const air = fireworkAir(clarity);
  let tier = ready.tiers[0];
  for (const t of ready.tiers) if (t.top >= clarity) tier = t;
  const take = (list) => list[Math.floor(Math.random() * list.length)];
  play(context, output, take(tier.buffers), start, level, ['highshelf', tier.air * SHELF_AT, 12 * Math.log2(air / tier.air)]);
  if (distance < 2500) {
    const ticks = crackleTicks(clarity);
    let near = ready.crackle[0];
    for (const c of ready.crackle) if (Math.abs(c.ticks - ticks) < Math.abs(near.ticks - ticks)) near = c;
    play(context, output, take(near.buffers), start + 0.5, level * clarity * Math.sqrt(ticks / near.ticks));
  }
}
