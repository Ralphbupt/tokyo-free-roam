// Checks that cars fit on their streets, from the road graph itself (no browser needed).
//
//   AREA=asakusa node tools/check-lanes.mjs
//
// On every edge of the road graph, with every car taken as CAR_W wide:
//   - on a two-way street, no lane of one direction comes within a car's width of a lane of the other
//     (opposing cars would pass through each other);
//   - lanes going the same way are at least a car's width apart;
//   - every lane, car and all, lies inside the road;
//   - no parked car (exactly where parkCars puts them: its calls to graph.pose are recorded) comes within a
//     car's width of any moving lane, in either direction, and every parked car lies inside the road.
// Prints the narrowest margins found and how the streets were laid out; exits with 1 on a failure.
import { readFile } from 'node:fs/promises';
import { RoadGraph } from '../src/traffic.js';
import { parkCars } from '../src/cars.js';
import { CENTRE } from '../src/road-layout.js';
import { AREA } from './area.mjs';

const CAR_W = 1.8;
const EPS = 1e-6;
const city = JSON.parse(await readFile(new URL(`../${AREA.cityFile}`, import.meta.url), 'utf8'));
const g = new RoadGraph(city.roads);

// every moving lane's centre, as offsets to the right of the edge's drawing direction
const lanesOf = (e) => {
  const out = [];
  for (const forward of e.oneway ? [true] : [true, false])
    for (let lane = 0; lane < g.laneCount(e); lane++) {
      const off = g.laneOffset(e, lane, forward);
      out.push({ forward, lane, x: forward ? off : -off });
    }
  return out;
};

let twoWay = 0, oneWay = 0, fails = 0;
let minOpposing = Infinity, minOpposingAt = null, minSame = Infinity, minInside = Infinity;
const parking = { both: 0, one: 0, none: 0 }, centre = { none: 0, dashed: 0, solid: 0, orange: 0 };
const fail = (msg) => { if (fails++ < 10) console.log('FAIL', msg); };
for (const e of g.edges) {
  const L = lanesOf(e);
  if (e.oneway) oneWay++;
  else {
    twoWay++;
    parking[e.layout.parkRev ? 'both' : e.layout.parkFwd ? 'one' : 'none']++;
    centre[Object.keys(CENTRE).find((k) => CENTRE[k] === e.layout.line)]++;
  }
  for (const a of L) {
    const inside = e.w / 2 - (Math.abs(a.x) + CAR_W / 2);
    minInside = Math.min(minInside, inside);
    if (inside < -EPS) fail(`edge ${e.id} (w ${e.w}) lane at ${a.x.toFixed(2)} sticks out of the road`);
    for (const b of L) {
      if (a === b) continue;
      const d = Math.abs(a.x - b.x);
      if (a.forward !== b.forward) {
        if (d < minOpposing) minOpposing = d, minOpposingAt = e;
        if (d < CAR_W - EPS) fail(`edge ${e.id} (w ${e.w}, ${e.lanes} lanes) opposing lanes ${d.toFixed(2)} m apart`);
      } else {
        minSame = Math.min(minSame, d);
        if (d < CAR_W - EPS) fail(`edge ${e.id} (w ${e.w}, ${e.lanes} lanes, one-way ${e.oneway}) lanes ${d.toFixed(2)} m apart`);
      }
    }
  }
}

// parked cars: record where parkCars asks the graph to put each one
const calls = [];
const pose = g.pose.bind(g);
g.pose = (de, s, lat, out) => (calls.push({ de, lat }), pose(de, s, lat, out));
const parked = parkCars(g);
g.pose = pose;
let minParkGap = Infinity, minParkInside = Infinity, parkedTwoWay = 0;
const perKerb = new Map();
for (const { de, lat } of calls) {
  const e = de.edge, x = de.forward ? lat : -lat; // offset right of the drawing direction
  if (!e.oneway) parkedTwoWay++;
  perKerb.set(e.id, (perKerb.get(e.id) || new Set()).add(Math.sign(x)));
  const inside = e.w / 2 - (Math.abs(x) + CAR_W / 2);
  minParkInside = Math.min(minParkInside, inside);
  if (inside < -EPS) fail(`parked car on edge ${e.id} (w ${e.w}) sticks out of the road`);
  for (const a of lanesOf(e)) {
    const d = Math.abs(a.x - x);
    minParkGap = Math.min(minParkGap, d);
    if (d < CAR_W - EPS) fail(`parked car on edge ${e.id} (w ${e.w}, ${e.lanes} lanes) ${d.toFixed(2)} m from a moving lane`);
  }
}
// two-way streets with parked cars on both kerbs, and how narrow the narrowest of them is
let bothKerbs = 0, narrowestBoth = Infinity;
for (const [id, sides] of perKerb) {
  const e = g.edges[id];
  if (!e.oneway && sides.size > 1) bothKerbs++, narrowestBoth = Math.min(narrowestBoth, e.w);
}

const m = (v) => (v === Infinity ? '-' : v.toFixed(2));
console.log(`area ${AREA.key || process.env.AREA || 'shibuya'}: ${twoWay} two-way edges, ${oneWay} one-way edges, ${parked.length} parked cars (${parkedTwoWay} on two-way streets)`);
console.log(`two-way parking strips: both kerbs ${parking.both}, one kerb ${parking.one}, none ${parking.none}; centre lines: ` +
  Object.entries(centre).map(([k, v]) => `${k} ${v}`).join(', '));
console.log(`narrowest gap between opposing lane centres: ${m(minOpposing)} m` +
  (minOpposingAt ? ` (edge ${minOpposingAt.id}, w ${minOpposingAt.w} m, ${minOpposingAt.lanes} lanes)` : '') + `; needs >= ${CAR_W}`);
console.log(`narrowest gap between same-way lane centres: ${m(minSame)} m; needs >= ${CAR_W}`);
console.log(`narrowest gap between a parked car and a moving lane centre: ${m(minParkGap)} m; needs >= ${CAR_W}`);
console.log(`least room between a moving car and the kerb: ${m(minInside)} m; parked car and kerb: ${m(minParkInside)} m`);
console.log(`two-way streets with cars parked on both kerbs: ${bothKerbs}, the narrowest ${m(narrowestBoth)} m wide`);
console.log(fails ? `${fails} failure(s)` : 'all clear');
process.exitCode = fails ? 1 : 0;
