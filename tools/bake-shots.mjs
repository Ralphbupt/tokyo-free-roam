// Bakes shots to per-frame cameras, cars, trains, signal phases and light show for Blender.
//
//   node tools/bake-shots.mjs <shots.json> [more shots files...] [--out folder] [--fps 60] [--seed 1]
//   node tools/bake-shots.mjs --film shots/tokyo/film.json        (every district file the film uses, at its fps)
//
// With --film, a clip's optional "traffic" (a number, default 1) sets the density of that shot's moving cars
// (src/traffic.js `density`: 1 is the game's 130 cars within 420 m, at most 420 cars), e.g. 3 for busy night
// streets. It only changes which cars there are, never the camera.
//
// A shots file belongs to one district: its "area" field (as tools/make-shots.mjs writes it), else the
// AREA environment variable, else Shibuya. Each file's shots go to export/<area>/shots/NN-<name>.json
// (--out overrides that, for a single file only).
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { Quaternion, Scene, Vector3 } from 'three';
import { CAR_TYPES, parkCars } from '../src/cars.js';
import { Colliders } from '../src/collide.js';
import { Director } from '../src/director.js';
import { Pedestrians } from '../src/pedestrians.js';
import { RoadGraph, Traffic } from '../src/traffic.js';
import { BEAM_STRIDE, MAX_BEAMS, beamsAt, dronesAt, planDrones, useCityLasers } from '../src/showfx.js';
import { planStreet, signalPhases, parkedCars } from '../src/street-furniture.js';
import { buildCity } from '../src/city.js';
import { fireworkLights, fireworksAt, planFromEvent } from '../src/fireworks.js';
import { planLots } from '../src/street-ground.js';
import { planTrains, trainCars } from '../src/trains.js';
import { AREAS } from './area.mjs';
import { DriveSim } from '../src/autodrive.js';
import { Surfaces } from '../src/surfaces.js';
import { towerColliders } from '../src/towers.js';
import { skyAtMoment } from '../src/astro.js';
import { normalise, weatherOf } from '../src/weather.js';

const WARMUP_SECONDS = 24;
const MAX_FOCUS_LAG = 45;
// Refills start at 65% of this radius, beyond the central 130 m plus focus lag.
const PED_RADIUS = 280;
const PED_COUNT = 0; // no passers-by in this project (src/main.js sets the game's to 0 too; upstream had 500)
// Traffic tops out at 22.4 m/s, but sharp lane joins can move its pose farther in one tick.
const MAX_CAR_SPEED = 24;
const readJSON = async (path) => JSON.parse(await readFile(path, 'utf8'));
// Fireworks (src/fireworks.js) a frame: at most FIREWORK_CAP points (every star and flash first, then streaks,
// then sparks), packed as base64 little-endian arrays:
//   p: Int16 x, y, z in units of 0.2 m;  c: Uint8 r, g, b = round(sqrt(v / 8) * 255), v = colour times
//   brightness (0..8, display-referred like the game: 1 is a white the picture shows as white);  s: Uint8 radius
//   = round(sqrt(m / 200) * 255) metres.  fwLights: up to 8 lights, [x, y, z, reach, r, g, b] each.
const FIREWORK_CAP = Number(process.env.FIREWORK_CAP) || 6000; // (FIREWORK_CAP=20000 for Blender: more sparks, fewer stand-ins)
const b64 = (typed) => Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength).toString('base64');
function packFireworks(points, n) {
  const p = new Int16Array(n * 3), c = new Uint8Array(n * 3), s = new Uint8Array(n);
  const q8 = (v, top) => Math.max(0, Math.min(255, Math.round(Math.sqrt(Math.max(0, v) / top) * 255)));
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      p[i * 3 + k] = Math.max(-32768, Math.min(32767, Math.round(points[i * 7 + k] / 0.2)));
      c[i * 3 + k] = q8(points[i * 7 + 3 + k], 8);
    }
    s[i] = q8(points[i * 7 + 6], 200);
  }
  return { n, p: b64(p), c: b64(c), s: b64(s) };
}
const cm = (value) => Math.round(value * 100) / 100;
const milli = (value) => Math.round(value * 1000) / 1000;

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let n = Math.imul(state ^ (state >>> 15), state | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

function slug(name) {
  return name.normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-').replace(/^-|-$/g, '') || 'shot';
}

function planViews(cameras, dt) {
  const direction = new Vector3(), rotation = new Quaternion();
  let smoothX = 0, smoothZ = 0;
  const blend = 1 - Math.exp(-dt / 0.65);
  return cameras.map(({ pos, quat, fov }, index) => {
    const [cx, cy, cz] = pos;
    direction.set(0, 0, -1).applyQuaternion(rotation.fromArray(quat));
    const altitude = Math.max(0, cy);
    const horizontal = Math.hypot(direction.x, direction.z);
    // Aim for the ground hit. Level and upward views use a bounded look-ahead.
    const maxReach = Math.min(650, 105 + 1.7 * altitude);
    const reach = Math.min(maxReach, Math.max(1.7, altitude) * horizontal / Math.max(1e-3, -direction.y));
    const rayScale = horizontal > 1e-6 ? reach / horizontal : 0;
    const x = cx + direction.x * rayScale, z = cz + direction.z * rayScale;
    const height = Math.hypot(altitude, 0.45 * reach);
    const halfWidth = Math.hypot(altitude, reach) * Math.tan(fov * Math.PI / 360);
    // Keep this footprint plus focus lag inside Traffic's minimum 580 m removal radius.
    const trafficReach = Math.min(450, 150 + halfWidth);

    if (index === 0) {
      smoothX = x;
      smoothZ = z;
    }
    smoothX += (x - smoothX) * blend;
    smoothZ += (z - smoothZ) * blend;
    const lag = Math.hypot(x - smoothX, z - smoothZ);
    if (lag > MAX_FOCUS_LAG) {
      smoothX = x + (smoothX - x) * MAX_FOCUS_LAG / lag;
      smoothZ = z + (smoothZ - z) * MAX_FOCUS_LAG / lag;
    }
    return {
      x, z, height, trafficReach,
      focus: { x: smoothX, y: height, z: smoothZ },
    };
  });
}

function inside(point, view, radius) {
  return (point.x - view.x) ** 2 + (point.z - view.z) ** 2 <= radius ** 2;
}

class ShotTraffic extends Traffic {
  update(dt, focus, obstacles, view) {
    this.view = view;
    // The game removes cars at dead ends and after long jams. Let them wait
    // on-screen until their position is outside the protected footprint.
    if (view) {
      for (const car of this.cars) {
        if (car.done && inside(car, view, view.trafficReach)) car.done = false;
      }
    }
    super.update(dt, focus, obstacles);
  }

  _spawn(focus, radius, anywhere) {
    const before = this.cars.length;
    super._spawn(focus, radius, anywhere);
    // A sampled road cell can put the actual spawn well inside the spawn rim.
    if (this.view && this.cars.length > before &&
        inside(this.cars[before], this.view, this.view.trafficReach + 12)) {
      this._leave(this.cars.pop());
    }
  }
}

// The light show of a shot with events (see src/recorder.js and src/lightshow.js): where and when each
// wave starts ([x, z, second of the shot], possibly before its first frame), and for each frame where the
// balls of light are, which laser beams are alight (BEAM_STRIDE numbers each, see beamsAt() in
// src/showfx.js) and where the drones of a formation are (x, y, z each).
function lightShow(shot, cameras, fps, colliders) {
  const events = (shot?.events || []).map((e) => ({ ...e, done: false }));
  if (!events.length) return null;
  const SPEED = 240, RANGE = 1800, dt = 1 / fps;
  const waves = [], live = [], orbs = [], beams = [], drones = [], droneLight = [], fireworks = [], fwLights = [];
  const shows = [], fwPoints = new Float32Array(FIREWORK_CAP * 7), fwLight = new Float32Array(64);
  const forward = new Vector3(), quat = new Quaternion();
  const beamData = new Float32Array(MAX_BEAMS * BEAM_STRIDE), places = [3, 3, 3, 4, 4, 4, 2, 2, 2, 3, 0];
  const round = (v, digits) => Number(v.toFixed(digits));
  let formation = null, dronePos = null, droneLit = null;
  for (let i = Math.floor(Math.min(0, ...events.map((e) => e.t)) * fps) - 1; i < cameras.length; i++) {
    const t = i * dt, cam = cameras[Math.max(i, 0)];
    for (const orb of live) {
      for (let left = SPEED * dt; left > 0 && !orb.dead; left -= 3) {
        const step = Math.min(3, left);
        orb.p.addScaledVector(orb.dir, step);
        orb.travelled += step;
        if (orb.p.y < 1 || orb.travelled > RANGE || colliders.hitPoint(orb.p.x, orb.p.z, orb.p.y - 0.5, orb.p.y + 0.5)) {
          orb.dead = true;
          waves.push([cm(orb.p.x), cm(orb.p.z), milli(t)]);
        }
      }
    }
    for (const e of events) {
      if (e.done || e.t > t + 1e-6) continue;
      e.done = true;
      if (e.burst) waves.push([e.burst[0], e.burst[1], milli(t)]);
      else if (e.drones) {
        formation = { plan: planDrones(e.drones), start: t };
        dronePos = new Float32Array(formation.plan.count * 3);
        droneLit = new Float32Array(formation.plan.count).fill(1); // each drone's brightness (it dims while it changes place)
      } else if (e.fireworks) {
        // its clock starts at exactly e.t, as the recorder has it (src/recorder.js)
        const look = forward.set(0, 0, -1).applyQuaternion(quat.fromArray(cam.quat));
        shows.push({ plan: planFromEvent(e.fireworks, cam.pos, (Math.atan2(look.x, -look.z) * 180) / Math.PI), start: e.t });
      } else if (e.fire) {
        const from = new Vector3().fromArray(e.from || cam.pos);
        const dir = Array.isArray(e.fire)
          ? new Vector3().fromArray(e.fire).sub(from).normalize()
          : forward.set(0, 0, -1).applyQuaternion(quat.fromArray(cam.quat)).clone();
        live.push({ p: from.addScaledVector(dir, 4), dir, travelled: 0, dead: false });
      }
    }
    if (i < 0) continue;
    orbs.push(live.filter((o) => !o.dead).flatMap((o) => [cm(o.p.x), cm(o.p.y), cm(o.p.z)]));
    const tau = formation ? t - formation.start : -1;
    const n = beamsAt(waves, t, beamData, tau >= 0 ? { plan: formation.plan, tau } : null);
    beams.push(Array.from(beamData.subarray(0, n * BEAM_STRIDE), (v, k) => round(v, places[k % BEAM_STRIDE])));
    const count = formation ? dronesAt(formation.plan, tau, dronePos, droneLit) : 0;
    drones.push(Array.from(dronePos?.subarray(0, count * 3) ?? [], (v) => round(v, 1)));
    droneLight.push(Array.from(droneLit?.subarray(0, count) ?? [], (v) => round(v, 2)));
    // fireworks: as drawn in frame i, at the game's clock (i + 1) / fps (the recorder's, see streetFrame)
    let fw = null, lights = [];
    for (const { plan, start } of shows) {
      const tau = (i + 1) / fps - start;
      if (tau < 0 || tau > plan.end + 30) continue;
      const k = fireworksAt(plan, tau, fwPoints, FIREWORK_CAP);
      if (k) fw = packFireworks(fwPoints, k); // (one show at a time is baked; a later one replaces an earlier)
      const m = fireworkLights(plan, tau, fwLight, 8);
      for (let j = 0; j < m; j++) lights.push(Array.from(fwLight.subarray(j * 8, j * 8 + 7), (v) => round(v, 2)));
    }
    fireworks.push(fw ? [fw] : []);
    fwLights.push(lights);
  }
  return { waves, orbs, beams, drones, droneLight, fireworks, fwLights };
}

// The street's moving parts for one frame (src/street-furniture.js, src/trains.js): every train car within
// TRAIN_REACH of the camera at the game's clock for this frame (the recorder starts it at 0, and frame i is
// drawn at (i + 1) / fps), and the state of each signal head within SIGNAL_REACH, as the traffic has it.
const TRAIN_REACH = 1500, SIGNAL_REACH = 450;
function streetFrame(street, cam, i, fps, traffic) {
  if (!street) return {};
  const out = {}, [cx, , cz] = cam.pos;
  const cars = trainCars(street.trains, (i + 1) / fps), trains = [];
  for (let k = 0; k < cars.length; k += 7) {
    if ((cars[k] - cx) ** 2 + (cars[k + 2] - cz) ** 2 > TRAIN_REACH ** 2) continue;
    trains.push(cm(cars[k]), cm(cars[k + 1]), cm(cars[k + 2]), milli(cars[k + 3]), milli(cars[k + 4]), cars[k + 5], cars[k + 6]);
  }
  if (trains.length) out.trains = trains;
  signalPhases(street.plan, traffic.time, traffic);
  const signals = [], heads = street.plan.head.items, peds = street.plan.pedHead.items;
  heads.concat(peds).forEach((it, n) => {
    if (it.hidden || (it.x - cx) ** 2 + (it.z - cz) ** 2 > SIGNAL_REACH ** 2) return;
    signals.push(n, it.phase);
  });
  if (signals.length) out.signals = signals;
  return out;
}

function* shotJSON(meta, cameras, views, traffic, peds, carIndex, seed, street = null) {
  yield JSON.stringify({ ...meta, orbs: undefined, beams: undefined, drones: undefined, droneLight: undefined, fireworks: undefined, fwLights: undefined }).slice(0, -1) + ',"frame":[\n';
  if (cameras.length) {
    const dt = 1 / meta.fps;
    const random = seededRandom(seed);
    const crossings = [];
    // A mixed-altitude shot keeps its crowd through the climb or descent.
    const hasCrowd = meta.peopleKinds.length > 0 && views.some(({ height }) => height <= 140);
    const first = views[0];
    const pedFocus = { x: 0, y: 0, z: 0 };
    const steps = Math.ceil(WARMUP_SECONDS * meta.fps);
    const carPositions = new WeakMap();
    const displacement = new Vector3();
    const maxStep = MAX_CAR_SPEED * dt;
    function advance(view, protect) {
      pedFocus.x = view.focus.x;
      pedFocus.z = view.focus.z;
      pedFocus.y = hasCrowd ? Math.min(140, view.height) : Math.max(141, view.height);
      // Both populations use the game's clock and update order.
      const originalRandom = Math.random;
      Math.random = random;
      try {
        peds.update(dt, pedFocus, traffic.cars);
        crossings.length = 0;
        for (const person of peds.people) if (person.crossing) crossings.push(person);
        traffic.update(dt, view.focus, crossings, protect ? view : null);
      } finally {
        Math.random = originalRandom;
      }
    }

    for (let i = 0; i < steps; i++) advance(first, false);
    for (let i = 0; i < cameras.length; i++) {
      advance(views[i], true);
      const cars = [], people = [];
      for (const car of traffic.cars) {
        let pos = carPositions.get(car);
        if (pos) {
          // Limit only the recorded position. The simulation still owns routes, gaps and crossings.
          displacement.set(car.x - pos.x, car.y - pos.y, car.z - pos.z);
          if (displacement.lengthSq() > maxStep ** 2) pos.add(displacement.setLength(maxStep));
          else pos.set(car.x, car.y, car.z);
        } else {
          pos = new Vector3(car.x, car.y, car.z);
          carPositions.set(car, pos);
        }
        cars.push(cm(pos.x), cm(pos.y), cm(pos.z), milli(car.h), milli(car.pitch ?? 0),
          carIndex.get(car.type), ...car.tint);
      }
      for (const person of peds.people) {
        people.push(cm(person.x), cm(person.y), cm(person.z), milli(person.h), person.kind,
          milli(person.phase), cm(person.speed), milli(person.scale), milli(person.tilt));
      }
      // trains: x, y, z, yaw, pitch, kind, route per car (scene.json street.trains); signals: head, phase (0 green 1 amber 2 red)
      const frame = { cam: cameras[i], cars, people, ...streetFrame(street, cameras[i], i, meta.fps, traffic) };
      for (const key of ['orbs', 'beams', 'drones', 'droneLight', 'fwLights']) if (meta[key]?.[i]?.length) frame[key] = meta[key][i];
      if (meta.fireworks?.[i]?.length) frame.fireworks = meta.fireworks[i][0];
      yield (i ? ',\n' : '') + JSON.stringify(frame);
    }
  }
  yield '\n]}\n';
}

// A scripted drive (src/autodrive.js) is run again here exactly as the recorder ran it (the drive is a pure
// function of its own clock: same car, same traffic, same camera, to the last digit): frame i is the state
// at `from` + (i + 1) / fps seconds into the drive. Each frame has the camera, the traffic (as `cars`), and
// the driven car as `player`: x, y, z, heading, ground pitch, body roll, body pitch, body lift (m), front
// wheel steer, wheel spin (radians), brake lights (0/1), reversing (0/1). meta.player: its type, paint,
// wheel radius and length.
function* driveJSON(meta, shot, world, fps, carIndex, street, parked) {
  const sim = new DriveSim(world, shot.drive), dt = 1 / fps;
  const car = sim.car, traffic = world.traffic, R = sim.route;
  // the parked cars along the route
  meta.parked = [];
  for (const c of parked) {
    let near = false;
    for (let k = 0; k < R.n && !near; k += 10) near = (c.x - R.x[k]) ** 2 + (c.z - R.z[k]) ** 2 < 250 * 250;
    if (near) meta.parked.push(cm(c.x), cm(c.z), milli(c.h), carIndex.get(c.type), ...c.tint);
  }
  meta.player = { type: car.type, carType: carIndex.get(car.type), tint: car.tint, wheel: car.wheel, length: car.len, camera: shot.drive.camera || 'chase' };
  for (let i = Math.round((shot.drive.from || 0) * fps); i > 0; i--) sim.advance(dt);
  yield JSON.stringify(meta).slice(0, -1) + ',"frame":[\n';
  for (let i = 0; i < meta.frames; i++) {
    sim.advance(dt);
    const s = sim.sample(), cars = [];
    for (const c of traffic.cars) cars.push(cm(c.x), cm(c.y), cm(c.z), milli(c.h), milli(c.pitch ?? 0), carIndex.get(c.type), ...c.tint);
    const frame = { cam: s.cam, cars, people: [], player: s.car, ...streetFrame(street, s.cam, i, fps, traffic) };
    yield (i ? ',\n' : '') + JSON.stringify(frame);
  }
  yield '\n]}\n';
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      fps: { type: 'string' },
      seed: { type: 'string', default: '1' },
      film: { type: 'string' },
    },
  });
  let files = positionals, fpsText = values.fps;
  const density = {}; // "<area>/<shot>" -> traffic density, from the cut's clips
  if (values.film) {
    // the film's order lists clips by district file; each file is baked once, whole
    const film = await readJSON(values.film);
    for (const clip of film.clips) if (Number.isFinite(clip.traffic) && clip.traffic > 0) density[`${clip.area}/${clip.shot}`] = clip.traffic;
    files = [...new Set(film.clips.map((clip) => clip.shots).filter(Boolean))].map(String);
    if (!files.length) throw new Error(`${values.film}: no clip names a shots file`);
    fpsText ??= String(film.fps || 60);
  }
  if (!files.length) {
    throw new Error('Usage: node tools/bake-shots.mjs <shots.json> [more...] [--out folder] [--fps 60] [--seed 1] | --film shots/tokyo/film.json');
  }
  if (values.out && files.length > 1) throw new Error('--out works with one shots file only (each district goes to export/<area>/shots)');
  fpsText ??= '60';
  const fps = Number(fpsText), seed = Number(values.seed);
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isSafeInteger(Math.ceil(WARMUP_SECONDS * fps))) {
    throw new Error('--fps must be a positive frame rate');
  }
  if (!values.seed.trim() || !Number.isSafeInteger(seed)) throw new Error('--seed must be an integer');
  for (const file of files) await bakeFile(file, { fps, seed, out: values.out, density });
}

async function bakeFile(file, { fps, seed, out, density = {} }) {
  const data = await readJSON(file);
  const area = data?.area || process.env.AREA || 'shibuya';
  if (!AREAS[area]) throw new Error(`${file}: unknown area "${area}". Known: ${Object.keys(AREAS).join(', ')}`);
  out ??= join('export', area, 'shots');
  const [city, peopleManifest] = await Promise.all([
    readJSON(new URL(`../public/cities/${area}.json`, import.meta.url)),
    // (there are no people models in this project: no manifest means no kinds, and no crowd is baked)
    readJSON(new URL('../public/models/people/manifest.json', import.meta.url)).catch(() => ({})),
  ]);
  if (data?.version !== 1 || !Array.isArray(data.shots)) throw new Error('Expected Director.toJSON() version 1');
  // the PLATEAU LOD2 shapes, as main.js loads them: the lasers stand on their real tops
  if (city.lod2) city.lod2Data = await readFile(new URL(`../public/${city.lod2.file}`, import.meta.url)).then((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), () => null);
  useCityLasers(city); // the same laser towers as the game (src/showfx.js)
  const director = new Director();
  director.fromJSON(data);
  const { frames } = director.bake(fps);

  // Every kind that drives or parks (CAR_TYPES). The manifest lists more models than that: the Manhattan
  // taxi, school bus, pickup and US emergency vehicles, which are no longer used (see src/cars.js).
  const carTypes = Object.keys(CAR_TYPES);
  const carIndex = new Map(carTypes.map((type, index) => [type, index]));
  const peopleKinds = Object.keys(peopleManifest).filter((kind) => kind !== 'player');
  const colliders = new Colliders(city.buildings);
  // the street furniture, car parks and trains, as the game has them (public/cities/<area>.street.json)
  const streetData = await readJSON(new URL(`../public/cities/${area}.street.json`, import.meta.url)).catch(() => null);
  // (with the street lights, as the game has them: their posts decide where cars may park)
  const lampScene = new Scene(), streetLamps = [];
  await buildCity(city, lampScene, () => {});
  lampScene.traverse((o) => { if (o.isPoints) for (const v of o.geometry.attributes.position.array) streetLamps.push(v); });
  const streetPlan = planStreet(city, { street: streetData, colliders, lamps: streetLamps });
  const street = { plan: streetPlan, trains: planTrains(city, streetData) };
  // Use the same parked cars as the game, independent of the traffic seed: kerbside and car parks, kept clear
  // of junctions, crossings and furniture (parkedCars in street-furniture.js)
  const parked = parkedCars(city, new RoadGraph(city.roads), streetPlan, planLots(city, streetData, { colliders }));
  await mkdir(out, { recursive: true });
  const started = Date.now();
  let bytes = 0;

  let offset = 0, driveWorld = null;
  for (const [index, shot] of director.shots.entries()) {
    const cameras = [];
    while (frames[offset]?.shot === index) {
      const { pos, quat, fov } = frames[offset++];
      cameras.push({ pos, quat, fov });
    }
    const views = planViews(cameras, 1 / fps);
    const name = shot?.name ?? '';
    const meta = { name, fps, frames: cameras.length };
    meta.area = area;
    if (shot && Object.hasOwn(shot, 'night')) meta.night = shot.night;
    // a shot that asks for the real sky (recorder.js, `sky`): that moment's sun and moon in the game's frame,
    // its day-night value (which then replaces `night`), and the weather (weather.js). Constant over a shot.
    if (shot?.sky) {
      const sky = {};
      if (shot.sky.date || shot.sky.time) Object.assign(sky, skyAtMoment(shot.sky.date || new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), shot.sky.time || '12:00', city.meta.lat0, city.meta.lon0));
      if (shot.sky.weather) {
        const { time, fetched, ...w } = typeof shot.sky.weather === 'string' ? weatherOf(shot.sky.weather) : normalise(shot.sky.weather);
        sky.weather = w; // (without the clock fields normalise fills in: the bake stays the same run to run)
      }
      meta.sky = sky;
    }
    const show = lightShow(shot, cameras, fps, colliders);
    if (show) {
      meta.waves = show.waves;
      meta.orbs = show.orbs;
      meta.beams = show.beams;
      meta.drones = show.drones;
      meta.droneLight = show.droneLight;
      if (show.fireworks.some((f) => f.length)) {
        meta.fireworks = show.fireworks;
        meta.fwLights = show.fwLights;
      }
    }
    meta.carTypes = carTypes;
    meta.peopleKinds = peopleKinds;
    meta.parked = [];
    for (const car of parked) {
      if (views.some((view) => inside(car, view, view.trafficReach))) {
        meta.parked.push(cm(car.x), cm(car.z), milli(car.h), carIndex.get(car.type), ...car.tint);
      }
    }

    const filename = join(out, `${String(index + 1).padStart(2, '0')}-${slug(String(name))}.json`);
    const temp = `${filename}.${randomUUID()}.tmp`;
    if (shot?.drive) {
      // the game's own world for the drive: the same graph, traffic, buildings (and towers) and decks
      if (!driveWorld) {
        const graph = new RoadGraph(city.roads);
        driveWorld = { graph, traffic: new Traffic(graph), colliders: new Colliders(city.buildings.concat(towerColliders(city))), surfaces: new Surfaces(city.roads), bounds: city.meta.bounds };
      }
      try {
        await pipeline(driveJSON(meta, shot, driveWorld, fps, carIndex, street, parked), createWriteStream(temp, { flags: 'wx' }));
        await rename(temp, filename);
        const size = (await stat(filename)).size;
        bytes += size;
        console.log(`  ${filename}: ${cameras.length} frames (scripted drive), ${(size / 1e6).toFixed(1)} MB`);
      } finally {
        await rm(temp, { force: true });
      }
      continue;
    }
    const traffic = new ShotTraffic(new RoadGraph(city.roads));
    if (density[`${area}/${name}`]) {
      traffic.density = density[`${area}/${name}`];
      meta.traffic = traffic.density;
    }
    const peds = new Pedestrians(city.roads, { count: PED_COUNT, radius: PED_RADIUS, kinds: peopleKinds.length });
    try {
      await pipeline(
        shotJSON(meta, cameras, views, traffic, peds, carIndex, seed + Math.imul(index, 0x9e3779b9), street),
        createWriteStream(temp, { flags: 'wx' }),
      );
      await rename(temp, filename);
      const size = (await stat(filename)).size;
      bytes += size;
      console.log(`  ${filename}: ${cameras.length} frames, ${(size / 1e6).toFixed(1)} MB`);
    } finally {
      await rm(temp, { force: true });
    }
  }
  console.log(`${area}: ${director.shots.length} shots at ${fps} fps -> ${out} (${(bytes / 1e6).toFixed(1)} MB, ${((Date.now() - started) / 1000).toFixed(0)} s)`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
