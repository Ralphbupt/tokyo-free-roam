// Cuts a REGION's uncut city (tools/build-city.mjs with REGION set: data/raw/world/<region>/build/city.json,
// its .street.json, .lod2.bin and .transit.json) into the 1 km tiles of tools/world.mjs:
//   public/tiles/v1/<ix>_<iz>.json          a city file of the same shape as public/cities/<area>.json, in the
//                                           world frame (meta.frame = 'world', meta.tile = [ix, iz])
//   public/tiles/v1/<ix>_<iz>.street.json   as public/cities/<area>.street.json
//   public/tiles/v1/<ix>_<iz>.lod2.bin      as public/cities/<area>.lod2.bin (only where the tile has LOD2)
//   public/tiles/v1/transit-<region>.json   the region's railway and subway network (not cut: lines are long)
//   public/tiles/v1/index.json              every tile built so far: files, sizes, hashes, counts, boxes
//
// Usage: REGION=kanda node tools/tiles-cut.mjs        (after build-city.mjs and street-data.mjs for that REGION)
//
// How things are shared out (nothing is written twice, nothing is lost at a seam):
//   buildings   the tile holding the building's middle (_o from build-city.mjs: the same point for all its
//               parts and tiers); a landmark's pieces go with the landmark's own point
//   roads       cut where they cross a tile edge. The cut point is worked out once, in world coordinates
//               (the exact edge coordinate, the other one to 0.1 m), and written to both tiles as the end of
//               one piece and the start of the next. A piece that ends at a seam carries the point beyond it
//               (g1: [x, z], or g0 before its start) for the runtime to take its tangent from. Bridge heights
//               (y) are interpolated to the cut point. Railway tracks are cut the same way.
//   areas       parks, water, plazas: clipped to each tile they touch, grown 0.5 m past its edges (overlap)
//   points      trees, signs, street lights of signs, places, towers, platforms, street points, lots: the tile
//               holding the point (a lot or platform: its middle)
//   lod2        each LOD2 building goes to the tile holding the middle of its vertices
// 出典：国土交通省 Project PLATEAU · © OpenStreetMap contributors

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { AREA, AREAS } from './area.mjs';
import { TILE, WORLD, tileOf, tileKey, tileBox, latLonBox, coverage, districtToWorld, GAPS } from './world.mjs';
import { readLod2, writeLod2, centreOf } from './lod2-bin.mjs';
import { cutLine, clipRing } from './tile-geom.mjs';

const REGION = AREA.region;
if (!REGION) throw new Error('tiles-cut: set REGION (tools/world.mjs), e.g. REGION=kanda node tools/tiles-cut.mjs');
const OUT = 'public/tiles/v1';
const OVERLAP = 0.5; // m an area is clipped past its tile's edges
const r1 = (v) => Math.round(v * 10) / 10;
const t0 = Date.now();

const city = JSON.parse(await readFile(AREA.cityFile, 'utf8'));
if (city.meta.frame !== 'world') throw new Error(`${AREA.cityFile} is not in the world frame: rebuild it with REGION=${REGION.key}`);
const street = JSON.parse(await readFile(AREA.cityFile.replace(/\.json$/, '.street.json'), 'utf8').catch(() => 'null'));
const lod2File = AREA.cityFile.replace(/\.json$/, '.lod2.bin');
const lod2 = city.lod2 && existsSync(lod2File) ? readLod2(await readFile(lod2File)) : null;

const tiles = new Map(); // key -> tile
for (const [ix, iz] of REGION.tiles) {
  const b = tileBox(ix, iz);
  tiles.set(tileKey(ix, iz), {
    ix, iz, box: b,
    city: {
      meta: {
        name: `Tile ${ix},${iz}`, key: `tile-${tileKey(ix, iz)}`, tile: [ix, iz], frame: 'world', schema: 'tokyo-tile/1',
        lat0: WORLD.lat0, lon0: WORLD.lon0, mx: WORLD.mx, mz: WORLD.mz,
        bounds: { x0: b.x0, x1: b.x1, z0: b.z0, z1: b.z1 },
        spawn: { x: b.x0 + TILE / 2, z: b.z0 + TILE / 2, y: 300, yaw: 0 },
        region: REGION.key,
        attribution: city.meta.attribution,
      },
      buildings: [], roads: [], areas: [], trees: [], treeKinds: [], places: [], landmarks: [],
    },
    street: street ? { sig: [], bus: [], vend: [], bike: [], post: [], lots: [], lines: [], rail: [] } : null,
    lod2: [],
    seams: 0,
  });
}
const tileAt = (x, z) => tiles.get(tileKey(...tileOf(x, z))) || null;

// ---------------------------------------------------------------- buildings and landmarks
const lmTile = city.landmarks.map((l) => tileAt(l.x, l.z));
const lmIndex = city.landmarks.map((l, i) => {
  const t = lmTile[i];
  if (!t) return -1;
  return t.city.landmarks.push(l) - 1;
});
const centre = (p) => {
  let x = 0, z = 0;
  for (let i = 0; i < p.length; i += 2) { x += p[i]; z += p[i + 1]; }
  return [(2 * x) / p.length, (2 * z) / p.length];
};
let lmMoved = 0;
for (const b of city.buildings) {
  const [ox, oz] = b._o || centre(b.p);
  let t = tileAt(ox, oz);
  const out = { ...b };
  delete out._o;
  if (b.lm != null) {
    if (lmTile[b.lm] !== t) lmMoved++;
    t = lmTile[b.lm];
    if (t) out.lm = lmIndex[b.lm];
  }
  if (t) t.city.buildings.push(out);
}

let roadPieces = 0, roadSeams = 0;
for (const r of city.roads) {
  const per = r.y ? { y: r.y } : {};
  for (const piece of cutLine(r.p, per, new Set(), tileAt)) {
    const out = { ...r, p: piece.p };
    if (r.y) out.y = piece.per.y;
    if (piece.g0) { out.g0 = piece.g0; roadSeams++; piece.tile.seams++; }
    if (piece.g1) { out.g1 = piece.g1; roadSeams++; piece.tile.seams++; }
    piece.tile.city.roads.push(out);
    roadPieces++;
  }
}
if (city.rails) {
  for (const t of tiles.values()) t.city.rails = { t: [], pf: [] };
  for (const tr of city.rails.t) {
    const per = { y: tr.y, ...(tr.k ? { k: tr.k } : {}) };
    for (const piece of cutLine(tr.p, per, new Set(['k']), tileAt)) {
      const out = { ...tr, p: piece.p, y: piece.per.y };
      if (tr.k) out.k = piece.per.k;
      if (piece.g0) out.g0 = piece.g0;
      if (piece.g1) out.g1 = piece.g1;
      piece.tile.city.rails.t.push(out);
    }
  }
  for (const pf of city.rails.pf) {
    const t = tileAt(pf.b[0], pf.b[1]);
    if (t) t.city.rails.pf.push(pf);
  }
  for (const t of tiles.values()) if (!t.city.rails.t.length && !t.city.rails.pf.length) delete t.city.rails;
}

// ---------------------------------------------------------------- areas
const toPairs = (p) => { const o = []; for (let i = 0; i < p.length; i += 2) o.push([p[i], p[i + 1]]); return o; };
const flat = (ring) => { const o = []; for (const [x, z] of ring) { const a = r1(x), b = r1(z); if (o.length && o[o.length - 2] === a && o[o.length - 1] === b) continue; o.push(a, b); } return o; };
const areaOf = (p) => { let s = 0; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) s += p[j] * p[i + 1] - p[i] * p[j + 1]; return Math.abs(s / 2); };
const bbOf = (p) => { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (let i = 0; i < p.length; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]); } return { x0, x1, z0, z1 }; };
let areasClipped = 0;
for (const a of city.areas) {
  const bb = bbOf(a.p);
  for (const t of tiles.values()) {
    const g = { x0: t.box.x0 - OVERLAP, x1: t.box.x1 + OVERLAP, z0: t.box.z0 - OVERLAP, z1: t.box.z1 + OVERLAP };
    if (bb.x1 < g.x0 || bb.x0 > g.x1 || bb.z1 < g.z0 || bb.z0 > g.z1) continue;
    const inside = bb.x0 >= g.x0 && bb.x1 <= g.x1 && bb.z0 >= g.z0 && bb.z1 <= g.z1;
    if (inside) { t.city.areas.push(a); continue; }
    const p = flat(clipRing(toPairs(a.p), g));
    if (p.length < 6 || areaOf(p) < 1) continue;
    const rec = { ...a, p };
    if (a.o) {
      const o = a.o.map((h) => flat(clipRing(toPairs(h), g))).filter((h) => h.length >= 6 && areaOf(h) >= 0.5);
      if (o.length) rec.o = o;
      else delete rec.o;
    }
    t.city.areas.push(rec);
    areasClipped++;
  }
}

// ---------------------------------------------------------------- points
for (let i = 0; i < city.trees.length; i += 3) {
  const t = tileAt(city.trees[i], city.trees[i + 1]);
  if (!t) continue;
  t.city.trees.push(city.trees[i], city.trees[i + 1], city.trees[i + 2]);
  t.city.treeKinds.push(city.treeKinds[i / 3]);
}
for (const p of city.places) tileAt(p.x, p.z)?.city.places.push(p);
for (const tw of city.towers || []) {
  const t = tileAt(tw.x, tw.z);
  if (t) (t.city.towers ||= []).push(tw);
}
if (city.signs) {
  for (let i = 0; i < city.signs.d.length; i += 10) {
    const t = tileAt(city.signs.d[i + 2], city.signs.d[i + 4]);
    if (t) (t.city.signs ||= { d: [], l: [] }).d.push(...city.signs.d.slice(i, i + 10));
  }
  for (let i = 0; i < city.signs.l.length; i += 6) {
    const t = tileAt(city.signs.l[i], city.signs.l[i + 1]);
    if (t) (t.city.signs ||= { d: [], l: [] }).l.push(...city.signs.l.slice(i, i + 6));
  }
}
if (street) {
  for (const k of ['sig', 'bus', 'vend', 'bike', 'post']) {
    const a = street[k] || [];
    for (let i = 0; i < a.length; i += 2) tileAt(a[i], a[i + 1])?.street[k].push(a[i], a[i + 1]);
  }
  for (const lot of street.lots || []) {
    const [x, z] = centre(lot.p);
    tileAt(x, z)?.street.lots.push(lot);
  }
  const rail = street.rail || [];
  for (let i = 0; i < rail.length; i += 3) {
    const t = tileAt(rail[i], rail[i + 1]);
    if (!t) continue;
    const name = street.lines[rail[i + 2]];
    let li = t.street.lines.indexOf(name);
    if (li < 0) li = t.street.lines.push(name) - 1;
    t.street.rail.push(rail[i], rail[i + 1], li);
  }
}
if (lod2) {
  for (const L of lod2.buildings) {
    const [x, z] = centreOf(L);
    tileAt(x, z)?.lod2.push(L);
  }
}

// ---------------------------------------------------------------- write
await mkdir(OUT, { recursive: true });
const indexFile = `${OUT}/index.json`;
const index = existsSync(indexFile) ? JSON.parse(await readFile(indexFile, 'utf8')) : {};
index.version = 1;
index.schema = 'tokyo-tile/1';
index.frame = { ...WORLD, note: 'x = (lon - lon0) * mx, z = -(lat - lat0) * mz; metres, +x east, +z south' };
index.tile = TILE;
index.seams = 'roads and tracks end exactly on a tile edge at a point written identically to both tiles; g0 / g1 hold the point beyond a cut start / end; areas overlap 0.5 m; everything else belongs to one tile';
// a district file's coordinates in the world frame: x_w = a * x + bx, z_w = z + bz
index.districts = Object.fromEntries(Object.entries(AREAS).map(([k, a]) => [k, districtToWorld(a.bbox)]));
index.gaps = Object.fromEntries(Object.entries(GAPS).map(([k, g]) => [k, { name: g.name, bbox: g.bbox }]));
index.regions ||= {};
index.regions[REGION.key] = { name: REGION.name, tiles: REGION.tiles.map(([x, z]) => tileKey(x, z)), built: new Date().toISOString(), transit: null };
index.tiles ||= {};
const hash = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 16);
let total = 0;
const rows = [];
for (const t of tiles.values()) {
  const key = tileKey(t.ix, t.iz);
  const files = {};
  if (t.lod2.length) {
    const { buffer, buildings, triangles } = writeLod2(t.lod2);
    const f = `${OUT}/${key}.lod2.bin`;
    await writeFile(f, buffer);
    t.city.lod2 = { file: f.replace(/^public\//, ''), buildings, triangles, bytes: buffer.length };
    // Tokyo Station, built in code (src/station.js) from its LOD2 frame: with the tile that holds it
    if (city.lod2.station && tileAt(city.lod2.station.x, city.lod2.station.z) === t) t.city.lod2.station = city.lod2.station;
    files.lod2 = { file: `${key}.lod2.bin`, bytes: buffer.length, hash: hash(buffer) };
  }
  for (const k of Object.keys(t.city)) if (Array.isArray(t.city[k]) && !t.city[k].length && !['buildings', 'roads', 'areas', 'trees', 'treeKinds', 'places', 'landmarks'].includes(k)) delete t.city[k];
  const json = Buffer.from(JSON.stringify(t.city));
  await writeFile(`${OUT}/${key}.json`, json);
  files.city = { file: `${key}.json`, bytes: json.length, hash: hash(json) };
  if (t.street) {
    const s = Buffer.from(JSON.stringify(t.street));
    await writeFile(`${OUT}/${key}.street.json`, s);
    files.street = { file: `${key}.street.json`, bytes: s.length, hash: hash(s) };
  }
  const bytes = Object.values(files).reduce((s, f) => s + f.bytes, 0);
  total += bytes;
  const counts = {
    buildings: t.city.buildings.length, roads: t.city.roads.length, seamEnds: t.seams, areas: t.city.areas.length,
    trees: t.city.trees.length / 3, signs: t.city.signs ? t.city.signs.d.length / 10 : 0, places: t.city.places.length,
    landmarks: t.city.landmarks.length, lod2: t.lod2.length, tracks: t.city.rails?.t.length || 0,
  };
  index.tiles[key] = { ix: t.ix, iz: t.iz, region: REGION.key, bytes, files, counts, bbox: t.box, latlon: latLonBox(t.box), coverage: coverage(t.ix, t.iz, AREAS).districts };
  rows.push([key, counts, bytes]);
}
const transitFile = AREA.cityFile.replace(/\.json$/, '.transit.json');
if (existsSync(transitFile)) {
  const s = await readFile(transitFile);
  const name = `transit-${REGION.key}.json`;
  await writeFile(`${OUT}/${name}`, s);
  index.regions[REGION.key].transit = { file: name, bytes: s.length, hash: hash(s) };
  total += s.length;
}
index.tiles = Object.fromEntries(Object.entries(index.tiles).sort(([, a], [, b]) => a.iz - b.iz || a.ix - b.ix));
await writeFile(indexFile, JSON.stringify(index, null, 1));

console.log(`${REGION.name}: ${tiles.size} tiles, ${(total / 1e6).toFixed(1)} MB, in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(`  roads: ${city.roads.length} -> ${roadPieces} pieces, ${roadSeams} seam ends; areas: ${areasClipped} clipped pieces; ${lmMoved} landmark pieces moved to their landmark's tile`);
for (const [key, c, bytes] of rows) console.log(`  ${key.padEnd(6)} ${String(c.buildings).padStart(6)} bldg ${String(c.roads).padStart(5)} roads ${String(c.trees).padStart(6)} trees ${String(c.signs).padStart(5)} signs ${String(c.lod2).padStart(3)} lod2 ${(bytes / 1e6).toFixed(2)} MB`);
