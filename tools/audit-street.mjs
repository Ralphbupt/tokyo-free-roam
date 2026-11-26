// Checks what stands in the streets against where cars drive, per district:
//   - furniture (posts, poles, signs, vending machines, bus stops, benches...) whose footprint lies in a
//     ground-level carriageway (any vehicle road, service lanes included), on a crossing, or in a junction box
//   - parked cars within 5 m of a junction or a crossing, or overlapping a piece of furniture
//   - runs of neighbouring parked cars of the same type and colour
//   node tools/audit-street.mjs [area ...]          (default: all five)   --list  prints each case
import { readFile } from 'node:fs/promises';
import { planStreet, parkedCars, FOOTPRINT } from '../src/street-furniture.js';
import { planLots } from '../src/street-ground.js';
import { RoadGraph } from '../src/traffic.js';
import { CAR_TYPES } from '../src/cars.js';
import * as THREE from 'three';
import { buildCity } from '../src/city.js';

const areas = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const list = process.argv.includes('--list');
const segDist = (s, x, z) => {
  const dx = s[2] - s[0], dz = s[3] - s[1], l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((x - s[0]) * dx + (z - s[1]) * dz) / l2));
  return Math.hypot(x - s[0] - dx * t, z - s[1] - dz * t);
};
for (const area of areas.length ? areas : ['shibuya', 'shinjuku', 'marunouchi', 'tower', 'asakusa']) {
  const city = JSON.parse(await readFile(`public/cities/${area}.json`, 'utf8'));
  const street = await readFile(`public/cities/${area}.street.json`, 'utf8').then(JSON.parse, () => null);
  // the street lights, as the game makes them (their posts are furniture too)
  const lamps = [];
  {
    const scene = new THREE.Scene();
    await buildCity(city, scene, () => {});
    scene.traverse((o) => { if (o.isPoints) for (const v of o.geometry.attributes.position.array) lamps.push(v); });
  }
  const plan = planStreet(city, { street, lamps });
  const graph = new RoadGraph(city.roads);
  const lots = planLots(city, street, { colliders: plan.colliders });
  const parked = parkedCars(city, graph, plan, lots);
  // carriageway and crossing segments in a grid
  const cell = 30, grid = new Map();
  const put = (s) => {
    for (let i = Math.floor((Math.min(s[0], s[2]) - s[4]) / cell); i <= Math.floor((Math.max(s[0], s[2]) + s[4]) / cell); i++)
      for (let j = Math.floor((Math.min(s[1], s[3]) - s[4]) / cell); j <= Math.floor((Math.max(s[1], s[3]) + s[4]) / cell); j++) {
        const k = i * 65536 + j;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(s);
      }
  };
  for (const r of city.roads) {
    if (r.k === 1) continue;
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      if (r.y && Math.max(r.y[i / 2], r.y[i / 2 + 1]) > 0.3) continue;
      put([r.p[i], r.p[i + 1], r.p[i + 2], r.p[i + 3], r.w / 2, r.k]);
    }
  }
  const near = (x, z) => grid.get(Math.floor(x / cell) * 65536 + Math.floor(z / cell)) || [];
  // junction boxes: each signal/junction cluster, with the half-width of its widest arm
  const boxes = plan.junctions.map((j) => [j.x, j.z, Math.max(...j.arms.map((a) => a.w)) / 2]);
  const inJunction = (x, z, extra = 0) => boxes.some(([jx, jz, r]) => Math.hypot(x - jx, z - jz) < r + extra);
  // ---- furniture
  const bad = {}, cases = [];
  let total = 0;
  for (const [kind, fr] of Object.entries(FOOTPRINT)) {
    for (const it of plan[kind]?.items || []) {
      if (it.hidden) continue;
      total++;
      let why = null;
      for (const s of near(it.x, it.z)) {
        const d = segDist(s, it.x, it.z);
        if (d < s[4] + fr) { why = s[5] === 2 ? 'crossing' : 'carriageway'; break; }
      }
      if (!why && inJunction(it.x, it.z, fr)) why = 'junction';
      if (why) {
        bad[kind] = (bad[kind] || 0) + 1;
        cases.push(`${kind} ${why} at ${it.x.toFixed(1)}, ${it.z.toFixed(1)}`);
      }
    }
  }
  // ---- parked cars
  const posts = [];
  for (const kind of Object.keys(FOOTPRINT)) for (const it of plan[kind]?.items || []) if (!it.hidden) posts.push([it.x, it.z, FOOTPRINT[kind]]);
  const pgrid = new Map();
  for (const p of posts) {
    const k = Math.floor(p[0] / 10) * 65536 + Math.floor(p[1] / 10);
    if (!pgrid.has(k)) pgrid.set(k, []);
    pgrid.get(k).push(p);
  }
  let nearJ = 0, nearX = 0, overlap = 0, same3 = 0, same2 = 0;
  const crossSegs = [];
  for (const r of city.roads) if (r.k === 2) for (let i = 0; i + 3 < r.p.length; i += 2) crossSegs.push([r.p[i], r.p[i + 1], r.p[i + 2], r.p[i + 3], r.w / 2]);
  const cgrid = new Map();
  for (const s of crossSegs) {
    const k = Math.floor((s[0] + s[2]) / 2 / 40) * 65536 + Math.floor((s[1] + s[3]) / 2 / 40);
    if (!cgrid.has(k)) cgrid.set(k, []);
    cgrid.get(k).push(s);
  }
  const lotSet = new Set(lots.cars);
  parked.forEach((c, n) => {
    const half = (CAR_TYPES[c.type]?.len || 4.6) / 2, hw = (CAR_TYPES[c.type]?.w || 1.9) / 2;
    if (!lotSet.has(c) && inJunction(c.x, c.z, 5 + half)) { nearJ++; if (list) cases.push(`car near junction at ${c.x.toFixed(1)}, ${c.z.toFixed(1)}`); }
    let cx = lotSet.has(c); // (a car park's cars are off the street: only furniture is checked for them)
    for (let a = -1; a <= 1 && !cx; a++)
      for (let b = -1; b <= 1 && !cx; b++)
        for (const s of cgrid.get((Math.floor(c.x / 40) + a) * 65536 + Math.floor(c.z / 40) + b) || []) if (segDist(s, c.x, c.z) < s[4] + 5 + half) { cx = true; break; }
    if (cx && !lotSet.has(c)) { nearX++; if (list) cases.push(`car near crossing at ${c.x.toFixed(1)}, ${c.z.toFixed(1)}`); }
    const sn = Math.sin(c.h), cs = Math.cos(c.h);
    let ov = false;
    for (let a = -1; a <= 1 && !ov; a++)
      for (let b = -1; b <= 1 && !ov; b++)
        for (const [px, pz, r] of pgrid.get((Math.floor(c.x / 10) + a) * 65536 + Math.floor(c.z / 10) + b) || []) {
          const dx = px - c.x, dz = pz - c.z, along = dx * sn - dz * cs, side = dx * cs + dz * sn;
          if (Math.abs(along) < half + r && Math.abs(side) < hw + r) { ov = true; break; }
        }
    if (ov) { overlap++; if (list) cases.push(`car on furniture at ${c.x.toFixed(1)}, ${c.z.toFixed(1)}`); }
    const p = parked[n - 1], q = parked[n - 2];
    const same = (u, v) => u && v && u.type === v.type && u.tint.join() === v.tint.join() && Math.hypot(u.x - v.x, u.z - v.z) < 9;
    if (same(c, p)) { same2++; if (same(p, q)) same3++; }
  });
  const kerbN = parked.filter((c) => !lotSet.has(c)).length;
  console.log(`${area}: furniture ${total}, in a carriageway/crossing/junction ${cases.filter((s) => !s.startsWith('car')).length}`, bad,
    `| parked ${parked.length} (${kerbN} at the kerb): within 5 m of a junction ${nearJ}, of a crossing ${nearX}, on furniture ${overlap}, same as neighbour ${same2} (3 in a row ${same3})`);
  if (list) for (const s of cases) console.log('   ', s);
}
