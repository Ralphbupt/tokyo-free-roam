// Doodle fireworks (型物 of the player's own drawing): a design is a few strokes drawn on a disc; fired, it
// bursts into that shape (fireworks.js, type 'doodle'). Plain numbers, no three.js and no DOM: the design,
// its short code for a link, and the stars it becomes.
//
// A design: { strokes: [{ points: [[x, y], ...], colour, kind }], symmetry, size }
//   points on the unit disc (x right, y up, as the one who fires it sees it), on a 1/127 grid
//   colour: one of COLOUR_NAMES; kind: 'botan' 牡丹 (pure colour, no tail), 'kiku' 菊 (long gold tail),
//   'kamuro' 柳 (heavy, long hanging tail); symmetry: one of SYMMETRIES; size: one of the keys of SIZES.
// Designs come from strangers' links: nothing here throws, whatever it is given.

import { flightTime, planFireworks } from './fireworks.js';

// six of fireworks.js COLOURS that tell apart at a glance
export const COLOUR_NAMES = ['red', 'gold', 'lemon', 'green', 'blue', 'purple'];
export const KINDS = ['botan', 'kiku', 'kamuro'];
export const SYMMETRIES = ['none', 'mirror', 'rot4', 'rot6', 'rot8'];
// shell sizes by 号 (bore in sun): burst radius R and burst height h (m), as festival.js fires them:
// 5号 like its follow-up peonies (h 200, size 100), 7号 its opening shells (h 240, size 140), 10号 its 尺玉 (h 320, size 250)
export const SIZES = { 5: { R: 100, h: 200 }, 7: { R: 140, h: 240 }, 10: { R: 250, h: 320 } };
const SIZE_KEYS = ['5', '7', '10'];

export const LIMITS = { strokes: 40, points: 64, total: 600 };
export const MAX_STARS = 360; // about one ordinary shell (a 7号 botan has 2.6 × 140 = 364 stars)
const Q = 127; // the grid: 1/127 of the disc's radius
const SPACING = 0.035; // stars no closer along a stroke than this (of the radius): a small drawing is not a blob

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
const pointOf = (p) => {
  try {
    if (Array.isArray(p)) return [num(p[0]), num(p[1])];
    if (p && typeof p === 'object') return [num(p.x), num(p.y)];
  } catch { /* a hostile getter */ }
  return [NaN, NaN];
};
// onto the grid and into the disc (rounded towards the centre where rounding would step outside)
function snap(x, y) {
  const l = Math.hypot(x, y);
  if (l > 1) { x /= l; y /= l; }
  let qx = Math.round(x * Q), qy = Math.round(y * Q);
  if (qx * qx + qy * qy > Q * Q) { qx = Math.trunc(x * Q); qy = Math.trunc(y * Q); }
  return [qx / Q, qy / Q];
}
// `n` of the points, evenly picked, keeping both ends
function thin(pts, n) {
  if (pts.length <= n) return pts;
  if (n <= 1) return [pts[0]];
  const out = [];
  for (let i = 0; i < n; i++) out.push(pts[Math.round((i * (pts.length - 1)) / (n - 1))]);
  return out;
}

const EMPTY = () => ({ strokes: [], symmetry: 'none', size: '7' });

// Any input into a valid design (within LIMITS, on the grid, in the disc). Never throws.
export function normalizeDesign(raw) {
  try {
    const out = EMPTY();
    if (!raw || typeof raw !== 'object') return out;
    if (SYMMETRIES.includes(raw.symmetry)) out.symmetry = raw.symmetry;
    const size = String(raw.size ?? '');
    if (SIZE_KEYS.includes(size)) out.size = size;
    const strokes = Array.isArray(raw.strokes) ? raw.strokes : [];
    let total = 0;
    for (let i = 0; i < strokes.length && out.strokes.length < LIMITS.strokes; i++) {
      const s = strokes[i];
      if (!s || typeof s !== 'object' || !Array.isArray(s.points)) continue;
      let pts = [];
      const src = s.points.length > 4096 ? thin(s.points, 4096) : s.points;
      for (const p of src) {
        const [x, y] = pointOf(p);
        if (Number.isFinite(x) && Number.isFinite(y)) pts.push(snap(x, y));
      }
      if (!pts.length) continue;
      pts = thin(pts, Math.min(LIMITS.points, LIMITS.total - total));
      if (!pts.length) break;
      total += pts.length;
      out.strokes.push({
        points: pts,
        colour: COLOUR_NAMES.includes(s.colour) ? s.colour : COLOUR_NAMES[1],
        kind: KINDS.includes(s.kind) ? s.kind : KINDS[0],
      });
      if (total >= LIMITS.total) break;
    }
    return out;
  } catch {
    return EMPTY();
  }
}

// A drawn line's dense points into a polyline (Ramer-Douglas-Peucker): nothing further than `tolerance`
// (of the disc's radius) from the line it had, and at most `maxPoints` (the tolerance grows until it fits).
export function simplifyStroke(points, tolerance = 0.01, maxPoints = LIMITS.points) {
  try {
    const pts = [];
    for (const p of Array.isArray(points) ? points : []) {
      const [x, y] = pointOf(p);
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y]);
    }
    if (pts.length <= 2) return pts;
    let tol = Math.max(1e-6, num(tolerance) || 0.01);
    for (let round = 0; round < 60; round++) {
      const keep = new Uint8Array(pts.length);
      keep[0] = keep[pts.length - 1] = 1;
      const stack = [[0, pts.length - 1]];
      while (stack.length) {
        const [a, b] = stack.pop();
        const [ax, ay] = pts[a], [bx, by] = pts[b];
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
        let far = -1, fd = tol;
        for (let i = a + 1; i < b; i++) {
          const [px, py] = pts[i];
          let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
          t = Math.max(0, Math.min(1, t));
          const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
          if (d > fd) { fd = d; far = i; }
        }
        if (far >= 0) {
          keep[far] = 1;
          stack.push([a, far], [far, b]);
        }
      }
      const out = pts.filter((_, i) => keep[i]);
      if (out.length <= maxPoints) return out;
      tol *= 1.5;
    }
    return thin(pts, maxPoints);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- the code in a link
// '1' (the version) then base64url of bytes: [symmetry | size << 4, strokes], then a stroke:
// [colour | kind << 3, points], then its points as bytes x + 127, y + 127 (0..254).
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64I = new Map([...B64].map((c, i) => [c, i]));
const VERSION = '1';
const MAX_CODE = 1 + Math.ceil(((2 + 2 * LIMITS.strokes + 2 * LIMITS.total) * 4) / 3);

export function encodeDesign(design) {
  const d = normalizeDesign(design);
  const bytes = [SYMMETRIES.indexOf(d.symmetry) | (SIZE_KEYS.indexOf(d.size) << 4), d.strokes.length];
  for (const s of d.strokes) {
    bytes.push(COLOUR_NAMES.indexOf(s.colour) | (KINDS.indexOf(s.kind) << 3), s.points.length);
    for (const [x, y] of s.points) bytes.push(Math.round(x * Q) + Q, Math.round(y * Q) + Q);
  }
  let str = VERSION;
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const k = Math.min(3, bytes.length - i);
    for (let j = 0; j <= k; j++) str += B64[(n >> (18 - 6 * j)) & 63];
  }
  return str;
}

// A code back into a design, or null if it is not one. Never throws.
export function decodeDesign(code) {
  try {
    if (typeof code !== 'string' || code.length < 3 || code.length > MAX_CODE || code[0] !== VERSION) return null;
    const bytes = [];
    let acc = 0, bits = 0;
    for (let i = 1; i < code.length; i++) {
      const v = B64I.get(code[i]);
      if (v === undefined) return null;
      acc = ((acc << 6) | v) & 0xffff;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((acc >> bits) & 255);
      }
    }
    if (bits >= 6) return null; // a stray character
    let i = 0;
    const next = () => (i < bytes.length ? bytes[i++] : -1);
    const head = next(), count = next();
    const sym = head & 15, size = head >> 4;
    if (head < 0 || sym >= SYMMETRIES.length || size >= SIZE_KEYS.length || count < 0 || count > LIMITS.strokes) return null;
    const strokes = [];
    let total = 0;
    for (let s = 0; s < count; s++) {
      const style = next(), n = next();
      if (style < 0 || n < 1 || n > LIMITS.points || (style & 7) >= COLOUR_NAMES.length || style >> 3 >= KINDS.length) return null;
      total += n;
      if (total > LIMITS.total) return null;
      const points = [];
      for (let k = 0; k < n; k++) {
        const x = next(), y = next();
        if (x < 0 || y < 0 || x > 2 * Q || y > 2 * Q) return null;
        points.push([(x - Q) / Q, (y - Q) / Q]);
      }
      strokes.push({ points, colour: COLOUR_NAMES[style & 7], kind: KINDS[style >> 3] });
    }
    if (i !== bytes.length) return null;
    return normalizeDesign({ strokes, symmetry: SYMMETRIES[sym], size: SIZE_KEYS[size] });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the stars
const copiesOf = (sym) => (sym === 'mirror' ? 2 : sym === 'rot4' ? 4 : sym === 'rot6' ? 6 : sym === 'rot8' ? 8 : 1);
function copy(points, sym, k) {
  if (sym === 'mirror') return k ? points.map(([x, y]) => [-x, y]) : points;
  const n = copiesOf(sym);
  if (n === 1 || k === 0) return points;
  const a = (2 * Math.PI * k) / n, ca = Math.cos(a), sa = Math.sin(a);
  return points.map(([x, y]) => [x * ca - y * sa, x * sa + y * ca]);
}
const lengthOf = (pts) => {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return l;
};
// `n` points evenly along a polyline by arc length (a closed one: not doubled where it closes)
function resample(pts, n) {
  const L = lengthOf(pts);
  if (L < 1e-9) return Array.from({ length: n }, () => pts[0].slice());
  const last = pts[pts.length - 1], closed = pts.length > 2 && Math.hypot(last[0] - pts[0][0], last[1] - pts[0][1]) < 1e-6;
  const out = [];
  let seg = 1, at = 0; // the segment we are on and the arc length at its start
  for (let i = 0; i < n; i++) {
    const s = n === 1 ? L / 2 : closed ? (L * i) / n : (L * i) / (n - 1);
    while (seg < pts.length - 1 && at + Math.hypot(pts[seg][0] - pts[seg - 1][0], pts[seg][1] - pts[seg - 1][1]) < s) {
      at += Math.hypot(pts[seg][0] - pts[seg - 1][0], pts[seg][1] - pts[seg - 1][1]);
      seg++;
    }
    const [ax, ay] = pts[seg - 1], [bx, by] = pts[seg], l = Math.hypot(bx - ax, by - ay);
    const t = l > 0 ? Math.max(0, Math.min(1, (s - at) / l)) : 0;
    out.push([ax + (bx - ax) * t, ay + (by - ay) * t]);
  }
  return out;
}

// A design's stars: [{ x, y, colour, kind, stroke (its index in the design) }] on the unit disc, the symmetry unfolded, spread evenly along
// each stroke by arc length; at most maxStars (every stroke has at least one, every copy of it as many).
// The same design always gives the same stars.
export function designStars(design, { maxStars = MAX_STARS } = {}) {
  const d = normalizeDesign(design), copies = copiesOf(d.symmetry), strokes = d.strokes;
  if (!strokes.length) return [];
  const budget = Math.max(strokes.length, Math.floor((Number(maxStars) || MAX_STARS) / copies));
  const lens = strokes.map((s) => lengthOf(s.points));
  // what each stroke would like (one star per SPACING), then, if that is too many, shares of the budget by
  // length (one each first, the rest by largest remainder)
  const want = lens.map((l) => 1 + Math.floor(l / SPACING));
  let counts = want;
  if (want.reduce((a, b) => a + b, 0) > budget) {
    const L = lens.reduce((a, b) => a + b, 0), spare = budget - strokes.length;
    const share = lens.map((l) => (L > 0 ? (spare * l) / L : 0));
    counts = share.map((x) => 1 + Math.floor(x));
    let left = budget - counts.reduce((a, b) => a + b, 0);
    const order = share.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (let j = 0; left > 0 && j < order.length; j++, left--) counts[order[j][1]]++;
  }
  const out = [];
  strokes.forEach((s, i) => {
    const base = resample(s.points, counts[i]);
    for (let k = 0; k < copies; k++) for (const [x, y] of copy(base, d.symmetry, k)) out.push({ x, y, colour: s.colour, kind: s.kind, stroke: i });
  });
  return out;
}

// ---------------------------------------------------------------- firing one
// A design as a shell for planFireworks: from the mortar `at` ([x, z] or [x, y, z]), bursting at `burst`
// show seconds (default: launched at 0). Face it towards the one who fires it with planFireworks' eye.
export function doodleShell(design, { at = [0, 0], burst = null, maxStars = MAX_STARS } = {}) {
  const d = normalizeDesign(design), { R, h } = SIZES[d.size];
  return { type: 'doodle', at, h, size: R, burst: burst ?? flightTime(h), stars: designStars(d, { maxStars }) };
}

// A design fired from `at` by someone at `eye` ([x, y, z]): the plan (planFireworks, show time 0 = launch
// unless `burst` is given), and when (show seconds), where ([x, y, z]) and how big (radius, m) it bursts;
// stars: [first, count] its drawing's stars in plan.data. The same inputs give the same plan, bit for bit.
export function planDoodle(design, { at = [0, 0], eye = null, seed = 1, wind = [2, 0.5], burst = null, lod = 1, maxStars = MAX_STARS } = {}) {
  const shell = doodleShell(design, { at, burst, maxStars });
  const plan = planFireworks({ shells: [shell], seed, wind, eye, lod });
  // the rising shell is the plan's first record: it goes from the mortar to the burst point
  const d = plan.data, point = [d[0] + d[4], d[1] + d[5], d[2] + d[6]];
  return { plan, burst: shell.burst, launch: shell.burst - flightTime(shell.h), point, radius: shell.size, stars: [1, shell.stars.length] };
}
