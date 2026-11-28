// What a driven car can hit besides buildings and other cars: the street's furniture (lamp posts, signal
// and utility poles, sign posts, vending machines, bus shelters, bollards, planters, benches, bicycles),
// street trees and the guard pipes along the main roads, taken from the street plan (street-furniture.js,
// squares.js) at run time, so it follows wherever the plan puts them. Plus the contact test against
// building footprints (collide.js) that says how deep and which way out, not only "inside or not".
//
// No DOM or scene: the game, the scripted drive (autodrive.js) and the bake all use it.

const CELL = 8;
// kind of plan item -> [radius (m), hard?]. Hard ones stop a car; soft ones only slow it a little.
const KINDS = {
  roadLamp: [0.16, true], roadLampShort: [0.16, true], pathLamp: [0.12, true], pole: [0.16, true],
  upole: [0.2, true], upoleT: [0.2, true], upoleL: [0.2, true], lampColumn: [0.16, true], ginzaLamp: [0.16, true],
  flagpole: [0.1, true], stopSign: [0.05, true], sign: [0.05, true], board: [0.1, true], busStop: [0.08, true],
  vending: [0.55, true], busShelter: [0.7, true, 3],
  bollard: [0.12, false], bicycle: [0.35, false], bench: [0.45, false, 2], planter: [0.5, false],
};

export class Obstacles {
  // plan: planStreet()'s result (may be null); trees: city.trees ([x, z, scale] ...)
  constructor(plan, trees = null) {
    this.grid = new Map();
    this.count = { hard: 0, soft: 0, segments: 0 };
    if (plan)
      for (const [kind, [r, hard, n = 1]] of Object.entries(KINDS)) {
        const placed = plan[kind];
        if (!placed || !placed.items) continue;
        for (const it of placed.items) {
          if (it.hidden) continue;
          // longer things (a shelter, a bench) as a row of circles along their length
          const a = it.yaw || 0, ax = Math.cos(a), az = -Math.sin(a); // (yaw in radians, turning the shape's +z)
          for (let k = 0; k < n; k++) {
            const t = n === 1 ? 0 : (k / (n - 1) - 0.5) * (n === 3 ? 2.4 : 1.2);
            this._add({ x: it.x + ax * t, z: it.z + az * t, y: it.y || 0, r, hard });
          }
          this.count[hard ? 'hard' : 'soft'] += 1;
        }
      }
    if (trees)
      for (let i = 0; i + 2 < trees.length; i += 3) {
        this._add({ x: trees[i], z: trees[i + 1], y: 0, r: 0.22 * Math.max(0.6, Math.min(1.6, trees[i + 2] || 1)), hard: true });
        this.count.hard++;
      }
    // guard pipes: runs of [x, z, nx, nz] along a kerb, as segments
    for (const run of plan?.guard || []) {
      for (let i = 1; i < run.length; i++) {
        const [x0, z0] = run[i - 1], [x1, z1] = run[i];
        this._addSegment({ x0, z0, x1, z1, y: 0, r: 0.05, hard: true, seg: true });
        this.count.segments++;
      }
    }
  }

  _key(i, j) { return i * 65536 + j; }
  _put(i, j, o) {
    const k = this._key(i, j);
    let cell = this.grid.get(k);
    if (!cell) this.grid.set(k, (cell = []));
    cell.push(o);
  }
  _add(o) { this._put(Math.floor(o.x / CELL), Math.floor(o.z / CELL), o); }
  _addSegment(o) {
    for (let i = Math.floor(Math.min(o.x0, o.x1) / CELL); i <= Math.floor(Math.max(o.x0, o.x1) / CELL); i++)
      for (let j = Math.floor(Math.min(o.z0, o.z1) / CELL); j <= Math.floor(Math.max(o.z0, o.z1) / CELL); j++) this._put(i, j, o);
  }

  // Contacts of a circle (x, z, radius r) at height y: calls fn(nx, nz, depth, hard) for each, the normal
  // pointing out of the obstacle towards the circle.
  contacts(x, z, r, y, fn) {
    const i0 = Math.floor((x - r - 1) / CELL), i1 = Math.floor((x + r + 1) / CELL);
    const j0 = Math.floor((z - r - 1) / CELL), j1 = Math.floor((z + r + 1) / CELL);
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) {
        const cell = this.grid.get(this._key(i, j));
        if (!cell) continue;
        for (const o of cell) {
          if (Math.abs(o.y - y) > 2.5) continue; // (on a deck above it, or below)
          let px = o.x, pz = o.z;
          if (o.seg) {
            const dx = o.x1 - o.x0, dz = o.z1 - o.z0, l2 = dx * dx + dz * dz || 1;
            const t = Math.max(0, Math.min(1, ((x - o.x0) * dx + (z - o.z0) * dz) / l2));
            px = o.x0 + dx * t;
            pz = o.z0 + dz * t;
          }
          const dx = x - px, dz = z - pz, d = Math.hypot(dx, dz), min = r + o.r;
          if (d >= min) continue;
          if (d < 1e-6) fn(1, 0, min, o.hard);
          else fn(dx / d, dz / d, min - d, o.hard);
        }
      }
  }
}

// The deepest contact of a circle (x, z, radius r, spanning heights y0..y1) with the building footprints:
// { nx, nz, depth } with the normal pointing out of the building, or null. Works from the polygons' edges,
// so a circle whose centre has gone inside is still pushed out the nearest way.
export function buildingContact(colliders, x, z, r, y0, y1) {
  if (!colliders || !colliders.items) return null;
  let best = null;
  const seen = new Set();
  const C = 40; // collide.js's cell
  for (let i = Math.floor((x - r) / C); i <= Math.floor((x + r) / C); i++)
    for (let j = Math.floor((z - r) / C); j <= Math.floor((z + r) / C); j++) {
      const cell = colliders.grid.get(i * 65536 + j);
      if (!cell) continue;
      for (const idx of cell) {
        if (seen.has(idx)) continue;
        seen.add(idx);
        const it = colliders.items[idx];
        if (y1 <= it.y0 || y0 >= it.y1) continue;
        if (x + r < it.x0 || x - r > it.x1 || z + r < it.z0 || z - r > it.z1) continue;
        // nearest point on any of the outline's edges (outer ring and courtyards)
        let bd = Infinity, bx = 0, bz = 0;
        for (const ring of it.o ? [it.p, ...it.o] : [it.p]) {
          const n = ring.length;
          for (let a = 0, b = n - 2; a < n; b = a, a += 2) {
            const ax = ring[b], az = ring[b + 1], ex = ring[a] - ax, ez = ring[a + 1] - az, l2 = ex * ex + ez * ez || 1;
            const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2));
            const qx = ax + ex * t, qz = az + ez * t, d = (x - qx) ** 2 + (z - qz) ** 2;
            if (d < bd) { bd = d; bx = qx; bz = qz; }
          }
        }
        const d = Math.sqrt(bd), inside = colliders._inside(it, x, z);
        if (!inside && d >= r) continue;
        const depth = inside ? r + d : r - d;
        let nx = x - bx, nz = z - bz;
        const l = Math.hypot(nx, nz) || 1;
        nx /= l;
        nz /= l;
        if (inside) { nx = -nx; nz = -nz; }
        if (!best || depth > best.depth) best = { nx, nz, depth };
      }
    }
  return best;
}
