// Railways: trackbeds, viaducts, embankment walls, piers, overhead-line portals and platforms, from
// city.rails (tools/rails.mjs writes it: one polyline per OSM track, with a height and a support kind per
// point). Two meshes in all: the trackbeds, whose material draws sleepers and rails (no geometry for
// those), and everything else, merged into one geometry with a colour per vertex.
//
// Parallel tracks are drawn so that they merge: each bed has sloping shoulders that meet the next track's
// in a shallow V, and on a viaduct each track carries a slab of deck wide enough to overlap its
// neighbour's, while parapets, deck edges, walls and piers are only built on the outer side of a bundle
// (a side is outer when no other track at the same height lies within a deck's width of it).

import * as THREE from 'three';
import { flatMaterial } from './shaders.js';
import { pauses, whole } from './steps.js';

const BED_CORE = 1.35, BED_EDGE = 2.45, BED_TOP = 0.36, BED_FOOT = 0.06; // m: half-widths and heights over the deck or ground
const DECK_HALF = 2.55, SLAB = 1.15, PARAPET = 1.05, PARAPET_T = 0.25;
const PIER_SPACING = 17, MAST_SPACING = 50;
const BALLAST = [117, 111, 102], BALLAST_SIDING = [106, 97, 87];
const CONCRETE = [176, 172, 163], CONCRETE_DARK = [146, 142, 134], WALL = [158, 152, 140];
const PLATFORM = [182, 179, 171], CANOPY = [204, 206, 204], STEEL = [118, 122, 124];

// ---------------------------------------------------------------- the trackbed's material
// flatMaterial with sleepers, rails and some grain drawn from aTrk = (across, along) in metres. Faces
// that are not trackbed carry across = 99 and are left alone.
function bedMaterial() {
  const m = flatMaterial({ offset: true, doubleSide: true });
  m.vertexShader = m.vertexShader
    .replace('attribute vec3 aColor;', 'attribute vec3 aColor;\nattribute vec2 aTrk;\nvarying vec2 vTrk;')
    .replace('void main() {', 'void main() {\n        vTrk = aTrk;');
  m.fragmentShader = m.fragmentShader
    .replace('varying vec3 vWorld, vNormal, vColor;', 'varying vec3 vWorld, vNormal, vColor;\nvarying vec2 vTrk;')
    .replace('vec3 base = vColor;', /* glsl */ `vec3 base = vColor;
        {
          float across = vTrk.x, along = vTrk.y, ac = abs(across);
          float eye = length(cameraPosition - vWorld);
          float aw = fwidth(along) + 1e-4, cw = fwidth(across) + 1e-4;
          // stones, up close; and stains along the line at any distance
          base *= 0.9 + 0.2 * vnoise(vec2(along * 0.35, across * 0.8)) + 0.16 * (vnoise(vWorld.xz * 5.0) - 0.5) * clamp(1.0 - eye / 30.0, 0.0, 1.0);
          float core = 1.0 - smoothstep(1.0, 1.0 + cw, ac);
          // concrete sleepers every 0.6 m, 0.24 m wide and 2 m long; once they are under a few pixels apart
          // they give way to their average, so they never shimmer
          float d = abs(fract(along / 0.6) - 0.5) * 0.6;
          float sl = 1.0 - smoothstep(0.12 - aw * 0.5, 0.12 + aw * 0.5, d);
          float sharp = clamp(1.6 - aw * 4.0, 0.0, 1.0);
          base = mix(base, vec3(0.6, 0.585, 0.55), core * mix(0.4, sl, sharp) * 0.9);
          // two rails 1.067 m apart: a bright worn head with a dark web beside it, faded to coverage when thin
          float r = abs(ac - 0.535);
          float head = (1.0 - smoothstep(0.035, 0.035 + cw, r)) * clamp(0.07 / cw, 0.0, 1.0);
          float web = (1.0 - smoothstep(0.075, 0.075 + cw, r)) * clamp(0.15 / cw, 0.0, 1.0);
          base = mix(base, vec3(0.24, 0.2, 0.17), web * 0.75);
          base = mix(base, vec3(0.7, 0.69, 0.67), head * 0.9);
        }`);
  return m;
}

// ---------------------------------------------------------------- geometry helpers
function builder() {
  return { pos: [], col: [], trk: [], idx: [], n: 0 };
}
function vert(o, x, y, z, c, a = 99, s = 0) {
  o.pos.push(x, y, z);
  o.col.push(c[0], c[1], c[2]);
  o.trk.push(a, s);
  return o.n++;
}
// a quad from four vertex indices, wound so that it faces the way given (or both, if unsure)
function quad(o, a, b, c, d) {
  o.idx.push(a, b, c, a, c, d);
}
// a quad given by four points; normals come from computeVertexNormals on unshared vertices
function face(o, p, c) {
  const i = o.n;
  for (const q of p) vert(o, q[0], q[1], q[2], c);
  quad(o, i, i + 1, i + 2, i + 3);
}
// an upright box: centre (x, z), base y0, top y1, length along (dx, dz), width across
function box(o, x, z, y0, y1, dx, dz, len, wid, c) {
  const hx = (dx * len) / 2, hz = (dz * len) / 2, wx = (-dz * wid) / 2, wz = (dx * wid) / 2;
  const P = (sa, sw, y) => [x + sa * hx + sw * wx, y, z + sa * hz + sw * wz];
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let i = 0; i < 4; i++) {
    const [a1, w1] = corners[i], [a2, w2] = corners[(i + 1) % 4];
    face(o, [P(a1, w1, y0), P(a2, w2, y0), P(a2, w2, y1), P(a1, w1, y1)], c);
  }
  face(o, corners.map(([a, w]) => P(a, w, y1)), c);
}
function geometryOf(o, withTrk) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(o.pos), 3));
  g.setAttribute('aColor', new THREE.BufferAttribute(new Uint8Array(o.col), 3, true));
  if (withTrk) g.setAttribute('aTrk', new THREE.BufferAttribute(new Float32Array(o.trk), 2));
  g.setIndex(new THREE.BufferAttribute(o.n > 65535 ? new Uint32Array(o.idx) : new Uint16Array(o.idx), 1));
  // flat faces read best: every face here has its own vertices except the bed's, which bend smoothly
  g.computeVertexNormals();
  // keep the normals facing up or out: the material lights both sides the same way
  return g;
}

class Grid {
  constructor(cell) { this.cell = cell; this.m = new Map(); }
  add(item, x0, z0, x1, z1) {
    const c = this.cell;
    for (let i = Math.floor(x0 / c); i <= Math.floor(x1 / c); i++)
      for (let j = Math.floor(z0 / c); j <= Math.floor(z1 / c); j++) {
        const k = i * 65536 + j;
        let l = this.m.get(k);
        if (!l) this.m.set(k, (l = []));
        l.push(item);
      }
  }
  near(x, z) { return this.m.get(Math.floor(x / this.cell) * 65536 + Math.floor(z / this.cell)) || []; }
}
const segDist2 = (x, z, s) => {
  const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / l2));
  return [(x - s.ax - dx * t) ** 2 + (z - s.az - dz * t) ** 2, s.ay + (s.by - s.ay) * t];
};

// Fewer points where a track runs straight and level (tools/rails.mjs writes one every 8 m).
function simplify(t) {
  const n = t.p.length / 2, keep = [0];
  let a = 0;
  for (let i = 2; i < n; i++) {
    // can a straight line from a to i stand in for every point between?
    const ax = t.p[2 * a], az = t.p[2 * a + 1], ay = t.y[a], bx = t.p[2 * i], bz = t.p[2 * i + 1], by = t.y[i];
    const len = Math.hypot(bx - ax, bz - az);
    let ok = len < 48;
    for (let j = a + 1; ok && j < i; j++) {
      const x = t.p[2 * j], z = t.p[2 * j + 1];
      const u = ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / (len * len || 1);
      const off = Math.abs((x - ax) * (bz - az) - (z - az) * (bx - ax)) / (len || 1);
      const y = ay + (by - ay) * u;
      if (off > 0.12 || Math.abs(t.y[j] - y) > 0.06 || t.k[j] !== t.k[a]) ok = false;
    }
    if (!ok) {
      keep.push(i - 1);
      a = i - 1;
    }
  }
  if (n > 1) keep.push(n - 1);
  return keep.map((i) => ({ x: t.p[2 * i], z: t.p[2 * i + 1], y: t.y[i], k: t.k[i] }));
}

// Is there a road on the ground at (x, z)? Piers must not stand in one.
function groundRoads(roads) {
  const grid = new Grid(40);
  for (const r of roads) {
    if (r.k !== 0 || (r.y && r.y.some((v) => v > 0.3))) continue;
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      const s = { ax: r.p[i], az: r.p[i + 1], bx: r.p[i + 2], bz: r.p[i + 3], ay: 0, by: 0, w: r.w / 2 + 0.6 };
      grid.add(s, Math.min(s.ax, s.bx) - s.w, Math.min(s.az, s.bz) - s.w, Math.max(s.ax, s.bx) + s.w, Math.max(s.az, s.bz) + s.w);
    }
  }
  return (x, z, r = 0.8) => grid.near(x, z).some((s) => segDist2(x, z, s)[0] < (s.w + r) ** 2);
}

// ---------------------------------------------------------------- everything
export function addRails(scene, city) {
  return whole(addRailsSteps(scene, city));
}
// The same in steps (a generator: a pause every few ms), for a district built between frames (district.js).
export function* addRailsSteps(scene, city, due = pauses()) {
  const data = city.rails;
  const stats = { tracks: 0, km: 0, piers: 0, portals: 0, platforms: 0, triangles: 0, drawCalls: 0 };
  if (!data || !data.t || !data.t.length) return { stats, meshes: [] };

  const tracks = data.t.map((t, id) => ({ id, s: !!t.s, pts: simplify(t) }));
  // every segment, for finding neighbours
  const segs = new Grid(24);
  for (const t of tracks)
    for (let i = 1; i < t.pts.length; i++) {
      const a = t.pts[i - 1], b = t.pts[i];
      const s = { ax: a.x, az: a.z, ay: a.y, bx: b.x, bz: b.z, by: b.y, id: t.id };
      segs.add(s, Math.min(a.x, b.x), Math.min(a.z, b.z), Math.max(a.x, b.x), Math.max(a.z, b.z));
    }
  // is some other track (at about height y) within r of (x, z)?
  const covered = (x, z, y, r, id) => {
    for (const s of segs.near(x, z)) {
      if (s.id === id) continue;
      const [d2, sy] = segDist2(x, z, s);
      if (d2 < r * r && Math.abs(sy - y) < 1.6) return true;
    }
    return false;
  };
  const onRoad = groundRoads(city.roads || []);

  const bed = builder(), st = builder(), lit = builder(); // lit: platform tops, which glow under their canopies at night
  const portalsAt = new Grid(30), portalList = [];
  const pierSpots = []; // [x, z, deck height, heading in degrees] of every pier bent, for finding them
  for (const t of tracks) {
    if (due()) yield 'rails';
    const P = t.pts, n = P.length;
    if (n < 2) continue;
    stats.tracks++;
    // per point: direction, the left normal (with a mitre), distance along, outer sides
    let along = 0;
    for (let i = 0; i < n; i++) {
      const p = P[i];
      const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)];
      let tx = b.x - a.x, tz = b.z - a.z;
      const l = Math.hypot(tx, tz) || 1;
      tx /= l; tz /= l;
      // mitre: the offset grows where the line bends, up to a limit
      let k = 1;
      if (i > 0 && i < n - 1) {
        const ux = p.x - a.x, uz = p.z - a.z, ul = Math.hypot(ux, uz) || 1;
        k = 1 / Math.max(0.5, (ux / ul) * tx + (uz / ul) * tz);
      }
      p.tx = tx; p.tz = tz;
      p.nx = -tz * k; p.nz = tx * k; // left of the direction of travel (+x east, +z south)
      if (i > 0) along += Math.hypot(p.x - P[i - 1].x, p.z - P[i - 1].z);
      p.s = along;
      const raised = p.y > 0.2;
      p.outL = !covered(p.x - tz * DECK_HALF, p.z + tx * DECK_HALF, p.y, DECK_HALF + 0.15, t.id);
      p.outR = !covered(p.x + tz * DECK_HALF, p.z - tx * DECK_HALF, p.y, DECK_HALF + 0.15, t.id);
      p.raised = raised;
    }
    stats.km += along / 1000;

    // ---- the bed: shoulder, core, core, shoulder; the free ends reach a little further to close joins
    const ext = (i) => (i === 0 ? -0.8 : i === n - 1 ? 0.8 : 0);
    const colour = t.s ? BALLAST_SIDING : BALLAST;
    const base = bed.n;
    for (let i = 0; i < n; i++) {
      const p = P[i], e = ext(i), x = p.x + p.tx * e, z = p.z + p.tz * e, s = p.s + e;
      for (const [w, h] of [[-BED_EDGE, BED_FOOT], [-BED_CORE, BED_TOP], [BED_CORE, BED_TOP], [BED_EDGE, BED_FOOT]])
        vert(bed, x + p.nx * w, p.y + h, z + p.nz * w, colour, -w, s); // across: + to the right
    }
    for (let i = 0; i + 1 < n; i++) {
      const a = base + 4 * i, b = a + 4;
      for (let j = 0; j < 3; j++) quad(bed, a + j, a + j + 1, b + j + 1, b + j); // facing up
    }

    // ---- deck and walls, where the track is up in the air
    for (let i = 0; i + 1 < n; i++) {
      const a = P[i], b = P[i + 1];
      if (!(a.raised && b.raised)) continue;
      const L = (p, w, y) => [p.x + p.nx * w, y, p.z + p.nz * w];
      // one kind per segment: where a viaduct meets an embankment, the embankment's walls go first
      const solid = a.k === 2 || b.k === 2;
      const bottom = (p) => (solid ? 0 : p.y - SLAB);
      // top of the deck
      face(st, [L(a, DECK_HALF, a.y), L(a, -DECK_HALF, a.y), L(b, -DECK_HALF, b.y), L(b, DECK_HALF, b.y)], CONCRETE);
      // underside of a viaduct's slab
      if (!solid)
        face(st, [L(a, -DECK_HALF, bottom(a)), L(a, DECK_HALF, bottom(a)), L(b, DECK_HALF, bottom(b)), L(b, -DECK_HALF, bottom(b))], CONCRETE_DARK);
      // the outer sides: slab edge (or wall to the ground) and parapet
      for (const side of [1, -1]) {
        const out = side > 0 ? a.outL && b.outL : a.outR && b.outR;
        if (!out) continue;
        const w0 = side * DECK_HALF, w1 = side * (DECK_HALF - PARAPET_T);
        const wall = solid ? WALL : CONCRETE;
        face(st, [L(a, w0, bottom(a)), L(b, w0, bottom(b)), L(b, w0, b.y + PARAPET), L(a, w0, a.y + PARAPET)], wall);
        face(st, [L(a, w0, a.y + PARAPET), L(b, w0, b.y + PARAPET), L(b, w1, b.y + PARAPET), L(a, w1, a.y + PARAPET)], CONCRETE);
        face(st, [L(a, w1, a.y + PARAPET), L(b, w1, b.y + PARAPET), L(b, w1, b.y), L(a, w1, a.y)], CONCRETE_DARK);
      }
    }

    // ---- piers under viaducts, on the outer sides, kept out of the roads below
    const at = (s) => {
      let i = 1;
      while (i < n - 1 && P[i].s < s) i++;
      const a = P[i - 1], b = P[i], u = (s - a.s) / (b.s - a.s || 1);
      return { x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u, y: a.y + (b.y - a.y) * u, tx: a.tx, tz: a.tz,
        k: Math.min(a.k, b.k), outL: a.outL && b.outL, outR: a.outR && b.outR };
    };
    for (let s = PIER_SPACING / 2; s < along; s += PIER_SPACING) {
      for (const shift of [0, 3, -3, 6, -6]) {
        const p = at(Math.min(along, Math.max(0, s + shift)));
        if (p.k !== 1 || p.y < 3) break;
        const spots = [];
        if (p.outL) spots.push(DECK_HALF - 0.7);
        if (p.outR) spots.push(-(DECK_HALF - 0.7));
        if (!spots.length) break;
        const xs = spots.map((w) => [p.x - p.tz * w, p.z + p.tx * w]);
        if (xs.some(([x, z]) => onRoad(x, z))) continue;
        for (const [x, z] of xs) box(st, x, z, 0, p.y - SLAB + 0.05, p.tx, p.tz, 1.6, 1.1, CONCRETE_DARK);
        // a cross beam under the slab between them, where the deck is narrow enough to read as one bent
        if (xs.length === 2) box(st, p.x, p.z, p.y - SLAB - 0.7, p.y - SLAB + 0.05, p.tx, p.tz, 1.2, 2 * DECK_HALF - 0.4, CONCRETE_DARK);
        stats.piers += xs.length;
        pierSpots.push([Math.round(p.x), Math.round(p.z), Math.round(p.y), Math.round((Math.atan2(p.tx, -p.tz) * 180) / Math.PI)]);
        break;
      }
    }

    // ---- overhead-line portals across the whole bundle (main lines only), every MAST_SPACING
    if (!t.s)
      for (let s = MAST_SPACING / 2; s < along; s += MAST_SPACING) {
        const p = at(s);
        for (const side of [1, -1]) {
          if (side > 0 ? !p.outL : !p.outR) continue;
          // walk across the bundle to its far side
          let far = 0;
          for (let o = 4; o <= 44; o += 2) {
            const x = p.x + p.tz * o * side, z = p.z - p.tx * o * side;
            if (covered(x, z, p.y, 2.2, -1)) far = o;
            else if (o - far > 4) break;
          }
          const mid = far / 2;
          const cx = p.x + p.tz * mid * side, cz = p.z - p.tx * mid * side;
          if (portalsAt.near(cx, cz).some(([x, z]) => (x - cx) ** 2 + (z - cz) ** 2 < 22 * 22)) continue;
          portalsAt.add([cx, cz], cx - 1, cz - 1, cx + 1, cz + 1);
          portalList.push({ p, side, far });
        }
      }
  }

  // portals: two masts and a beam (one mast and an arm for a single track)
  const MAST_H = 6.6;
  for (const { p, side, far } of portalList) {
    const off = p.y > 0.2 ? DECK_HALF - 0.45 : BED_EDGE + 0.3;
    const near = [p.x - p.tz * off * side, p.z + p.tx * off * side];
    const farPt = [p.x + p.tz * (far + off) * side, p.z - p.tx * (far + off) * side];
    const y0 = p.y, y1 = p.y + MAST_H;
    box(st, near[0], near[1], y0, y1, p.tx, p.tz, 0.35, 0.35, STEEL);
    if (far > 0) {
      box(st, farPt[0], farPt[1], y0, y1, p.tx, p.tz, 0.35, 0.35, STEEL);
      const mx = (near[0] + farPt[0]) / 2, mz = (near[1] + farPt[1]) / 2, span = far + 2 * off;
      box(st, mx, mz, y1 - 0.55, y1, p.tx, p.tz, 0.3, span, STEEL);
    } else {
      const mx = p.x - p.tz * (off * side) * 0.45, mz = p.z + p.tx * (off * side) * 0.45;
      box(st, mx, mz, y1 - 1.0, y1 - 0.7, p.tx, p.tz, 0.18, off * 1.3, STEEL);
    }
    stats.portals++;
  }

  // ---- platforms: a slab up to the top, and a canopy on columns along most of the length
  for (const pf of data.pf || []) {
    if (due()) yield 'rails';
    const ring = [];
    for (let i = 0; i < pf.p.length; i += 2) ring.push(new THREE.Vector2(pf.p[i], pf.p[i + 1]));
    if (THREE.ShapeUtils.isClockWise(ring)) ring.reverse();
    const top = pf.y, trackY = top - 1.45, bottom = trackY > 0.2 ? trackY - SLAB : 0;
    const tris = THREE.ShapeUtils.triangulateShape(ring, []);
    const i0 = lit.n;
    for (const v of ring) vert(lit, v.x, top, v.y, PLATFORM);
    for (const [a, b, c] of tris) lit.idx.push(i0 + a, i0 + c, i0 + b);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      face(st, [[a.x, bottom, a.y], [b.x, bottom, b.y], [b.x, top, b.y], [a.x, top, a.y]], CONCRETE_DARK);
    }
    const [bx, bz, L, W, ang] = pf.b, dx = Math.cos(ang), dz = Math.sin(ang);
    const len = L * 0.82, wid = Math.max(2, W - 0.8), roof = top + 3.6;
    box(st, bx, bz, roof, roof + 0.28, dx, dz, len, wid, CANOPY);
    for (let s = -len / 2 + 3; s <= len / 2 - 3; s += 10) box(st, bx + dx * s, bz + dz * s, top, roof, dx, dz, 0.3, 0.3, STEEL);
    stats.platforms++;
  }

  const meshes = [];
  const add = (o, material, name, trk) => {
    if (!o.n) return;
    const mesh = new THREE.Mesh(geometryOf(o, trk), material);
    mesh.name = name;
    mesh.userData.part = name.replace(/^Rail /, '').replace(/s$/, ''); // trackbed, structure, platform
    mesh.layers.enable(1); // casts shadows
    scene.add(mesh);
    meshes.push(mesh);
    stats.triangles += o.idx.length / 3;
    stats.drawCalls++;
  };
  if (due()) yield 'rails';
  add(bed, bedMaterial(), 'Rail trackbeds', true);
  if (due()) yield 'rails';
  add(st, flatMaterial({ doubleSide: true }), 'Rail structures', false);
  if (due()) yield 'rails';
  add(lit, flatMaterial({ doubleSide: true, emissive: [0.42, 0.42, 0.38] }), 'Rail platforms', false);
  stats.km = Math.round(stats.km * 10) / 10;
  return { stats, meshes, piers: pierSpots };
}
