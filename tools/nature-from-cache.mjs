// Fallback for when Overpass is down: cuts data/raw/<area>/nature.json (parks, woods, water) out of the
// all-Tokyo Overpass downloads that ~/tokyo-nights already keeps. No single trees and no piers in it;
// street and park trees are planted by plant-trees.mjs either way.
// Usage: node tools/nature-from-cache.mjs      (fetch-osm.mjs then sees the file and skips it;
//        run  node tools/fetch-osm.mjs --force  later for a fresh, complete download)

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AREA } from './area.mjs';

const { south, west, north, east } = AREA.bbox;
const dir = join(homedir(), 'tokyo-nights/data/raw');
const elements = [];
for (const file of ['tokyo.green.overpass.17.22km.json', 'tokyo.water.overpass.json']) {
  let kept = 0;
  for (const el of JSON.parse(await readFile(join(dir, file), 'utf8')).elements) {
    const pts = el.geometry || (el.members || []).flatMap((m) => m.geometry || []);
    if (!pts.some((p) => p.lat >= south && p.lat <= north && p.lon >= west && p.lon <= east)) continue;
    elements.push(el);
    kept++;
  }
  console.log(`${file}: ${kept} in the area`);
}
// A REGION (tools/world.mjs) fetches in pieces: the pieces Overpass did deliver (data/raw/world/<region>/osm/*/nature.json,
// which have the single trees and piers the cache lacks) go in too, each element once.
if (AREA.region) {
  const seen = new Set(elements.map((e) => `${e.type}/${e.id}`));
  const dir = `${AREA.raw}/osm`;
  for (const piece of existsSync(dir) ? (await readdir(dir)).sort() : []) {
    const f = `${dir}/${piece}/nature.json`;
    if (!existsSync(f)) continue;
    let added = 0;
    for (const el of JSON.parse(await readFile(f, 'utf8')).elements) {
      const k = `${el.type}/${el.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      elements.push(el);
      added++;
    }
    console.log(`${f}: ${added} more from the download`);
  }
}
await mkdir(AREA.raw, { recursive: true });
await writeFile(`${AREA.raw}/nature.json`, JSON.stringify({ elements }));
console.log(`nature: ${elements.length} elements (from the tokyo-nights cache)`);
