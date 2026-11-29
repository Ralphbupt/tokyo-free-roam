// Reads PLATEAU LOD2 buildings (their real roof and wall shapes) for the district from the wards' CityGML,
// streaming each file building by building, and keeps the ones the film needs: every landmark of
// tools/landmarks.mjs that has LOD2, the extra low landmarks listed below whose shape matters, and every
// LOD2 building of 60 m or more (LOD2_MIN to change that).
//
// Usage: AREA=shinjuku node tools/lod2.mjs        (files: tools/lod2-sources.mjs, tools/lod2-fetch.mjs)
// Output: data/raw/<area>/lod2.json, read by tools/lod2-city.mjs when build-city.mjs runs:
//   { meta, buildings: [{ id, h, zg, ft: footprint [x, z, ...], why, s: [[kind, ring, hole, ...], ...] }] }
//   kind: W wall, R roof, G ground, C closure, F outer floor, E outer ceiling, I building installation;
//   rings are flat [x, y, z, ...] in the game's frame (metres, +x east, +z south, y up from the building's
//   lowest ground point, the same projection as build-city.mjs, so they land on the PLATEAU footprints).
// 出典：国土交通省 Project PLATEAU

import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { AREA } from './area.mjs';
import { LANDMARKS } from './landmarks.mjs';
import { WARDS, AREA_WARDS, meshesIn } from './lod2-sources.mjs';

const MIN_H = +(process.env.LOD2_MIN || 60);
const { south, west, north, east } = AREA.bbox;
const { lat0, lon0, mx: MX, mz: MZ } = AREA.frame; // as build-city.mjs (a district's own frame, or the world's for a REGION)
const X = (lon) => (lon - lon0) * MX, Z = (lat) => -(lat - lat0) * MZ;

// Low buildings whose shape matters, besides tools/landmarks.mjs (a point inside each one).
const EXTRA = {
  shibuya: [
    ['yoyogigym2', 35.66615, 139.69862], // the second gymnasium (the small spiral roof)
    ['meijihonden', 35.67626, 139.69947],
    ['meijihaiden', 35.67590, 139.69950],
  ],
  shinjuku: [],
  tower: [
    ['zojojihall', 35.65742, 139.74828],
    ['nact', 35.66518, 139.72641],
  ],
  marunouchi: [
    ['forumglass', 35.67680, 139.76420], // the glass hall (the boat)
    ['foruma', 35.67790, 139.76330],
    ['forumb', 35.67740, 139.76290],
  ],
  asakusa: [
    ['solamachi_w', 35.71050, 139.80850],
    ['solamachi_e', 35.71000, 139.81250],
    ['asakusashrine', 35.71500, 139.79760],
  ],
};
// (a REGION takes every district's entries that stand in its box: they are all by latitude and longitude)
const byPlace = (table) => (AREA.region ? Object.values(table).flat() : table[AREA.key] || []);
const POINTS = [
  ...byPlace(LANDMARKS).filter((l) => !l.place && !l.tower).map((l) => [l.id, l.lat, l.lon]),
  ...byPlace(EXTRA),
].filter(([, lat, lon]) => !AREA.region || (lat > south && lat < north && lon > west && lon < east))
  .map(([id, lat, lon]) => ({ id, x: X(lon), z: Z(lat) }));

const inRing = (x, z, r) => {
  let inside = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const xi = r[i], zi = r[i + 1], xj = r[j], zj = r[j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};
const distToRing = (x, z, r) => {
  let best = Infinity;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const ax = r[j], az = r[j + 1], bx = r[i], bz = r[i + 1];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
  }
  return best;
};
const ringArea = (r) => {
  let s = 0;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) s += r[j] * r[i + 1] - r[i] * r[j + 1];
  return s / 2;
};

// ---------- GML bits ----------
const posLists = (s) => [...s.matchAll(/<gml:posList[^>]*>([^<]*)<\/gml:posList>/g)].map((m) => m[1].trim().split(/\s+/).map(Number));
// a polygon as [exterior, interior...], each a list of lat, lon, height triples
function polygons(s) {
  const out = [];
  for (const m of s.matchAll(/<gml:Polygon[^>]*>([\s\S]*?)<\/gml:Polygon>/g)) {
    const body = m[1];
    const ext = body.match(/<gml:exterior>([\s\S]*?)<\/gml:exterior>/);
    if (!ext) continue;
    const rings = [posLists(ext[1])[0]];
    for (const im of body.matchAll(/<gml:interior>([\s\S]*?)<\/gml:interior>/g)) rings.push(posLists(im[1])[0]);
    if (rings[0] && rings[0].length >= 9) out.push(rings.filter(Boolean));
  }
  return out;
}
const KIND = { WallSurface: 'W', RoofSurface: 'R', GroundSurface: 'G', ClosureSurface: 'C', OuterFloorSurface: 'F', OuterCeilingSurface: 'E' };

// ---------- the buildings ----------
const files = [];
const meshes = new Set(meshesIn(AREA.bbox));
// (a REGION: every ward of tools/lod2-sources.mjs whose PLATEAU footprints reach into its box)
const wardsHere = AREA.region
  ? Object.entries(JSON.parse(readFileSync('data/plateau-index.json', 'utf8')))
      .filter(([code, b]) => WARDS[code] && b.north > south && b.south < north && b.east > west && b.west < east).map(([code]) => +code)
  : AREA_WARDS[AREA.key];
for (const code of wardsHere) {
  const dir = WARDS[code].dir;
  if (!existsSync(dir)) {
    console.log(`  ${code}: no folder ${dir} (run tools/lod2-fetch.mjs)`);
    continue;
  }
  for (const f of readdirSync(dir).sort()) {
    const m = f.match(/^(\d{8})_bldg_.*\.gml$/);
    if (m && meshes.has(m[1])) files.push({ code, path: `${dir}/${f}`, mesh: m[1] });
  }
}

const seen = new Map(); // gml:id -> index in kept, or -1 (seen, not kept)
const kept = [];
const stats = { inBox: 0, lod2: 0, tall: 0, tallLod2: 0, lod2Area: 0, area: 0, dup: 0, files: files.length };
const tallNoLod2 = [];

function handle(chunk, file) {
  const idm = chunk.match(/<bldg:Building gml:id="([^"]+)"/);
  if (!idm) return;
  const id = idm[1];
  const has2 = chunk.includes('<bldg:lod2MultiSurface') || chunk.includes('<bldg:lod2Geometry');
  if (seen.has(id)) {
    stats.dup++;
    // a copy of the square in another ward's files: keep it only if it is the one with LOD2
    if (!(has2 && seen.get(id) === -2)) return;
  }
  // footprint: the lowest face of the LOD1 block
  const l1 = chunk.match(/<bldg:lod1Solid>([\s\S]*?)<\/bldg:lod1Solid>/);
  if (!l1) return;
  let foot = null, zg = Infinity;
  for (const pl of posLists(l1[1])) {
    let zmin = Infinity, zmax = -Infinity;
    for (let i = 2; i < pl.length; i += 3) { zmin = Math.min(zmin, pl[i]); zmax = Math.max(zmax, pl[i]); }
    if (zmax - zmin < 0.01 && (zmin < zg || (zmin === zg && foot && pl.length > foot.length))) { zg = zmin; foot = pl; }
  }
  if (!foot) return;
  let la = 0, lo = 0, n = 0;
  for (let i = 0; i + 2 < foot.length - 3; i += 3) { la += foot[i]; lo += foot[i + 1]; n++; }
  la /= n; lo /= n;
  if (la < south || la > north || lo < west || lo > east) return;
  const ft = [];
  for (let i = 0; i < foot.length - 3; i += 3) ft.push(+X(foot[i + 1]).toFixed(2), +Z(foot[i]).toFixed(2));
  const hm = chunk.match(/<bldg:measuredHeight[^>]*>([^<]+)</);
  const h = hm ? +hm[1] : 0;
  const a = Math.abs(ringArea(ft));
  if (!seen.has(id)) {
    stats.inBox++;
    stats.area += a;
    if (h >= MIN_H) stats.tall++;
    if (has2) { stats.lod2++; stats.lod2Area += a; if (h >= MIN_H) stats.tallLod2++; }
    else if (h >= MIN_H) tallNoLod2.push(h);
  }
  seen.set(id, has2 ? -1 : -2);
  if (!has2) return;
  // which landmark points it holds (or is within 20 m of)
  // the landmark points it stands on; one just outside (within 6 m) is noted, for points no building holds
  const why = [], near = [];
  for (const p of POINTS) {
    if (inRing(p.x, p.z, ft)) why.push(p.id);
    else {
      const d = distToRing(p.x, p.z, ft);
      if (d < 6) near.push([p.id, d]);
    }
  }
  if (h < MIN_H && !why.length && !near.length) return;
  // the LOD2 surfaces
  const surf = [];
  let zmin = Infinity, zmax = -Infinity;
  const conv = (r) => {
    const out = new Array(r.length);
    for (let i = 0; i < r.length; i += 3) {
      out[i] = +X(r[i + 1]).toFixed(3);
      out[i + 1] = +(r[i + 2] - zg).toFixed(3);
      out[i + 2] = +Z(r[i]).toFixed(3);
      zmin = Math.min(zmin, r[i + 2]);
      zmax = Math.max(zmax, r[i + 2]);
    }
    // the last point repeats the first
    out.length -= 3;
    return out;
  };
  for (const m of chunk.matchAll(/<bldg:(WallSurface|RoofSurface|GroundSurface|ClosureSurface|OuterFloorSurface|OuterCeilingSurface)[\s>][\s\S]*?<\/bldg:\1>/g)) {
    const ms = m[0].match(/<bldg:lod2MultiSurface>([\s\S]*?)<\/bldg:lod2MultiSurface>/);
    if (!ms) continue;
    for (const poly of polygons(ms[1])) surf.push([KIND[m[1]], ...poly.map(conv)]);
  }
  for (const m of chunk.matchAll(/<bldg:BuildingInstallation[\s>][\s\S]*?<\/bldg:BuildingInstallation>/g)) {
    const g = m[0].match(/<bldg:lod2Geometry>([\s\S]*?)<\/bldg:lod2Geometry>/);
    if (!g) continue;
    for (const poly of polygons(g[1])) surf.push(['I', ...poly.map(conv)]);
  }
  if (!surf.length) return;
  const rec = { id, h, zg: +zg.toFixed(2), lo: +(zmin - zg).toFixed(2), top: +(zmax - zg).toFixed(2), ft, why, near, s: surf, file: file.mesh + '/' + file.code };
  const prev = seen.get(id);
  kept.push(rec);
  seen.set(id, kept.length - 1);
  void prev;
}

async function readFileStream(file) {
  const START = '<core:cityObjectMember>', END = '</core:cityObjectMember>';
  const stream = createReadStream(file.path, { encoding: 'utf8', highWaterMark: 1 << 20 });
  let buf = '';
  for await (const part of stream) {
    buf += part;
    let from = 0;
    for (;;) {
      const s = buf.indexOf(START, from);
      if (s < 0) break;
      const e = buf.indexOf(END, s);
      if (e < 0) { from = s; break; }
      handle(buf.slice(s, e), file);
      from = e + END.length;
    }
    buf = buf.slice(from);
    // (texture lists, app:appearanceMember, can come between buildings as well as at the end: read on)
    if (buf.indexOf(START) < 0 && buf.length > 4096) buf = buf.slice(-4096);
  }
}

const t0 = Date.now();
for (const f of files) {
  const before = kept.length;
  await readFileStream(f);
  console.log(`  ${f.code} ${f.mesh}: kept ${kept.length - before} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
}
// a building kept twice (first without LOD2 in one ward's copy, then with) is only in kept once by id
const byId = new Map();
for (const b of kept) byId.set(b.id, b);
// a landmark point that no LOD2 building stands over goes to the nearest one within 6 m; buildings kept
// only for being near a point that found its own building are let go
const inside = new Set([...byId.values()].flatMap((b) => b.why));
const nearest = new Map();
for (const b of byId.values()) for (const [pid, d] of b.near) if (!inside.has(pid) && !(nearest.get(pid)?.d <= d)) nearest.set(pid, { b, d });
for (const [pid, { b }] of nearest) b.why.push(pid);
const buildings = [...byId.values()].filter((b) => b.h >= MIN_H || b.why.length);
for (const b of buildings) delete b.near;

const covered = new Set(buildings.flatMap((b) => b.why));
const missing = POINTS.filter((p) => !covered.has(p.id)).map((p) => p.id);
const meta = {
  area: AREA.key, minHeight: MIN_H, files: files.map((f) => `${f.code}/${f.mesh}`),
  coverage: {
    buildings: stats.inBox, withLod2: stats.lod2, footprintShare: +(stats.lod2Area / stats.area).toFixed(3),
    [`atLeast${MIN_H}m`]: stats.tall, [`atLeast${MIN_H}mWithLod2`]: stats.tallLod2,
  },
  kept: buildings.length, landmarksWithoutLod2: missing,
};
await mkdir(AREA.raw, { recursive: true });
const json = JSON.stringify({ meta, buildings });
await writeFile(`${AREA.raw}/lod2.json`, json);
const polys = buildings.reduce((s, b) => s + b.s.length, 0);
console.log(JSON.stringify(meta, null, 1));
console.log(`tall buildings without LOD2: ${tallNoLod2.sort((a, b) => b - a).slice(0, 20).join(', ')}`);
console.log(`kept ${buildings.length} buildings, ${polys} polygons; ${AREA.raw}/lod2.json ${(json.length / 1e6).toFixed(1)} MB in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
for (const b of buildings.filter((b) => b.why.length)) console.log(`  ${b.why.join('+').padEnd(28)} h ${b.h} top ${b.top} lo ${b.lo} polys ${b.s.length}`);
