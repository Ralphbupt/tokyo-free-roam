// Reads PLATEAU buildings (surveyed outline + measured height) for any box in Tokyo from the packed
// per-municipality files of ~/tokyo-nights. Used for the detailed districts (plateau-buildings.mjs) and for
// the city drawn around them (far-city.mjs).   出典：国土交通省 Project PLATEAU

import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PLATEAU_DIR } from './area.mjs';
import { decodeTNB1 } from './plateau-tnb.mjs';

const dir = PLATEAU_DIR.replace(/^~/, homedir());
const INDEX = 'data/plateau-index.json';

// Which box each municipality file covers, worked out once (reading all 69 files takes a while).
async function index() {
  if (existsSync(INDEX)) return JSON.parse(await readFile(INDEX, 'utf8'));
  if (!existsSync(dir)) throw new Error(`PLATEAU folder not found: ${dir} (PLATEAU_DIR in tools/area.mjs)`);
  const out = {};
  for (const f of (await readdir(dir)).filter((n) => n.endsWith('.bin')).sort()) {
    let s = 90, n = -90, w = 180, e = -180, count = 0;
    for (const b of decodeTNB1(await readFile(join(dir, f)))) {
      count++;
      for (const [lat, lon] of b.ring) { if (lat < s) s = lat; if (lat > n) n = lat; if (lon < w) w = lon; if (lon > e) e = lon; }
    }
    out[f.slice(0, -4)] = { south: s, north: n, west: w, east: e, count };
  }
  await mkdir('data', { recursive: true });
  await writeFile(INDEX, JSON.stringify(out, null, 1));
  console.log(`plateau: indexed ${Object.keys(out).length} municipality files`);
  return out;
}

/**
 * Every building whose centre is inside `box` ({ south, west, north, east }) and for which `keep(h, lat, lon)`
 * is true. Returns [{ h (metres), ring: [[lat, lon], ...], lat, lon }], sorted so the order does not depend on
 * which file a building came from.
 */
export async function plateauIn(box, keep = () => true) {
  const idx = await index();
  const out = [];
  const seen = new Set();
  let read = 0, copies = 0;
  for (const [code, b] of Object.entries(idx)) {
    if (b.north < box.south || b.south > box.north || b.east < box.west || b.west > box.east) continue;
    for (const bl of decodeTNB1(await readFile(join(dir, `${code}.bin`)))) {
      read++;
      if (!(bl.h > 0) || bl.ring.length < 3) continue;
      let lat = 0, lon = 0;
      for (const p of bl.ring) { lat += p[0]; lon += p[1]; }
      lat /= bl.ring.length; lon /= bl.ring.length;
      if (lat < box.south || lat > box.north || lon < box.west || lon > box.east) continue;
      if (!keep(bl.h, lat, lon)) continue;
      // A mesh square on a municipal boundary is shipped whole in every municipality it touches, so the
      // same building turns up in several files, byte for byte.
      const key = `${bl.ring.length}:${bl.ring[0][0]},${bl.ring[0][1]}:${bl.h}`;
      if (seen.has(key)) { copies++; continue; }
      seen.add(key);
      out.push({ h: bl.h, ring: bl.ring, lat, lon });
    }
  }
  out.sort((p, q) => p.lat - q.lat || p.lon - q.lon);
  return { buildings: out, read, copies };
}
