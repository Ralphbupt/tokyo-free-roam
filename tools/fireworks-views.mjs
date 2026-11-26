// Still views (tools/still.mjs) of a shot with a light show and fireworks at given shot times: the camera where
// the shot has it, the waves, drones and fireworks as they would be. Run with --settle at least as long as the
// oldest wave you want to see (waves start only within the settle time).
//   node tools/fireworks-views.mjs <shots.json> <shot name> <out views.json> <prefix> t1 t2 ... [--size WxH]
import { readFileSync, writeFileSync } from 'node:fs';
import * as THREE from 'three';
import { Director } from '../src/director.js';

const [file, name, out, prefix, ...times] = process.argv.slice(2);
const source = JSON.parse(readFileSync(file, 'utf8'));
const director = new Director(new THREE.PerspectiveCamera());
director.fromJSON(source);
const index = director.shots.findIndex((s) => s.name === name);
const shot = director.shots[index];
const fps = 60;
const frames = director.bake(fps).frames.filter((f) => f.shot === index);
const views = times.map(Number).map((T) => {
  const f = frames[Math.min(frames.length - 1, Math.round(T * fps))];
  const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(f.quat), 'YXZ');
  const view = { name: `${prefix}-${T.toFixed(2)}`, pos: f.pos, yaw: (-e.y * 180) / Math.PI, pitch: (e.x * 180) / Math.PI, fov: f.fov, night: shot.night ?? true, time: T, bursts: [] };
  for (const ev of shot.events || []) {
    if (ev.t > T) continue;
    if (ev.burst) view.bursts.push([ev.burst[0], ev.burst[1], T - ev.t]);
    if (ev.drones) view.drones = { ...ev.drones, ago: T - ev.t };
    if (ev.fireworks) view.fireworks = { ...ev.fireworks, ago: T - ev.t };
  }
  return view;
});
writeFileSync(out, JSON.stringify(views));
console.log(views.map((v) => `${v.name}: pos ${v.pos.map((x) => x.toFixed(0))} yaw ${v.yaw.toFixed(1)} pitch ${v.pitch.toFixed(1)}`).join('\n'));
