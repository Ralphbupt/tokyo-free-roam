// Narrows the streets to the buildings. OSM gives a street's centre line; its width is a guess by class
// (tools/build-city.mjs: 8.5 m for any residential street without a width tag), and in Tokyo most side
// streets are narrower than that: the PLATEAU walls then stand on the drawn carriageway, and lanes, kerbside
// parking and the cars in them run into the buildings. Here each street is cut at its junctions (the points
// where src/city.js and the traffic graph already end a stretch) and every stretch is narrowed to the room
// its buildings leave: twice the nearest wall's distance from the centre line, less a hand's breadth, but
// never below a floor for its class. One width per stretch: a street that narrowed piece by piece showed
// a step in its kerb and lane lines every few metres. Stretches that end up the same are joined again, so
// an untouched street stays one road exactly as before.
//
// A building the centre line itself runs into (a service lane into a courtyard or under a building, a
// footprint drawn across a street) cannot be fixed by narrowing: it is left alone and only counted. Nor can a
// street narrower than its floor. Where, after narrowing, a car in one of the stretch's lanes (as
// src/road-layout.js lays them out) would still touch a wall, the stretch is marked t = 1 ("tight"): the
// traffic (src/traffic.js) does not go there, and the film's drives route round it (src/autodrive.js).
//
// solids: rings [x, z, ...] of everything standing on the ground (building outlines from the ground up and
// PLATEAU LOD2 footprints, whose walls can stand a little outside the outlines they replace).

import { ringHitsBox } from '../src/collide.js';
import { roadLayout, laneOffsetOf } from '../src/road-layout.js';

const KEY = (x, z) => Math.round(x * 10) * 100003 + Math.round(z * 10); // as src/city.js NODE_KEY
const MARGIN = 0.15; // kerb kept this far off the wall
// narrowest a street may become, by class (0 expressway/trunk, 1 main, 2 side street, 3 service lane);
// a two-way side street at 4 m is Tokyo's legal minimum road and still passes two cars (road-layout.js)
const floorOf = (r) => (r.c <= 1 ? 7 : r.c === 2 ? (r.o ? 3 : 4) : 3);

function segSeg(ax, az, bx, bz, cx, cz, dx, dz) {
  const pd = (px, pz, ax, az, bx, bz) => {
    const ux = bx - ax, uz = bz - az, l = ux * ux + uz * uz || 1;
    const t = Math.max(0, Math.min(1, ((px - ax) * ux + (pz - az) * uz) / l));
    return Math.hypot(px - ax - ux * t, pz - az - uz * t);
  };
  const cr = (ax, az, bx, bz, px, pz) => (bx - ax) * (pz - az) - (bz - az) * (px - ax);
  const d1 = cr(ax, az, bx, bz, cx, cz), d2 = cr(ax, az, bx, bz, dx, dz), d3 = cr(cx, cz, dx, dz, ax, az), d4 = cr(cx, cz, dx, dz, bx, bz);
  if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  return Math.min(pd(cx, cz, ax, az, bx, bz), pd(dx, dz, ax, az, bx, bz), pd(ax, az, cx, cz, dx, dz), pd(bx, bz, cx, cz, dx, dz));
}
function inRing(x, z, p) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

// The solids in a grid, and the distance from a centre-line segment to the nearest one it does not run into.
export class SolidIndex {
  constructor(rings, cell = 40) {
    this.cell = cell;
    this.rings = [];
    this.grid = new Map();
    for (const p of rings) {
      if (!p || p.length < 6) continue;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let i = 0; i < p.length; i += 2) {
        x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
        z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]);
      }
      const id = this.rings.push({ p, x0, x1, z0, z1 }) - 1;
      for (let a = Math.floor(x0 / cell); a <= Math.floor(x1 / cell); a++)
        for (let b = Math.floor(z0 / cell); b <= Math.floor(z1 / cell); b++) {
          const k = a * 65536 + b;
          if (!this.grid.has(k)) this.grid.set(k, []);
          this.grid.get(k).push(id);
        }
    }
  }
  // { free, crossed }: nearest distance (up to reach) from the segment to a solid's wall, leaving out the
  // solids the segment runs into (crossed: how many of those). clipA / clipB: count only walls beside the
  // segment, not beyond that end, where the street ends (at a T-junction the building across the other
  // street, or the one a dead end stops at, does not say how wide the street is)
  room(ax, az, bx, bz, reach, clipA = false, clipB = false) {
    const L = Math.hypot(bx - ax, bz - az) || 1e-9, ux = (bx - ax) / L, uz = (bz - az) / L;
    const along = (x, z) => (x - ax) * ux + (z - az) * uz;
    const c = this.cell, seen = new Set();
    let free = reach, crossed = 0;
    for (let a = Math.floor((Math.min(ax, bx) - reach) / c); a <= Math.floor((Math.max(ax, bx) + reach) / c); a++)
      for (let b = Math.floor((Math.min(az, bz) - reach) / c); b <= Math.floor((Math.max(az, bz) + reach) / c); b++)
        for (const id of this.grid.get(a * 65536 + b) || []) {
          if (seen.has(id)) continue;
          seen.add(id);
          const s = this.rings[id];
          if (s.x0 > Math.max(ax, bx) + reach || s.x1 < Math.min(ax, bx) - reach || s.z0 > Math.max(az, bz) + reach || s.z1 < Math.min(az, bz) - reach) continue;
          const p = s.p;
          let d = Infinity;
          for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) d = Math.min(d, segSeg(ax, az, bx, bz, p[j], p[j + 1], p[i], p[i + 1]));
          if (d < 1e-3 || inRing(ax, az, p) || inRing(bx, bz, p)) { crossed++; continue; }
          if ((clipA || clipB) && d < free) {
            // again, with each wall cut to the part beside the segment
            d = Infinity;
            for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
              let px = p[j], pz = p[j + 1], qx = p[i], qz = p[i + 1];
              const tp = along(px, pz), tq = along(qx, qz);
              let lo = 0, hi = 1;
              if (clipA) { if (tp < 0 && tq < 0) continue; if (tp < 0) lo = Math.max(lo, tp / (tp - tq)); if (tq < 0) hi = Math.min(hi, tp / (tp - tq)); }
              if (clipB) { if (tp > L && tq > L) continue; if (tp > L) lo = Math.max(lo, (tp - L) / (tp - tq)); if (tq > L) hi = Math.min(hi, (tp - L) / (tp - tq)); }
              if (lo > hi) continue;
              const ex = qx - px, ez = qz - pz;
              d = Math.min(d, segSeg(ax, az, bx, bz, px + ex * lo, pz + ez * lo, px + ex * hi, pz + ez * hi));
            }
          }
          if (d < free) free = d;
        }
    return { free, crossed };
  }
  // a box of half-sizes a (along the unit direction f) and s (across) round (x, z) overlaps a solid
  hitBox(x, z, fx, fz, a, s) {
    const c = this.cell, r = Math.hypot(a, s), seen = new Set();
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++)
      for (let j = Math.floor((z - r) / c); j <= Math.floor((z + r) / c); j++)
        for (const id of this.grid.get(i * 65536 + j) || []) {
          if (seen.has(id)) continue;
          seen.add(id);
          const q = this.rings[id];
          if (x + r < q.x0 || x - r > q.x1 || z + r < q.z0 || z - r > q.z1) continue;
          if (ringHitsBox(q.p, x, z, fx, fz, a, s)) return true;
        }
    return false;
  }
}

// Would a car in one of the lanes of street r, between its points i0 and i1 (q: [x, z] each), at width w, touch a wall? A car's box (2.4 m by
// 1.8 m) every 2 m along each lane, leaving the 6 m at either end where cars turn: sampled exactly as the
// traffic graph poses its cars (RoadGraph.pose in src/traffic.js), and as tools/audit-street.mjs checks them.
function tight(index, q, i0, i1, w, r) {
  const L = roadLayout(w, r.l || 1, !!r.o, r.c);
  const n = i1 - i0 + 1, cum = new Float32Array(n), pts = new Float32Array(2 * n);
  for (let k = 0; k < n; k++) {
    pts[2 * k] = q[i0 + k][0];
    pts[2 * k + 1] = q[i0 + k][1];
    if (k) cum[k] = cum[k - 1] + Math.hypot(pts[2 * k] - pts[2 * k - 2], pts[2 * k + 1] - pts[2 * k - 1]);
  }
  const len = cum[n - 1];
  const at = (d, lat) => {
    let i = 1;
    while (i < n - 1 && cum[i] < d) i++;
    const t = (d - cum[i - 1]) / Math.max(cum[i] - cum[i - 1], 1e-6);
    let dx = pts[2 * i] - pts[2 * i - 2], dz = pts[2 * i + 1] - pts[2 * i - 1];
    const l = Math.hypot(dx, dz) || 1;
    dx /= l;
    dz /= l;
    return index.hitBox(pts[2 * i - 2] + (pts[2 * i] - pts[2 * i - 2]) * t - dz * lat, pts[2 * i - 1] + (pts[2 * i + 1] - pts[2 * i - 1]) * t + dx * lat, dx, dz, 1.2, 0.9);
  };
  for (const forward of L.oneway ? [true] : [true, false])
    for (let lane = 0; lane < L.n; lane++) {
      const off = laneOffsetOf(L, lane, forward);
      // (a reverse lane: s from its own start, offset to its own right, which is the drawing direction's left)
      for (let s = 6; s < len - 6; s += 2) if (forward ? at(s, off) : at(len - s, -off)) return true;
    }
  return false;
}

// roads: city.roads (changed in place). Returns what it did.
export function fitRoads(roads, solids) {
  const index = new SolidIndex(solids);
  const degree = new Map();
  for (const r of roads) {
    if (r.k !== 0 || r.c > 2) continue;
    for (let i = 0; i < r.p.length; i += 2) {
      const k = KEY(r.p[i], r.p[i + 1]);
      degree.set(k, (degree.get(k) || 0) + (i === 0 || i === r.p.length - 2 ? 1 : 2));
    }
  }
  // service lanes (not in the traffic graph, not lane-painted) are cut wherever another street meets them
  const touch = new Map();
  for (const r of roads) if (r.k === 0) for (let i = 0; i < r.p.length; i += 2) touch.set(KEY(r.p[i], r.p[i + 1]), (touch.get(KEY(r.p[i], r.p[i + 1])) || 0) + 1);
  const stats = { stretches: 0, narrowed: 0, roadsChanged: 0, roadsOut: 0, area: 0, floored: 0, crossed: 0, tight: 0 };
  const out = [];
  for (const r of roads) {
    if (r.k !== 0 || r.y || r.p.length < 4) { out.push(r); continue; }
    const n = r.p.length / 2, floor = Math.min(floorOf(r), r.w);
    const q = [];
    for (let i = 0; i < n; i++) q.push([r.p[2 * i], r.p[2 * i + 1]]);
    const cut = (i) => (r.c <= 2 ? (degree.get(KEY(q[i][0], q[i][1])) || 0) >= 3 : (touch.get(KEY(q[i][0], q[i][1])) || 0) >= 2);
    // the stretches [i0, i1] between junctions, the width each may have, and whether it is too tight for traffic
    const parts = [];
    let start = 0;
    for (let i = 1; i < n; i++) {
      if (i < n - 1 && !cut(i)) continue;
      let free = r.w / 2;
      for (let j = start; j < i; j++) {
        const room = index.room(q[j][0], q[j][1], q[j + 1][0], q[j + 1][1], r.w / 2, j === 0, j + 1 === n - 1); // (walls beyond the street's own ends do not count; a ribbon ends square)
        if (room.crossed) stats.crossed++;
        free = Math.min(free, room.free);
      }
      let w = r.w;
      if (free < r.w / 2) {
        // a wall stands on the drawn carriageway
        w = Math.min(r.w, Math.max(floor, Math.floor(2 * (free - MARGIN) * 10) / 10));
        if (2 * (free - MARGIN) < floor) stats.floored++;
      }
      const t = r.c <= 2 && tight(index, q, start, i, w, r);
      stats.stretches++;
      if (w < r.w) stats.narrowed++;
      if (t) stats.tight++;
      parts.push({ i0: start, i1: i, w, t });
      start = i;
    }
    // join neighbouring stretches of the same width and tightness
    const runs = [];
    for (const u of parts) {
      const last = runs[runs.length - 1];
      if (last && last.w === u.w && last.t === u.t) last.i1 = u.i1;
      else runs.push({ ...u });
    }
    if (runs.length === 1 && runs[0].w === r.w && !runs[0].t) { out.push(r); continue; }
    stats.roadsChanged++;
    for (const u of runs) {
      const piece = { ...r, w: u.w, p: r.p.slice(2 * u.i0, 2 * u.i1 + 2) };
      if (u.t) piece.t = 1;
      stats.area += (r.w - u.w) * len(piece.p);
      out.push(piece);
      stats.roadsOut++;
    }
  }
  roads.length = 0;
  for (const r of out) roads.push(r);
  stats.area = Math.round(stats.area); // m² of carriageway given back to the pavements
  return stats;
}
const len = (p) => {
  let s = 0;
  for (let i = 2; i < p.length; i += 2) s += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
  return s;
};
