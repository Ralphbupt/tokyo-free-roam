// Writes public/cities/<key>.far.json: the rest of Tokyo around a district, drawn at lower detail by
// src/far-city.js so that the city does not stop at the edge of the district's box.
//
//   AREA=shibuya node tools/far-city.mjs
//   AREA=shibuya FAR_OUT=/tmp/shibuya.far.json node tools/far-city.mjs   (write elsewhere, e.g. to compare)
//
// What goes in, all in the district's own frame (metres, +x east, +z south, origin = the box centre):
//   buildings  PLATEAU outlines and measured heights (tools/plateau.mjs), fewer and simpler with distance
//   water      Tokyo Bay (built from the coastline), rivers, canals, moats, ponds
//   green      parks, gardens, woods, cemeteries of about a hectare and more, and the shrine and palace
//              grounds (src/far-city.js gives the wooded ones near the district a canopy of tree crowns)
//   roads      motorways, trunk, primary and secondary roads (lit at night)
//   towers     Tokyo Tower and Tokyo Skytree, which the browser draws as their own shapes
// Layout: buildings { h: heights, n: points per outline, p: outline points in decimetres, each as the
// step from the previous point of the same outline (the first from 0, 0) }; water and green: triangles
// as flat x, z lists (m, 1 decimal); greenKinds: [kind, triangles, ...] runs over green (kind 0 wood, 1 park,
// 2 cemetery, 3 grass, 4 shrine or palace forest); roads { w: widths,
// n: points per road, p: x, z (m) }; towers [{ id, x, z, h }].
// Ground layers are pre-triangulated and cut out of the district box (which has its own, finer copy).
// The OpenStreetMap parts come from the all-Tokyo caches in data/raw/osm-cache (tools/osm-caches.py).
//   出典：国土交通省 Project PLATEAU    © OpenStreetMap contributors

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Earcut } from 'three/src/extras/Earcut.js';
import { AREA, OSM_CACHE_DIR } from './area.mjs';
import { plateauIn } from './plateau.mjs';
import { GROUNDS } from './plant-trees.mjs';

const CACHE = OSM_CACHE_DIR;
const REACH = 16000; // how far beyond the box edge the far city goes (m); haze hides everything past ~10 km
// Which buildings to keep, by distance from the box edge: [up to (m), minimum height (m), outline simplified
// to (m), smallest footprint (m²)]. Near the seam nearly everything stays so the density matches the
// district; further out only what still shows above the roofs in front of it.
const BANDS = [
  [800, 5, 0.8, 12],
  [1800, 10, 1.2, 12],
  [4000, 18, 2, 12],
  [9000, 33, 3, 12],
  [16000, 60, 5, 12],
];
// Small houses (under this footprint, m²) are kept only this close to the seam (m): they are the bulk of
// the outlines but further off they hide among their neighbours.
const HOUSE = [50, 600];
const MIN_GREEN = 10000; // m², about a hectare
const MIN_WATER = 1500; // m²: Tokyo's canals and moats are narrow but long, so keep them
const OVERLAP = 30; // ground layers reach this far under the district's own (no hairline at the seam)
// Landmarks PLATEAU holds as one solid block that the browser draws as a proper shape instead.
// keep: if the block also covers other buildings, a stand-in height for what stays (m).
const TOWERS = [
  { id: 'tokyo-tower', lat: 35.6586, lon: 139.7454, h: 333, radius: 60 },
  // PLATEAU merges the tower with the whole Skytree Town (Solamachi mall, East Tower) into one outline;
  // the outline stays at the mall's height and the tower is drawn on top.
  { id: 'skytree', lat: 35.7101, lon: 139.8107, h: 634, radius: 80, keep: 40 },
];

const city = JSON.parse(await readFile(AREA.cityFile, 'utf8'));
const { lat0, lon0, mx, mz, bounds } = city.meta;
const X = (lon) => (lon - lon0) * mx;
const Z = (lat) => -(lat - lat0) * mz;
const r1 = (v) => Math.round(v * 10) / 10;
// distance from (x, z) to the district box (0 inside it)
const edgeDist = (x, z) => Math.hypot(Math.max(bounds.x0 - x, 0, x - bounds.x1), Math.max(bounds.z0 - z, 0, z - bounds.z1));
const inBox = (x, z) => x >= bounds.x0 && x <= bounds.x1 && z >= bounds.z0 && z <= bounds.z1;
const reachBox = { x0: bounds.x0 - REACH, x1: bounds.x1 + REACH, z0: bounds.z0 - REACH, z1: bounds.z1 + REACH };
const latlonBox = {
  south: lat0 - reachBox.z1 / mz, north: lat0 - reachBox.z0 / mz,
  west: lon0 + reachBox.x0 / mx, east: lon0 + reachBox.x1 / mx,
};

// ---------------------------------------------------------------- geometry helpers
const ringArea = (r) => {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return s / 2;
};
const inRing = (x, z, r) => {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i], [xj, zj] = r[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};
// Douglas-Peucker on an open polyline
function simplifyLine(pts, tol) {
  if (pts.length < 3 || tol <= 0) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, az] = pts[a], [bx, bz] = pts[b];
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz) || 1e-9;
    let worst = -1, wd = tol;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][0] - ax) * dz - (pts[i][1] - az) * dx) / len;
      if (d > wd) { wd = d; worst = i; }
    }
    if (worst > 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}
// a closed ring: split at the point furthest from the first so both halves keep their shape
function simplifyRing(ring, tol) {
  if (ring.length <= 4 || tol <= 0) return ring;
  let far = 0, fd = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = (ring[i][0] - ring[0][0]) ** 2 + (ring[i][1] - ring[0][1]) ** 2;
    if (d > fd) { fd = d; far = i; }
  }
  const a = simplifyLine(ring.slice(0, far + 1), tol), b = simplifyLine(ring.slice(far).concat([ring[0]]), tol);
  const out = a.concat(b.slice(1, -1));
  return out.length >= 3 ? out : ring;
}
// Sutherland-Hodgman: a convex polygon cut to one side of an axis line. axis 0 = x, 1 = z; keep v >= at (sign 1) or <= at (sign -1)
function clipHalf(poly, axis, at, sign) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i], prev = poly[(i + poly.length - 1) % poly.length];
    const ci = (cur[axis] - at) * sign >= 0, pi = (prev[axis] - at) * sign >= 0;
    if (ci !== pi) {
      const t = (at - prev[axis]) / (cur[axis] - prev[axis]);
      out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]);
    }
    if (ci) out.push(cur);
  }
  return out;
}
// The part of a triangle that lies outside the box b, as triangles (flat x, z list). The outside of a box
// is four convex strips: north and south of it at full width, west and east between them.
function outsideBox(tri, b, out) {
  const xs = [tri[0][0], tri[1][0], tri[2][0]], zs = [tri[0][1], tri[1][1], tri[2][1]];
  if (Math.min(...xs) >= b.x0 && Math.max(...xs) <= b.x1 && Math.min(...zs) >= b.z0 && Math.max(...zs) <= b.z1) return;
  if (Math.max(...xs) <= b.x0 || Math.min(...xs) >= b.x1 || Math.max(...zs) <= b.z0 || Math.min(...zs) >= b.z1) {
    for (const p of tri) out.push(r1(p[0]), r1(p[1]));
    return;
  }
  const strips = [
    (p) => clipHalf(p, 1, b.z0, -1),
    (p) => clipHalf(p, 1, b.z1, 1),
    (p) => clipHalf(clipHalf(clipHalf(p, 1, b.z0, 1), 1, b.z1, -1), 0, b.x0, -1),
    (p) => clipHalf(clipHalf(clipHalf(p, 1, b.z0, 1), 1, b.z1, -1), 0, b.x1, 1),
  ];
  for (const cut of strips) {
    const poly = cut(tri);
    for (let i = 1; i + 1 < poly.length; i++) out.push(r1(poly[0][0]), r1(poly[0][1]), r1(poly[i][0]), r1(poly[i][1]), r1(poly[i + 1][0]), r1(poly[i + 1][1]));
  }
}
// A polygon ({ outer, holes } of [x, z] rings) as triangles outside the district box.
const hole = { x0: bounds.x0 + OVERLAP, x1: bounds.x1 - OVERLAP, z0: bounds.z0 + OVERLAP, z1: bounds.z1 - OVERLAP };
function triangulate(poly, out) {
  const flat = [], holeIdx = [];
  for (const p of poly.outer) flat.push(p[0], p[1]);
  for (const h of poly.holes) {
    holeIdx.push(flat.length / 2);
    for (const p of h) flat.push(p[0], p[1]);
  }
  const tris = Earcut.triangulate(flat, holeIdx.length ? holeIdx : null, 2);
  const at = (i) => [flat[2 * i], flat[2 * i + 1]];
  for (let i = 0; i < tris.length; i += 3) outsideBox([at(tris[i]), at(tris[i + 1]), at(tris[i + 2])], hole, out);
}
const geomRing = (geom) => {
  const r = geom.map((g) => [X(g.lon), Z(g.lat)]);
  if (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r.pop();
  return r;
};
const boxOf = (r) => {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  return { x0, x1, z0, z1 };
};
const touches = (a, b) => a.x0 <= b.x1 && a.x1 >= b.x0 && a.z0 <= b.z1 && a.z1 >= b.z0;

// Multipolygon relations: stitch the member ways into closed rings (by node position).
function stitch(ways) {
  const key = (g) => `${g.lat},${g.lon}`;
  const pool = ways.filter((w) => w.geometry && w.geometry.length > 1).map((w) => w.geometry.slice());
  const rings = [];
  while (pool.length) {
    let chain = pool.pop(), guard = 0;
    while (key(chain[0]) !== key(chain[chain.length - 1]) && guard++ < 10000) {
      const end = key(chain[chain.length - 1]);
      const i = pool.findIndex((g) => key(g[0]) === end || key(g[g.length - 1]) === end);
      if (i < 0) break;
      let next = pool.splice(i, 1)[0];
      if (key(next[0]) !== end) next = next.slice().reverse();
      chain = chain.concat(next.slice(1));
    }
    if (chain.length >= 4 && key(chain[0]) === key(chain[chain.length - 1])) rings.push(geomRing(chain));
  }
  return rings;
}
function polygonsOf(el) {
  if (el.type === 'way') {
    const g = el.geometry;
    if (!g || g.length < 4 || g[0].lat !== g[g.length - 1].lat || g[0].lon !== g[g.length - 1].lon) return [];
    return [{ outer: geomRing(g), holes: [] }];
  }
  if (el.type !== 'relation' || !el.members) return [];
  const outers = stitch(el.members.filter((m) => m.type === 'way' && m.role !== 'inner')).map((outer) => ({ outer, holes: [] }));
  for (const h of stitch(el.members.filter((m) => m.type === 'way' && m.role === 'inner'))) {
    const p = outers.find((o) => inRing(h[0][0], h[0][1], o.outer));
    if (p) p.holes.push(h);
  }
  return outers;
}
// Keep a polygon if it is big enough and near enough; simplify it the further away it is.
function prepare(poly, minArea) {
  const bb = boxOf(poly.outer);
  if (!touches(bb, reachBox)) return null;
  const a = Math.abs(ringArea(poly.outer)) - poly.holes.reduce((s, h) => s + Math.abs(ringArea(h)), 0);
  if (a < minArea) return null;
  const d = edgeDist(Math.max(bb.x0, Math.min(0, bb.x1)), Math.max(bb.z0, Math.min(0, bb.z1)));
  const tol = d < 1500 ? 0.8 : d < 5000 ? 2.5 : 6;
  const outer = simplifyRing(poly.outer, tol);
  const holes = poly.holes.map((h) => simplifyRing(h, tol)).filter((h) => h.length >= 3 && Math.abs(ringArea(h)) > minArea * 0.1);
  return { outer, holes, area: a, bb };
}

// ---------------------------------------------------------------- buildings
const bandOf = (d) => BANDS.findIndex((b) => d < b[0]);
// The height a building needs to be kept. Across each band edge the rule changes gradually (a building's
// own hash decides which side's rule it follows), so the thinning does not show as a line on the ground.
const spread = (lat, lon) => {
  let k = (Math.imul(Math.round(lat * 1e6), 0x9e3779b1) ^ Math.imul(Math.round(lon * 1e6), 0x85ebca6b)) >>> 0;
  k = Math.imul(k ^ (k >>> 15), 0x2c1b3c6d) >>> 0;
  return ((k ^ (k >>> 13)) >>> 0) / 4294967296;
};
function minHeight(d, lat, lon) {
  for (let i = 0; i + 1 < BANDS.length; i++) {
    const edge = BANDS[i][0], w = edge * 0.4;
    if (d < edge - w / 2) return BANDS[i][1];
    if (d < edge + w / 2) return spread(lat, lon) < (d - (edge - w / 2)) / w ? BANDS[i + 1][1] : BANDS[i][1];
  }
  return d < BANDS[BANDS.length - 1][0] ? BANDS[BANDS.length - 1][1] : Infinity;
}
const towerHits = TOWERS.map(() => []);
const { buildings: raw, read, copies } = await plateauIn(latlonBox, (h, lat, lon) => {
  const x = X(lon), z = Z(lat);
  return !inBox(x, z) && h >= minHeight(edgeDist(x, z), lat, lon);
});
const out = { h: [], n: [], p: [] };
const perBand = BANDS.map(() => 0);
let points = 0;
for (const b of raw) {
  const x = X(b.lon), z = Z(b.lat);
  const t = TOWERS.findIndex((tw) => Math.hypot(X(tw.lon) - x, Z(tw.lat) - z) < tw.radius && b.h > 150);
  let h = b.h;
  if (t >= 0) {
    towerHits[t].push({ h: r1(b.h), verts: b.ring.length, size: (() => { const bb = boxOf(b.ring.map((q) => [X(q[1]), Z(q[0])])); return `${Math.round(bb.x1 - bb.x0)} x ${Math.round(bb.z1 - bb.z0)} m`; })() });
    if (!TOWERS[t].keep) continue;
    h = TOWERS[t].keep;
  }
  const band = bandOf(edgeDist(x, z));
  let ring = b.ring.map((q) => [X(q[1]), Z(q[0])]);
  ring = simplifyRing(ring, BANDS[band][2]);
  // drop slivers left by simplifying, and small houses away from the seam
  const footprint = Math.abs(ringArea(ring));
  if (ring.length < 3 || footprint < BANDS[band][3]) continue;
  if (footprint < HOUSE[0] && edgeDist(x, z) > HOUSE[1]) continue;
  out.h.push(r1(Math.min(h, 400)));
  out.n.push(ring.length);
  // decimetres, each point as the step from the one before (the first from the origin): short numbers
  let qx = 0, qz = 0;
  for (const [px, pz] of ring) {
    const ix = Math.round(px * 10), iz = Math.round(pz * 10);
    out.p.push(ix - qx, iz - qz);
    qx = ix;
    qz = iz;
  }
  perBand[band]++;
  points += ring.length;
}
console.log(`plateau: read ${read} records (${copies} duplicate copies skipped), ${raw.length} outside the box pass the height rule`);
BANDS.forEach(([to, minH], i) => console.log(`  band ${i ? BANDS[i - 1][0] / 1000 : 0}-${to / 1000} km, >= ${minH} m: ${perBand[i]} buildings`));
console.log(`  ${out.h.length} buildings, ${points} outline points`);
TOWERS.forEach((tw, i) => console.log(`  ${tw.id}: PLATEAU has ${towerHits[i].length ? towerHits[i].map((r) => `h ${r.h} m, ${r.verts}-point outline ${r.size}`).join('; ') : 'nothing over 150 m'} -> ${tw.keep ? `kept at ${tw.keep} m` : 'removed'}; drawn as a tower`));

// ---------------------------------------------------------------- water
const water = [];
const waterEls = JSON.parse(await readFile(join(CACHE, 'tokyo.water.overpass.44km.json'), 'utf8')).elements;
let waterPolys = 0;
for (const el of waterEls) {
  if (el.tags?.natural !== 'water') continue;
  if (['wastewater', 'construction', 'fishpond'].includes(el.tags.water)) continue; // treatment tanks and building sites
  for (const poly of polygonsOf(el)) {
    const p = prepare(poly, MIN_WATER);
    if (!p) continue;
    triangulate(p, water);
    waterPolys++;
  }
}
// Tokyo Bay is not a polygon in OpenStreetMap: it is the coastline, a line with the land on its left.
// Chain the coastline ways, cut them to the reach box, and close the sea by walking the box's edge.
{
  const coast = waterEls.filter((el) => el.type === 'way' && el.tags?.natural === 'coastline' && el.nodes && el.geometry);
  const byStart = new Map();
  const byEnd = new Map();
  for (const w of coast) {
    byStart.set(w.nodes[0], w);
    byEnd.set(w.nodes[w.nodes.length - 1], w);
  }
  const used = new Set(), chains = [];
  for (const w of coast) {
    if (used.has(w)) continue;
    // walk back to the start of this chain, then forward along it
    let first = w, guard = 0;
    while (guard++ < 100000) {
      const prev = byEnd.get(first.nodes[0]);
      if (!prev || prev === w || used.has(prev)) break;
      first = prev;
    }
    const pts = [];
    let cur = first;
    while (cur && !used.has(cur)) {
      used.add(cur);
      const g = cur.geometry.map((q) => [X(q.lon), Z(q.lat)]);
      pts.push(...(pts.length ? g.slice(1) : g));
      cur = byStart.get(cur.nodes[cur.nodes.length - 1]);
    }
    const closed = pts.length > 3 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
    chains.push({ pts, closed });
  }
  // the sea is worked out a little beyond the reach, so its cut edge stays in the haze
  const R = { x0: reachBox.x0 - 2000, x1: reachBox.x1 + 2000, z0: reachBox.z0 - 2000, z1: reachBox.z1 + 2000 };
  const inR = (p) => p[0] > R.x0 && p[0] < R.x1 && p[1] > R.z0 && p[1] < R.z1;
  // where segment a-b crosses the edge of R (parameter along it), entering or leaving
  const cross = (a, b) => {
    let t0 = 0, t1 = 1;
    const dx = b[0] - a[0], dz = b[1] - a[1];
    for (const [p, q] of [[-dx, a[0] - R.x0], [dx, R.x1 - a[0]], [-dz, a[1] - R.z0], [dz, R.z1 - a[1]]]) {
      if (p === 0) { if (q < 0) return null; continue; }
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    }
    return t0 <= t1 ? [t0, t1] : null;
  };
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const islands = [], pieces = [];
  for (const c of chains) {
    if (c.closed && c.pts.every(inR)) {
      islands.push(c.pts.slice(0, -1));
      continue;
    }
    let piece = inR(c.pts[0]) ? [c.pts[0]] : null;
    if (piece) console.log('  coastline: a chain starts inside the box (gap in the data); it is joined along the edge');
    for (let i = 0; i + 1 < c.pts.length; i++) {
      const a = c.pts[i], b = c.pts[i + 1], s = cross(a, b);
      if (!s) continue;
      const ain = inR(a), bin = inR(b);
      if (!ain) piece = [lerp(a, b, s[0])];
      if (!piece) piece = [a];
      if (bin) piece.push(b);
      else {
        piece.push(lerp(a, b, s[1]));
        pieces.push(piece);
        piece = null;
      }
    }
    if (piece && piece.length > 1) pieces.push(piece);
  }
  // position along R's edge, going round with the inside on the right (in x east, z south that is
  // clockwise on a map: along the north edge eastwards, down the east edge, ...)
  const W = R.x1 - R.x0, H = R.z1 - R.z0, P = 2 * (W + H);
  const along = (p) => {
    const e = 0.5;
    if (Math.abs(p[1] - R.z0) < e) return p[0] - R.x0;
    if (Math.abs(p[0] - R.x1) < e) return W + (p[1] - R.z0);
    if (Math.abs(p[1] - R.z1) < e) return W + H + (R.x1 - p[0]);
    return 2 * W + H + (R.z1 - p[1]);
  };
  const corners = [[W, [R.x1, R.z0]], [W + H, [R.x1, R.z1]], [2 * W + H, [R.x0, R.z1]], [P, [R.x0, R.z0]]];
  // the coastline keeps the land on its left, so the sea lies to its right: trace the sea's outline
  // along a piece, then along R's edge (with the sea on the right too) to the next piece that starts there.
  const open = pieces.map((pc) => ({ pts: pc, a: along(pc[0]), b: along(pc[pc.length - 1]), done: false }));
  const seas = [];
  for (const start of open) {
    if (start.done) continue;
    const ring = [];
    let cur = start, guard = 0;
    while (cur && !cur.done && guard++ < 10000) {
      cur.done = true;
      ring.push(...cur.pts);
      // the next piece start going on round the edge from where this one leaves it
      let best = null, bd = Infinity;
      for (const o of open) {
        const d = (o.a - cur.b + P) % P;
        if ((!o.done || o === start) && d < bd) { bd = d; best = o; }
      }
      for (const [at, pt] of corners.concat(corners.map(([at, pt]) => [at + P, pt]))) {
        const d = at - cur.b;
        if (d > 0 && d < bd) ring.push(pt);
      }
      cur = best;
    }
    if (ring.length >= 3) seas.push(ring);
  }
  let seaArea = 0;
  for (const ring of seas) {
    // the sea is on the right going round: in x east, z south that is a positive area here
    const poly = { outer: ring, holes: islands.filter((isl) => inRing(isl[0][0], isl[0][1], ring) && Math.abs(ringArea(isl)) > 2000) };
    const a = ringArea(ring);
    if (a <= 0) {
      console.log(`  coastline: a ring of ${ring.length} points winds the wrong way (land); skipped`);
      continue;
    }
    seaArea += a;
    triangulate({ outer: simplifyRing(ring, 4), holes: poly.holes.map((h) => simplifyRing(h, 4)) }, water);
  }
  console.log(`water: ${waterPolys} polygons; sea: ${chains.length} coastline chains, ${pieces.length} pieces crossing the reach, ${islands.length} islands, ${(seaArea / 1e6).toFixed(0)} km² of sea`);
}

// ---------------------------------------------------------------- green
const GREEN_KIND = (t) =>
  t.natural === 'wood' || t.landuse === 'forest' ? 0 // woods: dark canopy
  : t.leisure === 'park' || t.leisure === 'garden' || t.leisure === 'nature_reserve' ? 1 // Tokyo's parks are mostly trees
  : t.landuse === 'cemetery' ? 2
  : t.leisure === 'golf_course' || t.landuse === 'grass' || t.leisure === 'recreation_ground' || t.landuse === 'village_green' || t.natural === 'scrub' || t.natural === 'grassland' ? 3
  : -1;
const greens = [];
for (const el of JSON.parse(await readFile(join(CACHE, 'tokyo.green.overpass.17.22km.json'), 'utf8')).elements) {
  const k = GREEN_KIND(el.tags || {});
  if (k < 0) continue;
  for (const poly of polygonsOf(el)) {
    const p = prepare(poly, MIN_GREEN);
    if (p) greens.push({ k, ...p });
  }
}
// The shrine and palace grounds OSM leaves partly unmapped (Meiji Jingu, the Imperial Palace inside its
// moats): dark forest under everything else, the same outlines tools/plant-trees.mjs fills in the districts.
const grounds = [];
for (const g of GROUNDS) {
  if (!g.ring || g.fill !== 'forest') continue;
  const p = prepare({ outer: g.ring.map(([lat, lon]) => [X(lon), Z(lat)]), holes: [] }, 0);
  if (p) grounds.push({ k: 4, ...p });
}
// big ones first, so that a wood inside a park is drawn over it (the grounds before them all)
greens.sort((a, b) => b.area - a.area);
greens.unshift(...grounds);
const green = [[], [], [], []];
const greenOrder = []; // [kind, triangle-count] runs, in drawing order
for (const g of greens) {
  const t = [];
  triangulate(g, t);
  if (!t.length) continue;
  green[0].push(...t);
  greenOrder.push(g.k, t.length / 6);
}
console.log(`green: ${greens.length} areas over ${MIN_GREEN / 1e4} ha (${(greens.reduce((s, g) => s + g.area, 0) / 1e6).toFixed(1)} km²)`);

// ---------------------------------------------------------------- roads
const ROAD_W = { motorway: 20, trunk: 18, primary: 14, secondary: 10, motorway_link: 8, trunk_link: 8, primary_link: 8 };
const roads = { w: [], n: [], p: [] };
let roadKm = 0;
for (const el of JSON.parse(await readFile(join(CACHE, 'tokyo.far-roads.overpass.json'), 'utf8')).elements) {
  const w = ROAD_W[el.tags?.highway];
  if (!w || !el.geometry) continue;
  const pts = el.geometry.map((g) => [X(g.lon), Z(g.lat)]);
  // cut out the stretches inside the district (it has its own streets): keep runs of points outside it
  let run = [];
  const flush = () => {
    if (run.length > 1) {
      const bb = boxOf(run);
      if (touches(bb, reachBox)) {
        const d = edgeDist(Math.max(bb.x0, Math.min(0, bb.x1)), Math.max(bb.z0, Math.min(0, bb.z1)));
        const s = simplifyLine(run, d < 2000 ? 1 : 3);
        roads.w.push(w);
        roads.n.push(s.length);
        for (const [x, z] of s) roads.p.push(r1(x), r1(z));
        for (let i = 1; i < s.length; i++) roadKm += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]) / 1000;
      }
    }
    run = [];
  };
  for (const p of pts) {
    if (p[0] > hole.x0 && p[0] < hole.x1 && p[1] > hole.z0 && p[1] < hole.z1) flush();
    else run.push(p);
  }
  flush();
}
console.log(`roads: ${roads.n.length} stretches, ${roadKm.toFixed(0)} km`);

// ---------------------------------------------------------------- write
const towers = TOWERS.map((t) => ({ id: t.id, x: r1(X(t.lon)), z: r1(Z(t.lat)), h: t.h }));
const far = {
  meta: { key: AREA.key, reach: REACH, bounds, attribution: '出典：国土交通省 Project PLATEAU; © OpenStreetMap contributors' },
  buildings: out,
  water,
  green: green[0],
  greenKinds: greenOrder,
  roads,
  towers,
};
// FAR_OUT writes somewhere else (to compare a rebuild with the committed file without touching it).
const file = process.env.FAR_OUT || AREA.cityFile.replace(/\.json$/, '.far.json');
const json = JSON.stringify(far);
await writeFile(file, json);
console.log(`towers: ${towers.map((t) => `${t.id} at x ${t.x}, z ${t.z}`).join('; ')}`);
console.log(`${file}: ${(json.length / 1e6).toFixed(2)} MB (water ${water.length / 6} triangles, green ${green[0].length / 6}, roads ${roads.p.length / 2} points)`);
