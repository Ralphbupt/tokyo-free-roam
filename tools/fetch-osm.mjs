// Downloads raw OpenStreetMap data for the play area from the Overpass API.
// Usage: node tools/fetch-osm.mjs
// Output: data/raw/<area>/{osm-buildings,roads,nature,rails,street,transit}.json (buildings.json itself comes from tools/plateau-buildings.mjs)  (© OpenStreetMap contributors, ODbL)

import { mkdir, writeFile, stat, readFile } from 'node:fs/promises';
import { AREA, AREAS } from './area.mjs';
import { existsSync } from 'node:fs';

const ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter', // the one that answered when the others were down (2026-11-26)
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

// The queries for one box. B: the box; BX: the box with about 750 m more on every side (the lines run on
// past the district's edge on the maps).
const queriesFor = ({ south, west, north, east }) => {
const B = `(${south},${west},${north},${east})`;
const BX = `(${south - 0.007},${west - 0.0083},${north + 0.007},${east + 0.0083})`;

return {
  'osm-buildings': `
    [out:json][timeout:240][maxsize:1073741824];
    (
      way["building"]${B};
      relation["building"]${B};
      way["building:part"]${B};
      relation["building:part"]${B};
    );
    out geom;`,
  roads: `
    [out:json][timeout:240];
    way["highway"]${B};
    out geom;`,
  nature: `
    [out:json][timeout:240][maxsize:1073741824];
    (
      way["leisure"~"^(park|garden|pitch|playground|dog_park)$"]${B};
      relation["leisure"~"^(park|garden)$"]${B};
      way["landuse"~"^(grass|forest|meadow|recreation_ground|village_green)$"]${B};
      way["natural"~"^(water|wood|scrub|coastline)$"]${B};
      relation["natural"="water"]${B};
      way["man_made"="pier"]${B};
      node["natural"="tree"]${B};
    );
    out geom;`,
  // Surface and elevated railways (not subways): track centrelines plus platforms. Tunnels and anything
  // below ground are dropped here; tools/build-city.mjs drops whatever slips through.
  rails: `
    [out:json][timeout:240];
    (
      way["railway"~"^(rail|light_rail|monorail|tram|narrow_gauge)$"]["tunnel"!~"^(yes|building_passage|covered)$"]["layer"!~"^-"]${B};
      way["railway"="platform"]${B};
      way["public_transport"="platform"]["train"="yes"]${B};
    );
    out geom;`,
  // What stands in and beside the streets (tools/street-data.mjs -> public/cities/<area>.street.json):
  // signalised junctions, bus stops, vending machines and bicycle parking as points; car parks, school
  // grounds, shrines and temples, building sites and running tracks as outlines. Optional, like rails.
  street: `
    [out:json][timeout:240];
    (
      node["highway"~"^(traffic_signals|bus_stop|street_lamp)$"]${B};
      node["crossing"="traffic_signals"]${B};
      node["amenity"~"^(vending_machine|bicycle_parking|post_box)$"]${B};
      way["amenity"~"^(parking|bicycle_parking|school|kindergarten|university|place_of_worship)$"]${B};
      relation["amenity"~"^(parking|school|university|place_of_worship)$"]${B};
      way["landuse"~"^(construction|religious|brownfield)$"]${B};
      way["leisure"~"^(track|schoolyard)$"]${B};
    );
    out geom;`,
  // The railway and subway network for station search and the line maps (tools/transit.mjs ->
  // public/cities/<area>.transit.json): stations and their street entrances in the district; every passenger
  // route relation that passes near it, with its member geometry cut to the wider box; the tags of those
  // member ways (tunnel or not); and the route masters that group a line's directions. Optional, like rails.
  transit: `
    [out:json][timeout:240];
    (
      nwr["railway"="station"]${B};
      node["railway"~"^(subway_entrance|train_station_entrance)$"]${BX};
    );
    out center tags;
    relation["type"="route"]["route"~"^(subway|train|light_rail|monorail|tram)$"]${BX}->.r;
    .r out geom${BX};
    way(r.r)${BX};
    out tags;
    rel(br.r)["type"="route_master"];
    out body;`,
};
};
const QUERIES = queriesFor(AREA.bbox);

async function run(name, query, out = `${AREA.raw}/${name}.json`, attempts = ENDPOINTS.length * 2) {
  if (!process.argv.includes('--force')) {
    try {
      const s = await stat(out);
      if (s.size > 1000) {
        console.log(`${name}: already downloaded (${(s.size / 1e6).toFixed(1)} MB), skipping`);
        return;
      }
    } catch {}
  }
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const url = ENDPOINTS[attempt % ENDPOINTS.length];
    try {
      console.log(`${name}: requesting ${new URL(url).host} …`);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'osm-city-prototype/0.1',
        },
        body: 'data=' + encodeURIComponent(query),
        signal: AbortSignal.timeout(150000), // a busy server can hold the connection open for ever
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const json = JSON.parse(text);
      if (!Array.isArray(json.elements)) throw new Error('no elements in response');
      if (json.remark) console.log(`${name}: server remark: ${json.remark}`);
      await writeFile(out, text);
      console.log(`${name}: ${json.elements.length} elements, ${(text.length / 1e6).toFixed(1)} MB`);
      return;
    } catch (e) {
      lastErr = e;
      console.log(`${name}: failed (${e.message}), retrying`);
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
  throw new Error(`${name}: all endpoints failed: ${lastErr?.message}`);
}

await mkdir(AREA.raw, { recursive: true });
// Roads first: they are the one download nothing else can stand in for. Buildings here only supply names
// and tags (shapes and heights are PLATEAU's), and tools/nature-from-cache.mjs can stand in for nature.
let failed = false;
// --only roads   fetch just that one (the others have stand-ins; useful when the servers are struggling)
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
// REGION (tools/world.mjs): a region's box is 4-5 km across, more than one Overpass request should ask for.
// It is fetched in pieces of at most CHUNK degrees (about 2.5-3 km) into data/raw/world/<region>/osm/<i>_<j>/,
// a pause between requests, and each kind is then merged into data/raw/world/<region>/<kind>.json, every
// element once (a way crossing two pieces comes back whole from both). transit keeps one request for the
// whole box: its route relations come cut to the box asked for, and cut pieces do not merge.
const CHUNK = 0.027, PAUSE = 6000;
async function runRegion(name) {
  const out = `${AREA.raw}/${name}.json`;
  if (!process.argv.includes('--force') && (await stat(out).then((s) => s.size > 1000, () => false))) {
    console.log(`${name}: already downloaded and merged, skipping`);
    return;
  }
  if (name === 'transit') return run(name, QUERIES[name], out);
  const { south, west, north, east } = AREA.bbox;
  // (the building outlines are by far the heaviest answer: they come in quarters of the usual piece, which a
  // busy server can answer within the 150 s this waits)
  const c = name === 'osm-buildings' ? CHUNK / 2 : CHUNK;
  const ni = Math.ceil((north - south) / c), nj = Math.ceil((east - west) / (c * 1.23));
  const seen = new Set(), elements = [];
  for (let i = 0; i < ni; i++)
    for (let j = 0; j < nj; j++) {
      const box = { south: south + ((north - south) * i) / ni, north: south + ((north - south) * (i + 1)) / ni, west: west + ((east - west) * j) / nj, east: west + ((east - west) * (j + 1)) / nj };
      const dir = `${AREA.raw}/osm/${i}_${j}`, file = `${dir}/${name}.json`;
      await mkdir(dir, { recursive: true });
      let had = await stat(file).then((s) => s.size > 1000, () => false);
      // a piece wholly inside a district already downloaded is cut from that district's file instead
      // (the same query over a bigger box: every element with a point in the piece)
      const home = Object.entries(AREAS).find(([k, a]) => a.bbox.south <= box.south && a.bbox.north >= box.north && a.bbox.west <= box.west && a.bbox.east >= box.east && existsSync(`data/raw/${k}/${name}.json`));
      if (!had && home && !process.argv.includes('--force')) {
        const inside = (g) => g && g.lat >= box.south && g.lat <= box.north && g.lon >= box.west && g.lon <= box.east;
        const els = JSON.parse(await readFile(`data/raw/${home[0]}/${name}.json`, 'utf8')).elements.filter((el) =>
          el.type === 'node' ? inside(el) : (el.geometry || []).some(inside) || (el.members || []).some((m) => (m.geometry || []).some(inside)) || inside(el.center));
        await writeFile(file, JSON.stringify({ elements: els }));
        console.log(`${name}: piece ${i}_${j} cut from data/raw/${home[0]}/${name}.json (${els.length} elements)`);
        had = true;
      }
      try {
        await run(name, queriesFor(box)[name], file, ENDPOINTS.length); // (once round the servers, then in quarters)
      } catch (e) {
        // a piece no server answers in time is asked for again in quarters, put back together
        console.log(`${name}: piece ${i}_${j} in quarters`);
        const seenQ = new Set(), els = [];
        for (const [a, b] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
          const q = { south: box.south + ((box.north - box.south) * a) / 2, north: box.south + ((box.north - box.south) * (a + 1)) / 2, west: box.west + ((box.east - box.west) * b) / 2, east: box.west + ((box.east - box.west) * (b + 1)) / 2 };
          const qf = `${dir}/${name}.q${a}${b}.json`;
          await run(name, queriesFor(q)[name], qf);
          await new Promise((r) => setTimeout(r, PAUSE));
          for (const el of JSON.parse(await readFile(qf, 'utf8')).elements) if (!seenQ.has(`${el.type}/${el.id}`)) { seenQ.add(`${el.type}/${el.id}`); els.push(el); }
        }
        await writeFile(file, JSON.stringify({ elements: els }));
      }
      if (!had) await new Promise((r) => setTimeout(r, PAUSE));
      for (const el of JSON.parse(await readFile(file, 'utf8')).elements) {
        const k = `${el.type}/${el.id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        elements.push(el);
      }
    }
  await writeFile(out, JSON.stringify({ elements }));
  console.log(`${name}: ${elements.length} elements from ${ni * nj} pieces -> ${out}`);
}

for (const name of ['roads', 'nature', 'osm-buildings', 'rails', 'street', 'transit'].filter((n) => !only || n === only)) {
  try {
    await (AREA.region ? runRegion(name) : run(name, QUERIES[name]));
  } catch (e) {
    console.log(e.message);
    // (the railways are optional: a district without them still builds, so they do not stop `npm run data`)
    if (name !== 'rails' && name !== 'street' && name !== 'transit') failed = true;
  }
}
if (failed) process.exitCode = 1;
