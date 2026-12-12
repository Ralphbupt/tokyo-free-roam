// Fireworks (花火), as plain numbers, so that the game (fireworks-view.js), recordings and the Blender bake
// (tools/bake-shots.mjs) show exactly the same thing. A show is planned once (planFireworks) into a list of
// stars; where every star, every spark of its tail and every flash is at a given moment is then a closed-form
// function of time (no simulation state), evaluated on the GPU in the game and by fireworksAt() here.
// Metres, +x east, +y up, +z south; seconds.
//
// The physics of one star (a burning pellet thrown out by the burst):
//   it leaves the burst point at v0 (each star a few per cent different), and quadratic air drag slows it
//   (dv/dt = -c v^2, so its distance out is ln(1 + c v0 t) / c: fast at first, then hanging; that is what
//   makes a Japanese shell a sphere that stops and hangs); meanwhile it falls as a body with drag does,
//   reaching its terminal speed vt (drop = vt^2/g ln cosh(g t / vt)), and the air carries it with the wind.
//   It burns for `life` seconds: lit hot white for an instant, then its metal salt's colour (and for a
//   colour-changing star a second colour part-way), fading and flickering as it burns out.
//   Its tail is the history of where it has been: a streak along its own path just behind it, and sparks it
//   threw off on the way (each spark leaves the path where the star was then, drifts a little, falls slowly
//   and twinkles out). Charcoal tails are gold and cool to deep orange as they age.
// The shell itself rises from its mortar (a faint glittering trail, 曲導) and bursts at the top of its climb.
//
// Shell types (planFireworks shells[].type):
//   kiku    菊 chrysanthemum: a perfect sphere of stars with long glittering gold tails, often changing colour
//   botan   牡丹 peony: a sphere of tail-less stars of pure colour, which change colour mid-flight
//   shin    芯入 (cores: 1) / 八重芯 (cores: 2): a peony or chrysanthemum with one or two smaller spheres of
//           other colours inside it, bursting together: the Japanese hallmark
//   kamuro  冠菊 / 柳 (willow: true): few, heavy gold stars with very long glittering tails that hang and droop
//   ring    型物: a ring of stars facing the audience (with a small centre)
//   senrin  千輪: a shell of many small bursts that crackle open a moment after the main burst
//   doodle  a player's own drawing (doodle.js): its points on a disc facing the audience, no centre
// Every shell has its rising trail, a white-gold flash at the burst, a few puffs of smoke (lit by later
// bursts in the game) and a light that briefly lights the city, the smoke and the water (fireworkLights()).

export const G = 9.81;
export const STAR_TEXELS = 8; // floats in a star's record / 4 (fireworks-view.js keeps them in a float texture)
export const STAR_STRIDE = STAR_TEXELS * 4;

// how long a shell takes to climb to h metres (its trail visible all the way), and so how long before its
// burst it must be launched. Bursts on a beat are planned backwards from this.
export const flightTime = (h) => 1.6 + h / 140;

// The colours of the metal salts, in the game's display space (fireworks-view.js multiplies them by each
// star's brightness, so they glow past white into the picture's bloom). Saturated, as real stars are, but
// blue is dim (copper burns dim) and there is no neon pink.
export const COLOURS = {
  gold: [1.0, 0.56, 0.2], // charcoal and iron: the kamuro and the tails
  ember: [1.0, 0.32, 0.08], // the same, cooled
  amber: [1.0, 0.45, 0.1],
  champagne: [1.0, 0.82, 0.55],
  white: [1.0, 0.95, 0.86], // magnesium
  silver: [0.9, 0.93, 1.0], // titanium
  red: [1.0, 0.12, 0.06], // strontium
  vermilion: [1.0, 0.28, 0.1],
  green: [0.32, 1.0, 0.36], // barium
  blue: [0.2, 0.36, 1.0], // copper (dim)
  purple: [0.6, 0.26, 1.0], // strontium and copper
  lemon: [1.0, 0.9, 0.35], // sodium
};
const colour = (c) => (Array.isArray(c) ? c : COLOURS[c] || COLOURS.gold);
const DIM = { blue: 0.7, purple: 0.8 }; // dim salts burn darker
const strength = (c) => (typeof c === 'string' ? DIM[c] || 1 : 1);

// a steady pseudo-random number generator (mulberry32): the same seed gives the same show everywhere
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let n = Math.imul(s ^ (s >>> 15), s | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}
// an integer hash (lowbias32), the same in GLSL (fireworks-view.js): a spark's own direction and twinkle
export function hashu(x) {
  x >>>= 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}
export const hashf = (x) => (hashu(x) >>> 8) / 16777216;

// directions evenly spread over a sphere (a Fibonacci lattice, turned at random), each nudged a little
function sphere(n, rnd, jitter = 0.03) {
  const out = [], ga = Math.PI * (3 - Math.sqrt(5)), turn = rnd() * Math.PI * 2;
  // a random orientation, so that the lattice's poles are not always up
  const ax = rnd() * Math.PI, az = rnd() * Math.PI;
  const ca = Math.cos(ax), sa = Math.sin(ax), cz = Math.cos(az), sz = Math.sin(az);
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), a = i * ga + turn;
    let x = Math.cos(a) * r, z = Math.sin(a) * r, yy = y;
    // tilt
    [yy, z] = [yy * ca - z * sa, yy * sa + z * ca];
    [x, yy] = [x * cz - yy * sz, x * sz + yy * cz];
    x += (rnd() - 0.5) * 2 * jitter;
    yy += (rnd() - 0.5) * 2 * jitter;
    z += (rnd() - 0.5) * 2 * jitter;
    const l = Math.hypot(x, yy, z);
    out.push([x / l, yy / l, z / l]);
  }
  return out;
}
const gauss = (rnd) => {
  // (sum of three uniforms: near enough a bell, and bounded)
  return (rnd() + rnd() + rnd() - 1.5) / 0.5;
};
// the launch speed that carries a star `R` metres out in `t` seconds against drag c
const speedFor = (R, c, t) => (Math.exp(R * c) - 1) / (c * t);

// ---------------------------------------------------------------- a star's motion and light (closed form)
const logcosh = (x) => x + Math.log(0.5 + 0.5 * Math.exp(-2 * x));

// Where star s (the record at offset o of plan.data) is `t` seconds after it was lit. out: [x, y, z]
export function starPath(d, o, t, out) {
  t = Math.max(t, 0);
  const mode = d[o + 10];
  if (mode > 0.5 && mode < 1.5) {
    // a rising shell: from the mortar (o) to the burst point (o + v), slowing to a stop at the top
    const s = Math.min(1, t / d[o + 9]);
    out[0] = d[o] + d[o + 4] * s;
    out[1] = d[o + 1] + d[o + 5] * s * (2 - s);
    out[2] = d[o + 2] + d[o + 6] * s;
    return out;
  }
  const vx = d[o + 4], vy = d[o + 5], vz = d[o + 6], c = d[o + 7], vt = d[o + 8];
  const v0 = Math.hypot(vx, vy, vz);
  const R = v0 > 1e-4 ? (c > 0 ? Math.log(1 + c * v0 * t) / c : v0 * t) / v0 : 0;
  const F = vt > 0 ? ((vt * vt) / G) * logcosh((G * t) / vt) : 0;
  const W = t - (1 - Math.exp(-t)); // the air takes about a second to carry a star with it
  out[0] = d[o] + vx * R + d[o + 28] * W;
  out[1] = d[o + 1] + vy * R - F;
  out[2] = d[o + 2] + vz * R + d[o + 29] * W;
  return out;
}
const smooth = (lo, hi, x) => {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};
// A star's own light `t` seconds after it was lit: [r, g, b] times its brightness, into out (0 when dark).
export function starLight(d, o, t, out) {
  const life = d[o + 9], mode = d[o + 10];
  out[0] = out[1] = out[2] = 0;
  if (t < 0 || t > life) return out;
  if (mode > 1.5) {
    // a flash: at once, then gone (life is how long it takes to fade)
    const k = d[o + 15] * Math.exp(-t / (life * 0.22));
    out[0] = d[o + 12] * k;
    out[1] = d[o + 13] * k;
    out[2] = d[o + 14] * k;
    return out;
  }
  const f = t / life, ch = d[o + 19];
  const m = ch < 0 ? f : smooth(ch - 0.04, ch + 0.04, f);
  const hot = 0.45 * (1 - smooth(0, 0.3, t)); // lit white-hot for an instant
  // (lit over a fifth of a second, and dimmer while the shell's stars are still packed together: the young
  // burst is not to be one over-exposed ball)
  let k = d[o + 15] * smooth(0, 0.18, t) * (0.35 + 0.65 * smooth(0.1, 0.7, t)) * (1 - smooth(0.82, 1, f));
  const flicker = d[o + 26];
  if (flicker > 0) {
    // burning out unevenly: it flickers (a whole shell's stars at different times)
    const tw = hashf(Math.imul(Math.floor(t * 24), 747796405) + d[o + 30]);
    k *= 1 + (0.25 + 1.5 * tw - 1) * flicker * smooth(0.55, 0.9, f);
  }
  for (let i = 0; i < 3; i++) {
    const c = d[o + 12 + i] + (d[o + 16 + i] - d[o + 12 + i]) * m;
    out[i] = (c + (([1, 0.95, 0.85][i]) - c) * hot) * k;
  }
  return out;
}

// ---------------------------------------------------------------- planning
// A star's record: STAR_STRIDE floats
//   0  origin x, y, z, the time it is lit (show seconds)
//   4  velocity x, y, z (m/s), drag c (1/m)
//   8  terminal fall speed vt (m/s), life (s), mode (0 star, 1 rising shell, 2 flash, 3 smoke), size (m)
//   12 first colour r, g, b, brightness
//   16 second colour r, g, b, when it changes (0..1 of its life; < 0: gradually over its whole life)
//   20 tail colour r, g, b, tail brightness (< 0: the tail is only a streak of the star's own colour)
//   24 streak length (s), spark trail length (s), flicker at burn-out (0..1), sparks' fall speed (m/s)
//   28 wind x, z (m/s), seed, sparks' kick (m/s)
// and, outside the record (in plan.parts), how many streak segments and sparks it draws.
class Builder {
  constructor(wind, rnd) {
    this.data = [];
    this.parts = []; // [segments, sparks] a star
    this.lights = []; // [x, y, z, r, g, b, burst time, reach, life] a burst
    this.wind = wind;
    this.rnd = rnd;
    this.seed = 1;
    this.bright = 1; // a shell's own brightness factor (sh.bright: small shells fired in dense volleys, dimmer)
    this.lod = 1; // level of detail (1 full; a far show needs far fewer stars, streaks and sparks)
  }
  star({ o, t0, v = [0, 0, 0], c = 0, vt = 0, life, mode = 0, size = 1, col0, i0 = 1, col1 = null, change = 2,
    tail = [0, 0, 0], tailI = 0, streak = 0, spark = 0, flicker = 0, fall = 3, kick = 0, segments = 0, sparks = 0 }) {
    const c1 = col1 || col0;
    this.data.push(o[0], o[1], o[2], t0, v[0], v[1], v[2], c, vt, life, mode, size, col0[0], col0[1], col0[2], i0,
      c1[0], c1[1], c1[2], change, tail[0], tail[1], tail[2], tailI, streak, spark, flicker, fall,
      this.wind[0], this.wind[1], (this.seed = (this.seed * 1664525 + 1013904223) % 16777216), kick);
    this.parts.push(segments, sparks);
  }
}

// how each type of star looks, given the shell's radius R
const SHELL = {
  // kiku: long glittering gold tails; the stars themselves white-gold, some changing colour at the end
  kiku: { n: 2.8, c: 0.011, reach: 2.6, vt: 26, life: [2.9, 3.3], size: 1.5, i0: 2.2, tailI: 1.5, streak: 0.8, spark: 1.3, kick: 4, fall: 4, segments: 8, sparks: 12, flicker: 0.6 },
  // botan: pure colour, no tail but the blur of its own speed
  botan: { n: 2.6, c: 0.012, reach: 2.3, vt: 24, life: [2.0, 2.3], size: 1.8, i0: 2.4, tailI: -0.55, streak: 0.07, spark: 0, kick: 0, fall: 0, segments: 1, sparks: 0, flicker: 0.4 },
  // kamuro: heavy gold stars, long hanging glittering tails
  kamuro: { n: 1.5, c: 0.014, reach: 2.8, vt: 11, life: [4.4, 5.4], size: 1.2, i0: 1.3, tailI: 2.0, streak: 2.8, spark: 3.2, kick: 2.5, fall: 2.6, segments: 10, sparks: 22, flicker: 0.9 },
  // a willow: the same with less spread and an even longer fall
  willow: { n: 1.3, c: 0.018, reach: 2.6, vt: 10, life: [5.0, 6.2], size: 1.1, i0: 1.1, tailI: 1.7, streak: 2.6, spark: 3.6, kick: 1.5, fall: 2.2, segments: 12, sparks: 16, flicker: 0.9 },
};

function addSphere(b, kind, { B, t0, R, n, col0, col1 = null, change = 0.62, tail = null, i0 = null, tailScale = 1, rnd, spread = 0.035 }) {
  const k = SHELL[kind], lod = b.lod;
  const count = Math.max(lod < 1 ? 16 : 24, Math.round((n ?? k.n * R) * lod));
  const segments = lod < 1 ? Math.max(Math.min(2, k.segments), Math.round(k.segments * Math.sqrt(lod))) : k.segments;
  const sparks = Math.round(k.sparks * lod);
  const v0 = speedFor(R, k.c, k.reach);
  const s0 = strength(col0), cA = colour(col0), cB = col1 ? colour(col1) : null;
  const tailCol = tail ? colour(tail) : COLOURS.gold;
  // fewer, bigger shells look as bright as many small ones: brightness falls a little with the number of stars
  const norm = Math.min(1.3, Math.sqrt(300 / count));
  for (const d of sphere(count, rnd)) {
    const v = v0 * (1 + spread * gauss(rnd));
    const life = k.life[0] + (k.life[1] - k.life[0]) * rnd();
    b.star({
      o: B, t0: t0 + 0.012 * rnd(), v: d.map((x) => x * v), c: k.c, vt: k.vt * (0.9 + 0.2 * rnd()), life, size: k.size,
      col0: cA, i0: (i0 ?? k.i0) * norm * s0 * b.bright, col1: cB, change: cB ? change + 0.06 * (rnd() - 0.5) : 2,
      tail: k.tailI < 0 ? [0, 0, 0] : tailCol, tailI: k.tailI * tailScale * b.bright, streak: k.streak, spark: k.spark, flicker: k.flicker * rnd(),
      fall: k.fall, kick: k.kick, segments, sparks,
    });
  }
  return count;
}

// one shell: rising trail, burst, flash, smoke, light
function addShell(b, sh, rnd, eye) {
  const at = sh.at || [0, 0];
  const L = at.length === 3 ? at : [at[0], 0, at[1]];
  const h = sh.h ?? 260;
  const T = flightTime(h);
  const tb = sh.burst != null ? sh.burst : (sh.t ?? 0) + T; // burst time (show seconds)
  const tl = tb - T;
  // the shell leaves the mortar not quite vertical
  const lean = sh.lean ?? 0.04;
  const B = [L[0] + (rnd() - 0.5) * 2 * lean * h, L[1] + h, L[2] + (rnd() - 0.5) * 2 * lean * h];
  const R = sh.size ?? 130;
  const type = sh.type || 'kiku';
  b.bright = sh.bright ?? 1;
  const cols = (sh.colours || []).slice();
  const pick = (i, fallback) => cols[i] ?? fallback;

  // the climb: a dim gold head and a short trail of falling glitter
  b.star({
    o: L, t0: tl, v: [B[0] - L[0], B[1] - L[1], B[2] - L[2]], life: T, mode: 1, size: 1.0, col0: COLOURS.gold, i0: 1.3,
    tail: COLOURS.gold, tailI: 1.3, streak: 0.6, spark: 1.2, fall: 3, kick: 1.5, segments: b.lod < 1 ? 3 : 5, sparks: Math.round(12 * b.lod),
  });

  let lightCol = [0, 0, 0], lightW = 0, life = 2.6;
  const light = (c, w) => {
    const cc = colour(c);
    for (let i = 0; i < 3; i++) lightCol[i] += cc[i] * w;
    lightW += w;
  };
  if (type === 'kiku') {
    addSphere(b, 'kiku', { B, t0: tb, R, col0: pick(0, 'champagne'), col1: cols[1] || null, change: 0.7, tail: pick(2, 'gold'), rnd });
    light(pick(0, 'champagne'), 1);
    light('gold', 1);
  } else if (type === 'botan') {
    addSphere(b, 'botan', { B, t0: tb, R, col0: pick(0, 'red'), col1: cols[1] || null, change: 0.5, rnd });
    light(pick(0, 'red'), 1);
    life = 2.2;
  } else if (type === 'shin') {
    // the petal, then one or two cores of other colours, each about half the size of the one around it
    const cores = sh.cores ?? 2;
    const outer = sh.petal === 'botan' ? 'botan' : 'kiku';
    // (the petal's tails a little shorter-lived, so the cores show through)
    addSphere(b, outer, { B, t0: tb, R, col0: pick(0, 'champagne'), col1: cols[1] || null, change: 0.6, tail: 'gold', tailScale: 0.6, rnd });
    addSphere(b, 'botan', { B, t0: tb, R: R * 0.55, n: Math.round(1.4 * R), col0: pick(2, 'red'), col1: cols[3] || null, change: 0.55, i0: 3.4, rnd, spread: 0.02 });
    if (cores > 1) addSphere(b, 'botan', { B, t0: tb, R: R * 0.3, n: Math.round(0.8 * R), col0: pick(4, 'green'), col1: cols[5] || null, change: 0.5, i0: 3.6, rnd, spread: 0.015 });
    light(pick(0, 'champagne'), 1);
    light(pick(2, 'red'), 0.7);
    if (cores > 1) light(pick(4, 'green'), 0.4);
  } else if (type === 'kamuro' || type === 'willow') {
    addSphere(b, type, { B, t0: tb, R, col0: pick(0, 'gold'), col1: 'ember', change: -1, tail: pick(1, 'gold'), rnd, spread: 0.05 });
    light(pick(0, 'gold'), 1);
    life = 4.8;
  } else if (type === 'ring') {
    // a ring standing across the line of sight of `eye` (or facing south), in the shell's colour, with a
    // small centre of another
    const face = sh.face || (eye ? [eye[0] - B[0], eye[2] - B[2]] : [0, 1]);
    const fl = Math.hypot(face[0], face[1]) || 1;
    const nx = face[0] / fl, nz = face[1] / fl; // the ring's axis, horizontal, towards the audience
    const tilt = ((sh.tilt ?? 15) * Math.PI) / 180;
    // two axes in the ring's plane: across (horizontal) and up, leaned back a little
    const ux = -nz, uz = nx;
    const wy = Math.cos(tilt), wx = -nx * Math.sin(tilt), wz = -nz * Math.sin(tilt);
    const n = sh.stars ?? 64, k = SHELL.botan, v0 = speedFor(R, k.c, k.reach), a0 = rnd() * Math.PI;
    const cA = colour(pick(0, 'gold'));
    for (let i = 0; i < n; i++) {
      const a = a0 + (i / n) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      const v = v0 * (1 + 0.012 * gauss(rnd));
      b.star({
        o: B, t0: tb, v: [(ux * ca + wx * sa) * v, wy * sa * v, (uz * ca + wz * sa) * v], c: k.c, vt: k.vt, life: 2.2 + 0.2 * rnd(),
        size: 1.7, col0: cA, i0: 1.5 * strength(pick(0, 'gold')), col1: cols[1] ? colour(cols[1]) : null, change: 0.6,
        tail: [0, 0, 0], tailI: -0.6, streak: 0.08, flicker: 0.5 * rnd(), segments: 1,
      });
    }
    addSphere(b, 'botan', { B, t0: tb, R: R * 0.22, n: 30, col0: pick(2, 'champagne'), rnd });
    light(pick(0, 'gold'), 1);
  } else if (type === 'doodle') {
    // a player's drawing (doodle.js designStars: points on a unit disc, each with a colour and a kind of star)
    // on an upright disc facing `eye` (or south), leaned back a little like the ring. The shape keeps its
    // proportions all through the burst: every star has the same c·v0 (its drag inversely proportional to its
    // distance out, its speed proportional), so each is at (its point) × (one function of time); all are lit
    // together and fall at one speed, so the drawing sinks as a whole.
    const face = sh.face || (eye ? [eye[0] - B[0], eye[2] - B[2]] : [0, 1]);
    const fl = Math.hypot(face[0], face[1]) || 1;
    const nx = face[0] / fl, nz = face[1] / fl; // the disc's axis, horizontal, towards the audience
    const tilt = ((sh.tilt ?? 15) * Math.PI) / 180;
    const rx = nz, rz = -nx; // the audience's right
    const wy = Math.cos(tilt), wx = -nx * Math.sin(tilt), wz = -nz * Math.sin(tilt); // up, leaned back
    const ref = SHELL.botan, v0 = speedFor(R, ref.c, ref.reach); // one star at the disc's rim: v0, drag ref.c
    const list = (Array.isArray(sh.stars) ? sh.stars : []).filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));
    const kindOf = (p) => (p.kind === 'kiku' || p.kind === 'kamuro' ? p.kind : 'botan');
    let vt = 0;
    for (const p of list) vt += SHELL[kindOf(p)].vt;
    vt = list.length ? vt / list.length : ref.vt; // one fall speed for all (the stars' average)
    const norm = Math.min(1.3, Math.sqrt(300 / Math.max(1, list.length))), lod = b.lod;
    life = 0;
    for (const p of list) {
      const kind = kindOf(p), k = SHELL[kind], r = Math.hypot(p.x, p.y);
      const segments = lod < 1 ? Math.max(Math.min(2, k.segments), Math.round(k.segments * Math.sqrt(lod))) : k.segments;
      const cName = typeof p.colour === 'string' || Array.isArray(p.colour) ? p.colour : 'gold';
      const v = [(rx * p.x + wx * p.y) * v0, wy * p.y * v0, (rz * p.x + wz * p.y) * v0];
      b.star({
        o: B, t0: tb, v, c: r > 1e-6 ? ref.c / r : ref.c, vt, life: k.life[0] + (k.life[1] - k.life[0]) * rnd(), size: k.size,
        col0: colour(cName), i0: k.i0 * norm * strength(cName) * b.bright,
        col1: kind === 'kamuro' ? COLOURS.ember : null, change: kind === 'kamuro' ? -1 : 2,
        tail: k.tailI < 0 ? [0, 0, 0] : COLOURS.gold, tailI: k.tailI * b.bright, streak: k.streak, spark: k.spark,
        flicker: k.flicker * rnd(), fall: k.fall, kick: k.kick, segments, sparks: Math.round(k.sparks * lod),
      });
      light(cName, 1);
      life = Math.max(life, kind === 'kamuro' ? 4.8 : kind === 'kiku' ? 2.6 : 2.2);
    }
    if (!list.length) life = 2.2;
  } else if (type === 'senrin') {
    // carriers fly out, then each bursts into a small crackling peony, all within half a second or so
    const m = sh.carriers ?? 16, c = 0.02, reach = 0.9, out = [0, 0, 0];
    const v0 = speedFor(R * 0.55, c, reach);
    const subs = cols.length ? cols : ['gold', 'red', 'green', 'champagne'];
    const tmp = new Builder(b.wind, rnd);
    for (const [i, d] of sphere(m, rnd, 0.12).entries()) {
      const ts = 0.75 + 0.45 * rnd();
      const v = d.map((x) => x * v0 * (0.9 + 0.2 * rnd()));
      // the carrier: a dim gold point with a short streak
      b.star({ o: B, t0: tb, v, c, vt: 20, life: ts, size: 0.9, col0: COLOURS.gold, i0: 0.35, tail: COLOURS.gold, tailI: 0.4, streak: 0.18, spark: 0.5, kick: 1, fall: 2, segments: 2, sparks: 3 });
      // where it is when it bursts (the same closed form the GPU uses)
      tmp.data.length = 0;
      tmp.star({ o: B, t0: tb, v, c, vt: 20, life: ts, col0: COLOURS.gold });
      starPath(tmp.data, 0, ts, out);
      const cName = subs[i % subs.length], cc = colour(cName);
      const kids = Math.max(10, Math.round(26 * b.lod)), kv = speedFor(sh.subSize ?? 24, 0.03, 0.6);
      for (const kd of sphere(kids, rnd, 0.08)) {
        const v1 = kv * (1 + 0.06 * gauss(rnd));
        b.star({
          o: out.slice(), t0: tb + ts, v: kd.map((x) => x * v1), c: 0.03, vt: 18, life: 0.8 + 0.5 * rnd(), size: 1.0,
          col0: cc, i0: 1.1 * strength(cName), tail: [0, 0, 0], tailI: -0.5, streak: 0.06, flicker: 0.9, segments: 1,
        });
      }
      // each small burst has its own little flash
      b.star({ o: out.slice(), t0: tb + ts, life: 0.25, mode: 2, size: 5, col0: COLOURS.white, i0: 1.4 });
      light(cName, 0.3);
    }
    life = 2.0;
  }

  // the burst's flash: a hard white-gold point, and the air around it lit for a moment
  b.star({ o: B, t0: tb, life: 0.25, mode: 2, size: Math.max(5, R * 0.06), col0: COLOURS.white, i0: 3.0 * b.bright });
  if (sh.glow !== false) b.star({ o: B, t0: tb, life: 0.7, mode: 2, size: R * 0.6, col0: COLOURS.champagne, i0: 0.012 * b.bright });
  // smoke: a few soft puffs where it burst, drifting with the wind, seen only where something lights them
  const puffs = sh.smoke ?? (b.lod < 0.5 ? 0 : 3);
  for (let i = 0; i < puffs; i++) {
    const d = sphere(1, rnd, 0)[0];
    b.star({
      o: [B[0] + d[0] * R * 0.3, B[1] + d[1] * R * 0.25, B[2] + d[2] * R * 0.3], t0: tb + 0.4, v: d.map((x) => x * 8), c: 0.05, vt: 0.4,
      life: 26, mode: 3, size: R * (0.45 + 0.25 * rnd()), col0: [0.55, 0.5, 0.48], i0: 0.25,
    });
  }
  const w = lightW || 1;
  b.lights.push(B[0], B[1], B[2], lightCol[0] / w, lightCol[1] / w, lightCol[2] / w, tb, R * 1.5, life);
  return tb;
}

// A show. config:
//   shells: [{ type, at: [x, z] or [x, y, z] (the mortar), h (burst height above it, m), size (radius, m),
//              colours: [...] (names in COLOURS or [r, g, b]; meaning depends on the type, see addShell),
//              burst: seconds (when it bursts, from the show's start) or t: seconds (when it is launched),
//              and per type: cores (shin), petal (shin), carriers/subSize (senrin), face/tilt (ring, doodle),
//              stars (doodle: [{ x, y, colour, kind }] from doodle.js designStars) }, ...]
//   seed: any integer; wind: [x, z] m/s; eye: [x, y, z] the audience (rings face it)
// Returns { data: Float32Array (STAR_STRIDE a star), parts: Uint16Array (segments, sparks a star), count,
// lights: Float32Array (9 a burst), shells, end: when the last light is out (show seconds) }.
// lod: level of detail, 1 = full; less for a show seen from far away (fewer stars, streaks and sparks; the
// same shells at the same times and places).
export function planFireworks({ shells = [], seed = 1, wind = [2.5, 0.6], eye = null, lod = 1 } = {}) {
  const rnd = random(seed * 7919 + 17);
  const b = new Builder(wind, rnd);
  b.lod = Math.min(1, Math.max(0.05, lod));
  b.seed = (seed * 2654435761) % 16777216;
  let end = 0;
  for (const sh of shells) {
    const tb = addShell(b, sh, rnd, eye);
    end = Math.max(end, tb + 8);
  }
  return { data: new Float32Array(b.data), parts: Uint16Array.from(b.parts), count: b.data.length / STAR_STRIDE, lights: new Float32Array(b.lights), shells: shells.length, end };
}

// The shells of a show timed to music: cues [{ beat, type, ... as a shell }] burst on their beats.
// music: { beat (seconds a beat), beatZero (when beat 0 is) } as shots/tokyo/music.json has it;
// start: the music's time (s) at the show's (its event's) zero. A shell is launched flightTime(h) before.
export function onBeats(music, start, cues) {
  return cues.map(({ beat, ...shell }) => ({ ...shell, burst: Math.round((music.beatZero + beat * music.beat - start) * 1000) / 1000 }));
}

// A ready-made show for a site [x, z] (a few minutes' worth is too long for a film: `seconds` long), the
// kind a festival fires: single shells, then pairs, a starmine, and a gold kamuro finale.
export function defaultShow(site, { seconds = 40, seed = 1, eye = null } = {}) {
  const rnd = random(seed * 31 + 5);
  const shells = [];
  const near = (spread) => [site[0] + (rnd() - 0.5) * spread, site[1] + (rnd() - 0.5) * spread];
  const picks = [
    { type: 'kiku', colours: ['champagne'] },
    { type: 'shin', cores: 2, colours: ['champagne', null, 'red', null, 'green'] },
    { type: 'botan', colours: ['red', 'green'] },
    { type: 'kiku', colours: ['white', 'red'] },
    { type: 'shin', cores: 1, petal: 'botan', colours: ['green', null, 'vermilion'] },
    { type: 'ring', colours: ['gold'] },
    { type: 'kamuro', colours: ['gold'] },
    { type: 'botan', colours: ['purple', 'champagne'] },
    { type: 'shin', cores: 2, colours: ['silver', null, 'blue', null, 'gold'] },
    { type: 'senrin' },
  ];
  let t = 1.5;
  const body = seconds * 0.72;
  while (t < body) {
    const p = picks[Math.floor(rnd() * picks.length)];
    shells.push({ ...p, at: near(200), h: 200 + rnd() * 120, size: 100 + rnd() * 60, burst: Math.round(t * 100) / 100 });
    if (rnd() < 0.35) shells.push({ ...p, at: near(400), h: 200 + rnd() * 100, size: 90 + rnd() * 50, burst: Math.round((t + 0.15) * 100) / 100 });
    t += 1.2 + rnd() * 2.2;
  }
  // the finale: a quick starmine, then a wall of gold kamuro that hangs
  for (let i = 0; i < 8; i++) shells.push({ type: i % 3 ? 'kiku' : 'botan', colours: [['champagne', 'red', 'green', 'gold'][i % 4]], at: near(500), h: 180 + rnd() * 80, size: 90 + rnd() * 30, burst: Math.round((body + i * 0.35) * 100) / 100 });
  for (let i = 0; i < 5; i++) shells.push({ type: 'kamuro', at: near(500), h: 280 + rnd() * 60, size: 150 + rnd() * 30, burst: Math.round((body + 3.5 + i * 0.25) * 100) / 100 });
  return { shells, seed, eye };
}

// The lights of the bursts alight `tau` show seconds in: fills out with up to `max` lights of 8 numbers each
// (x, y, z, reach (m), r, g, b, 0: colour times strength), the strongest first, and returns how many.
export function fireworkLights(plan, tau, out, max = 8) {
  const L = plan.lights, found = [];
  for (let i = 0; i < L.length; i += 9) {
    const t = tau - L[i + 6];
    if (t < 0 || t > L[i + 8] + 0.5) continue;
    const k = 2.2 * Math.exp(-t / 0.07) + 0.55 * smooth(0, 0.15, t) * (1 - smooth(0.55 * L[i + 8], L[i + 8], t));
    if (k > 0.01) found.push([k, i]);
  }
  found.sort((a, b) => b[0] - a[0]);
  const n = Math.min(max, found.length);
  for (let j = 0; j < n; j++) {
    const [k, i] = found[j], o = j * 8;
    out[o] = L[i];
    out[o + 1] = L[i + 1];
    out[o + 2] = L[i + 2];
    out[o + 3] = L[i + 7];
    out[o + 4] = L[i + 3] * k;
    out[o + 5] = L[i + 4] * k;
    out[o + 6] = L[i + 5] * k;
    out[o + 7] = 0;
  }
  return n;
}

// The lags of a star's streak segments and sparks (the same in the game: fireworks-view.js builds its
// instances from these): segment i runs from lag a to lag b behind the head; spark j is `lag` behind.
export const segmentLags = (span, i, n) => [span * (i / n) ** 1.4, span * ((i + 1) / n) ** 1.4];
export const sparkLag = (span, j, n) => span * ((j + 0.5) / n) ** 1.15;

const tmpP = [0, 0, 0], tmpC = [0, 0, 0];
// A spark `L` seconds behind star o, spark number j: where it is and its light. Returns false if there is none.
export function sparkAt(d, o, t, L, j, pos, col) {
  const te = t - L, life = d[o + 9];
  if (te < 0 || te > life || d[o + 10] > 1.5) return false;
  starPath(d, o, te, pos);
  const seed = d[o + 30] >>> 0;
  const h1 = hashf(Math.imul(seed, 9781) + j * 6151), h2 = hashf(Math.imul(seed, 6271) + j * 7919 + 1);
  const z = 2 * h1 - 1, r = Math.sqrt(Math.max(0, 1 - z * z)), a = 6.2831853 * h2;
  const kick = (d[o + 31] * (1 - Math.exp(-4 * L))) / 4;
  pos[0] += r * Math.cos(a) * kick + d[o + 28] * L * 0.5;
  pos[1] += z * kick - d[o + 27] * L;
  pos[2] += r * Math.sin(a) * kick + d[o + 29] * L * 0.5;
  const span = d[o + 25];
  // it glitters: each moment a spark is either bright or dim, at random
  const tw = 0.35 + 1.5 * (hashf(Math.imul(Math.floor(te * 22), 2246822519) + seed + j * 374761393) > 0.55 ? 1 : 0);
  // (sparks and streaks thrown off in the first instants, while the stars are still packed together, are
  // fainter: otherwise every tail runs back into the burst's centre and it burns into one over-exposed ball)
  const k = smooth(0, 0.8, te) * Math.abs(d[o + 23]) * 0.8 * Math.exp(-L / (span * 0.5)) * (1 - smooth(0.75 * span, span, L)) * tw * (te < life * 0.9 ? 1 : 0.5);
  const cool = Math.min(1, L / span);
  col[0] = (d[o + 20] + (COLOURS.ember[0] - d[o + 20]) * cool) * k;
  col[1] = (d[o + 21] + (COLOURS.ember[1] - d[o + 21]) * cool) * k;
  col[2] = (d[o + 22] + (COLOURS.ember[2] - d[o + 22]) * cool) * k;
  return true;
}
// A streak point `a` seconds behind star o (the head end of a segment): where and how bright. false if none.
export function streakAt(d, o, t, a, pos, col) {
  const life = d[o + 9];
  const te = Math.min(t - a, life);
  if (t - a < 0 || d[o + 10] > 1.5) return false;
  starPath(d, o, te, pos);
  const age = t - te, span = d[o + 24], ti = d[o + 23];
  if (age > span) return false;
  const fade = Math.exp(-age / (span * 0.5)) * (1 - smooth(0.8 * span, span, age));
  if (ti < 0) {
    starLight(d, o, te, col);
    for (let i = 0; i < 3; i++) col[i] *= -ti * fade;
  } else {
    for (let i = 0; i < 3; i++) col[i] = d[o + 20 + i] * ti * fade * (t - a <= life ? 1 : 0.6) * smooth(0, 0.8, te);
  }
  return true;
}

// Everything alight `tau` show seconds in, as points (for the Blender bake): fills out with 7 numbers a point
// (x, y, z, r, g, b (colour times brightness), radius in metres) and returns how many, at most `cap`: every
// star, flash and shell first, then the streaks behind them, then as many sparks as fit (spread evenly).
// Smoke is left out (Blender has its own).
export function fireworksAt(plan, tau, out, cap = 8000) {
  const d = plan.data, parts = plan.parts, pos = tmpP, col = tmpC;
  let n = 0;
  const put = (size) => {
    if (n >= cap || col[0] + col[1] + col[2] < 0.01) return;
    const o = n * 7;
    out[o] = pos[0]; out[o + 1] = pos[1]; out[o + 2] = pos[2];
    out[o + 3] = col[0]; out[o + 4] = col[1]; out[o + 5] = col[2];
    out[o + 6] = size;
    n++;
  };
  const alive = [];
  for (let s = 0; s < plan.count; s++) {
    const o = s * STAR_STRIDE, t = tau - d[o + 3], mode = d[o + 10];
    if (t < 0 || mode > 2.5) continue;
    const reach = d[o + 9] + Math.max(d[o + 24], d[o + 25]);
    if (t > reach) continue;
    alive.push(s);
    if (t <= d[o + 9]) {
      starPath(d, o, t, pos);
      starLight(d, o, t, col);
      put(mode > 1.5 ? d[o + 11] * (0.5 + 0.5 * smooth(0, d[o + 9] * 0.3, t)) : d[o + 11]);
    }
  }
  for (const s of alive) {
    const o = s * STAR_STRIDE, t = tau - d[o + 3], segs = parts[2 * s];
    for (let i = 1; i <= segs; i++) {
      const [a] = segmentLags(d[o + 24], i, segs + 0);
      if (streakAt(d, o, t, a, pos, col)) put(d[o + 11] * 0.55);
    }
  }
  // sparks: as many as fit, the same ones every frame
  let total = 0;
  for (const s of alive) total += parts[2 * s + 1];
  const room = cap - n;
  const every = room <= 0 ? Infinity : Math.max(1, Math.ceil(total / room));
  let k = 0;
  for (const s of alive) {
    const o = s * STAR_STRIDE, t = tau - d[o + 3], m = parts[2 * s + 1];
    for (let j = 0; j < m; j++, k++) {
      if (k % every) continue;
      if (sparkAt(d, o, t, sparkLag(d[o + 25], j, m), j, pos, col)) {
        for (let i = 0; i < 3; i++) col[i] *= every; // fewer sparks, each as bright as the ones left out
        put(d[o + 11] * 0.4);
      }
    }
  }
  return n;
}

// How many stars, streak segments and sparks a plan draws in all (the game's instance count)
export function instanceCount(plan) {
  let n = 0;
  for (let s = 0; s < plan.count; s++) n += 1 + plan.parts[2 * s] + plan.parts[2 * s + 1];
  return n;
}

// Where to fire when no site is given: `distance` metres ahead of someone at eye looking along bearing yaw
export function siteAhead(eye, yaw, distance = 900) {
  const r = (yaw * Math.PI) / 180;
  return [Math.round(eye[0] + Math.sin(r) * distance), Math.round(eye[2] - Math.cos(r) * distance)];
}

// A shot event's fireworks ({ site: [x, z] | 'auto', shells: [...] | 'show', seed, wind, seconds }) as a
// plan, for a camera at eye looking along yaw (degrees) when the event fires.
export function planFromEvent(ev, eye, yaw) {
  const site = Array.isArray(ev.site) ? ev.site : siteAhead(eye, yaw, ev.distance ?? 900);
  const seed = ev.seed ?? 1;
  let shells = ev.shells;
  if (!Array.isArray(shells)) shells = defaultShow(site, { seconds: ev.seconds ?? 40, seed, eye }).shells;
  // shells without a mortar of their own fire from the site
  shells = shells.map((s) => (s.at ? s : { ...s, at: site }));
  return planFireworks({ shells, seed, wind: ev.wind, eye: ev.eye || eye });
}
