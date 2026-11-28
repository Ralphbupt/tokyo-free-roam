// Checks which side of the road cars keep to, from the road graph itself (no browser needed).
//
//   node tools/check-keep-left.mjs [count]
//
// For two-way edges, every lane a moving car can take must lie on the LEFT of the centre line, and every
// kerbside parked car on the left of its own heading (Japan keeps left, see src/handedness.js). For one-way
// edges the lanes must stay centred on the moving carriageway (the road less any parking strip; the centre
// line and that middle come from src/road-layout.js, which moves them off the road's axis when only one kerb
// has parking). Prints a few sample edges and the totals; exits with 1 on a failure.
import { readFile } from 'node:fs/promises';
import { RoadGraph } from '../src/traffic.js';
import { parkCars } from '../src/cars.js';
import { AREA } from './area.mjs';

const city = JSON.parse(await readFile(new URL(`../${AREA.cityFile}`, import.meta.url), 'utf8'));
const g = new RoadGraph(city.roads);
const show = Number(process.argv[2] || 6);
const p = { x: 0, y: 0, z: 0, h: 0 }, c = { x: 0, y: 0, z: 0, h: 0 };

// Signed distance of p to the right of the heading at centre-line point c (heading 0 = north, -z; clockwise).
// Right of heading h is (cos h, sin h) in x, z.
const rightOf = (pt, at) => (pt.x - at.x) * Math.cos(at.h) + (pt.z - at.z) * Math.sin(at.h);

let twoWay = 0, left = 0, wrong = 0, oneWay = 0, centred = 0, offCentre = 0, shown = 0;
for (const e of g.edges) {
  for (const de of [e.fwd, e.rev]) {
    if (!de) continue;
    const s = e.len / 2;
    g.pose(de, s, 0, c);
    const sides = [];
    for (let lane = 0; lane < g.laneCount(e); lane++) {
      g.pose(de, s, g.laneOffset(e, lane, de.forward), p);
      // measured from the centre line (or the middle of a one-way street's lanes), right of this heading
      sides.push(rightOf(p, c) - (de.forward ? e.layout.centre : -e.layout.centre));
    }
    if (e.oneway) {
      oneWay++;
      const mean = sides.reduce((a, b) => a + b, 0) / sides.length;
      if (Math.abs(mean) < 1e-3) centred++;
      else offCentre++;
    } else {
      twoWay++;
      if (sides.every((d) => d < 0)) left++;
      else wrong++;
      if (shown < show && de === e.fwd) {
        shown++;
        g.pose(e.rev, e.len / 2, g.laneOffset(e, 0, false), p);
        const revSide = rightOf(p, g.pose(e.rev, e.len / 2, 0, { ...c })) + e.layout.centre;
        console.log(`edge ${e.id} (${e.name || 'unnamed'}, w ${e.w} m, ${e.lanes} lanes) at x ${c.x.toFixed(0)} z ${c.z.toFixed(0)}, heading ${(c.h * 180 / Math.PI).toFixed(0)} deg: ` +
          `forward lanes ${sides.map((d) => d.toFixed(2)).join(', ')} m right of the centre line; reverse lane 0 ${revSide.toFixed(2)} m`);
      }
    }
  }
}

// Parked cars: on a two-way street each must sit on the left of its own heading.
let parkedTwo = 0, parkedLeft = 0, elsewhere = 0;
const parked = parkCars(g);
const byEdge = new Map();
for (const e of g.edges) if (e.cls !== 0 && !e.elevated && e.len >= 34) byEdge.set(e.id, e);
// Re-derive each parked car's side from the nearest centre-line point of any street that has parking, and
// count it only when that street is two-way.
for (const car of parked) {
  let best = null, bestD = Infinity, otherD = Infinity; // otherD: the nearest *other* street
  for (const e of byEdge.values()) {
    const pt = e.pts;
    let edgeD = Infinity, edgeBest = null;
    for (let i = 0; i + 3 < pt.length; i += 3) {
      const ax = pt[i], az = pt[i + 1], bx = pt[i + 3], bz = pt[i + 4];
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((car.x - ax) * dx + (car.z - az) * dz) / l2));
      const d = Math.hypot(car.x - ax - dx * t, car.z - az - dz * t);
      if (d < edgeD) edgeD = d, edgeBest = { x: ax + dx * t, z: az + dz * t, h: car.h, w: e.w, e, along: Math.abs(dx * Math.sin(car.h) - dz * Math.cos(car.h)) / Math.sqrt(l2) };
    }
    if (edgeD < bestD) otherD = bestD, bestD = edgeD, best = edgeBest;
    else if (edgeD < otherD) otherD = edgeD;
  }
  // only cars at that street's kerb line (w / 2 - 1.12, as parkCars puts them); a car much nearer the
  // middle belongs to another street that runs into or across this one
  if (!best || best.e.oneway) continue;
  // (also skipped: two streets whose centre lines run within a metre or two of each other, as OSM has in places)
  if (Math.abs(bestD - (best.w / 2 - 1.12)) > 0.3 || best.along < 0.9 || otherD - bestD < 2) { elsewhere++; continue; }
  parkedTwo++;
  if (rightOf(car, best) < 0) parkedLeft++;
  else if (process.env.DEBUG) console.log('parked on the right?', car.x.toFixed(1), car.z.toFixed(1), best.e.id, bestD.toFixed(2));
}

console.log(`two-way directed edges: ${twoWay}, all lanes on the left: ${left}, not: ${wrong}`);
console.log(`one-way edges: ${oneWay}, lanes centred: ${centred}, not: ${offCentre}`);
console.log(`parked cars at the kerb of two-way streets: ${parkedTwo}, on the left of their heading: ${parkedLeft}` +
  ` (${elsewhere} skipped: nearest two-way centre line is not at kerb distance or not parallel, or another street overlaps)`);
process.exitCode = wrong || offCentre || parkedLeft !== parkedTwo ? 1 : 0;
