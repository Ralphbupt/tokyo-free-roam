// Tokyo's buildings come from Project PLATEAU, not OpenStreetMap: PLATEAU has a surveyed outline and a
// measured height for every building, while OSM has heights for only a few percent of Tokyo.
//
// This writes data/raw/<area>/buildings.json in the same shape an Overpass download has, so build-city.mjs
// reads it unchanged. Names and material/colour/roof tags are carried over from the OSM buildings
// (data/raw/<area>/osm-buildings.json) whose centre falls inside a PLATEAU outline.
//
// Usage: [AREA=shibuya] node tools/plateau-buildings.mjs      (after fetch-osm.mjs)
// 出典：国土交通省 Project PLATEAU

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { AREA } from './area.mjs';
import { plateauIn } from './plateau.mjs';

// ---------- PLATEAU outlines inside the area ----------
const { buildings: found, read, copies } = await plateauIn(AREA.bbox);
const elements = [];
for (const b of found) {
  const geometry = b.ring.map(([la, lo]) => ({ lat: la, lon: lo }));
  const a = geometry[0], z = geometry[geometry.length - 1];
  if (a.lat !== z.lat || a.lon !== z.lon) geometry.push({ ...a });
  if (geometry.length < 4) continue;
  // Ids feed the per-building random choices in build-city.mjs; plateauIn returns a stable order.
  elements.push({ type: 'way', id: 1e9 + elements.length, tags: { building: 'yes', height: b.h.toFixed(1) }, geometry });
}

// ---------- carry OSM tags over ----------
const inRing = (lat, lon, g) => {
  let inside = false;
  for (let i = 0, j = g.length - 1; i < g.length; j = i++) {
    if (g[i].lat > lat !== g[j].lat > lat && lon < ((g[j].lon - g[i].lon) * (lat - g[i].lat)) / (g[j].lat - g[i].lat) + g[i].lon) inside = !inside;
  }
  return inside;
};
const CELL = 0.0005; // about 50 m
const grid = new Map();
const cell = (lat, lon) => `${Math.floor(lat / CELL)},${Math.floor(lon / CELL)}`;
for (const e of elements) {
  let a0 = 90, a1 = -90, o0 = 180, o1 = -180;
  for (const g of e.geometry) { a0 = Math.min(a0, g.lat); a1 = Math.max(a1, g.lat); o0 = Math.min(o0, g.lon); o1 = Math.max(o1, g.lon); }
  for (let a = Math.floor(a0 / CELL); a <= Math.floor(a1 / CELL); a++) {
    for (let o = Math.floor(o0 / CELL); o <= Math.floor(o1 / CELL); o++) {
      const k = `${a},${o}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(e);
    }
  }
}
const DROP = /^(height|min_height|building:levels|building:min_level|building:part|roof:height|roof:levels|layer|type)$/;
let named = 0, tagged = 0;
const osmFile = `${AREA.raw}/osm-buildings.json`;
if (existsSync(osmFile)) {
  const osm = JSON.parse(await readFile(osmFile, 'utf8')).elements;
  for (const o of osm) {
    const t = o.tags || {};
    if (!t.building || t.building === 'no') continue; // building:part pieces describe shape, which PLATEAU already has
    const pts = o.geometry || (o.members || []).filter((m) => m.role !== 'inner' && m.geometry).flatMap((m) => m.geometry);
    if (!pts || pts.length < 3) continue;
    let lat = 0, lon = 0;
    for (const p of pts) { lat += p.lat; lon += p.lon; }
    lat /= pts.length; lon /= pts.length;
    const hit = (grid.get(cell(lat, lon)) || []).find((e) => inRing(lat, lon, e.geometry));
    if (!hit || hit.osm) continue;
    hit.osm = true;
    for (const [k, v] of Object.entries(t)) if (!DROP.test(k)) hit.tags[k] = v;
    tagged++;
    if (t.name) named++;
  }
} else {
  console.log(`no ${osmFile}: buildings will have no names or material tags`);
}

for (const e of elements) delete e.osm;
const hs = elements.map((e) => +e.tags.height).sort((a, b) => b - a);
await mkdir(AREA.raw, { recursive: true });
await writeFile(`${AREA.raw}/buildings.json`, JSON.stringify({ elements }));
console.log(`${AREA.name}: ${elements.length} buildings (read ${read}, ${copies} cross-ward copies dropped)`);
console.log(`heights: tallest ${hs[0]} m, median ${hs[hs.length >> 1]} m, ${hs.filter((h) => h >= 60).length} at 60 m or more`);
console.log(`OSM tags carried over to ${tagged} buildings, ${named} with a name`);
