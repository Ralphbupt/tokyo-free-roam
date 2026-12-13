// The districts of Tokyo this project builds in full detail. Each is its own city file; the rest of Tokyo
// around a district is drawn from PLATEAU at lower detail (tools/far-city.mjs).
//
// Pick one with the AREA environment variable:   AREA=shinjuku npm run data
// In the browser:                                 http://localhost:5183/?area=shinjuku
//
// A district is a latitude/longitude box of at most about 3 x 3 km (some 15-20 thousand buildings, which is
// what the browser handles) and a spawn point (yaw in degrees clockwise from north).
export const AREAS = {
  shibuya: {
    name: 'Shibuya',
    // Shibuya Station and the Scramble at the south end, Yoyogi Park and Meiji Jingu to the north,
    // Harajuku and Omotesando on the east side.
    bbox: { south: 35.652, west: 139.688, north: 35.680, east: 139.714 },
    spawn: { lat: 35.6535, lon: 139.7035, alt: 260, yaw: 352 },
  },
  shinjuku: {
    name: 'Shinjuku',
    // The skyscraper district and the Metropolitan Government towers on the west, the station in the
    // middle, Kabukicho to the north-east and Shinjuku Gyoen to the south-east.
    bbox: { south: 35.680, west: 139.686, north: 35.702, east: 139.716 },
    spawn: { lat: 35.6815, lon: 139.7045, alt: 280, yaw: 320 },
  },
  tower: {
    name: 'Tokyo Tower and Roppongi',
    // Roppongi Hills on the west, Azabudai Hills and Tokyo Tower in the middle, Zojoji and Shiba Park
    // below the tower, Toranomon to the north.
    bbox: { south: 35.649, west: 139.724, north: 35.672, east: 139.757 },
    spawn: { lat: 35.6505, lon: 139.7335, alt: 300, yaw: 50 },
  },
  marunouchi: {
    name: 'Tokyo Station and Marunouchi',
    // The Imperial Palace moats and gardens on the west, Marunouchi and Tokyo Station in the middle,
    // Nihonbashi to the north-east and Ginza to the south.
    bbox: { south: 35.667, west: 139.749, north: 35.692, east: 139.779 },
    spawn: { lat: 35.6685, lon: 139.7745, alt: 280, yaw: 325 },
  },
  asakusa: {
    name: 'Asakusa and Skytree',
    // Sensoji on the west bank of the Sumida, the river bridges, and Tokyo Skytree on the east bank.
    bbox: { south: 35.700, west: 139.787, north: 35.722, east: 139.819 },
    spawn: { lat: 35.7015, lon: 139.7925, alt: 300, yaw: 40 },
  },
};

import { parseRegion, WORLD } from './world.mjs';

// Packed PLATEAU footprints, one file per municipality code (TNB1, tools/plateau-tnb.mjs). Not in git; rebuild with
// tools/fetch-convert-purge.sh (docs/TILES.md, "Rebuilding the source data").
export const PLATEAU_DIR = 'data/raw/plateau-bin';
// The all-Tokyo OpenStreetMap caches read by far-city.mjs and nature-from-cache.mjs (tools/osm-caches.py).
export const OSM_CACHE_DIR = 'data/raw/osm-cache';

// A district's frame: origin at its box's centre, metres per degree of longitude taken there.
const frameOf = ({ south, west, north, east }) => {
  const lat0 = (south + north) / 2, lon0 = (west + east) / 2;
  return { lat0, lon0, mx: 111320 * Math.cos((lat0 * Math.PI) / 180), mz: 110574 };
};

// REGION (tools/world.mjs) builds a run of 1 km tiles in the one world frame instead of a district:
//   REGION=kanda node tools/build-city.mjs   (or REGION=x0,z0,x1,z1 in km; see tools/world.mjs)
// AREA then describes the region's whole build box (its tiles plus an apron), downloads go to
// data/raw/world/<region>/ and the uncut city to data/raw/world/<region>/build/city.json, which
// tools/tiles-cut.mjs cuts into public/tiles/. `region` is set only then.
const region = parseRegion();
const key = region ? `world-${region.key}` : globalThis.process?.env?.AREA || 'shibuya';
if (!region && !AREAS[key]) throw new Error(`Unknown AREA "${key}". Known: ${Object.keys(AREAS).join(', ')}`);
// raw: where this district's downloads go.  cityFile: what the browser loads for it.  frame: its projection.
export const AREA = region
  ? { key, name: region.name, bbox: region.bbox, spawn: region.spawn, raw: `data/raw/world/${region.key}`,
      cityFile: `data/raw/world/${region.key}/build/city.json`, frame: { ...WORLD }, region }
  : { key, ...AREAS[key], raw: `data/raw/${key}`, cityFile: `public/cities/${key}.json`, frame: frameOf(AREAS[key].bbox) };
