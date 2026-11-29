// Puts the PLATEAU LOD2 buildings (data/raw/<area>/lod2.json, from tools/lod2.mjs) into the city: each one
// replaces the plain extruded outline(s) it stands on, and its walls and roofs are written, triangulated and
// with everything the game's building shader needs, to public/cities/<area>.lod2.bin (read by src/lod2.js).
//
// Called by build-city.mjs once the buildings are made. A replaced outline stays in city.buildings with
// l2 = 1: the game no longer draws it, but it is still the building's collider, and what the signs and the
// minimap use; rooftop clutter skips it (the real roof is there).
//
// Walls get the same procedural windows as extruded ones: floors counted from the ground, bays along the
// wall's horizontal direction. Coplanar wall polygons share one run of bays (so windows line up across
// the joints PLATEAU's modelling leaves in a façade), and runs that meet edge to edge at a shallow angle
// (curved façades, drawn as many narrow facets) are chained so the bays continue round the curve.
// 出典：国土交通省 Project PLATEAU

import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { Earcut } from 'three/src/extras/Earcut.js';

const CHUNK = 500; // as src/city.js
const hash = (n) => {
  let h = (Math.abs(Math.floor(n)) ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

// How each landmark is clad, by the id it has in tools/landmarks.mjs or the EXTRA list of tools/lod2.mjs.
//   c wall colour · st façade style (src/shaders.js: 0 punched windows in masonry, 1 small windows,
//   3 curtain wall, 4 ribbon windows, 5 dark grid) · g glass · rc flat roof colour · sc sloped roof colour ·
//   plain: walls without windows (temples, halls) · podium: [height, colour, style] the walls below it are
//   stone with punched windows (Marunouchi's 31 m line)
const LOOK = {
  // Shibuya
  scramblesquare: { c: 0x7b8e9c, st: 3, g: 1 },
  hikarie: { c: 0x8796a1, st: 3, g: 1 },
  stream: { c: 0xb8bfc2, st: 3, g: 1 },
  sakurastage: { c: 0x7f93a2, st: 3, g: 1 },
  cerulean: { c: 0xcfcdc6, st: 4 },
  markcity: { c: 0xc2baae, st: 4 },
  shibuya109: { c: 0xbfc1c2, st: 4, g: 1 },
  parco: { c: 0x8f9aa1, st: 3, g: 1 },
  miyashitapark: { c: 0xc9c6bd, st: 4 },
  // Shinjuku
  tocho: { c: 0xbdb8ae, st: 0, rc: 0x8c8a86 },
  tocho2: { c: 0xbdb8ae, st: 0, rc: 0x8c8a86 },
  cocoon: { c: 0x4c5d6b, st: 5, g: 1 },
  parktower: { c: 0xa8a7a2, st: 4, sc: 0x6f7377 },
  docomo: { c: 0xb4ad9f, st: 4 },
  operacity: { c: 0xaeaaa2, st: 4 },
  sompo: { c: 0x7d6f63, st: 4 },
  sumitomo: { c: 0x5c6064, st: 5, g: 1 },
  mitsui: { c: 0x4e4c4b, st: 5, g: 1 },
  center: { c: 0x695f58, st: 5, g: 1 },
  nomura: { c: 0x56595d, st: 5, g: 1 },
  keioplaza: { c: 0xdfddd6, st: 0 },
  kabukichotower: { c: 0x8a9fae, st: 3, g: 1 },
  // Tokyo Tower and Roppongi
  azabudai: { c: 0x9cb0bd, st: 3, g: 1 },
  roppongihills: { c: 0x6c8496, st: 3, g: 1 },
  midtown: { c: 0x98a5ad, st: 3, g: 1 },
  toranomonhills: { c: 0x8a9daa, st: 3, g: 1 },
  toranomonstation: { c: 0x93a6b2, st: 3, g: 1 },
  toranomonbusiness: { c: 0x8fa0ab, st: 3, g: 1 },
  roppongigrand: { c: 0x8899a5, st: 3, g: 1 },
  izumigarden: { c: 0x7f909c, st: 3, g: 1 },
  arkhills: { c: 0xb59a86, st: 4 },
  atagomori: { c: 0xb9bab6, st: 4 },
  nact: { c: 0x86a3a6, st: 3, g: 1 },
  zojoji: { c: 0x9c3b2b, plain: 1, sc: 0x4b5055 },
  zojojihall: { c: 0x9c3b2b, plain: 1, sc: 0x4b5055 },
  sangedatsumon: { c: 0xa8402c, plain: 1, sc: 0x4b5055 },
  // Marunouchi
  tokyostation: { c: 0x9a4a37, st: 0, sc: 0x4f5459, rc: 0x5a5f63 },
  marubiru: { c: 0x8c9ba3, st: 3, g: 1, podium: [31, 0xcbc1ab, 0] },
  shinmarubiru: { c: 0x8a99a2, st: 3, g: 1, podium: [31, 0xcfc6b2, 0] },
  jptower: { c: 0x9aa7ae, st: 3, g: 1, podium: [31, 0xe0ddd5, 0] },
  midtownyaesu: { c: 0x8fa2ad, st: 3, g: 1 },
  grantokyonorth: { c: 0xa3b0b7, st: 3, g: 1 },
  grantokyosouth: { c: 0xa3b0b7, st: 3, g: 1 },
  tokiwabashi: { c: 0x8f9fa9, st: 3, g: 1 },
  otemachitower: { c: 0x8796a0, st: 3, g: 1 },
  nihonbashimitsui: { c: 0x8d9ca5, st: 3, g: 1, podium: [31, 0xcdc4b0, 0] },
  mitsukoshi: { c: 0xd6cdb8, st: 0 },
  forum: { c: 0x9fb2b9, st: 3, g: 1, rc: 0x8f9396 },
  forumglass: { c: 0x9fb2b9, st: 3, g: 1, rc: 0x8f9396 },
  foruma: { c: 0xb8b6ae, st: 4 },
  forumb: { c: 0xb8b6ae, st: 4 },
  midtownhibiya: { c: 0x9aa9b0, st: 3, g: 1 },
  wako: { c: 0xcdc3ae, st: 0 },
  ginzasix: { c: 0xc9c5bb, st: 4 },
  kabukiza: { c: 0xe2ddd2, st: 1, sc: 0x3d4045 },
  // Asakusa
  sensoji: { c: 0xb03a25, plain: 1, sc: 0x4a4f54 },
  kaminarimon: { c: 0xb03a25, plain: 1, sc: 0x4a4f54, hip: 1 },
  hozomon: { c: 0xb03a25, plain: 1, sc: 0x4a4f54 },
  pagoda: { c: 0xb03a25, plain: 1, sc: 0x4a4f54 },
  asakusashrine: { c: 0x8a5a3c, plain: 1, sc: 0x4a5a52 },
  asahi: { c: 0xc29a52, st: 3, g: 1 },
  asahihall: { c: 0x2c2c2e, plain: 1, rc: 0xc9a54a, sc: 0xc9a54a },
  culturecenter: { c: 0xa99b86, st: 4 },
  asakusaview: { c: 0xd9d4c9, st: 4 },
  solamachi_w: { c: 0x9aa4aa, st: 3, g: 1 },
  solamachi_e: { c: 0x9aa4aa, st: 3, g: 1 },
};

const BAY = [3.2, 2.7, 3.0, 1.6, 3.0, 1.8]; // as src/city.js
const rgb = (c) => [(c >> 16) & 255, (c >> 8) & 255, c & 255];

function inRing(x, z, r) {
  let inside = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const xi = r[i], zi = r[i + 1], xj = r[j], zj = r[j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function bbox2(r) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < r.length; i += 2) {
    x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]); z0 = Math.min(z0, r[i + 1]); z1 = Math.max(z1, r[i + 1]);
  }
  return { x0, x1, z0, z1 };
}
const area2 = (r) => {
  let s = 0;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) s += r[j] * r[i + 1] - r[i] * r[j + 1];
  return s / 2;
};
// points spread over a ring, for measuring how much of it another ring covers
function samples(r, n = 10) {
  const b = bbox2(r), out = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const x = b.x0 + ((i + 0.5) / n) * (b.x1 - b.x0), z = b.z0 + ((j + 0.5) / n) * (b.z1 - b.z0);
      if (inRing(x, z, r)) out.push(x, z);
    }
  if (!out.length) out.push((b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2);
  return out;
}

// The smallest rectangle around a footprint (flat [x, z, ...]): centre, long and short side, long axis.
function rectOf(r) {
  let best = null;
  const n = r.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, dx = r[2 * j] - r[2 * i], dz = r[2 * j + 1] - r[2 * i + 1], len = Math.hypot(dx, dz);
    if (len < 0.5) continue;
    const ux = dx / len, uz = dz / len;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let k = 0; k < r.length; k += 2) {
      const u = r[k] * ux + r[k + 1] * uz, v = -r[k] * uz + r[k + 1] * ux;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (best && area >= best.area) continue;
    const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2, long = u1 - u0 >= v1 - v0;
    best = { area, x: cu * ux - cv * uz, z: cu * uz + cv * ux, L: Math.max(u1 - u0, v1 - v0), W: Math.min(u1 - u0, v1 - v0), ux: long ? ux : -uz, uz: long ? uz : ux };
  }
  return best;
}

// Tokyo Station's own frame, from its LOD2: the two domes are the highest points (finials over 36 m).
// Origin at the south dome's axis, u along the building towards the north dome, v out of the Marunouchi
// front (west), and the footprint in those terms (flat [u, v, ...]), for src/station.js.
function stationFrame(L) {
  const pts = [];
  for (const s of L.s) for (const r of s.slice(1)) for (let i = 0; i < r.length; i += 3) if (r[i + 1] > L.top - 2.5) pts.push([r[i], r[i + 2]]);
  pts.sort((p, q) => q[1] - p[1]); // south (+z) first
  const groups = [];
  for (const p of pts) {
    const g = groups.find((g) => Math.hypot(g.x / g.n - p[0], g.z / g.n - p[1]) < 30);
    if (g) { g.x += p[0]; g.z += p[1]; g.n++; } else groups.push({ x: p[0], z: p[1], n: 1 });
  }
  if (groups.length < 2) throw new Error('tokyostation: could not find its two domes in LOD2');
  const S = [groups[0].x / groups[0].n, groups[0].z / groups[0].n], N = [groups[1].x / groups[1].n, groups[1].z / groups[1].n];
  const D = Math.hypot(N[0] - S[0], N[1] - S[1]), ax = (N[0] - S[0]) / D, az = (N[1] - S[1]) / D;
  const ft = [];
  for (let i = 0; i < L.ft.length; i += 2) {
    const dx = L.ft[i] - S[0], dz = L.ft[i + 1] - S[1];
    ft.push(Math.round((dx * ax + dz * az) * 100) / 100, Math.round((dx * az - dz * ax) * 100) / 100);
  }
  const r = (v) => Math.round(v * 100) / 100;
  return { x: r(S[0]), z: r(S[1]), ax: +ax.toFixed(5), az: +az.toFixed(5), domes: r(D), top: L.top, ft };
}

// Newell's normal and the area of a 3D ring (flat [x, y, z, ...])
function newell(r) {
  let nx = 0, ny = 0, nz = 0;
  const n = r.length / 3;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = r[3 * i], y0 = r[3 * i + 1], z0 = r[3 * i + 2], x1 = r[3 * j], y1 = r[3 * j + 1], z1 = r[3 * j + 2];
    nx += (y0 - y1) * (z0 + z1);
    ny += (z0 - z1) * (x0 + x1);
    nz += (x0 - x1) * (y0 + y1);
  }
  const l = Math.hypot(nx, ny, nz);
  return l < 1e-9 ? null : { x: nx / l, y: ny / l, z: nz / l, area: l / 2 };
}

// Triangles of a planar polygon with holes, wound to face n. Returns local indices into the
// concatenated rings.
function triangulate(rings, n) {
  const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
  // drop the axis the polygon faces most
  const [u, v] = ax >= ay && ax >= az ? [2, 1] : ay >= az ? [0, 2] : [0, 1];
  const flat = [], holes = [];
  let count = 0;
  rings.forEach((r, k) => {
    if (k) holes.push(count);
    for (let i = 0; i < r.length; i += 3) flat.push(r[i + u], r[i + v]);
    count += r.length / 3;
  });
  const tris = Earcut.triangulate(flat, holes.length ? holes : null, 2);
  const all = rings.flat();
  const out = [];
  for (let i = 0; i < tris.length; i += 3) {
    let a = tris[i], b = tris[i + 1], c = tris[i + 2];
    const e1 = [all[3 * b] - all[3 * a], all[3 * b + 1] - all[3 * a + 1], all[3 * b + 2] - all[3 * a + 2]];
    const e2 = [all[3 * c] - all[3 * a], all[3 * c + 1] - all[3 * a + 1], all[3 * c + 2] - all[3 * a + 2]];
    const cx = e1[1] * e2[2] - e1[2] * e2[1], cy = e1[2] * e2[0] - e1[0] * e2[2], cz = e1[0] * e2[1] - e1[1] * e2[0];
    if (cx * n.x + cy * n.y + cz * n.z < 0) [b, c] = [c, b];
    out.push(a, b, c);
  }
  return { tris: out, verts: all };
}

// Does a ray from o along d cross the triangle (a, b, c)? (Möller–Trumbore, both faces)
function hits(o, d, a, b, c) {
  const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2], e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
  const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-9) return false;
  const inv = 1 / det, tx = o[0] - a[0], ty = o[1] - a[1], tz = o[2] - a[2];
  const uu = (tx * px + ty * py + tz * pz) * inv;
  if (uu < 0 || uu > 1) return false;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  const vv = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
  if (vv < 0 || uu + vv > 1) return false;
  return (e2x * qx + e2y * qy + e2z * qz) * inv > 1e-4;
}

// src: the lod2.json to read (a district's by default; a REGION's or a tile's otherwise)
export async function applyLod2({ area, src = `data/raw/${area}/lod2.json`, buildings, landmarks = [], towers = [], outFile }) {
  if (!existsSync(src)) {
    console.log(`lod2: no ${src} (run AREA=${area} node tools/lod2.mjs), none used`);
    return null;
  }
  const data = JSON.parse(await readFile(src, 'utf8'));
  const report = { buildings: 0, replaced: 0, unmatched: [], partial: 0, polygons: 0, triangles: 0, vertices: 0, flipped: 0, dropped: 0, towerCut: 0, taller: [], broken: [] };

  // ---------- match each LOD2 building to the outlines it replaces ----------
  const CELL = 100, grid = new Map();
  buildings.forEach((b, i) => {
    const bb = bbox2(b.p);
    b._bb = bb;
    for (let x = Math.floor(bb.x0 / CELL); x <= Math.floor(bb.x1 / CELL); x++)
      for (let z = Math.floor(bb.z0 / CELL); z <= Math.floor(bb.z1 / CELL); z++) {
        const k = x * 10000 + z;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
      }
  });
  const near = (bb) => {
    const out = new Set();
    for (let x = Math.floor(bb.x0 / CELL); x <= Math.floor(bb.x1 / CELL); x++)
      for (let z = Math.floor(bb.z0 / CELL); z <= Math.floor(bb.z1 / CELL); z++) for (const i of grid.get(x * 10000 + z) || []) out.add(i);
    return [...out];
  };
  const kept = [];
  let station = null;
  for (const L of data.buildings) {
    // Tokyo Tower and Skytree are built in code (src/towers.js): their LOD2 never replaces them
    const fb = bbox2(L.ft);
    const tower = towers.find((t) => t.x > fb.x0 - 30 && t.x < fb.x1 + 30 && t.z > fb.z0 - 30 && t.z < fb.z1 + 30 && (inRing(t.x, t.z, L.ft) || L.top > 150));
    if (tower && !/solamachi/.test(L.why.join())) {
      report.dropped++;
      console.log(`  lod2: ${L.why.join('+') || L.id} left out (tower ${tower.id} is built in code)`);
      continue;
    }
    // a LOD2 solid far lower than its own measured height is missing its upper part: the outline stays
    if (L.h >= 20 && L.top < 0.6 * L.h) {
      report.broken.push(`${L.why.join('+') || L.id} (${L.h} m, LOD2 top ${L.top} m)`);
      continue;
    }
    const mine = [];
    let best = null, bestShare = 0;
    for (const i of near(fb)) {
      const b = buildings[i];
      if (b.l2) continue;
      const bb = b._bb;
      if (bb.x1 < fb.x0 || bb.x0 > fb.x1 || bb.z1 < fb.z0 || bb.z0 > fb.z1) continue;
      const pts = samples(b.p);
      let inside = 0;
      for (let k = 0; k < pts.length; k += 2) if (inRing(pts[k], pts[k + 1], L.ft)) inside++;
      const share = inside / (pts.length / 2);
      // an outline much taller than the LOD2 building is something LOD2 does not describe: it stays
      if (share >= 0.5 && b.h > L.top * 1.1 + 3) report.taller.push(`${b.h} m under ${L.why.join('+') || L.id} (${L.top} m)`);
      else if (share >= 0.5) mine.push(i);
      else if (share > 0.15) report.partial++;
      if (share > bestShare) { bestShare = share; best = b; }
    }
    if (!mine.length) {
      // a building the outlines do not have (newer than them): it gets one, from its LOD2 footprint, so that
      // it has a collider and a place on the map like the rest (not drawn: l2)
      report.unmatched.push(`${L.why.join('+') || L.id} (${L.h} m)`);
      const p = [];
      for (let i = 0; i < L.ft.length; i++) p.push(Math.round(L.ft[i] * 10) / 10);
      const rec = { p, h: Math.round(L.h * 10) / 10, c: 0xb4b6b8, s: Math.floor(hash(L.h * 997 + L.ft[0]) * 1000), st: 4, l2: 1, t: L.top };
      buildings.push(rec);
      mine.push(buildings.length - 1);
    }
    // the look comes from the outline it replaces (the biggest one), or from the landmark list
    const host = mine.length ? mine.map((i) => buildings[i]).sort((p, q) => Math.abs(area2(q.p)) - Math.abs(area2(p.p)))[0] : best;
    for (const i of mine) {
      buildings[i].l2 = 1; // (the new ones above are already)
      buildings[i].t = Math.max(buildings[i].t || 0, L.top); // the real top: lasers, labels
    }
    report.replaced += mine.length;
    // Tokyo Station is built in code (src/station.js) on its LOD2 footprint and heights: its outlines are
    // replaced (l2) but its LOD2 mesh is not drawn
    if (L.why.includes('tokyostation')) {
      station = stationFrame(L);
      console.log(`  lod2: tokyostation built in code (src/station.js), domes ${station.domes.toFixed(1)} m apart`);
      continue;
    }
    kept.push({ L, host, mine, tower });
  }
  for (const b of buildings) delete b._bb;
  // the platform roofs behind Tokyo Station: PLATEAU has them as long low blocks (which the game would draw
  // as office buildings with windows). They are drawn as open roofs on columns by src/station.js instead
  // (the trains run under them); the blocks stay as colliders (l2).
  if (station) {
    station.sheds = [];
    for (const b of buildings) {
      if (b.l2 || b.h > 21 || b.m) continue;
      const loc = [];
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (let i = 0; i < b.p.length; i += 2) {
        const dx = b.p[i] - station.x, dz = b.p[i + 1] - station.z;
        const u = dx * station.ax + dz * station.az, v = dx * station.az - dz * station.ax;
        loc.push(Math.round(u * 100) / 100, Math.round(v * 100) / 100);
        u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
      }
      // the long platform roofs behind; and in front, the low covered walkways and the porch of the central
      // entrance on the square (solid 5-6 m blocks in PLATEAU)
      const back = u1 - u0 >= 150 && v1 <= -8 && v0 >= -215 && u0 >= -130 && u1 <= 360;
      const front = b.h <= 7.5 && v0 >= 8 && v0 < 14 && v1 < 60 && u0 > -100 && u1 < 260 && (u1 - u0) * (v1 - v0) > 30;
      if (!back && !front) continue;
      b.l2 = 1;
      // (PLATEAU's block in front of a wing runs some 35 m out over the taxi and bus lanes; the canopy itself
      // is the strip along the building)
      const deep = front && v1 - v0 > 12;
      const p = deep ? [u0, v0, u1, v0, u1, v0 + 8, u0, v0 + 8].map((v) => Math.round(v * 100) / 100) : loc;
      station.sheds.push({ h: Math.min(b.h, 5.2), p, ...(front ? { front: 1 } : {}) });
    }
    console.log(`  lod2: ${station.sheds.length} platform roofs and canopies at Tokyo Station drawn as open roofs (${station.sheds.filter((s) => s.front).length} on the square)`);
  }

  // landmarks reach their real tops (crowns and parapets the LOD1 height leaves out): lasers stand there
  for (const lm of landmarks) {
    const hit = kept.find((k) => k.L.why.includes(lm.id));
    if (hit) lm.h = Math.round(Math.max(lm.h, hit.L.top) * 10) / 10;
  }

  // ---------- geometry ----------
  const polys = []; // { nV, nT, f: [8 floats], n: [3 int8], c: [3], info: [4] }
  const verts = [], idx = [], list = [];
  for (const { L, host, tower } of kept) {
    const look = LOOK[L.why.find((w) => LOOK[w])] || {};
    const seedId = host ? host.s : Math.floor(hash(L.h * 1000) * 1000);
    const seed = Math.round((seedId / 1000) * 255);
    const st = look.st ?? host?.st ?? 4;
    const glass = (look.g ?? host?.g) ? 255 : 0;
    const wallC = look.c ?? host?.c ?? 0xc8c6c0;
    const [cr, cg, cb] = rgb(wallC);
    const flatRoof = look.rc != null ? rgb(look.rc) : host?.rc != null ? rgb(host.rc) : [Math.round(cr * 0.35 + 78), Math.round(cg * 0.35 + 77), Math.round(cb * 0.35 + 75)];
    const slopeRoof = look.sc != null ? rgb(look.sc) : [104, 108, 112];
    const bayBase = BAY[st] * (0.9 + 0.2 * (((seedId / 1000) * 7.3) % 1));
    const crownTop = L.top;

    // ground: snap the bottom of the walls to the street (y = 0) where the ground slopes under the building
    let groundTop = 0;
    for (const s of L.s) if (s[0] === 'G') for (const r of s.slice(1)) for (let i = 1; i < r.length; i += 3) groundTop = Math.max(groundTop, r[i]);
    groundTop = Math.min(groundTop, 4);

    // the faces, with their normals
    const faces = [];
    for (const s of L.s) {
      const kind = s[0];
      if (kind === 'G' || kind === 'C') continue; // the underside, and virtual closing faces
      const rings = s.slice(1).map((r) => {
        const out = r.slice();
        for (let i = 1; i < out.length; i += 3) if (out[i] <= groundTop + 0.02) out[i] = 0;
        return out;
      });
      if (tower) {
        // Skytree Town: the tower itself is src/towers.js's; leave out anything of LOD2's standing within its foot
        let cx = 0, cz = 0, top = 0;
        const r0 = rings[0];
        for (let i = 0; i < r0.length; i += 3) { cx += r0[i]; cz += r0[i + 2]; top = Math.max(top, r0[i + 1]); }
        cx /= r0.length / 3; cz /= r0.length / 3;
        if ((Math.hypot(cx - tower.x, cz - tower.z) < 60 && top > 45) || top > 200) { report.towerCut++; continue; }
      }
      const n = newell(rings[0]);
      if (!n || n.area < 0.02) continue;
      faces.push({ kind, rings, n });
    }
    // A temple gate or hall that PLATEAU modelled as a plain box, or with a bare gable (Kaminarimon: hip):
    // its walls stop at the eaves and a hipped roof of dark tile, overhanging, goes on top
    if (look.hip || (look.plain && look.sc != null && !faces.some((f) => f.kind === 'R' && Math.abs(f.n.y) < 0.95))) {
      const box = rectOf(L.ft);
      if (box) {
        const rise = Math.min(0.42 * box.W, 0.45 * L.top), eave = L.top - rise, over = Math.min(1.6, 0.18 * box.W);
        for (const f of faces) for (const r of f.rings) for (let i = 1; i < r.length; i += 3) r[i] = Math.min(r[i], eave);
        for (let i = faces.length - 1; i >= 0; i--) if (faces[i].kind === 'R') faces.splice(i, 1);
        const hl = box.L / 2 + over, hw = box.W / 2 + over, ridge = Math.max(0, box.L / 2 - box.W / 2);
        const P = (u, v, y) => [box.x + box.ux * u - box.uz * v, y, box.z + box.uz * u + box.ux * v];
        const e = [P(-hl, -hw, eave), P(hl, -hw, eave), P(hl, hw, eave), P(-hl, hw, eave)];
        const r0 = P(-ridge, 0, L.top), r1 = P(ridge, 0, L.top);
        const quads = [[e[0], e[1], r1, r0], [e[2], e[3], r0, r1], [e[1], e[2], r1], [e[3], e[0], r0]];
        for (const q of quads) {
          const ring = q.flat();
          let n = newell(ring);
          if (!n) continue;
          if (n.y < 0) { q.reverse(); n = newell(q.flat()); }
          faces.push({ kind: 'R', rings: [q.flat()], n, synth: true });
        }
        const under = [e[3], e[2], e[1], e[0]].flat();
        let n = newell(under);
        if (n && n.y > 0) n = newell([e[0], e[1], e[2], e[3]].flat());
        faces.push({ kind: 'E', rings: [n.y < 0 ? under : [e[0], e[1], e[2], e[3]].flat()], n, synth: true });
        report.roofs = (report.roofs || 0) + 1;
      }
    }
    // all triangles of the building, for the inside/outside test
    const tri = [];
    for (const f of faces) {
      const t = triangulate(f.rings, f.n);
      f.t = t;
      for (let i = 0; i < t.tris.length; i += 3) {
        const p = (k) => [t.verts[3 * k], t.verts[3 * k + 1], t.verts[3 * k + 2]];
        tri.push([p(t.tris[i]), p(t.tris[i + 1]), p(t.tris[i + 2]), f]);
      }
    }
    // Which way does each face look? PLATEAU's rings are meant to run counter-clockwise seen from outside;
    // check by shooting a ray from the face's middle along its normal: crossing the building's other faces
    // an odd number of times means it looks inwards.
    for (const f of faces) {
      if (f.kind === 'I' || f.synth) continue; // installations are open shells, and added roofs are right: trust them
      const t = f.t;
      if (!t.tris.length) continue;
      const a = t.tris[0], b = t.tris[1], c = t.tris[2];
      const o = [0, 1, 2].map((k) => (t.verts[3 * a + k] + t.verts[3 * b + k] + t.verts[3 * c + k]) / 3);
      const d = [f.n.x, f.n.y, f.n.z];
      const start = [o[0] + d[0] * 0.02, o[1] + d[1] * 0.02, o[2] + d[2] * 0.02];
      let crossings = 0;
      for (const [p, q, r, g] of tri) if (g !== f && hits(start, d, p, q, r)) crossings++;
      if (crossings % 2 === 1) {
        f.n = { x: -f.n.x, y: -f.n.y, z: -f.n.z, area: f.n.area };
        for (let i = 0; i < t.tris.length; i += 3) [t.tris[i + 1], t.tris[i + 2]] = [t.tris[i + 2], t.tris[i + 1]];
        report.flipped++;
      }
    }

    // ---------- runs of bays: coplanar walls together, then chains round curves ----------
    // Which faces are walls (windows) and which roofs: PLATEAU's own label first (a steep roof, a dome's
    // side, a temple's hip, is still roof; a leaning wall is still wall), the slope for installations.
    for (const f of faces) {
      const a = Math.abs(f.n.y);
      f.wall = f.kind === 'R' || f.kind === 'F' || f.kind === 'E' ? false : f.kind === 'W' ? a < 0.6 : a < 0.3;
    }
    const walls = faces.filter((f) => f.wall);
    for (const f of walls) {
      const hl = Math.hypot(f.n.x, f.n.z);
      f.T = [-f.n.z / hl, f.n.x / hl]; // along the wall, as the shader's T
      f.N = [f.n.x / hl, f.n.z / hl];
      let u0 = Infinity, u1 = -Infinity, y0 = Infinity, y1 = -Infinity, e0 = null, e1 = null;
      for (let i = 0; i < f.t.verts.length; i += 3) {
        const x = f.t.verts[i], y = f.t.verts[i + 1], z = f.t.verts[i + 2], u = x * f.T[0] + z * f.T[1];
        if (u < u0) { u0 = u; e0 = [x, z]; }
        if (u > u1) { u1 = u; e1 = [x, z]; }
        y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      Object.assign(f, { u0, u1, y0, y1, e0, e1, d: f.N[0] * e0[0] + f.N[1] * e0[1] });
    }
    const runs = [];
    for (const f of walls) {
      let run = runs.find((r) => r.N[0] * f.N[0] + r.N[1] * f.N[1] > 0.9995 && Math.abs(r.d - f.d) < 0.2);
      if (!run) runs.push((run = { N: f.N, T: f.T, d: f.d, u0: Infinity, u1: -Infinity, y0: Infinity, y1: -Infinity, faces: [] }));
      run.faces.push(f);
      f.run = run;
      if (f.u0 < run.u0) { run.u0 = f.u0; run.e0 = f.e0; }
      if (f.u1 > run.u1) { run.u1 = f.u1; run.e1 = f.e1; }
      run.y0 = Math.min(run.y0, f.y0);
      run.y1 = Math.max(run.y1, f.y1);
    }
    // chain: a run whose far end meets the near end of another, turning less than 40 degrees
    for (const r of runs) {
      r.next = null;
      r.prev = null;
    }
    for (const r of runs) {
      let best = null, bd = 0.35;
      for (const s of runs) {
        if (s === r || s.prev) continue;
        const dd = Math.hypot(s.e0[0] - r.e1[0], s.e0[1] - r.e1[1]);
        if (dd < bd && r.N[0] * s.N[0] + r.N[1] * s.N[1] > 0.766 && Math.min(r.y1, s.y1) - Math.max(r.y0, s.y0) > 0.5 * Math.min(r.y1 - r.y0, s.y1 - s.y0)) {
          best = s;
          bd = dd;
        }
      }
      if (best) {
        r.next = best;
        best.prev = r;
      }
    }
    const done = new Set();
    const chain = (start) => {
      const list = [];
      for (let r = start; r && !done.has(r); r = r.next) {
        done.add(r);
        list.push(r);
      }
      let at = 0;
      for (const r of list) {
        r.off = at;
        at += r.u1 - r.u0;
      }
      // narrower than about a bay and a half (columns, fins, the sides of a canopy): no windows
      const bays = at < 2.5 ? 0 : Math.max(1, Math.round(at / bayBase));
      for (const r of list) r.bayW = bays ? at / bays : 0;
    };
    for (const r of runs) if (!r.prev) chain(r);
    for (const r of runs) if (!done.has(r)) chain(r); // closed loops (round towers)

    // ---------- write the faces ----------
    const first = polys.length;
    let tcount = 0;
    const groups = new Map(), order = [];
    for (const f of faces) {
      if (!f.t.tris.length) continue;
      const ny = f.n.y;
      const wall = f.wall;
      let col, info, fl;
      if (wall) {
        const run = f.run || null;
        let c = [cr, cg, cb], s = st, gl = glass;
        // installations on the roof (plant rooms, lift motor rooms) are louvred plant floors
        let code = s + (f.kind === 'I' && f.y0 > 6 ? 8 : 0);
        const pod = look.podium && f.y1 <= look.podium[0] + 1.5;
        if (pod) {
          c = rgb(look.podium[1]);
          s = look.podium[2];
          gl = 0;
          code = s;
        }
        // installations at street level (canopies, their columns, outside stairs) have no windows either
        const plain = look.plain || (f.kind === 'I' && f.y0 <= 6);
        info = [seed, plain ? 255 : 0, gl, code];
        col = c;
        // a temple's walls that do not reach the ground are the gables and the steps between its roofs: dark timber, not vermilion
        if (look.plain && look.sc != null && f.y0 > 4) col = [86, 72, 64];
        // u = (x * tx + z * tz - u0) / bayW, with the run's offset along its chain folded into u0
        const bayW = run && run.bayW ? run.bayW : 0;
        fl = [run ? run.y0 : f.y0, run ? run.y1 : f.y1, crownTop, bayW || 1, f.T[0], f.T[1], run ? run.u0 - run.off : f.u0, bayW ? 1 : 0];
        if (plain) fl = [f.y0, f.y1, crownTop, 1, 0, 0, 0, 0];
      } else if (ny > -0.3) {
        col = ny > 0.95 ? flatRoof : slopeRoof;
        info = [seed, 255, glass, st];
        fl = [0, 0, crownTop, 1, 0, 0, 0, 0];
      } else {
        // the underside of an overhang
        col = [Math.round(cr * 0.55), Math.round(cg * 0.55), Math.round(cb * 0.55)];
        info = [seed, 255, glass, st];
        fl = [0, 0, crownTop, 1, 0, 0, 0, 0];
      }
      // faces that share every number (the pieces of one façade or one roof plane) become one record
      // with their corners shared: PLATEAU cuts façades into many strips
      const nn = [Math.round(f.n.x * 127), Math.round(f.n.y * 127), Math.round(f.n.z * 127)];
      const key = [...fl.map((v) => Math.round(v * 1000)), ...nn, ...col, ...info].join(',');
      let g = groups.get(key);
      if (!g || g.verts.length / 3 + f.t.verts.length / 3 > 65535) groups.set(key, (g = { fl, n: nn, col, info, verts: [], tris: [], at: new Map() }));
      const map = f.t.verts.length / 3 > 0 ? new Array(f.t.verts.length / 3) : [];
      for (let i = 0; i < map.length; i++) {
        const x = f.t.verts[3 * i], y = f.t.verts[3 * i + 1], z = f.t.verts[3 * i + 2];
        const k = `${Math.round(x * 200)},${Math.round(y * 200)},${Math.round(z * 200)}`;
        let j = g.at.get(k);
        if (j == null) {
          j = g.verts.length / 3;
          g.verts.push(x, y, z);
          g.at.set(k, j);
        }
        map[i] = j;
      }
      for (const i of f.t.tris) g.tris.push(map[i]);
      if (!g.listed) {
        g.listed = true;
        order.push(g);
      }
      tcount += f.t.tris.length / 3;
    }
    for (const g of order) {
      polys.push({ nV: g.verts.length / 3, nT: g.tris.length / 3, fl: g.fl, n: g.n, col: g.col, info: g.info });
      for (const v of g.verts) verts.push(v);
      for (const i of g.tris) idx.push(i);
    }
    const [x0, z0] = [L.ft[0], L.ft[1]];
    list.push({
      id: L.id, why: L.why.length ? L.why : undefined, h: L.h, top: L.top,
      chunk: Math.floor(x0 / CHUNK) * 4096 + Math.floor(z0 / CHUNK),
      p0: first, pn: polys.length - first, tris: tcount, replaces: kept.find((k) => k.L === L).mine.length,
    });
    report.buildings++;
    report.triangles += tcount;
  }
  report.polygons = polys.length;
  report.vertices = verts.length / 3;

  // ---------- the file ----------
  // header: 'L2B1', u32 length of the JSON, JSON, padding to 4; then per polygon: u16 [vertices, triangles],
  // f32 [base, top, building top, bay width, tx, tz, u0, windows?], i8 [normal x, y, z, 0], u8 [r, g, b, 0],
  // u8 [seed, roof, glass, style]; then f32 [x, y, z] per vertex and u16 triangle corners, local to each polygon.
  const P = polys.length;
  const counts = new Uint16Array(P * 2), fl = new Float32Array(P * 8), nor = new Int8Array(P * 4), col = new Uint8Array(P * 4), info = new Uint8Array(P * 4);
  polys.forEach((p, i) => {
    counts[2 * i] = p.nV;
    counts[2 * i + 1] = p.nT;
    fl.set(p.fl, 8 * i);
    nor.set([...p.n, 0], 4 * i);
    col.set([...p.col, 0], 4 * i);
    info.set(p.info, 4 * i);
  });
  const pos = new Float32Array(verts), tri = new Uint16Array(idx);
  const head = { v: 1, buildings: list, polygons: P, vertices: pos.length / 3, triangles: tri.length / 3 };
  let json = Buffer.from(JSON.stringify(head));
  json = Buffer.concat([json, Buffer.alloc((4 - ((8 + json.length) % 4)) % 4, 0x20)]);
  const top = Buffer.alloc(8);
  top.write('L2B1', 0, 'ascii');
  top.writeUInt32LE(json.length, 4);
  const part = (a) => {
    const b = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
    return Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
  };
  const file = Buffer.concat([top, json, part(counts), part(fl), part(nor), part(col), part(info), part(pos), part(tri)]);
  await writeFile(outFile, file);
  report.bytes = file.length;
  console.log(`lod2: ${report.buildings} PLATEAU LOD2 buildings replace ${report.replaced} outlines (${report.partial} outlines partly under one kept as they are); ${report.polygons.toLocaleString()} faces, ${report.triangles.toLocaleString()} triangles, ${report.vertices.toLocaleString()} vertices; ${report.flipped} faces turned outwards; ${outFile} ${(file.length / 1e6).toFixed(2)} MB`);
  if (report.broken.length) console.log(`  lod2: incomplete LOD2, outline kept: ${report.broken.join(', ')}`);
  if (report.taller.length) console.log(`  lod2: taller outlines kept: ${report.taller.join(', ')}`);
  if (report.unmatched.length) console.log(`  lod2: no outline under ${report.unmatched.length}, given one as their collider: ${report.unmatched.join(', ')}`);
  return { file: outFile.replace(/^public\//, ''), buildings: report.buildings, triangles: report.triangles, bytes: file.length, ...(station ? { station } : {}) };
}
