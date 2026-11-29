// Joins a box of tiles (public/tiles/v1, tools/tiles-cut.mjs) into one district-shaped city file, so the
// game as it is today can open them: a way to look at the tiles before the tile loader exists. The tiles are
// put side by side exactly as written (nothing re-joined), so what shows at a seam is what the loader will get.
//
//   node tools/tiles-as-area.mjs <name> <x0,z0,x1,z1 km> [--spawn x,z,y,yaw] [--with <district> ...]
// --with: the district's own file around the tiles too, moved into the world frame (x_w = a * x + bx,
// z_w = z + bz, tools/world.mjs districtToWorld) and cut away inside the tiles' box, to see the join.
//   -> public/cities/<name>.json, .street.json, .lod2.bin, .transit.json   (open with ?area=<name>; the start
//      screen only lets the five districts through, so a local copy needs DISTRICTS in src/start-screen.js
//      to accept the name)
// The files are scratch: do not commit them.

import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { readLod2, writeLod2 } from './lod2-bin.mjs';
import { tilesIn, tileKey, WORLD, districtToWorld } from './world.mjs';
import { AREAS } from './area.mjs';
import { cutLine, clipRing } from './tile-geom.mjs';

const [name, boxArg] = process.argv.slice(2);
if (!name || !boxArg) throw new Error('usage: node tools/tiles-as-area.mjs <name> <x0,z0,x1,z1 km> [--spawn x,z,y,yaw]');
const v = boxArg.split(',').map(Number);
const box = { x0: v[0] * 1000, z0: v[1] * 1000, x1: v[2] * 1000, z1: v[3] * 1000 };
const IN = 'public/tiles/v1';
const index = JSON.parse(await readFile(`${IN}/index.json`, 'utf8'));
const keys = tilesIn(box).map(([x, z]) => tileKey(x, z)).filter((k) => index.tiles[k]);
if (!keys.length) throw new Error('no built tiles in that box');

const city = {
  meta: { name: `Tiles ${boxArg}`, key: name, lat0: WORLD.lat0, lon0: WORLD.lon0, mx: WORLD.mx, mz: WORLD.mz, frame: 'world', tiles: keys,
    bounds: { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity }, spawn: null, attribution: '' },
  buildings: [], roads: [], areas: [], trees: [], treeKinds: [], places: [], landmarks: [],
};
const street = { sig: [], bus: [], vend: [], bike: [], post: [], lots: [], lines: [], rail: [] };
const lod2 = [];
const regions = new Set();
for (const k of keys) {
  const t = JSON.parse(await readFile(`${IN}/${k}.json`, 'utf8'));
  regions.add(t.meta.region);
  const b = t.meta.bounds, m = city.meta.bounds;
  m.x0 = Math.min(m.x0, b.x0); m.x1 = Math.max(m.x1, b.x1); m.z0 = Math.min(m.z0, b.z0); m.z1 = Math.max(m.z1, b.z1);
  city.meta.attribution = t.meta.attribution;
  const lmBase = city.landmarks.length;
  city.landmarks.push(...t.landmarks);
  for (const bl of t.buildings) city.buildings.push(bl.lm != null ? { ...bl, lm: bl.lm + lmBase } : bl);
  city.roads.push(...t.roads);
  city.areas.push(...t.areas);
  city.trees.push(...t.trees);
  city.treeKinds.push(...t.treeKinds);
  city.places.push(...t.places);
  if (t.towers) (city.towers ||= []).push(...t.towers);
  if (t.rails) {
    city.rails ||= { t: [], pf: [] };
    city.rails.t.push(...t.rails.t);
    city.rails.pf.push(...t.rails.pf);
  }
  if (t.signs) {
    city.signs ||= { d: [], l: [] };
    city.signs.d.push(...t.signs.d);
    city.signs.l.push(...t.signs.l);
  }
  if (t.lod2) lod2.push(...readLod2(await readFile(`public/${t.lod2.file}`)).buildings);
  if (existsSync(`${IN}/${k}.street.json`)) {
    const s = JSON.parse(await readFile(`${IN}/${k}.street.json`, 'utf8'));
    for (const f of ['sig', 'bus', 'vend', 'bike', 'post', 'lots']) street[f].push(...(s[f] || []));
    for (let i = 0; i < (s.rail || []).length; i += 3) {
      const ln = s.lines[s.rail[i + 2]];
      let li = street.lines.indexOf(ln);
      if (li < 0) li = street.lines.push(ln) - 1;
      street.rail.push(s.rail[i], s.rail[i + 1], li);
    }
  }
}
const m = city.meta.bounds;
const withKeys = process.argv.map((a, i) => (a === '--with' ? process.argv[i + 1] : null)).filter(Boolean);
const tilesBox = { ...m };
for (const withKey of withKeys) {
  const d = JSON.parse(await readFile(`public/cities/${withKey}.json`, 'utf8'));
  const ds = JSON.parse(await readFile(`public/cities/${withKey}.street.json`, 'utf8').catch(() => 'null'));
  const { a, bx, bz } = districtToWorld(AREAS[withKey].bbox);
  const r2 = (v) => Math.round(v * 100) / 100;
  const P = (p) => p.map((v, i) => (i % 2 ? r2(v + bz) : r2(a * v + bx)));
  const tb = tilesBox;
  const outside = (x, z) => x < tb.x0 || x > tb.x1 || z < tb.z0 || z > tb.z1;
  const centre = (p) => { let x = 0, z = 0; for (let i = 0; i < p.length; i += 2) { x += p[i]; z += p[i + 1]; } return [(2 * x) / p.length, (2 * z) / p.length]; };
  const lmBase = city.landmarks.length;
  city.landmarks.push(...d.landmarks.map((l) => ({ ...l, x: r2(a * l.x + bx), z: r2(l.z + bz) })));
  let nb = 0;
  for (const b of d.buildings) {
    const p = P(b.p);
    if (!outside(...centre(p))) continue;
    const o = { ...b, p };
    if (b.o) o.o = b.o.map(P);
    if (b.lm != null) o.lm = b.lm + lmBase;
    city.buildings.push(o);
    nb++;
  }
  const OUT = {};
  for (const r of d.roads) for (const piece of cutLine(P(r.p), r.y ? { y: r.y } : {}, new Set(), (x, z) => (outside(x, z) ? OUT : null))) city.roads.push({ ...r, p: piece.p, ...(r.y ? { y: piece.per.y } : {}) });
  const strips = [{ x0: -1e9, x1: tb.x0, z0: -1e9, z1: 1e9 }, { x0: tb.x1, x1: 1e9, z0: -1e9, z1: 1e9 }, { x0: tb.x0, x1: tb.x1, z0: -1e9, z1: tb.z0 }, { x0: tb.x0, x1: tb.x1, z0: tb.z1, z1: 1e9 }];
  const pairs = (p) => { const o = []; for (let i = 0; i < p.length; i += 2) o.push([p[i], p[i + 1]]); return o; };
  for (const ar of d.areas) for (const st of strips) {
    const q = clipRing(pairs(P(ar.p)), st);
    if (q.length >= 3) city.areas.push({ k: ar.k, p: q.flat().map(r2) });
  }
  for (let i = 0; i < d.trees.length; i += 3) {
    const x = a * d.trees[i] + bx, z = d.trees[i + 1] + bz;
    if (outside(x, z)) { city.trees.push(r2(x), r2(z), d.trees[i + 2]); city.treeKinds.push(d.treeKinds[i / 3]); }
  }
  for (const pl of d.places) { const x = a * pl.x + bx, z = pl.z + bz; if (outside(x, z)) city.places.push({ ...pl, x: r2(x), z: r2(z) }); }
  if (d.signs) {
    city.signs ||= { d: [], l: [] };
    for (let i = 0; i < d.signs.d.length; i += 10) {
      const s = d.signs.d.slice(i, i + 10);
      s[2] = r2(a * s[2] + bx); s[4] = r2(s[4] + bz);
      if (outside(s[2], s[4])) city.signs.d.push(...s);
    }
    for (let i = 0; i < d.signs.l.length; i += 6) {
      const s = d.signs.l.slice(i, i + 6);
      s[0] = r2(a * s[0] + bx); s[1] = r2(s[1] + bz);
      if (outside(s[0], s[1])) city.signs.l.push(...s);
    }
  }
  if (d.rails) {
    city.rails ||= { t: [], pf: [] };
    for (const tr of d.rails.t) for (const piece of cutLine(P(tr.p), { y: tr.y, ...(tr.k ? { k: tr.k } : {}) }, new Set(['k']), (x, z) => (outside(x, z) ? OUT : null))) city.rails.t.push({ ...tr, p: piece.p, y: piece.per.y, ...(tr.k ? { k: piece.per.k } : {}) });
    for (const pf of d.rails.pf) { const b2 = [r2(a * pf.b[0] + bx), r2(pf.b[1] + bz), ...pf.b.slice(2)]; if (outside(b2[0], b2[1])) city.rails.pf.push({ ...pf, p: P(pf.p), b: b2 }); }
  }
  if (ds) {
    for (const f of ['sig', 'bus', 'vend', 'bike', 'post']) for (let i = 0; i < (ds[f] || []).length; i += 2) { const x = a * ds[f][i] + bx, z = ds[f][i + 1] + bz; if (outside(x, z)) street[f].push(r2(x), r2(z)); }
    for (const lot of ds.lots || []) { const p = P(lot.p); if (outside(...centre(p))) street.lots.push({ ...lot, p }); }
  }
  if (d.lod2) {
    for (const L of readLod2(await readFile(`public/${d.lod2.file}`)).buildings) {
      const polys = L.polys.map((q) => {
        const pos = Float32Array.from(q.pos);
        for (let i = 0; i < pos.length; i += 3) { pos[i] = a * pos[i] + bx; pos[i + 2] += bz; }
        const fl = q.fl.slice();
        fl[6] += bx * fl[4] + bz * fl[5]; // the bays keep their place along the moved wall
        return { ...q, pos, fl };
      });
      let x = 0, z = 0, n = 0;
      for (const q of polys) for (let i = 0; i < q.pos.length; i += 3) { x += q.pos[i]; z += q.pos[i + 2]; n++; }
      if (outside(x / n, z / n)) lod2.push({ b: L.b, polys });
    }
  }
  m.x0 = Math.min(m.x0, a * d.meta.bounds.x0 + bx); m.x1 = Math.max(m.x1, a * d.meta.bounds.x1 + bx);
  m.z0 = Math.min(m.z0, d.meta.bounds.z0 + bz); m.z1 = Math.max(m.z1, d.meta.bounds.z1 + bz);
  console.log(`with ${withKey}: ${nb} of its buildings round the tiles (a = ${a.toFixed(6)}, bx = ${bx.toFixed(2)}, bz = ${bz.toFixed(2)})`);
}
const sp = process.argv.includes('--spawn') ? process.argv[process.argv.indexOf('--spawn') + 1].split(',').map(Number) : [(m.x0 + m.x1) / 2, (m.z0 + m.z1) / 2, 300, 0];
city.meta.spawn = { x: sp[0], z: sp[1], y: sp[2], yaw: sp[3] };
if (lod2.length) {
  const { buffer, buildings, triangles } = writeLod2(lod2);
  await writeFile(`public/cities/${name}.lod2.bin`, buffer);
  city.lod2 = { file: `cities/${name}.lod2.bin`, buildings, triangles, bytes: buffer.length };
}
await writeFile(`public/cities/${name}.json`, JSON.stringify(city));
await writeFile(`public/cities/${name}.street.json`, JSON.stringify(street));
for (const r of regions) {
  const tr = index.regions[r]?.transit;
  if (tr) await writeFile(`public/cities/${name}.transit.json`, await readFile(`${IN}/${tr.file}`));
}
console.log(`${name}: ${keys.length} tiles (${keys.join(' ')}), ${city.buildings.length} buildings, ${city.roads.length} roads, ${city.trees.length / 3} trees, ${lod2.length} LOD2 -> public/cities/${name}.json`);
