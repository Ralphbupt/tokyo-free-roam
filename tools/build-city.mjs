// Turns the raw Overpass downloads in data/raw/ into the compact public/city.json the game loads.
// Usage: node tools/build-city.mjs
// Coordinates in the output are metres in a local frame: +x east, +z south, origin at the bbox centre.
// With REGION (tools/world.mjs) it builds a region's whole box in the one world frame instead, uncut, to
// data/raw/world/<region>/build/city.json; tools/tiles-cut.mjs then cuts that into 1 km tiles.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { AREA } from './area.mjs';
import { plantCity } from './plant-trees.mjs';
import { prepareTowers, clearTowerFeet } from './towers.mjs';
import { buildRails, clearRailTrees } from './rails.mjs';
import { placeSigns } from './signage.mjs';
import { LANDMARKS as TOKYO_LANDMARKS, ZH_NAMES } from './landmarks.mjs';
import { applyLod2 } from './lod2-city.mjs';
import { fitRoads } from './road-fit.mjs';

const { south, west, north, east } = AREA.bbox;
// the projection: a district's own (origin at its box's centre), or for a REGION the world's
const { lat0, lon0, mx: MX, mz: MZ } = AREA.frame;
const REGION = AREA.region;
const X = (lon) => (lon - lon0) * MX;
const Z = (lat) => -(lat - lat0) * MZ;
const r1 = (v) => Math.round(v * 10) / 10;

const BOUNDS = { x0: X(west), x1: X(east), z0: Z(north), z1: Z(south) };
const grow = (b, m) => ({ x0: b.x0 - m, x1: b.x1 + m, z0: b.z0 - m, z1: b.z1 + m });

// ---------- small helpers ----------
const num = (v) => {
  if (v == null) return NaN;
  const m = String(v).match(/-?\d+(\.\d+)?/);
  if (!m) return NaN;
  let n = parseFloat(m[0]);
  if (/ft|'/.test(String(v))) n *= 0.3048;
  return n;
};
const hash = (n) => {
  let h = (Math.abs(Math.floor(n)) ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const toRing = (geom) => {
  const pts = geom.map((g) => [X(g.lon), Z(g.lat)]);
  if (pts.length > 1) {
    const a = pts[0], b = pts[pts.length - 1];
    if (Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01) pts.pop();
  }
  // drop consecutive duplicates
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.abs(q[0] - p[0]) > 0.02 || Math.abs(q[1] - p[1]) > 0.02) out.push(p);
  }
  return out;
};
const isClosed = (geom) => {
  if (!geom || geom.length < 4) return false;
  const a = geom[0], b = geom[geom.length - 1];
  return a.lat === b.lat && a.lon === b.lon;
};
const area = (ring) => {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return s / 2;
};
const centroid = (ring) => {
  let cx = 0, cz = 0, a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    cx += (ring[j][0] + ring[i][0]) * f;
    cz += (ring[j][1] + ring[i][1]) * f;
    a += f;
  }
  if (Math.abs(a) < 1e-6) return ring[0];
  return [cx / (3 * a), cz / (3 * a)];
};
const inRing = (x, z, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1], xj = ring[j][0], zj = ring[j][1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};
const inPoly = (x, z, poly) => inRing(x, z, poly.outer) && !poly.holes.some((h) => inRing(x, z, h));
const bboxOf = (ring) => {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of ring) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  return { x0, x1, z0, z1 };
};
const overlaps = (a, b) => a.x0 <= b.x1 && a.x1 >= b.x0 && a.z0 <= b.z1 && a.z1 >= b.z0;
const interiorPoint = (ring) => {
  const c = centroid(ring);
  if (inRing(c[0], c[1], ring)) return c;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], d = ring[(i + 2) % ring.length];
    const p = [(a[0] + b[0] + d[0]) / 3, (a[1] + b[1] + d[1]) / 3];
    if (inRing(p[0], p[1], ring)) return p;
  }
  return c;
};

// Sutherland–Hodgman clip of a ring against an axis-aligned box.
function clipRing(ring, b) {
  const edges = [
    [(p) => p[0] >= b.x0, (p, q) => [b.x0, p[1] + ((q[1] - p[1]) * (b.x0 - p[0])) / (q[0] - p[0])]],
    [(p) => p[0] <= b.x1, (p, q) => [b.x1, p[1] + ((q[1] - p[1]) * (b.x1 - p[0])) / (q[0] - p[0])]],
    [(p) => p[1] >= b.z0, (p, q) => [p[0] + ((q[0] - p[0]) * (b.z0 - p[1])) / (q[1] - p[1]), b.z0]],
    [(p) => p[1] <= b.z1, (p, q) => [p[0] + ((q[0] - p[0]) * (b.z1 - p[1])) / (q[1] - p[1]), b.z1]],
  ];
  let out = ring;
  for (const [inside, cut] of edges) {
    const src = out;
    out = [];
    for (let i = 0; i < src.length; i++) {
      const cur = src[i], prev = src[(i + src.length - 1) % src.length];
      const ci = inside(cur), pi = inside(prev);
      if (ci) {
        if (!pi) out.push(cut(prev, cur));
        out.push(cur);
      } else if (pi) out.push(cut(prev, cur));
    }
    if (out.length < 3) return [];
  }
  return out;
}

// Stitch the member ways of a multipolygon relation into closed rings.
function assemble(members) {
  const key = (g) => `${g.lat},${g.lon}`;
  const build = (ways) => {
    const rings = [];
    const pool = ways.filter((w) => w.geometry && w.geometry.length > 1).map((w) => w.geometry.slice());
    while (pool.length) {
      let chain = pool.pop();
      let guard = 0;
      while (key(chain[0]) !== key(chain[chain.length - 1]) && guard++ < 10000) {
        const end = key(chain[chain.length - 1]);
        const i = pool.findIndex((g) => key(g[0]) === end || key(g[g.length - 1]) === end);
        if (i < 0) break;
        let next = pool.splice(i, 1)[0];
        if (key(next[0]) !== end) next = next.slice().reverse();
        chain = chain.concat(next.slice(1));
      }
      if (chain.length >= 4 && key(chain[0]) === key(chain[chain.length - 1])) rings.push(toRing(chain));
    }
    return rings.filter((r) => r.length >= 3);
  };
  const outers = build(members.filter((m) => m.type === 'way' && m.role !== 'inner'));
  const inners = build(members.filter((m) => m.type === 'way' && m.role === 'inner'));
  const polys = outers.map((outer) => ({ outer, holes: [] }));
  for (const h of inners) {
    const p = polys.find((pl) => inRing(h[0][0], h[0][1], pl.outer));
    if (p) p.holes.push(h);
  }
  return polys;
}

const polysOf = (el) => {
  if (el.type === 'way') {
    if (!isClosed(el.geometry)) return [];
    const outer = toRing(el.geometry);
    return outer.length >= 3 ? [{ outer, holes: [] }] : [];
  }
  if (el.type === 'relation' && el.members) return assemble(el.members);
  return [];
};

// ---------- colours ----------
const NAMED = {
  black: 0x1c1d1f, white: 0xf2f1ec, gray: 0x8c8c8c, grey: 0x8c8c8c, silver: 0xb9bcc0, red: 0xa63a2e, maroon: 0x6e2a25,
  brown: 0x7b5a42, beige: 0xd9cdb0, tan: 0xc8ab84, yellow: 0xdcc66a, orange: 0xc98346, green: 0x5f7f5a, blue: 0x4f6f96,
  navy: 0x2c3b5a, pink: 0xd9a9a5, purple: 0x6b5878, gold: 0xc9a54a, ivory: 0xece8d6, khaki: 0xc3b68a, cream: 0xe8dfc4,
  darkgray: 0x55585b, darkgrey: 0x55585b, lightgray: 0xc4c5c6, lightgrey: 0xc4c5c6, dimgray: 0x666666, dimgrey: 0x666666,
  slategray: 0x67727d, slategrey: 0x67727d, lightblue: 0x9db9cf, darkblue: 0x2b3f66, darkred: 0x7a2a22, darkgreen: 0x35543a,
  olive: 0x77774a, teal: 0x3f7a7a, cyan: 0x6fb6c2, turquoise: 0x5fb0a8, salmon: 0xd08f7c, coral: 0xcf7a5f, sienna: 0x94553a,
  peru: 0xb8834f, wheat: 0xdccfa9, linen: 0xe9e2d4, bisque: 0xe6d2b5, chocolate: 0x8a4f2c, firebrick: 0x9a3328, glass: 0x6f8ea3,
  lightbrown: 0xa9825f, darkbrown: 0x5a4131, sandstone: 0xcbb994, terracotta: 0xb5674a, copper: 0x7fa58c, bronze: 0x7a6248,
};
function parseColour(v) {
  if (!v) return null;
  let s = String(v).trim().toLowerCase().split(';')[0].replace(/[\s_-]/g, '');
  if (NAMED[s] != null) return NAMED[s];
  let m = s.match(/^#([0-9a-f]{6})$/);
  if (m) return parseInt(m[1], 16);
  m = s.match(/^#([0-9a-f]{3})$/);
  if (m) return parseInt(m[1].split('').map((c) => c + c).join(''), 16);
  return null;
}
// Keep façades readable: lift near-black, calm near-white.
function tame(c) {
  let r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  if (l < 42) {
    const k = 42 - l;
    r += k; g += k; b += k * 1.1;
  } else if (l > 236) {
    const k = 236 / l;
    r *= k; g *= k; b *= k;
  }
  const c8 = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return (c8(r) << 16) | (c8(g) << 8) | c8(b);
}
// Tokyo's walls: most low and mid-rise buildings are clad in small ceramic tile or painted panel, in
// off-white, pale grey and beige; a minority in muted brown or dark tile. Almost none are bare red brick.
const PAL = {
  brick: [0x8f4f3d, 0x9c5b45, 0x7d4636, 0xa8674e, 0x6f4034, 0xb07a5c, 0x8a5a48], // only where OSM says brick
  white: [0xe4e2dc, 0xdcd9d1, 0xe9e6de, 0xd3d1ca, 0xdfdcd2, 0xcfcdc8, 0xe6e1d6],
  beige: [0xd6ccb6, 0xcec3ab, 0xdbd2bf, 0xc6baa2, 0xd2c7b4, 0xbfb49e],
  stone: [0xcfc5ae, 0xd8cfba, 0xbfb49c, 0xc9bda3, 0xb5ab98, 0xddd6c6, 0xa9a08e, 0xc4b79b],
  grey: [0xa9a9a5, 0x9c9d9d, 0xb4b3ad, 0x8e9092, 0xbdbbb5, 0x84878a],
  brown: [0x8c7765, 0x7d6a5c, 0x9a8672, 0x6f6157, 0xa39080], // brown tile, much greyer than brick
  dark: [0x5a5d60, 0x4c4f53, 0x66686a, 0x54514e],
  glass: [0x6f8ea3, 0x5f7f96, 0x7c9aa9, 0x53708a, 0x86a2ae, 0x4d6679, 0x6a8791],
  steel: [0x5c6468, 0x6b7378, 0x4b5257, 0x7a8287],
};
function fallbackColour(seed, h, material) {
  const pick = (arr, k = 1) => arr[Math.floor(hash(seed * 7 + k) * arr.length)];
  if (material === 'brick') return { c: pick(PAL.brick), g: 0 };
  if (material === 'glass' || material === 'mirror') return { c: pick(PAL.glass), g: 1 };
  if (material === 'metal' || material === 'steel') return { c: pick(PAL.steel), g: 1 };
  if (material === 'concrete') return { c: pick(PAL.grey), g: 0 };
  if (material === 'stone' || material === 'limestone' || material === 'marble' || material === 'granite') return { c: pick(PAL.stone), g: 0 };
  const r = hash(seed * 3 + 11);
  const of = (table) => {
    let acc = 0;
    for (const [share, pal, g] of table) if (r < (acc += share)) return { c: pick(PAL[pal]), g };
    const [, pal, g] = table[table.length - 1];
    return { c: pick(PAL[pal]), g };
  };
  // PLATEAU gives every building a height and nothing about its walls, so the mix is by height alone.
  if (h > 100) return of([[0.6, 'glass', 1], [0.16, 'steel', 1], [0.16, 'white', 0], [0.08, 'grey', 0]]);
  if (h > 45) return of([[0.38, 'glass', 1], [0.1, 'steel', 1], [0.26, 'white', 0], [0.16, 'grey', 0], [0.1, 'beige', 0]]);
  if (h > 15) return of([[0.1, 'glass', 1], [0.34, 'white', 0], [0.22, 'grey', 0], [0.18, 'beige', 0], [0.1, 'brown', 0], [0.06, 'dark', 0]]);
  return of([[0.4, 'white', 0], [0.2, 'beige', 0], [0.2, 'grey', 0], [0.12, 'brown', 0], [0.08, 'dark', 0]]);
}

// ---------- load ----------
const load = async (n) => JSON.parse(await readFile(`${AREA.raw}/${n}.json`, 'utf8')).elements;
const [rawB, rawR, rawN] = await Promise.all([load('buildings'), load('roads'), load('nature')]);
// Tokyo Tower and Skytree are built in code by the game (src/towers.js); their survey boxes make way here.
const towers = prepareTowers(rawB, { X, Z, bbox: AREA.bbox });

// ---------- buildings ----------
const FLOOR = 3.4;
const outlines = [];
const parts = [];
for (const el of rawB) {
  const t = el.tags || {};
  if (el.type === 'relation' && t.type !== 'multipolygon') continue;
  if (t.location === 'underground' || num(t.layer) < 0) continue;
  const isPart = t['building:part'] && t['building:part'] !== 'no';
  const isBuilding = t.building && t.building !== 'no';
  if (!isPart && !isBuilding) continue;
  for (const poly of polysOf(el)) {
    const a = Math.abs(area(poly.outer));
    if (a < 4) continue;
    const rec = { id: el.id, t, poly, area: a, bb: bboxOf(poly.outer), partArea: 0, parent: null };
    (isPart ? parts : outlines).push(rec);
  }
}

// Which outline does each part belong to? (Simple 3D Buildings: parts replace the outline.)
const CELL = 120;
const grid = new Map();
const cellKey = (i, j) => i * 100000 + j;
outlines.forEach((o, idx) => {
  for (let i = Math.floor(o.bb.x0 / CELL); i <= Math.floor(o.bb.x1 / CELL); i++)
    for (let j = Math.floor(o.bb.z0 / CELL); j <= Math.floor(o.bb.z1 / CELL); j++) {
      const k = cellKey(i, j);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(idx);
    }
});
for (const p of parts) {
  const [cx, cz] = interiorPoint(p.poly.outer);
  const cand = grid.get(cellKey(Math.floor(cx / CELL), Math.floor(cz / CELL))) || [];
  let best = null;
  for (const idx of cand) {
    const o = outlines[idx];
    if (cx < o.bb.x0 || cx > o.bb.x1 || cz < o.bb.z0 || cz > o.bb.z1) continue;
    if (!inRing(cx, cz, o.poly.outer)) continue;
    if (!best || o.area < best.area) best = o;
  }
  if (best) {
    p.parent = best;
    best.partArea += p.area;
  }
}

// ---------- landmarks ----------
// The district's famous buildings and places (tools/landmarks.mjs). A building is matched to the PLATEAU
// outline its point stands in (the tallest, where small outlines overlap a big one; else the nearest within 25 m): that
// outline is the landmark's footprint and its surveyed height is the landmark's height. A tower that
// src/towers.js builds takes its spot from city.towers. Places are only a point to search for and label.
// (A landmark could still be shown as a detailed model, public/models/landmarks/<id>; none is made yet.)
// Smallest rectangle around a ring: try the direction of every edge and keep the tightest box.
function tightBox(ring) {
  let best = null;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.5) continue;
    const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, z] of ring) {
      const u = x * ux + z * uz, v = -x * uz + z * ux;
      if (u < u0) u0 = u;
      if (u > u1) u1 = u;
      if (v < v0) v0 = v;
      if (v > v1) v1 = v;
    }
    const area = (u1 - u0) * (v1 - v0);
    if (best && area >= best.area) continue;
    const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
    const long = u1 - u0 >= v1 - v0;
    best = {
      area,
      x: cu * ux - cv * uz, z: cu * uz + cv * ux,
      L: Math.max(u1 - u0, v1 - v0), W: Math.min(u1 - u0, v1 - v0),
      // direction of the long side, as an angle in the x-z plane
      a: long ? Math.atan2(uz, ux) : Math.atan2(ux, -uz),
    };
  }
  return best;
}
const landmarks = [];
const landmarkPlaces = []; // every landmark, building or not, for the search and the labels
{
  const rows = [];
  const pct = (h, want) => (want ? `${h >= want ? '+' : ''}${Math.round(((h - want) / want) * 100)}%` : '');
  // (a REGION takes every entry, of any district or gap, that stands in its box: they are all by latitude
  // and longitude, so a tile shows the same landmarks whichever run built it)
  const defs = REGION ? Object.values(TOKYO_LANDMARKS).flat() : TOKYO_LANDMARKS[AREA.key] || [];
  for (const def of defs) {
    const x = X(def.lon), z = Z(def.lat);
    if (x < BOUNDS.x0 || x > BOUNDS.x1 || z < BOUNDS.z0 || z > BOUNDS.z1) {
      if (!REGION) console.log(`landmark ${def.id}: outside the district, skipped`);
      continue;
    }
    const place = { n: def.en, ja: def.ja, zh: def.zh, x: r1(x), z: r1(z), h: 0, star: 1 };
    if (def.pin) place.pin = 1;
    if (def.place) {
      landmarkPlaces.push(place);
      continue;
    }
    if (def.tower) {
      const t = towers.find((k) => k.id === def.tower);
      if (!t) {
        console.log(`landmark ${def.id}: tower ${def.tower} is not built here, skipped`);
        continue;
      }
      Object.assign(place, { x: t.x, z: t.z, h: t.h });
      landmarkPlaces.push(place);
      rows.push([def.id, t.h, def.h, pct(t.h, def.h), `(${def.tower}, src/towers.js)`]);
      continue;
    }
    let main = outlines.filter((o) => inRing(x, z, o.poly.outer)).sort((p, q) => (num(q.t.height) || 0) - (num(p.t.height) || 0))[0];
    if (!main) {
      let best = 25;
      for (const o of outlines) {
        if (x < o.bb.x0 - best || x > o.bb.x1 + best || z < o.bb.z0 - best || z > o.bb.z1 + best) continue;
        const [cx, cz] = interiorPoint(o.poly.outer), d = Math.hypot(cx - x, cz - z);
        if (d < best) {
          best = d;
          main = o;
        }
      }
    }
    if (!main) {
      console.log(`landmark ${def.id}: no building outline at its spot, kept as a place only`);
      landmarkPlaces.push(place);
      continue;
    }
    const box = tightBox(main.poly.outer), h = r1(num(main.t.height) || 0), [cx, cz] = interiorPoint(main.poly.outer);
    Object.assign(place, { x: r1(cx), z: r1(cz), h, osm: main.t.name || undefined });
    landmarkPlaces.push(place);
    const out = { id: def.id, x: r1(box.x), z: r1(box.z), L: r1(box.L), W: r1(box.W), a: Math.round(box.a * 1000) / 1000, h, n: def.en, zh: def.zh };
    if (def.pin) out.pin = 1;
    landmarks.push({ id: def.id, recs: [main], only: null, out, shape: def.shape });
    rows.push([def.id, h, def.h, pct(h, def.h), main.t.name || '(no OSM name)']);
  }
  console.log(`landmarks of ${AREA.key}: matched PLATEAU height / expected / difference / OSM name of the outline`);
  for (const [id, h, want, d, name] of rows) console.log(`  ${id.padEnd(18)} ${String(h).padStart(6)} m  ${String(want ?? '-').padStart(6)}  ${d.padStart(5)}  ${name}`);
}
// A landmark's own silhouette, where its PLATEAU outline extruded to one height would be plainly wrong
// (shape in tools/landmarks.mjs). Returns tiers as massing() does, or null.
//   twin: one block to two thirds of the height, then two towers on the ends of its long side
//         (the Metropolitan Government Building: it divides at the 33rd floor)
function landmarkShape(shape, ring, h) {
  if (shape !== 'twin') return null;
  const box = tightBox(ring), ux = Math.cos(box.a), uz = Math.sin(box.a);
  const toUV = ring.map(([x, z]) => [x * ux + z * uz, -x * uz + z * ux]);
  const u0 = Math.min(...toUV.map((p) => p[0])), u1 = Math.max(...toUV.map((p) => p[0])), L = u1 - u0;
  const end = (a, b) => clipRing(toUV, { x0: a, x1: b, z0: -1e6, z1: 1e6 }).map(([u, v]) => [u * ux - v * uz, u * uz + v * ux]);
  const north = end(u0, u0 + 0.37 * L), south = end(u1 - 0.37 * L, u1), split = h * 0.66;
  if (north.length < 3 || south.length < 3) return null;
  return [{ ring, m: 0, h: split, nr: 1 }, { ring: north, m: split, h }, { ring: south, m: split, h }];
}
const landmarkOf = (rec) => {
  for (let i = 0; i < landmarks.length; i++) {
    if (landmarks[i].only) {
      if (landmarks[i].only.has(rec)) return i;
      continue;
    }
    const [cx, cz] = interiorPoint(rec.poly.outer);
    for (const o of landmarks[i].recs) {
      if (rec === o || rec.parent === o) return i;
      if (cx >= o.bb.x0 && cx <= o.bb.x1 && cz >= o.bb.z0 && cz <= o.bb.z1 && inRing(cx, cz, o.poly.outer)) return i;
    }
  }
  return -1;
};

// ---------- the look and shape of ordinary buildings ----------
// OpenStreetMap gives most buildings an outline and a height and nothing more. Each one is given a
// facade style here (the game's building shader draws it), and tall plain outlines get the massing
// their kind has in New York: masonry towers step back, glass towers stand on a podium and end in
// a screened plant floor. Buildings that mappers have modelled in parts are left exactly as mapped.
//   st: 0 pre-war masonry, 1 brick walk-up, 2 art deco tower, 3 glass curtain wall,
//       4 ribbon windows (post-war concrete and metal), 5 dark metal-and-glass grid
function styleOf(c, g, h, seed) {
  const r = (c >> 16) & 255, gr = (c >> 8) & 255, b = c & 255;
  const l = 0.299 * r + 0.587 * gr + 0.114 * b, spread = Math.max(r, gr, b) - Math.min(r, gr, b);
  const red = r > gr * 1.22 && r > b * 1.3, k = hash(seed * 5 + 3);
  if (g) {
    if (l < 118 && spread < 26) return 5;
    return h < 40 && k < 0.5 ? 4 : 3;
  }
  // Tokyo: houses and small blocks have separate windows (1); the mid-rise office and mixed-use blocks
  // that line every street have bands of windows between bands of tile (4), some a heavier grid (0).
  // No art deco (2): Tokyo's towers are post-war.
  if (h < 13) return 1;
  if (h < 60) return red ? 0 : k < 0.68 ? 4 : 0;
  return red ? 0 : 4;
}
function hullArea(ring) {
  const pts = ring.map((p) => [p[0], p[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return Math.abs(area(half(pts).concat(half(pts.slice().reverse()))));
}
// The ring moved inwards by d on every side, or null if it does not survive that.
function inset(ring, d) {
  const n = ring.length, a0 = area(ring), sign = Math.sign(a0);
  if (!sign || n < 3) return null;
  const lines = [];
  for (let i = 0; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    const ex = q[0] - p[0], ez = q[1] - p[1], len = Math.hypot(ex, ez);
    if (len < 0.3) continue;
    // the inward side of an edge depends on which way round the ring goes
    const nx = (-ez / len) * sign, nz = (ex / len) * sign;
    lines.push({ x: p[0] + nx * d, z: p[1] + nz * d, ex: ex / len, ez: ez / len, len });
  }
  if (lines.length < 3) return null;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const a = lines[(i + lines.length - 1) % lines.length], b = lines[i];
    const den = a.ex * b.ez - a.ez * b.ex;
    if (Math.abs(den) < 0.05) out.push([b.x, b.z]);
    else {
      const t = ((b.x - a.x) * b.ez - (b.z - a.z) * b.ex) / den;
      out.push([a.x + a.ex * t, a.z + a.ez * t]);
    }
  }
  const a1 = area(out);
  if (Math.sign(a1) !== sign || Math.abs(a1) < Math.abs(a0) * 0.12 || Math.abs(a1) >= Math.abs(a0)) return null;
  // no side may have turned round or all but vanished
  for (let i = 0; i < out.length; i++) {
    const p = out[i], q = out[(i + 1) % out.length], l = lines[i];
    if ((q[0] - p[0]) * l.ex + (q[1] - p[1]) * l.ez < Math.min(1.5, l.len * 0.25)) return null;
  }
  return out;
}
const COPPER = [0x6f9a8a, 0x7f8f78, 0xb09a5a, 0x5f6f6a, 0x8c8478];
function massing(ring, h, st, seed) {
  const a = Math.abs(area(ring));
  if (h < 45 || ring.length > 12 || a < 260 || a / hullArea(ring) < 0.9) return null;
  const W = tightBox(ring).W;
  if (W < 14) return null;
  const k = (i) => hash(seed * 13 + i * 7.7);
  const tiers = [];
  // Tokyo: no setbacks or podiums. The outlines are surveyed, and its towers rise sheer; New York's zoning
  // steps (below, kept for reference behind this flag) would contradict the real shapes. A tall glass
  // tower still gets the screened plant floor on top, which Japanese towers do have.
  const SETBACKS = false;
  if (!SETBACKS) {
    if (h < 70 || st < 3) return null;
    const crown = 5 + 5 * k(6), screen = inset(ring, 1.2 + 1.5 * k(7));
    if (!screen || h < crown * 3) return null;
    return [{ ring, m: 0, h: h - crown, nr: 1 }, { ring: screen, m: h - crown, h, cr: 1 }];
  }
  if (st === 2 || st === 0) {
    const steps = st === 2 ? (h > 180 ? 3 : 2) + (k(1) < 0.35 ? 1 : 0) : h >= 60 && k(1) < 0.55 ? 1 : 0;
    if (!steps) return null;
    let at = h * (st === 2 ? 0.46 + 0.16 * k(2) : 0.68 + 0.14 * k(2)), cur = ring, base = 0;
    const each = Math.min(W * (0.07 + 0.05 * k(3)), 7);
    for (let i = 0; i < steps; i++) {
      const next = inset(cur, each * (1 + 0.25 * i));
      if (!next) break;
      tiers.push({ ring: cur, m: base, h: at, nr: 1 });
      base = at;
      cur = next;
      at += (h - at) * (i === steps - 2 ? 1 : 0.42 + 0.2 * k(4 + i));
    }
    if (!tiers.length) return null;
    const last = { ring: cur, m: base, h };
    if (st === 2 && k(9) < 0.45) {
      last.r = Math.min(tightBox(cur).W * (0.5 + 0.5 * k(10)), (h - base) * 0.5);
      last.rc = COPPER[Math.floor(k(11) * COPPER.length)];
    }
    tiers.push(last);
    return tiers;
  }
  if (h < 70) return null;
  let cur = ring, base = 0;
  if (a > 1100 && k(1) < 0.6) {
    const next = inset(cur, Math.min(W * (0.08 + 0.1 * k(3)), 9));
    if (next) {
      tiers.push({ ring: cur, m: 0, h: 16 + 14 * k(2), nr: 1 });
      base = tiers[0].h;
      cur = next;
    }
  }
  if (h > 150 && k(4) < 0.5) {
    const next = inset(cur, Math.min(W * 0.07, 5));
    if (next) {
      const at = h * (0.62 + 0.18 * k(5));
      tiers.push({ ring: cur, m: base, h: at, nr: 1 });
      base = at;
      cur = next;
    }
  }
  const crown = 6 + 6 * k(6), screen = inset(cur, 1.2 + 1.5 * k(7));
  if (screen && h - base > crown * 3) {
    tiers.push({ ring: cur, m: base, h: h - crown, nr: 1 });
    tiers.push({ ring: screen, m: h - crown, h, cr: 1 });
  } else tiers.push({ ring: cur, m: base, h });
  return tiers.length > 1 ? tiers : null;
}

const buildings = [];
const places = [];
let skippedOutlines = 0, shaped = 0;
const flat = (ring) => {
  const out = [];
  for (const [x, z] of ring) out.push(r1(x), r1(z));
  return out;
};
function emit(rec, isPart) {
  const t = rec.t;
  const pt = rec.parent ? rec.parent.t : {};
  const seedId = rec.parent ? rec.parent.id : rec.id;
  let h = num(t.height);
  const levels = num(t['building:levels']);
  if (!(h > 0)) h = levels > 0 ? levels * FLOOR + 1.5 : isPart ? 10 : 9 + hash(rec.id) * 13;
  let mh = num(t.min_height);
  if (!(mh >= 0)) {
    const ml = num(t['building:min_level']);
    mh = ml > 0 ? ml * FLOOR : 0;
  }
  if (h > 600) h = 600;
  if (h <= mh + 0.5) h = mh + 3;

  const material = (t['building:material'] || pt['building:material'] || '').toLowerCase();
  let c = parseColour(t['building:colour'] || t['building:color'] || pt['building:colour'] || pt['building:color']);
  let g = material === 'glass' || material === 'mirror' || material === 'metal' ? 1 : 0;
  if (c == null) {
    const fb = fallbackColour(seedId, rec.parent ? num(pt.height) || h : h, material);
    c = fb.c;
    g = fb.g;
  }
  const out = { p: flat(rec.poly.outer), h: r1(h), c: tame(c), s: Math.floor(hash(seedId) * 1000) };
  // REGION: the point that says which tile the building belongs to (tools/tiles-cut.mjs): the middle of its
  // outline, the same for every piece of it (parts and massing tiers); dropped when the tiles are written
  if (REGION) out._o = interiorPoint((rec.parent || rec).poly.outer).map(r1);
  // one style for a whole building, however many parts it is mapped in
  out.st = styleOf(out.c, g, rec.parent ? Math.max(num(pt.height) || 0, h) : h, seedId);
  if (isPart) out.pt = 1;
  if (rec.poly.holes.length) out.o = rec.poly.holes.map(flat);
  if (mh > 0) out.m = r1(mh);
  if (g) out.g = 1;
  const rc = parseColour(t['roof:colour'] || t['roof:color']);
  if (rc != null) out.rc = tame(rc);
  const shape = t['roof:shape'];
  if (shape === 'pyramidal' || shape === 'dome' || shape === 'cone' || shape === 'onion') {
    let rh = num(t['roof:height']);
    if (!(rh > 0)) rh = Math.min((h - mh) * 0.4, Math.sqrt(rec.area) * 0.6);
    rh = Math.min(rh, h - mh);
    if (rh > 0.5) out.r = r1(rh);
  }
  const lm = landmarkOf(rec);
  if (lm >= 0) out.lm = lm; // part of landmark number lm
  // a plain tall outline: give it the massing of its kind
  const plain = !isPart && !rec.partArea && !(mh > 0) && !rec.poly.holes.length && lm < 0 && !shape;
  const own = lm >= 0 && landmarks[lm].shape && rec === landmarks[lm].recs[0];
  const tiers = plain ? massing(rec.poly.outer, h, out.st, seedId) : own ? landmarkShape(landmarks[lm].shape, rec.poly.outer, h) : null;
  if (!tiers) {
    buildings.push(out);
    return;
  }
  shaped++;
  for (const tier of tiers) {
    const piece = { ...out, p: flat(tier.ring), h: r1(tier.h), t: r1(h) };
    if (tier.m > 0) piece.m = r1(tier.m);
    if (tier.nr) piece.nr = 1; // a terrace, not a roof: no plant rooms or water towers on it
    if (tier.cr) piece.cr = 1; // the screened plant floors at the top
    if (tier.r) {
      piece.r = r1(tier.r);
      piece.rc = tier.rc;
    }
    buildings.push(piece);
  }
}
for (const o of outlines) {
  const [cx, cz] = interiorPoint(o.poly.outer);
  if (o.t.name) {
    const place = { n: o.t.name, x: r1(cx), z: r1(cz), h: r1(num(o.t.height) || 0) };
    const zh = o.t['name:zh-Hans'] || o.t['name:zh-CN']; // (plain name:zh is traditional in Tokyo)
    if (zh) place.zh = zh;
    places.push(place);
  }
  if (o.partArea >= o.area * 0.3) {
    skippedOutlines++;
    continue;
  }
  emit(o, false);
}
for (const p of parts) emit(p, true);

// ---------- roads ----------
const VEH = {
  motorway: 11, motorway_link: 6.5, trunk: 11, trunk_link: 6.5, primary: 10, primary_link: 6.5, secondary: 10,
  secondary_link: 6.5, tertiary: 9, tertiary_link: 6, residential: 8.5, unclassified: 8.5, living_street: 6,
  service: 4.5, busway: 7,
};
const FOOT = { footway: 2.4, pedestrian: 5, path: 1.8, cycleway: 2.2, steps: 2.2 };
const nodeKey = (g) => `${g.lat},${g.lon}`;
const roadBox = grow(BOUNDS, 250);
const roadWays = [];
const plazas = [];
for (const el of rawR) {
  const t = el.tags || {};
  const hw = t.highway;
  const veh = VEH[hw] != null;
  if (!veh && FOOT[hw] == null) continue;
  if (t.tunnel && t.tunnel !== 'no' && t.tunnel !== 'building_passage') continue;
  if (num(t.layer) < 0 || num(t.level) < 0 || t.indoor === 'yes' || t.location === 'underground') continue;
  if (t.access === 'no' && hw === 'service') continue;
  if (t.area === 'yes') {
    if (isClosed(el.geometry)) {
      const outer = toRing(el.geometry);
      if (outer.length >= 3) plazas.push({ k: 'plaza', poly: { outer, holes: [] } });
    }
    continue;
  }
  let kind = veh ? 0 : 1;
  if (!veh && t.footway === 'crossing') kind = 2;
  let w;
  if (veh) {
    const lanes = num(t.lanes);
    w = Math.max(VEH[hw], lanes > 0 ? lanes * 3.3 + 2 : 0);
    const tw = num(t.width);
    if (tw > 2 && tw < 40) w = Math.max(w * 0.7, tw);
  } else {
    w = FOOT[hw];
    if (t.footway === 'sidewalk') w = 3.6;
    if (kind === 2) w = 3.6;
    const tw = num(t.width);
    if (tw > 0.8 && tw < 30) w = tw;
  }
  const bridge = t.bridge && t.bridge !== 'no';
  const layer = bridge ? Math.min(Math.max(num(t.layer) || 1, 1), 5) : 0;
  // What traffic needs: direction, lane count, and a coarse class
  // (0 highway, 1 avenue / main street, 2 side street, 3 service lane).
  let oneway = false, cls = 3, lanes = 1;
  if (veh) {
    const o = t.oneway;
    if (o === 'yes' || o === 'true' || o === '1') oneway = true;
    else if (o === '-1' || o === 'reverse') {
      oneway = true;
      el.geometry = el.geometry.slice().reverse();
    } else if (o !== 'no' && (hw === 'motorway' || hw === 'motorway_link' || t.junction === 'roundabout')) oneway = true;
    cls = /^(motorway|trunk)/.test(hw) ? 0 : /^(primary|secondary)/.test(hw) ? 1 : hw === 'service' || hw === 'busway' ? 3 : 2;
    const tagged = num(t.lanes);
    lanes = tagged > 0 ? Math.min(Math.round(tagged), 8) : cls === 0 ? (oneway ? 3 : 4) : cls === 1 ? (oneway ? 3 : 4) : cls === 2 ? (oneway ? 1 : 2) : 1;
  }
  roadWays.push({ el, kind, w, bridge, layer, name: t.name, hw, oneway, cls, lanes });
}

// Bridge heights: vehicle bridges ramp up from wherever they touch a ground-level road.
// OSM "layer" is only a stacking order, not a height; 9 m per layer looks about right for Manhattan.
const SLOPE = 0.06, LAYER_H = 9;
const groundNodes = new Set();
for (const r of roadWays) if (!r.bridge && r.kind === 0) for (const g of r.el.geometry) groundNodes.add(nodeKey(g));
const adj = new Map();
const cap = new Map();
for (const r of roadWays) {
  if (!r.bridge || r.kind !== 0) continue;
  const gs = r.el.geometry;
  for (let i = 0; i < gs.length; i++) {
    const k = nodeKey(gs[i]);
    cap.set(k, Math.max(cap.get(k) || 0, r.layer * LAYER_H));
    if (!adj.has(k)) adj.set(k, []);
    if (i > 0) {
      const k0 = nodeKey(gs[i - 1]);
      const d = Math.hypot(X(gs[i].lon) - X(gs[i - 1].lon), Z(gs[i].lat) - Z(gs[i - 1].lat));
      adj.get(k).push([k0, d]);
      adj.get(k0).push([k, d]);
    }
  }
}
const dist = new Map();
{
  const queue = [];
  for (const k of adj.keys()) if (groundNodes.has(k)) { dist.set(k, 0); queue.push(k); }
  // Small graph: a simple label-correcting pass is plenty.
  while (queue.length) {
    const k = queue.shift();
    const d = dist.get(k);
    for (const [n, w] of adj.get(k)) {
      if (d + w < (dist.get(n) ?? Infinity) - 1e-6) {
        dist.set(n, d + w);
        queue.push(n);
      }
    }
  }
}
const roads = [];
for (const r of roadWays) {
  const gs = r.el.geometry;
  let run = null;
  const flush = () => {
    if (run && run.p.length >= 4) roads.push(run);
    run = null;
  };
  for (const g of gs) {
    const x = X(g.lon), z = Z(g.lat);
    if (x < roadBox.x0 || x > roadBox.x1 || z < roadBox.z0 || z > roadBox.z1) { flush(); continue; }
    if (!run) {
      run = { k: r.kind, w: r1(r.w), p: [] };
      if (r.kind === 0) {
        run.c = r.cls;
        run.l = r.lanes;
        if (r.oneway) run.o = 1;
      }
      if (r.name) run.n = r.name;
      if (r.bridge) run.y = [];
    }
    run.p.push(r1(x), r1(z));
    if (r.bridge) {
      let y = r.layer * LAYER_H;
      if (r.kind === 0) {
        const k = nodeKey(g);
        y = Math.min(SLOPE * (dist.get(k) ?? Infinity), cap.get(k) ?? y);
      }
      run.y.push(r1(y));
    }
  }
  flush();
}

// ---------- railways (tools/rails.mjs; a district without data/raw/<area>/rails.json simply has none) ----------
const rawRails = await load('rails').catch(() => null);
const { rails, length: railLength } = rawRails ? buildRails(rawRails, { X, Z, box: roadBox, roads }) : { rails: null, length: 0 };

// ---------- areas (parks, water, piers, plazas) ----------
const areaBox = grow(BOUNDS, 300);
const waterBox = grow(BOUNDS, 2500);
const areas = [];
const kindOf = (t) => {
  if (t.natural === 'water') return 'water';
  if (t.man_made === 'pier') return 'pier';
  if (t.leisure === 'park') return 'park';
  if (t.leisure === 'garden') return 'garden';
  if (t.leisure === 'pitch') return 'pitch';
  if (t.leisure === 'playground' || t.leisure === 'dog_park') return 'play';
  if (t.natural === 'wood' || t.natural === 'scrub' || t.landuse === 'forest') return 'wood';
  if (t.landuse) return 'grass';
  return null;
};
const scatterSrc = [];
function addArea(k, poly) {
  const box = k === 'water' ? waterBox : areaBox;
  const bb = bboxOf(poly.outer);
  if (!overlaps(bb, box)) return;
  const inside = bb.x0 >= box.x0 && bb.x1 <= box.x1 && bb.z0 >= box.z0 && bb.z1 <= box.z1;
  const outer = inside ? poly.outer : clipRing(poly.outer, box);
  if (outer.length < 3 || Math.abs(area(outer)) < 6) return;
  const holes = poly.holes.map((h) => (inside ? h : clipRing(h, box))).filter((h) => h.length >= 3);
  const rec = { k, p: flat(outer) };
  if (holes.length) rec.o = holes.map(flat);
  areas.push(rec);
  scatterSrc.push({ k, poly: { outer, holes }, bb: bboxOf(outer), area: Math.abs(area(outer)) });
}
for (const el of rawN) {
  if (el.type === 'node') continue;
  const t = el.tags || {};
  const k = kindOf(t);
  if (!k) continue;
  for (const poly of polysOf(el)) addArea(k, poly);
}
for (const pz of plazas) addArea('plaza', pz.poly);

// ---------- more places to search for ----------
// named parks
for (const el of rawN) {
  const t = el.tags || {};
  if (el.type === 'node' || !t.name || t.leisure !== 'park') continue;
  const poly = polysOf(el)[0];
  if (!poly) continue;
  const ring = clipRing(poly.outer, BOUNDS);
  if (ring.length < 3 || Math.abs(area(ring)) < 1500) continue;
  const [cx, cz] = interiorPoint(ring);
  const place = { n: t.name, x: r1(cx), z: r1(cz), h: 0 };
  const zh = t['name:zh-Hans'] || t['name:zh-CN'];
  if (zh) place.zh = zh;
  places.push(place);
}
// the district's landmarks (tools/landmarks.mjs) stand in for the OSM entries of the same buildings and parks
{
  const taken = new Set(landmarkPlaces.flatMap((p) => [p.ja, p.osm]).filter(Boolean));
  for (let i = places.length - 1; i >= 0; i--) if (taken.has(places[i].n)) places.splice(i, 1);
  for (const p of landmarkPlaces) {
    delete p.osm;
    places.push(p);
  }
}
// Chinese names for other places that OSM names only in Japanese
for (const p of places) {
  if (p.star) continue;
  const hit = ZH_NAMES.find(([re]) => re.test(p.n));
  if (hit) p.zh = hit[1];
}
const ORDER = ['park', 'grass', 'garden', 'wood', 'pitch', 'play', 'water', 'pier', 'plaza'];
areas.sort((a, b) => ORDER.indexOf(a.k) - ORDER.indexOf(b.k));

// ---------- trees ----------
const trees = [];
const treeBox = grow(BOUNDS, 100);
for (const el of rawN) {
  if (el.type !== 'node' || el.tags?.natural !== 'tree') continue;
  const x = X(el.lon), z = Z(el.lat);
  trees.push(r1(x), r1(z), Math.round((0.75 + hash(el.id) * 0.55) * 100) / 100);
}
// (an OSM tree whose point falls inside a surveyed PLATEAU outline is a roof garden or a mapping slip: dropped)
{
  const G = 40, grid = new Map();
  for (const b of buildings) {
    if ((b.m || 0) >= 2) continue;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < b.p.length; i += 2) { x0 = Math.min(x0, b.p[i]); x1 = Math.max(x1, b.p[i]); z0 = Math.min(z0, b.p[i + 1]); z1 = Math.max(z1, b.p[i + 1]); }
    for (let i = Math.floor(x0 / G); i <= Math.floor(x1 / G); i++)
      for (let j = Math.floor(z0 / G); j <= Math.floor(z1 / G); j++) (grid.get(i * 65536 + j) || grid.set(i * 65536 + j, []).get(i * 65536 + j)).push(b.p);
  }
  const inFlat = (x, z, p) => {
    let inside = false;
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if (p[i + 1] > z !== p[j + 1] > z && x < ((p[j] - p[i]) * (z - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) inside = !inside;
    return inside;
  };
  let w = 0;
  for (let r = 0; r < trees.length; r += 3) {
    const x = trees[r], z = trees[r + 1];
    if ((grid.get(Math.floor(x / G) * 65536 + Math.floor(z / G)) || []).some((p) => inFlat(x, z, p))) continue;
    trees[w++] = x; trees[w++] = z; trees[w++] = trees[r + 2];
  }
  trees.length = w;
}
const mappedTrees = trees.length / 3;
// The rest of the district's trees are planted by rule (tools/plant-trees.mjs): rows along the main roads
// only, woods and groves in the parks with the lawns left open, dark forest in Meiji Jingu and the
// Imperial Palace. It also needs the OSM polygons the areas list does not keep apart: cemeteries, and the
// parks it knows by name.
const treeExtra = [];
for (const el of rawN) {
  if (el.type === 'node') continue;
  const t = el.tags || {};
  const k = t.landuse === 'cemetery' || t.amenity === 'grave_yard' ? 'cemetery' : t.leisure === 'park' && t.name ? 'named' : null;
  if (!k) continue;
  for (const poly of polysOf(el)) {
    if (!overlaps(bboxOf(poly.outer), areaBox)) continue;
    const outer = clipRing(poly.outer, areaBox);
    if (outer.length < 3) continue;
    const rec = { k, name: [t.name, t['name:en']].filter(Boolean).join('\n'), p: flat(outer) };
    const holes = poly.holes.map((h) => clipRing(h, areaBox)).filter((h) => h.length >= 3);
    if (holes.length) rec.o = holes.map(flat);
    treeExtra.push(rec);
  }
}
const planting = plantCity(
  { buildings, roads, areas, meta: { bounds: { x0: r1(BOUNDS.x0), x1: r1(BOUNDS.x1), z0: r1(BOUNDS.z0), z1: r1(BOUNDS.z1) } } },
  trees.slice(),
  { seed: 7, extra: treeExtra, project: (lat, lon) => [X(lon), Z(lat)] },
);
const planted = planting.trees;
// what each tree was planted as (src/tree-kinds.js; 0 for the mapped ones), kept by position through the
// clearing below, which drops trees from the flat list
const kindAt = new Map();
for (let i = 0; i < planted.length; i += 3) {
  const x = r1(planted[i]), z = r1(planted[i + 1]);
  trees.push(x, z, Math.round(planted[i + 2] * 100) / 100);
  kindAt.set(x + ',' + z, planting.kinds[i / 3]);
}
clearTowerFeet(trees, towers);
const railTrees = clearRailTrees(trees, rails);
const treeKinds = [];
for (let i = 0; i < trees.length; i += 3) treeKinds.push(kindAt.get(trees[i] + ',' + trees[i + 1]) ?? 0);

// ---------- PLATEAU LOD2: the real shapes of the buildings that matter (tools/lod2.mjs, tools/lod2-city.mjs) ----------
// Each replaces the outlines it stands on (they stay in buildings with l2 = 1: colliders, signs, minimap).
await mkdir(AREA.cityFile.replace(/\/[^/]*$/, ''), { recursive: true });
const lod2 = await applyLod2({ area: AREA.key, src: `${AREA.raw}/lod2.json`, buildings, landmarks: landmarks.map((l) => l.out), towers, outFile: AREA.cityFile.replace(/\.json$/, '.lod2.bin') });

// ---------- streets fitted to the buildings (tools/road-fit.mjs) ----------
// OSM's guessed widths (VEH above) put the PLATEAU walls on many carriageways: each stretch between
// junctions is narrowed to the room its buildings leave, before anything is placed along the kerbs.
{
  const lod2Raw = existsSync(`${AREA.raw}/lod2.json`) ? JSON.parse(await readFile(`${AREA.raw}/lod2.json`, 'utf8')) : null;
  const solids = buildings.filter((b) => (b.m || 0) < 2).map((b) => b.p).concat((lod2Raw?.buildings || []).map((L) => L.ft));
  const fit = fitRoads(roads, solids);
  console.log(`roads fitted to the buildings: ${fit.narrowed} of ${fit.stretches} stretches narrowed (${fit.floored} held at their class's narrowest), ${fit.roadsChanged} streets cut into ${fit.roadsOut} roads, ${fit.area} m² of carriageway given back; ${fit.crossed} segments whose centre line runs into a building (left as they are); ${fit.tight} stretches too tight for traffic`);
}

// ---------- signs ----------
// Big screens, the vertical signboards on the facades, window signs and rooftop billboards, by the
// zones in tools/signage.mjs (art: tools/make_signs.py -> public/signs/).
const signs = placeSigns({ area: AREA.key, raw: AREA.raw, region: !!REGION, buildings, roads, outlines, landmarkIds: landmarks.map((l) => l.id), rails, X, Z });

// ---------- write ----------
const city = {
  meta: {
    name: AREA.name,
    key: AREA.key,
    lat0, lon0, mx: MX, mz: MZ,
    bounds: { x0: r1(BOUNDS.x0), x1: r1(BOUNDS.x1), z0: r1(BOUNDS.z0), z1: r1(BOUNDS.z1) },
    spawn: { x: r1(X(AREA.spawn.lon)), z: r1(Z(AREA.spawn.lat)), y: AREA.spawn.alt, yaw: AREA.spawn.yaw || 0 },
    attribution: '出典：国土交通省 Project PLATEAU · © OpenStreetMap contributors',
    ...(REGION ? { frame: 'world', region: { key: REGION.key, tiles: REGION.tiles, core: REGION.core, box: REGION.box } } : {}),
  },
  buildings, roads, areas, trees, treeKinds, places,
  landmarks: landmarks.map((l) => l.out),
  ...(towers.length ? { towers } : {}),
  ...(rails && rails.t.length ? { rails } : {}),
  ...(signs.n ? { signs: { d: signs.d, l: signs.l } } : {}),
  ...(lod2 ? { lod2 } : {}),
};
await mkdir('public', { recursive: true });
const json = JSON.stringify(city);
await writeFile(AREA.cityFile, json);
const count = (arr, f) => arr.reduce((m, e) => ((m[f(e)] = (m[f(e)] || 0) + 1), m), {});
console.log(`buildings: ${buildings.length} (${outlines.length} outlines, ${parts.length} parts, ${skippedOutlines} outlines replaced by parts)`);
console.log(`roads: ${roads.length}`, count(roads, (r) => ['vehicle', 'foot', 'crossing'][r.k]), `elevated: ${roads.filter((r) => r.y).length}`);
console.log('areas:', count(areas, (a) => a.k));
console.log(`trees: ${trees.length / 3} (${mappedTrees} mapped, ${planted.length / 3} planted:`, planting.counts, ')');
console.log(`places: ${places.length}`);
if (rails) console.log(`rails: ${rails.t.length} tracks, ${(railLength / 1000).toFixed(1)} km (${rails.t.filter((t) => t.y.some((y) => y > 3)).length} raised), ${rails.pf.length} platforms, ${railTrees} trees kept off the tracks`);
console.log(`landmarks: ${landmarks.length} buildings (${landmarks.map((l, i) => `${l.id} ${buildings.filter((b) => b.lm === i).length}`).join(', ')} pieces), ${landmarkPlaces.length} searchable in all`);
console.log(`signs: ${signs.n} pieces (${Object.entries(signs.counts).map(([k, v]) => `${v} ${k}`).join(', ')}), ${signs.l.length / 6} street lights`);
console.log(`tallest: ${Math.max(...buildings.map((b) => b.h))} m`);
console.log(`styles: ${[0, 1, 2, 3, 4, 5].map((k) => buildings.filter((b) => b.st === k).length).join(', ')}; ${shaped} tall outlines given setbacks, podiums or crowns`);
console.log(`${AREA.cityFile}: ${(json.length / 1e6).toFixed(2)} MB`);
