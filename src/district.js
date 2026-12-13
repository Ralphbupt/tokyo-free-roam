// One city dataset in full detail (public/cities/<key>.json and its street, LOD2 and transit files): every
// mesh, the solids to walk on and fly into, the road graph and its traffic, the trees and the street
// furniture. Everything is built in the dataset's own frame inside one group, which sits at the dataset's
// offset in the world frame (datasets.js), so the builders (city.js, street-furniture.js, ...) are the same
// whether a district is the first one loaded or one streamed in while flying.
//
// The world frame of the session is the first district's: for it the offset is zero and every coordinate
// is what it always was. For the others, code that asks "where is the camera" converts: local = world -
// offset (this.local(), this.view()).
//
// Building a district takes a few seconds of work. At boot it runs flat out behind the loading card; while
// flying it runs in slices between frames (opts.slice), and nothing shows until all of it is ready, so a
// district appears whole, in one frame, rather than piece by piece.
//
// Overlaps: two dataset boxes may overlap (Tokyo Tower and Marunouchi do, by about 550 x 720 m). A district
// built while another one is showing leaves out what lies inside that one's box (opts.exclude): its
// buildings, trees, street furniture, signs, lamps, parked cars, rail tracks and raised roads there, so
// nothing is drawn twice. In their place it keeps a plain extruded copy of its own buildings there
// (this.standIns), shown only while that other district is gone, as the far city would show them.

import * as THREE from 'three';
import { buildCity, buildingsMesh } from './city.js';
import { buildingMaterial, flatMaterial, shopSpillSteps, streetLightPlaceSteps } from './shaders.js';
import { Colliders } from './collide.js';
import { RoadGraph, Traffic } from './traffic.js';
import { Trees } from './trees.js';
import { addRoofDetailsSteps } from './roofs.js';
import { addTowers, towerColliders } from './towers.js';
import { Surfaces } from './surfaces.js';
import { Obstacles } from './obstacles.js';
import { placeLandmarks } from './landmarks.js';
import { addBridgeStructuresSteps } from './bridges.js';
import { addRailsSteps } from './rails.js';
import { addSigns } from './signs.js';
import { planStreetSteps, addStreetFurnitureSteps, parkedCarsSteps } from './street-furniture.js';
import { planLots, addStreetGroundSteps } from './street-ground.js';
import { addTrains } from './trains.js';
import { offsetIn, inBox } from './datasets.js';
import { pauses, whole } from './steps.js';

const GROUND_COLOUR = [150, 149, 145]; // (city.js: the district's own ground)

// ---------------------------------------------------------------- leaving out what another district draws
const centre = (p) => {
  let x = 0, z = 0;
  const n = p.length / 2;
  for (let i = 0; i < p.length; i += 2) { x += p[i]; z += p[i + 1]; }
  return [x / n, z / n];
};
// A copy of city.json with what lies inside any of the boxes (local metres) left out. Returns { city, foreign }
// with foreign: [{ box, buildings }] the buildings left out per box (for the stand-ins).
export function excludeBoxes(city, boxes) {
  if (!boxes.length) return { city, foreign: [] };
  const inside = (x, z) => boxes.findIndex((b) => inBox(b, x, z));
  const out = { ...city };
  const foreign = boxes.map((box) => ({ box, buildings: [] }));
  out.buildings = [];
  for (const b of city.buildings) {
    const [x, z] = centre(b.p), k = inside(x, z);
    if (k < 0) out.buildings.push(b);
    else foreign[k].buildings.push(b);
  }
  // roads: flat roads drawn twice cannot be seen (decals at one height, in a fixed order), so only those
  // wholly inside go; a raised road is kept only where it is outside (its deck and piers are solid)
  const allIn = (p) => { for (let i = 0; i < p.length; i += 2) if (inside(p[i], p[i + 1]) < 0) return false; return true; };
  out.roads = [];
  for (const r of city.roads) {
    if (allIn(r.p)) continue;
    if (r.y && r.y.some((v) => v > 0.3)) {
      // the raised road's points inside a box come down to the ground (its deck there is the other district's)
      if (r.p.some((v, i) => i % 2 === 0 && inside(r.p[i], r.p[i + 1]) >= 0)) {
        const y = r.y.map((v, i) => (inside(r.p[2 * i], r.p[2 * i + 1]) >= 0 ? 0 : v));
        out.roads.push({ ...r, y });
        continue;
      }
    }
    out.roads.push(r);
  }
  const trees = [], kinds = city.treeKinds ? [] : null;
  for (let i = 0; i < city.trees.length; i += 3) {
    if (inside(city.trees[i], city.trees[i + 1]) >= 0) continue;
    trees.push(city.trees[i], city.trees[i + 1], city.trees[i + 2]);
    if (kinds) kinds.push(city.treeKinds[i / 3]);
  }
  out.trees = trees;
  out.treeKinds = kinds;
  out.places = (city.places || []).filter((p) => inside(p.x, p.z) < 0);
  // (landmarks keep their places in the list: buildings refer to them by number, b.lm)
  out.landmarks = (city.landmarks || []).map((l) => (inside(l.x, l.z) < 0 ? l : { ...l, id: `excluded:${l.id}`, pin: 0 }));
  out.towers = (city.towers || []).filter((t) => inside(t.x, t.z) < 0);
  if (city.rails) {
    out.rails = {
      ...city.rails,
      t: (city.rails.t || []).filter((t) => !allIn(t.p)),
      pf: (city.rails.pf || []).filter((f) => inside(...centre(f.p)) < 0),
    };
  }
  if (city.signs) {
    const d = [], l = [];
    for (let i = 0; i < city.signs.d.length; i += 10) if (inside(city.signs.d[i + 2], city.signs.d[i + 4]) < 0) for (let k = 0; k < 10; k++) d.push(city.signs.d[i + k]);
    for (let i = 0; i < (city.signs.l || []).length; i += 6) if (inside(city.signs.l[i], city.signs.l[i + 1]) < 0) for (let k = 0; k < 6; k++) l.push(city.signs.l[i + k]);
    out.signs = { ...city.signs, d, l };
  }
  out.lod2Keep = (x, z) => inside(x, z) < 0;
  return { city: out, foreign: foreign.filter((f) => f.buildings.length) };
}
// A box less other boxes, as rectangles (none if it is all covered).
export function subtractBoxes(box, minus) {
  let rects = [box];
  for (const m of minus) {
    const next = [];
    for (const r of rects) {
      if (m.x0 >= r.x1 || m.x1 <= r.x0 || m.z0 >= r.z1 || m.z1 <= r.z0) { next.push(r); continue; }
      if (m.z0 > r.z0) next.push({ x0: r.x0, x1: r.x1, z0: r.z0, z1: m.z0 });
      if (m.z1 < r.z1) next.push({ x0: r.x0, x1: r.x1, z0: m.z1, z1: r.z1 });
      const z0 = Math.max(r.z0, m.z0), z1 = Math.min(r.z1, m.z1);
      if (m.x0 > r.x0) next.push({ x0: r.x0, x1: m.x0, z0, z1 });
      if (m.x1 < r.x1) next.push({ x0: m.x1, x1: r.x1, z0, z1 });
    }
    rects = next;
  }
  return rects;
}
// The street plan's furniture inside the boxes, hidden (street-furniture.js skips hidden items everywhere).
function hideInPlan(plan, boxes) {
  if (!boxes.length) return;
  const inside = (x, z) => boxes.some((b) => inBox(b, x, z));
  for (const v of Object.values(plan)) if (v && Array.isArray(v.items)) for (const it of v.items) if (inside(it.x, it.z)) it.hidden = true;
  plan.guard = plan.guard.filter((run) => !inside(run[0][0], run[0][1]));
  if (plan.wires?.curves) plan.wires.curves = plan.wires.curves.filter((c) => !inside((c[0][0] + c[1][0]) / 2, (c[0][2] + c[1][2]) / 2));
  const lights = [];
  for (let i = 0; i < plan.lights.length; i += 6) if (!inside(plan.lights[i], plan.lights[i + 1])) for (let k = 0; k < 6; k++) lights.push(plan.lights[i + k]);
  plan.lights = lights;
  if (plan.lampsKept) {
    const keep = [];
    for (let i = 0; i < plan.lampsKept.length; i += 3) if (!inside(plan.lampsKept[i], plan.lampsKept[i + 2])) keep.push(plan.lampsKept[i], plan.lampsKept[i + 1], plan.lampsKept[i + 2]);
    plan.lampsKept = keep;
  }
}

// ---------------------------------------------------------------- the camera, as a district sees it
// Some systems decide what to draw from the camera (trees, landmarks' far shapes): they get this stand-in,
// the same camera moved into the district's frame.
class LocalCamera {
  constructor() {
    this.isCamera = true;
    this.position = new THREE.Vector3();
    this.matrixWorldInverse = new THREE.Matrix4();
    this.matrixWorld = new THREE.Matrix4();
    this.projectionMatrix = new THREE.Matrix4();
    this.layers = new THREE.Layers();
    this.shift = new THREE.Matrix4();
  }
  copy(camera, offset) {
    this.isPerspectiveCamera = !!camera.isPerspectiveCamera;
    this.isOrthographicCamera = !!camera.isOrthographicCamera;
    this.fov = camera.fov;
    this.near = camera.near;
    this.far = camera.far;
    this.aspect = camera.aspect;
    this.layers.mask = camera.layers.mask;
    this.projectionMatrix.copy(camera.projectionMatrix);
    this.position.setFromMatrixPosition(camera.matrixWorld).sub(offset);
    this.shift.makeTranslation(offset.x, 0, offset.z);
    this.matrixWorldInverse.multiplyMatrices(camera.matrixWorldInverse, this.shift);
    this.matrixWorld.copy(this.matrixWorldInverse).invert();
    return this;
  }
}

// ---------------------------------------------------------------- one district
export class District {
  // ds: an entry of DATASETS; frame: the world frame (datasets.js frameOf)
  constructor(ds, frame) {
    this.ds = ds;
    this.key = ds.key;
    // (a tile, tiles.js, brings its own shift into the session frame)
    const o = ds.place || offsetIn(frame, ds);
    // the first district is exactly at the origin (its offset is zero up to rounding: make it exactly zero)
    this.offset = new THREE.Vector3(Math.abs(o.x) < 1e-6 ? 0 : o.x, 0, Math.abs(o.z) < 1e-6 ? 0 : o.z);
    this.group = new THREE.Group();
    this.group.name = `District ${ds.key}`;
    this.group.position.copy(this.offset);
    this.group.updateMatrixWorld(true);
    this.state = 'new'; // new -> loading -> ready -> gone
    this.standIns = []; // [{ key, mesh }]: plain copies of buildings another district draws (see above)
    this.timings = [];
    this.cam = new LocalCamera();
    this._v = new THREE.Vector3();
  }
  // world box of this district
  get box() {
    const b = this.ds.bounds, o = this.offset;
    return { x0: b.x0 + o.x, x1: b.x1 + o.x, z0: b.z0 + o.z, z1: b.z1 + o.z };
  }
  // Run a generator of work (street-furniture.js planStreetSteps) with a breath at each of its pauses.
  async _steps(name, gen, slice) {
    let t0 = performance.now(), r;
    for (;;) {
      r = gen.next();
      const now = performance.now();
      this.timings.push([`${name}: ${r.done ? 'end' : r.value}`, Math.round(now - t0)]);
      if (r.done) break;
      if (this.state === 'gone') throw new Error('cancelled');
      await slice();
      t0 = performance.now();
    }
    await slice();
    return r.value;
  }
  // a world point in this district's frame (into out, or a new { x, y, z })
  local(p, out = { x: 0, y: 0, z: 0 }) {
    out.x = p.x - this.offset.x;
    out.y = p.y;
    out.z = p.z - this.offset.z;
    return out;
  }
  // the camera in this district's frame (for the render hooks that read it)
  view(camera) {
    return this.cam.copy(camera, this.offset);
  }

  // Fetch the district's files and build everything (not yet in the scene: see attach()).
  // opts: { shared: { landmarkModels, cars }, exclude: [world boxes to leave out, keyed: { key, box }],
  //         progress(kind, arg), slice: async () => {} (a breath between steps), fetchJson, fetchBinary }
  async load(opts) {
    const { shared, slice } = opts;
    const progress = opts.progress || (() => {});
    const step = async (name, fn) => {
      const t0 = performance.now();
      const r = await fn();
      this.timings.push([name, Math.round(performance.now() - t0)]);
      if (this.state === 'gone') throw new Error('cancelled');
      await slice();
      return r;
    };
    this.state = 'loading';
    const files = this.ds.files;
    const getJson = opts.fetchJson || ((url) => fetch(url).then((r) => (r.ok ? r.json() : null)));
    const cityReq = getJson(`${files}.json`);
    const streetReq = getJson(`${files}.street.json`).catch(() => null);
    let city = await cityReq;
    if (!city) throw new Error(`${files}.json: not found（先运行 AREA=${this.key} npm run data 生成数据）`);
    if (city.lod2 && opts.fetchBinary) city.lod2Data = await opts.fetchBinary(`/${city.lod2.file}`);
    const streetData = await streetReq;
    if (this.state === 'gone') throw new Error('cancelled');
    this.raw = city;
    await slice();

    // what lies inside a showing district's box stays that district's
    const exclude = (opts.exclude || []).map(({ key, box }) => ({ key, box: { x0: box.x0 - this.offset.x, x1: box.x1 - this.offset.x, z0: box.z0 - this.offset.z, z1: box.z1 - this.offset.z } }));
    const boxes = exclude.map((e) => e.box);
    let foreign = [];
    if (boxes.length) ({ city, foreign } = await step('exclude', () => excludeBoxes(city, boxes)));
    this.city = city;
    this.exclude = exclude;
    const scene = this.group;

    progress('load', 'load.landmarks');
    this.landmarks = await step('landmarks', () => placeLandmarks(scene, city, shared.landmarkModels));
    this.world = await step('city', () => buildCity(city, scene, (msg) => progress('progress', msg), this.landmarks, { ground: !!opts.ground, slice, lod2Keep: city.lod2Keep }));
    // (a tile's LOD2 bytes are not needed once built: only the current district's are read again, showfx.js)
    if (this.ds.tile) city.lod2Data = this.raw.lod2Data = null;
    this.towers = await step('towers', () => addTowers(scene, city));
    this.signs = await step('signs', () => addSigns(scene, city));
    // one set of solids for the street plan and the player (the plan used to make its own)
    this.colliders = await step('colliders', () => new Colliders(city.buildings.concat(towerColliders(city))));
    this.graph = await step('graph', () => new RoadGraph(city.roads));
    // (the plan's own solids are the outlines without the towers, as it has always had them)
    const plan = await this._steps('street plan', planStreetSteps(city, { street: streetData, lamps: Array.from(this.world.lights.geometry.attributes.position.array), colliders: city.towers?.length ? undefined : this.colliders }), slice);
    if (boxes.length) {
      hideInPlan(plan, boxes);
      // (the dressed squares add trees to the city: none inside another district's box)
      const t = city.trees, k = city.treeKinds, keepT = [], keepK = k ? [] : null;
      for (let i = 0; i < t.length; i += 3) if (!boxes.some((b) => inBox(b, t[i], t[i + 1]))) { keepT.push(t[i], t[i + 1], t[i + 2]); if (k) keepK.push(k[i / 3]); }
      city.trees = keepT;
      city.treeKinds = keepK;
    }
    this.street = await this._steps('street furniture', addStreetFurnitureSteps(scene, plan), slice);
    // street lights whose post could not stand anywhere but in the road go (street-furniture.js)
    this.world.lights.geometry.setAttribute('position', new THREE.Float32BufferAttribute(plan.lampsKept, 3));
    const lots = await step('lots', () => planLots(city, streetData, { colliders: plan.colliders }));
    this.street.ground = await this._steps('street ground', addStreetGroundSteps(scene, city, plan, lots), slice);
    this.street.trains = await step('trains', () => addTrains(scene, city, streetData));
    // what lights the streets at night (local metres; main.js bakes every district's into one map)
    const world = this.world;
    this.lit = await this._steps('lit', (function* () {
      const lit = [], at = world.lights.geometry.attributes.position, rnd = (i, k) => Math.abs(Math.sin(i * 127.1 + k * 311.7) * 43758.5453) % 1, due = pauses();
      for (let i = 0; i < at.count; i++) {
        if (due()) yield 'lamps';
        const cool = rnd(i, 1) < 0.25; // most are warm; some newer, whiter ones
        if (at.getY(i) < 6) lit.push(at.getX(i), at.getZ(i), 7, 1.1, 0.86, 0.56); // a path lamp: lower, and its pool smaller
        // (pools wide enough to meet the next lamp's: a Tokyo main road is lit end to end, not in spots)
        else lit.push(at.getX(i), at.getZ(i), 16, ...(cool ? [1.3, 1.36, 1.34] : [1.6, 1.22, 0.8]));
      }
      for (const v of city.signs?.l || []) lit.push(v); // the glow of the signboards and screens (tools/signage.mjs)
      for (const v of plan.lights) lit.push(v); // vending machines and bus shelters
      const shops = yield* shopSpillSteps(city.buildings, due); // the shop fronts' light on the pavement (shaders.js)
      for (let i = 0; i < shops.length; i++) {
        if (i % 4096 === 0 && due()) yield 'shop light';
        lit.push(shops[i]);
      }
      return lit;
    })(), slice);
    // ... and its share of the light map, ready to draw (shaders.js; main.js bakes those of everything shown)
    this.light = await this._steps('light map', streetLightPlaceSteps(this.lit, this.offset, this.box), slice);
    this.bridges = await this._steps('bridges', addBridgeStructuresSteps(scene, city), slice);
    this.rails = await this._steps('rails', addRailsSteps(scene, city), slice);
    progress('load', 'load.trees');
    this.trees = new Trees(scene, city.trees, city.treeKinds, { shareShapes: !!this.ds.tile });
    this.treeModels = await this.trees.loadModels();
    await this._steps('trees', this.trees.buildSteps(), slice);
    progress('load', 'load.roofs');
    this.roofs = await this._steps('roofs', addRoofDetailsSteps(scene, city.buildings, this.colliders, this.landmarks, city.signs), slice);
    progress('load', 'load.cars');
    this.parked = (await this._steps('parked cars', parkedCarsSteps(city, this.graph, plan, lots), slice)).filter((c) => !boxes.some((b) => inBox(b, c.x, c.z)));
    this.traffic = new Traffic(this.graph);
    this.surfaces = await step('surfaces', () => new Surfaces(city.roads));
    // what a driven car can hit besides buildings and cars: the street's furniture and trees (obstacles.js)
    this.obstacles = await step('obstacles', () => new Obstacles(plan, city.trees));
    this.plan = plan;
    this.lots = lots;
    // the district's own ground over its box: drawn after the far city's ground layers and before the
    // district's own, so that none of the far city's ground shows inside the box
    // (a tile's leaves out the districts' boxes: there the far city's ground shows until that district comes)
    {
      const rects = this.ds.tile ? subtractBoxes(this.ds.bounds, boxes) : [this.ds.bounds];
      const g = new THREE.BufferGeometry(), pos = [], idx = [];
      for (const b of rects) {
        const v = pos.length / 3;
        pos.push(b.x0, 0, b.z0, b.x1, 0, b.z0, b.x1, 0, b.z1, b.x0, 0, b.z1);
        idx.push(v, v + 2, v + 1, v, v + 3, v + 2);
      }
      const n = pos.length / 3;
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(n * 3).map((_, i) => (i % 3 === 1 ? 127 : 0)), 3, true));
      g.setAttribute('aColor', new THREE.BufferAttribute(new Uint8Array(n * 3).map((_, i) => GROUND_COLOUR[i % 3]), 3, true));
      g.setIndex(idx);
      const mask = new THREE.Mesh(g, flatMaterial({ decal: true, doubleSide: true, surface: 1 }));
      mask.name = 'District ground';
      mask.renderOrder = -49.45;
      mask.frustumCulled = false;
      scene.add(mask);
    }
    // plain copies of the buildings left to another district, for when that one is gone
    if (opts.standIns !== false) await step('stand-ins', () => {
      const material = buildingMaterial();
      for (let k = 0; k < exclude.length; k++) {
        const f = foreign.find((x) => x.box === exclude[k].box);
        if (!f) continue;
        const mesh = buildingsMesh(f.buildings.map((b) => ({ ...b, l2: 0 })), material);
        mesh.name = `Stand-ins for ${exclude[k].key}`;
        mesh.layers.enable(1);
        mesh.visible = false;
        scene.add(mesh);
        this.standIns.push({ key: exclude[k].key, mesh });
      }
    });
    this.stats = this.world.stats;
    this.state = 'ready';
    return this;
  }

  // per frame, for a district that is showing. cam: the camera's world position; focus: where traffic gathers
  // (world); yieldTo: [{ x, y, z }] in world metres; time: the trains' clock (s)
  update(dt, cam, focus, yieldTo, time, fine = false) {
    const lc = this.local(cam, this._lc || (this._lc = { x: 0, y: 0, z: 0 }));
    const lf = this.local(focus, this._lf || (this._lf = { x: 0, y: 0, z: 0 }));
    if (this.traffic && dt > 0) {
      const ly = this._ly || (this._ly = []);
      ly.length = 0;
      for (const p of yieldTo) ly.push(this.offset.x || this.offset.z ? { x: p.x - this.offset.x, y: p.y, z: p.z - this.offset.z, crossing: p.crossing } : p);
      this.traffic.update(dt, lf, ly);
    }
    if (!fine) {
      this.trees.update(lc);
      this.street.update(lc, this.traffic);
    }
    this.street.trains.update(time);
  }

  // Remove from the scene and free what only this district used (geometries, its own materials and textures;
  // anything still drawn elsewhere is kept).
  dispose(scene) {
    whole(this.disposeSteps(scene));
  }
  // The same in steps (a generator: a pause every few ms), for a district let go while flying (main.js frees
  // it a few ms a frame). serial(): a number that changes whenever something comes into the scene; what is in
  // use is looked for again if it changed while this waited (what came may share a buffer with this district).
  *disposeSteps(scene, serial = () => 0) {
    this.state = 'gone';
    if (this.trees?.root && this.group.onBeforeRender === this.trees.beforeRender) this.group.onBeforeRender = () => {};
    this.group.removeFromParent();
    const due = pauses();
    const geometries = new Set(), materials = new Set();
    this.group.traverse((o) => {
      if (o.geometry) geometries.add(o.geometry);
      for (const g of o.userData.lodGeos || []) geometries.add(g);
      for (const m of [].concat(o.material || [])) materials.add(m);
      if (o.isInstancedMesh) o.dispose();
    });
    yield 'free';
    // geometries, materials and textures still used by anything left in the scene stay (a geometry that shares
    // a buffer with one still drawn is kept whole: freeing it would free the shared buffer under the other)
    const todo = [...geometries], mats = [...materials];
    this.kept = 0;
    let live, liveTex, liveBuf, seen = null;
    while (todo.length || mats.length) {
      if (seen !== serial()) {
        seen = serial();
        live = new Set(); liveTex = new Set(); liveBuf = new Set();
        const stack = [scene];
        while (stack.length) {
          const o = stack.pop();
          const g = o.geometry;
          if (g) {
            if (g.index) liveBuf.add(g.index);
            for (const a of Object.values(g.attributes)) liveBuf.add(a.data || a);
          }
          for (const m of [].concat(o.material || [])) {
            live.add(m);
            for (const u of Object.values(m.uniforms || {})) if (u?.value?.isTexture) liveTex.add(u.value);
            if (m.map) liveTex.add(m.map);
          }
          for (const c of o.children) stack.push(c);
          if (due()) yield 'free: in use';
        }
        if (seen !== serial()) continue; // (something came while looking: look again)
      }
      if (due()) { yield 'free'; continue; }
      const g = todo.pop();
      if (g) {
        if ((g.index && liveBuf.has(g.index)) || Object.values(g.attributes).some((a) => liveBuf.has(a.data || a))) this.kept++;
        else g.dispose();
        continue;
      }
      const m = mats.pop();
      if (live.has(m)) continue;
      for (const u of Object.values(m.uniforms || {})) if (u?.value?.isTexture && !liveTex.has(u.value) && !u.value.isRenderTargetTexture && !u.value.userData?.shared) u.value.dispose();
      m.dispose();
    }
    // (the trees' instanced copies of their shapes: their sources too)
    if (!this.trees?.shareShapes) for (const b of this.trees?.local || []) for (const x of [b.core, b.detail]) x.source.dispose();
    this.trees?.plane?.dispose();
    this.group.clear();
    this.light?.dispose();
    this.light = null;
    this.city = this.raw = this.world = this.street = this.trees = this.colliders = this.graph = this.traffic = null;
    this.plan = this.lots = this.parked = this.surfaces = this.obstacles = this.signs = this.roofs = null;
  }
}

// ---------------------------------------------------------------- the solids of every district, as one
// The player walks and flies in world metres through whichever districts are loaded (two may touch or
// overlap): these answer as collide.js's Colliders and surfaces.js's Surfaces do, asking each district
// near the point in its own frame. list(): the districts to ask (ready ones).
const MARGIN = 80; // m outside a box that a district's buildings may still reach (outlines cross the box line)
function near(d, x, z) {
  const b = d.ds.bounds, lx = x - d.offset.x, lz = z - d.offset.z;
  return lx > b.x0 - MARGIN && lx < b.x1 + MARGIN && lz > b.z0 - MARGIN && lz < b.z1 + MARGIN;
}
export function worldColliders(list) {
  return {
    world: true,
    hit(x, z, y0, y1, r) {
      for (const d of list()) if (near(d, x, z) && d.colliders.hit(x - d.offset.x, z - d.offset.z, y0, y1, r)) return true;
      return false;
    },
    hitPoint(x, z, y0, y1) {
      for (const d of list()) if (near(d, x, z) && d.colliders.hitPoint(x - d.offset.x, z - d.offset.z, y0, y1)) return true;
      return false;
    },
    hitBox(x, z, h, a, s, y0, y1) {
      for (const d of list()) if (near(d, x, z) && d.colliders.hitBox(x - d.offset.x, z - d.offset.z, h, a, s, y0, y1)) return true;
      return false;
    },
    floor(x, z, y, step = 0.6) {
      let f = 0;
      for (const d of list()) if (near(d, x, z)) f = Math.max(f, d.colliders.floor(x - d.offset.x, z - d.offset.z, y, step));
      return f;
    },
  };
}
export function worldSurfaces(list) {
  return {
    heightAt(x, z, y, step = 1) {
      let h = 0;
      for (const d of list()) if (near(d, x, z)) h = Math.max(h, d.surfaces.heightAt(x - d.offset.x, z - d.offset.z, y, step));
      return h;
    },
  };
}
export function worldObstacles(list) {
  return {
    contacts(x, z, r, y, fn) {
      for (const d of list()) if (near(d, x, z)) d.obstacles.contacts(x - d.offset.x, z - d.offset.z, r, y, fn);
    },
  };
}
