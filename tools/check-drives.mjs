// Runs every scripted drive (shots/drive/<area>.json) as the bake does and checks the driven car's track
// against the street furniture (src/street-furniture.js) and the parked cars: how close its body comes to
// a post, pole or box, and to a parked car. 0 impacts expected.
//   node tools/check-drives.mjs [area ...]     --track <file>  writes every 0.25 s pose of every drive
import { readFile, writeFile } from 'node:fs/promises';
import * as THREE from 'three';
import { buildCity } from '../src/city.js';
import { planStreet, parkedCars, FOOTPRINT } from '../src/street-furniture.js';
import { planLots } from '../src/street-ground.js';
import { RoadGraph, Traffic } from '../src/traffic.js';
import { Colliders } from '../src/collide.js';
import { Surfaces } from '../src/surfaces.js';
import { towerColliders } from '../src/towers.js';
import { DriveSim } from '../src/autodrive.js';

const areas = process.argv.slice(2).filter((a) => !a.startsWith('--') && !a.endsWith('.json'));
const trackFile = process.argv.includes('--track') ? process.argv[process.argv.indexOf('--track') + 1] : null;
const tracks = [];
for (const area of areas.length ? areas : ['shibuya', 'shinjuku', 'marunouchi']) {
  const shots = await readFile(`shots/drive/${area}.json`, 'utf8').then(JSON.parse, () => null);
  if (!shots) continue;
  const city = JSON.parse(await readFile(`public/cities/${area}.json`, 'utf8'));
  const street = await readFile(`public/cities/${area}.street.json`, 'utf8').then(JSON.parse, () => null);
  const scene = new THREE.Scene(), lamps = [];
  await buildCity(city, scene, () => {});
  scene.traverse((o) => { if (o.isPoints) for (const v of o.geometry.attributes.position.array) lamps.push(v); });
  const plan = planStreet(city, { street, lamps });
  const graph = new RoadGraph(city.roads);
  const parked = parkedCars(city, graph, plan, planLots(city, street, { colliders: plan.colliders }));
  const posts = [];
  for (const [kind, r] of Object.entries(FOOTPRINT)) for (const it of plan[kind]?.items || []) if (!it.hidden) posts.push([it.x, it.z, r, kind]);
  const world = { graph, traffic: new Traffic(graph), colliders: new Colliders(city.buildings.concat(towerColliders(city))), surfaces: new Surfaces(city.roads), bounds: city.meta.bounds };
  for (const shot of shots.shots) {
    if (!shot.drive) continue;
    const sim = new DriveSim(world, shot.drive), dt = 1 / 60, car = sim.car;
    let minPost = Infinity, minPark = Infinity, what = '', hits = 0;
    const T = (shot.drive.from || 0) + shot.duration;
    for (let i = 0; i < T * 60; i++) {
      sim.advance(dt);
      if (i % 15 === 0) tracks.push({ area, shot: shot.name, t: +(i * dt).toFixed(2), x: +car.x.toFixed(2), z: +car.z.toFixed(2), h: +car.h.toFixed(3) });
      const sn = Math.sin(car.h), cs = Math.cos(car.h), half = car.len / 2 - 0.3;
      for (const [px, pz, r, kind] of posts) {
        if (Math.abs(px - car.x) > 8 || Math.abs(pz - car.z) > 8) continue;
        const dx = px - car.x, dz = pz - car.z, along = dx * sn - dz * cs, side = dx * cs + dz * sn;
        const gap = Math.max(Math.abs(along) - car.len / 2, Math.abs(side) - 0.95) - r;
        if (gap < minPost) { minPost = gap; what = `${kind} at ${px.toFixed(1)},${pz.toFixed(1)}`; }
        if (gap < 0) hits++;
      }
      for (const c of parked) {
        if (Math.abs(c.x - car.x) > 8 || Math.abs(c.z - car.z) > 8) continue;
        minPark = Math.min(minPark, Math.hypot(c.x - car.x, c.z - car.z) - 2.0);
      }
      void half;
    }
    console.log(`${area} ${shot.name}: nearest furniture ${minPost.toFixed(2)} m (${what}), frames touching furniture ${hits}; nearest parked car (centre gap - 2 m) ${minPark.toFixed(2)} m`);
  }
}
if (trackFile) await writeFile(trackFile, JSON.stringify(tracks));
