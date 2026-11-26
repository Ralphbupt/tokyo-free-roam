// Writes a shots file from a plain list of camera poses, for when a move is easier to type than to fly.
//
//   node tools/make-shots.mjs <poses.json> <shots.json>
//
// poses.json: either a plain list of shots, or { "area": "shibuya", "shots": [...] } for a district's shot
// file (the area is copied into the result, so bake-shots.mjs and record.mjs know which city it belongs to).
// A shot: { "name": "...", "duration": seconds, "ease": "linear" | "in" | "out" | "inout",
//           "night": false | true | 0..1 (in between: dusk, held still), "intent": "...", ...,
//           "keys": [{ "pos": [x, y, z], "yaw": deg, "pitch": deg, "roll": deg, "fov": deg, "time": 0..1 }, ...] }
// in the game's own terms: metres, +x east, +y up, +z south; yaw 0 looks north and grows clockwise,
// pitch is positive looking up. time (optional): when the key is reached, as a fraction of the shot's
// eased progress (else keys are spaced by distance), e.g. to crane up slowly near the ground, then faster. The result is what the in-game shot panel (B) saves and loads.
import { readFileSync, writeFileSync } from 'node:fs';
import * as THREE from 'three';
import { Director } from '../src/director.js';
import { AREAS } from './area.mjs';

const [, , from, to] = process.argv;
if (!from || !to) throw new Error('Usage: node tools/make-shots.mjs <poses.json> <shots.json>');
const input = JSON.parse(readFileSync(from, 'utf8'));
const shots = Array.isArray(input) ? input : input.shots;
const area = Array.isArray(input) ? undefined : input.area;
if (area !== undefined && !AREAS[area]) throw new Error(`Unknown area "${area}". Known: ${Object.keys(AREAS).join(', ')}`);
const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.5, 30000);
camera.rotation.order = 'YXZ';
const director = new Director(camera);
for (const shot of shots) {
  const index = director.newShot(shot.name, shot.duration);
  // everything else a shot carries (ease, night, intent, the recorder's events, ...) is kept as it is
  for (const [field, value] of Object.entries(shot)) {
    if (!['name', 'duration', 'keys'].includes(field)) director.shots[index][field] = value;
  }
  for (const key of shot.keys) {
    camera.position.fromArray(key.pos);
    camera.rotation.set(THREE.MathUtils.degToRad(key.pitch ?? 0), -THREE.MathUtils.degToRad(key.yaw ?? 0), -THREE.MathUtils.degToRad(key.roll ?? 0)); // roll: banking, positive to the right
    camera.fov = key.fov ?? 70;
    camera.updateMatrixWorld(true);
    director.addKey(key.time !== undefined ? { time: key.time } : undefined);
  }
}
const out = director.toJSON();
writeFileSync(to, JSON.stringify(area ? { version: out.version, area, shots: out.shots } : out, null, 1));
console.log(`${area ? `${area}: ` : ''}${director.shots.length} shots, ${director.shots.reduce((a, s) => a + s.duration, 0)} s -> ${to}`);
