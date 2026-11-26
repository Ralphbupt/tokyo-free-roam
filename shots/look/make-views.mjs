// Views for the look pass (dusk, day atmosphere, drone re-form): the drone strip through the finale's
// re-form, as tools/contact-sheet.mjs would pose them. node shots/look/make-views.mjs -> shots/look/drones.json
import { readFileSync, writeFileSync } from 'node:fs';
import { Euler, Quaternion } from 'three';
import { Director } from '../../src/director.js';
const source = JSON.parse(readFileSync(new URL('../tokyo/tower.json', import.meta.url), 'utf8'));
const director = new Director();
director.fromJSON(source);
const shot = source.shots.find((s) => s.name === 'finale');
const deg = (r) => (r * 180) / Math.PI, euler = new Euler(0, 0, 0, 'YXZ'), q = new Quaternion();
const views = [];
for (let k = 0; k < 18; k++) {
  const t = 6.75 + k * 0.25; // the re-form starts at 6.857 s and is done by about 11.4 s
  const { pos, quat, fov } = director.sample(shot, t / shot.duration);
  euler.setFromQuaternion(q.copy(quat), 'YXZ');
  const events = shot.events.filter((e) => e.t <= t);
  const view = { name: `drones-${String(k).padStart(2, '0')}-t${t.toFixed(2)}`, pos: pos.toArray().map((v) => Math.round(v * 100) / 100), yaw: -deg(euler.y), pitch: deg(euler.x), roll: deg(euler.z), fov, night: true, time: t };
  view.bursts = events.filter((e) => e.burst).map((e) => [e.burst[0], e.burst[1], t - e.t]).filter((b) => b[2] < 11.9);
  const d = events.find((e) => e.drones);
  view.drones = { ...d.drones, ago: t - d.t };
  views.push(view);
}
writeFileSync(new URL('./drones.json', import.meta.url), JSON.stringify(views, null, 0).replace(/\},\{/g, '},\n{'));
