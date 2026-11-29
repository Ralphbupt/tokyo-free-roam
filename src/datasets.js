// The city datasets the world can stream, and the one coordinate frame they share for a session.
//
// A dataset is a latitude/longitude box with its own files (public/cities/<key>.json and friends), built in
// its own frame: metres, +x east, +z south, origin at the box centre (tools/build-city.mjs). Today the
// datasets are the five districts of tools/area.mjs; later the land between them is meant to come as more
// datasets of the same kind (tiles), so nothing here assumes there are five, or that they are far apart:
// boxes may touch (Shibuya and Shinjuku) or overlap (Tokyo Tower and Marunouchi).
//
// The world frame of a session is the frame of the district it started in. So everything the game did with
// one district (the tools' shots, the director, the recorder, ?area= stills) keeps its coordinates, and a
// dataset loaded later sits at an offset: offsetIn(frame, dataset). Five districts span about 13 km, well
// inside what float32 positions hold to the millimetre.

import { AREAS } from '../tools/area.mjs';

const MZ = 110574; // m per degree of latitude (as tools/build-city.mjs)
const mxAt = (lat0) => 111320 * Math.cos((lat0 * Math.PI) / 180);
const r1 = (v) => Math.round(v * 10) / 10;

// meta as city.json has it (key, lat0, lon0, mx, mz, bounds), worked out from a box before its files load
function metaOf(key, bbox) {
  const lat0 = (bbox.south + bbox.north) / 2, lon0 = (bbox.west + bbox.east) / 2, mx = mxAt(lat0);
  const X = (lon) => (lon - lon0) * mx, Z = (lat) => -(lat - lat0) * MZ;
  return { key, lat0, lon0, mx, mz: MZ, bounds: { x0: r1(X(bbox.west)), x1: r1(X(bbox.east)), z0: r1(Z(bbox.north)), z1: r1(Z(bbox.south)) } };
}

export const DATASETS = Object.entries(AREAS).map(([key, a]) => ({ ...metaOf(key, a.bbox), files: `/cities/${key}` }));
export const datasetOf = (key) => DATASETS.find((d) => d.key === key) || null;

// The frame (lat0, lon0, mx, mz) of a city's meta: what world coordinates mean for this session.
export const frameOf = (meta) => ({ lat0: meta.lat0, lon0: meta.lon0, mx: meta.mx, mz: meta.mz });

// Where a dataset's origin lies in the world frame (m).
export function offsetIn(frame, ds) {
  return { x: (ds.lon0 - frame.lon0) * frame.mx, z: (frame.lat0 - ds.lat0) * frame.mz };
}
// A dataset's box in world coordinates.
export function boxIn(frame, ds) {
  const o = offsetIn(frame, ds), b = ds.bounds;
  return { x0: b.x0 + o.x, x1: b.x1 + o.x, z0: b.z0 + o.z, z1: b.z1 + o.z };
}
export const inBox = (b, x, z, m = 0) => x >= b.x0 - m && x <= b.x1 + m && z >= b.z0 - m && z <= b.z1 + m;
// distance from (x, z) to a box (0 inside)
export const boxDistance = (b, x, z) => Math.hypot(Math.max(b.x0 - x, 0, x - b.x1), Math.max(b.z0 - z, 0, z - b.z1));
// latitude and longitude of a world point
export const latLonOf = (frame, x, z) => ({ lat: frame.lat0 - z / frame.mz, lon: frame.lon0 + x / frame.mx });
