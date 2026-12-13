// Tokyo Station's Marunouchi Building (Tatsuno Kingo, 1914; restored 2012), built in code on its PLATEAU
// LOD2 footprint and heights (tools/lod2-city.mjs leaves the LOD2 mesh out and writes city.lod2.station).
//
// What makes it recognisable from the square: a 335 m red-brick front of three storeys striped with white
// stone (the "Tatsuno style"), white window surrounds and quoins, arched ground-floor windows, a dark slate
// roof with rows of dormers and chimneys, projecting pavilions with tall hipped roofs, the gabled central
// (imperial) pavilion, and the two octagonal domed pavilions at the south and north entrances: slate
// domes with ribs, oculi and a lantern with a finial, over a brick drum, with corner turrets.
//
// Frame: u along the building from the south dome's axis towards the north dome (m), v out of the
// Marunouchi front (west), y up. city.lod2.station = { x, z: the south dome in the game's frame, ax, az: the
// u direction, domes: their distance, ft: the LOD2 footprint as flat [u, v, ...] }.
//
// One merged mesh, the towers' material (src/towers.js: flat colour + a per-vertex night glow): by night
// the front is floodlit warm from below and the hotel and station windows are lit. Per vertex aKind says
// what each face is made of, for the Blender export: 0 brick, 1 white stone, 2 slate, 3 window glass,
// 4 metal (ribs, finials, canopy steel), 5 canopy glass, 6 grey granite plinth.

import * as THREE from 'three';
import { Earcut } from 'three/src/extras/Earcut.js';
import { towerMaterial } from './towers.js';
import { pauses, whole } from './steps.js';

const BRICK = [0.6, 0.255, 0.17], STONE = [0.88, 0.86, 0.8], GRANITE = [0.6, 0.59, 0.56], SLATE = [0.19, 0.2, 0.22];
const GLASS = [0.11, 0.13, 0.15], METAL = [0.42, 0.44, 0.42], CANOPY = [0.5, 0.58, 0.62], STEEL = [0.26, 0.28, 0.3];
const KIND = { brick: 0, stone: 1, slate: 2, glass: 3, metal: 4, canopy: 5, granite: 6 };
// night light: floodlights from the square catch the brick warm, the stone brighter; lit windows
const FLOOD = [0.58, 0.27, 0.12], FLOOD_STONE = [0.9, 0.74, 0.5], WINDOW_LIT = [1.0, 0.72, 0.4];

const CORNICE = 17.6; // top of the main walls (the LOD2 eaves are at 17-18 m)
const RIDGE = 23.4; // main roof ridge (LOD2: 22.9)
const hash = (a, b = 0) => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

class Builder {
  constructor(frame) {
    const { x, z, ax, az } = frame;
    this.X = x;
    this.Z = z;
    this.a = [ax, az];
    this.n = [az, -ax]; // v: out of the front
    this.pos = [];
    this.nrm = [];
    this.col = [];
    this.glw = [];
    this.knd = [];
    this.idx = [];
    this.set('brick');
  }
  set(kind, colour, glow) {
    this.kind = KIND[kind];
    this.colour = colour || { brick: BRICK, stone: STONE, slate: SLATE, glass: GLASS, metal: METAL, canopy: CANOPY, granite: GRANITE }[kind];
    this.glow = glow || [0, 0, 0];
    this.glowOf = null;
    return this;
  }
  // local [u, y, v] -> game [x, y, z]
  P(p) {
    return [this.X + this.a[0] * p[0] + this.n[0] * p[2], p[1], this.Z + this.a[1] * p[0] + this.n[1] * p[2]];
  }
  N(d) {
    const x = this.a[0] * d[0] + this.n[0] * d[2], z = this.a[1] * d[0] + this.n[1] * d[2], l = Math.hypot(x, d[1], z) || 1;
    return [x / l, d[1] / l, z / l];
  }
  // a flat convex polygon (local points), facing the local direction `out`
  face(pts, out) {
    const w = pts.map((p) => this.P(p)), n = this.N(out);
    const e1 = [w[1][0] - w[0][0], w[1][1] - w[0][1], w[1][2] - w[0][2]], e2 = [w[2][0] - w[0][0], w[2][1] - w[0][1], w[2][2] - w[0][2]];
    const c = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const flip = c[0] * n[0] + c[1] * n[1] + c[2] * n[2] < 0;
    const base = this.pos.length / 3;
    for (let i = 0; i < w.length; i++) {
      const p = w[i];
      this.pos.push(p[0], p[1], p[2]);
      this.nrm.push(n[0], n[1], n[2]);
      this.col.push(...this.colour);
      const g = this.glowOf ? this.glowOf(pts[i]) : this.glow;
      this.glw.push(g[0], g[1], g[2]);
      this.knd.push(this.kind);
    }
    for (let i = 1; i < w.length - 1; i++) {
      if (flip) this.idx.push(base, base + i + 1, base + i);
      else this.idx.push(base, base + i, base + i + 1);
    }
  }
  // the outward normal of a face given by three local points, oriented away from `inside` (a local point)
  faceAway(pts, inside) {
    const [a, b, c] = pts;
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const m = [0, 1, 2].map((k) => pts.reduce((s, p) => s + p[k], 0) / pts.length);
    if (n[0] * (m[0] - inside[0]) + n[1] * (m[1] - inside[1]) + n[2] * (m[2] - inside[2]) < 0) n = n.map((v) => -v);
    this.face(pts, n);
  }
  // an axis-aligned box in local terms (u0..u1, y0..y1, v0..v1); skip: faces to leave out ('bottom', ...)
  box(u0, u1, y0, y1, v0, v1, skip = []) {
    const f = (name, pts, out) => skip.includes(name) || this.face(pts, out);
    f('top', [[u0, y1, v0], [u1, y1, v0], [u1, y1, v1], [u0, y1, v1]], [0, 1, 0]);
    f('bottom', [[u0, y0, v0], [u1, y0, v0], [u1, y0, v1], [u0, y0, v1]], [0, -1, 0]);
    f('front', [[u0, y0, v1], [u1, y0, v1], [u1, y1, v1], [u0, y1, v1]], [0, 0, 1]);
    f('back', [[u0, y0, v0], [u1, y0, v0], [u1, y1, v0], [u0, y1, v0]], [0, 0, -1]);
    f('south', [[u0, y0, v0], [u0, y0, v1], [u0, y1, v1], [u0, y1, v0]], [-1, 0, 0]);
    f('north', [[u1, y0, v0], [u1, y0, v1], [u1, y1, v1], [u1, y1, v0]], [1, 0, 0]);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('aColor', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aGlow', new THREE.Float32BufferAttribute(this.glw, 3));
    g.setAttribute('aKind', new THREE.Float32BufferAttribute(this.knd, 1));
    g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    return g;
  }
}

// ---------------------------------------------------------------- a wall and what is on it
// A wall along the footprint edge p -> q (local [u, v]), facing `out`. Everything on it is placed in the
// wall's own terms: s along it (m), y up, d out of it (m).
function wallFrame(p, q, out) {
  const L = Math.hypot(q[0] - p[0], q[1] - p[1]), t = [(q[0] - p[0]) / L, (q[1] - p[1]) / L];
  const W = (s, y, d) => [p[0] + t[0] * s + out[0] * d, y, p[1] + t[1] * s + out[1] * d];
  return { L, t, out, W, o3: [out[0], 0, out[1]], t3: [t[0], 0, t[1]] };
}
// a block standing proud of the wall: s0..s1 along, y0..y1 up, d0..d1 out (front face and its four sides)
function relief(b, f, s0, s1, y0, y1, d0, d1) {
  const { W, o3, t3 } = f;
  b.face([W(s0, y0, d1), W(s1, y0, d1), W(s1, y1, d1), W(s0, y1, d1)], o3);
  b.face([W(s0, y1, d0), W(s1, y1, d0), W(s1, y1, d1), W(s0, y1, d1)], [0, 1, 0]);
  if (y0 > 0.05) b.face([W(s0, y0, d0), W(s1, y0, d0), W(s1, y0, d1), W(s0, y0, d1)], [0, -1, 0]);
  b.face([W(s0, y0, d0), W(s0, y0, d1), W(s0, y1, d1), W(s0, y1, d0)], t3.map((v) => -v));
  b.face([W(s1, y0, d0), W(s1, y0, d1), W(s1, y1, d1), W(s1, y1, d0)], t3);
}
// a window: dark glass a little proud of the brick (so the white surround stands round it), arched or square,
// lit at night or not
function windowGlass(b, f, s0, s1, y0, y1, arch, lit) {
  const { W, o3 } = f;
  // the glass reflects a little sky: slightly lighter at the top of each pane
  b.set('glass', GLASS, lit ? WINDOW_LIT.map((v) => v * (0.55 + 0.45 * lit)) : [0.02, 0.015, 0.01]);
  b.glowOf = null;
  const d = 0.03;
  // white-painted sashes: a centre post and a transom, so a window reads as a window close up
  const sash = () => {
    b.set('stone', [0.9, 0.9, 0.87], [0.05, 0.04, 0.03]);
    const c = (s0 + s1) / 2, top = arch ? y1 - (s1 - s0) / 2 : y1, tr = y0 + (top - y0) * 0.68;
    b.face([W(c - 0.05, y0, 0.05), W(c + 0.05, y0, 0.05), W(c + 0.05, top, 0.05), W(c - 0.05, top, 0.05)], o3);
    b.face([W(s0, tr - 0.05, 0.05), W(s1, tr - 0.05, 0.05), W(s1, tr + 0.05, 0.05), W(s0, tr + 0.05, 0.05)], o3);
  };
  if (!arch) {
    b.face([W(s0, y0, d), W(s1, y0, d), W(s1, y1, d), W(s0, y1, d)], o3);
    return sash();
  }
  const r = (s1 - s0) / 2, c = s0 + r, spring = y1 - r;
  b.face([W(s0, y0, d), W(s1, y0, d), W(s1, spring, d), W(s0, spring, d)], o3);
  const pts = [W(c, spring, d)];
  for (let k = 0; k <= 6; k++) {
    const a = (k / 6) * Math.PI;
    pts.push(W(c + Math.cos(a) * r, spring + Math.sin(a) * r, d));
  }
  b.face(pts, o3);
  sash();
}
// the floodlit wall's glow by height: strongest low down where the lamps are
const flood = (base, k = 1) => (p) => {
  const t = Math.max(0, 1 - p[1] / 26);
  return base.map((v) => v * k * (0.5 + 0.5 * t));
};

function dressWall(b, f, top, { seed = 0, plain = false, back = false } = {}) {
  const { L, W, o3 } = f;
  // the brick
  b.set('brick', BRICK.map((v) => v * (0.96 + 0.06 * hash(seed, 1))));
  b.glowOf = flood(FLOOD, back ? 0.35 : 1);
  b.face([W(0, 0, 0), W(L, 0, 0), W(L, top, 0), W(0, top, 0)], o3);
  if (L < 1.2) return;
  // the granite plinth and the white stone bands and cornice
  b.set('granite');
  b.glowOf = flood(FLOOD_STONE, back ? 0.3 : 0.8);
  relief(b, f, -0.12, L + 0.12, 0, 0.95, 0, 0.14);
  b.set('stone');
  b.glowOf = flood(FLOOD_STONE, back ? 0.35 : 1);
  const bands = [[5.25, 5.8, 0.12], [6.85, 7.05, 0.08], [10.95, 11.45, 0.12], [12.5, 12.7, 0.08], [15.95, 16.15, 0.06]];
  for (const [y0, y1, d] of bands) if (y1 < top - 0.8) relief(b, f, -0.1, L + 0.1, y0, y1, 0, d);
  relief(b, f, -0.35, L + 0.35, top - 0.75, top, 0, 0.38); // cornice
  relief(b, f, -0.2, L + 0.2, top - 1.05, top - 0.75, 0, 0.18);
  if (plain || L < 2.4) return;
  // windows, bay by bay
  const nb = Math.max(1, Math.round(L / 3.9)), bw = L / nb;
  for (let i = 0; i < nb; i++) {
    const c = (i + 0.5) * bw, k = seed * 131 + i * 7;
    const rows = [
      // [bottom, top, width, arched, surround]
      [1.45, 4.55, Math.min(1.7, bw * 0.48), true],
      [7.05, 9.95, Math.min(1.45, bw * 0.42), false],
      [12.7, 15.2, Math.min(1.35, bw * 0.4), false],
    ];
    for (let r = 0; r < rows.length; r++) {
      const [y0, y1, w, arch] = rows[r];
      if (y1 > top - 1.2) continue;
      const s0 = c - w / 2, s1 = c + w / 2;
      const lit = hash(k, r) < (back ? 0.45 : 0.72) ? 0.4 + 0.6 * hash(k, r + 9) : 0;
      windowGlass(b, f, s0, s1, y0, y1, arch, lit);
      b.set('stone');
      b.glowOf = flood(FLOOD_STONE, back ? 0.35 : 1);
      if (arch) {
        // the arch ring of white stone and its keystone
        const rr = w / 2, sp = y1 - rr;
        for (let a = 0; a < 6; a++) {
          const t0 = (a / 6) * Math.PI, t1 = ((a + 1) / 6) * Math.PI;
          const p0 = [c + Math.cos(t0) * (rr + 0.05), sp + Math.sin(t0) * (rr + 0.05)], p1 = [c + Math.cos(t1) * (rr + 0.05), sp + Math.sin(t1) * (rr + 0.05)];
          const q0 = [c + Math.cos(t0) * (rr + 0.32), sp + Math.sin(t0) * (rr + 0.32)], q1 = [c + Math.cos(t1) * (rr + 0.32), sp + Math.sin(t1) * (rr + 0.32)];
          b.face([W(p0[0], p0[1], 0.07), W(q0[0], q0[1], 0.07), W(q1[0], q1[1], 0.07), W(p1[0], p1[1], 0.07)], o3);
        }
        relief(b, f, c - 0.17, c + 0.17, y1 - 0.05, y1 + 0.42, 0, 0.12); // keystone
        relief(b, f, s0 - 0.12, s0, y0, sp, 0, 0.06);
        relief(b, f, s1, s1 + 0.12, y0, sp, 0, 0.06);
      } else {
        relief(b, f, s0 - 0.28, s1 + 0.28, y1, y1 + 0.4, 0, 0.12); // lintel
        relief(b, f, c - 0.15, c + 0.15, y1 + 0.4, y1 + 0.62, 0, 0.14); // keystone
        relief(b, f, s0 - 0.2, s1 + 0.2, y0 - 0.16, y0, 0, 0.1); // sill
        relief(b, f, s0 - 0.17, s0, y0, y1, 0, 0.06); // jambs
        relief(b, f, s1, s1 + 0.17, y0, y1, 0, 0.06);
      }
    }
  }
}
// white stone quoins up a corner of the brick (at s along the wall's frame, alternating long and short)
function quoins(b, f, s, dir, top) {
  b.set('stone');
  b.glowOf = flood(FLOOD_STONE);
  for (let y = 1.0, k = 0; y < top - 1.1; y += 0.62, k++) {
    const w = k % 2 ? 0.55 : 1.0;
    relief(b, f, dir > 0 ? s : s - w, dir > 0 ? s + w : s, y, y + 0.5, 0, 0.07);
  }
}

// ---------------------------------------------------------------- roofs
// A slate roof over a bar of the building: centre line from a to b (local [u, v]), half-width hw, eaves at
// y0, ridge at y1, hipped at both ends.
function barRoof(b, a, c, hw, y0, y1, { dormers = true, hipStart = true, hipEnd = true } = {}) {
  const L = Math.hypot(c[0] - a[0], c[1] - a[1]), t = [(c[0] - a[0]) / L, (c[1] - a[1]) / L], o = [-t[1], t[0]];
  const P = (s, w, y) => [a[0] + t[0] * s + o[0] * w, y, a[1] + t[1] * s + o[1] * w];
  const e = hw + 0.55, rise = y1 - y0, hip = hw; // hips at the slope of the sides
  const r0 = hipStart ? hip : -e + hip * 0, r1 = hipEnd ? L - hip : L + e;
  const s0 = hipStart ? -e * 0.3 : -e * 0.3, s1 = L + e * 0.3;
  b.set('slate');
  b.glowOf = null;
  b.glow = [0.025, 0.022, 0.02];
  const mid = [(a[0] + c[0]) / 2, y0 + rise / 3, (a[1] + c[1]) / 2];
  const eaveY = y0 - 0.25 * (e - hw);
  // the two long slopes
  b.faceAway([P(s0, e, eaveY), P(s1, e, eaveY), P(r1, 0, y1), P(r0, 0, y1)], mid);
  b.faceAway([P(s0, -e, eaveY), P(s1, -e, eaveY), P(r1, 0, y1), P(r0, 0, y1)], mid);
  // the hips (or gable-less ends)
  b.faceAway([P(s0, e, eaveY), P(s0, -e, eaveY), P(r0, 0, y1)], mid);
  b.faceAway([P(s1, e, eaveY), P(s1, -e, eaveY), P(r1, 0, y1)], mid);
  // lead ridge
  b.set('metal', [0.32, 0.33, 0.33]);
  const rw = 0.18;
  b.faceAway([P(r0, rw, y1 + 0.12), P(r1, rw, y1 + 0.12), P(r1, -rw, y1 + 0.12), P(r0, -rw, y1 + 0.12)], [mid[0], -100, mid[2]]);
  if (!dormers) return;
  // dormers down both slopes, and chimneys on the ridge
  const pitch = rise / hw;
  for (const side of [1, -1]) {
    for (let s = hip + 3; s < L - hip - 3; s += 7.8) {
      const w0 = hw - 2.6, yb = y0 + (hw - w0) * pitch; // where the dormer front meets the slope
      const yt = yb + 1.9, half = 0.85, depth = 2.2;
      b.set('stone');
      b.glowOf = flood(FLOOD_STONE, 0.5);
      // front (white-framed) and cheeks of slate
      const F = (ds, y, w) => P(s + ds, side * w, y);
      b.faceAway([F(-half, yb - 0.2, w0), F(half, yb - 0.2, w0), F(half, yt, w0), F(-half, yt, w0)], P(s, 0, yb));
      b.set('glass', GLASS, hash(s, side) < 0.5 ? WINDOW_LIT.map((v) => v * 0.6) : [0.02, 0.015, 0.01]);
      b.faceAway([F(-0.5, yb + 0.15, w0 + 0.03 * side * side), F(0.5, yb + 0.15, w0 + 0.03), F(0.5, yt - 0.35, w0 + 0.03), F(-0.5, yt - 0.35, w0 + 0.03)], P(s, 0, yb));
      b.set('slate');
      b.glow = [0.02, 0.018, 0.016];
      for (const sx of [-half, half]) b.faceAway([F(sx, yb - 0.2, w0), F(sx, yt, w0), F(sx, yt + depth * pitch * 0.2, w0 - depth)], P(s, 0, yb + 1));
      // its own little hipped roof
      const apex = F(0, yt + 0.9, w0 - 0.3);
      b.faceAway([F(-half - 0.15, yt, w0 + 0.15), F(half + 0.15, yt, w0 + 0.15), apex], P(s, 0, yb));
      b.faceAway([F(-half - 0.15, yt, w0 + 0.15), apex, F(0, yt + 0.6, w0 - depth)], P(s + 3, 0, yb));
      b.faceAway([F(half + 0.15, yt, w0 + 0.15), apex, F(0, yt + 0.6, w0 - depth)], P(s - 3, 0, yb));
    }
  }
  for (let s = hip + 6; s < L - hip - 2; s += 23.4) {
    const p = P(s, -1.2, 0);
    b.set('brick');
    b.glowOf = flood(FLOOD, 0.4);
    b.box(p[0] - 0.7, p[0] + 0.7, y1 - 2, y1 + 2.4, p[2] - 0.45, p[2] + 0.45, ['bottom']);
    b.set('stone');
    b.box(p[0] - 0.85, p[0] + 0.85, y1 + 2.4, y1 + 2.75, p[2] - 0.6, p[2] + 0.6, ['bottom']);
  }
}
// A pyramid-like hipped roof over a rectangle (u0..u1, v0..v1), eaves at y0, apex ridge at y1 (ridge along
// the longer side), with a finial.
function hipRoof(b, u0, u1, v0, v1, y0, y1, { finial = true, gableFront = false } = {}) {
  const e = 0.5, cu = (u0 + u1) / 2, cv = (v0 + v1) / 2, hu = (u1 - u0) / 2 + e, hv = (v1 - v0) / 2 + e;
  b.set('slate');
  b.glow = [0.025, 0.022, 0.02];
  const mid = [cu, y0 + 0.5, cv];
  const c = [[cu - hu, y0, cv - hv], [cu + hu, y0, cv - hv], [cu + hu, y0, cv + hv], [cu - hu, y0, cv + hv]];
  if (gableFront) {
    // ridge across the building (along v): a gable (pediment) to the front, hipped at the back
    const r0 = [cu, y1, cv + hv - 0.6], r1 = [cu, y1, cv - hv + hu];
    b.faceAway([c[0], c[3], r0, r1], mid);
    b.faceAway([c[1], c[2], r0, r1], mid);
    b.faceAway([c[0], c[1], r1], mid);
    // the pediment: brick with a white stone frame, set back under the overhang
    const pv = cv + hv - 0.6;
    b.set('brick');
    b.glowOf = flood(FLOOD, 1);
    b.face([[cu - hu + 0.6, y0, pv], [cu + hu - 0.6, y0, pv], [cu, y1 - 0.6, pv]], [0, 0, 1]);
    b.set('stone');
    b.glowOf = flood(FLOOD_STONE, 1);
    const fr = (p, q) => {
      const dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy), nx = -dy / l, ny = dx / l, w = 0.45;
      b.face([[p[0], p[1], pv + 0.12], [q[0], q[1], pv + 0.12], [q[0] + nx * w, q[1] + ny * w, pv + 0.12], [p[0] + nx * w, p[1] + ny * w, pv + 0.12]], [0, 0, 1]);
    };
    fr([cu + hu - 0.3, y0], [cu, y1 - 0.3]);
    fr([cu, y1 - 0.3], [cu - hu + 0.3, y0]);
    // an oculus in the pediment
    b.set('glass', GLASS, WINDOW_LIT.map((v) => v * 0.7));
    const oc = [];
    for (let k = 0; k < 10; k++) oc.push([cu + Math.cos((k / 10) * Math.PI * 2) * 0.9, y0 + (y1 - y0) * 0.38 + Math.sin((k / 10) * Math.PI * 2) * 0.9, pv + 0.05]);
    b.face(oc, [0, 0, 1]);
  } else {
    const ridge = Math.max(0, Math.abs(hu - hv));
    const along = hu > hv;
    const r0 = along ? [cu - ridge, y1, cv] : [cu, y1, cv - ridge], r1 = along ? [cu + ridge, y1, cv] : [cu, y1, cv + ridge];
    b.faceAway([c[0], c[1], r1, r0].map((p) => p), mid);
    b.faceAway([c[2], c[3], r0, r1], mid);
    b.faceAway(along ? [c[3], c[0], r0] : [c[0], c[1], r0], mid);
    b.faceAway(along ? [c[1], c[2], r1] : [c[2], c[3], r1], mid);
  }
  if (finial) {
    b.set('metal', [0.5, 0.46, 0.34]);
    b.box(cu - 0.15, cu + 0.15, y1 - 0.2, y1 + 2.4, cv - 0.15, cv + 0.15, ['bottom']);
  }
}

// ---------------------------------------------------------------- the domed pavilions
function dome(b, cu, cv) {
  const oct = (r, k) => {
    const a = Math.PI / 8 + (k * Math.PI) / 4;
    return [cu + Math.cos(a) * r, cv + Math.sin(a) * r];
  };
  const ring = (r, y) => Array.from({ length: 8 }, (_, k) => [...oct(r, k), y]).map(([u, v, y]) => [u, y, v]);
  const band = (r0, y0, r1, y1, kind, colour, glow) => {
    b.set(kind, colour);
    if (glow) b.glowOf = glow;
    else b.glow = [0.07, 0.055, 0.04]; // the domes catch the floodlights
    const A = ring(r0, y0), B = ring(r1, y1);
    for (let k = 0; k < 8; k++) b.faceAway([A[k], A[(k + 1) % 8], B[(k + 1) % 8], B[k]], [cu, (y0 + y1) / 2 - 50, cv]);
  };
  const centre = [cu, 0, cv];
  // the pavilion's own upper storey, an octagon of brick over the main cornice, then a short slate skirt
  // up to the drum
  const RP = 14.4, yp = 21.0;
  band(RP, CORNICE - 0.8, RP, yp, 'brick', BRICK, flood(FLOOD, 0.9));
  band(RP + 0.35, yp - 0.7, RP + 0.35, yp, 'stone', STONE, flood(FLOOD_STONE, 0.9));
  band(RP + 0.15, CORNICE + 0.6, RP + 0.15, CORNICE + 0.95, 'stone', STONE, flood(FLOOD_STONE, 0.9));
  for (let k = 0; k < 8; k++) {
    const p = oct(RP, k), q = oct(RP, k + 1), m = [(p[0] + q[0]) / 2 - cu, (p[1] + q[1]) / 2 - cv], l = Math.hypot(m[0], m[1]);
    const f = wallFrame(p, q, [m[0] / l, m[1] / l]), c = f.L / 2;
    for (const s of [c - 2.2, c + 2.2]) windowGlass(b, f, s - 0.6, s + 0.6, CORNICE + 1.2, yp - 1.0, true, 0.7);
    b.set('stone');
    b.glowOf = flood(FLOOD_STONE, 0.9);
    relief(b, f, -0.05, 0.6, CORNICE - 0.8, yp - 0.7, 0, 0.12); // corner pilaster
  }
  band(RP + 0.5, yp, 11.9, 22.8, 'slate');
  // the brick drum with a window on each face, white bands top and bottom
  const R = 11.7, y0 = 22.8, y1 = 28.4;
  band(R, y0, R, y1, 'brick', BRICK, flood(FLOOD, 0.8));
  band(R + 0.2, y0, R + 0.2, y0 + 0.5, 'stone', STONE, flood(FLOOD_STONE, 0.8));
  band(R + 0.35, y1 - 0.6, R + 0.35, y1, 'stone', STONE, flood(FLOOD_STONE, 0.8));
  b.set('stone');
  b.glowOf = flood(FLOOD_STONE, 0.8);
  for (let k = 0; k < 8; k++) {
    const p = oct(R + 0.2, k), q = oct(R + 0.2, k + 1);
    b.faceAway([[p[0], y1 - 0.6, p[1]], [q[0], y1 - 0.6, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]]], [cu, y1, cv]); // (cornice front)
    // window: arched, centred on the face
    const f = wallFrame(oct(R, k), oct(R, k + 1), (() => {
      const m = [(p[0] + q[0]) / 2 - cu, (p[1] + q[1]) / 2 - cv], l = Math.hypot(m[0], m[1]);
      return [m[0] / l, m[1] / l];
    })());
    const c = f.L / 2;
    windowGlass(b, f, c - 0.9, c + 0.9, y0 + 1.1, y1 - 1.2, true, 0.8);
    b.set('stone');
    b.glowOf = flood(FLOOD_STONE, 0.8);
    relief(b, f, c - 1.15, c - 0.9, y0 + 1.1, y1 - 1.9, 0, 0.08);
    relief(b, f, c + 0.9, c + 1.15, y0 + 1.1, y1 - 1.9, 0, 0.08);
    relief(b, f, c - 0.22, c + 0.22, y1 - 1.25, y1 - 0.65, 0, 0.12);
    // pilasters at the corners of the drum
    relief(b, f, -0.05, 0.4, y0 + 0.5, y1 - 0.6, 0, 0.15);
  }
  // the dome: eight slate panels, swelling then drawing in, with lead ribs on the angles
  const prof = [[R + 0.4, y1], [R - 0.1, 29.6], [10.7, 30.8], [9.2, 31.9], [7.2, 32.9], [4.9, 33.8], [2.4, 34.5]];
  for (let i = 0; i < prof.length - 1; i++) {
    band(prof[i][0], prof[i][1], prof[i + 1][0], prof[i + 1][1], 'slate', [0.2, 0.21, 0.23].map((v) => v * (1 + 0.05 * i)));
    // (the domes are floodlit too: a faint warm sheen on the slate at night)
  }
  b.set('metal', [0.48, 0.49, 0.46]);
  b.glow = [0.04, 0.035, 0.03];
  for (let k = 0; k < 8; k++) {
    const a = Math.PI / 8 + (k * Math.PI) / 4, ca = Math.cos(a), sa = Math.sin(a), tc = -sa, ts = ca, w = 0.22;
    for (let i = 0; i < prof.length - 1; i++) {
      const [r0, y0_] = prof[i], [r1, y1_] = prof[i + 1];
      const p0 = [cu + ca * (r0 + 0.12), y0_ + 0.05, cv + sa * (r0 + 0.12)], p1 = [cu + ca * (r1 + 0.12), y1_ + 0.05, cv + sa * (r1 + 0.12)];
      b.faceAway([[p0[0] + tc * w, p0[1], p0[2] + ts * w], [p0[0] - tc * w, p0[1], p0[2] - ts * w], [p1[0] - tc * w, p1[1], p1[2] - ts * w], [p1[0] + tc * w, p1[1], p1[2] + ts * w]], [cu, 0, cv]);
    }
  }
  // oculi (round dormers) on alternate panels of the dome
  for (let k = 0; k < 8; k += 1) {
    const a = (k * Math.PI) / 4, ca = Math.cos(a), sa = Math.sin(a), r = 10.6, y = 30.6;
    const c = [cu + ca * r, y, cv + sa * r], tc = -sa, ts = ca;
    b.set('stone');
    b.glowOf = null;
    b.glow = [0.08, 0.06, 0.04];
    const rim = [], glass = [];
    for (let j = 0; j < 10; j++) {
      const t = (j / 10) * Math.PI * 2;
      rim.push([c[0] + tc * Math.cos(t) * 0.85 + ca * 0.25, c[1] + Math.sin(t) * 0.85, c[2] + ts * Math.cos(t) * 0.85 + sa * 0.25]);
      glass.push([c[0] + tc * Math.cos(t) * 0.55 + ca * 0.3, c[1] + Math.sin(t) * 0.55, c[2] + ts * Math.cos(t) * 0.55 + sa * 0.3]);
    }
    b.face(rim, [ca, 0.25, sa]);
    b.set('glass', GLASS, WINDOW_LIT.map((v) => v * 0.6));
    b.face(glass, [ca, 0.25, sa]);
  }
  // the lantern, its cap and the finial
  band(2.0, 34.4, 2.0, 36.1, 'stone', STONE, flood(FLOOD_STONE, 0.6));
  band(2.4, 36.1, 0.3, 37.3, 'slate', [0.24, 0.25, 0.26]);
  b.set('metal', [0.52, 0.47, 0.33]);
  b.glow = [0.06, 0.05, 0.03];
  b.box(cu - 0.13, cu + 0.13, 37.2, 39.2, cv - 0.13, cv + 0.13, ['bottom']);
  b.box(cu - 0.35, cu + 0.35, 37.6, 37.9, cv - 0.35, cv + 0.35);
  void centre;
}
// small square turrets on the corners of a domed pavilion
function turret(b, u, v) {
  const h = 0.9;
  b.set('brick');
  b.glowOf = flood(FLOOD, 0.8);
  b.box(u - 1.5, u + 1.5, CORNICE - 0.5, CORNICE + 2.6, v - 1.5, v + 1.5, ['bottom']);
  b.set('stone');
  b.glowOf = flood(FLOOD_STONE, 0.8);
  b.box(u - 1.75, u + 1.75, CORNICE + 2.6, CORNICE + 3.0, v - 1.75, v + 1.75, ['bottom']);
  hipRoof(b, u - 1.5, u + 1.5, v - 1.5, v + 1.5, CORNICE + 3.0, CORNICE + 5.6 + h, { finial: true });
}

// ---------------------------------------------------------------- the whole building
function inPoly(u, v, ft) {
  let inside = false;
  for (let i = 0, j = ft.length - 2; i < ft.length; j = i, i += 2) {
    const ui = ft[i], vi = ft[i + 1], uj = ft[j], vj = ft[j + 1];
    if (vi > v !== vj > v && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) inside = !inside;
  }
  return inside;
}

export function stationGeometry(st) {
  return whole(stationGeometrySteps(st));
}
// The same in steps (a generator: a pause every few ms between walls and pieces), for a district built
// between frames (city.js).
function* stationGeometrySteps(st, due = pauses()) {
  const b = new Builder(st);
  const ft = st.ft, n = ft.length / 2, D = st.domes;
  // pavilions along the front: [u0, u1, v0, v1, wall top, roof top, kind]
  const PAV = [
    [49, 59, 0, 12, 20.2, 27.4, 'hip'], [D - 55.5, D - 46.5, 0, 12, 20.2, 27.4, 'hip'],
    [81, 87, 3, 13, 18.6, 23.4, 'hip'], [D - 87, D - 81, 3, 13, 18.6, 23.4, 'hip'],
    [93, 105, -11, 12, 20.6, 28.4, 'gable'],
  ];
  // ---- walls, dressed, all round the LOD2 footprint
  for (let i = 0; i < n; i++) {
    if (due()) yield 'station';
    const p = [ft[2 * i], ft[2 * i + 1]], q = [ft[2 * ((i + 1) % n)], ft[2 * ((i + 1) % n) + 1]];
    const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (L < 0.05) continue;
    let out = [(q[1] - p[1]) / L, -(q[0] - p[0]) / L];
    const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    if (inPoly(m[0] + out[0] * 0.3, m[1] + out[1] * 0.3, ft)) out = [-out[0], -out[1]];
    const f = wallFrame(p, q, out);
    // the back, facing the tracks: the same brick, fewer lights
    dressWall(b, f, CORNICE, { seed: i, back: out[1] < -0.5 });
    // quoins on the corners where the wall turns outwards
    const r = [ft[2 * ((i + 2) % n)], ft[2 * ((i + 2) % n) + 1]], t2 = [(r[0] - q[0]), (r[1] - q[1])];
    const turn = f.t[0] * t2[1] - f.t[1] * t2[0];
    if (L > 2 && Math.hypot(...t2) > 2 && Math.abs(turn) > 0.5 * Math.hypot(...t2) && !inPoly(q[0] + (out[0] - f.t[0]) * 0.8 + 0.01, q[1] + (out[1] - f.t[1]) * 0.8, ft) === false) quoins(b, f, L, -1, CORNICE);
  }
  // ---- the flat of the roof behind the parapets (slate), under everything else
  {
    const pts = [];
    for (let i = 0; i < n; i++) pts.push(ft[2 * i], ft[2 * i + 1]);
    const tris = Earcut.triangulate(pts, null, 2);
    b.set('slate');
    b.glow = [0.02, 0.018, 0.016];
    for (let i = 0; i < tris.length; i += 3) b.face([tris[i], tris[i + 1], tris[i + 2]].map((k) => [pts[2 * k], CORNICE - 0.02, pts[2 * k + 1]]), [0, 1, 0]);
  }
  // ---- the long roofs: the straight range, and the south wing bending back to the south-east
  barRoof(b, [-32, -0.5], [D + 39.5, -0.5], 10.5, CORNICE, RIDGE);
  barRoof(b, [-34, -1.5], [-70, -31], 10.2, CORNICE, RIDGE);
  // ---- pavilions: upper walls above the cornice, then their roofs
  for (const [u0, u1, v0, v1, top, roofTop, kind] of PAV) {
    if (due()) yield 'station';
    if (top > CORNICE + 0.3) {
      for (const [p, q] of [[[u0, v1], [u1, v1]], [[u1, v1], [u1, v0]], [[u0, v0], [u0, v1]], [[u1, v0], [u0, v0]]]) {
        const L = Math.hypot(q[0] - p[0], q[1] - p[1]), out = [(q[1] - p[1]) / L, -(q[0] - p[0]) / L];
        const f = wallFrame(p, q, inPoly((p[0] + q[0]) / 2 + out[0] * 0.3, (p[1] + q[1]) / 2 + out[1] * 0.3, [u0, v0, u1, v0, u1, v1, u0, v1]) ? [-out[0], -out[1]] : out);
        b.set('brick');
        b.glowOf = flood(FLOOD, 0.9);
        b.face([f.W(0, CORNICE - 0.8, 0), f.W(L, CORNICE - 0.8, 0), f.W(L, top, 0), f.W(0, top, 0)], f.o3);
        b.set('stone');
        b.glowOf = flood(FLOOD_STONE, 0.9);
        relief(b, f, -0.3, L + 0.3, top - 0.6, top, 0, 0.35);
        if (L > 5) for (let s = L / 4; s < L; s += L / 2) windowGlass(b, f, s - 0.6, s + 0.6, CORNICE + 0.3, top - 0.9, true, 0.7);
        quoins(b, f, 0, 1, top);
        quoins(b, f, L, -1, top);
      }
    }
    hipRoof(b, u0, u1, v0, v1, top, roofTop, { gableFront: kind === 'gable' });
  }
  // ---- the domed pavilions
  for (const cu of [0, D]) {
    if (due()) yield 'station';
    dome(b, cu, 2.5);
    for (const [du, dv] of [[-12.6, 19.5], [12.6, 19.5], [-12.6, -15.5], [12.6, -15.5]]) turret(b, cu + du, dv);
    // entrance canopy of glass and steel on the square
    b.set('canopy', CANOPY, [0.25, 0.2, 0.14]);
    b.box(cu - 9, cu + 9, 4.6, 4.75, 24.2, 31, ['bottom']);
    b.set('metal', STEEL, [0.06, 0.05, 0.04]);
    b.box(cu - 9.1, cu + 9.1, 4.3, 4.62, 24.2, 31.1, ['top']);
    for (const du of [-8.6, -3, 3, 8.6]) b.box(cu + du - 0.12, cu + du + 0.12, 0, 4.3, 30.5, 30.74, ['bottom', 'top']);
  }
  // ---- the platform roofs behind (city.lod2.station.sheds: PLATEAU's blocks over the tracks), open
  // underneath so that the trains show: metal roofing with a skylight down the middle and ribs across,
  // a fascia round the edge, lit from below at night, on two rows of columns
  for (const sh of st.sheds || []) {
    if (due()) yield 'station';
    shed(b, sh);
  }
  if (due()) yield 'station';
  return { geometry: b.geometry(), triangles: b.idx.length / 3 };
}

function shed(b, { h, p, front }) {
  const n = p.length / 2;
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (let i = 0; i < p.length; i += 2) { u0 = Math.min(u0, p[i]); u1 = Math.max(u1, p[i]); v0 = Math.min(v0, p[i + 1]); v1 = Math.max(v1, p[i + 1]); }
  const tris = Earcut.triangulate(p, null, 2), under = h - (front ? 0.35 : 0.7), vm = (v0 + v1) / 2, hw = (v1 - v0) / 2;
  // (on the square: white steel and glass, thin)
  if (front) b.set('canopy', [0.62, 0.69, 0.72], [0.2, 0.17, 0.12]);
  else b.set('metal', [0.55, 0.56, 0.57], [0.015, 0.015, 0.015]);
  for (let i = 0; i < tris.length; i += 3) b.face([tris[i], tris[i + 1], tris[i + 2]].map((k) => [p[2 * k], h, p[2 * k + 1]]), [0, 1, 0]);
  b.set('metal', [0.24, 0.25, 0.26], [0.22, 0.21, 0.18]);
  for (let i = 0; i < tris.length; i += 3) b.face([tris[i], tris[i + 1], tris[i + 2]].map((k) => [p[2 * k], under, p[2 * k + 1]]), [0, -1, 0]);
  b.set('stone', front ? [0.86, 0.86, 0.84] : [0.72, 0.72, 0.7], [0.08, 0.075, 0.06]);
  for (let i = 0; i < n; i++) {
    const a = [p[2 * i], p[2 * i + 1]], c = [p[2 * ((i + 1) % n)], p[2 * ((i + 1) % n) + 1]];
    const L = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (L < 0.05) continue;
    let out = [(c[1] - a[1]) / L, -(c[0] - a[0]) / L];
    if (inPoly((a[0] + c[0]) / 2 + out[0] * 0.2, (a[1] + c[1]) / 2 + out[1] * 0.2, p)) out = [-out[0], -out[1]];
    b.face([[a[0], h - (front ? 0.5 : 1.3), a[1]], [c[0], h - (front ? 0.5 : 1.3), c[1]], [c[0], h + 0.15, c[1]], [a[0], h + 0.15, a[1]]], [out[0], 0, out[1]]);
  }
  // skylight and ribs, where the middle of the roof is inside the outline
  for (let u = u0 + 2; !front && u < u1 - 2; u += 8) {
    if (!inPoly(u, vm, p) || !inPoly(u + 8, vm, p)) continue;
    b.set('canopy', [0.47, 0.56, 0.61], [0.12, 0.11, 0.09]);
    b.face([[u, h + 0.06, vm - hw * 0.14], [Math.min(u + 8, u1 - 2), h + 0.06, vm - hw * 0.14], [Math.min(u + 8, u1 - 2), h + 0.06, vm + hw * 0.14], [u, h + 0.06, vm + hw * 0.14]], [0, 1, 0]);
    b.set('metal', [0.42, 0.43, 0.44]);
    b.box(u - 0.15, u + 0.15, h, h + 0.2, vm - hw * 0.9, vm + hw * 0.9, ['bottom']);
  }
  b.set('metal', STEEL, [0.03, 0.03, 0.03]);
  const step = front ? 7.5 : 15;
  for (let u = u0 + (front ? 2 : 6); u < u1 - (front ? 1.5 : 4); u += step)
    for (const v of front ? [v0 + 1.2, v1 - 1.2] : [vm - hw * 0.45, vm + hw * 0.45]) if (inPoly(u, v, p)) b.box(u - (front ? 0.12 : 0.22), u + (front ? 0.12 : 0.22), 0, under, v - (front ? 0.12 : 0.22), v + (front ? 0.12 : 0.22), ['bottom', 'top']);
}

// Adds the station (city.lod2.station) to the scene as one mesh named 'tokyostation'. Returns it, or null.
export function addStation(scene, city) {
  return whole(addStationSteps(scene, city));
}
// The same in steps (a generator), for a district built between frames (city.js).
export function* addStationSteps(scene, city, due = pauses()) {
  const st = city.lod2?.station;
  if (!st) return null;
  const { geometry, triangles } = yield* stationGeometrySteps(st, due);
  const mesh = new THREE.Mesh(geometry, towerMaterial());
  mesh.name = 'tokyostation';
  mesh.userData.triangles = triangles;
  mesh.layers.enable(1); // casts sun shadows
  mesh.layers.enable(2); // a building: the contact map draws it (shadows.js ContactMap)
  scene.add(mesh);
  return mesh;
}
