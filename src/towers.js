// Tokyo Tower and Tokyo Skytree, built from their real dimensions in code.
//
// The survey gives both as one extruded outline (tools/towers.mjs takes those out of the city file and
// leaves a `towers` list of where they stand). Here each is put together member by member: Tokyo Tower's
// four curved lattice legs, braced faces, arches, decks and antenna; Skytree's diagonal tube lattice that
// turns from a triangle at the ground into a circle at 320 m, its core, decks and gain tower.
//
// buildTower(id, { detail }) returns a THREE.Group at true scale, base at y = 0, centred on the tower,
// in the tower's own axes (turn it with the city file's yaw). detail 'near' is the full structure, merged
// into one geometry; 'far' is a few hundred triangles with the same outline and colours, for skylines.
// It uses nothing from the scene, so other modules (and the Blender export) can call it on their own.
//
// Colour and night light are per vertex: aColor is the paint; aGlow is the light the structure gives off
// at night (floodlights, lit windows), added in through the shared material's emissive term so that the
// day/night switch, haze and the bloom in post.js treat it like everything else in the city.

import * as THREE from 'three';
import { flatMaterial } from './shaders.js';

// ---------------------------------------------------------------- small maths
// A smooth curve through (x, y) points that never overshoots (monotone cubic, Fritsch-Carlson).
function curve(pts) {
  const n = pts.length, xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]);
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------- geometry builder
// Collects faces with a paint colour and a night glow each, and hands back one indexed BufferGeometry.
// `lightOf(normal, point)` scales the glow face by face (how floodlights catch a member depends on which
// way the face looks), so it is set per tower.
class Builder {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.col = [];
    this.glw = [];
    this.idx = [];
    this.colour = [1, 1, 1];
    this.glow = [0, 0, 0];
    this.lightOf = () => 1;
  }
  get triangles() {
    return this.idx.length / 3;
  }
  vertex(p, n) {
    const k = this.lightOf(n, p);
    this.pos.push(p[0], p[1], p[2]);
    this.nrm.push(n[0], n[1], n[2]);
    this.col.push(...this.colour);
    this.glw.push(this.glow[0] * k, this.glow[1] * k, this.glow[2] * k);
    return this.pos.length / 3 - 1;
  }
  // a flat four-sided face, corners anticlockwise seen from the side it faces
  quad(a, b, c, d) {
    const u = sub(b, a), v = sub(d, a), n = norm(cross(u, v));
    const i = this.vertex(a, n), j = this.vertex(b, n), k = this.vertex(c, n), l = this.vertex(d, n);
    this.idx.push(i, j, k, i, k, l);
  }
  tri(a, b, c) {
    const n = norm(cross(sub(b, a), sub(c, a)));
    const i = this.vertex(a, n), j = this.vertex(b, n), k = this.vertex(c, n);
    this.idx.push(i, j, k);
  }
  // A straight member of square section t from a to b (a steel angle or built-up lattice member seen at
  // a distance). No end caps: members always end inside a joint or another member.
  box(a, b, t, tw = t) {
    const ax = norm(sub(b, a));
    // one side of the section lies level, so horizontal girders show flat tops and faces
    let s = cross(ax, [0, 1, 0]);
    if (len(s) < 1e-3) s = [1, 0, 0];
    s = norm(s);
    const u = norm(cross(s, ax));
    const h = t / 2, w = tw / 2;
    const c = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => add(scale(s, x), scale(u, y)));
    for (let i = 0; i < 4; i++) {
      const p = c[i], q = c[(i + 1) % 4];
      this.quad(add(a, q), add(a, p), add(b, p), add(b, q));
    }
  }
  // A round tube of radius r from a to b with `sides` sides, smooth-shaded.
  tube(a, b, r, sides = 6, rb = r) {
    const ax = norm(sub(b, a));
    let s = cross(ax, [0, 1, 0]);
    if (len(s) < 1e-3) s = [1, 0, 0];
    s = norm(s);
    const u = norm(cross(s, ax));
    const ring = [];
    for (let i = 0; i < sides; i++) {
      const t = (i / sides) * Math.PI * 2;
      ring.push(add(scale(s, Math.cos(t)), scale(u, Math.sin(t))));
    }
    for (let i = 0; i < sides; i++) {
      const n0 = ring[i], n1 = ring[(i + 1) % sides];
      const i0 = this.vertex(add(a, scale(n0, r)), n0), i1 = this.vertex(add(a, scale(n1, r)), n1);
      const i2 = this.vertex(add(b, scale(n1, rb)), n1), i3 = this.vertex(add(b, scale(n0, rb)), n0);
      this.idx.push(i0, i2, i1, i0, i3, i2);
    }
  }
  // A solid of revolution: profile is [[radius, y], ...] from bottom to top, `seg` sides, smooth around.
  // paint(i) may set this.colour / this.glow for the band from profile point i to i + 1.
  lathe(profile, seg, paint = null, phase = 0) {
    for (let i = 0; i < profile.length - 1; i++) {
      if (paint) paint(i);
      const [r0, y0] = profile[i], [r1, y1] = profile[i + 1];
      if (r0 < 1e-4 && r1 < 1e-4) continue;
      // the slope of the band gives its normal's tilt
      const dr = r1 - r0, dy = y1 - y0, l = Math.hypot(dr, dy) || 1, ny = -dr / l, nh = dy / l;
      for (let k = 0; k < seg; k++) {
        const t0 = phase + (k / seg) * Math.PI * 2, t1 = phase + ((k + 1) / seg) * Math.PI * 2;
        const c0 = Math.cos(t0), s0 = Math.sin(t0), c1 = Math.cos(t1), s1 = Math.sin(t1);
        // anticlockwise seen from outside: angle grows from +x towards -z, i.e. clockwise from above
        const i0 = this.vertex([r0 * c0, y0, -r0 * s0], [c0 * nh, ny, -s0 * nh]);
        const i1 = this.vertex([r0 * c1, y0, -r0 * s1], [c1 * nh, ny, -s1 * nh]);
        const i2 = this.vertex([r1 * c1, y1, -r1 * s1], [c1 * nh, ny, -s1 * nh]);
        const i3 = this.vertex([r1 * c0, y1, -r1 * s0], [c0 * nh, ny, -s0 * nh]);
        this.idx.push(i0, i1, i2, i0, i2, i3);
      }
    }
  }
  // A flat strip of width w from a to b, seen from both sides, lying across `n` (the way it faces): a
  // whole lattice member or girder as two triangles a side, for distant versions.
  strip(a, b, w, n) {
    const across = scale(norm(cross(sub(b, a), n)), w / 2);
    const p = [sub(a, across), add(a, across), add(b, across), sub(b, across)];
    this.quad(p[0], p[1], p[2], p[3]);
    this.quad(p[1], p[0], p[3], p[2]);
  }
  // A straight-sided prism: ring is the outline [[x, z], ...] anticlockwise seen from above (+z south,
  // so: going from +x towards -z), walls from y0 to y1 and a flat top (and bottom if asked).
  prism(ring, y0, y1, { top = true, bottom = false } = {}) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const p = ring[i], q = ring[(i + 1) % n];
      this.quad([p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]]);
    }
    if (top) for (let i = 1; i < n - 1; i++) this.tri([ring[0][0], y1, ring[0][1]], [ring[i][0], y1, ring[i][1]], [ring[i + 1][0], y1, ring[i + 1][1]]);
    if (bottom) for (let i = 1; i < n - 1; i++) this.tri([ring[0][0], y0, ring[0][1]], [ring[i + 1][0], y0, ring[i + 1][1]], [ring[i][0], y0, ring[i][1]]);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('aColor', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aGlow', new THREE.Float32BufferAttribute(this.glw, 3));
    g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => scale(a, 1 / (len(a) || 1));
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
// a regular polygon outline (anticlockwise from above), first corner at angle a0 (radians from +x)
const polygon = (r, n, a0 = 0) => Array.from({ length: n }, (_, i) => [r * Math.cos(a0 + (i / n) * Math.PI * 2), -r * Math.sin(a0 + (i / n) * Math.PI * 2)]);

// ---------------------------------------------------------------- material
// The city's flat-colour material (shared lighting, sun shadow, haze, street light) with one addition:
// each vertex's own glow, which like the material's emissive colour only shows at night.
let material = null;
export function towerMaterial() {
  if (material) return material;
  material = flatMaterial();
  material.onBeforeCompile = (shader) => {
    const vs = shader.vertexShader, fs = shader.fragmentShader;
    shader.vertexShader = 'attribute vec3 aGlow;\nvarying vec3 vGlow;\n' + vs.replace('vColor = c;', 'vColor = c; vGlow = aGlow;');
    // during the light show (showAt, shaders.js) the tower's own lights pulse, in bands climbing it; uLights.y:
    // the illumination's level (sky.js: on from sunset, off at midnight as the real towers do; 1 = always on)
    shader.fragmentShader = 'varying vec3 vGlow;\n' + fs.replace('uEmissive * uNight', '(uEmissive + vGlow * uLights.y * (1.0 + showAt(vWorld.xz).y * (0.15 + 1.1 * pow(0.5 + 0.5 * sin(uTime * 2.4 - vWorld.y * 0.03), 4.0)))) * uNight');
    if (shader.vertexShader === 'attribute vec3 aGlow;\nvarying vec3 vGlow;\n' + vs || !shader.fragmentShader.includes('vGlow * uLights.y * (1.0 + showAt'))
      console.warn('towers: flatMaterial changed; the towers will not glow at night');
  };
  material.customProgramCacheKey = () => 'tower-glow';
  return material;
}

// ---------------------------------------------------------------- Tokyo Tower
// 332.9 m. Sources: the tower's own published figures (Main Deck floors at 145 and 150 m, Top Deck at
// 250 m), leg centres 88.0 m apart at the ground, riveted lattice to H.14 (141.1 m) and horizontal
// girders up to H.27 (252.65 m), the digital antenna (a drum 13 m across) at 260-280 m.
const TT = {
  h: 332.9,
  // half the distance between leg centres, by height: curving in hard near the ground, nearly straight
  // above the Main Deck (an Eiffel-like profile)
  half: curve([[0, 44], [20, 36.6], [40, 30.6], [60, 25.8], [80, 22], [100, 19], [120, 16.6], [141.1, 14.5], [200, 9.4], [252.65, 4.9]]),
  // how thick each leg's own lattice column is (m, side of its square)
  legSide: (y) => 1.25 + 6.8 * Math.exp(-y / 48),
  // the horizontal girder levels (H.1 ... H.27); the lowest face girder sits on the arches
  levels: (() => {
    const out = [0, 11, 22, 33, 44];
    for (let i = 1; i <= 9; i++) out.push(44 + (i * (141.1 - 44)) / 9);
    for (let i = 1; i <= 13; i++) out.push(141.1 + (i * (252.65 - 141.1)) / 13);
    return out;
  })(),
};
// Paint: seven bands, orange at the bottom and the top (aviation rules); the Main Deck is white.
// Below the Main Deck it is all orange; above it six equal bands, lined up with girder levels.
const ORANGE = [0.9, 0.29, 0.07], WHITE = [0.9, 0.9, 0.87];
const TT_BANDS = [158.26, 184.0, 209.74, 235.48, 261.2, 287.0]; // where the colour changes, bottom to top
const ttWhite = (y) => TT_BANDS.filter((b) => y >= b).length % 2 === 1;
// Landmark Light (the winter, warm version): sodium floodlights at the foot and on the structure make
// the whole lattice glow orange; white bands glow a paler gold.
const LAMP_ON_ORANGE = [1.05, 0.4, 0.09], LAMP_ON_WHITE = [1.15, 0.74, 0.36];
function ttPaint(b, y) {
  const white = ttWhite(y);
  b.colour = white ? WHITE : ORANGE;
  // the floodlights are strongest low down; the top still reads, a little dimmer
  const k = lerp(1.3, 0.8, Math.sqrt(clamp(y / 330, 0, 1)));
  b.glow = scale(white ? LAMP_ON_WHITE : LAMP_ON_ORANGE, k);
}

function tokyoTowerNear() {
  const b = new Builder();
  const { half, legSide, levels } = TT;
  // floodlights below and on the structure catch the faces that look outwards and down
  b.lightOf = (n, p) => {
    const r = Math.hypot(p[0], p[2]) || 1, out = (n[0] * p[0] + n[2] * p[2]) / r;
    return 0.5 + 0.42 * Math.max(out, 0) + 0.25 * Math.max(-n[1], 0);
  };
  const memberT = (y) => lerp(0.62, 0.3, clamp(y / 260, 0, 1)); // face members thin out going up
  // a member painted by the height of its middle (members never straddle a band: bands fall on levels)
  const member = (p, q, t, tw) => {
    ttPaint(b, (p[1] + q[1]) / 2);
    b.box(p, q, t, tw);
  };
  const legs = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
  // one leg's four chord lines at height y: the corners of its square column
  const chords = (sx, sz, y) => {
    const w = half(y), l = legSide(y) / 2;
    return [[w + l, w + l], [w - l, w + l], [w - l, w - l], [w + l, w - l]].map(([a, c]) => [sx * a, y, sz * c]);
  };

  // --- the four legs: lattice box columns, curving in, every panel cut into near-square bays
  const legLevels = [];
  for (let i = 0; i < levels.length - 1; i++) {
    const y0 = levels[i], y1 = levels[i + 1], n = clamp(Math.round((y1 - y0) / (legSide((y0 + y1) / 2) * 1.15)), 1, 7);
    for (let k = 0; k < n; k++) legLevels.push(lerp(y0, y1, k / n));
  }
  legLevels.push(levels.at(-1));
  for (const [sx, sz] of legs) {
    for (let i = 0; i < legLevels.length - 1; i++) {
      const y0 = legLevels[i], y1 = legLevels[i + 1], c0 = chords(sx, sz, y0), c1 = chords(sx, sz, y1);
      const t = clamp(legSide(y0) * 0.085, 0.36, 0.72);
      for (let k = 0; k < 4; k++) {
        member(c0[k], c1[k], t); // chord
        member(c1[k], c1[(k + 1) % 4], t * 0.6); // strut round the column
        member(i % 2 ? c0[k] : c0[(k + 1) % 4], i % 2 ? c1[(k + 1) % 4] : c1[k], t * 0.5); // zig-zag on each face
      }
    }
    // the foot: a concrete pier the leg stands on
    b.colour = [0.62, 0.6, 0.57];
    b.glow = [0.5, 0.3, 0.12];
    const w = half(0), l = legSide(0) / 2 + 1.2;
    b.prism([[w + l, w + l], [w + l, w - l], [w - l, w - l], [w - l, w + l]].map(([x, z]) => [sx * x, sz * z]).map((p, i, r) => (sx * sz > 0 ? p : r[3 - i])), -0.5, 1.6);
  }

  // --- the four faces between the legs, in the plane of the legs' outer chords: from the arches (44 m)
  // up, a girder at every level and X-bracing in bays about as wide as they are tall
  // face f: which leg pair, and how to map (across, y) to a point; across runs -1..1 between the legs
  const faces = [
    (s, y) => { const w = half(y), l = legSide(y) / 2; return [w + l, y, s * (w - l)]; },
    (s, y) => { const w = half(y), l = legSide(y) / 2; return [-s * (w - l), y, -(w + l)]; },
    (s, y) => { const w = half(y), l = legSide(y) / 2; return [-(w + l), y, -s * (w - l)]; },
    (s, y) => { const w = half(y), l = legSide(y) / 2; return [s * (w - l), y, w + l]; },
  ];
  const faceLevels = levels.filter((y) => y >= 44);
  for (const at of faces) {
    for (let i = 0; i < faceLevels.length; i++) {
      const y = faceLevels[i], t = memberT(y), w = half(y) - legSide(y) / 2;
      // the girder: a shallow truss, top and bottom chords with a zig-zag web
      const depth = clamp(w * 0.07, 0.7, 1.8), yb = y - depth;
      const nweb = Math.max(2, Math.round((2 * w) / (depth * 1.6)));
      member(at(-1, y), at(1, y), t * 1.1);
      member(at(-1, yb), at(1, yb), t * 0.9);
      for (let k = 0; k < nweb; k++) {
        const s0 = -1 + (2 * k) / nweb, s1 = -1 + (2 * (k + 1)) / nweb;
        member(k % 2 ? at(s0, yb) : at(s0, y), k % 2 ? at(s1, y) : at(s1, yb), t * 0.45);
      }
      if (i === faceLevels.length - 1) break;
      // the panel above: X-braces in bays, with posts between bays
      const y1 = faceLevels[i + 1], dy = y1 - y, wm = half((y + y1) / 2) - legSide((y + y1) / 2) / 2;
      const bays = Math.max(1, Math.round((2 * wm) / (dy * 1.35)));
      for (let k = 0; k < bays; k++) {
        const s0 = -1 + (2 * k) / bays, s1 = -1 + (2 * (k + 1)) / bays;
        member(at(s0, y), at(s1, y1), t);
        member(at(s1, y), at(s0, y1), t);
        if (k > 0) member(at(s0, y), at(s0, y1), t * 0.8);
        // in wide bays a second, lighter diamond: from mid-girder to the middle of each brace
        if ((s1 - s0) * wm > 9) {
          const sm = (s0 + s1) / 2, ym = (y + y1) / 2;
          member(at(sm, y), at(lerp(s0, s1, 0.25), lerp(y, y1, 0.5)), t * 0.55);
          member(at(sm, y), at(lerp(s0, s1, 0.75), lerp(y, y1, 0.5)), t * 0.55);
          member(at(sm, y1), at(lerp(s0, s1, 0.25), ym), t * 0.55);
          member(at(sm, y1), at(lerp(s0, s1, 0.75), ym), t * 0.55);
        }
      }
    }
    // the great arch at the foot of each face: a curved truss springing from the legs near the ground,
    // its crown just under the first girder, with posts from its back up to that girder
    const ys = 2.5, crown = 44 - 1.6, deep = 3.2, N = 24;
    const archAt = (t, top) => {
      const th = Math.PI * t;
      return at(Math.cos(th), ys + ((top ? crown : crown - deep) - ys) * Math.sin(th));
    };
    for (let k = 0; k < N; k++) {
      const i0 = archAt(k / N, false), i1 = archAt((k + 1) / N, false), o0 = archAt(k / N, true), o1 = archAt((k + 1) / N, true);
      member(i0, i1, 0.85);
      member(o0, o1, 0.7);
      member(k % 2 ? i0 : o0, k % 2 ? o1 : i1, 0.42);
      if (k > 2 && k < N - 2 && k % 2 === 0) member(o0, at(Math.cos((Math.PI * k) / N), crown), 0.42);
    }
  }

  // --- inside: two lift shafts from the FootTown roof to the Main Deck, and floor frames (diaphragms)
  // under each deck so the decks have something to stand on
  b.colour = [0.5, 0.5, 0.49];
  b.glow = [0.22, 0.15, 0.08];
  b.prism([[3.6, 2.6], [3.6, -2.6], [-3.6, -2.6], [-3.6, 2.6]], 20, 141);
  for (const y of [141.1, 235.48, 252.65]) {
    const pts = legs.map(([sx, sz]) => [sx * half(y), y, sz * half(y)]);
    member(pts[0], pts[2], memberT(y));
    member(pts[1], pts[3], memberT(y));
  }

  // --- FootTown: the 4-storey building between the legs (76 x 45 m, about 20 m high, top floors set back)
  const ft = (x, z) => [[x, z], [x, -z], [-x, -z], [-x, z]];
  const storeys = [[0, 0.6, 38, 22.5, 'base'], [0.6, 4.8, 38, 22.5], [4.8, 9.6, 38, 22.5], [9.6, 14.4, 37, 22], [14.4, 19.4, 32, 19]];
  for (const [y0, y1, x, z, kind] of storeys) {
    // each storey: a band of glass with a band of white panel above it
    const split = kind ? y1 : y0 + (y1 - y0) * 0.62;
    b.colour = [0.3, 0.36, 0.42];
    b.glow = kind ? [0, 0, 0] : [0.95, 0.8, 0.58];
    b.lightOf = () => 1;
    if (!kind) b.prism(ft(x - 0.3, z - 0.3), y0, split, { top: false });
    b.colour = [0.8, 0.79, 0.76];
    b.glow = [0.12, 0.1, 0.07];
    b.prism(ft(x, z), kind ? y0 : split, y1);
    if (kind) continue;
    // window posts every 3 m round the glass band
    const ring = ft(x - 0.15, z - 0.15);
    for (let i = 0; i < 4; i++) {
      const p = ring[i], q = ring[(i + 1) % 4], n = Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / 3);
      for (let k = 1; k < n; k++) {
        const px = lerp(p[0], q[0], k / n), pz = lerp(p[1], q[1], k / n);
        b.box([px, y0, pz], [px, split, pz], 0.35);
      }
    }
  }
  b.colour = [0.62, 0.63, 0.62]; // plant on the roof
  b.glow = [0, 0, 0];
  b.prism(ft(9, 6), 19.4, 22.4);

  // --- Main Deck: two floors (145 m and 150 m), wider than the tower, white with a band of glass
  // that leans outwards; an octagon with long sides square to the tower
  const oct = (r, cut) => [[r, r - cut], [r, -(r - cut)], [r - cut, -r], [-(r - cut), -r], [-r, -(r - cut)], [-r, r - cut], [-(r - cut), r], [r - cut, r]];
  const deckBand = (y0, y1, r0, r1, cut, colour, glow, mullion = 0) => {
    b.colour = colour;
    b.glow = glow;
    const a = oct(r0, cut * (r0 / 20)), c = oct(r1, cut * (r1 / 20));
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8;
      b.quad([a[i][0], y0, a[i][1]], [a[j][0], y0, a[j][1]], [c[j][0], y1, c[j][1]], [c[i][0], y1, c[i][1]]);
    }
    if (!mullion) return;
    // window frames: white posts every `mullion` metres, standing just proud of the glass
    b.colour = DECK_WHITE;
    b.glow = DECK_LIT;
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8, n = Math.max(1, Math.round(Math.hypot(a[j][0] - a[i][0], a[j][1] - a[i][1]) / mullion));
      for (let k = 0; k < n; k++) {
        const f = k / n, out = (p) => { const r = Math.hypot(p[0], p[2]); return [p[0] * (1 + 0.12 / r), p[1], p[2] * (1 + 0.12 / r)]; };
        b.box(out([lerp(a[i][0], a[j][0], f), y0, lerp(a[i][1], a[j][1], f)]), out([lerp(c[i][0], c[j][0], f), y1, lerp(c[i][1], c[j][1], f)]), 0.22, 0.22);
      }
    }
  };
  b.lightOf = () => 1;
  const DECK_WHITE = [0.92, 0.92, 0.9], GLASS = [0.34, 0.42, 0.5], DECK_LIT = [0.1, 0.09, 0.08], WIN = [0.82, 0.72, 0.54];
  deckBand(139.5, 141.5, 15.2, 18.5, 4, DECK_WHITE, DECK_LIT); // the underside, sloping out
  deckBand(141.5, 143.2, 18.5, 19.2, 4, DECK_WHITE, DECK_LIT);
  deckBand(143.2, 148.4, 19.2, 20.4, 4, GLASS, WIN, 2.6); // 1F windows (145 m)
  deckBand(148.4, 149.6, 20.4, 20.4, 4, DECK_WHITE, DECK_LIT);
  deckBand(149.6, 150.2, 20.4, 18.6, 4, DECK_WHITE, DECK_LIT);
  deckBand(150.2, 154.6, 18.6, 19.6, 4, GLASS, WIN, 2.6); // 2F windows (150 m)
  deckBand(154.6, 156.4, 19.6, 19.6, 4, DECK_WHITE, DECK_LIT);
  deckBand(156.4, 157.6, 19.6, 13.6, 4, DECK_WHITE, DECK_LIT); // the roof, sloping in to the lattice
  b.colour = DECK_WHITE;
  b.prism(oct(13.6, 13.6 * 0.2), 157.6, 158.2);
  // the floor slab under the deck
  b.colour = [0.7, 0.7, 0.68];
  b.prism(oct(15.2, 15.2 * 0.2), 139.4, 139.5, { top: false, bottom: true });

  // --- Top Deck at 250 m: a small octagonal cabin, white, with a ring of glass that is the ring of
  // white light at night
  const TOP_LIGHT = [1.9, 1.9, 2.05];
  deckBand(244.6, 246.2, 6.2, 8.4, 4, [0.82, 0.82, 0.8], DECK_LIT);
  deckBand(246.2, 247.4, 8.4, 8.6, 4, DECK_WHITE, DECK_LIT);
  deckBand(247.4, 251.6, 8.6, 9.0, 4, GLASS, TOP_LIGHT, 2.2);
  deckBand(251.6, 253.4, 9.0, 9.0, 4, DECK_WHITE, [0.5, 0.5, 0.52]);
  deckBand(253.4, 254.4, 9.0, 5.4, 4, DECK_WHITE, DECK_LIT);

  // --- above the girders: the antenna section. A short square lattice to 260 m, the digital antenna
  // drum (13 m across, 260-280 m) round a lattice mast, then the slender mast to 332.9 m
  b.lightOf = (n, p) => 0.6 + 0.4 * Math.max((n[0] * p[0] + n[2] * p[2]) / (Math.hypot(p[0], p[2]) || 1), 0);
  const mastHalf = curve([[252.65, 4.9], [260, 3.4], [280, 2.4], [300, 1.7], [320, 1.15], [328.5, 0.85]]);
  const mastLevels = [252.65, 256.3, 260, 265, 270, 275, 280, 287, 293.5, 300, 306, 312, 318, 323.5, 328.5];
  for (let i = 0; i < mastLevels.length - 1; i++) {
    const y0 = mastLevels[i], y1 = mastLevels[i + 1], w0 = mastHalf(y0), w1 = mastHalf(y1);
    const c0 = legs.map(([sx, sz]) => [sx * w0, y0, sz * w0]), c1 = legs.map(([sx, sz]) => [sx * w1, y1, sz * w1]);
    const t = lerp(0.5, 0.26, (y0 - 252) / 80);
    for (let k = 0; k < 4; k++) {
      member(c0[k], c1[k], t);
      member(c1[k], c1[(k + 1) % 4], t * 0.7);
      member(c0[k], c1[(k + 1) % 4], t * 0.5);
      member(c0[(k + 1) % 4], c1[k], t * 0.5);
    }
  }
  // the digital antenna: ten stacked rings of loop elements round the mast
  // (an open cage: ten hoops of loop elements on posts, the mast showing through)
  for (let k = 0; k < 10; k++) {
    const y0 = 260.6 + k * 1.95, y1 = y0 + 0.7;
    ttPaint(b, (y0 + y1) / 2);
    b.lathe([[6.0, y0], [6.5, y0], [6.5, y1], [6.0, y1], [6.0, y0]], 20);
    // spokes back to the mast, so the hoops are held
    for (let j = 0; j < 4; j++) {
      const a = (j / 4) * Math.PI * 2 + Math.PI / 4;
      b.box([Math.cos(a) * 2.2, y0 + 0.35, Math.sin(a) * 2.2], [Math.cos(a) * 6.1, y0 + 0.35, Math.sin(a) * 6.1], 0.3);
    }
  }
  for (let j = 0; j < 10; j++) {
    const a = (j / 10) * Math.PI * 2;
    for (const [y0, y1] of [[260.6, 270.4], [270.4, 278.85]]) {
      ttPaint(b, (y0 + y1) / 2);
      b.box([Math.cos(a) * 6.25, y0, Math.sin(a) * 6.25], [Math.cos(a) * 6.25, y1, Math.sin(a) * 6.25], 0.28);
    }
  }
  // the old super-turnstile antenna: batwing panels on each side of the upper mast, six stages
  for (let k = 0; k < 6; k++) {
    const y0 = 289 + k * 6.3, y1 = y0 + 4.2, w = mastHalf((y0 + y1) / 2);
    for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      const p = [dx * w, (y0 + y1) / 2, dz * w], q = [dx * (w + 1.6), (y0 + y1) / 2, dz * (w + 1.6)];
      ttPaint(b, (y0 + y1) / 2);
      b.box(p, q, y1 - y0, 0.18);
    }
  }
  // the top: a pole with the aviation light
  ttPaint(b, 330);
  b.tube([0, 328.4, 0], [0, 332.4, 0], 0.32, 8, 0.18);
  b.colour = [0.95, 0.3, 0.25];
  b.glow = [2.2, 0.5, 0.35];
  b.lightOf = () => 1;
  b.lathe([[0.01, 332.3], [0.35, 332.4], [0.35, 332.8], [0.01, 332.9]], 8);
  return b;
}

function tokyoTowerFar() {
  const b = new Builder();
  const { half, legSide } = TT;
  b.lightOf = (n) => 0.75 + 0.25 * Math.max(-n[1], 0);
  // what shows of the lattice from afar: slightly inside the true outline, since it is open work
  const sq = (w) => [[w, w], [w, -w], [-w, -w], [-w, w]];
  // the legs, as four tapering square columns following the curve, up to the Main Deck; between them
  // the faces stay open (the sky shows through the real lattice): only the arches, the girders and the
  // big X-braces, as flat strips
  const legYs = [0, 14, 28, 44, 70, 100, 141.1];
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
    for (let i = 0; i < legYs.length - 1; i++) {
      const y0 = legYs[i], y1 = legYs[i + 1];
      ttPaint(b, y0);
      const r0 = sq(legSide(y0) / 2 + 0.4).map(([x, z]) => [sx * half(y0) + x, y0, sz * half(y0) + z]);
      const r1 = sq(legSide(y1) / 2 + 0.4).map(([x, z]) => [sx * half(y1) + x, y1, sz * half(y1) + z]);
      for (let k = 0; k < 4; k++) b.quad(r0[k], r0[(k + 1) % 4], r1[(k + 1) % 4], r1[k]);
    }
  }
  const faceAt = [
    (s, y) => [half(y), y, s * half(y)],
    (s, y) => [-s * half(y), y, -half(y)],
    (s, y) => [-half(y), y, -s * half(y)],
    (s, y) => [s * half(y), y, half(y)],
  ];
  const normals = [[1, 0, 0], [0, 0, -1], [-1, 0, 0], [0, 0, 1]];
  faceAt.forEach((at, f) => {
    const n = normals[f];
    ttPaint(b, 40);
    // the arch, in six pieces
    for (let k = 0; k < 6; k++) {
      const t0 = (k / 6) * Math.PI, t1 = ((k + 1) / 6) * Math.PI;
      b.strip(at(Math.cos(t0) * 0.9, 2 + 40 * Math.sin(t0)), at(Math.cos(t1) * 0.9, 2 + 40 * Math.sin(t1)), 3.2, n);
    }
    // girders and X-braces up to the deck
    const ys = [44, 70, 100, 141.1];
    for (let i = 0; i < ys.length; i++) {
      b.strip(at(-1, ys[i]), at(1, ys[i]), 1.8, n);
      if (i === ys.length - 1) break;
      for (const [s0, s1] of [[-1, 0], [0, 1]]) {
        b.strip(at(s0, ys[i]), at(s1, ys[i + 1]), 1.3, n);
        b.strip(at(s1, ys[i]), at(s0, ys[i + 1]), 1.3, n);
      }
    }
  });
  // above the deck the lattice is close-knit enough to read as a body: a square tube a little inside
  // the legs' outer faces, one segment per colour band
  const ys = [141.1, 158.26, 184, 209.74, 235.48, 252.65];
  for (let i = 0; i < ys.length - 1; i++) {
    const y0 = ys[i], y1 = ys[i + 1], w0 = half(y0), w1 = half(y1);
    ttPaint(b, (y0 + y1) / 2);
    const r0 = sq(w0), r1 = sq(w1);
    for (let k = 0; k < 4; k++) b.quad([r0[k][0], y0, r0[k][1]], [r0[(k + 1) % 4][0], y0, r0[(k + 1) % 4][1]], [r1[(k + 1) % 4][0], y1, r1[(k + 1) % 4][1]], [r1[k][0], y1, r1[k][1]]);
  }
  // decks, antenna and mast
  b.colour = [0.92, 0.92, 0.9];
  b.glow = [1.0, 0.9, 0.72];
  b.lathe([[15, 139.5], [19.5, 142], [20.3, 150], [19.6, 156.4], [13.6, 157.8]], 8, null, Math.PI / 8);
  b.glow = [1.6, 1.6, 1.7];
  b.lathe([[6, 244.6], [8.8, 247], [9, 253.4], [5.4, 254.4]], 8, null, Math.PI / 8);
  const mast = [[4.9, 252.65], [3.4, 260], [3.4, 260.5], [6.5, 260.5], [6.5, 279.5], [2.4, 280], [1.7, 300], [0.9, 328.5], [0.3, 329], [0.2, 332.9]];
  b.lathe(mast, 4, (i) => ttPaint(b, (mast[i][1] + mast[i + 1][1]) / 2), Math.PI / 4);
  return b;
}

// ---------------------------------------------------------------- Tokyo Skytree
// 634 m. Base an equilateral triangle of 68 m sides (one side parallel to the Kitajukken river, i.e.
// the outline's long axis; apex to the south), round by 320 m. Tembo Deck floors 340/345/350 m, Tembo
// Galleria 445/450 m with its 110 m sloping tube, gain tower (about 6 m across) above about 495 m.
// Steel tubes up to 2.3 m across; reinforced-concrete core column 8 m across up to 375 m.
const ST = {
  h: 634,
  // radius of the round section (and the triangle's size, scaled by the same factor): a long, faintly
  // concave taper ("sori"), closing in fast above the Galleria onto the gain tower
  radius: curve([[0, 24.5], [40, 22.6], [100, 20.6], [180, 18.9], [260, 17.7], [320, 17.0], [360, 16.3], [420, 15.2], [450, 14.4], [470, 12.6], [485, 9.6], [496, 6.0]]),
  // how far the plan has turned from triangle (0) to circle (1)
  round: (y) => Math.pow(smooth(0, 320, y), 0.85),
  columns: 24, // around the perimeter: eight to a side of the triangle
  top: 496, // where the lattice ends and the gain tower takes over
};
const SKY_WHITE = [0.86, 0.9, 0.94]; // "Skytree white": white with a faint blue (from aijiro, indigo-white)
const CORE = [0.74, 0.76, 0.78];
// Iki lighting: the core lit pale blue, the lattice catching a little of it, the decks white.
const IKI_CORE = [0.55, 0.88, 1.28], IKI_LATTICE = [0.4, 0.6, 0.82], DECK_LIGHT = [0.98, 0.98, 1.06];

// A point on the tower's skin: u goes once round (0..1, 0 = the south apex), y the height.
function skin(u, y) {
  const r = ST.radius(y), s = r / 24.5, m = ST.round(y);
  // the triangle: corners at 90, 210 and 330 degrees (from +x towards +z, so 90 = south)
  const side = Math.floor(u * 3) % 3, f = u * 3 - Math.floor(u * 3);
  const corner = (k) => {
    const a = ((90 + 120 * k) * Math.PI) / 180;
    return [39.26 * Math.cos(a), 39.26 * Math.sin(a)];
  };
  const p = corner(side), q = corner(side + 1);
  const tx = lerp(p[0], q[0], f), tz = lerp(p[1], q[1], f);
  const a = ((90 + 360 * u) * Math.PI) / 180, cx = 24.5 * Math.cos(a), cz = 24.5 * Math.sin(a);
  return [s * lerp(tx, cx, m), y, s * lerp(tz, cz, m)];
}

function skytreeNear() {
  const b = new Builder();
  const M = ST.columns;
  // the Iki light comes from inside (the core and the lattice's inner faces), so faces looking in glow
  // more; from outside the lattice reads as lit edges against the brighter core
  b.lightOf = (n, p) => {
    const r = Math.hypot(p[0], p[2]) || 1, inward = -(n[0] * p[0] + n[2] * p[2]) / r;
    return 0.55 + 0.45 * Math.max(inward, 0) + 0.2 * Math.max(n[1], 0);
  };
  // levels: bays about as tall as they are wide (perimeter / columns), so the diagonals sit near 45 deg
  const levels = [0];
  while (levels.at(-1) < ST.top - 0.1) {
    const y = levels.at(-1), r = ST.radius(y), per = lerp((204 * r) / 24.5, 2 * Math.PI * r, ST.round(y));
    let dy = clamp((per / M) * 1.25, 5.5, 11);
    if (y < 40) dy = 10; // the open base: tall bays
    levels.push(Math.min(ST.top, y + dy));
  }
  const pt = levels.map((y) => Array.from({ length: M }, (_, k) => skin(k / M, y)));
  b.colour = SKY_WHITE;
  b.glow = IKI_LATTICE;
  const corner = (k) => k % (M / 3) === 0;
  for (let i = 0; i < levels.length - 1; i++) {
    const y = levels[i], t = lerp(1, 0.55, clamp(y / ST.top, 0, 1));
    for (let k = 0; k < M; k++) {
      const k1 = (k + 1) % M, a = pt[i][k], c = pt[i + 1][k], a1 = pt[i][k1], c1 = pt[i + 1][k1];
      // columns: the corner ones are the great leg tubes (2.3 m across at the foot)
      const legs = corner(k) ? lerp(1.15, 0.5, smooth(0, 300, y)) : 0;
      b.tube(a, c, legs || 0.62 * t, legs ? 8 : 6);
      if (legs && y < 160) {
        // each corner is a group of great tubes: two more either side of the main one, drawing together
        // as they rise
        const side = (p, q, f) => {
          const tx = q[0] - p[0], tz = q[2] - p[2], l = Math.hypot(tx, tz) || 1;
          return [p[0] + (tx / l) * f, p[1], p[2] + (tz / l) * f];
        };
        const spread = (yy) => lerp(2.6, 0.8, smooth(0, 160, yy));
        for (const nb of [(k + M - 1) % M, k1]) {
          b.tube(side(a, pt[i][nb], spread(y)), side(c, pt[i + 1][nb], spread(levels[i + 1])), legs * 0.7, 8);
        }
      }
      // a ring at every level
      b.tube(a, a1, 0.46 * t, 6);
      // the diagonal grid: an X in each bay
      b.tube(a, c1, 0.5 * t, 6);
      b.tube(a1, c, 0.5 * t, 6);
    }
  }
  // the top ring of the lattice, and a cap from it to the gain tower
  const last = pt.at(-1);
  for (let k = 0; k < M; k++) b.tube(last[k], last[(k + 1) % M], 0.4, 5);
  b.lathe([[ST.radius(ST.top) + 0.3, ST.top], [3.6, ST.top + 2]], 30);
  // diaphragms: rings braced across to the core every few levels, so the shell visibly holds the core
  for (let i = 3; i < levels.length - 1; i += 6) {
    if (levels[i] > 370) break;
    for (let k = 0; k < M; k += 4) {
      const p = pt[i][k], r = Math.hypot(p[0], p[2]);
      b.tube(p, [(p[0] / r) * 4, p[1], (p[2] / r) * 4], 0.3, 5);
    }
  }

  // the core column: concrete, 8 m across, to 375 m; it is what glows blue at night
  b.colour = CORE;
  b.glow = IKI_CORE;
  b.lightOf = () => 1;
  b.lathe([[0.01, 0], [4, 0], [4, 375], [0.01, 375]], 20);
  // the lift shafts and stair towers round it, grey, to the Tembo Deck
  b.colour = [0.62, 0.64, 0.67];
  b.glow = scale(IKI_CORE, 0.35);
  for (let k = 0; k < 3; k++) {
    const a = ((30 + 120 * k) * Math.PI) / 180, c = [Math.cos(a) * 6.5, Math.sin(a) * 6.5];
    b.prism(polygon(2.4, 6, a).map(([x, z]) => [x + c[0], z + c[1]]), 0, 336);
  }
  // the base: a low plinth the three leg groups stand on
  b.colour = [0.55, 0.55, 0.54];
  b.glow = [0.06, 0.08, 0.1];
  for (let k = 0; k < 3; k++) {
    const p = skin(k / 3, 0);
    b.prism(polygon(3.4, 8).map(([x, z]) => [x + p[0], z + p[2]]), -0.5, 2.2);
  }

  // Tembo Deck: three floors (340, 345, 350 m) in a drum that flares outwards, glass between white rings
  const rd = ST.radius(333);
  const MET = [0.8, 0.83, 0.87], GLASS = [0.3, 0.37, 0.45];
  const tembo = [[rd + 0.4, 331.5], [17.6, 334.5], [19.6, 336.6], [20.2, 337.4], [22.1, 341.6], [22.6, 342.4], [24.2, 346.6], [24.7, 347.4], [25.9, 351.6], [26.2, 352.6], [26.2, 353.6], [21, 355.6], [ST.radius(357) + 0.2, 357.4]];
  b.lathe(tembo, 48, (i) => {
    const glass = i === 3 || i === 5 || i === 7;
    b.colour = glass ? GLASS : MET;
    b.glow = glass ? DECK_LIGHT : [0.12, 0.14, 0.18];
  });
  mullions(b, tembo, [3, 5, 7], 64, MET);
  // Tembo Galleria: a smaller drum (445, 450 m) with the glass tube walkway sloping round it
  const rg = ST.radius(440), galleria = [[rg + 0.3, 439], [15.6, 441.5], [16.2, 443], [16.2, 453.6], [15.4, 455], [ST.radius(457) + 0.2, 457.5]];
  mullions(b, galleria, [2], 40, MET);
  b.lathe(galleria, 40, (i) => {
    const glass = i === 2;
    b.colour = glass ? GLASS : MET;
    b.glow = glass ? scale(DECK_LIGHT, 0.85) : [0.12, 0.14, 0.18];
  });
  {
    // the 110 m walkway: one turn rising from 445 to 450.5 m, a tube 4 m across with white ribs
    const steps = 72, R = 17.6, from = 0.15, turn = 0.9;
    const at = (k) => {
      const t = k / steps, a = (from + turn * t) * Math.PI * 2;
      return [R * Math.cos(a), 444.2 + 6.3 * t, R * Math.sin(a)];
    };
    for (let k = 0; k < steps; k++) {
      b.colour = [0.34, 0.42, 0.5];
      b.glow = scale(DECK_LIGHT, 0.75);
      b.tube(at(k), at(k + 1), 2.0, 10);
      if (k % 3) continue;
      // a white steel rib round the glass, a little proud of it
      b.colour = MET;
      b.glow = [0.3, 0.32, 0.36];
      const p = at(k), d = norm(sub(at(k + 1), p));
      b.tube(p, add(p, scale(d, 0.35)), 2.12, 10);
    }
  }
  // the gain tower: stepped cylindrical mast with antenna bands, to 634 m
  b.lightOf = () => 1;
  const gain = [[3.4, 496], [3.1, 498], [3.1, 580], [2.7, 581], [2.6, 612], [2.1, 613], [2.0, 626], [1.0, 627], [0.7, 633.2], [0.01, 634]];
  b.lathe(gain, 16, (i) => {
    b.colour = SKY_WHITE;
    b.glow = scale(IKI_LATTICE, 0.8);
  });
  // antenna rings and service platforms on the gain tower: they make its steps read
  for (const [y, r] of [[505, 4], [520, 4], [535, 4], [550, 4], [565, 3.9], [588, 3.3], [600, 3.3], [618, 2.6]]) {
    b.colour = [0.78, 0.8, 0.84];
    b.glow = scale(IKI_LATTICE, 0.6);
    b.lathe([[0.01, y], [r, y], [r, y + 1.1], [0.01, y + 1.1]], 16);
  }
  // the aviation light and the white light at the very top
  b.colour = [1, 1, 1];
  b.glow = [2.2, 2.2, 2.3];
  b.lathe([[0.01, 631.6], [1.2, 631.8], [1.2, 632.6], [0.01, 632.8]], 12);
  return b;
}

function skytreeFar() {
  const b = new Builder();
  b.colour = SKY_WHITE;
  b.glow = IKI_LATTICE;
  b.lightOf = () => 1;
  // the shell as a closed skin, ten panels round and a ring every 40 m or so; a little inside the true
  // outline, since the lattice is open
  // (greyer than the paint: from afar the open lattice mixes white tubes with the shade inside)
  b.colour = [0.76, 0.8, 0.85];
  const ys = [0, 30, 70, 120, 180, 250, 320, 400, 445, 470, 496], N = 12;
  for (let i = 0; i < ys.length - 1; i++) {
    for (let k = 0; k < N; k++) {
      const s = (p) => p;
      const a = s(skin(k / N, ys[i])), c = s(skin((k + 1) / N, ys[i])), d = s(skin((k + 1) / N, ys[i + 1])), e = s(skin(k / N, ys[i + 1]));
      b.quad(c, a, e, d);
    }
  }
  b.lightOf = () => 1;
  b.colour = [0.8, 0.83, 0.87];
  b.glow = DECK_LIGHT;
  b.lathe([[16.5, 331.5], [19.6, 336.6], [26, 351.6], [26.2, 353.6], [16, 357.4]], 16);
  b.lathe([[14.2, 439], [17.8, 443], [17.8, 453.6], [14, 457.5]], 12);
  b.colour = SKY_WHITE;
  b.glow = scale(IKI_LATTICE, 0.8);
  b.lathe([[6, 496], [3.1, 498], [3.1, 580], [2.6, 581], [2.0, 613], [1.0, 627], [0.01, 634]], 8);
  return b;
}

// Window frames on the glass bands of a round deck: n posts round, just proud of the glass.
function mullions(b, profile, bands, n, colour) {
  b.colour = colour;
  b.glow = [0.1, 0.11, 0.14];
  for (const i of bands) {
    const [r0, y0] = profile[i], [r1, y1] = profile[i + 1];
    for (let k = 0; k < n; k++) {
      const a = ((k + 0.5) / n) * Math.PI * 2, c = Math.cos(a), s = -Math.sin(a);
      b.box([c * (r0 + 0.12), y0, s * (r0 + 0.12)], [c * (r1 + 0.12), y1, s * (r1 + 0.12)], 0.24, 0.3);
    }
  }
}

// ---------------------------------------------------------------- public
const BUILDERS = {
  tokyotower: { near: tokyoTowerNear, far: tokyoTowerFar, h: TT.h },
  skytree: { near: skytreeNear, far: skytreeFar, h: ST.h },
};
export const TOWER_IDS = Object.keys(BUILDERS);

// The geometry alone (merged, with aColor and aGlow), for callers that draw or export it themselves.
export function towerGeometry(id, { detail = 'near' } = {}) {
  const make = BUILDERS[id];
  if (!make) throw new Error(`unknown tower "${id}"`);
  return (detail === 'far' ? make.far : make.near)().geometry();
}

// A tower as a THREE.Group, true scale, base at y = 0, in its own axes.
export function buildTower(id, { detail = 'near' } = {}) {
  const group = new THREE.Group();
  const mesh = new THREE.Mesh(towerGeometry(id, { detail }), towerMaterial());
  mesh.name = `${id}-${detail}`;
  mesh.layers.enable(1); // casts sun shadows (shadows.js draws layer 1)
  mesh.layers.enable(2); // a building: the contact map draws it (shadows.js ContactMap)
  group.add(mesh);
  group.name = id;
  group.userData = { id, detail, height: BUILDERS[id].h };
  return group;
}

// Stands every tower the city file lists in the scene. yaw: degrees clockwise from north (seen from
// above), the turn of the tower's own x and z axes.
export function addTowers(scene, city) {
  const placed = [];
  for (const t of city.towers || []) {
    if (!BUILDERS[t.id]) continue;
    const group = buildTower(t.id, { detail: 'near' });
    group.position.set(t.x, 0, t.z);
    group.rotation.y = (-t.yaw * Math.PI) / 180;
    group.updateMatrixWorld(true);
    scene.add(group);
    placed.push(group);
  }
  return placed;
}

// Rough solids for walking and flying into the towers: prisms in the format of city.buildings (p: flat
// x, z list; m: base; h: top), for the Colliders. The legs, the core, the decks; the lattice between is
// left open so the player can fly through the faces of Tokyo Tower but not through its members' mass.
export function towerColliders(city) {
  const out = [];
  for (const t of city.towers || []) {
    const a = (-t.yaw * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    const place = (ring) => ring.flatMap(([x, z]) => [t.x + x * c + z * s, t.z - x * s + z * c]);
    const box = (x, z, r) => [[x - r, z - r], [x + r, z - r], [x + r, z + r], [x - r, z + r]];
    if (t.id === 'tokyotower') {
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, -1], [-1, 1]])
        for (let y = 0; y < 140; y += 20) out.push({ p: place(box(sx * TT.half(y + 10), sz * TT.half(y + 10), TT.legSide(y + 10) / 2 + 0.5)), m: y, h: y + 20 });
      out.push({ p: place(box(0, 0, 20)), m: 139.5, h: 158 });
      out.push({ p: place(box(0, 0, 8.6)), m: 244.6, h: 254.4 });
      out.push({ p: place(box(0, 0, 4)), m: 254.4, h: 332.9 });
    } else if (t.id === 'skytree') {
      for (let y = 0; y < 496; y += 25) out.push({ p: place(polygon(ST.radius(y + 12) * 0.95, 12)), m: y, h: y + 25 });
      out.push({ p: place(polygon(26, 12)), m: 331.5, h: 357.4 });
      out.push({ p: place(polygon(17.6, 12)), m: 439, h: 457.5 });
      out.push({ p: place(polygon(3.4, 8)), m: 496, h: 634 });
    }
  }
  return out;
}
