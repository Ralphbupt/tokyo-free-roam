// The big paved places the film looks at, dressed: Tokyo Station's Marunouchi square (granite plaza framed by
// zelkova rows, lawns and low water basins, bollards, benches, lamp columns, the two traffic plazas with a
// taxi rank and buses at their shelters, canopies and flag poles at the station front), the plazas round
// the towers of west Shinjuku and Marunouchi, the OSM plazas (Hachiko square...), and Ginza's Chuo-dori
// (close-set lamp columns, planters, the light of the shop windows on the pavement).
//
// Deterministic, from the city file and <area>.street.json, so the game, the Blender export and the bake
// agree. planSquares() returns what to place; src/street-furniture.js draws the pieces (kinds in SQUARE_KINDS),
// the trees join city.trees (zelkova), the cars join the parked cars (planLots in street-ground.js).
//
// How open places are found: a 2 m grid of the district marks buildings, carriageways, rails, parks and
// water. Free cells of a zone (an OSM plaza, a hand-drawn square, or open ground within 70 m of a tower of
// 100 m or more) are dressed by their distance to the nearest edge: trees in rows 3.5 to 14 m in from it
// (the middle stays open, as a square should), planters and benches between them, lamp columns, and
// bollards wherever the place meets a carriageway (not at the crossings).

import { DRIVE_SIDE } from './handedness.js';
import { paintFor } from './cars.js';
import { pauses, whole } from './steps.js';

export const SQUARE_KINDS = ['bollard', 'bench', 'planter', 'lampColumn', 'ginzaLamp', 'pool', 'flagpole', 'canopy'];
const CELL = 2;
const hash2 = (x, z, k = 0) => {
  let h = (Math.imul(Math.round(x * 10) | 0, 73856093) ^ Math.imul(Math.round(z * 10) | 0, 19349663) ^ Math.imul(k + 1, 83492791)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
function inRing(x, z, p) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
const ringArea = (p) => {
  let s = 0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) s += p[j] * p[i + 1] - p[i] * p[j + 1];
  return Math.abs(s / 2);
};

// Hand-made designs (metres in the city's frame), for places whose real layout the map does not hold.
// Tokyo Station, Marunouchi side: the central plaza between the two traffic plazas lies on the axis of
// Gyoko-dori (z about -232); the station's west front runs along x about 160.
const STATION = {
  marunouchi: {
    square: [40, -330, 165, -330, 165, -60, 40, -60],
    axisZ: -232, plaza: { x0: 62, x1: 150, z0: -266, z1: -198 },
    // zelkova rows framing the central plaza, north and south (x from, x to, z)
    rows: [[92, 150, -262], [96, 150, -254], [92, 150, -202], [96, 150, -210]],
    // the long low water basins either side of the open middle (centre x, z, length, width)
    pools: [[112, -245, 34, 3.2], [112, -219, 34, 3.2]],
    // entrances on the station's front: canopies (z), flag poles in a row before the central one
    entrances: [-297, -232, -152], flags: { x: 140, z: [-246, -240, -224, -218] },
    // the traffic plazas: taxis queue on the north one, buses stand at shelters on the south one
    taxi: { x0: 92, x1: 170, z0: -340, z1: -262 }, bus: { x0: 85, x1: 150, z0: -190, z1: -132 },
  },
};
// small places set by hand: Hachiko square, between the Scramble and the station (trees in raised planters,
// benches round them; no statue)
const PLACES = {
  shibuya: { trees: [[-32, 766], [-20, 773], [-8, 765], [-26, 781], [-2, 778]], planters: [[-14, 783, 0.5], [-38, 778, -0.5], [4, 768, 1.1]], benches: [[-30, 770, 0], [-20, 769, Math.PI], [-8, 769, Math.PI / 2]] },
};
// streets dressed as Ginza's Chuo-dori: close-set lamp columns, planters, shop light on the pavement
const GINZA = { marunouchi: { road: /^中央通り$/, from: [528, 361], to: [-320, 1407], margin: 60 } };

const cache = new WeakMap();
export function planSquares(city, street, colliders) {
  return whole(planSquaresSteps(city, street, colliders));
}
// The same in steps (a generator: each yield is a pause in the work, every few ms), for a district built
// between frames (src/district.js, through street-furniture.js planStreetSteps).
export function* planSquaresSteps(city, street, colliders) {
  if (cache.has(city)) return cache.get(city);
  const key = city.meta.key;
  const out = { items: [], trees: [], cars: [], lights: [], stats: {} };
  const due = pauses();
  const add = (kind, x, y, z, yaw, opts = {}) => out.items.push({ kind, x, y, z, yaw, ...opts });
  const b = city.meta.bounds, W = Math.ceil((b.x1 - b.x0) / CELL) + 1, H = Math.ceil((b.z1 - b.z0) / CELL) + 1;
  const ix = (x) => Math.floor((x - b.x0) / CELL), iz = (z) => Math.floor((z - b.z0) / CELL);
  const cx = (i) => b.x0 + (i + 0.5) * CELL, cz = (j) => b.z0 + (j + 0.5) * CELL;
  // 0 free, 1 building, 2 carriageway or crossing, 3 park or water, 4 rails
  const occ = new Uint8Array(W * H);
  const fillRing = (p, v, holes = null) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < p.length; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]); }
    for (let i = Math.max(0, ix(x0)); i <= Math.min(W - 1, ix(x1)); i++)
      for (let j = Math.max(0, iz(z0)); j <= Math.min(H - 1, iz(z1)); j++) {
        const x = cx(i), z = cz(j);
        if (!inRing(x, z, p) || holes?.some((h) => inRing(x, z, h))) continue;
        if (occ[j * W + i] === 0 || v === 1) occ[j * W + i] = v;
      }
  };
  // (the same as fillRing, with a pause between columns: a river or a park can span the whole district)
  const fillRingSteps = function* (p, v, holes = null) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < p.length; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]); }
    for (let i = Math.max(0, ix(x0)); i <= Math.min(W - 1, ix(x1)); i++) {
      for (let j = Math.max(0, iz(z0)); j <= Math.min(H - 1, iz(z1)); j++) {
        const x = cx(i), z = cz(j);
        if (!inRing(x, z, p) || holes?.some((h) => inRing(x, z, h))) continue;
        if (occ[j * W + i] === 0 || v === 1) occ[j * W + i] = v;
      }
      if (due()) yield 'squares: areas';
    }
  };
  for (const a of city.areas) if (a.k !== 'plaza' && a.k !== 'pier') yield* fillRingSteps(a.p, 3, a.o);
  yield 'squares: areas';
  const capsule = (ax, az, bx, bz, r, v) => {
    for (let i = Math.max(0, ix(Math.min(ax, bx) - r)); i <= Math.min(W - 1, ix(Math.max(ax, bx) + r)); i++)
      for (let j = Math.max(0, iz(Math.min(az, bz) - r)); j <= Math.min(H - 1, iz(Math.max(az, bz) + r)); j++) {
        const x = cx(i), z = cz(j), dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
        if (Math.hypot(x - ax - dx * t, z - az - dz * t) < r) occ[j * W + i] = Math.max(occ[j * W + i] === 1 ? 1 : 0, v);
      }
  };
  for (const r of city.roads) {
    if (due()) yield 'squares: roads';
    if (r.k === 1) continue;
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      if (r.y && Math.max(r.y[i / 2], r.y[i / 2 + 1]) > 0.3) continue;
      capsule(r.p[i], r.p[i + 1], r.p[i + 2], r.p[i + 3], r.w / 2 + 0.3, 2);
    }
  }
  for (const t of city.rails?.t || []) for (let i = 0; i + 3 < t.p.length; i += 2) {
    if (due()) yield 'squares: rails';
    capsule(t.p[i], t.p[i + 1], t.p[i + 2], t.p[i + 3], 3.5, 4);
  }
  yield 'squares: rails';
  for (const bl of city.buildings) {
    if (due()) yield 'squares: buildings';
    if (!(bl.m > 3)) fillRing(bl.p, 1, bl.o);
  }
  yield 'squares: buildings';

  // the zones to dress
  const zone = new Int32Array(W * H).fill(-1);
  const zones = [];
  const mark = function* (test, z, ring = null) {
    let i0 = 0, i1 = W - 1, j0 = 0, j1 = H - 1;
    if (ring) {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let i = 0; i < ring.length; i += 2) { x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]); z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]); }
      i0 = Math.max(0, ix(x0)); i1 = Math.min(W - 1, ix(x1)); j0 = Math.max(0, iz(z0)); j1 = Math.min(H - 1, iz(z1));
    }
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) if (occ[j * W + i] === 0 && zone[j * W + i] < 0 && test(cx(i), cz(j))) zone[j * W + i] = z;
      if (due()) yield 'squares: zones';
    }
  };
  const st = STATION[key];
  if (st) { zones.push({ kind: 'station' }); yield* mark((x, z) => inRing(x, z, st.square), zones.length - 1, st.square); }
  for (const a of city.areas) {
    if (a.k !== 'plaza' || ringArea(a.p) < 600) continue;
    zones.push({ kind: 'plaza' });
    yield* mark((x, z) => inRing(x, z, a.p), zones.length - 1, a.p);
  }
  {
    // open ground round the towers
    const towers = city.buildings.filter((bl) => bl.h >= 100);
    const near = new Map();
    for (const t of towers) {
      let x = 0, z = 0;
      for (let i = 0; i < t.p.length; i += 2) { x += t.p[i]; z += t.p[i + 1]; }
      x /= t.p.length / 2; z /= t.p.length / 2;
      const k = Math.floor(x / 100) * 65536 + Math.floor(z / 100);
      if (!near.has(k)) near.set(k, []);
      near.get(k).push([x, z, t]);
    }
    zones.push({ kind: 'towers' });
    const zt = zones.length - 1;
    yield* mark((x, z) => {
      for (let a = -1; a <= 1; a++)
        for (let c = -1; c <= 1; c++)
          for (const [tx, tz] of near.get((Math.floor(x / 100) + a) * 65536 + Math.floor(z / 100) + c) || []) if (Math.hypot(tx - x, tz - z) < 95) return true;
      return false;
    }, zt);
  }

  yield 'squares: zones';
  // distance (m) from each free cell to the nearest non-free one (two-pass chamfer)
  const dist = new Float32Array(W * H);
  for (let k = 0; k < W * H; k++) {
    dist[k] = occ[k] ? 0 : 1e6;
    if (k % W === 0 && due()) yield 'squares: chamfer';
  }
  const D1 = CELL, D2 = CELL * Math.SQRT2;
  for (let j = 0; j < H; j++) {
    if (due()) yield 'squares: chamfer';
    for (let i = 0; i < W; i++) {
      const k = j * W + i;
      if (!dist[k]) continue;
      let d = dist[k];
      if (i > 0) d = Math.min(d, dist[k - 1] + D1);
      if (j > 0) d = Math.min(d, dist[k - W] + D1);
      if (i > 0 && j > 0) d = Math.min(d, dist[k - W - 1] + D2);
      if (i < W - 1 && j > 0) d = Math.min(d, dist[k - W + 1] + D2);
      dist[k] = d;
    }
  }
  yield 'squares: chamfer';
  for (let j = H - 1; j >= 0; j--) {
    if (due()) yield 'squares: chamfer';
    for (let i = W - 1; i >= 0; i--) {
      const k = j * W + i;
      if (!dist[k]) continue;
      let d = dist[k];
      if (i < W - 1) d = Math.min(d, dist[k + 1] + D1);
      if (j < H - 1) d = Math.min(d, dist[k + W] + D1);
      if (i < W - 1 && j < H - 1) d = Math.min(d, dist[k + W + 1] + D2);
      if (i > 0 && j < H - 1) d = Math.min(d, dist[k + W - 1] + D2);
      dist[k] = d;
    }
  }
  const at = (x, z) => {
    const i = ix(x), j = iz(z);
    if (i < 0 || j < 0 || i >= W || j >= H) return { occ: 1, d: 0, zone: -1 };
    const k = j * W + i;
    return { occ: occ[k], d: dist[k] + CELL * 0.5, zone: zone[k] };
  };
  // low camera paths of the film: keep a clear foreground (as street-furniture.js does)
  const clear = [];
  for (let i = 0; i + 2 < (street?.clear || []).length; i += 3) clear.push(street.clear[i], street.clear[i + 2]);
  const nearCamera = (x, z, r = 4) => {
    for (let i = 0; i < clear.length; i += 2) if ((clear[i] - x) ** 2 + (clear[i + 1] - z) ** 2 < r * r) return true;
    return false;
  };
  const placed = new Map(); // a coarse grid of what stands where
  const pk = (x, z) => Math.floor(x / 4) * 65536 + Math.floor(z / 4);
  const free = (x, z, r) => {
    for (let a = -1; a <= 1; a++)
      for (let c = -1; c <= 1; c++)
        for (const [px, pz, pr] of placed.get((Math.floor(x / 4) + a) * 65536 + Math.floor(z / 4) + c) || []) if (Math.hypot(px - x, pz - z) < r + pr) return false;
    return !nearCamera(x, z);
  };
  const take = (x, z, r) => {
    const k = pk(x, z);
    if (!placed.has(k)) placed.set(k, []);
    placed.get(k).push([x, z, r]);
  };
  const solid = (x, z, r) => colliders.hit(x, z, 0.1, 3, r);

  // ---- Tokyo Station: the hand-made parts first
  if (st) {
    const P = st.plaza;
    for (const [x0, x1, z] of st.rows)
      for (let x = x0; x <= x1; x += 8.5) {
        const a = at(x, z);
        if (a.occ || solid(x, z, 1) || !free(x, z, 2)) continue;
        out.trees.push(x, z, 1.12 + hash2(x, z) * 0.12);
        take(x, z, 2);
        // a bench between this tree and the next, facing the plaza
        const bx = x + 4.25, f = z < st.axisZ ? 1 : -1;
        if (bx < x1 && !at(bx, z).occ && free(bx, z, 1)) { add('bench', bx, 0, z, Math.atan2(0, f)); take(bx, z, 1); }
      }
    for (const [x, z, L, Wd] of st.pools) {
      if (at(x, z).occ === 1) continue;
      add('pool', x, 0, z, 0, { scale: [L, 1, Wd] });
      take(x, z, Wd);
    }
    // lamp columns down both long sides of the central plaza, and bollards across its open ends
    for (let x = P.x0 + 4; x <= P.x1 - 4; x += 14)
      for (const z of [P.z0 + 3, P.z1 - 3]) if (!at(x, z).occ && free(x, z, 0.8)) { add('lampColumn', x, 0, z, 0); take(x, z, 0.8); out.lights.push(x, z, 6, 0.95, 0.85, 0.66); }
    // the station front: entrance canopies against the wall, flag poles before the central entrance
    for (const z of st.entrances) {
      let wx = null;
      for (let x = 120; x < 200; x += 0.5) if (colliders.hitPoint(x, z, 1, 3)) { wx = x; break; }
      if (wx === null) continue;
      add('canopy', wx - 3.2, 0, z, -Math.PI / 2, { scale: [12, 1, 6] });
      take(wx - 3, z, 5);
      out.lights.push(wx - 3, z, 3.5, 0.8, 0.72, 0.55);
    }
    // the red-brick front floodlit at night: warm light thrown up the wall from the pavement before it
    for (let z = -335; z <= -60; z += 11) {
      let wx = null;
      for (let x = 110; x < 200; x += 0.5) if (colliders.hitPoint(x, z, 1, 3)) { wx = x; break; }
      if (wx !== null && wx > 140) out.lights.push(wx - 2.5, z, 9, 0.95, 0.66, 0.4);
    }
    for (const z of st.flags.z) if (!at(st.flags.x, z).occ) { add('flagpole', st.flags.x, 0, z, -Math.PI / 2); take(st.flags.x, z, 0.5); }
    // the traffic plazas: vehicles stand at the kerb on the keep-left side of the one-way loops
    const inBox = (x, z, q) => x > q.x0 && x < q.x1 && z > q.z0 && z < q.z1;
    const dark = [[0.06, 0.06, 0.07], [0.1, 0.11, 0.15], [0.08, 0.09, 0.08], [0.14, 0.12, 0.1], [0.05, 0.06, 0.09]];
    let busN = 0;
    for (const r of city.roads) {
      if (r.k !== 0 || r.c !== 3 || !r.o) continue;
      const kindOf = (x, z) => (inBox(x, z, st.taxi) ? 'taxi' : inBox(x, z, st.bus) ? 'bus' : null);
      let carry = 4;
      for (let i = 0; i + 3 < r.p.length; i += 2) {
        const x0 = r.p[i], z0 = r.p[i + 1], x1 = r.p[i + 2], z1 = r.p[i + 3], L = Math.hypot(x1 - x0, z1 - z0);
        if (L < 0.01) continue;
        const dx = (x1 - x0) / L, dz = (z1 - z0) / L, kx = -dz * DRIVE_SIDE, kz = dx * DRIVE_SIDE;
        while (carry < L) {
          const x = x0 + dx * carry, z = z0 + dz * carry, k = kindOf(x, z);
          const step = k === 'bus' ? 15 : 5.4;
          if (k) {
            const lat = r.w / 2 - (k === 'bus' ? 1.45 : 1.05);
            const px = x + kx * lat, pz = z + kz * lat;
            if (free(px, pz, k === 'bus' ? 2.5 : 1.6)) {
              if (k === 'taxi') out.cars.push({ x: px, y: 0, z: pz, h: Math.atan2(dx, -dz), type: 'sedan', tint: dark[Math.floor(hash2(px, pz, 3) * dark.length)], dark: true });
              else {
                out.cars.push({ x: px, y: 0, z: pz, h: Math.atan2(dx, -dz), type: 'bus', tint: [1, 1, 1], dark: true });
                // its shelter on the kerb beside it, facing the bus
                const sx = x + kx * (r.w / 2 + 1.2), sz = z + kz * (r.w / 2 + 1.2);
                if (!solid(sx, sz, 0.5)) add('busShelter', sx, 0, sz, Math.atan2(-kx, -kz));
                busN++;
              }
              take(px, pz, k === 'bus' ? 6 : 2.4);
            }
          }
          carry += step;
        }
        carry -= L;
      }
    }
    out.stats.busBays = busN;
  }

  const pl = PLACES[key];
  if (pl) {
    for (const [x, z] of pl.trees) if (!at(x, z).occ && !solid(x, z, 1.5) && free(x, z, 1.5)) { out.trees.push(x, z, 1.08); add('planter', x, 0, z, 0, { scale: [1.6, 0.8, 3.2] }); take(x, z, 2.2); }
    for (const [x, z, yaw] of pl.planters) if (!at(x, z).occ && free(x, z, 1.2)) { add('planter', x, 0, z, yaw); take(x, z, 1.2); }
    for (const [x, z, yaw] of pl.benches) if (!at(x, z).occ && free(x, z, 1)) { add('bench', x, 0, z, yaw); take(x, z, 1); }
  }

  yield 'squares: station';
  // ---- every zone: rows of trees round the edges, planters, benches and lamp columns between them
  const counts = { trees: 0, planters: 0, benches: 0, lamps: 0, bollards: 0 };
  for (let j = 0; j < H; j += 1) {
    if (due()) yield 'squares: dressing';
    for (let i = 0; i < W; i += 1) {
      const k = j * W + i, z0 = zone[k];
      if (z0 < 0 || occ[k] || zones[z0].kind === 'station') continue; // (the station square has its own design, above: open in the middle)
      const x = cx(i), z = cz(j), d = dist[k] + CELL * 0.5, zk = zones[z0].kind;
      // lattices: trees every 9 m, the rest on the half-points between them
      const gi = Math.round(x / 9), gj = Math.round(z / 9);
      const onTree = Math.abs(x - gi * 9) < CELL / 2 && Math.abs(z - gj * 9) < CELL / 2;
      const onHalf = Math.abs(x - (gi * 9 + 4.5)) < CELL / 2 && Math.abs(z - gj * 9) < CELL / 2;
      const h = hash2(gi, gj, z0);
      if (onTree && d >= 3.5 && d <= (zk === 'towers' ? 10 : 14) && h < (zk === 'towers' ? 0.55 : 0.85) && !solid(x, z, 2.5) && free(x, z, 2.5)) {
        out.trees.push(x, z, 0.95 + h * 0.25);
        take(x, z, 2.5);
        counts.trees++;
      } else if (onHalf && d >= 2.5 && d <= 14 && !solid(x, z, 1.2) && free(x, z, 1.2)) {
        const r = hash2(gi, gj, 9 + z0), yaw = Math.round(hash2(gi, gj, 2) * 4) * (Math.PI / 2);
        if (r < 0.3) { add('planter', x, 0, z, yaw); take(x, z, 1.4); counts.planters++; }
        else if (r < 0.55) { add('bench', x, 0, z, yaw); take(x, z, 1.1); counts.benches++; }
        else if (r < 0.72 && Math.abs(gi + gj) % 2 === 0) { add('lampColumn', x, 0, z, 0); take(x, z, 0.8); out.lights.push(x, z, 6, 0.95, 0.85, 0.66); counts.lamps++; }
      }
    }
  }
  yield 'squares: dressing';
  // bollards where a zone meets a carriageway, a pace apart, leaving the crossings open
  // (within 6 m of a crossing's point: those in the 6 m squares round the point's, tested as before)
  const crossings = new Map(), ck = (x, z) => Math.floor(x / 6) * 65536 + Math.floor(z / 6);
  for (const r of city.roads) if (r.k === 2) for (let i = 0; i < r.p.length; i += 2) {
    const k = ck(r.p[i], r.p[i + 1]);
    if (!crossings.has(k)) crossings.set(k, []);
    crossings.get(k).push(r.p[i], r.p[i + 1]);
  }
  const nearCrossing = (x, z) => {
    const gx = Math.floor(x / 6), gz = Math.floor(z / 6);
    for (let a = -1; a <= 1; a++)
      for (let c = -1; c <= 1; c++) {
        const l = crossings.get((gx + a) * 65536 + gz + c);
        if (l) for (let i = 0; i < l.length; i += 2) if ((l[i] - x) ** 2 + (l[i + 1] - z) ** 2 < 36) return true;
      }
    return false;
  };
  for (const r of city.roads) {
    if (due()) yield 'squares: bollards';
    if (r.k !== 0 || r.y) continue;
    for (const side of [1, -1]) {
      let carry = 0.8;
      for (let i = 0; i + 3 < r.p.length; i += 2) {
        const x0 = r.p[i], z0 = r.p[i + 1], x1 = r.p[i + 2], z1 = r.p[i + 3], L = Math.hypot(x1 - x0, z1 - z0);
        if (L < 0.01) continue;
        const dx = (x1 - x0) / L, dz = (z1 - z0) / L, nx = -dz * side, nz = dx * side;
        while (carry < L) {
          const px = x0 + dx * carry + nx * (r.w / 2 + 0.8), pz = z0 + dz * carry + nz * (r.w / 2 + 0.8);
          carry += 1.8;
          const a = at(px, pz);
          if (a.zone < 0 || a.occ || zones[a.zone].kind === 'towers') continue; // (round the towers the pavements stay open)
          if (nearCrossing(px, pz) || !free(px, pz, 0.3) || solid(px, pz, 0.2)) continue;
          add('bollard', px, 0, pz, 0);
          take(px, pz, 0.3);
          counts.bollards++;
        }
        carry -= L;
      }
    }
  }

  yield 'squares: bollards';
  // ---- Ginza: Chuo-dori's close-set lamp columns and planters, and its shop windows' light on the pavement
  const gz = GINZA[key];
  if (gz) {
    const [ax, az] = gz.from, [bx, bz] = gz.to, ux = bx - ax, uz = bz - az, ul = Math.hypot(ux, uz);
    const within = (x, z) => {
      const t = ((x - ax) * ux + (z - az) * uz) / (ul * ul);
      return t > -0.02 && t < 1.02 && Math.abs((x - ax) * uz - (z - az) * ux) / ul < gz.margin;
    };
    let lamps = 0, planters = 0, pools = 0;
    for (const r of city.roads) {
      if (due()) yield 'squares: ginza';
      if (r.k !== 0 || !gz.road.test(r.n || '')) continue;
      for (const side of [1, -1]) {
        let carry = 6;
        for (let i = 0; i + 3 < r.p.length; i += 2) {
          const x0 = r.p[i], z0 = r.p[i + 1], x1 = r.p[i + 2], z1 = r.p[i + 3], L = Math.hypot(x1 - x0, z1 - z0);
          if (L < 0.01) continue;
          const dx = (x1 - x0) / L, dz = (z1 - z0) / L, nx = -dz * side, nz = dx * side;
          while (carry < L) {
            const cx0 = x0 + dx * carry, cz0 = z0 + dz * carry;
            carry += 7;
            if (!within(cx0, cz0)) continue;
            // only the outer side of a divided street: its other half lies within a few metres on the inner side
            const inner = at(cx0 + nx * (r.w / 2 + 2.5), cz0 + nz * (r.w / 2 + 2.5));
            if (inner.occ === 2) continue;
            const n = Math.round(carry / 7);
            const px = cx0 + nx * (r.w / 2 + 0.75), pz = cz0 + nz * (r.w / 2 + 0.75);
            const a = at(px, pz);
            if (a.occ === 1 || a.occ === 4 || nearCrossing(px, pz)) continue;
            if (n % 2 === 0) {
              if (!solid(px, pz, 0.3) && free(px, pz, 0.6)) { add('ginzaLamp', px, 0, pz, Math.atan2(-nx, -nz)); take(px, pz, 0.6); out.lights.push(px - nx * 0.6, pz - nz * 0.6, 5.5, 1.35, 1.08, 0.72); lamps++; }
            } else if (!solid(px, pz, 1.2) && free(px, pz, 1.1)) { add('planter', px, 0, pz, Math.atan2(dx, dz)); take(px, pz, 1.1); planters++; }
            // the shop fronts' light falling across the pavement (in from the kerb)
            const sx = cx0 + nx * (r.w / 2 + 4.5), sz = cz0 + nz * (r.w / 2 + 4.5);
            out.lights.push(sx, sz, 3.4, 0.85, 0.68, 0.46);
            if (n % 2) out.lights.push(cx0 + nx * (r.w / 2 + 8), cz0 + nz * (r.w / 2 + 8), 4, 0.5, 0.4, 0.28); // the shop windows themselves
            pools++;
          }
          carry -= L;
        }
      }
    }
    out.stats.ginza = { lamps, planters, pools };
  }
  out.stats = { ...out.stats, ...counts, zones: zones.length, items: out.items.length, cars: out.cars.length, treesAdded: out.trees.length / 3 };
  cache.set(city, out);
  return out;
}
