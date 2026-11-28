// The two lattice towers that the PLATEAU survey cannot describe: it records each as one outline
// extruded to the tower's height, which draws Tokyo Tower as a 330 m box and the whole Skytree Town
// complex as a 355 m black slab. The game builds the real structures in code (src/towers.js); this file
// says where they stand and fixes up the survey records they replace, before build-city.mjs reads them.
//
// Each tower:
//   id         what src/towers.js builds (buildTower(id))
//   lat, lon   the centre of the structure (Tokyo Tower: the middle of the four legs; Skytree: the
//              centre of its triangular base)
//   h          full height (m)
//   minH       survey records standing on that spot and taller than this are the tower's
//   records    what happens to those records:
//                'drop'   left out altogether (the tower module draws everything there)
//                'podium' kept as a low building of podiumH metres, with a gap of gapHalf metres either
//                         side of the tower (east-west) so its legs reach the ground in the open
//   yawFrom    how the tower is turned: 'square' = the long side of the outline it replaces, folded to
//              within 0-90 degrees (a square tower looks the same every quarter turn); 'side' = one side
//              of the triangle parallel to the outline's long axis, apex to the south
//   foot       radius (m) kept clear of trees: the legs stand in paved ground
//   extra      buildings added in the outline's place (Skytree's East Tower office block)
export const TOWERS = [
  {
    id: 'tokyotower', lat: 35.65858, lon: 139.74543, h: 332.9, minH: 150, records: 'drop', yawFrom: 'square', foot: 54,
  },
  {
    id: 'skytree', lat: 35.71006, lon: 139.8107, h: 634, minH: 150, records: 'podium', podiumH: 31, gapHalf: 47, yawFrom: 'side', foot: 46,
    // Tokyo Skytree East Tower: 158 m, about 45 m square, at the east end of the Skytree Town outline.
    // at: offset from the tower in metres along the outline's long axis (east) and across it (south).
    extra: [{ name: 'Tokyo Skytree East Tower', h: 158, size: 45, at: [172, -13] }],
  },
];

const inRing = (x, z, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};
// Direction of the long side of the tightest rectangle around a ring (radians in the x-z plane).
function longAxis(ring) {
  let best = null;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.5) continue;
    const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, z] of ring) {
      const u = x * ux + z * uz, v = -x * uz + z * ux;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (best && area >= best.area) continue;
    best = { area, a: u1 - u0 >= v1 - v0 ? Math.atan2(uz, ux) : Math.atan2(ux, -uz) };
  }
  return best.a;
}
// Keep the part of a closed lat/lon ring on one side of a meridian (keepWest: lon <= cut).
function clipLon(geom, cut, keepWest) {
  const pts = geom.slice(0, -1), out = [];
  const inside = (p) => (keepWest ? p.lon <= cut : p.lon >= cut);
  for (let i = 0; i < pts.length; i++) {
    const cur = pts[i], prev = pts[(i + pts.length - 1) % pts.length];
    const cross = () => ({ lat: prev.lat + ((cur.lat - prev.lat) * (cut - prev.lon)) / (cur.lon - prev.lon), lon: cut });
    if (inside(cur)) {
      if (!inside(prev)) out.push(cross());
      out.push(cur);
    } else if (inside(prev)) out.push(cross());
  }
  return out.length >= 3 ? [...out, out[0]] : null;
}

// Alters the raw survey records in place (rawB: the Overpass-style element list) for every tower inside
// this district, and returns what the city file needs to place them: [{ id, x, z, h, yaw }], with yaw in
// degrees clockwise from north (the turn of the tower's own axes; see src/towers.js).
// frame: { X(lon), Z(lat), bbox } of the district.
export function prepareTowers(rawB, { X, Z, bbox }) {
  const lon0 = (bbox.west + bbox.east) / 2, lat0 = (bbox.south + bbox.north) / 2;
  const mx = X(lon0 + 1) - X(lon0), mz = Z(lat0) - Z(lat0 + 1); // metres per degree
  const lonOf = (x) => lon0 + x / mx, latOf = (z) => lat0 - z / mz;
  const out = [];
  for (const t of TOWERS) {
    if (t.lat < bbox.south || t.lat > bbox.north || t.lon < bbox.west || t.lon > bbox.east) continue;
    const tx = X(t.lon), tz = Z(t.lat);
    const hits = rawB.filter((el) => {
      if (el.type !== 'way' || !el.geometry || !(parseFloat(el.tags?.height) > t.minH)) return false;
      return inRing(tx, tz, el.geometry.map((g) => [X(g.lon), Z(g.lat)]));
    });
    if (!hits.length) console.log(`tower ${t.id}: no survey outline found at its spot; placed anyway`);
    const ring = hits.length ? hits[0].geometry.map((g) => [X(g.lon), Z(g.lat)]) : null;
    const axis = ring ? longAxis(ring) : 0; // radians, x towards z
    let yaw = (axis * 180) / Math.PI; // a turn from east towards south is clockwise seen from above
    if (t.yawFrom === 'square') yaw = ((yaw % 90) + 90) % 90;
    else {
      // the long axis as a bearing pointing east-ish, then the triangle's side along it
      const bearing = (((90 + yaw) % 180) + 180) % 180;
      yaw = bearing - 90;
    }
    for (const el of hits) {
      const i = rawB.indexOf(el);
      if (t.records === 'drop') {
        rawB.splice(i, 1);
        continue;
      }
      // 'podium': the same outline at the podium's height, cut open where the tower stands
      const pieces = [clipLon(el.geometry, lonOf(tx - t.gapHalf), true), clipLon(el.geometry, lonOf(tx + t.gapHalf), false)].filter(Boolean);
      const tags = { ...el.tags, height: String(t.podiumH) };
      rawB.splice(i, 1, ...pieces.map((geometry, k) => ({ type: 'way', id: el.id * 10 + k, tags, geometry })));
    }
    const ca = Math.cos(axis), sa = Math.sin(axis);
    for (const [k, e] of (t.extra || []).entries()) {
      // a square block turned with the outline, at an offset along (east) and across (south) its axis
      const cx = tx + e.at[0] * ca - e.at[1] * sa, cz = tz + e.at[0] * sa + e.at[1] * ca, s = e.size / 2;
      const geometry = [[-s, -s], [s, -s], [s, s], [-s, s], [-s, -s]].map(([u, v]) => ({ lon: lonOf(cx + u * ca - v * sa), lat: latOf(cz + u * sa + v * ca) }));
      rawB.push({ type: 'way', id: 9e15 + out.length * 10 + k, tags: { building: 'yes', height: String(e.h), name: e.name }, geometry });
    }
    out.push({ id: t.id, x: Math.round(tx * 10) / 10, z: Math.round(tz * 10) / 10, h: t.h, yaw: Math.round(yaw * 100) / 100 });
    console.log(`tower ${t.id}: at ${out.at(-1).x}, ${out.at(-1).z}, yaw ${out.at(-1).yaw} deg; ${hits.length} survey record(s) ${t.records === 'drop' ? 'dropped' : `cut to a ${t.podiumH} m podium`}`);
  }
  return out;
}

// Takes out the trees (flat [x, z, size, ...] list) that would grow through a tower's legs.
export function clearTowerFeet(trees, towers) {
  const feet = towers.map((t) => [t.x, t.z, TOWERS.find((d) => d.id === t.id).foot ** 2]);
  let w = 0;
  for (let r = 0; r < trees.length; r += 3) {
    if (feet.some(([x, z, r2]) => (trees[r] - x) ** 2 + (trees[r + 1] - z) ** 2 < r2)) continue;
    trees[w++] = trees[r]; trees[w++] = trees[r + 1]; trees[w++] = trees[r + 2];
  }
  trees.length = w;
}
