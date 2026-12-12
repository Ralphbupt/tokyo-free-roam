// The players' avatars: the cast, as geometry built from code (no model files). Every avatar is a cartoon
// mascot, never a person (the project's no-people rule): a shiba, a lucky cat, a daruma, a child-sized
// mascot whose whole head is a fox mask, the old paper lantern, and a plain blob for far away.
//
// Each model is built standing on y = 0, facing -z (the game's yaw 0 = north = -z), in metres, out of
// rounded primitives merged into one geometry per model. Every vertex carries:
//   aColor  its paint (0..1, the same convention as the city's flat colours)
//   aGlow   the light it gives off (shown mostly at night)
//   aAv     x: the part it moves with (avatars.js poses parts rigidly about their pivots), y: how much the
//           player's colour replaces the paint (0..1), z: the model's index in CAST, w: how much the player's
//           colour glows there at night
// Parts and pivots are listed per model; avatars.js animates them procedurally (no skeletons).
import * as THREE from 'three';

const hex = (h) => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp1 = (v) => Math.max(-1, Math.min(1, v));
const sstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const M = (t = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) =>
  new THREE.Matrix4().compose(new THREE.Vector3(...t), new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0], r[1], r[2], 'YXZ')), new THREE.Vector3(...(typeof s === 'number' ? [s, s, s] : s)));

// ---------------------------------------------------------------- the builder
class Builder {
  constructor(type) {
    this.type = type;
    this.pos = [];
    this.nor = [];
    this.col = [];
    this.glw = [];
    this.av = [];
    this.idx = [];
  }
  // geo: a three.js primitive (indexed). o.color / o.accent / o.glow may be functions of the model-space
  // position and normal (after o.m is applied): (x, y, z, nx, ny, nz) -> value
  add(geo, o = {}) {
    if (!geo.index) geo = toIndexed(geo);
    if (o.m) geo.applyMatrix4(o.m);
    const p = geo.attributes.position, n = geo.attributes.normal, base = this.pos.length / 3;
    const { part = 0, color = [1, 1, 1], glow = [0, 0, 0], accent = 0, accentGlow = 0 } = o;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), nx = n.getX(i), ny = n.getY(i), nz = n.getZ(i);
      this.pos.push(x, y, z);
      this.nor.push(nx, ny, nz);
      this.col.push(...(typeof color === 'function' ? color(x, y, z, nx, ny, nz) : color));
      this.glw.push(...(typeof glow === 'function' ? glow(x, y, z, nx, ny, nz) : glow));
      const a = typeof accent === 'function' ? accent(x, y, z, nx, ny, nz) : accent;
      this.av.push(part, a, this.type, typeof accentGlow === 'function' ? accentGlow(x, y, z, nx, ny, nz) : accentGlow);
    }
    const ix = geo.index.array;
    for (let i = 0; i < ix.length; i++) this.idx.push(base + ix[i]);
    geo.dispose();
    return this;
  }
  get triangles() {
    return this.idx.length / 3;
  }
}
function toIndexed(g) {
  const n = g.attributes.position.count, ix = [];
  for (let i = 0; i < n; i++) ix.push(i);
  g.setIndex(ix);
  return g;
}

// primitives
const sphere = (r, w = 12, h = 9) => new THREE.SphereGeometry(r, w, h);
const capsule = (r, len, cap = 3, rad = 10) => new THREE.CapsuleGeometry(r, len, cap, rad);
const cone = (r, h, seg = 8) => new THREE.ConeGeometry(r, h, seg, 2);
const torus = (r, tube, rs = 6, ts = 14, arc = Math.PI * 2) => new THREE.TorusGeometry(r, tube, rs, ts, arc);
const lathe = (pts, seg = 16) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);
const cyl = (r0, r1, h, seg = 12) => new THREE.CylinderGeometry(r0, r1, h, seg, 1);

// A painted mark lying on a curved surface: an ellipse (or a ring, r0 > 0) of half-widths rx, ry about (cx, cy)
// in the surface's own coordinates, turned by rot. map(u, v) -> [x, y, z, nx, ny, nz] puts a surface point.
function patch(map, { cx = 0, cy = 0, rx, ry, r0 = 0, rot = 0, rings = 2, segs = 18 }) {
  const pos = [], nor = [], idx = [];
  const cr = Math.cos(rot), sr = Math.sin(rot);
  const ringsFrom = r0 > 0 ? 0 : 1;
  if (!(r0 > 0)) {
    const q = map(cx, cy);
    pos.push(q[0], q[1], q[2]);
    nor.push(q[3], q[4], q[5]);
  }
  for (let i = ringsFrom; i <= rings; i++) {
    const rr = r0 > 0 ? r0 + (1 - r0) * (i / rings) : i / rings;
    for (let k = 0; k < segs; k++) {
      const a = (k / segs) * Math.PI * 2, x = Math.cos(a) * rx * rr, y = Math.sin(a) * ry * rr;
      const q = map(cx + x * cr - y * sr, cy + x * sr + y * cr);
      pos.push(q[0], q[1], q[2]);
      nor.push(q[3], q[4], q[5]);
    }
  }
  const ring = (i) => (r0 > 0 ? i * segs : 1 + (i - 1) * segs);
  if (!(r0 > 0)) for (let k = 0; k < segs; k++) idx.push(0, ring(1) + k, ring(1) + ((k + 1) % segs));
  for (let i = ringsFrom; i < rings; i++) {
    const a = ring(i === 0 && r0 > 0 ? 0 : i), b = ring(i + 1);
    for (let k = 0; k < segs; k++) {
      const k1 = (k + 1) % segs;
      idx.push(a + k, b + k, b + k1, a + k, b + k1, a + k1);
    }
  }
  // face the way the surface faces (outward): flip the winding if the first triangle points inward
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  const [i0, i1, i2] = idx.length > 3 && r0 > 0 ? [idx[0], idx[1], idx[2]] : [idx[0], idx[1], idx[2]];
  const P = (i) => new THREE.Vector3(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
  const fn = new THREE.Vector3().subVectors(P(i1), P(i0)).cross(new THREE.Vector3().subVectors(P(i2), P(i0)));
  if (fn.dot(new THREE.Vector3(nor[3 * i0], nor[3 * i0 + 1], nor[3 * i0 + 2])) < 0) for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
  g.setIndex(idx);
  return g;
}
// surface coordinates on an ellipsoid (centre c, radii R): u = angle to the right of straight ahead (-z),
// v = angle up; lift = how far off the surface (stacked marks get more)
const onEllipsoid = (c, R, lift = 0.003) => (u, v) => {
  const d = [Math.sin(u) * Math.cos(v), Math.sin(v), -Math.cos(u) * Math.cos(v)];
  const n = new THREE.Vector3(d[0] / R[0], d[1] / R[1], d[2] / R[2]).normalize();
  return [c[0] + R[0] * d[0] + n.x * lift, c[1] + R[1] * d[1] + n.y * lift, c[2] + R[2] * d[2] + n.z * lift, n.x, n.y, n.z];
};

// palette
const BLACK = hex(0x1d1715), WHITE = hex(0xf6f1e6), CREAM = hex(0xf3e2c2), PINK = hex(0xf2a0a8), GOLD = hex(0xe2b04a);
const RED = hex(0xd23a2a), INK = hex(0x2a2320);

// eyes: a dark bead with a glint, as one part (blinks by scaling)
function eye(b, part, at, r, { glint = true, colour = BLACK } = {}) {
  b.add(sphere(r, 10, 7), { part, color: colour, m: M(at, [0, 0, 0], [1, 1.15, 0.6]) });
  if (glint) b.add(sphere(r * 0.32, 6, 4), { part, color: [1, 1, 1], glow: [0.25, 0.25, 0.25], m: M([at[0] + r * 0.3, at[1] + r * 0.4, at[2] - r * 0.5]) });
}

// ---------------------------------------------------------------- 柴犬 shiba
// A chibi shiba: big round head with the white "urajiro" cheeks and the cream dots over the eyes, pointed
// ears, a short body, four stubby legs with white socks, the curled tail over the back, a bandana in the
// player's colour. ~0.75 m to the ear tips (larger than life, so it reads down the street).
const SHIBA_TAN = hex(0xc46c2c), SHIBA_DARK = hex(0x9e4f1d);
function shiba(type) {
  const b = new Builder(type);
  const P = { body: 0, head: 1, tail: 2, fl: 3, fr: 4, bl: 5, br: 6, eyes: 7, scarf: 8, ears: 9 };
  // body: tan above, white belly and chest
  const coat = (x, y, z, nx, ny, nz) => {
    const belly = sstep(-0.3, -0.65, ny) + sstep(-0.16, -0.24, z) * sstep(0.34, 0.28, y);
    return mix(mix(SHIBA_TAN, SHIBA_DARK, sstep(0.3, 0.9, ny) * 0.35), WHITE, Math.min(1, belly));
  };
  b.add(capsule(0.155, 0.26, 4, 12), { part: P.body, color: coat, m: M([0, 0.36, 0.02], [Math.PI / 2, 0, 0], [1, 1, 0.95]) });
  // head: centre (0, 0.6, -0.27)
  const hc = [0, 0.6, -0.27];
  const face = (x, y, z, nx, ny, nz) => {
    // white cheeks and throat, below the eyes, at the front
    const cheek = sstep(0.585, 0.55, y) * sstep(-0.36, -0.42, z) + sstep(0.56, 0.5, y) * sstep(0.0, -0.2, nz);
    return mix(SHIBA_TAN, WHITE, Math.min(1, cheek));
  };
  b.add(sphere(0.2, 16, 12), { part: P.head, color: face, m: M(hc, [0, 0, 0], [1.08, 0.94, 1]) });
  b.add(sphere(0.095, 12, 8), { part: P.head, color: WHITE, m: M([0, 0.535, -0.45], [0, 0, 0], [1.05, 0.78, 1.0]) }); // muzzle
  b.add(sphere(0.03, 8, 6), { part: P.head, color: BLACK, m: M([0, 0.565, -0.54], [0, 0, 0], [1.25, 0.9, 0.9]) }); // nose
  b.add(torus(0.022, 0.006, 4, 8, Math.PI), { part: P.head, color: INK, m: M([-0.022, 0.515, -0.539], [0, 0, Math.PI]) }); // the "w" mouth
  b.add(torus(0.022, 0.006, 4, 8, Math.PI), { part: P.head, color: INK, m: M([0.022, 0.515, -0.539], [0, 0, Math.PI]) });
  b.add(sphere(0.024, 8, 6), { part: P.head, color: CREAM, m: M([-0.075, 0.685, -0.43], [0, 0, 0], [1.3, 0.8, 0.6]) }); // 麻呂眉
  b.add(sphere(0.024, 8, 6), { part: P.head, color: CREAM, m: M([0.075, 0.685, -0.43], [0, 0, 0], [1.3, 0.8, 0.6]) });
  b.add(sphere(0.04, 8, 6), { part: P.head, color: PINK, m: M([-0.13, 0.565, -0.418], [0, 0, 0], [1, 0.6, 0.4]) }); // blush
  b.add(sphere(0.04, 8, 6), { part: P.head, color: PINK, m: M([0.13, 0.565, -0.418], [0, 0, 0], [1, 0.6, 0.4]) });
  eye(b, P.eyes, [-0.075, 0.625, -0.445], 0.03);
  eye(b, P.eyes, [0.075, 0.625, -0.445], 0.03);
  // ears (their own part, so they can perk and fold)
  for (const s of [-1, 1]) {
    b.add(cone(0.075, 0.16, 8), { part: P.ears, color: SHIBA_TAN, m: M([s * 0.11, 0.78, -0.25], [0.1, 0, -s * 0.32], [1, 1, 0.55]) });
    b.add(cone(0.045, 0.1, 6), { part: P.ears, color: CREAM, m: M([s * 0.105, 0.765, -0.282], [0.1, 0, -s * 0.32], [1, 1, 0.3]) });
  }
  // legs: hips at y 0.3; white socks
  for (const [part, x, z] of [[P.fl, -0.09, -0.15], [P.fr, 0.09, -0.15], [P.bl, -0.09, 0.17], [P.br, 0.09, 0.17]]) {
    b.add(capsule(0.052, 0.2, 3, 8), { part, color: SHIBA_TAN, m: M([x, 0.17, z]) });
    b.add(cyl(0.056, 0.058, 0.07, 8), { part, color: WHITE, m: M([x, 0.08, z]) }); // white socks
    b.add(sphere(0.06, 10, 6), { part, color: WHITE, m: M([x, 0.04, z - 0.015], [0, 0, 0], [1, 0.7, 1.2]) });
  }
  // the curled tail, standing up over the rump: a ring, tan outside and white inside
  const tc = [0, 0.56, 0.25];
  b.add(torus(0.075, 0.045, 7, 14, Math.PI * 1.65), {
    part: P.tail,
    color: (x, y, z, nx, ny, nz) => mix(SHIBA_TAN, WHITE, sstep(0.1, -0.6, nx * 0 + ((x - tc[0]) * nx + (y - tc[1]) * ny + (z - tc[2]) * nz) / 0.08)),
    m: M(tc, [0, Math.PI / 2, 0.6]),
  });
  // the bandana in the player's colour: a band round the neck and a triangle on the chest
  b.add(torus(0.135, 0.032, 6, 16), { part: P.scarf, color: RED, accent: 1, accentGlow: 0.25, m: M([0, 0.47, -0.2], [Math.PI / 2 - 0.45, 0, 0], [1, 1, 0.9]) });
  b.add(cone(0.09, 0.15, 3), { part: P.scarf, color: RED, accent: 1, accentGlow: 0.25, m: M([0, 0.37, -0.31], [Math.PI - 0.55, 0, 0], [1, 1, 0.35]) });
  return {
    builder: b,
    parts: P,
    pivots: { body: [0, 0.36, 0], head: [0, 0.5, -0.2], tail: [0, 0.48, 0.23], fl: [-0.09, 0.3, -0.15], fr: [0.09, 0.3, -0.15], bl: [-0.09, 0.3, 0.17], br: [0.09, 0.3, 0.17], eyes: [0, 0.625, -0.445], scarf: [0, 0.45, -0.2], ears: [0, 0.74, -0.25] },
  };
}

// ---------------------------------------------------------------- 招き猫 lucky cat
// A waddling maneki-neko: white, calico patches, a collar and bell, the left paw raised to beckon, a gold
// koban held to the tummy. ~0.95 m to the ear tips.
const CAL_ORANGE = hex(0xd9701f), CAL_BLACK = hex(0x2b2422);
function calico(x, y, z) {
  // a few fixed patches on the head and the back
  const spots = [[0.12, 0.78, -0.05, 0.11, CAL_ORANGE], [-0.15, 0.76, 0.06, 0.09, CAL_BLACK], [0.0, 0.42, 0.2, 0.13, CAL_ORANGE], [-0.17, 0.28, 0.1, 0.08, CAL_BLACK], [0.2, 0.2, 0.05, 0.07, CAL_ORANGE]];
  for (const [sx, sy, sz, r, c] of spots) if ((x - sx) ** 2 + (y - sy) ** 2 + (z - sz) ** 2 < r * r) return c;
  return WHITE;
}
function cat(type) {
  const b = new Builder(type);
  const P = { body: 0, head: 1, paw: 2, arm: 3, fl: 4, fr: 5, tail: 6, eyes: 7, ears: 8 };
  b.add(lathe([[0.0, 0.05], [0.16, 0.055], [0.22, 0.12], [0.235, 0.22], [0.215, 0.33], [0.17, 0.43], [0.12, 0.48], [0.0, 0.5]], 18), { part: P.body, color: (x, y, z) => calico(x, y, z) });
  // the head: wide and round, centre (0, 0.68, 0)
  const hc = [0, 0.68, -0.01];
  b.add(sphere(0.22, 18, 12), { part: P.head, color: (x, y, z) => calico(x, y, z), m: M(hc, [0, 0, 0], [1.16, 0.9, 1]) });
  b.add(sphere(0.07, 10, 7), { part: P.head, color: WHITE, m: M([0, 0.625, -0.19], [0, 0, 0], [1.4, 0.8, 0.8]) }); // muzzle
  b.add(sphere(0.022, 8, 6), { part: P.head, color: PINK, m: M([0, 0.655, -0.245], [0, 0, 0], [1.3, 0.8, 0.8]) }); // nose
  for (const s of [-1, 1]) {
    b.add(sphere(0.045, 8, 6), { part: P.head, color: PINK, m: M([s * 0.15, 0.625, -0.172], [0, s * 0.5, 0], [1, 0.6, 0.35]) }); // blush
    // whiskers: thin dark bars
    for (const k of [-1, 1]) b.add(cyl(0.004, 0.004, 0.12, 4), { part: P.head, color: INK, m: M([s * 0.17, 0.63 + k * 0.016, -0.16], [0, 0, Math.PI / 2 + s * k * 0.12]) });
  }
  // happy closed eyes: two arcs, curved up (^ ^)
  for (const s of [-1, 1]) b.add(torus(0.035, 0.011, 4, 10, Math.PI), { part: P.eyes, color: BLACK, m: M([s * 0.085, 0.685, -0.222], [-0.3, s * 0.35, 0]) });
  for (const s of [-1, 1]) {
    b.add(cone(0.08, 0.14, 8), { part: P.ears, color: (x, y, z) => calico(x, y, z), m: M([s * 0.14, 0.86, 0.0], [0, 0, -s * 0.28], [1, 1, 0.65]) });
    b.add(cone(0.05, 0.09, 6), { part: P.ears, color: PINK, m: M([s * 0.137, 0.85, -0.035], [0, 0, -s * 0.28], [1, 1, 0.3]) });
  }
  // collar (the player's colour) and a gold bell that glows a little at night
  b.add(torus(0.155, 0.03, 6, 18), { part: P.body, color: RED, accent: 1, accentGlow: 0.3, m: M([0, 0.46, 0], [Math.PI / 2 - 0.12, 0, 0]) });
  b.add(sphere(0.045, 10, 7), { part: P.body, color: GOLD, glow: [0.35, 0.25, 0.08], m: M([0, 0.405, -0.17]) });
  b.add(torus(0.045, 0.006, 3, 10), { part: P.body, color: hex(0x8a6420), m: M([0, 0.405, -0.17], [Math.PI / 2, 0, 0]) });
  // the raised (beckoning) left paw: a short arm from the shoulder, up
  b.add(capsule(0.055, 0.15, 3, 8), { part: P.paw, color: WHITE, m: M([-0.2, 0.47, -0.06], [0, 0, 0.25]) });
  b.add(sphere(0.07, 10, 7), { part: P.paw, color: WHITE, m: M([-0.225, 0.57, -0.075]) });
  b.add(sphere(0.026, 6, 4), { part: P.paw, color: PINK, m: M([-0.225, 0.565, -0.14], [0, 0, 0], [1, 1, 0.4]) });
  // the other arm, holding a koban to the tummy
  b.add(capsule(0.055, 0.12, 3, 8), { part: P.arm, color: WHITE, m: M([0.17, 0.33, -0.12], [-0.9, 0, -0.5]) });
  b.add(sphere(0.12, 12, 8), { part: P.arm, color: GOLD, glow: [0.15, 0.1, 0.02], m: M([0.06, 0.27, -0.215], [0.15, 0, 0.05], [0.65, 1.0, 0.16]) }); // the koban
  b.add(sphere(0.062, 10, 7), { part: P.arm, color: WHITE, m: M([0.12, 0.28, -0.24]) });
  // feet
  for (const [part, x] of [[P.fl, -0.1], [P.fr, 0.1]]) {
    b.add(capsule(0.05, 0.05, 2, 8), { part, color: WHITE, m: M([x, 0.11, -0.02]) });
    b.add(sphere(0.065, 10, 6), { part, color: WHITE, m: M([x, 0.04, -0.06], [0, 0, 0], [1, 0.62, 1.3]) });
  }
  // tail: up behind, with a bend
  b.add(capsule(0.038, 0.22, 3, 8), { part: P.tail, color: (x, y, z) => mix(WHITE, CAL_BLACK, sstep(0.36, 0.42, y)), m: M([0.02, 0.26, 0.24], [0.6, 0, 0.1]) });
  b.add(sphere(0.042, 8, 6), { part: P.tail, color: CAL_BLACK, m: M([0.03, 0.37, 0.31]) });
  return {
    builder: b,
    parts: P,
    pivots: { body: [0, 0.05, 0], head: [0, 0.5, 0], paw: [-0.19, 0.44, -0.06], arm: [0.17, 0.42, -0.06], fl: [-0.1, 0.16, -0.02], fr: [0.1, 0.16, -0.02], tail: [0.02, 0.16, 0.2], eyes: [0, 0.69, -0.2], ears: [0, 0.84, 0] },
  };
}

// ---------------------------------------------------------------- だるま daruma
// A daruma in the player's colour, a white face with a gold rim, crane eyebrows and a turtle beard, one eye
// painted in (the wish half made) and one still blank, a gold crest on the belly. No legs: it rocks and
// rolls along. ~0.85 m tall.
function daruma(type) {
  const b = new Builder(type);
  const P = { body: 0, eyes: 1 };
  const R = 0.36; // radius of the round bottom; above its middle the body narrows to the head
  const radius = (y) => {
    const a = Math.asin(clamp1((y - R) / (y < R ? R : 0.46)));
    return y < R ? R * Math.cos(a) : R * Math.cos(a) * (1 - 0.14 * Math.sin(a));
  };
  const prof = [];
  for (let i = 0; i <= 22; i++) {
    const a = -Math.PI / 2 + (i / 22) * Math.PI;
    prof.push(a < 0 ? [R * Math.cos(a), R + R * Math.sin(a)] : [R * Math.cos(a) * (1 - 0.14 * Math.sin(a)), R + 0.46 * Math.sin(a)]);
  }
  prof[0][0] = 0;
  prof[prof.length - 1][0] = 0;
  b.add(lathe(prof, 28), { part: P.body, color: RED, accent: 1, accentGlow: 0.14 });
  // marks on the body: u = metres across (round the body), v = height
  const on = (lift) => (u, v) => {
    const r = radius(v), a = u / r, x = Math.sin(a) * r, z = -Math.cos(a) * r;
    const n = new THREE.Vector3(x, (v - R) * 0.55, z).normalize();
    return [x + n.x * lift, v + n.y * lift, z + n.z * lift, n.x, n.y, n.z];
  };
  b.add(patch(on(0.006), { cx: 0, cy: 0.535, rx: 0.235, ry: 0.19, r0: 0.84, rings: 2, segs: 36 }), { part: P.body, color: GOLD, glow: [0.06, 0.04, 0.01] });
  b.add(patch(on(0.004), { cx: 0, cy: 0.535, rx: 0.205, ry: 0.165, rings: 3, segs: 36 }), { part: P.body, color: WHITE });
  // crane eyebrows (sweeping up and out) and the turtle beard (two curls under the nose)
  for (const s of [-1, 1]) {
    b.add(patch(on(0.008), { cx: s * 0.088, cy: 0.62, rx: 0.07, ry: 0.016, rot: s * 0.38 }), { part: P.body, color: INK });
    b.add(patch(on(0.008), { cx: s * 0.055, cy: 0.45, rx: 0.06, ry: 0.017, rot: -s * 0.45 }), { part: P.body, color: INK });
    b.add(patch(on(0.008), { cx: s * 0.105, cy: 0.42, rx: 0.035, ry: 0.014, rot: s * 0.5 }), { part: P.body, color: INK });
  }
  b.add(patch(on(0.008), { cx: 0, cy: 0.5, rx: 0.02, ry: 0.016 }), { part: P.body, color: hex(0xe8a088) }); // nose
  // eyes: white discs, the right one painted in (blinks squash them)
  for (const s of [-1, 1]) {
    b.add(patch(on(0.009), { cx: s * 0.08, cy: 0.55, rx: 0.052, ry: 0.05, segs: 20 }), { part: P.eyes, color: [1, 1, 1] });
    b.add(patch(on(0.0095), { cx: s * 0.08, cy: 0.55, rx: 0.056, ry: 0.054, r0: 0.9, rings: 1, segs: 20 }), { part: P.eyes, color: INK });
    if (s > 0) b.add(patch(on(0.011), { cx: s * 0.08, cy: 0.55, rx: 0.034, ry: 0.033, segs: 16 }), { part: P.eyes, color: BLACK });
  }
  // the belly's crest: a gold ring round a gold dot
  b.add(patch(on(0.004), { cx: 0, cy: 0.215, rx: 0.1, ry: 0.09, r0: 0.72, rings: 1, segs: 28 }), { part: P.body, color: GOLD, glow: [0.05, 0.035, 0.01] });
  b.add(patch(on(0.004), { cx: 0, cy: 0.215, rx: 0.04, ry: 0.036, segs: 14 }), { part: P.body, color: GOLD, glow: [0.05, 0.035, 0.01] });
  // a gold knot on the top
  b.add(sphere(0.05, 10, 6), { part: P.body, color: GOLD, glow: [0.1, 0.07, 0.02], m: M([0, 0.815, 0], [0, 0, 0], [1, 0.5, 1]) });
  return { builder: b, parts: P, pivots: { body: [0, R, 0], eyes: [0, 0.55, -0.3] } };
}

// ---------------------------------------------------------------- 狐面の子 a fox-mask mascot
// Two heads tall, the head is the fox mask itself (white, red markings, a little muzzle, ears up), under
// a hood; a happi coat in the player's colour with a white collar band, an obi, mitten hands, stubby
// legs, and a fox tail. No face but the mask. ~1.1 m.
const MASK = hex(0xfbf6ec), HOOD = hex(0x2f3550), TAIL = hex(0xe58a3a);
function fox(type) {
  const b = new Builder(type);
  const P = { body: 0, head: 1, la: 2, ra: 3, ll: 4, rl: 5, tail: 6, eyes: 7 };
  // coat: a short bell, the player's colour, white hem
  const coat = lathe([[0.0, 0.2], [0.21, 0.2], [0.22, 0.24], [0.219, 0.255], [0.217, 0.262], [0.2, 0.36], [0.16, 0.5], [0.12, 0.58], [0.0, 0.6]], 16);
  b.add(coat, { part: P.body, color: (x, y) => (y < 0.258 ? WHITE : RED), accent: (x, y) => (y < 0.258 ? 0 : 1), accentGlow: (x, y) => (y < 0.258 ? 0 : 0.05) });
  b.add(cyl(0.205, 0.205, 0.06, 16), { part: P.body, color: INK, m: M([0, 0.4, 0]) }); // obi
  b.add(torus(0.13, 0.025, 5, 14), { part: P.body, color: WHITE, m: M([0, 0.565, 0], [Math.PI / 2, 0, 0]) }); // collar band
  // head: a hood, and the mask over its front
  const hc = [0, 0.86, 0];
  b.add(sphere(0.29, 18, 12), { part: P.head, color: HOOD, m: M(hc, [0, 0, 0], [1.02, 0.96, 1]) });
  // the mask: the front of a shell a little larger than the hood (the hood shows round its edge)
  const MR = [0.306, 0.288, 0.3];
  b.add(new THREE.SphereGeometry(0.3, 18, 12, Math.PI + 0.3, Math.PI - 0.6, 0.42, 1.95), { part: P.head, color: MASK, m: M(hc, [0, 0, 0], [1.02, 0.96, 1]) });
  const mk = (lift) => onEllipsoid(hc, MR, lift);
  // red marks: flames over the eyes, a jewel on the brow, whisker stripes on the cheeks
  for (const s of [-1, 1]) {
    b.add(patch(mk(0.004), { cx: s * 0.3, cy: 0.5, rx: 0.17, ry: 0.045, rot: -s * 0.55 }), { part: P.head, color: RED });
    for (const k of [0, 1]) b.add(patch(mk(0.004), { cx: s * 0.62, cy: -0.05 - k * 0.11, rx: 0.17, ry: 0.025, rot: s * (0.12 + k * 0.1) }), { part: P.head, color: RED });
  }
  b.add(patch(mk(0.004), { cx: 0, cy: 0.66, rx: 0.06, ry: 0.09 }), { part: P.head, color: RED });
  b.add(cone(0.085, 0.2, 10), { part: P.head, color: MASK, m: M([0, 0.81, -0.3], [-Math.PI / 2 + 0.12, 0, 0], [1, 1, 0.75]) }); // muzzle
  b.add(sphere(0.026, 8, 6), { part: P.head, color: BLACK, m: M([0, 0.795, -0.395]) }); // nose tip
  // mask ears, up above the hood, red inside
  for (const s of [-1, 1]) {
    b.add(cone(0.085, 0.22, 8), { part: P.head, color: MASK, m: M([s * 0.15, 1.15, -0.07], [-0.1, 0, -s * 0.25], [1, 1, 0.6]) });
    b.add(cone(0.05, 0.14, 6), { part: P.head, color: RED, m: M([s * 0.148, 1.135, -0.11], [-0.1, 0, -s * 0.25], [1, 1, 0.3]) });
  }
  // the mask's eyes: slanted slits, dark, lined in red (these blink)
  for (const s of [-1, 1]) {
    b.add(patch(mk(0.006), { cx: s * 0.33, cy: 0.17, rx: 0.21, ry: 0.07, rot: s * 0.42 }), { part: P.eyes, color: RED });
    b.add(patch(mk(0.008), { cx: s * 0.33, cy: 0.17, rx: 0.175, ry: 0.045, rot: s * 0.42 }), { part: P.eyes, color: BLACK });
  }
  // arms: sleeves in the coat's colour, white mittens
  for (const [part, s] of [[P.la, -1], [P.ra, 1]]) {
    b.add(capsule(0.06, 0.16, 3, 8), { part, color: RED, accent: 1, m: M([s * 0.2, 0.44, 0], [0, 0, s * 0.35]) });
    b.add(sphere(0.07, 10, 7), { part, color: WHITE, m: M([s * 0.245, 0.33, 0]) });
  }
  // legs: short, dark, with white tabi feet
  for (const [part, s] of [[P.ll, -1], [P.rl, 1]]) {
    b.add(capsule(0.06, 0.1, 3, 8), { part, color: INK, m: M([s * 0.09, 0.15, 0]) });
    b.add(sphere(0.07, 10, 6), { part, color: WHITE, m: M([s * 0.09, 0.045, -0.025], [0, 0, 0], [1, 0.65, 1.35]) });
  }
  // the fox tail: a fat tapered plume with a white tip, out from under the coat
  const tailPts = [[0.0, 0.0], [0.07, 0.03], [0.1, 0.12], [0.095, 0.22], [0.07, 0.3], [0.0, 0.35]];
  b.add(lathe(tailPts, 12), { part: P.tail, color: (x, y) => mix(TAIL, WHITE, sstep(0.385, 0.41, y)), m: M([0, 0.26, 0.17], [1.05, 0, 0]) });
  return {
    builder: b,
    parts: P,
    pivots: { body: [0, 0.2, 0], head: [0, 0.6, 0], la: [-0.16, 0.52, 0], ra: [0.16, 0.52, 0], ll: [-0.09, 0.22, 0], rl: [0.09, 0.22, 0], tail: [0, 0.27, 0.17], eyes: [0, 0.91, -0.27] },
  };
}

// ---------------------------------------------------------------- 提灯 the lantern
// The paper lantern the game had before: a barrel of washi over bamboo ribs, glowing in the player's
// colour, black caps, floating at head height.
function lantern(type) {
  const b = new Builder(type);
  const P = { body: 0 };
  const pts = [];
  const N = 22;
  for (let i = 0; i <= N; i++) {
    const v = i / N;
    pts.push([0.11 + 0.08 * Math.sin(v * Math.PI), v * 0.44 - 0.22]);
  }
  const s = 1.6, y0 = 1.9;
  const paper = (x, y) => {
    const v = (y - y0) / s / 0.44 + 0.5, rib = 0.5 + 0.5 * Math.cos(v * Math.PI * 2 * 11);
    const l = (0.6 + 0.4 * Math.sin(v * Math.PI)) * (1 - 0.25 * rib ** 6);
    return [l, l, l];
  };
  b.add(lathe(pts, 20), { part: P.body, color: (x, y) => mix([1, 0.93, 0.8], [1, 0.93, 0.8], 0).map((c, i) => c * paper(x, y)[i]), accent: 0.45, glow: (x, y) => paper(x, y).map((c) => c * 0.55), accentGlow: 0.45, m: M([0, y0, 0], [0, 0, 0], s) });
  b.add(cyl(0.09, 0.11, 0.035, 16), { part: P.body, color: INK, m: M([0, y0 + 0.23 * s, 0], [0, 0, 0], s) });
  b.add(cyl(0.09, 0.11, 0.035, 16), { part: P.body, color: INK, m: M([0, y0 - 0.23 * s, 0], [Math.PI, 0, 0], s) });
  b.add(cyl(0.006, 0.006, 0.22, 4), { part: P.body, color: INK, m: M([0, y0 + 0.35 * s, 0], [0, 0, 0], s) });
  return { builder: b, parts: P, pivots: { body: [0, y0, 0] } };
}

// ---------------------------------------------------------------- the far blob
function blob(type) {
  const b = new Builder(type);
  b.add(capsule(0.28, 0.3, 4, 10), { part: 0, color: [1, 1, 1], accent: 0.8, accentGlow: 0.5, m: M([0, 0.45, 0]) });
  return { builder: b, parts: { body: 0 }, pivots: { body: [0, 0, 0] } };
}

// ---------------------------------------------------------------- the cast
// key, builder, and how each is framed and carried (the camera's aim height and arm, the name's height,
// where it stands on the sword, the shadow's radius)
export const CAST = [
  { key: 'shiba', build: shiba, height: 0.8, aim: 1.05, arm: 0.78, shadow: 0.42, glow: 1.4 },
  { key: 'cat', build: cat, height: 0.95, aim: 1.15, arm: 0.82, shadow: 0.36, glow: 1.3 },
  { key: 'daruma', build: daruma, height: 0.86, aim: 1.1, arm: 0.82, shadow: 0.4, glow: 1.3 },
  { key: 'fox', build: fox, height: 1.22, aim: 1.4, arm: 0.9, shadow: 0.36, glow: 1.4 },
  { key: 'lantern', build: lantern, height: 2.3, aim: 1.95, arm: 1, shadow: 0, glow: 0 },
  { key: 'blob', build: blob, height: 1, aim: 1.5, arm: 1, shadow: 0, glow: 0 },
];
export const PICKABLE = ['shiba', 'cat', 'daruma', 'fox', 'lantern']; // in this order in the pickers (index = the wire's `av`)
export const BLOB = CAST.findIndex((c) => c.key === 'blob');

// All models merged into one geometry (avatars.js draws every player in one call and lets each instance
// keep only its own model's triangles). Returns { geometry, models: [{ key, parts, pivots, triangles }] }
export function buildCast() {
  const pos = [], nor = [], col = [], glw = [], av = [], idx = [];
  const models = CAST.map((c, type) => {
    const m = c.build(type), b = m.builder, base = pos.length / 3;
    pos.push(...b.pos);
    nor.push(...b.nor);
    col.push(...b.col);
    glw.push(...b.glw);
    av.push(...b.av);
    for (const i of b.idx) idx.push(base + i);
    return { ...c, parts: m.parts, pivots: m.pivots, triangles: b.triangles, type };
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aGlow', new THREE.Float32BufferAttribute(glw, 3));
  g.setAttribute('aAv', new THREE.Float32BufferAttribute(av, 4));
  g.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  return { geometry: g, models };
}

// (the builder and its pieces, for other code-built models: src/mecha.js)
export { Builder, M, hex, mix, sstep, sphere, capsule, cone, torus, lathe, cyl, patch, onEllipsoid };
