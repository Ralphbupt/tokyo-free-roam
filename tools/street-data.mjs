// What stands in and beside the streets, from OSM, for src/street-furniture.js and src/street-ground.js.
// Usage: AREA=shinjuku node tools/street-data.mjs      (after tools/build-city.mjs: it reads the city file's frame)
// Input:  data/raw/<area>/street.json (tools/fetch-osm.mjs, query "street"; optional)
// Output: public/cities/<area>.street.json
//   sig, bus, vend, bike, post: points [x, z, ...] (traffic signals, bus stops, vending machines, bicycle parking, post boxes)
//   clear: [x, y, z, ...] points along every camera path of the film (shots/tokyo/<area>.json, sampled
//          10 times a second): src/street-furniture.js keeps lamp posts, signals and wires off them
//   lots: [{ k, p: [x, z, ...] outline }] with k one of
//         parking (a surface car park), bikes (bicycle parking), school (school grounds), shrine, temple,
//         site (a building site), waste (brownfield), track (a running track)
// Without the download the file is still written, empty: the game then places everything from the road map.
import { readFile, writeFile } from 'node:fs/promises';
import { AREA } from './area.mjs';
import { Director } from '../src/director.js';
import { planTrains, trainCars } from '../src/trains.js';
import { Vector3 } from 'three';

const city = JSON.parse(await readFile(AREA.cityFile, 'utf8'));
const { lat0, lon0, mx, mz, bounds } = city.meta;
const X = (lon) => (lon - lon0) * mx, Z = (lat) => -(lat - lat0) * mz;
const r1 = (v) => Math.round(v * 10) / 10;
const pad = 150;
const inBox = (x, z) => x > bounds.x0 - pad && x < bounds.x1 + pad && z > bounds.z0 - pad && z < bounds.z1 + pad;

let raw = [];
try {
  raw = JSON.parse(await readFile(`${AREA.raw}/street.json`, 'utf8')).elements || [];
} catch {
  console.log(`${AREA.raw}/street.json: not downloaded (node tools/fetch-osm.mjs --only street); writing an empty file`);
}

const out = { sig: [], bus: [], vend: [], bike: [], post: [], lots: [] };
const point = (list, lat, lon) => {
  const x = X(lon), z = Z(lat);
  if (inBox(x, z)) list.push(r1(x), r1(z));
};
const ring = (geom) => {
  const p = [];
  for (const g of geom || []) p.push(r1(X(g.lon)), r1(Z(g.lat)));
  if (p.length >= 4 && p[0] === p[p.length - 2] && p[1] === p[p.length - 1]) p.length -= 2;
  return p;
};
const area2 = (p) => {
  let s = 0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) s += p[j] * p[i + 1] - p[i] * p[j + 1];
  return Math.abs(s / 2);
};
const kindOf = (t) => {
  if (t.amenity === 'parking') return /^(multi-storey|underground|rooftop)$/.test(t.parking || '') || t.building ? null : 'parking';
  if (t.amenity === 'bicycle_parking') return 'bikes';
  if (t.amenity === 'school' || t.amenity === 'kindergarten' || t.leisure === 'schoolyard') return 'school';
  if (t.amenity === 'university') return null; // campuses are mostly buildings and lawns
  if (t.amenity === 'place_of_worship' || t.landuse === 'religious') return t.religion === 'buddhist' ? 'temple' : 'shrine';
  if (t.landuse === 'construction') return 'site';
  if (t.landuse === 'brownfield') return 'waste';
  if (t.leisure === 'track') return 'track';
  return null;
};
for (const el of raw) {
  const t = el.tags || {};
  if (el.type === 'node') {
    if (t.highway === 'traffic_signals' || t.crossing === 'traffic_signals') point(out.sig, el.lat, el.lon);
    else if (t.highway === 'bus_stop') point(out.bus, el.lat, el.lon);
    else if (t.amenity === 'vending_machine') point(out.vend, el.lat, el.lon);
    else if (t.amenity === 'bicycle_parking') point(out.bike, el.lat, el.lon);
    else if (t.amenity === 'post_box') point(out.post, el.lat, el.lon);
    continue;
  }
  const k = kindOf(t);
  if (!k) continue;
  const rings = el.type === 'way' ? [el.geometry] : (el.members || []).filter((m) => m.role === 'outer' && m.geometry).map((m) => m.geometry);
  for (const g of rings) {
    const p = ring(g);
    if (p.length < 6) continue;
    let inside = false;
    for (let i = 0; i < p.length; i += 2) if (inBox(p[i], p[i + 1])) inside = true;
    const a = area2(p);
    if (!inside || a < 60 || a > 400000) continue;
    out.lots.push({ k, p });
  }
}
// which line each railway is (for the trains' colours, src/trains.js): points every 20 m along each named
// track, [x, z, line, ...] with line an index into out.lines
try {
  const rawRails = JSON.parse(await readFile(`${AREA.raw}/rails.json`, 'utf8')).elements || [];
  out.lines = [];
  out.rail = [];
  for (const el of rawRails) {
    const t = el.tags || {};
    if (el.type !== 'way' || !/^(rail|light_rail|monorail)$/.test(t.railway || '') || !t.name) continue;
    const name = t.name.split(';')[0];
    let li = out.lines.indexOf(name);
    if (li < 0) li = out.lines.push(name) - 1;
    let carry = 0;
    const g = el.geometry || [];
    for (let i = 1; i < g.length; i++) {
      const ax = X(g[i - 1].lon), az = Z(g[i - 1].lat), bx = X(g[i].lon), bz = Z(g[i].lat), L = Math.hypot(bx - ax, bz - az);
      for (; carry < L; carry += 20) {
        const x = ax + ((bx - ax) * carry) / L, z = az + ((bz - az) * carry) / L;
        if (inBox(x, z)) out.rail.push(r1(x), r1(z), li);
      }
      carry -= L;
    }
  }
} catch {}

// the film's camera paths in this district
try {
  const shots = JSON.parse(await readFile(`shots/tokyo/${AREA.key}.json`, 'utf8'));
  const director = new Director();
  director.fromJSON(shots);
  out.clear = [];
  for (const shot of director.shots) {
    const n = Math.max(2, Math.ceil(shot.duration * 10));
    for (let i = 0; i <= n; i++) {
      const { pos } = director.sample(shot, Math.min(i / n, 0.999));
      if (pos.y < 16) out.clear.push(r1(pos.x), r1(pos.y), r1(pos.z)); // only low cameras can meet a lamp post
    }
  }
  // the trains' clock offset (src/trains.js) that puts the most train cars in the shots' pictures
  const trains = planTrains(city, out), fwd = new Vector3(), to = new Vector3();
  if (trains.routes.length) {
    let best = [-1, 0];
    for (let offset = 0; offset < 70; offset += 1) {
      trains.offset = offset;
      let seen = 0;
      for (const shot of director.shots) {
        const n = Math.max(2, Math.ceil(shot.duration * 4));
        for (let i = 0; i <= n; i++) {
          const { pos, quat, fov } = director.sample(shot, Math.min(i / n, 0.999));
          fwd.set(0, 0, -1).applyQuaternion(quat);
          const cars = trainCars(trains, (i / n) * shot.duration + 1 / 30);
          for (let k = 0; k < cars.length; k += 7) {
            to.set(cars[k] - pos.x, cars[k + 1] + 2 - pos.y, cars[k + 2] - pos.z);
            const d = to.length();
            if (d > 1400 || d < 5) continue;
            if (to.dot(fwd) / d > Math.cos(((fov || 60) * Math.PI) / 360) * 0.95) seen += 300 / Math.max(d, 150);
          }
        }
      }
      if (seen > best[0]) best = [seen, offset];
    }
    out.trainOffset = best[1];
    console.log(`trains: clock offset ${best[1]} s (${best[0].toFixed(0)} car-sightings in the film's shots)`);
    // the film may set it by hand (shots/tokyo/film.json "trainOffsets": { <area>: seconds }), to time a
    // train to one shot's moment rather than to the most sightings over every shot of the district
    const fixed = JSON.parse(await readFile('shots/tokyo/film.json', 'utf8').catch(() => '{}')).trainOffsets?.[AREA.key];
    if (Number.isFinite(fixed)) {
      out.trainOffset = fixed;
      console.log(`trains: clock offset ${fixed} s, as shots/tokyo/film.json sets it`);
    }
  }
} catch (e) {
  console.log(`(no camera paths: ${e.message})`);
}
// squares OSM does not outline as a whole, given here by hand ([lat, lon] corners): paved in granite
// (street-ground.js 'stone'), under the lawns, roads and plazas OSM does have. By latitude and longitude, so
// a district or a REGION of tiles (tools/world.mjs) takes every one in its box.
const SQUARES = [
  // Tokyo Station, Marunouchi side (駅前広場 and 行幸通り's start)
  [[35.6824844, 139.7644424], [35.6824844, 139.7658247], [35.6800426, 139.7658247], [35.6800426, 139.7644424]],
];
for (const corners of SQUARES) {
  const p = corners.flatMap(([lat, lon]) => [r1(X(lon)), r1(Z(lat))]);
  let inside = false;
  for (let i = 0; i < p.length; i += 2) if (p[i] > bounds.x0 && p[i] < bounds.x1 && p[i + 1] > bounds.z0 && p[i + 1] < bounds.z1) inside = true;
  if (inside) out.lots.push({ k: 'stone', p });
}
await writeFile(AREA.cityFile.replace(/\.json$/, '.street.json'), JSON.stringify(out));
const count = {};
for (const l of out.lots) count[l.k] = (count[l.k] || 0) + 1;
console.log(`${AREA.key}: ${(out.clear?.length || 0) / 3} low camera points, ${out.sig.length / 2} signals, ${out.bus.length / 2} bus stops, ${out.vend.length / 2} vending machines, ${out.bike.length / 2} bicycle parking, lots`, count);
