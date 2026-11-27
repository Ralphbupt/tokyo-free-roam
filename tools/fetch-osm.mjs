// Downloads raw OpenStreetMap data for the play area from the Overpass API.
// Usage: node tools/fetch-osm.mjs
// Output: data/raw/<area>/{osm-buildings,roads,nature,rails,street,transit}.json (buildings.json itself comes from tools/plateau-buildings.mjs)  (© OpenStreetMap contributors, ODbL)

import { mkdir, writeFile, stat } from 'node:fs/promises';
import { AREA } from './area.mjs';

const ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter', // the one that answered when the others were down (2026-11-26)
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const { south, west, north, east } = AREA.bbox;
const B = `(${south},${west},${north},${east})`;
// the box with about 750 m more on every side: the lines run on past the district's edge on the maps
const BX = `(${south - 0.007},${west - 0.0083},${north + 0.007},${east + 0.0083})`;

const QUERIES = {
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

async function run(name, query) {
  const out = `${AREA.raw}/${name}.json`;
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
  for (let attempt = 0; attempt < ENDPOINTS.length * 2; attempt++) {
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
for (const name of ['roads', 'nature', 'osm-buildings', 'rails', 'street', 'transit'].filter((n) => !only || n === only)) {
  try {
    await run(name, QUERIES[name]);
  } catch (e) {
    console.log(e.message);
    // (the railways are optional: a district without them still builds, so they do not stop `npm run data`)
    if (name !== 'rails' && name !== 'street' && name !== 'transit') failed = true;
  }
}
if (failed) process.exitCode = 1;
