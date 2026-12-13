// One frame for all of Tokyo, and the 1 km tiles the city between the districts is cut into (stage C).
//
// Every district file (public/cities/<area>.json) has its own origin at its box's centre and its own
// metres-per-degree of longitude. The tiles (public/tiles/v1/<ix>_<iz>.json) all share this one:
//   origin  the centre of the box round the five districts (tools/area.mjs): 35.6855 N, 139.7525 E
//   x = (lon - lon0) * MX, z = -(lat - lat0) * MZ    metres, +x east, +z south (as every city file)
// with MX taken at lat0. Tile (ix, iz) covers x in [ix * 1000, ix * 1000 + 1000), z likewise.
//
// Tools pick what to build with REGION:
//   REGION=kanda | aoyama | palace  one of the named gaps below (its tiles, as tilesOf() lists them)
//   REGION=x0,z0,x1,z1              a box in km in this frame; every tile it touches is built
// AREA keeps working as before for the five districts (each in its own frame, unchanged).
//
// Known limit: the road node key of src/city.js, src/traffic.js and tools/road-fit.mjs,
// round(x * 10) * 100003 + round(z * 10), lets two points collide once z spans more than 10 km. Tokyo's
// five districts span 8.1 km of z in this frame, so it holds for them and for the gaps between them;
// tiles further north or south than about z = +-5 km need a wider key first.
// 出典：国土交通省 Project PLATEAU · © OpenStreetMap contributors

export const TILE = 1000; // metres
export const APRON = 500; // metres built round a region beyond its tiles, then thrown away (roads, trees, signs need neighbours)

// the frame
const lat0 = 35.6855, lon0 = 139.7525;
export const WORLD = { lat0, lon0, mx: 111320 * Math.cos((lat0 * Math.PI) / 180), mz: 110574 };
export const toWorld = (lat, lon) => [(lon - WORLD.lon0) * WORLD.mx, -(lat - WORLD.lat0) * WORLD.mz];
export const fromWorld = (x, z) => [WORLD.lat0 - z / WORLD.mz, WORLD.lon0 + x / WORLD.mx];

// A district's own frame (bbox: its box in tools/area.mjs), exactly as tools/build-city.mjs makes it.
export function districtFrame({ south, west, north, east }) {
  const la = (south + north) / 2, lo = (west + east) / 2;
  return { lat0: la, lon0: lo, mx: 111320 * Math.cos((la * Math.PI) / 180), mz: 110574 };
}
// From a district's coordinates to the world's: x_w = a * x + bx, z_w = z + bz (z needs no scale: every
// frame uses the same metres per degree of latitude). |a - 1| * |x| is how far a pure shift would be off.
export function districtToWorld(bbox) {
  const f = districtFrame(bbox);
  return { a: WORLD.mx / f.mx, bx: (f.lon0 - WORLD.lon0) * WORLD.mx, bz: -(f.lat0 - WORLD.lat0) * WORLD.mz };
}

// the tile grid
export const tileOf = (x, z) => [Math.floor(x / TILE), Math.floor(z / TILE)];
export const tileKey = (ix, iz) => `${ix}_${iz}`;
export const tileBox = (ix, iz) => ({ x0: ix * TILE, z0: iz * TILE, x1: (ix + 1) * TILE, z1: (iz + 1) * TILE });
// lat/lon box -> world box (metres)
export function worldBox({ south, west, north, east }) {
  const [x0, z1] = toWorld(south, west), [x1, z0] = toWorld(north, east);
  return { x0, z0, x1, z1 };
}
// world box (metres) -> lat/lon box
export function latLonBox({ x0, z0, x1, z1 }) {
  const [north, west] = fromWorld(x0, z0), [south, east] = fromWorld(x1, z1);
  return { south, west, north, east };
}
// every tile a world box touches (an edge that only touches counts not)
export function tilesIn(b) {
  const out = [];
  for (let iz = Math.floor(b.z0 / TILE); iz * TILE < b.z1; iz++)
    for (let ix = Math.floor(b.x0 / TILE); ix * TILE < b.x1; ix++) out.push([ix, iz]);
  return out;
}

// ---------------------------------------------------------------- the gaps between the districts
// The land a player crosses walking from one district to the next (user's choice, 2026-11-28: these two first;
// Shibuya-Shinjuku already share an edge and Tower-Marunouchi overlap at a corner).
export const GAPS = {
  kanda: {
    name: 'Kanda, Akihabara and Ueno',
    // Marunouchi's north edge to Ueno Park, Ochanomizu to the Asakusa district's west edge
    bbox: { south: 35.692, west: 139.757, north: 35.718, east: 139.787 },
    spawn: { lat: 35.6985, lon: 139.7712, alt: 220, yaw: 0 }, // over Akihabara, looking up Chuo-dori to Ueno
  },
  aoyama: {
    name: 'Aoyama and Gaien',
    // Shibuya's east edge to the Tower district's west edge; Shibuya's south edge to Shinjuku's south edge
    bbox: { south: 35.652, west: 139.714, north: 35.680, east: 139.7315 },
    spawn: { lat: 35.6655, lon: 139.7140, alt: 220, yaw: 45 }, // over Omotesando crossing, looking along Aoyama-dori
  },
  palace: {
    name: 'Imperial Palace, Hanzomon and Nagatacho',
    // The strip between Marunouchi's west edge and the Aoyama tiles, north of the Tower district: Kitanomaru,
    // Chidorigafuchi and Hanzomon, the palace's western woods, Sakuradamon and the Diet (2026-12-16: the user
    // flew down here and found only far city). The box sits just inside tiles -1_-1, -1_0 and -1_1.
    bbox: { south: 35.6675, west: 139.7415, north: 35.6945, east: 139.7524 },
    spawn: { lat: 35.6800, lon: 139.7470, alt: 220, yaw: 90 }, // over Hanzomon, looking east across the palace
  },
};
// The tiles of a gap: every tile its box touches, which takes in the edges of the districts beside it (so
// those can later be replaced by tiles from the same run).
export const gapTiles = (key) => tilesIn(worldBox(GAPS[key].bbox));

// What covers a tile today: the districts (areas: AREAS of tools/area.mjs) whose box overlaps it, with the
// overlap's share of the tile, and the gaps that build it.
export function coverage(ix, iz, areas) {
  const t = tileBox(ix, iz), out = { districts: {}, gaps: [] };
  for (const [key, a] of Object.entries(areas)) {
    const b = worldBox(a.bbox);
    const w = Math.min(t.x1, b.x1) - Math.max(t.x0, b.x0), h = Math.min(t.z1, b.z1) - Math.max(t.z0, b.z0);
    if (w > 0 && h > 0) out.districts[key] = Math.round((w * h) / (TILE * TILE) * 100) / 100;
  }
  for (const key of Object.keys(GAPS)) if (gapTiles(key).some(([x, z]) => x === ix && z === iz)) out.gaps.push(key);
  return out;
}

// ---------------------------------------------------------------- REGION
// Parses REGION (see the top). Returns { key, name, tiles: [[ix, iz]], core: world box of the tiles,
// box: core plus the apron (world), bbox: the same as lat/lon, spawn } or null when REGION is not set.
export function parseRegion(spec = globalThis.process?.env?.REGION) {
  if (!spec) return null;
  let tiles, name, key, spawn;
  if (GAPS[spec]) {
    key = spec;
    name = GAPS[spec].name;
    tiles = gapTiles(spec);
    spawn = GAPS[spec].spawn;
  } else {
    const v = spec.split(',').map(Number);
    if (v.length !== 4 || v.some((n) => !Number.isFinite(n))) throw new Error(`REGION "${spec}": give a gap (${Object.keys(GAPS).join(', ')}) or x0,z0,x1,z1 in km`);
    const b = { x0: Math.min(v[0], v[2]) * 1000, x1: Math.max(v[0], v[2]) * 1000, z0: Math.min(v[1], v[3]) * 1000, z1: Math.max(v[1], v[3]) * 1000 };
    tiles = tilesIn(b);
    key = `r${v.join('_')}`.replace(/\./g, 'p').replace(/-/g, 'm');
    name = `Tiles ${spec}`;
  }
  if (!tiles.length) throw new Error(`REGION "${spec}" holds no tiles`);
  const core = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  for (const [ix, iz] of tiles) {
    const t = tileBox(ix, iz);
    core.x0 = Math.min(core.x0, t.x0); core.z0 = Math.min(core.z0, t.z0); core.x1 = Math.max(core.x1, t.x1); core.z1 = Math.max(core.z1, t.z1);
  }
  const box = { x0: core.x0 - APRON, z0: core.z0 - APRON, x1: core.x1 + APRON, z1: core.z1 + APRON };
  if (!spawn) {
    const [lat, lon] = fromWorld((core.x0 + core.x1) / 2, (core.z0 + core.z1) / 2);
    spawn = { lat, lon, alt: 300, yaw: 0 };
  }
  return { key, name, tiles, core, box, bbox: latLonBox(box), spawn };
}
