// Doodle fireworks (src/doodle.js and the 'doodle' shell in src/fireworks.js), checked by numbers:
//   node tools/test-doodle.mjs [outDir]
// the design code's round trip and robustness, the stars a design becomes, the shape held through the burst,
// the disc facing the one who fires it, the other shell types unchanged, and the same plan every time.
// With outDir, also writes front-on point pictures (SVG) of a few designs at 40% of their stars' life.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COLOURS, STAR_STRIDE, defaultShow, fireworksAt, planFireworks } from '../src/fireworks.js';
import {
  COLOUR_NAMES, KINDS, LIMITS, MAX_STARS, SIZES, SYMMETRIES, decodeDesign, designStars, encodeDesign, normalizeDesign, planDoodle, simplifyStroke,
} from '../src/doodle.js';

let failures = 0, checks = 0;
const ok = (cond, what) => {
  checks++;
  if (!cond) {
    failures++;
    console.log(`  FAIL ${what}`);
  }
};
const section = (s) => console.log(`\n${s}`);

// a steady random source for the tests (mulberry32)
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let n = Math.imul(s ^ (s >>> 15), s | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = random(20261214);
const pick = (a) => a[Math.floor(rnd() * a.length)];

// is it a design within the limits?
function valid(d) {
  if (!d || typeof d !== 'object' || !Array.isArray(d.strokes)) return false;
  if (!SYMMETRIES.includes(d.symmetry) || !(d.size in SIZES) || d.strokes.length > LIMITS.strokes) return false;
  let total = 0;
  for (const s of d.strokes) {
    if (!COLOUR_NAMES.includes(s.colour) || !KINDS.includes(s.kind) || !Array.isArray(s.points)) return false;
    if (s.points.length < 1 || s.points.length > LIMITS.points) return false;
    total += s.points.length;
    for (const p of s.points) if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || Math.hypot(p[0], p[1]) > 1 + 1e-12) return false;
  }
  return total <= LIMITS.total;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function randomDesign(maxStrokes = LIMITS.strokes) {
  const strokes = [];
  let room = LIMITS.total;
  const n = 1 + Math.floor(rnd() * maxStrokes);
  for (let i = 0; i < n && room > 0; i++) {
    const m = Math.min(room, 1 + Math.floor(rnd() * LIMITS.points));
    room -= m;
    const points = [];
    for (let k = 0; k < m; k++) {
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd());
      points.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    strokes.push({ points, colour: pick(COLOUR_NAMES), kind: pick(KINDS) });
  }
  return { strokes, symmetry: pick(SYMMETRIES), size: pick(Object.keys(SIZES)) };
}

// ---------------------------------------------------------------- shapes
const closed = (pts) => [...pts, pts[0]];
const TRIANGLE = closed([[0, 0.85], [-0.75, -0.45], [0.75, -0.45]]);
const HEART = [];
for (let i = 0; i <= 48; i++) {
  const t = (i / 48) * Math.PI * 2;
  HEART.push([(16 * Math.sin(t) ** 3) / 18, (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 18 + 0.1]);
}
const STAR5 = [];
for (let i = 0; i < 10; i++) {
  const a = Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 0.38 : 0.9;
  STAR5.push([r * Math.cos(a), r * Math.sin(a)]);
}
STAR5.push(STAR5[0]);
const designs = {
  triangle: { strokes: [{ points: TRIANGLE, colour: 'green', kind: 'botan' }], symmetry: 'none', size: '7' },
  heart: { strokes: [{ points: HEART, colour: 'red', kind: 'kiku' }], symmetry: 'none', size: '7' },
  star: { strokes: [{ points: STAR5, colour: 'lemon', kind: 'kamuro' }], symmetry: 'none', size: '10' },
  // a letter-like 'R': not symmetric, so a mirrored disc would show
  letter: {
    strokes: [
      { points: [[-0.4, -0.8], [-0.4, 0.8], [0.2, 0.8], [0.45, 0.55], [0.45, 0.2], [0.2, 0.0], [-0.4, 0.0]], colour: 'blue', kind: 'botan' },
      { points: [[0.0, 0.0], [0.5, -0.8]], colour: 'purple', kind: 'kiku' },
    ],
    symmetry: 'none', size: '5',
  },
  flower: {
    strokes: [
      { points: [[0.12, 0.05], [0.45, 0.22], [0.85, 0.0], [0.45, -0.22], [0.12, -0.05]], colour: 'red', kind: 'botan' },
      { points: [[0.0, 0.0]], colour: 'gold', kind: 'kiku' },
    ],
    symmetry: 'rot8', size: '7',
  },
};

// ---------------------------------------------------------------- 1. the code's round trip
section('1. encode / decode round trip');
{
  let worst = 0, longest = 0, mismatch = 0;
  for (let i = 0; i < 200; i++) {
    const d = randomDesign();
    const n = normalizeDesign(d), back = decodeDesign(encodeDesign(d));
    if (!same(back, n)) mismatch++;
    // the grid moves a point at most half a step each way
    n.strokes.forEach((s, j) => s.points.forEach((p, k) => {
      worst = Math.max(worst, Math.abs(p[0] - d.strokes[j].points[k][0]), Math.abs(p[1] - d.strokes[j].points[k][1]));
    }));
    longest = Math.max(longest, encodeDesign(d).length);
  }
  ok(mismatch === 0, `decode(encode(d)) equals normalize(d) (${mismatch} of 200 differ)`);
  ok(worst <= 1 / 127 + 1e-12, `normalize moves a point at most one grid step (worst ${(worst * 127).toFixed(3)} / 127)`);
  console.log(`  200 random designs: all round trip; worst point move ${(worst * 127).toFixed(3)}/127; longest code ${longest} chars`);
  // a typical doodle: 12 strokes of about 10 points
  const typical = { strokes: [], symmetry: 'mirror', size: '7' };
  for (let i = 0; i < 12; i++) {
    const points = [];
    for (let k = 0; k < 10; k++) points.push([Math.cos(i + k * 0.3) * 0.8, Math.sin(i * 1.7 + k * 0.2) * 0.8]);
    typical.strokes.push({ points, colour: COLOUR_NAMES[i % 6], kind: KINDS[i % 3] });
  }
  const code = encodeDesign(typical);
  console.log(`  typical doodle (12 strokes x 10 points): ${code.length} chars`);
  ok(code.length <= 400, `typical code <= 400 chars (${code.length})`);
  ok(/^[A-Za-z0-9_-]+$/.test(code), 'code is URL-safe');
  ok(same(decodeDesign(code), normalizeDesign(typical)), 'typical doodle round trips');
  console.log(`  the largest possible design (40 strokes, 600 points) would be ${1 + Math.ceil(((2 + 80 + 1200) * 4) / 3)} chars`);
  ok(same(decodeDesign(encodeDesign(designs.flower)), normalizeDesign(designs.flower)), 'flower round trips');
}

// ---------------------------------------------------------------- 2. robustness
section('2. decode and normalize on anything');
{
  let threw = 0, bad = 0, nonNull = 0, tried = 0;
  const tryDecode = (x) => {
    tried++;
    try {
      const r = decodeDesign(x);
      if (r !== null) {
        nonNull++;
        if (!valid(r)) bad++;
      }
    } catch {
      threw++;
    }
  };
  const alphabets = ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_', '01!@#$%^&*()+=/\\ \n\t?.,;:"\'<>{}[]', 'あいう花火🎆\u0000￿\ud800'];
  for (let i = 0; i < 2000; i++) {
    const a = alphabets[i % 3 === 0 ? 0 : Math.floor(rnd() * 3)], len = Math.floor(rnd() ** 2 * 3000);
    let s = rnd() < 0.5 ? '1' : '';
    for (let k = 0; k < len; k++) s += a[Math.floor(rnd() * a.length)];
    tryDecode(s);
  }
  for (let i = 0; i < 30; i++) {
    const code = encodeDesign(randomDesign(12));
    for (let k = 0; k <= code.length; k++) tryDecode(code.slice(0, k)); // truncated
    tryDecode(code + 'A'.repeat(1 + Math.floor(rnd() * 10)));
    // one character changed
    for (let k = 0; k < 20; k++) {
      const at = Math.floor(rnd() * code.length);
      tryDecode(code.slice(0, at) + pick([...alphabets[0]]) + code.slice(at + 1));
    }
  }
  tryDecode('1' + 'A'.repeat(200000));
  tryDecode('x'.repeat(1 << 20));
  const hostile = new Proxy({}, { get() { throw new Error('no'); } });
  const odd = [null, undefined, 0, 1, NaN, Infinity, true, {}, [], ['1AAA'], () => '1AA', Symbol('s'), 10n, new String('1AAA'), hostile,
    { toString() { throw new Error('no'); } }, { strokes: hostile }, new Date(), /1AA/];
  for (const x of odd) tryDecode(x);
  ok(threw === 0, `decodeDesign never throws (${tried} inputs, ${threw} threw)`);
  ok(bad === 0, `everything it returns is within the limits (${nonNull} decoded, ${bad} out of limits)`);
  console.log(`  ${tried} inputs: ${threw} threw, ${nonNull} decoded to a design, all within limits: ${bad === 0}`);

  // normalize on garbage
  let nThrew = 0, nBad = 0;
  const cyclic = { strokes: [] };
  cyclic.strokes.push({ points: [[0, 0], cyclic], colour: cyclic, kind: 'kiku' });
  const big = { strokes: Array.from({ length: 500 }, () => ({ points: Array.from({ length: 300 }, () => [rnd() * 4 - 2, rnd() * 4 - 2]), colour: 'red', kind: 'kiku' })) };
  const garbage = [...odd, cyclic, big, { strokes: [{ points: 'abc' }, { points: [[NaN, 1], [1e308, -1e308], ['1', 2], { x: 0.5, y: 0.5 }, hostile] }, null, 5] },
    { strokes: [{ points: new Array(100000).fill([0.1, 0.1]) }], symmetry: 'rot99', size: 12 }, { strokes: [{ points: [hostile, [0.2, 0.3]] }] }];
  for (const g of garbage) {
    try {
      if (!valid(normalizeDesign(g))) nBad++;
      designStars(g);
      simplifyStroke(g);
      encodeDesign(g);
    } catch (e) {
      nThrew++;
      console.log('   threw on', e.message);
    }
  }
  ok(nThrew === 0 && nBad === 0, `normalizeDesign / designStars / simplifyStroke / encodeDesign on garbage: ${nThrew} threw, ${nBad} invalid`);
  const nb = normalizeDesign(big);
  ok(nb.strokes.length <= LIMITS.strokes && nb.strokes.reduce((a, s) => a + s.points.length, 0) <= LIMITS.total, `an oversized design is cut to the limits (${nb.strokes.length} strokes, ${nb.strokes.reduce((a, s) => a + s.points.length, 0)} points)`);

  // simplifyStroke: a dense wobbly line into few points, within the tolerance and the limit
  const dense = [];
  for (let i = 0; i <= 2000; i++) dense.push({ x: -0.9 + (1.8 * i) / 2000, y: 0.5 * Math.sin((i / 2000) * 6) + 0.002 * Math.sin(i * 1.3) });
  const simple = simplifyStroke(dense, 0.01);
  let far = 0;
  for (const p of dense) {
    let best = Infinity;
    for (let i = 1; i < simple.length; i++) {
      const [ax, ay] = simple[i - 1], [bx, by] = simple[i], dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / (dx * dx + dy * dy)));
      best = Math.min(best, Math.hypot(p.x - ax - t * dx, p.y - ay - t * dy));
    }
    far = Math.max(far, best);
  }
  console.log(`  simplifyStroke: 2001 points -> ${simple.length}, farthest ${far.toFixed(4)} (tolerance 0.01)`);
  ok(simple.length <= LIMITS.points && far <= 0.01 + 1e-9, 'simplifyStroke keeps within its tolerance and the point limit');
  const noisy = Array.from({ length: 3000 }, () => [rnd() * 2 - 1, rnd() * 2 - 1]);
  ok(simplifyStroke(noisy, 0.001).length <= LIMITS.points, 'simplifyStroke of noise still fits the point limit');
}

// ---------------------------------------------------------------- 3. stars
section('3. stars a design becomes');
{
  const segDist = (p, pts) => {
    if (pts.length === 1) return Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]);
    let best = Infinity;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / l2)) : 0;
      best = Math.min(best, Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy));
    }
    return best;
  };
  const rot = (sym, k, [x, y]) => {
    if (sym === 'mirror') return k ? [-x, y] : [x, y];
    const n = { none: 1, rot4: 4, rot6: 6, rot8: 8 }[sym], a = (2 * Math.PI * k) / n;
    return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  };
  const forty = randomDesign();
  while (forty.strokes.length < 40) forty.strokes.push({ points: [[rnd() - 0.5, rnd() - 0.5], [rnd() - 0.5, rnd() - 0.5]], colour: 'red', kind: 'botan' });
  forty.strokes.length = 40;
  let room = LIMITS.total;
  forty.strokes.forEach((s) => { s.points = s.points.slice(0, Math.max(1, Math.min(s.points.length, room - 40))); room -= s.points.length; });
  const cases = {
    'one stroke': { strokes: [{ points: [[-0.9, 0], [0.9, 0]], colour: 'red', kind: 'botan' }] },
    'one dot': { strokes: [{ points: [[0.3, 0.3]], colour: 'red', kind: 'botan' }] },
    '40 strokes': forty,
    '40 strokes, rot8': { ...forty, symmetry: 'rot8' },
    'very short + very long': { strokes: [{ points: [[0, 0], [0.008, 0]], colour: 'red', kind: 'kiku' }, { points: HEART.concat(HEART.map(([x, y]) => [x * 0.5, y * 0.5])), colour: 'blue', kind: 'botan' }] },
    'rot8 flower': designs.flower,
    'rot6 big': { strokes: Array.from({ length: 40 }, (_, i) => ({ points: [[0, 0], [Math.cos(i) * 0.99, Math.sin(i) * 0.99]], colour: 'gold', kind: 'kamuro' })), symmetry: 'rot6' },
    'mirror heart': { ...designs.heart, symmetry: 'mirror' },
  };
  for (const [name, d] of Object.entries(cases)) {
    const n = normalizeDesign(d), stars = designStars(d), again = designStars(d);
    const per = n.strokes.map((_, i) => stars.filter((s) => s.stroke === i).length);
    const copies = { none: 1, mirror: 2, rot4: 4, rot6: 6, rot8: 8 }[n.symmetry];
    let off = 0;
    for (const s of stars) {
      const st = n.strokes[s.stroke];
      let best = Infinity;
      for (let k = 0; k < copies; k++) best = Math.min(best, segDist([s.x, s.y], st.points.map((p) => rot(n.symmetry, k, p))));
      off = Math.max(off, best);
    }
    console.log(`  ${name.padEnd(24)} ${String(n.strokes.length).padStart(2)} strokes x${copies}: ${String(stars.length).padStart(3)} stars (min ${Math.min(...per) / copies} a stroke copy), farthest from its stroke ${off.toExponential(1)}`);
    ok(stars.length <= MAX_STARS, `${name}: ${stars.length} <= ${MAX_STARS} stars`);
    ok(per.every((k) => k >= copies && k % copies === 0), `${name}: every stroke (and every copy of it) has a star`);
    ok(off < 1e-9, `${name}: stars lie on their strokes`);
    ok(same(stars, again), `${name}: the same stars twice`);
  }
}

// ---------------------------------------------------------------- 4 and 5. shape and facing, from the plan
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return a.map((x) => x / l); };
// the disc's axes as the test expects them: right and up (leaned back 15°) for someone at eye
function axes(B, eye) {
  const f = eye ? unit([eye[0] - B[0], 0, eye[2] - B[2]]) : [0, 0, 1];
  const s = Math.sin((15 * Math.PI) / 180), c = Math.cos((15 * Math.PI) / 180);
  return { right: [f[2], 0, -f[0]], up: [-f[0] * s, c, -f[2] * s], normal: f };
}
// the stars of a doodle plan at a show time, from fireworksAt (they come first, in plan order, after the
// rising shell which is out by then)
function starsAt(r, tau) {
  const out = new Float32Array(8000 * 7), n = fireworksAt(r.plan, tau, out), count = r.stars[1];
  const pts = [];
  for (let i = 0; i < count; i++) pts.push([out[i * 7], out[i * 7 + 1], out[i * 7 + 2], out[i * 7 + 3], out[i * 7 + 4], out[i * 7 + 5]]);
  return { pts, n };
}
// fit u = s x + tx, v = s y + ty (a scale and a shift: the sinking and the spread), and the worst miss in
// design units (of the disc's radius)
function fit(xy, uv) {
  const n = xy.length;
  let mx = 0, my = 0, mu = 0, mv = 0;
  for (let i = 0; i < n; i++) { mx += xy[i][0]; my += xy[i][1]; mu += uv[i][0]; mv += uv[i][1]; }
  mx /= n; my /= n; mu /= n; mv /= n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    num += (xy[i][0] - mx) * (uv[i][0] - mu) + (xy[i][1] - my) * (uv[i][1] - mv);
    den += (xy[i][0] - mx) ** 2 + (xy[i][1] - my) ** 2;
  }
  const s = num / den;
  let worst = 0;
  for (let i = 0; i < n; i++) worst = Math.max(worst, Math.hypot((uv[i][0] - mu) / s - (xy[i][0] - mx), (uv[i][1] - mv) / s - (xy[i][1] - my)));
  return { s, worst };
}
const lifeOf = (r) => {
  let m = Infinity;
  for (let i = 0; i < r.stars[1]; i++) m = Math.min(m, r.plan.data[(r.stars[0] + i) * STAR_STRIDE + 9]);
  return m;
};

section('4. the shape through the burst (no wind; then with wind)');
{
  const eye = [300, 1.7, 1400];
  for (const [name, d] of Object.entries(designs)) {
    const r = planDoodle(d, { at: [0, 0], eye, seed: 5, wind: [0, 0] });
    const target = designStars(d);
    const { right, up } = axes(r.point, eye), life = lifeOf(r);
    const line = [];
    let first = null;
    for (const f of [0.15, 0.4, 0.7]) {
      const tau = r.burst + f * life, { pts } = starsAt(r, tau);
      ok(pts.length === target.length && pts.every((p) => p[3] + p[4] + p[5] > 0), `${name}: all ${target.length} stars lit at ${f * 100}% of life`);
      const uv = pts.map((p) => { const q = sub(p, r.point); return [dot(q, right), dot(q, up)]; });
      const { s, worst } = fit(target.map((p) => [p.x, p.y]), uv);
      line.push(`${Math.round(f * 100)}%: scale ${(s / r.radius).toFixed(3)}R, worst ${(worst * 100).toFixed(4)}%`);
      ok(worst <= 0.03, `${name} at ${f * 100}% of life: worst miss ${(worst * 100).toFixed(4)}% of the radius <= 3%`);
      ok(s > 0, `${name}: not mirrored (scale ${s.toFixed(2)} > 0)`);
      if (!first) first = s;
    }
    console.log(`  ${name.padEnd(9)} ${String(target.length).padStart(3)} stars, R ${r.radius} m: ${line.join('; ')}`);
    // with wind: the same stars moved together, not apart
    const rw = planDoodle(d, { at: [0, 0], eye, seed: 5, wind: [6, -4] });
    const tau = r.burst + 0.7 * life, a = starsAt(r, tau).pts, b = starsAt(rw, tau).pts;
    const shift = sub(b[0], a[0]);
    let spread = 0;
    for (let i = 0; i < a.length; i++) spread = Math.max(spread, Math.hypot(...sub(sub(b[i], a[i]), shift)));
    ok(spread <= 0.002 * r.radius && Math.hypot(...shift) > 1, `${name} in a 7 m/s wind: moved ${Math.hypot(...shift).toFixed(1)} m as a whole, stars apart by at most ${spread.toFixed(4)} m`);
  }
  // on the drag: c·|v| the same for every star (what keeps the shape), and nothing outside what float32 holds
  const r = planDoodle(designs.flower, { eye, seed: 3 });
  let lo = Infinity, hi = 0, cmax = 0;
  for (let i = 0; i < r.stars[1]; i++) {
    const o = (r.stars[0] + i) * STAR_STRIDE, d = r.plan.data, v = Math.hypot(d[o + 4], d[o + 5], d[o + 6]);
    if (v < 1e-3) continue;
    lo = Math.min(lo, d[o + 7] * v); hi = Math.max(hi, d[o + 7] * v); cmax = Math.max(cmax, d[o + 7]);
  }
  console.log(`  c·v0 across the flower's stars: ${lo.toFixed(5)} .. ${hi.toFixed(5)} /s; largest c ${cmax.toFixed(3)} /m`);
  ok((hi - lo) / hi < 1e-5 && Number.isFinite(cmax), 'c·v0 is the same for every star');
}

section('5. the disc faces the one who fires it');
{
  const at = [1000, -500];
  const eyes = { north: [1000, 2, -2000], east: [3000, 2, -500], south: [1000, 2, 1500], west: [-1000, 2, -500], 'north-east (diagonal)': [2500, 50, -2000], none: null };
  for (const [name, eye] of Object.entries(eyes)) {
    const r = planDoodle(designs.letter, { at, eye, seed: 11 });
    const d = r.plan.data, target = designStars(designs.letter);
    // the disc's two axes from the stars' velocities: v = x Vr + y Vu (least squares)
    let sxx = 0, sxy = 0, syy = 0;
    const bx = [0, 0, 0], by = [0, 0, 0];
    target.forEach((p, i) => {
      const o = (r.stars[0] + i) * STAR_STRIDE, v = [d[o + 4], d[o + 5], d[o + 6]];
      sxx += p.x * p.x; sxy += p.x * p.y; syy += p.y * p.y;
      for (let k = 0; k < 3; k++) { bx[k] += p.x * v[k]; by[k] += p.y * v[k]; }
    });
    const det = sxx * syy - sxy * sxy;
    const Vr = bx.map((_, k) => (syy * bx[k] - sxy * by[k]) / det), Vu = bx.map((_, k) => (sxx * by[k] - sxy * bx[k]) / det);
    const normal = unit(cross(Vr, Vu));
    const toEye = eye ? unit([eye[0] - r.point[0], 0, eye[2] - r.point[2]]) : [0, 0, 1];
    const h = unit([normal[0], 0, normal[2]]);
    const angle = (Math.acos(Math.min(1, dot(h, toEye))) * 180) / Math.PI;
    // and the drawing's right is the right of someone looking from eye towards the burst
    const lookRight = [toEye[2], 0, -toEye[0]]; // (toEye points at the audience: their right is (z, 0, -x))
    const rAngle = (Math.acos(Math.min(1, dot(unit([Vr[0], 0, Vr[2]]), unit(lookRight)))) * 180) / Math.PI;
    const lean = (Math.asin(normal[1]) * 180) / Math.PI;
    console.log(`  eye ${name.padEnd(22)} normal off the line to eye ${angle.toFixed(4)}°, drawing's right off theirs ${rAngle.toFixed(4)}°, leaned back ${lean.toFixed(2)}°`);
    ok(angle <= 1, `eye ${name}: the disc faces it within 1° (${angle.toFixed(4)}°)`);
    ok(rAngle <= 1, `eye ${name}: not mirrored (right within 1°)`);
  }
}

// ---------------------------------------------------------------- 6. the other shells unchanged
section('6. the other shell types, bit for bit as before the doodle shell');
{
  // hashes of planFireworks before the change (git tag base of this work), recomputed here
  const GOLD = { show: '7743:5399911b', all: '3663:b0772add', allLod: '1273:241fb791' };
  const fnv = (arrs) => {
    let h = 0x811c9dc5;
    for (const a of arrs) for (const x of new Uint8Array(a.buffer, a.byteOffset, a.byteLength)) { h ^= x; h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
  };
  const H = (p) => `${p.count}:${fnv([p.data, p.parts, p.lights])}`;
  const eye = [120, 40, 900];
  const show = defaultShow([300, -200], { seconds: 40, seed: 7, eye });
  const all = [
    { type: 'kiku', colours: ['champagne', 'red'], h: 260, size: 140, burst: 3 },
    { type: 'botan', colours: ['green', 'purple'], h: 220, size: 110, burst: 4 },
    { type: 'shin', cores: 2, colours: ['silver', null, 'blue', null, 'gold'], h: 300, size: 200, burst: 5 },
    { type: 'shin', cores: 1, petal: 'botan', colours: ['green', null, 'vermilion'], h: 240, size: 130, burst: 6 },
    { type: 'kamuro', colours: ['gold'], h: 290, size: 200, burst: 7 },
    { type: 'willow', colours: ['champagne'], h: 280, size: 180, burst: 8 },
    { type: 'ring', colours: ['red', null, 'green'], h: 230, size: 110, burst: 9 },
    { type: 'ring', colours: ['gold'], h: 230, size: 110, burst: 9.5, face: [100, -40] },
    { type: 'senrin', colours: ['red', 'gold'], h: 250, size: 150, burst: 10 },
    { type: 'kiku', colours: ['white'], h: 170, size: 85, burst: 11, lean: 0.3, bright: 0.55, smoke: 1, glow: false },
  ].map((s, i) => ({ ...s, at: [i * 40 - 200, i * -25] }));
  const now = {
    show: H(planFireworks({ ...show, wind: [2.5, 0.6] })),
    all: H(planFireworks({ shells: all, seed: 42, wind: [1.5, -0.8], eye })),
    allLod: H(planFireworks({ shells: all, seed: 9, wind: [0, 0], eye: null, lod: 0.3 })),
  };
  for (const k of Object.keys(GOLD)) {
    console.log(`  ${k.padEnd(7)} ${now[k]} (before: ${GOLD[k]})`);
    ok(now[k] === GOLD[k], `${k}: star records unchanged`);
  }
}

// ---------------------------------------------------------------- 7. the same plan every time
section('7. determinism');
{
  const args = { at: [120, -340], eye: [0, 1.7, 600], seed: 77, wind: [2, 0.5] };
  const a = planDoodle(designs.heart, args), b = planDoodle(JSON.parse(JSON.stringify(designs.heart)), { ...args }), c = planDoodle(designs.heart, { ...args, seed: 78 });
  const bytes = (r) => Buffer.concat([r.plan.data, r.plan.parts, r.plan.lights].map((x) => Buffer.from(x.buffer, x.byteOffset, x.byteLength)));
  ok(bytes(a).equals(bytes(b)) && same([a.burst, a.point, a.radius, a.stars], [b.burst, b.point, b.radius, b.stars]), 'the same inputs: the same plan, bit for bit');
  ok(!bytes(a).equals(bytes(c)), 'another seed: another plan');
  const viaCode = planDoodle(decodeDesign(encodeDesign(designs.heart)), args);
  ok(bytes(a).equals(bytes(viaCode)), 'a design and the design from its code: the same plan');
  console.log(`  heart: burst at ${a.burst.toFixed(3)} s (launched at ${a.launch.toFixed(3)} s), at [${a.point.map((x) => x.toFixed(1)).join(', ')}], radius ${a.radius} m, ${a.stars[1]} stars of ${a.plan.count} records`);
  const lights = a.plan.lights;
  ok(lights.length === 9 && Math.abs(lights[6] - a.burst) < 1e-4, 'one light, at the burst');
}

// ---------------------------------------------------------------- point pictures
const outDir = process.argv[2];
if (outDir) {
  mkdirSync(outDir, { recursive: true });
  const eye = [0, 1.7, 1200];
  for (const name of ['triangle', 'heart', 'star', 'letter', 'flower']) {
    const r = planDoodle(designs[name], { at: [0, 0], eye, seed: 5, wind: [0, 0] });
    const { right, up } = axes(r.point, eye), tau = r.burst + 0.4 * lifeOf(r), { pts } = starsAt(r, tau);
    const target = designStars(designs[name]);
    const W = 600, k = W / 2 / (r.radius * 1.6);
    let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${W}" viewBox="0 0 ${W} ${W}"><rect width="${W}" height="${W}" fill="#05060c"/>`;
    svg += `<circle cx="${W / 2}" cy="${W / 2}" r="${r.radius * k}" fill="none" stroke="#223" stroke-dasharray="4 4"/>`;
    pts.forEach((p, i) => {
      const q = sub(p, r.point), u = dot(q, right), v = dot(q, up);
      const c = COLOURS[target[i].colour].map((x) => Math.round(Math.min(1, x) * 255));
      svg += `<circle cx="${(W / 2 + u * k).toFixed(1)}" cy="${(W / 2 - v * k).toFixed(1)}" r="3" fill="rgb(${c.join(',')})"/>`;
    });
    svg += `<text x="10" y="20" fill="#889" font-family="monospace" font-size="13">${name}: ${pts.length} stars, 40% of life, front view (dashed: R ${r.radius} m)</text></svg>`;
    writeFileSync(join(outDir, `doodle-${name}.svg`), svg);
  }
  console.log(`\npoint pictures in ${outDir}`);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
