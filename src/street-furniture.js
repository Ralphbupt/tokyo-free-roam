// What stands in Tokyo's streets: lamp posts under the street lights, traffic signals at the signalised
// junctions (vehicle heads on arms over the road, pedestrian heads at the crossings), utility poles with
// their overhead wires on the narrow streets, white guard pipes along the main roads, road signs, blue
// direction boards, bus stops, vending machines in pairs, parked bicycles near the stations.
//
// Everything is placed when the city loads, from the road map (city.roads, the same RoadGraph the traffic
// drives on), the building footprints and, where downloaded, OSM's own points (public/cities/<area>.street.json
// from tools/street-data.mjs: signals, bus stops, vending machines, bicycle parking). The placing is
// deterministic, so tools/export-blender.mjs gets the very same things (bakeStreet below).
//
// Drawing: one instanced mesh per kind (street-kit.js Placed), refilled with what is near the camera; the
// wires and guard pipes are one merged mesh each. Signals follow the traffic: an approach shows green while
// traffic.js lets it go (node.phase), and junctions the traffic is not using run on a clock.
//
// Rules of the place: keep-left (signal heads stand on the far left corner and reach over the left-hand
// lanes, facing the oncoming traffic; DRIVE_SIDE in handedness.js); overhead wires only on narrow streets
// and not in Marunouchi / Ginza / Omotesando, where the lines are buried; no real brands; no people.

import * as THREE from 'three';
import { Colliders } from './collide.js';
import { RoadGraph } from './traffic.js';
import { parkCars, paintFor } from './cars.js';
import { DRIVE_SIDE } from './handedness.js';
import { env, SHADER_COMMON, lightsMaterial } from './shaders.js';
import { Shape, Placed, PlacedGroup, streetMaterial, RECTS, SIGN } from './street-kit.js';
import { planSquaresSteps, SQUARE_KINDS } from './squares.js';
import { pauses, whole } from './steps.js';

// ---------------------------------------------------------------- helpers
const hash2 = (x, z, k = 0) => {
  let h = (Math.imul(Math.round(x * 10) | 0, 73856093) ^ Math.imul(Math.round(z * 10) | 0, 19349663) ^ Math.imul(k + 1, 83492791)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const yawOf = (fx, fz) => Math.atan2(fx, fz); // yaw that turns a shape's +z to face (fx, fz)
const len2 = (x, z) => Math.hypot(x, z) || 1;

// Road segments in a grid, for "is this on a carriageway?" and "which road is this beside?".
class RoadIndex {
  constructor(roads, cell = 40) {
    this.cell = cell;
    this.cells = new Map();
    this.segs = [];
    roads.forEach((r, ri) => {
      for (let i = 0; i + 3 < r.p.length; i += 2) {
        const raised = r.y ? Math.max(r.y[i / 2], r.y[i / 2 + 1]) > 0.3 : false;
        const s = { ax: r.p[i], az: r.p[i + 1], bx: r.p[i + 2], bz: r.p[i + 3], hw: r.w / 2, k: r.k, c: r.c ?? 9, raised, ri };
        this.segs.push(s);
        const pad = s.hw + 1;
        for (let x = Math.floor((Math.min(s.ax, s.bx) - pad) / cell); x <= Math.floor((Math.max(s.ax, s.bx) + pad) / cell); x++)
          for (let z = Math.floor((Math.min(s.az, s.bz) - pad) / cell); z <= Math.floor((Math.max(s.az, s.bz) + pad) / cell); z++) {
            const k = x * 65536 + z;
            let l = this.cells.get(k);
            if (!l) this.cells.set(k, (l = []));
            l.push(s);
          }
      }
    });
  }
  static dist(s, x, z) {
    const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / l2));
    return Math.hypot(x - s.ax - dx * t, z - s.az - dz * t);
  }
  near(x, z) { return this.cells.get(Math.floor(x / this.cell) * 65536 + Math.floor(z / this.cell)) || []; }
  // on a ground-level carriageway (k 0), or a crossing (k 2), within margin of its edge
  onCarriageway(x, z, margin = 0, crossings = true) {
    for (const s of this.near(x, z)) {
      if (s.raised || s.k === 1 || (s.k === 2 && !crossings)) continue;
      if (RoadIndex.dist(s, x, z) < s.hw + margin) return true;
    }
    return false;
  }
  nearest(x, z, pred) {
    let best = null, bd = Infinity;
    for (const s of this.near(x, z)) {
      if (pred && !pred(s)) continue;
      const d = RoadIndex.dist(s, x, z);
      if (d < bd) { bd = d; best = s; }
    }
    return best ? { s: best, d: bd } : null;
  }
}
// any track of the railway within r of (x, z)
class PointGrid {
  constructor(cell = 20) { this.cell = cell; this.m = new Map(); }
  add(x, z, v = true) {
    const k = Math.floor(x / this.cell) * 65536 + Math.floor(z / this.cell);
    let l = this.m.get(k);
    if (!l) this.m.set(k, (l = []));
    l.push([x, z, v]);
  }
  any(x, z, r) {
    const c = this.cell;
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++)
      for (let j = Math.floor((z - r) / c); j <= Math.floor((z + r) / c); j++)
        for (const p of this.m.get(i * 65536 + j) || []) if ((p[0] - x) ** 2 + (p[1] - z) ** 2 < r * r) return p;
    return null;
  }
}

// ---------------------------------------------------------------- shapes
const STEEL = [0.6, 0.62, 0.63], DARK = [0.2, 0.21, 0.22], WHITE = [0.86, 0.86, 0.84], CONCRETE = [0.64, 0.64, 0.61];
function roadLampShape(arm) {
  const s = new Shape();
  s.post(0, 0, 0, 8.0, 0.1, 0.065, STEEL, 6);
  if (arm > 0.4) s.box(-0.04, 7.86, 0, 0.04, 7.95, arm, STEEL);
  const z0 = Math.max(0, arm - 0.3), z1 = arm + 0.25;
  s.box(-0.17, 7.72, z0, 0.17, 7.92, z1, [0.3, 0.31, 0.32], '');
  // the lamp's face, looking down: warm or white light at night
  s.quad([-0.14, 7.71, z0 + 0.04], [0.14, 7.71, z0 + 0.04], [0.14, 7.71, z1 - 0.04], [-0.14, 7.71, z1 - 0.04], [0.9, 0.9, 0.85], null, [2.2, 1.8, 1.25, 0]);
  return s;
}
function pathLampShape() {
  const s = new Shape();
  s.post(0, 0, 0, 3.6, 0.07, 0.055, [0.24, 0.27, 0.26], 6);
  s.post(0, 0, 0, 0.24, 0.16, 0.115, DARK, 8);
  s.post(0, 0, 3.46, 3.63, 0.065, 0.19, DARK, 8);
  const g = [1.7, 1.35, 0.85, 0];
  for (const [a, b, c, d] of [
    [[-0.15, 3.62, 0.15], [0.15, 3.62, 0.15], [0.15, 4.0, 0.15], [-0.15, 4.0, 0.15]],
    [[0.15, 3.62, -0.15], [-0.15, 3.62, -0.15], [-0.15, 4.0, -0.15], [0.15, 4.0, -0.15]],
    [[0.15, 3.62, 0.15], [0.15, 3.62, -0.15], [0.15, 4.0, -0.15], [0.15, 4.0, 0.15]],
    [[-0.15, 3.62, -0.15], [-0.15, 3.62, 0.15], [-0.15, 4.0, 0.15], [-0.15, 4.0, -0.15]],
  ]) s.quad(a, b, c, d, [0.92, 0.9, 0.82], null, g);
  for (const x of [-0.15, 0.15]) for (const z of [-0.15, 0.15]) {
    s.box(x - 0.013, 3.6, z - 0.013, x + 0.013, 4.0, z + 0.013, DARK, '-y+y');
  }
  s.box(-0.2, 4.0, -0.2, 0.2, 4.08, 0.2, [0.22, 0.24, 0.23], '');
  return s;
}
// a steel pole one metre high (scaled to its height) and an arm one metre long along +x (scaled to length)
function poleShape() {
  const s = new Shape();
  s.post(0, 0, 0, 1, 0.1, 0.085, STEEL, 6);
  return s;
}
function armShape() {
  const s = new Shape();
  s.box(0, -0.06, -0.06, 1, 0.06, 0.06, STEEL);
  return s;
}
// a Japanese vehicle signal: a flat horizontal head, green on the left, amber, red on the right (seen by
// the driver it faces, along +z), each lens under a short visor
function signalHeadShape() {
  const s = new Shape(), body = [0.5, 0.53, 0.56];
  s.box(-0.66, -0.22, -0.1, 0.66, 0.22, 0.12, body, '');
  [-0.43, 0, 0.43].forEach((x, k) => {
    s.disc(x, 0, 0.125, 0.16, [0.05, 0.05, 0.05], 12, null, k);
    s.box(x - 0.19, 0.17, 0.12, x + 0.19, 0.2, 0.36, body, '');
  });
  return s;
}
function pedHeadShape() {
  const s = new Shape(), body = [0.5, 0.53, 0.56];
  s.box(-0.22, 0, -0.12, 0.22, 0.86, 0.1, body, '');
  // two square lenses: red (stop) above, green (walk) below; plain squares (no figures)
  s.quad([-0.16, 0.48, 0.105], [0.16, 0.48, 0.105], [0.16, 0.8, 0.105], [-0.16, 0.8, 0.105], [0.05, 0.05, 0.05], null, null, 3);
  s.quad([-0.16, 0.06, 0.105], [0.16, 0.06, 0.105], [0.16, 0.38, 0.105], [-0.16, 0.38, 0.105], [0.05, 0.05, 0.05], null, null, 4);
  return s;
}
// a concrete utility pole: yellow-and-black guard at the foot, two crossarms with insulators across the
// street (along z), and on some a pair of transformers
export const WIRE_POINTS = [[0, 11.42, -0.72], [0, 11.42, 0.0], [0, 11.42, 0.72], [0, 10.52, -0.6], [0, 10.52, 0.6], [0, 6.7, 0.24], [0, 6.25, 0.24]];
function utilityPoleShape(transformer, lamp = false) {
  const s = new Shape();
  if (lamp) {
    // a small street light on the pole, reaching over the street (+z): the back streets' only lighting
    s.box(-0.03, 6.0, 0, 0.03, 6.06, 0.9, [0.5, 0.52, 0.53]);
    s.box(-0.1, 5.9, 0.7, 0.1, 6.02, 1.05, [0.8, 0.8, 0.78], '');
    s.quad([-0.08, 5.89, 0.72], [0.08, 5.89, 0.72], [0.08, 5.89, 1.03], [-0.08, 5.89, 1.03], [0.9, 0.9, 0.9], null, [2.0, 1.9, 1.7, 0]);
  }
  s.post(0, 0, 1.9, 12.2, 0.17, 0.12, CONCRETE, 6);
  s.post(0, 0, 0, 1.0, 0.19, 0.185, [0.9, 0.74, 0.08], 6, false);
  s.post(0, 0, 1.0, 1.25, 0.185, 0.182, [0.08, 0.08, 0.08], 6, false);
  s.post(0, 0, 1.25, 1.9, 0.182, 0.175, [0.9, 0.74, 0.08], 6, false);
  s.box(-0.05, 11.24, -0.85, 0.05, 11.34, 0.85, [0.42, 0.44, 0.45]);
  s.box(-0.05, 10.34, -0.72, 0.05, 10.44, 0.72, [0.42, 0.44, 0.45]);
  for (const z of [-0.72, 0, 0.72]) s.box(-0.035, 11.34, z - 0.035, 0.035, 11.44, z + 0.035, [0.92, 0.92, 0.9], '-y-x');
  s.box(-0.05, 6.15, 0.12, 0.05, 6.75, 0.28, [0.3, 0.3, 0.3]); // the cable bracket
  if (transformer) {
    for (const x of [-0.42, 0.42]) {
      s.post(x, -0.32, 7.6, 8.75, 0.27, 0.27, [0.7, 0.72, 0.71], 6);
      s.box(Math.min(0, x), 8.1, -0.06, Math.max(0, x), 8.2, 0.06, [0.42, 0.44, 0.45]);
    }
  }
  return s;
}
// a sign on a short pole; plate: 'disc' | 'tri' | 'rect' with an atlas rectangle
function signShape(plate, rect, h = 2.6, size = 0.6) {
  const s = new Shape();
  s.post(0, 0, 0, h + 0.1, 0.035, 0.035, [0.75, 0.76, 0.77], 6);
  const r = size / 2, y = h - r, z = 0.05;
  const uv = (fx, fy) => [rect[0] + (rect[2] - rect[0]) * fx, rect[1] + (rect[3] - rect[1]) * fy];
  if (plate === 'rect') {
    s.quad([-r, y - r * 0.55, z], [r, y - r * 0.55, z], [r, y + r * 0.55, z], [-r, y + r * 0.55, z], [1, 1, 1], [rect[0], rect[1] + (rect[3] - rect[1]) * 0.22, rect[2], rect[3] - (rect[3] - rect[1]) * 0.22]);
  } else {
    // the picture's own shape, so no black corners: a disc, or the inverted triangle of 止まれ
    const pts = plate === 'tri' ? [[-0.94, 0.84], [0.94, 0.84], [0, -0.85]] : Array.from({ length: 16 }, (_, k) => [Math.cos((k / 16) * Math.PI * 2) * 0.94, Math.sin((k / 16) * Math.PI * 2) * 0.94]);
    const c0 = s.vert(0, y, z, 0, 0, 1, [1, 1, 1], uv(0.5, 0.5));
    const first = s.n;
    for (const [px, py] of pts) s.vert(px * r, y + py * r, z, 0, 0, 1, [1, 1, 1], uv(0.5 + px / 2, 0.5 + py / 2 * (plate === 'tri' ? 1 : 1)));
    for (let k = 0; k < pts.length; k++) s.idx.push(c0, first + k, first + ((k + 1) % pts.length));
    // grey back
    const b0 = s.vert(0, y, z - 0.01, 0, 0, -1, [0.6, 0.6, 0.6]);
    const bf = s.n;
    for (const [px, py] of pts) s.vert(px * r, y + py * r, z - 0.01, 0, 0, -1, [0.6, 0.6, 0.6]);
    for (let k = 0; k < pts.length; k++) s.idx.push(b0, bf + ((k + 1) % pts.length), bf + k);
  }
  return s;
}
// the triangle's picture needs its own uv: the atlas cell is 128 px with the triangle from (4,10)-(124,10)-(64,118)
function stopSignShape() {
  const rect = RECTS.sign(SIGN.stop);
  return signShape('tri', rect, 2.3, 0.8);
}
// a blue direction board 4 m x 1.4 m (its picture: one of the district's boards), its centre at the origin
function boardShape() {
  const s = new Shape(), rect = RECTS.board(0);
  s.quad([-2.0, -0.69, 0.06], [2.0, -0.69, 0.06], [2.0, 0.69, 0.06], [-2.0, 0.69, 0.06], [1, 1, 1], rect, [0.12, 0.12, 0.12, 0]);
  s.box(-2.02, -0.71, -0.04, 2.02, 0.71, 0.055, [0.55, 0.57, 0.6], '+z');
  return s;
}
// a vending machine, its front on z = 0 and its back against the wall at z = -0.75; the front's picture is
// lit (a little by day, fully at night)
function vendingShape() {
  const s = new Shape(), body = [1, 1, 1];
  s.box(-0.5, 0, -0.75, 0.5, 1.83, 0, body, '-y+z');
  s.quad([-0.5, 0, 0], [0.5, 0, 0], [0.5, 1.83, 0], [-0.5, 1.83, 0], [1, 1, 1], RECTS.vending(0), [0.95, 0.95, 1.0, 0.3], 7);
  // Side door seam, recessed cooling slots and a rubber plinth.
  const sideStrip = (bottom, top, rear, front, tone) => {
    for (const x of [-0.503, 0.503]) {
      const [a, b] = x > 0 ? [front, rear] : [rear, front];
      s.quad([x, bottom, a], [x, bottom, b], [x, top, b], [x, top, a], [tone, tone, tone]);
    }
  };
  sideStrip(0, 0.085, -0.75, 0, 0.16);
  sideStrip(0.085, 1.83, -0.096, -0.08, 0.48);
  for (let i = 0; i < 5; i++) sideStrip(0.18 + i * 0.045, 0.205 + i * 0.045, -0.61, -0.23, 0.25);
  s.box(-0.52, 1.83, -0.77, 0.52, 1.9, 0.04, body, '-y');
  return s;
}
// a parked bicycle, its length along x, standing on its stand
function bicycleShape() {
  const s = new Shape(), frame = [1, 1, 1], tyre = [0.08, 0.08, 0.08];
  for (const x of [-0.53, 0.53]) {
    s.disc(x, 0.34, 0.012, 0.34, tyre, 8, null, -1, 1);
    s.disc(x, 0.34, -0.012, 0.34, tyre, 8, null, -1, -1);
  }
  const bar = (x0, y0, x1, y1, c, r = 0.022) => {
    const m = new THREE.Matrix4(), dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy);
    m.makeRotationZ(Math.atan2(dy, dx)).setPosition(x0, y0, 0);
    const o = new Shape();
    o.box(0, -r, -r, l, r, r, c, '');
    s.merge(o, m);
  };
  bar(-0.53, 0.34, -0.05, 0.36, frame);
  bar(-0.05, 0.36, 0.45, 0.72, frame);
  bar(-0.53, 0.34, -0.12, 0.8, frame);
  bar(-0.12, 0.8, 0.45, 0.72, frame);
  bar(0.53, 0.34, 0.45, 0.95, frame);
  bar(-0.2, 0.86, -0.02, 0.88, [0.1, 0.1, 0.1], 0.05); // saddle
  s.box(0.38, 0.92, -0.28, 0.48, 0.97, 0.28, [0.15, 0.15, 0.15], ''); // handlebar
  s.box(0.48, 0.7, -0.17, 0.82, 0.9, 0.17, [0.2, 0.2, 0.2], ''); // the basket at the front (mamachari)
  return s;
}
function busStopShape(shelter) {
  const s = new Shape();
  s.post(0, 0, 0, 2.6, 0.04, 0.04, [0.8, 0.8, 0.8], 6);
  const rect = RECTS.sign(SIGN.bus), r = 0.3, y = 2.35;
  const uv = (fx, fy) => [rect[0] + (rect[2] - rect[0]) * fx, rect[1] + (rect[3] - rect[1]) * fy];
  for (const side of [1, -1]) {
    const c0 = s.vert(0, y, 0.05 * side, 0, 0, side, [1, 1, 1], uv(0.5, 0.5));
    const f = s.n;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      s.vert(Math.cos(a) * r, y + Math.sin(a) * r, 0.05 * side, 0, 0, side, [1, 1, 1], uv(0.5 + Math.cos(a) * 0.47 * side, 0.5 + Math.sin(a) * 0.47));
    }
    for (let k = 0; k < 16; k++) side > 0 ? s.idx.push(c0, f + k, f + ((k + 1) % 16)) : s.idx.push(c0, f + ((k + 1) % 16), f + k);
  }
  s.box(-0.22, 1.0, -0.06, 0.22, 1.6, 0.06, [0.92, 0.92, 0.9], ''); // timetable
  // Recessed timetable, turquoise route header and alternating service rows.
  s.box(-0.22, 1.49, -0.065, 0.22, 1.6, 0.07, [0.05, 0.41, 0.43], '');
  for (let j = 0; j < 6; j++) {
    const y = 1.06 + 0.068 * j;
    s.quad([-0.17,y,0.063],[0.15,y,0.063],[0.15,y+0.023,0.063],[-0.17,y+0.023,0.063], j % 2 ? STEEL : DARK);
  }
  if (shelter) {
    // a glass-backed shelter behind the stop (towards -z, away from the road), roof lit at night
    s.box(-1.9, 2.45, -1.7, 1.9, 2.55, -0.25, [0.75, 0.77, 0.78], '');
    s.quad([-1.9, 2.44, -0.3], [1.9, 2.44, -0.3], [1.9, 2.44, -1.6], [-1.9, 2.44, -1.6], [0.9, 0.9, 0.9], null, [1.1, 1.05, 0.95, 0]);
    for (const x of [-1.85, 1.85]) s.box(x - 0.04, 0, -1.65, x + 0.04, 2.45, -1.55, [0.6, 0.62, 0.63], '');
    s.box(-1.85, 0.25, -1.62, 1.85, 2.3, -1.58, [0.55, 0.62, 0.66], ''); // the back panel (glass, seen as grey)
    s.box(-1.9, 2.45, -0.25, 1.9, 2.52, -0.226, [0.03, 0.48, 0.46]);
    for (const x of [-1.15, 1.15]) s.box(x - 0.05, 0, -1.49, x + 0.05, 0.45, -1.19, DARK);
    for (let j = 0; j < 3; j++) {
      const z = -1.52 + j * 0.126;
      s.box(-1.4, 0.42, z, 1.4, 0.48, z + 0.115, [0.59, 0.4, 0.25], '');
    }
  }
  return s;
}


// ---------------------------------------------------------------- the squares' pieces (src/squares.js)
function bollardShape() {
  const s = new Shape();
  s.post(0, 0, 0, 0.78, 0.1, 0.1, [0.72, 0.73, 0.74], 8);
  s.post(0, 0, 0.78, 0.86, 0.1, 0.06, [0.3, 0.31, 0.32], 8);
  return s;
}
function benchShape() {
  const s = new Shape();
  s.box(-0.9, 0, -0.22, 0.9, 0.38, 0.22, [0.6, 0.6, 0.58]); // granite block
  for (let i = 0; i < 4; i++) {
    const z = -0.21 + i * 0.11;
    s.box(-0.88, 0.38, z, 0.88, 0.44, z + 0.097, i % 2 ? [0.53, 0.36, 0.22] : [0.46, 0.31, 0.19]);
  }
  return s;
}
function planterShape() {
  const s = new Shape();
  s.box(-1, 0, -0.5, 1, 0.6, 0.5, [0.56, 0.55, 0.53]);
  s.box(-0.92, 0.6, -0.42, 0.92, 0.66, 0.42, [0.22, 0.2, 0.16], '');
  // Clipped shrubs, with alternating warm new growth and shaded lower foliage.
  for (let j = 0; j < 5; j++) {
    const x = (j - 2) * 0.36, z = j % 2 ? -0.09 : 0.09, h = j % 2 ? 1.09 : 0.97;
    s.post(x, z, 0.64, h - 0.1, 0.18, 0.29, [0.13, 0.32, 0.19], 7, false);
    s.post(x, z, h - 0.1, h, 0.29, 0.17, j % 2 ? [0.33, 0.52, 0.21] : [0.22, 0.45, 0.24], 7);
    for (const dx of [-0.08, 0.075]) s.post(x + dx, z - dx, h, h + 0.045, 0.025, 0.052, j % 2 ? [1, 0.73, 0.49] : [0.96, 0.48, 0.58], 5);
  }
  return s;
}
function lampColumnShape() {
  const s = new Shape();
  s.post(0, 0, 0, 5.6, 0.09, 0.07, [0.24, 0.25, 0.26], 8);
  const g = [1.7, 1.42, 0.95, 0];
  s.post(0, 0, 5.6, 6.25, 0.17, 0.17, [0.95, 0.92, 0.85], 8, false);
  for (let k = s.glow.length - 4 * 18; k < s.glow.length; k += 4) s.glow.splice(k, 4, ...g);
  s.post(0, 0, 6.25, 6.35, 0.2, 0.12, [0.24, 0.25, 0.26], 8);
  return s;
}
// Ginza's lamp: a dark bronze column with a crossbar and two globes, a third on top
function ginzaLampShape() {
  const s = new Shape(), bronze = [0.2, 0.17, 0.12], g = [2.1, 1.72, 1.15, 0.04];
  s.post(0, 0, 0, 0.5, 0.16, 0.12, bronze, 8);
  s.post(0, 0, 0.5, 4.9, 0.08, 0.07, bronze, 8);
  s.box(-0.62, 4.55, -0.04, 0.62, 4.63, 0.04, bronze, '');
  const globe = (x, y0, y1, r) => {
    const n0 = s.glow.length;
    s.post(x, 0, y0, y1, r, r * 0.8, [0.96, 0.94, 0.88], 8);
    for (let k = n0; k < s.glow.length; k += 4) s.glow.splice(k, 4, ...g);
  };
  globe(-0.6, 4.2, 4.62, 0.17);
  globe(0.6, 4.2, 4.62, 0.17);
  globe(0, 4.95, 5.4, 0.18);
  s.post(0, 0, 5.4, 5.55, 0.08, 0.02, bronze, 6);
  return s;
}
// a low basin of still water, one metre square (scaled to its length and width)
function poolShape() {
  const s = new Shape();
  s.box(-0.5, 0, -0.5, 0.5, 0.42, 0.5, [0.6, 0.6, 0.58]);
  s.quad([-0.47, 0.43, 0.42], [0.47, 0.43, 0.42], [0.47, 0.43, -0.42], [-0.47, 0.43, -0.42], [0.1, 0.15, 0.19]);
  return s;
}
function flagpoleShape() {
  const s = new Shape();
  s.post(0, 0, 0, 11, 0.07, 0.05, [0.9, 0.9, 0.9], 8);
  const blue = [0.12, 0.2, 0.42];
  s.quad([0.06, 7.2, 0], [1.0, 7.2, 0], [1.0, 10.6, 0], [0.06, 10.6, 0], blue);
  s.quad([1.0, 7.2, 0], [0.06, 7.2, 0], [0.06, 10.6, 0], [1.0, 10.6, 0], blue);
  return s;
}
// an entrance canopy, one metre wide (scaled along the wall) and deep (scaled out from it): a steel roof,
// lit glass underneath, slim columns at its front corners
function canopyShape() {
  const s = new Shape(), steel = [0.42, 0.43, 0.44];
  s.box(-0.5, 4.1, -0.5, 0.5, 4.35, 0.5, steel, '-y');
  s.quad([-0.48, 4.09, 0.48], [-0.48, 4.09, -0.48], [0.48, 4.09, -0.48], [0.48, 4.09, 0.48], [0.8, 0.8, 0.78], null, [0.9, 0.8, 0.6, 0]);
  for (const x of [-0.47, 0.47]) s.box(x - 0.012, 0, 0.44, x + 0.012, 4.1, 0.47, steel, '-y');
  return s;
}

// ---------------------------------------------------------------- wires (ribbons that face the camera)
// Each wire is a strip of points along a sagging curve; the vertex shader turns every pair into a ribbon
// facing the camera, never thinner than about a pixel, and fades it by how much of that pixel it really
// covers, so thin wires neither vanish nor crawl in motion. Beyond ~450 m they fade out.
function wireMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uViewH: { value: 720 } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 aTan;
      attribute vec2 aSide; // x: -1 / +1 the ribbon's two edges, y: radius (m)
      uniform float uViewH;
      varying float vCover;
      varying vec3 vWorld;
      void main() {
        vec3 p = (modelMatrix * vec4(position, 1.0)).xyz; // (a district's group may sit at an offset: src/district.js)
        vec3 toCam = cameraPosition - p;
        float d = length(toCam);
        if (d > 470.0) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; } // beyond the fade: nothing to draw
        vec3 side = normalize(cross(aTan, toCam / d) + vec3(0.0, 1e-5, 0.0));
        float px = d * 2.0 / (projectionMatrix[1][1] * uViewH); // metres per pixel at this distance
        float w = max(aSide.y, 0.6 * px);
        vCover = aSide.y / w * (1.0 - smoothstep(320.0, 460.0, d));
        p += side * aSide.x * w;
        vWorld = p;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSkyCol, uSunCol, uFogCol;
      uniform float uFogDensity, uNight;
      varying float vCover;
      varying vec3 vWorld;
      void main() {
        vec3 col = vec3(0.07, 0.07, 0.075) * (uSkyCol + uSunCol * 0.5);
        float f = length(cameraPosition - vWorld) * uFogDensity;
        col = mix(col, uFogCol, 1.0 - exp(-f * f));
        if (vCover < 0.004) discard;
        gl_FragColor = vec4(col, clamp(vCover, 0.0, 1.0) * 0.92);
      }`,
  });
}
class Wires {
  constructor() { this.curves = []; }
  // a sagging wire from a to b ([x, y, z]); r its radius; segs pieces along it
  add(a, b, sag, r, segs = 6) { this.curves.push([a, b, sag, r, segs]); }
  static point(c, t) {
    const [a, b, sag] = c;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - 4 * sag * t * (1 - t), a[2] + (b[2] - a[2]) * t];
  }
  mesh() {
    if (!this.curves.length) return null;
    const pos = [], tan = [], side = [], idx = [];
    let n = 0;
    for (const c of this.curves) {
      const segs = c[4], r = c[3], pts = [];
      for (let i = 0; i <= segs; i++) pts.push(Wires.point(c, i / segs));
      for (let i = 0; i <= segs; i++) {
        const p = pts[i], q = pts[Math.min(segs, i + 1)], o = pts[Math.max(0, i - 1)];
        const tx = q[0] - o[0], ty = q[1] - o[1], tz = q[2] - o[2], l = Math.hypot(tx, ty, tz) || 1;
        for (const sd of [-1, 1]) {
          pos.push(p[0], p[1], p[2]);
          tan.push(tx / l, ty / l, tz / l);
          side.push(sd, r);
        }
        if (i < segs) {
          const v = n + 2 * i;
          idx.push(v, v + 1, v + 3, v, v + 3, v + 2);
        }
      }
      n += 2 * (segs + 1);
    }
    this.pos = pos; this.tan = tan; this.side = side; this.idx = idx; this.n = n;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('aTan', new THREE.Float32BufferAttribute(this.tan, 3));
    g.setAttribute('aSide', new THREE.Float32BufferAttribute(this.side, 2));
    g.setIndex(this.n > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    const m = new THREE.Mesh(g, wireMaterial());
    m.frustumCulled = false;
    m.name = 'Overhead wires';
    m.renderOrder = 5;
    return m;
  }
  // real tubes, for Blender
  tubes(sides = 3, segs = 6) {
    const s = new Shape(), col = [0.06, 0.06, 0.06];
    for (const c of this.curves) {
      const r = c[3], pts = [];
      for (let i = 0; i <= segs; i++) pts.push(new THREE.Vector3(...Wires.point(c, i / segs)));
      const dir = new THREE.Vector3().subVectors(pts[segs], pts[0]).normalize();
      const u = new THREE.Vector3(0, 1, 0).cross(dir).normalize(), w = new THREE.Vector3().crossVectors(dir, u);
      if (u.lengthSq() < 0.5) u.set(1, 0, 0);
      const base = s.n;
      for (const p of pts)
        for (let k = 0; k < sides; k++) {
          const ang = (k / sides) * Math.PI * 2, c = Math.cos(ang), sn = Math.sin(ang);
          const nx = u.x * c + w.x * sn, ny = u.y * c + w.y * sn, nz = u.z * c + w.z * sn;
          s.vert(p.x + nx * r, p.y + ny * r, p.z + nz * r, nx, ny, nz, col);
        }
      for (let i = 0; i < segs; i++)
        for (let k = 0; k < sides; k++) {
          const a0 = base + i * sides + k, a1 = base + i * sides + ((k + 1) % sides);
          s.idx.push(a0, a1, a1 + sides, a0, a1 + sides, a0 + sides);
        }
    }
    return s;
  }
}

// ---------------------------------------------------------------- guard pipes (ガードパイプ)
// White guard pipes along the kerbs of the main roads: in the game a strip of upright quads whose shader
// draws the posts (every 2 m) and two rails, box-filtered so that from afar they fade to a faint line
// instead of crawling; for Blender, real rods and posts (bakeStreet).
function guardMaterial() {
  const m = new THREE.ShaderMaterial({
    uniforms: { ...env },
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: true,
    vertexShader: /* glsl */ `
      attribute vec2 aRail; // along (m), height (m)
      attribute vec3 aNor;
      varying vec2 vRail;
      varying vec3 vWorld, vNormal;
      void main() {
        vRail = aRail; vNormal = aNor;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${SHADER_COMMON}
      varying vec2 vRail;
      varying vec3 vWorld, vNormal;
      float cover(float d, float hw, float px) { return clamp(min(d + 0.5 * px, hw) - max(d - 0.5 * px, -hw), 0.0, px) / px; }
      void main() {
        float a = vRail.x, h = vRail.y;
        float pa = fwidth(a) + 1e-4, ph = fwidth(h) + 1e-4;
        float post = cover(abs(fract(a / 2.0 + 0.5) - 0.5) * 2.0, 0.03, pa) * step(h, 0.83);
        float top = cover(h - 0.8, 0.032, ph), mid = cover(h - 0.48, 0.026, ph);
        float c = max(post, max(top, mid));
        if (c < 0.02) discard;
        vec3 n = normalize(vNormal);
        if (!gl_FrontFacing) n = -n;
        // a round pipe: lighter on top, darker underneath
        float shade = top > mid ? 0.82 + 0.25 * clamp((h - 0.8) / 0.032, -1.0, 1.0) : 0.8 + 0.2 * clamp((h - 0.48) / 0.026, -1.0, 1.0);
        vec3 base = vec3(0.86, 0.87, 0.86) * mix(1.0, shade, step(post, 0.5));
        vec3 col = base * lambert(normalize(mix(n, vec3(0.0, 1.0, 0.0), 0.35)), vWorld);
        gl_FragColor = vec4(applyFog(col, vWorld), c);
      }`,
  });
  return m;
}

const PLACED_KINDS = ['roadLamp', 'roadLampShort', 'pathLamp', 'pole', 'arm', 'head', 'pedHead', 'upole', 'upoleT', 'upoleL', 'stopSign', 'sign', 'board', 'vending', 'bicycle', 'busStop', 'busShelter', ...SQUARE_KINDS];
function boundsOf(shape) {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < shape.pos.length; i += 3)
    for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], shape.pos[i + k]); b[k + 3] = Math.max(b[k + 3], shape.pos[i + k]); }
  return b;
}

// ---------------------------------------------------------------- the plan
// What goes where, worked out once (the game and the Blender export both call this).
// opts: { lamps: [x, y, z, ...] the street lights (city.js), street: <area>.street.json or null, area: key }
export function planStreet(city, opts = {}) {
  return whole(planStreetSteps(city, opts));
}

// The plan in steps (a generator: each yield is a pause in the work, every few ms), for a district built
// between frames while flying (src/district.js); planStreet() runs it through at once.
export function* planStreetSteps(city, opts = {}) {
  const t0 = performance.now(), due = pauses();
  let sweptOff = 0;
  const area = city.meta.key || 'shibuya';
  const street = opts.street || { sig: [], bus: [], vend: [], bike: [], post: [], lots: [] };
  const colliders = opts.colliders || new Colliders(city.buildings);
  // the dressed squares and Ginza (src/squares.js); their trees join the city's (once), before anything
  // below looks at where the trees are
  const squares = yield* planSquaresSteps(city, street, colliders);
  yield "squares";
  if (!city._squareTrees) {
    city._squareTrees = true;
    for (let i = 0; i < squares.trees.length; i += 3) {
      city.trees.push(+squares.trees[i].toFixed(1), +squares.trees[i + 1].toFixed(1), +squares.trees[i + 2].toFixed(2));
      if (city.treeKinds) city.treeKinds.push(3); // zelkova (src/tree-kinds.js)
    }
  }
  // walls something can be fixed to (wires, vending machines): the extruded outlines only. Where PLATEAU's
  // LOD2 shape stands instead (l2), its real walls may be set back from the outline, so nothing attaches there.
  yield 'trees';
  const walls = city.buildings.some((b) => b.l2) ? new Colliders(city.buildings.filter((b) => !b.l2)) : colliders;
  yield 'walls';
  const roads = new RoadIndex(city.roads);
  yield 'roads';
  const graph = opts.graph || new RoadGraph(city.roads);
  yield 'graph';
  const rails = new PointGrid(20);
  for (const t of city.rails?.t || []) for (let i = 0; i < t.p.length; i += 2) rails.add(t.p[i], t.p[i + 1]);
  const trees = new PointGrid(10);
  for (let i = 0; i < city.trees.length; i += 3) trees.add(city.trees[i], city.trees[i + 1]);
  yield 'trees';
  const taken = new PointGrid(10); // everything placed so far, so that things do not stand in each other
  const building = (x, z, r = 0.2, top = 3) => colliders.hit(x, z, 0.05, top, r);
  const onRails = (x, z) => !!rails.any(x, z, 3.2);
  // free ground for something r across at (x, z): no building, carriageway, rails, tree trunk or other thing
  // (never closer than 0.3 m to a carriageway or crossing: everything stands on the pavement behind the kerb)
  const free = (x, z, r = 0.3, top = 3, margin = 0.3) =>
    !building(x, z, r, top) && !roads.onCarriageway(x, z, Math.max(margin, r + 0.2)) && !onRails(x, z) && !trees.any(x, z, r + 0.5) && !taken.any(x, z, r + 0.35) && !inBox(x, z, r);
  // the street signs' boxes (city.signs, tools/signage.mjs), for keeping wires off them
  const signBoxes = new PointGrid(10), sd = city.signs?.d || [];
  for (let i = 0; i < sd.length; i += 10) if (sd[i] < 4.5) signBoxes.add(sd[i + 2], sd[i + 4], i);
  const signHit = (x, y, z, pad = 0.35) => {
    const c = signBoxes.cell;
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (const [, , i] of signBoxes.m.get((Math.floor(x / c) + a) * 65536 + Math.floor(z / c) + b) || []) {
          const dx = x - sd[i + 2], dz = z - sd[i + 4], cy = Math.cos(sd[i + 5]), sy = Math.sin(sd[i + 5]);
          const u = dx * cy - dz * sy, w = dx * sy + dz * cy; // in the box's frame (+z its front, +x along the wall)
          if (Math.abs(u) < sd[i + 6] / 2 + pad && Math.abs(y - sd[i + 3]) < sd[i + 7] / 2 + pad && Math.abs(w) < sd[i + 8] / 2 + pad) return true;
        }
    return false;
  };
  // a wire from a to b hanging `sag` m at its middle: clear of walls (LOD2 outlines included) and signs, but
  // for its last `skip` m (a service drop ends on a wall)
  const wireClear = (a, b, sag, skip = 0) => {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), n = Math.max(2, Math.ceil(L / 1.2));
    for (let i = 1; i < n; i++) {
      const t = i / n;
      if (skip && (1 - t) * L < skip) break;
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t - 4 * sag * t * (1 - t), z = a[2] + (b[2] - a[2]) * t;
      if (colliders.hit(x, z, y - 0.4, y + 0.4, 0.45) || signHit(x, y, z)) return false;
    }
    return true;
  };
  // the crossings as OSM maps them (k 2), and the junction boxes (set once the junctions are known)
  const crossings = [];
  for (const r of city.roads) if (r.k === 2 && r.p.length >= 4) crossings.push({ ax: r.p[0], az: r.p[1], bx: r.p[r.p.length - 2], bz: r.p[r.p.length - 1] });
  const crossingsNear = (x, z, d) => crossings.filter((c) => Math.hypot((c.ax + c.bx) / 2 - x, (c.az + c.bz) / 2 - z) < d);
  // (looked up in a grid by their centres: asked tens of thousands of times while planning)
  const boxGrid = new Map(), BOX_CELL = 40;
  let boxReach = 0;
  const inBox = (x, z, r = 0) => {
    const R = boxReach + r;
    for (let i = Math.floor((x - R) / BOX_CELL); i <= Math.floor((x + R) / BOX_CELL); i++)
      for (let j = Math.floor((z - R) / BOX_CELL); j <= Math.floor((z + R) / BOX_CELL); j++)
        for (const [bx, bz, br] of boxGrid.get(i * 65536 + j) || []) if ((bx - x) ** 2 + (bz - z) ** 2 < (br + r) ** 2) return true;
    return false;
  };
  let nextKey = 1; // items that stand together (a signal's pole, arm and heads) share a key: they go together

  const plan = {
    roadLamp: new Placed(roadLampShape(1.5), null, { reach: 750, name: 'Lamp posts' }),
    roadLampShort: new Placed(roadLampShape(0.25), null, { reach: 750, name: 'Lamp posts (short arm)' }),
    pathLamp: new Placed(pathLampShape(), null, { reach: 450, name: 'Path lamps' }),
    pole: new Placed(poleShape(), null, { reach: 750, name: 'Signal poles' }),
    arm: new Placed(armShape(), null, { reach: 750, name: 'Signal arms' }),
    head: new Placed(signalHeadShape(), null, { reach: 900, name: 'Signal heads' }),
    pedHead: new Placed(pedHeadShape(), null, { reach: 500, name: 'Pedestrian signals' }),
    upole: new Placed(utilityPoleShape(false), null, { reach: 650, name: 'Utility poles' }),
    upoleT: new Placed(utilityPoleShape(true), null, { reach: 650, name: 'Utility poles with transformers' }),
    upoleL: new Placed(utilityPoleShape(false, true), null, { reach: 650, name: 'Utility poles with a street light' }),
    stopSign: new Placed(stopSignShape(), null, { reach: 300, name: 'Stop signs' }),
    sign: new Placed(signShape('disc', RECTS.sign(SIGN.limit40), 2.6, 0.6), null, { reach: 300, name: 'Round road signs' }),
    board: new Placed(boardShape(), null, { reach: 700, name: 'Direction boards' }),
    vending: new Placed(vendingShape(), null, { reach: 260, name: 'Vending machines' }),
    bicycle: new Placed(bicycleShape(), null, { reach: 160, name: 'Bicycles' }),
    busStop: new Placed(busStopShape(false), null, { reach: 300, name: 'Bus stops' }),
    busShelter: new Placed(busStopShape(true), null, { reach: 350, name: 'Bus shelters' }),
    bollard: new Placed(bollardShape(), null, { reach: 220, name: 'Bollards' }),
    bench: new Placed(benchShape(), null, { reach: 260, name: 'Benches' }),
    planter: new Placed(planterShape(), null, { reach: 320, name: 'Planters' }),
    lampColumn: new Placed(lampColumnShape(), null, { reach: 600, name: 'Lamp columns' }),
    ginzaLamp: new Placed(ginzaLampShape(), null, { reach: 700, name: 'Ginza lamps' }),
    pool: new Placed(poolShape(), null, { reach: 600, name: 'Water basins' }),
    flagpole: new Placed(flagpoleShape(), null, { reach: 600, name: 'Flag poles' }),
    canopy: new Placed(canopyShape(), null, { reach: 700, name: 'Entrance canopies' }),
    wires: new Wires(),
    guard: [], // runs: [[x, z, nx, nz], ...] with the normal pointing at the road
    signals: [], // per junction: { nodes, approaches: [{ head, ped: [..], de, node, t }], axis }
    lights: [], // extra light on the ground at night: [x, z, height, r, g, b, ...] (bakeStreetLight)
    paint: [], // road paint from the atlas (street-ground.js): { k: 'stop' | 'forty' | 'diamond' | 'bike', x, z, tx, tz (up the picture), w, l }
    stats: {},
  };
  const P = plan;
  for (const it of squares.items) {
    P[it.kind].add(it.x, it.y, it.z, it.yaw, it.scale ? { scale: it.scale } : {});
    taken.add(it.x, it.z);
  }
  for (const v of squares.lights) P.lights.push(v);

  yield "junctions: clusters of graph n";
  // ---- junctions: clusters of graph nodes (a big junction is mapped as several), their arms
  const sig = new PointGrid(30);
  for (let i = 0; i < street.sig.length; i += 2) sig.add(street.sig[i], street.sig[i + 1]);
  const haveOsmSignals = street.sig.length > 0;
  const junctions = [];
  {
    const isGround = (n) => n.adj.every((a) => !a.edge.elevated);
    const cand = graph.nodes.filter((n) => n.deg >= 3 && isGround(n));
    const owner = new Map();
    const grid = new PointGrid(25);
    for (const n of cand) {
      if (due()) yield 'junctions';
      const hit = grid.any(n.x, n.z, 22);
      if (hit) {
        owner.set(n, hit[2]);
        hit[2].nodes.push(n);
      } else {
        const j = { nodes: [n] };
        owner.set(n, j);
        grid.add(n.x, n.z, j);
        junctions.push(j);
      }
    }
    for (const j of junctions) {
      if (due()) yield 'junctions';
      j.x = j.nodes.reduce((s, n) => s + n.x, 0) / j.nodes.length;
      j.z = j.nodes.reduce((s, n) => s + n.z, 0) / j.nodes.length;
      j.arms = [];
      for (const n of j.nodes)
        for (const a of n.adj) {
          if (owner.get(a.to) === j) continue;
          const e = a.edge, pts = e.pts, cnt = pts.length / 3;
          // a point up to 12 m out along the arm, for its direction
          const s0 = a.forward ? 0 : e.len, want = Math.min(12, e.len);
          let k = 1;
          const cum = e.cum;
          const target = a.forward ? want : e.len - want;
          if (a.forward) { while (k < cnt - 1 && cum[k] < target) k++; } else { k = cnt - 2; while (k > 0 && cum[k] > target) k--; }
          let dx = pts[3 * k] - n.x, dz = pts[3 * k + 1] - n.z;
          const l = len2(dx, dz);
          dx /= l; dz /= l;
          void s0;
          j.arms.push({ node: n, edge: e, dx, dz, w: e.w, cls: e.cls, oneway: e.oneway, incoming: a.forward ? e.rev : e.fwd, outgoing: a.forward ? e.fwd : e.rev });
        }
      const main = j.arms.filter((a) => a.cls <= 1).length, wide = j.arms.filter((a) => a.w >= 8).length;
      j.signalised = haveOsmSignals ? !!sig.any(j.x, j.z, 20 + 6 * (j.nodes.length - 1)) && j.arms.length >= 3 : main >= 2 || (main >= 1 && wide >= 3);
      j.major = Math.max(...j.arms.map((a) => (a.cls <= 1 ? 10 : 0) + a.w));
    }
  }

  for (const j of junctions) {
    const b = [j.x, j.z, Math.max(...j.arms.map((a) => a.w)) / 2], k = Math.floor(b[0] / BOX_CELL) * 65536 + Math.floor(b[1] / BOX_CELL);
    boxReach = Math.max(boxReach, b[2]);
    if (!boxGrid.has(k)) boxGrid.set(k, []);
    boxGrid.get(k).push(b);
  }
  yield "traffic signals";
  // ---- traffic signals
  let boardCount = 0;
  const boardBase = { shibuya: 0, shinjuku: 3, marunouchi: 6, tower: 9, asakusa: 12 }[area] ?? 0;
  for (const j of junctions) {
    if (due()) yield 'traffic signals';
    if (!j.signalised) continue;
    const group = { x: j.x, z: j.z, heads: [], peds: [], nodes: j.nodes.map((n) => n.id), axis: Math.atan2(j.arms[0].dz, j.arms[0].dx), seed: hash2(j.x, j.z, 5) };
    for (const arm of j.arms) {
      const tx = -arm.dx, tz = -arm.dz; // travelling into the junction
      // the kerb on the side traffic keeps to, and how wide the road across is
      const kx = -tz * DRIVE_SIDE, kz = tx * DRIVE_SIDE;
      let across = 0;
      for (const o of j.arms) if (o !== arm && Math.abs(o.dx * tx + o.dz * tz) < 0.75) across = Math.max(across, o.w / 2);
      if (!across) across = 5;
      const n = arm.node, toC = (j.x - n.x) * tx + (j.z - n.z) * tz;
      // pedestrian signals at both ends of the crossing over this arm, facing each other: the crossing as OSM
      // maps it where there is one (its ends are on the pavements), else one just before the junction. Both
      // ends or neither: a lone pedestrian signal reads as a mistake.
      {
        let ends = null;
        let best = Infinity;
        for (const c of crossingsNear(j.x, j.z, 40)) {
          const ux = c.bx - c.ax, uz = c.bz - c.az, ul = Math.hypot(ux, uz) || 1;
          if (Math.abs((ux * arm.dx + uz * arm.dz) / ul) > 0.5) continue; // not across this arm
          const mx = (c.ax + c.bx) / 2 - j.x, mz = (c.az + c.bz) / 2 - j.z;
          const along = mx * arm.dx + mz * arm.dz, lat = Math.abs(mx * arm.dz - mz * arm.dx);
          if (along < 2 || along > 30 || lat > arm.w / 2 + 3) continue;
          if (along < best) {
            best = along;
            const ex = ux / ul, ez = uz / ul;
            // (beside the crossing's ends, on the side away from the junction)
            const sx = arm.dx * 2.4, sz = arm.dz * 2.4;
            ends = [[c.ax - ex * 0.6 + sx, c.az - ez * 0.6 + sz, -ex, -ez], [c.bx + ex * 0.6 + sx, c.bz + ez * 0.6 + sz, ex, ez]];
          }
        }
        if (!ends) {
          const s = -(across + 2.2) + toC; // the crossing lies on the arm, before the junction
          const cx = n.x + tx * s, cz = n.z + tz * s;
          ends = [1, -1].map((side) => [cx + kx * side * (arm.w / 2 + 0.6), cz + kz * side * (arm.w / 2 + 0.6), kx * side, kz * side]);
        }
        if (ends.every(([ex, ez]) => free(ex, ez, 0.15, 3, 0.3) && !inBox(ex, ez, 0.3)))
          for (const [ex, ez, ox, oz] of ends) {
            // faces the far end of the crossing
            const fx = -ox, fz = -oz, key = nextKey++;
            P.pole.add(ex, 0, ez, 0, { scale: [1, 3.3, 1], key });
            const ped = P.pedHead.add(ex + fx * 0.12, 2.2, ez + fz * 0.12, yawOf(fx, fz), { phase: 2, key });
            group.peds.push({ i: ped, dx: arm.dx, dz: arm.dz, node: n.id });
            taken.add(ex, ez);
          }
      }
      if (!arm.incoming) continue; // a one-way street leading out: no one comes this way
      // the vehicle signal: on the far side, at the kerb on the keep-left side of the approach
      const reachOver = arm.oneway ? arm.w / 2 + 0.8 : arm.w / 4 + 0.8;
      let px = 0, pz = 0, ok = false;
      for (const extra of [3, 5, 7.5, -1]) {
        const s = extra < 0 ? toC - across - 4 : toC + across + extra; // last try: the near side
        px = n.x + tx * s + kx * (arm.w / 2 + 0.9);
        pz = n.z + tz * s + kz * (arm.w / 2 + 0.9);
        if (free(px, pz, 0.2, 6, 0.1)) { ok = true; break; }
      }
      if (!ok) continue;
      const armLen = Math.min(7.5, reachOver + 0.6);
      // the diamonds painted before a crossing (◇), in the approach half of a main road
      if (arm.cls <= 1 && arm.edge.len > 70)
        for (const back of [32, 52]) {
          const s = toC - across - 4 - back, lane = arm.oneway ? 0 : arm.w / 4;
          P.paint.push({ k: 'diamond', x: n.x + tx * s + kx * lane, z: n.z + tz * s + kz * lane, tx, tz, w: 1.5, l: 4.5 });
        }
      // the arm must not run into a building (it reaches over the road, so only the first metre can)
      const fx = -tx, fz = -tz; // the head faces the oncoming traffic
      const key = nextKey++;
      P.pole.add(px, 0, pz, 0, { scale: [1, 6.2, 1], key });
      P.arm.add(px, 5.75, pz, yawOf(fx, fz), { scale: [armLen * -DRIVE_SIDE, 1, 1], key });
      const hx = px - kx * reachOver, hz = pz - kz * reachOver;
      const head = P.head.add(hx, 5.45, hz, yawOf(fx, fz), { phase: 2, key });
      group.heads.push({ i: head, de: arm.incoming.id, tx, tz, node: n.id });
      taken.add(px, pz);
      // a second, lower head on the pole itself for the pedestrians' side of wide roads
      if (arm.w >= 14) P.head.add(px - kx * 0.3, 4.2, pz - kz * 0.3, yawOf(fx, fz), { phase: 2, key });
      // a blue direction board some way before a big junction, over the approach lanes
      if (arm.cls <= 1 && arm.w >= 11 && arm.edge.len > 70 && boardCount < 40 && hash2(j.x, j.z, arm.incoming.id) < 0.55) {
        const s = toC - across - 55;
        const bx = n.x + tx * s + kx * (arm.w / 2 + 0.9), bz = n.z + tz * s + kz * (arm.w / 2 + 0.9);
        if (free(bx, bz, 0.25, 8, 0.1) && !colliders.hitPoint(bx - kx * 4, bz - kz * 4, 5, 8)) {
          const reach = Math.min(arm.w / 2, reachOver + 1.2);
          const bkey = nextKey++;
          P.pole.add(bx, 0, bz, 0, { scale: [1.6, 7.6, 1.6], key: bkey });
          P.arm.add(bx, 7.3, bz, yawOf(fx, fz), { scale: [(reach + 2.2) * -DRIVE_SIDE, 1.5, 1.5], key: bkey });
          const variant = boardBase + Math.floor(hash2(bx, bz, 3) * 3);
          const r0 = RECTS.board(0), rv = RECTS.board(variant);
          P.board.add(bx - kx * (reach + 0.2), 6.7, bz - kz * (reach + 0.2), yawOf(fx, fz), { uvOff: [rv[0] - r0[0], rv[1] - r0[1]], key: bkey });
          taken.add(bx, bz);
          boardCount++;
        }
      }
    }
    if (group.heads.length || group.peds.length) P.signals.push(group);
  }

  yield "stop signs (止まれ) where a minor";
  // ---- stop signs (止まれ) where a minor street meets a bigger one without signals; painted 止まれ goes
  // with them (street-ground.js reads plan.stops)
  P.stops = [];
  for (const j of junctions) {
    if (due()) yield 'stop signs';
    if (j.signalised) continue;
    for (const arm of j.arms) {
      if (!arm.incoming || arm.cls < 2 || arm.w > 9) continue;
      const bigger = j.arms.some((o) => o !== arm && (o.cls < arm.cls || o.w > arm.w + 1.5));
      if (!bigger || hash2(j.x, j.z, arm.edge.id) > 0.8) continue;
      const tx = -arm.dx, tz = -arm.dz, kx = -tz * DRIVE_SIDE, kz = tx * DRIVE_SIDE;
      let across = 0;
      for (const o of j.arms) if (o !== arm && Math.abs(o.dx * tx + o.dz * tz) < 0.75) across = Math.max(across, o.w / 2);
      const n = arm.node, toC = (j.x - n.x) * tx + (j.z - n.z) * tz;
      const s = toC - (across || 4) - 1.2;
      if (arm.edge.len < 12) continue;
      const sx = n.x + tx * s + kx * (arm.w / 2 + 0.35), sz = n.z + tz * s + kz * (arm.w / 2 + 0.35);
      // 止まれ painted just before the stop line, across the whole of a narrow street or in the approach half
      const lane = arm.oneway || arm.w < 7.4 ? 0 : arm.w / 4;
      P.paint.push({ k: 'stop', x: n.x + tx * (s - 3.2) + kx * lane, z: n.z + tz * (s - 3.2) + kz * lane, tx, tz, w: Math.min(2.6, arm.w * 0.42), l: 5.2 });
      if (!free(sx, sz, 0.1, 2.5, 0.0)) continue;
      P.stopSign.add(sx, 0, sz, yawOf(-tx, -tz));
      taken.add(sx, sz);
    }
  }

  yield "blue bicycle-lane arrows along";
  // ---- blue bicycle-lane arrows along the keep-left edge of the wider side streets
  for (let ri = 0; ri < city.roads.length; ri++) {
    const r = city.roads[ri];
    if (due()) yield 'bicycle lanes';
    if (r.k !== 0 || r.y || r.c !== 2 || r.w < 8 || r.o) continue;
    let carry = 15 + hash2(r.p[0], r.p[1], ri) * 20;
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      const x0 = r.p[i], z0 = r.p[i + 1], x1 = r.p[i + 2], z1 = r.p[i + 3], L = Math.hypot(x1 - x0, z1 - z0);
      if (L < 0.01) continue;
      const dx = (x1 - x0) / L, dz = (z1 - z0) / L;
      while (carry < L) {
        const cx = x0 + dx * carry, cz = z0 + dz * carry;
        carry += 38;
        for (const f of [1, -1]) {
          const tx = dx * f, tz = dz * f, kx = -tz * DRIVE_SIDE, kz = tx * DRIVE_SIDE;
          P.paint.push({ k: 'bike', x: cx + kx * (r.w / 2 - 0.9), z: cz + kz * (r.w / 2 - 0.9), tx, tz, w: 0.9, l: 1.9 });
        }
      }
      carry -= L;
    }
  }

  yield "utility poles and overhead wir";
  // ---- utility poles and overhead wires: narrow streets, outside the districts with buried lines
  // (and round the big stations, whose redeveloped surroundings have their lines underground)
  const stations = (city.rails?.pf || []).map((pf) => pf.b);
  const buried = (x, z) => {
    if (area === 'marunouchi') return true; // Marunouchi, Ginza, Nihonbashi
    for (const b of stations) if ((b[0] - x) ** 2 + (b[1] - z) ** 2 < (b[2] / 2 + 150) ** 2) return true;
    if (area === 'shibuya') return P._omotesando?.(x, z);
    return false;
  };
  {
    const omote = city.roads.filter((r) => /表参道/.test(r.n || ''));
    P._omotesando = (x, z) => {
      for (const r of omote) for (let i = 0; i < r.p.length; i += 2) if ((r.p[i] - x) ** 2 + (r.p[i + 1] - z) ** 2 < 140 * 140) return true;
      return false;
    };
  }
  const poleSpots = new PointGrid(20);
  let spans = 0;
  for (let ri = 0; ri < city.roads.length; ri++) {
    const r = city.roads[ri];
    if (due()) yield 'utility poles';
    if (r.k !== 0 || (r.c ?? 3) < 2 || r.w > 9.5 || r.y) continue;
    const side = hash2(r.p[0], r.p[1], ri) < 0.5 ? 1 : -1;
    let prev = null, carry = 6 + hash2(r.p[2], r.p[3], 1) * 10;
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      const x0 = r.p[i], z0 = r.p[i + 1], x1 = r.p[i + 2], z1 = r.p[i + 3], L = Math.hypot(x1 - x0, z1 - z0);
      if (L < 0.01) continue;
      const dx = (x1 - x0) / L, dz = (z1 - z0) / L, nx = -dz * side, nz = dx * side;
      while (carry < L) {
        if (due()) yield 'utility poles';
        const cx = x0 + dx * carry, cz = z0 + dz * carry;
        carry += 27 + hash2(cx, cz, 2) * 8;
        if (buried(cx, cz)) { prev = null; continue; }
        let spot = null;
        // behind the kerb, on the pavement (or the strip of ground before the houses): never in the street itself,
        // another street, a crossing, a junction or a driveway's mouth. No room there: no pole (the line jumps on).
        for (const off of [r.w / 2 + 0.45, r.w / 2 + 0.75]) {
          const px = cx + nx * off, pz = cz + nz * off;
          if (building(px, pz, 0.22, 12) || onRails(px, pz) || trees.any(px, pz, 0.8)) continue;
          if (roads.onCarriageway(px, pz, 0.42) || inBox(px, pz, 0.5) || poleSpots.any(px, pz, 8)) continue;
          spot = [px, pz];
          break;
        }
        if (!spot) { prev = null; continue; }
        const [px, pz] = spot;
        const yaw = yawOf(-nx, -nz); // +z of the pole faces across the street
        const transformer = hash2(px, pz, 4) < 0.22, lamp = !transformer && hash2(px, pz, 8) < 0.5;
        (transformer ? P.upoleT : lamp ? P.upoleL : P.upole).add(px, 0, pz, yaw);
        if (lamp) P.lights.push(px - nx * 0.9, pz - nz * 0.9, 8, 1.15, 1.1, 0.98); // (a pole lamp's pool spans the lane)
        poleSpots.add(px, pz);
        taken.add(px, pz);
        const c = Math.cos(yaw), sn = Math.sin(yaw);
        const at = (p) => [px + c * p[0] + sn * p[2], p[1], pz - sn * p[0] + c * p[2]];
        const here = WIRE_POINTS.map(at);
        if (prev) {
          const span = Math.hypot(px - prev.x, pz - prev.z);
          const sag = Math.min(1.1, 0.0009 * span * span + 0.1);
          // the top and bottom wires of the span, as they hang, kept clear of every wall and sign
          const clear = span < 46 && wireClear(prev.pts[1], here[1], sag) && wireClear(prev.pts[6], here[6], sag * 1.3);
          if (clear) {
            // match the wires by their height and side: poles may have turned with the street
            for (let w = 0; w < here.length; w++) {
              const a = prev.pts[w];
              let b = here[w];
              if (w < 5) {
                // pick the attachment on this pole nearest the previous one's (crossarms may face either way)
                const mirror = WIRE_POINTS[w][2] ? at([WIRE_POINTS[w][0], WIRE_POINTS[w][1], -WIRE_POINTS[w][2]]) : b;
                if ((mirror[0] - a[0]) ** 2 + (mirror[2] - a[2]) ** 2 < (b[0] - a[0]) ** 2 + (b[2] - a[2]) ** 2) b = mirror;
              }
              P.wires.add(a, b, sag * (w >= 5 ? 1.3 : 1), w >= 5 ? 0.028 : 0.011, 6);
            }
            spans++;
          }
        }
        // service drops: from the pole to the facades on both sides of the street
        for (const dir of [1, -1]) {
          if (hash2(px, pz, 7 + dir) > 0.65) continue;
          const ux = -nx * dir, uz = -nz * dir; // dir 1: across the street, -1: behind the pole
          const along = (hash2(px, pz, 9 + dir) - 0.5) * 8;
          for (let d = 1; d < (dir > 0 ? r.w + 6 : 6); d += 0.5) {
            const fx = px + ux * d + dx * along, fz = pz + uz * d + dz * along;
            if (colliders.hitPoint(fx, fz, 4.5, 6.5) && !walls.hitPoint(fx, fz, 4.5, 6.5)) break; // a LOD2 building
            if (walls.hitPoint(fx, fz, 4.5, 6.5)) {
              const a = at([0, 6.5, 0.24]), b = [px + ux * (d - 0.15) + dx * along, 5.2 + hash2(fx, fz, 1) * 1.2, pz + uz * (d - 0.15) + dz * along];
              const span = Math.hypot(b[0] - a[0], b[2] - a[2]);
              if (span > 1.5 && wireClear(a, b, 0.05 + span * 0.012, 0.9)) P.wires.add(a, b, 0.05 + span * 0.012, 0.009, 4);
              break;
            }
          }
        }
        prev = { x: px, z: pz, pts: here };
      }
      carry -= L;
    }
  }

  yield "guard pipes along the kerbs of";
  // ---- guard pipes along the kerbs of the main roads (not at junctions, crossings, bus stops or driveways)
  {
    const degree = new Map(), key = (x, z) => Math.round(x * 10) * 100003 + Math.round(z * 10);
    for (const r of city.roads) {
      if (r.k !== 0 || r.c > 2) continue;
      for (let i = 0; i < r.p.length; i += 2) degree.set(key(r.p[i], r.p[i + 1]), (degree.get(key(r.p[i], r.p[i + 1])) || 0) + (i === 0 || i === r.p.length - 2 ? 1 : 2));
    }
    const junctionNear = new PointGrid(30);
    for (const j of junctions) junctionNear.add(j.x, j.z, j.arms.reduce((m, a) => Math.max(m, a.w), 0));
    const busNear = new PointGrid(20);
    for (let i = 0; i < street.bus.length; i += 2) busNear.add(street.bus[i], street.bus[i + 1]);
    for (let ri = 0; ri < city.roads.length; ri++) {
      const r = city.roads[ri];
      if (due()) yield 'guard pipes';
      if (r.k !== 0 || r.y || !(r.c <= 1 || (r.c === 2 && r.w >= 11))) continue;
      for (const side of [1, -1]) {
        let run = [];
        const flush = () => {
          if (run.length >= 4) P.guard.push(run);
          run = [];
        };
        let along = 0, gapUntil = -1, nextGap = 25 + hash2(r.p[0], r.p[1], ri + side) * 40;
        for (let i = 0; i + 3 < r.p.length; i += 2) {
          const x0 = r.p[i], z0 = r.p[i + 1], x1 = r.p[i + 2], z1 = r.p[i + 3], L = Math.hypot(x1 - x0, z1 - z0);
          if (L < 0.01) continue;
          const dx = (x1 - x0) / L, dz = (z1 - z0) / L, nx = -dz * side, nz = dx * side;
          for (let s = 0; s < L; s += 2) {
            const cx = x0 + dx * s, cz = z0 + dz * s, a = along + s;
            const gx = cx + nx * (r.w / 2 + 0.35), gz = cz + nz * (r.w / 2 + 0.35);
            if (a > nextGap) { gapUntil = a + 4 + hash2(gx, gz, 3) * 3; nextGap = gapUntil + 30 + hash2(gx, gz, 4) * 45; }
            const j = junctionNear.any(cx, cz, 45);
            const nearJ = j && Math.hypot(j[0] - cx, j[1] - cz) < j[2] / 2 + 11;
            const ok = a > gapUntil && !nearJ && !busNear.any(gx, gz, 9) && !building(gx, gz, 0.1, 1) &&
              !roads.onCarriageway(gx, gz, 0.05) && !onRails(gx, gz) && !trees.any(gx, gz, 0.6) && !taken.any(gx, gz, 0.5);
            if (ok) run.push([gx, gz, -nx, -nz]);
            else flush();
          }
          along += L;
        }
        flush();
      }
    }
  }

  yield "bus stops: OSM's, at the kerb";
  // ---- bus stops: OSM's, at the kerb of the nearest road, a shelter where there is room
  for (let i = 0; i < street.bus.length; i += 2) {
    if (due()) yield 'bus stops';
    const x = street.bus[i], z = street.bus[i + 1];
    const near = roads.nearest(x, z, (s) => s.k === 0 && !s.raised);
    if (!near || near.d > 25) continue;
    const s = near.s, dx = s.bx - s.ax, dz = s.bz - s.az, l = len2(dx, dz);
    const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / (l * l)));
    const cx = s.ax + dx * t, cz = s.az + dz * t;
    let ox = x - cx, oz = z - cz;
    const ol = len2(ox, oz);
    ox /= ol; oz /= ol;
    const px = cx + ox * (s.hw + 0.6), pz = cz + oz * (s.hw + 0.6);
    if (!free(px, pz, 0.2, 3, 0.05)) continue;
    const yaw = yawOf(-ox, -oz); // faces the road
    const shelter = s.c <= 1 && !building(px + ox * 1.0, pz + oz * 1.0, 0.3) && !building(px + ox * 1.6 + (dx / l) * 1.9, pz + oz * 1.6 + (dz / l) * 1.9, 0.2) &&
      !building(px + ox * 1.6 - (dx / l) * 1.9, pz + oz * 1.6 - (dz / l) * 1.9, 0.2) && !trees.any(px + ox * 1, pz + oz * 1, 2);
    (shelter ? P.busShelter : P.busStop).add(px, 0, pz, yaw);
    taken.add(px, pz);
    if (shelter) {
      taken.add(px + ox, pz + oz);
      P.lights.push(px + ox * 0.9, pz + oz * 0.9, 2.5, 0.55, 0.55, 0.5);
    }
  }

  yield "vending machines in pairs agai";
  // ---- vending machines in pairs against the walls, facing the street, each pair a small pool of light at night
  const VENDING_TINT = [[0.84, 0.16, 0.16], [0.12, 0.37, 0.75], [0.96, 0.96, 0.95], [0.16, 0.55, 0.31]];
  const r0 = RECTS.vending(0);
  const vendAt = (cx, cz, ux, uz, dx, dz, maxD, seed) => {
    // walk from the street towards the wall (ux, uz) until a building is hit
    for (let d = 0.2; d < maxD; d += 0.25) {
      const fx = cx + ux * d, fz = cz + uz * d;
      if (!colliders.hitPoint(fx, fz, 0.5, 1.5)) continue;
      if (!walls.hitPoint(fx, fz, 0.5, 1.5)) return false; // a LOD2 building: its real wall may be further back
      const back = d - 0.05; // the machines' backs against the wall
      const front = back - 0.78;
      const spots = [];
      for (const o of [-0.53, 0.53]) {
        const mx = cx + ux * front + dx * o, mz = cz + uz * front + dz * o;
        const bx = cx + ux * (back - 0.1) + dx * o, bz = cz + uz * (back - 0.1) + dz * o;
        if (building(mx, mz, 0.1, 1.8) || building(bx, bz, 0.05, 1.8) || roads.onCarriageway(mx, mz, 0.1, true) || onRails(mx, mz) || trees.any(mx, mz, 0.9) || taken.any(mx, mz, 0.7)) return false;
        if (!walls.hitPoint(cx + ux * (back + 0.3) + dx * o, cz + uz * (back + 0.3) + dz * o, 0.5, 1.5)) return false; // the wall must be there for both
        spots.push([mx, mz]);
      }
      spots.forEach(([mx, mz], k) => {
        const v = Math.floor(hash2(mx, mz, seed + k) * 4) % 4, rv = RECTS.vending(v);
        P.vending.add(mx, 0, mz, yawOf(-ux, -uz), { tint: VENDING_TINT[v], uvOff: [rv[0] - r0[0], rv[1] - r0[1]] });
        taken.add(mx, mz);
      });
      P.lights.push(cx + ux * (front - 0.6), cz + uz * (front - 0.6), 1.4, 0.55, 0.6, 0.68);
      return true;
    }
    return false;
  };
  {
    // OSM's own vending machines first, then a few more along the streets (more in the back streets)
    for (let i = 0; i < street.vend.length; i += 2) {
      if (due()) yield 'vending machines';
      const x = street.vend[i], z = street.vend[i + 1];
      const near = roads.nearest(x, z, (s) => s.k === 0 && !s.raised);
      if (!near || near.d > 20) continue;
      const s = near.s, dx = s.bx - s.ax, dz = s.bz - s.az, l = len2(dx, dz);
      const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / (l * l)));
      const cx = s.ax + dx * t, cz = s.az + dz * t;
      let ux = x - cx, uz = z - cz;
      const ul = len2(ux, uz);
      ux /= ul; uz /= ul;
      vendAt(cx + ux * s.hw, cz + uz * s.hw, ux, uz, dx / l, dz / l, 7, i);
    }
    for (let ri = 0; ri < city.roads.length; ri++) {
      const r = city.roads[ri];
      if (due()) yield 'vending machines';
      if (r.k !== 0 || r.y || (r.c ?? 3) > 2) continue;
      const every = r.c <= 1 ? 70 : 45;
      let carry = hash2(r.p[0], r.p[1], ri) * every;
      for (let i = 0; i + 3 < r.p.length; i += 2) {
        const x0 = r.p[i], z0 = r.p[i + 1], x1 = r.p[i + 2], z1 = r.p[i + 3], L = Math.hypot(x1 - x0, z1 - z0);
        if (L < 0.01) continue;
        const dx = (x1 - x0) / L, dz = (z1 - z0) / L;
        while (carry < L) {
          const cx = x0 + dx * carry, cz = z0 + dz * carry;
          carry += every * (0.6 + hash2(cx, cz, 5) * 0.8);
          if (hash2(cx, cz, 6) > 0.45) continue;
          const side = hash2(cx, cz, 7) < 0.5 ? 1 : -1;
          const ux = -dz * side, uz = dx * side;
          vendAt(cx + ux * r.w / 2, cz + uz * r.w / 2, ux, uz, dx, dz, 5, ri);
        }
        carry -= L;
      }
    }
  }

  yield "bicycles: rows at OSM's bicycl";
  // ---- bicycles: rows at OSM's bicycle parking, and along the pavements near the stations
  const bikeRow = (x, z, n, seed) => {
    const near = roads.nearest(x, z, (s) => s.k === 0 && !s.raised);
    if (!near || near.d > 30) return;
    const s = near.s, dx = s.bx - s.ax, dz = s.bz - s.az, l = len2(dx, dz), ax = dx / l, az = dz / l;
    const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / (l * l)));
    const cx = s.ax + dx * t, cz = s.az + dz * t;
    let ux = x - cx, uz = z - cz;
    const ul = len2(ux, uz);
    ux /= ul; uz /= ul;
    // a row along the kerb, the bicycles crosswise, a metre and a bit in from the kerb
    const off = Math.max(s.hw + 1.1, Math.min(near.d, s.hw + 2.5));
    for (let k = 0; k < n; k++) {
      const o = (k - n / 2) * 0.62;
      const bx = cx + ux * off + ax * o, bz = cz + uz * off + az * o;
      if (building(bx, bz, 0.5, 1.2) || roads.onCarriageway(bx, bz, 0.6) || trees.any(bx, bz, 0.7) || onRails(bx, bz) || taken.any(bx, bz, 0.45)) continue;
      const h = hash2(bx, bz, seed + k);
      if (h < 0.15) continue; // a gap in the row
      const tint = [[0.85, 0.85, 0.85], [0.15, 0.15, 0.16], [0.65, 0.12, 0.12], [0.18, 0.3, 0.6], [0.85, 0.8, 0.6], [0.35, 0.5, 0.35]][Math.floor(h * 6) % 6];
      P.bicycle.add(bx, 0, bz, yawOf(-ux, -uz) + Math.PI / 2 + (h - 0.5) * 0.2, { tint });
    }
    for (let k = 0; k < n; k += 3) taken.add(cx + ux * off + ax * (k - n / 2) * 0.62, cz + uz * off + az * (k - n / 2) * 0.62);
  };
  for (let i = 0; i < street.bike.length; i += 2) {
    if (due()) yield 'bicycles';
    bikeRow(street.bike[i], street.bike[i + 1], 10 + Math.floor(hash2(street.bike[i], i) * 10), i);
  }
  for (const pf of city.rails?.pf || []) {
    if (due()) yield 'bicycles';
    const [bx, bz, L] = pf.b;
    for (let k = 0; k < 6; k++) {
      const a = hash2(bx, bz, k) * Math.PI * 2, d = L * 0.3 + 30 + hash2(bx, bz, k + 9) * 90;
      bikeRow(bx + Math.cos(a) * d, bz + Math.sin(a) * d, 8 + Math.floor(hash2(bx, bz, k + 3) * 12), k * 31);
    }
  }

  yield "round signs along the main roa";
  // ---- round signs along the main roads: speed limits every few hundred metres, no entry where one-way streets end
  {
    const r40 = RECTS.sign(SIGN.limit40);
    const shift = (k) => { const r = RECTS.sign(k); return [r[0] - r40[0], r[1] - r40[1]]; };
    for (let ri = 0; ri < city.roads.length; ri++) {
      const r = city.roads[ri];
      if (due()) yield 'round signs';
      if (r.k !== 0 || r.y || (r.c ?? 3) > 2) continue;
      if (r.c <= 1) {
        let carry = 80 + hash2(r.p[0], r.p[1], ri) * 120;
        for (let i = 0; i + 3 < r.p.length; i += 2) {
          const x0 = r.p[i], z0 = r.p[i + 1], x1 = r.p[i + 2], z1 = r.p[i + 3], L = Math.hypot(x1 - x0, z1 - z0);
          if (L < 0.01) continue;
          const dx = (x1 - x0) / L, dz = (z1 - z0) / L;
          while (carry < L) {
            const cx = x0 + dx * carry, cz = z0 + dz * carry;
            carry += 260 + hash2(cx, cz, 1) * 120;
            for (const fwd of r.o ? [1] : [1, -1]) {
              const tx = dx * fwd, tz = dz * fwd, kx = -tz * DRIVE_SIDE, kz = tx * DRIVE_SIDE;
              const px = cx + kx * (r.w / 2 + 0.45), pz = cz + kz * (r.w / 2 + 0.45);
              if (!free(px, pz, 0.1, 3, 0.0)) continue;
              P.sign.add(px, 0, pz, yawOf(-tx, -tz), { uvOff: shift(r.w >= 14 ? SIGN.limit40 : SIGN.limit30) });
              taken.add(px, pz);
              // the same number painted in the lane just past the sign (street-ground.js)
              if (r.w >= 14) P.paint.push({ k: 'forty', x: cx + tx * 12 + kx * (r.w / 4), z: cz + tz * 12 + kz * (r.w / 4), tx, tz, w: 1.8, l: 4.5 });
            }
          }
          carry -= L;
        }
      }
    }
    // no entry: at the far end of a one-way street, facing anyone who would drive in against it
    for (const j of junctions) {
      if (due()) yield 'round signs';
      for (const arm of j.arms) {
        if (!arm.oneway || arm.incoming) continue; // a one-way street leading out of this junction
        if (hash2(j.x, j.z, arm.edge.id + 1) > 0.7 || arm.edge.len < 15) continue;
        const ox = arm.dx, oz = arm.dz; // into the street
        // someone driving in would travel (ox, oz): the sign stands on their keep-left kerb, facing them
        const kx = -oz * DRIVE_SIDE, kz = ox * DRIVE_SIDE;
        let across = 0;
        for (const o of j.arms) if (o !== arm && Math.abs(o.dx * ox + o.dz * oz) < 0.75) across = Math.max(across, o.w / 2);
        const n = arm.node, s = (across || 4) + 1.5 + ((j.x - n.x) * ox + (j.z - n.z) * oz);
        const px = n.x + ox * s + kx * (arm.w / 2 + 0.35), pz = n.z + oz * s + kz * (arm.w / 2 + 0.35);
        if (!free(px, pz, 0.1, 3, 0.0)) continue;
        P.sign.add(px, 0, pz, yawOf(-ox, -oz), { uvOff: shift(SIGN.noEntry) });
        taken.add(px, pz);
      }
    }
  }

  yield "lamp posts under the street li";
  // ---- lamp posts under the street lights (placed last, so that nothing else depends on the lamps given:
  // the bake places signals without them, and its signal numbers must be the game's)
  const lamps = opts.lamps || [];
  // which post each light got ([kind, item]), and which lights must go: a path's lamp that falls in a street
  const lampPost = new Map(), lampDrop = new Set();
  for (let i = 0; i < lamps.length; i += 3) {
    if (due()) yield 'lamp posts';
    const lx = lamps[i], ly = lamps[i + 1], lz = lamps[i + 2];
    const near = roads.nearest(lx, lz, (s) => s.k !== 2);
    if (!near || near.d > 14) continue;
    const s = near.s, path = s.k === 1;
    const base = ly - (path ? 4 : 8);
    if (base > 0.4) continue; // the lamps along a raised road: the deck has no room for a post beside it
    // towards the road's centre line
    const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((lx - s.ax) * dx + (lz - s.az) * dz) / l2));
    let fx = s.ax + dx * t - lx, fz = s.az + dz * t - lz;
    const fl = len2(fx, fz);
    fx /= fl; fz /= fl;
    if (path) {
      if (roads.onCarriageway(lx, lz, 0.3) || inBox(lx, lz, 0.3)) { lampDrop.add(i); continue; }
      if (building(lx, lz, 0.15) || onRails(lx, lz)) continue;
      lampPost.set(i, ['pathLamp', P.pathLamp.add(lx, 0, lz, yawOf(fx, fz))]);
      taken.add(lx, lz);
      continue;
    }
    // the post stands back from the light by the arm's length, or (no room) right under it
    const bx = lx - fx * 1.5, bz = lz - fz * 1.5;
    if (!building(bx, bz, 0.2, 8) && !roads.onCarriageway(bx, bz, 0.1) && !onRails(bx, bz) && !taken.any(bx, bz, 0.5)) {
      lampPost.set(i, ['roadLamp', P.roadLamp.add(bx, 0, bz, yawOf(fx, fz))]);
      taken.add(bx, bz);
    } else {
      const cx = lx - fx * 0.25, cz = lz - fz * 0.25;
      if (building(cx, cz, 0.15, 8) || roads.onCarriageway(cx, cz, 0.05) || onRails(cx, cz) || taken.any(cx, cz, 0.4)) continue;
      lampPost.set(i, ['roadLampShort', P.roadLampShort.add(cx, 0, cz, yawOf(fx, fz))]);
      taken.add(cx, cz);
    }
  }

  yield "the last word: nothing that st";
  // ---- the last word: nothing that stands on the ground stands in a carriageway, on a crossing or in a
  // junction box; what does (placed by an earlier rule's fallback) goes, with whatever stands on it
  {
    const gone = new Set();
    for (const [kind, fr] of Object.entries(FOOTPRINT))
      for (const it of P[kind]?.items || []) {
        if (due()) yield 'the last word';
        if (it.hidden) continue;
        if (roads.onCarriageway(it.x, it.z, fr + 0.05) || inBox(it.x, it.z, fr)) {
          it.hidden = true;
          sweptOff++;
          if (it.key > 0) gone.add(it.key);
        }
      }
    for (const kind of PLACED_KINDS) for (const it of P[kind].items) if (it.key > 0 && gone.has(it.key)) it.hidden = true;
  }

  // the street lights to keep: all but those whose post had to go (city.js's points; main.js redraws them)
  {
    const keep = [];
    for (let i = 0; i < lamps.length; i += 3) {
      const post = lampPost.get(i);
      if (lampDrop.has(i) || (post && P[post[0]].items[post[1]].hidden)) continue;
      keep.push(lamps[i], lamps[i + 1], lamps[i + 2]);
    }
    plan.lampsKept = keep;
    plan.lampsDropped = lamps.length / 3 - keep.length / 3;
  }

  yield "keep the film's camera paths c";
  // ---- keep the film's camera paths clear (street.clear, from tools/street-data.mjs: points along every
  // shot in shots/tokyo/<area>.json): nothing may stand within CLEAR metres of where a low camera passes (a clear foreground)
  const clear = new PointGrid(10);
  for (let i = 0; i + 2 < (street.clear || []).length; i += 3) clear.add(street.clear[i], street.clear[i + 2], street.clear[i + 1]);
  let hidden = 0;
  if (street.clear?.length) {
    const CLEAR = 3.5, m = new THREE.Matrix4(), v = new THREE.Vector3();
    for (const k of PLACED_KINDS) {
      const p = P[k], box = p.shape.bounds || (p.shape.bounds = boundsOf(p.shape));
      for (const it of p.items) {
        if (due()) yield 'camera paths';
        p.matrixOf(it, m);
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (let c = 0; c < 8; c++) {
          v.set(c & 1 ? box[3] : box[0], c & 2 ? box[4] : box[1], c & 4 ? box[5] : box[2]).applyMatrix4(m);
          x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); z0 = Math.min(z0, v.z); z1 = Math.max(z1, v.z);
        }
        const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, reach = Math.hypot(x1 - x0, z1 - z0) / 2 + CLEAR;
        const c = clear.m;
        let hit = false;
        for (let i = Math.floor((cx - reach) / 10); i <= Math.floor((cx + reach) / 10) && !hit; i++)
          for (let j = Math.floor((cz - reach) / 10); j <= Math.floor((cz + reach) / 10) && !hit; j++)
            for (const [px, pz, py] of c.get(i * 65536 + j) || [])
              if (px > x0 - CLEAR && px < x1 + CLEAR && pz > z0 - CLEAR && pz < z1 + CLEAR && py > y0 - CLEAR && py < y1 + CLEAR) { hit = true; break; }
        if (hit) { it.hidden = true; hidden++; }
      }
    }
    const kept = [];
    for (const cv of P.wires.curves) {
      if (due()) yield 'camera paths';
      let ok = true;
      for (let t = 0; t <= 1.001; t += 0.125) {
        const [x, y, z] = Wires.point(cv, t), q = clear.any(x, z, 2.5);
        if (q && Math.abs(q[2] - y) < 2.5) { hidden++; ok = false; break; }
      }
      if (ok) kept.push(cv);
    }
    P.wires.curves = kept;
  }

  plan.junctions = junctions;
  plan.colliders = colliders;
  plan.stats = {
    lampPosts: P.roadLamp.count + P.roadLampShort.count, pathLamps: P.pathLamp.count, signalised: P.signals.length,
    signalHeads: P.head.count, pedHeads: P.pedHead.count, utilityPoles: P.upole.count + P.upoleT.count + P.upoleL.count, spans,
    wires: P.wires.curves.length, guardRuns: P.guard.length, guardMetres: P.guard.reduce((s, r) => s + 2 * (r.length - 1), 0),
    busStops: P.busStop.count + P.busShelter.count, vending: P.vending.count, bicycles: P.bicycle.count,
    signs: P.sign.count + P.stopSign.count, boards: P.board.count, squares: squares.stats, clearedForCameras: hidden, sweptOff, ms: Math.round(performance.now() - t0),
  };
  delete P._omotesando;
  return plan;
}

// ---------------------------------------------------------------- guard pipe geometry
function guardGeometry(runs) {
  const pos = [], rail = [], nor = [], idx = [];
  let n = 0;
  for (const run of runs) {
    let along = 0;
    for (let i = 0; i < run.length; i++) {
      const [x, z, nx, nz] = run[i];
      if (i) along += Math.hypot(x - run[i - 1][0], z - run[i - 1][1]);
      pos.push(x, 0, z, x, 0.86, z);
      rail.push(along, 0, along, 0.86);
      nor.push(nx, 0, nz, nx, 0, nz);
      if (i) idx.push(n - 2, n, n + 1, n - 2, n + 1, n - 1);
      n += 2;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aRail', new THREE.Float32BufferAttribute(rail, 2));
  g.setAttribute('aNor', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(n > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  return g;
}
// for Blender: real pipes and posts (rods merged along straight pieces, square posts every 2 m)
function guardShape(runs) {
  const s = new Shape(), col = [0.86, 0.87, 0.86];
  for (const run of runs) {
    // straight pieces: break where the direction turns by more than ~3 degrees
    const pieces = [[0]];
    for (let i = 1; i < run.length - 1; i++) {
      const a = Math.atan2(run[i][1] - run[i - 1][1], run[i][0] - run[i - 1][0]), b = Math.atan2(run[i + 1][1] - run[i][1], run[i + 1][0] - run[i][0]);
      if (Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a))) > 0.05) { pieces[pieces.length - 1].push(i); pieces.push([i]); }
    }
    pieces[pieces.length - 1].push(run.length - 1);
    for (const [i0, i1] of pieces) {
      const [x0, z0] = run[i0], [x1, z1] = run[i1], L = Math.hypot(x1 - x0, z1 - z0);
      if (L < 0.1) continue;
      const m = new THREE.Matrix4().makeRotationY(-Math.atan2(z1 - z0, x1 - x0)).setPosition(x0, 0, z0);
      const o = new Shape();
      o.rod(0, L, 0.8, 0, 0.032, col, 4);
      o.rod(0, L, 0.48, 0, 0.026, col, 4);
      s.merge(o, m);
    }
    for (const [x, z] of run) s.box(x - 0.03, 0, z - 0.03, x + 0.03, 0.83, z + 0.03, col, '-y+y');
  }
  return s;
}

// ---------------------------------------------------------------- in the game
export function addStreetFurniture(scene, plan) {
  return whole(addStreetFurnitureSteps(scene, plan));
}
// The same in steps (a generator: a pause between its parts), for a district built between frames (district.js).
export function* addStreetFurnitureSteps(scene, plan) {
  const plain = streetMaterial({ instanced: true }), pictured = streetMaterial({ instanced: true, textured: true });
  const P = plan;
  // kinds drawn together (one draw call each)
  const groups = [
    new PlacedGroup([P.roadLamp, P.roadLampShort, P.pathLamp, P.pole, P.arm], plain, 'Lamp posts and signal poles'),
    new PlacedGroup([P.head, P.pedHead], plain, 'Signal heads'),
    new PlacedGroup([P.upole, P.upoleT, P.upoleL], plain, 'Utility poles'),
    new PlacedGroup([P.stopSign, P.sign, P.board, P.busStop, P.busShelter], pictured, 'Road signs, boards and bus stops'),
    new PlacedGroup([P.vending, P.bicycle], pictured, 'Vending machines and bicycles'),
    new PlacedGroup(SQUARE_KINDS.map((k) => P[k]), plain, 'Squares: bollards, benches, planters, lamp columns, basins, canopies'),
  ];
  const meshes = [];
  for (const g of groups) {
    yield 'street furniture';
    const m = g.build(scene);
    if (m) meshes.push(m);
  }
  const heads = groups[1];
  yield 'wires';
  const wires = plan.wires.mesh();
  if (wires) {
    wires.onBeforeRender = (renderer) => {
      const v = new THREE.Vector4();
      renderer.getCurrentViewport(v);
      wires.material.uniforms.uViewH.value = Math.max(1, v.w);
    };
    scene.add(wires);
  }
  let guard = null;
  yield 'guard pipes';
  if (plan.guard.length) {
    guard = new THREE.Mesh(guardGeometry(plan.guard), guardMaterial());
    guard.material.alphaToCoverage = true;
    guard.material.transparent = false;
    guard.frustumCulled = false;
    guard.name = 'Guard pipes';
    scene.add(guard);
  }
  // the lamp globes of the squares and of Ginza as points of light at night, so that from the air a street of
  // them reads as a string of lights (as the city's own street lights do, city.js)
  let glows = null;
  {
    const pts = [];
    for (const it of plan.ginzaLamp.items) {
      if (it.hidden) continue;
      const c = Math.cos(it.yaw), sn = Math.sin(it.yaw);
      for (const [lx, ly] of [[-0.6, 4.42], [0.6, 4.42], [0, 5.18]]) pts.push(it.x + c * lx, ly, it.z - sn * lx);
    }
    for (const it of plan.lampColumn.items) if (!it.hidden) pts.push(it.x, 5.95, it.z);
    if (pts.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const m = lightsMaterial();
      m.uniforms.uSize.value = 2.6;
      glows = new THREE.Points(g, m);
      glows.frustumCulled = false;
      glows.name = 'Lamp globes';
      glows.onBeforeRender = (renderer, scene, camera) => {
        const v = new THREE.Vector4();
        renderer.getCurrentViewport(v);
        m.uniforms.uScale.value = v.w / (2 * Math.tan((camera.fov * Math.PI) / 360));
      };
      scene.add(glows);
    }
  }
  const fixed = (wires ? wires.geometry.index.count / 3 : 0) + (guard ? guard.geometry.index.count / 3 : 0);
  return {
    plan, meshes, wires, guard, groups, glows,
    stats: { ...plan.stats, wireAndGuardTriangles: fixed, drawCalls: meshes.length + !!wires + !!guard + !!glows },
    // cam: the camera's position; traffic: the Traffic (signals follow its junction phases)
    update(cam, traffic) {
      for (const g of groups) g.update(cam);
      if (traffic) {
        signalPhases(plan, traffic.time, traffic);
        heads.refreshPhases();
      }
    },
    // what a car can hit near (x, z): every post, pole and box standing within r, as { x, y, z, r } (into out)
    postsNear(x, z, r, out = []) {
      out.length = 0;
      if (!this._posts) {
        this._posts = new PointGrid(10);
        for (const [kind, fr] of Object.entries(FOOTPRINT)) for (const it of plan[kind]?.items || []) if (!it.hidden) this._posts.add(it.x, it.z, fr);
      }
      const c = this._posts.cell;
      for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++)
        for (let j = Math.floor((z - r) / c); j <= Math.floor((z + r) / c); j++)
          for (const [px, pz, pr] of this._posts.m.get(i * 65536 + j) || []) if ((px - x) ** 2 + (pz - z) ** 2 < r * r) out.push({ x: px, y: 0, z: pz, r: pr });
      return out;
    },
    // triangles drawn right now
    drawn() { return groups.reduce((s, g) => s + g.triangles, 0) + fixed; },
  };
}

// ---------------------------------------------------------------- signal phases
// A head shows green while the traffic lets its approach go (node.phase is that approach's directed edge,
// until node.until), amber for its last 1.5 s; junctions the traffic has not used for a while run on a
// clock: 36 s, the junction's first axis green for 15 s and amber 3, then all red 2, the other axis.
// Pedestrians may walk across an arm while the traffic along it is stopped.
export function signalPhases(plan, time, traffic = null) {
  for (const g of plan.signals) {
    // in clock mode, which axis goes: 0 / 1, and whether it is amber
    const cyc = (time + g.seed * 36) % 36;
    const axisGreen = cyc < 15 ? 0 : cyc < 18 ? 0 : cyc < 20 ? -1 : cyc < 33 ? 1 : cyc < 36 ? 1 : -1;
    const amber = (cyc >= 15 && cyc < 18) || cyc >= 33;
    const ax = Math.cos(g.axis), az = Math.sin(g.axis);
    const axisOf = (dx, dz) => (Math.abs(dx * ax + dz * az) > 0.7071 ? 0 : 1);
    // (the plan's node numbers are the traffic's: both build their RoadGraph from the same roads)
    const live = (n) => n && n.until > time - 2.5 && n.phase >= 0;
    const nodeOf = (id) => (traffic ? traffic.graph.nodes[id] : null);
    for (const h of g.heads) {
      const n = nodeOf(h.node);
      let ph;
      if (live(n)) ph = n.phase === h.de ? (time < n.until - 1.5 ? 0 : time < n.until ? 1 : 2) : 2;
      else ph = axisOf(h.tx, h.tz) === axisGreen ? (amber ? 1 : 0) : 2;
      plan.head.items[h.i].phase = ph;
    }
    for (const p of g.peds) {
      const n = nodeOf(p.node);
      let walk;
      if (live(n)) {
        // the approach that has green: does it run along this arm (then walkers across it wait)?
        const gh = g.heads.find((h) => h.de === n.phase);
        walk = gh ? Math.abs(gh.tx * p.dx + gh.tz * p.dz) < 0.7071 && time < n.until - 1.5 : false;
      } else walk = axisGreen >= 0 && axisOf(p.dx, p.dz) !== axisGreen && !amber;
      plan.pedHead.items[p.i].phase = walk ? 0 : 2;
    }
  }
}

// ---------------------------------------------------------------- for Blender
// Every piece as plain merged geometry (positions, normals, colours, atlas uv, light), by part; signal
// lamps lit as at `time` on the clock (see signalPhases). Wires and guard pipes as real tubes.
export function bakeStreet(plan, time = 0) {
  signalPhases(plan, time, null);
  const parts = {};
  const merged = (name, ...kinds) => {
    const s = new Shape();
    for (const k of kinds) if (plan[k].count) s.merge(plan[k].bake());
    if (s.n) parts[name] = s;
  };
  merged('lamps', 'roadLamp', 'roadLampShort', 'pathLamp');
  merged('signals', 'pole', 'arm', 'head', 'pedHead');
  merged('poles', 'upole', 'upoleT', 'upoleL');
  merged('signs', 'stopSign', 'sign', 'board', 'busStop', 'busShelter');
  merged('vending', 'vending');
  merged('bicycles', 'bicycle');
  merged('squares', ...SQUARE_KINDS);
  const w = plan.wires.tubes();
  if (w.n) parts.wires = w;
  const g = guardShape(plan.guard);
  if (g.n) parts.guard = g;
  return parts;
}

// ---------------------------------------------------------------- what stands on the ground, and where cars park
// The footprint radius (m) of each kind that stands on the ground (for the checks in tools/audit-street.mjs)
export const FOOTPRINT = {
  roadLamp: 0.12, roadLampShort: 0.12, pathLamp: 0.1, pole: 0.12, upole: 0.2, upoleT: 0.2, upoleL: 0.2,
  stopSign: 0.05, sign: 0.05, vending: 0.6, bicycle: 0.5, busStop: 0.05, busShelter: 0.3,
  bollard: 0.1, bench: 0.5, planter: 0.6, lampColumn: 0.1, ginzaLamp: 0.16, flagpole: 0.07,
};
// Every parked car, kerbside (parkCars in cars.js) and in the car parks (lots.cars, street-ground.js), as
// the game, the bake and the Blender export all place them. Kerbside cars keep the Japanese rules: none
// within 5 m of a junction or a crossing, none across another street's mouth (side streets, service lanes,
// driveways), none on a piece of furniture or against a wall; and no two neighbours of the same model and colour.
const CAR_SIZE = { sedan: [4.6, 1.85], suv: [4.8, 1.95], van: [5.3, 2.0], truck: [7.6, 2.4], bus: [12, 2.55] };
export function parkedCars(city, graph, plan, lots) {
  return whole(parkedCarsSteps(city, graph, plan, lots));
}
// The same in steps (a generator), for a district built between frames (src/district.js).
export function* parkedCarsSteps(city, graph, plan, lots) {
  if (plan._parked) return plan._parked;
  const due = pauses();
  const roads = new RoadIndex(city.roads);
  const boxes = plan.junctions.map((j) => [j.x, j.z, Math.max(...j.arms.map((a) => a.w)) / 2]);
  // (the junction boxes in a grid: a car is near one when within its reach plus 5 m and half the longest car)
  const BOX = 40, boxGrid = new Map(), longest = Math.max(...Object.values(CAR_SIZE).map((s) => s[0])) / 2;
  let boxR = 0;
  for (const b of boxes) {
    boxR = Math.max(boxR, b[2]);
    const k = Math.floor(b[0] / BOX) * 65536 + Math.floor(b[1] / BOX);
    if (!boxGrid.has(k)) boxGrid.set(k, []);
    boxGrid.get(k).push(b);
  }
  const nearBox = (cx, cz, half) => {
    const R = boxR + 5 + Math.max(half, longest);
    for (let i = Math.floor((cx - R) / BOX); i <= Math.floor((cx + R) / BOX); i++)
      for (let j = Math.floor((cz - R) / BOX); j <= Math.floor((cz + R) / BOX); j++)
        for (const [x, z, r] of boxGrid.get(i * 65536 + j) || []) if (Math.hypot(x - cx, z - cz) < r + 5 + half) return true;
    return false;
  };
  const posts = new PointGrid(10);
  for (const [kind, fr] of Object.entries(FOOTPRINT)) for (const it of plan[kind]?.items || []) if (!it.hidden) posts.add(it.x, it.z, fr);
  const crossGrid = new Map();
  for (const sg of roads.segs) {
    if (sg.k !== 2) continue;
    const k = Math.floor((sg.ax + sg.bx) / 80) * 65536 + Math.floor((sg.az + sg.bz) / 80);
    if (!crossGrid.has(k)) crossGrid.set(k, []);
    crossGrid.get(k).push(sg);
  }
  // a building's wall within 0.3 m of the car (where OSM's street and PLATEAU's outlines disagree by more than
  // tools/road-fit.mjs could narrow the street, and in car parks drawn over a building): no car there
  const walls = (c, half, wid) => plan.colliders.hitBox(c.x, c.z, c.h, half + 0.3, wid / 2 + 0.3, 0, 2);
  const kerb = parkCars(graph), lotSet = new Set(lots.cars);
  // may car c stand where it is as a car of this type?
  const fits = (c, type) => {
    const [len, wid] = CAR_SIZE[type] || CAR_SIZE.sedan, half = len / 2;
    const sn = Math.sin(c.h), cs = Math.cos(c.h);
    if (lotSet.has(c)) {
      // a car park's car (or a taxi or bus at the station): off the street already; only furniture and walls matter
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (const [px, pz, r] of posts.m.get((Math.floor(c.x / 10) + a) * 65536 + Math.floor(c.z / 10) + b) || []) {
            const dx = px - c.x, dz = pz - c.z, along = dx * sn - dz * cs, side = dx * cs + dz * sn;
            if (Math.abs(along) < half + r + 0.3 && Math.abs(side) < wid / 2 + r + 0.2) return false;
          }
      return !walls(c, half, wid);
    }
    if (nearBox(c.x, c.z, half)) return false;
    // the street it stands in is the vehicle road nearest its middle; any other carriageway or crossing within
    // reach of its ends (plus 5 m for a crossing) rules the spot out
    const own = roads.nearest(c.x, c.z, (sg) => sg.k === 0 && !sg.raised);
    for (const sg of roads.near(c.x, c.z)) {
      if (sg.raised || sg.k === 1 || (own && sg.ri === own.s.ri)) continue;
      if (RoadIndex.dist(sg, c.x, c.z) < sg.hw + half + (sg.k === 2 ? 5 : 1)) return false;
    }
    // (long crossings, whose middle lies further away than the grid cell reaches)
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (const sg of crossGrid.get((Math.floor(c.x / 40) + a) * 65536 + Math.floor(c.z / 40) + b) || [])
          if (RoadIndex.dist(sg, c.x, c.z) < sg.hw + 5 + half) return false;
    for (const t of [-half - 5, half + 5]) {
      const x = c.x + sn * t, z = c.z - cs * t;
      if (roads.onCarriageway(x, z, 0, true) && roads.nearest(x, z, (sg) => sg.k === 2 && RoadIndex.dist(sg, x, z) < sg.hw)) return false;
    }
    // furniture under the car's footprint (a rectangle round it, with half a metre to spare)
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (const [px, pz, r] of posts.m.get((Math.floor(c.x / 10) + a) * 65536 + Math.floor(c.z / 10) + b) || []) {
          const dx = px - c.x, dz = pz - c.z, along = dx * sn - dz * cs, side = dx * cs + dz * sn;
          if (Math.abs(along) < half + r + 0.5 && Math.abs(side) < wid / 2 + r + 0.3) return false;
        }
    return !walls(c, half, wid);
  };
  yield 'parked: kerbs';
  const all = [], every = kerb.concat(lots.cars);
  for (let i = 0; i < every.length; i++) {
    if (due()) yield 'parked: fits';
    if (fits(every[i], every[i].type)) all.push(every[i]);
  }
  yield 'parked: fits';
  // neighbours: the same model in the same colour twice running gets another colour (or, a third time, model,
  // if the other model fits there too: it may be longer or wider)
  for (let i = 1; i < all.length; i++) {
    if (due()) yield 'parked: neighbours';
    const c = all[i], p = all[i - 1];
    if (Math.hypot(c.x - p.x, c.z - p.z) > 9 || c.type === 'bus') continue;
    const q = all[i - 2], close = q && Math.hypot(p.x - q.x, p.z - q.z) < 9;
    if (c.type === p.type && close && q.type === p.type) {
      const t = c.type === 'van' ? 'sedan' : c.type === 'sedan' ? 'suv' : 'sedan';
      if (fits(c, t)) c.type = t;
    }
    for (let k = 0; k < 6 && c.type === p.type && c.tint.join() === p.tint.join(); k++) c.tint = paintFor(c.type, hash2(c.x, c.z, 40 + k));
  }
  plan._parked = all;
  return all;
}
