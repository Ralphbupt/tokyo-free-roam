// Exports the city, exactly as the game builds it, for offline rendering in Blender.
// Usage: node tools/export-blender.mjs
// Output: export/city.glb   every static mesh, merged by kind, with the numbers the materials need
//         export/scene.json where the landmark models and trees go
//
// The game's own builders run here under Node (they only need three's maths, not a GPU), so Blender
// gets the same geometry the browser draws. What cannot travel is the shaders: tools/blender_scene.py
// rebuilds the materials from the per-vertex data written here.
//
// Per-vertex data, by mesh (glTF attribute -> meaning). Note Blender's importer stores v as 1 - v.
//   buildings, far_buildings (the rest of Tokyo)
//              COLOR_0 wall or roof colour · TEXCOORD_0 (window bays along the wall, height in m)
//              TEXCOORD_1 (this tier's base, top in m) · TEXCOORD_2 (building seed 0..1, 1 = roof)
//              TEXCOORD_3 (1 = glass façade, style code: style + 8 plant floor + 16 Times Square screens)
//              TEXCOORD_4 (the whole building's top in m, width of one bay in m)
//   roads, crossings, elevated
//              COLOR_0 · TEXCOORD_0 (across m, along m) · TEXCOORD_1 (stretch length m, lane width m)
//              TEXCOORD_2 (lanes, flags) · TEXCOORD_3 (edge line offset from the centre line m, kind)
//   tower_<id> (Tokyo Tower, Skytree: src/towers.js)
//              COLOR_0 paint · TEXCOORD_0 (night glow red, green) · TEXCOORD_1 (night glow blue, 0), linear,
//              the light the structure gives off at night (floodlit lattice, lit windows); 0 = none
//   rails_trackbed (src/rails.js): COLOR_0 · TEXCOORD_0 (across the track m, along it m; across = 99 off the bed),
//              from which Blender draws the sleepers and rails as the game's shader does
//   rails_structure, rails_platform: COLOR_0 only
//   signs_screens: TEXCOORD_0 (u, v) across the face · _1 (glow, kind) · _2 (width, height m) · _3 (seed, 0)
//   far_buildings (the rest of Tokyo, src/far-city.js): as buildings
//   far_ground, far_green, far_water, far_roads, far_canopy, far_towers: COLOR_0 only
//   everything else: COLOR_0 only
//
// FAR=0 leaves the far city out (a much smaller scene, for trying things). EXPORT_DIR picks the output folder.

import * as THREE from 'three';
import { AREA } from './area.mjs';
import { DRIVE_SIDE } from '../src/handedness.js';
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
import { buildCity } from '../src/city.js';
import { Colliders } from '../src/collide.js';
import { addRoofDetails } from '../src/roofs.js';
import { addBridgeStructures } from '../src/bridges.js';
import { fitMatrix } from '../src/landmarks.js';
import { treeLayout, TREE_MODELS } from '../src/trees.js';
import { RoadGraph } from '../src/traffic.js';
import { parkCars, CAR_TYPES } from '../src/cars.js';
import { addFarCity } from '../src/far-city.js';
import { addTowers } from '../src/towers.js';
import { addRails } from '../src/rails.js';
import { signTriangles, SIGN_ATLASES, SCREEN_ATLAS } from '../src/signs.js';
import { planStreet, bakeStreet, parkedCars } from '../src/street-furniture.js';
import { planLots, bakeStreetGround } from '../src/street-ground.js';
import { planTrains, trainShapes } from '../src/trains.js';

const OUT = process.env.EXPORT_DIR || 'export';
const WITH_FAR = process.env.FAR !== '0';
const city = JSON.parse(await readFile(AREA.cityFile, 'utf8'));
// PLATEAU LOD2 buildings (src/lod2.js): built into the 'buildings' mesh with the same per-vertex data
if (city.lod2) city.lod2Data = await readFile(`public/${city.lod2.file}`).then((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
const readManifest = async (kind) => {
  try {
    return JSON.parse(await readFile(`public/models/${kind}/manifest.json`, 'utf8'));
  } catch {
    return {};
  }
};
const landmarkFiles = await readManifest('landmarks'), treeFiles = await readManifest('trees'), carFiles = await readManifest('cars');

// ---------------------------------------------------------------- build, as the game does
const replaced = new Set(city.landmarks.map((l, i) => (landmarkFiles[l.id] ? i : -1)).filter((i) => i >= 0));
const cityScene = new THREE.Scene(), roofScene = new THREE.Scene(), bridgeScene = new THREE.Scene();
await buildCity(city, cityScene, () => {}, replaced);
addRoofDetails(roofScene, city.buildings, new Colliders(city.buildings), replaced);
addBridgeStructures(bridgeScene, city);

// ---------------------------------------------------------------- gather into merged meshes
// The game paints its flat layers in a fixed order at the same height. A path tracer needs them
// actually stacked, a centimetre apart (and whatever stands on a layer is raised to it: see "levels").
const LAYERS = { '-50': ['ground', 0], '-49': ['green', 0.01], '-48': ['water', 0.02], '-47': ['hard', 0.03], '-46': ['foot', 0.04], '-45': ['roads', 0.05], '-44': ['crossings', 0.06] };
const LEVELS = Object.fromEntries(Object.values(LAYERS));
const linear = (c) => Math.pow(Math.max(c, 0), 2.2); // the game's colours are display values
const bins = new Map();
const bin = (name, uvSets) => {
  if (!bins.has(name)) bins.set(name, { name, pos: [], nor: [], col: [], uv: Array.from({ length: uvSets }, () => []), idx: [], count: 0 });
  return bins.get(name);
};

function add(name, mesh, lift = 0) {
  const g = mesh.geometry, a = g.attributes, n = a.position.count;
  const marks = a.aMarkA && name !== 'foot', walls = !!a.aUv, glow = !!a.aGlow, trk = !!a.aTrk;
  const out = bin(name, walls ? 5 : marks ? 4 : glow ? 2 : trk ? 1 : 0);
  const instances = mesh.isInstancedMesh ? mesh.count : 1;
  const m = new THREE.Matrix4(), nm = new THREE.Matrix3(), v = new THREE.Vector3(), c = new THREE.Color();
  for (let k = 0; k < instances; k++) {
    if (mesh.isInstancedMesh) mesh.getMatrixAt(k, m);
    else m.identity();
    m.premultiply(mesh.matrixWorld);
    if (m.determinant() === 0) continue; // an instance the game has hidden
    nm.getNormalMatrix(m);
    let tr = 1, tg = 1, tb = 1;
    if (mesh.isInstancedMesh && mesh.instanceColor) {
      mesh.getColorAt(k, c);
      tr = c.r; tg = c.g; tb = c.b;
    }
    const base = out.count;
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(a.position, i).applyMatrix4(m);
      out.pos.push(v.x, v.y + lift, v.z);
      if (a.normal) v.fromBufferAttribute(a.normal, i).applyMatrix3(nm).normalize();
      else v.set(0, 1, 0);
      out.nor.push(v.x, v.y, v.z);
      if (a.aColor) out.col.push(linear(a.aColor.getX(i) * tr), linear(a.aColor.getY(i) * tg), linear(a.aColor.getZ(i) * tb), 1);
      else out.col.push(...(mesh.userData.colour || [1, 1, 1]), 1);
      if (walls) {
        out.uv[0].push(a.aUv.getX(i), a.aUv.getY(i));
        out.uv[1].push(a.aUv.getZ(i), a.aUv.getW(i));
        out.uv[2].push(a.aInfo.getX(i), a.aInfo.getY(i));
        out.uv[3].push(a.aInfo.getZ(i), Math.round(a.aInfo.getW(i) * 255));
        out.uv[4].push(a.aB.getX(i), a.aB.getY(i));
      } else if (marks) {
        out.uv[0].push(a.aMarkA.getX(i), a.aMarkA.getY(i));
        out.uv[1].push(a.aMarkA.getZ(i), a.aMarkA.getW(i));
        out.uv[2].push(a.aMarkB.getX(i), a.aMarkB.getY(i));
        out.uv[3].push(a.aMarkB.getZ(i), a.aMarkB.getW(i));
      } else if (glow) {
        out.uv[0].push(linear(a.aGlow.getX(i)), linear(a.aGlow.getY(i)));
        out.uv[1].push(linear(a.aGlow.getZ(i)), a.aKind ? a.aKind.getX(i) : 0);
      } else if (trk) out.uv[0].push(a.aTrk.getX(i), a.aTrk.getY(i));
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) out.idx.push(base + g.index.getX(i));
    else for (let i = 0; i < n; i++) out.idx.push(base + i);
    out.count += n;
  }
}

cityScene.updateMatrixWorld(true);
cityScene.traverse((o) => {
  if (!o.isMesh) return;
  const layer = LAYERS[String(o.renderOrder)];
  if (layer) {
    if (layer[0] === 'ground') {
      // the game's ground runs to the horizon; a tidy slab a little beyond the map is enough here
      // (beyond the map the outer city brings its own ground)
      const b = city.meta.bounds, m = 0, g = bin('ground', 0), at = g.count;
      g.pos.push(b.x0 - m, 0, b.z0 - m, b.x1 + m, 0, b.z0 - m, b.x1 + m, 0, b.z1 + m, b.x0 - m, 0, b.z1 + m);
      for (let i = 0; i < 4; i++) {
        g.nor.push(0, 1, 0);
        g.col.push(linear(150 / 255), linear(149 / 255), linear(145 / 255), 1);
      }
      g.idx.push(at, at + 2, at + 1, at, at + 3, at + 2);
      g.count += 4;
    } else add(layer[0], o, layer[1]);
  } else if (o.name === 'tokyostation') add('tokyostation', o); // src/station.js
  else if (o.geometry.attributes.aUv) add('buildings', o);
  else if (o.geometry.attributes.aMarkA) add('elevated', o);
});
roofScene.updateMatrixWorld(true);
roofScene.traverse((o) => o.isMesh && add('roofs', o));
bridgeScene.updateMatrixWorld(true);
bridgeScene.traverse((o) => o.isMesh && add('bridges', o));
// Tokyo Tower and Skytree, built and placed exactly as the game does (one mesh each)
const towerScene = new THREE.Scene(), towers = addTowers(towerScene, city);
towerScene.updateMatrixWorld(true);
for (const t of towers) t.traverse((o) => o.isMesh && add(`tower_${t.name}`, o));
// Railways: trackbeds, viaducts with their piers and masts, and platforms, as the game builds them
const railScene = new THREE.Scene(), railParts = addRails(railScene, city);
railScene.updateMatrixWorld(true);
for (const m of railParts.meshes) add(`rails_${m.userData.part}`, m);
// Street signs (src/signs.js), as the game places them: signs_vertical and signs_horizontal carry the
// pictures of export/signs/signs-v.png and signs-h.png in TEXCOORD_0; signs_screens the big screens (their
// first advert, from signs-h.png; the game plays moving pictures on them); signs_frames the bare metal
// (box sides and backs, brackets, billboard legs). TEXCOORD_1: (glow, kind) per vertex: glow scales the
// night emission (the picture's own colour); kind 0 vertical signboard, 1 window sign, 2 billboard, 3 screen.
for (const [part, t] of Object.entries(signTriangles(city))) {
  if (part === 'screens') continue; // (written below, with what Blender needs to play their programmes)
  const out = bin(`signs_${part}`, 2), base = out.count, frame = part === 'frames';
  const grey = frame ? linear(0.24) : 1;
  for (let i = 0; i < t.pos.length / 3; i++) {
    out.pos.push(t.pos[3 * i], t.pos[3 * i + 1], t.pos[3 * i + 2]);
    out.nor.push(t.nor[3 * i], t.nor[3 * i + 1], t.nor[3 * i + 2]);
    out.col.push(grey, grey, grey, 1);
    out.uv[0].push(t.uv[2 * i], 1 - t.uv[2 * i + 1]); // glTF's v runs down the image
    out.uv[1].push(t.uv1[2 * i], t.uv1[2 * i + 1]);
  }
  for (const i of t.idx) out.idx.push(base + i);
  out.count += t.pos.length / 3;
}

// The big screens' faces (kind 3, the box's front), for Blender to play adverts from signs-s.png on them as
// src/signs.js programme() does: TEXCOORD_0 (u, v) 0..1 across the face (glTF v flipped, as everywhere) ·
// TEXCOORD_1 (glow, kind) · TEXCOORD_2 (width, height m) · TEXCOORD_3 (seed, 0), the game's per-screen seed.
if (city.signs) {
  const d = city.signs.d, out = bin('signs_screens', 4);
  for (let i = 0; i < d.length; i += 10) {
    if (d[i] !== 3) continue;
    const [x, y, z, yaw, w, h, dp] = [d[i + 2], d[i + 3], d[i + 4], d[i + 5], d[i + 6], d[i + 7], d[i + 8]];
    const c = Math.cos(yaw), s = Math.sin(yaw), seed = (((x * 0.0137 + z * 0.0291) % 1) + 1) % 1, at = out.count;
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const lx = (u - 0.5) * w, ly = (v - 0.5) * h, lz = dp / 2; // the front face, +z of the box, turned by yaw about y
      out.pos.push(x + lx * c + lz * s, y + ly, z - lx * s + lz * c);
      out.nor.push(s, 0, c);
      out.col.push(1, 1, 1, 1);
      out.uv[0].push(u, 1 - v);
      out.uv[1].push(d[i + 9], 3);
      out.uv[2].push(w, h);
      out.uv[3].push(seed, 0);
    }
    out.idx.push(at, at + 1, at + 2, at, at + 2, at + 3);
    out.count += 4;
  }
}

// What stands in the streets and lies on them (src/street-furniture.js, src/street-ground.js), placed exactly
// as the game places it. street_<part> solids: COLOR_0 · TEXCOORD_0 a place in export/street/atlas.png
// (-1, -1: no picture; else colour x picture) · TEXCOORD_1 (light r, g) · TEXCOORD_2 (light b, how much
// of the light shows by day): emission = light (linear) x picture, x 1 at night, x (day value) by day.
// Signal lamps are lit as the junctions' clock has them at time 0 (the bake has them per frame).
// street_pavement, street_lots, street_paint: flat layers (see scene.json "street" for their patterns).
const streetData = await readFile(AREA.cityFile.replace(/\.json$/, '.street.json'), 'utf8').then(JSON.parse, () => null);
const streetLamps = [];
cityScene.traverse((o) => { if (o.isPoints) for (const v of o.geometry.attributes.position.array) streetLamps.push(v); });
const streetPlan = planStreet(city, { street: streetData, lamps: streetLamps });
const streetLots = planLots(city, streetData, { colliders: streetPlan.colliders });
function shapeInto(name, sh, lift = 0) {
  const out = bin(name, 3), base = out.count;
  for (let i = 0; i < sh.n; i++) {
    out.pos.push(sh.pos[3 * i], sh.pos[3 * i + 1] + lift, sh.pos[3 * i + 2]);
    out.nor.push(sh.nor[3 * i], sh.nor[3 * i + 1], sh.nor[3 * i + 2]);
    out.col.push(linear(sh.col[3 * i]), linear(sh.col[3 * i + 1]), linear(sh.col[3 * i + 2]), 1);
    const u = sh.uv[2 * i], v = sh.uv[2 * i + 1];
    out.uv[0].push(u >= 0 ? u : -1, u >= 0 ? 1 - v : -1); // glTF's v runs down the image
    out.uv[1].push(linear(sh.glow[4 * i]), linear(sh.glow[4 * i + 1]));
    out.uv[2].push(linear(sh.glow[4 * i + 2]), sh.glow[4 * i + 3]);
  }
  for (const i of sh.idx) out.idx.push(base + i);
  out.count += sh.n;
}
for (const [part, sh] of Object.entries(bakeStreet(streetPlan, 0))) shapeInto(`street_${part}`, sh);
{
  const g = bakeStreetGround(city, streetPlan, streetLots);
  // flat layers, as attributes: pavement (d from the kerb, along) (stretch length, pavement width) (flags, 0);
  // lots (u, v from the lot's corner) (L, W) (kind: 0 car park 1 school 2 shrine/temple 3 site 4 waste 5 track 7 granite square, seed)
  const flat = (name, geo, a, b, colour, lift) => {
    const out = bin(name, 3), base = out.count, P = geo.attributes.position, A = geo.attributes[a], B = geo.attributes[b];
    for (let i = 0; i < P.count; i++) {
      out.pos.push(P.getX(i), P.getY(i) + lift, P.getZ(i));
      out.nor.push(0, 1, 0);
      out.col.push(...colour.map(linear), 1);
      out.uv[0].push(A.getX(i), A.getY(i));
      out.uv[1].push(A.itemSize > 2 ? A.getZ(i) : B.getX(i), A.itemSize > 2 ? A.getW(i) : B.getY(i));
      out.uv[2].push(A.itemSize > 2 ? B.getX(i) : B.getZ(i), A.itemSize > 2 ? 0 : B.getW(i));
    }
    for (let i = 0; i < geo.index.count; i++) out.idx.push(base + geo.index.getX(i));
    out.count += P.count;
  };
  if (g.pavement.index?.count) flat('street_pavement', g.pavement, 'aWalk', 'aWalkF', [0.7, 0.68, 0.64], 0.055);
  if (g.lots.index?.count) flat('street_lots', g.lots, 'aLot', 'aLotB', [0.3, 0.3, 0.31], 0.005);
  if (g.paint.n) shapeInto('street_paint', g.paint, 0.065);
  if (g.solids.n) shapeInto('street_solids', g.solids);
}
console.log('street:', JSON.stringify(streetPlan.stats));
// the trains' four car shapes, at the origin, for Blender to place per frame from the bake
{
  const templates = [];
  for (const [name, sh] of Object.entries(trainShapes())) {
    const t = { name, pos: [], nor: [], col: [], uv: [[], [], []], idx: [], count: 0 };
    for (let i = 0; i < sh.n; i++) {
      t.pos.push(sh.pos[3 * i], sh.pos[3 * i + 1], sh.pos[3 * i + 2]);
      t.nor.push(sh.nor[3 * i], sh.nor[3 * i + 1], sh.nor[3 * i + 2]);
      t.col.push(linear(sh.col[3 * i]), linear(sh.col[3 * i + 1]), linear(sh.col[3 * i + 2]), 1);
      t.uv[0].push(linear(sh.glow[4 * i]), linear(sh.glow[4 * i + 1]));
      t.uv[1].push(linear(sh.glow[4 * i + 2]), sh.glow[4 * i + 3]);
      // lamp: 5 a window (dark glass by day, lit from inside at night); -1 the stripe (takes the line's colour)
      t.uv[2].push(sh.lamp[i], sh.lamp[i] < -0.5 ? 1 : 0);
    }
    for (const i of sh.idx) t.idx.push(i);
    t.count = sh.n;
    templates.push(t);
  }
  await mkdir(OUT, { recursive: true });
  await writeFile(`${OUT}/trains.glb`, writeGlb(templates));
}

// The rest of Tokyo around the district (src/far-city.js, from public/cities/<key>.far.json), as the game
// builds it. Its flat layers lie below the district's ground (y = 0), two centimetres apart (that far out,
// single precision cannot tell millimetres apart), so that where they reach under the district it covers them.
// Its street lights are points in the game: they go to scene.json (farLamps) for Blender to draw.
const farLamps = [];
if (WITH_FAR) {
  const farFile = AREA.cityFile.replace(/\.json$/, '.far.json');
  const farData = JSON.parse(await readFile(farFile, 'utf8'));
  const farScene = new THREE.Scene();
  const far = await addFarCity(farScene, city, farData);
  const FAR_LAYERS = {
    'Far ground': ['far_ground', -0.08], 'Far parks': ['far_green', -0.06], 'Far water': ['far_water', -0.04], 'Far roads': ['far_roads', -0.02],
    'Far tree crowns': ['far_canopy', 0], 'Tokyo Tower': ['far_towers', 0], 'Tokyo Skytree': ['far_towers', 0],
  };
  farScene.updateMatrixWorld(true);
  farScene.traverse((o) => {
    if (o.isPoints) for (const v of o.geometry.attributes.position.array) farLamps.push(+v.toFixed(1));
    if (!o.isMesh) return;
    if (o.geometry.attributes.aUv) return add('far_buildings', o);
    const layer = FAR_LAYERS[o.name];
    if (layer) add(layer[0], o, layer[1]);
    else console.log('  (far city: left out', o.name + ')');
  });
  console.log(`far city: ${far.stats.buildings.toLocaleString()} buildings, ${(farLamps.length / 3).toLocaleString()} street lights`);
} else console.log('far city: left out (FAR=0)');

// ---------------------------------------------------------------- write the GLB by hand
function writeGlb(meshes) {
  const chunks = [], views = [], accessors = [];
  let offset = 0;
  const push = (typed, target, type, compType, extra = {}) => {
    const bytes = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (bytes.length % 4)) % 4;
    views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, ...(target ? { target } : {}) });
    chunks.push(bytes, Buffer.alloc(pad));
    offset += bytes.length + pad;
    const per = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
    accessors.push({ bufferView: views.length - 1, componentType: compType, count: typed.length / per, type, ...extra });
    return accessors.length - 1;
  };
  const gltf = { asset: { version: '2.0', generator: 'manhattan export' }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], materials: [], accessors, bufferViews: views, buffers: [{}] };
  for (const mesh of meshes) {
    const pos = new Float32Array(mesh.pos);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i++) {
      if (pos[i] < min[i % 3]) min[i % 3] = pos[i];
      if (pos[i] > max[i % 3]) max[i % 3] = pos[i];
    }
    const attributes = {
      POSITION: push(pos, 34962, 'VEC3', 5126, { min, max }),
      NORMAL: push(new Float32Array(mesh.nor), 34962, 'VEC3', 5126),
      COLOR_0: push(new Float32Array(mesh.col), 34962, 'VEC4', 5126),
    };
    mesh.uv.forEach((uv, i) => (attributes[`TEXCOORD_${i}`] = push(new Float32Array(uv), 34962, 'VEC2', 5126)));
    const indices = push(new Uint32Array(mesh.idx), 34963, 'SCALAR', 5125);
    gltf.materials.push({ name: mesh.name, doubleSided: true });
    gltf.meshes.push({ name: mesh.name, primitives: [{ attributes, indices, material: gltf.materials.length - 1 }] });
    gltf.nodes.push({ name: mesh.name, mesh: gltf.meshes.length - 1 });
    gltf.scenes[0].nodes.push(gltf.nodes.length - 1);
  }
  gltf.buffers[0].byteLength = offset;
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const bin = Buffer.concat(chunks);
  const header = Buffer.alloc(12), jsonHead = Buffer.alloc(8), binHead = Buffer.alloc(8);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  jsonHead.writeUInt32LE(json.length, 0);
  jsonHead.writeUInt32LE(0x4e4f534a, 4);
  binHead.writeUInt32LE(bin.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHead, json, binHead, bin]);
}

await mkdir(OUT, { recursive: true });
// Each flat layer floats just above the ones below it. From street level the gap under its edge would be
// a black slit, so every outer edge gets a strip down to the ground in the layer's own colour.
function addSkirts(b) {
  const { pos, nor, col, uv, idx } = b;
  const key = (i) => Math.round(pos[3 * i] * 100) + ',' + Math.round(pos[3 * i + 2] * 100);
  const edges = new Map();
  for (let t = 0; t < idx.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const p = idx[t + e], q = idx[t + ((e + 1) % 3)], r = idx[t + ((e + 2) % 3)];
      const kp = key(p), kq = key(q);
      if (kp === kq) continue;
      const k = kp < kq ? kp + '|' + kq : kq + '|' + kp;
      const seen = edges.get(k);
      if (seen) seen.n++;
      else edges.set(k, { p, q, r, n: 1 });
    }
  let added = 0;
  for (const { p, q, r, n } of edges.values()) {
    if (n !== 1) continue;
    const ex = pos[3 * q] - pos[3 * p], ez = pos[3 * q + 2] - pos[3 * p + 2], l = Math.hypot(ex, ez);
    if (l < 0.02) continue;
    // (ez, -ex) is the way a strip wound p, q, q below, p below faces; it has to face away from the triangle
    const inward = ez * (pos[3 * r] - pos[3 * p]) - ex * (pos[3 * r + 2] - pos[3 * p + 2]) > 0;
    const sign = inward ? -1 : 1, at = b.count;
    for (const [from, y] of [[p, null], [q, null], [q, 0], [p, 0]]) {
      pos.push(pos[3 * from], y ?? pos[3 * from + 1], pos[3 * from + 2]);
      nor.push((sign * ez) / l, 0, (-sign * ex) / l);
      col.push(col[4 * from], col[4 * from + 1], col[4 * from + 2], col[4 * from + 3]);
      for (const set of uv) set.push(set[2 * from], set[2 * from + 1]);
    }
    if (inward) idx.push(at, at + 2, at + 1, at, at + 3, at + 2);
    else idx.push(at, at + 1, at + 2, at, at + 2, at + 3);
    b.count += 4;
    added++;
  }
  return added;
}
for (const name of ['green', 'water', 'hard', 'foot', 'roads', 'crossings']) {
  const b = bins.get(name);
  if (b) console.log(`  ${name}: ${addSkirts(b).toLocaleString()} edge strips`);
}

const meshes = [...bins.values()].filter((m) => m.count);
const glb = writeGlb(meshes);
await writeFile(`${OUT}/city.glb`, glb);

// ---------------------------------------------------------------- where the models go
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const landmarks = [];
for (const lm of city.landmarks) {
  const entry = landmarkFiles[lm.id];
  if (!entry) continue;
  const doc = await io.read(`public/models/landmarks/${entry.file}`);
  const box = getBounds(doc.getRoot().getDefaultScene() || doc.getRoot().listScenes()[0]);
  landmarks.push({ id: lm.id, file: `landmarks/${entry.file}`, height: lm.h || 100, matrix: fitMatrix(lm, box).toArray() });
}
const layout = treeLayout(city.trees, city.treeKinds), instances = [], tints = [];
for (let i = 0; i < city.trees.length / 3; i++) {
  const r = layout.rand[i];
  // x, z, size, species, turn (radians): the same as the game's close-up trees
  instances.push(city.trees[3 * i], city.trees[3 * i + 1], +(city.trees[3 * i + 2] * (0.92 + r * 0.2)).toFixed(3), layout.species[i], +(r * Math.PI * 2).toFixed(3));
  // the leaf tint the game gives it (tree-material.js treeTint, without the species' own colour, which the
  // models carry in their textures): darker blue-green for the shrine forests, warmer for ginkgo rows
  const b = layout.brightness[i], y = layout.yellow[i];
  tints.push(+(b * (1 + y * 0.2)).toFixed(3), +(b * (1 + y * 0.05)).toFixed(3), +(b * (1 - y * 0.32)).toFixed(3));
}
// parked cars, exactly where the game parks them, and every car type that has a model. Only the kinds in
// CAR_TYPES count: the manifest still lists the Manhattan taxi, school bus and US emergency vehicles,
// which are no longer used (see cars.js).
const carTypes = Object.keys(CAR_TYPES).filter((t) => carFiles[t]);
const parked = [];
for (const c of parkedCars(city, new RoadGraph(city.roads), streetPlan, streetLots)) { // kerbside and car parks, as the game parks them (street-furniture.js)
  const type = carTypes.indexOf(c.type);
  if (type < 0) continue;
  const paint = CAR_TYPES[c.type].tint ? [1, 1, 1] : c.tint; // models with their own livery are not repainted
  parked.push(+c.x.toFixed(2), +c.z.toFixed(2), +c.h.toFixed(3), type, paint[0], paint[1], paint[2]);
}
// street lamps (the game draws them as points of light at night)
// (those whose post could not stand anywhere but in the road are left out, as in the game: street-furniture.js)
const lamps = streetPlan.lampsKept.map((v) => +v.toFixed(2));

// What each tower's night light is meant to look like, for the Blender side (src/towers.js has the colours).
const TOWER_NIGHT = {
  tokyotower: {
    name: 'Landmark Light (winter)', strength: 1, uv: ['UVMap', 'UVMap.001'],
    note: 'sodium floodlights from the foot and on the structure: the whole lattice warm orange, white bands pale gold; Main Deck windows warm white; Top Deck a ring of white light; red aviation light at the top',
    lights: [{ what: 'top deck ring', y: 249.5, r: 9, colour: [1, 1, 1.05] }, { what: 'main deck windows', y: 149, r: 20, colour: [1, 0.88, 0.66] }],
  },
  skytree: {
    name: 'Iki', strength: 1, uv: ['UVMap', 'UVMap.001'],
    note: 'the core column lit pale blue, the lattice catching it; Tembo Deck and Galleria glass white; white light at the top',
    lights: [{ what: 'core', y0: 0, y1: 375, r: 4, colour: [0.55, 0.88, 1.28] }, { what: 'tembo deck', y: 345, r: 25, colour: [1, 1, 1.08] }, { what: 'galleria', y: 448, r: 17, colour: [1, 1, 1.08] }, { what: 'top', y: 632, r: 1.2, colour: [1, 1, 1.05] }],
  },
};
const scene = {
  // glTF / game axes: +x east, +y up, +z south. Matrices are column-major, in these axes.
  bounds: city.meta.bounds,
  levels: LEVELS, // how high each ground layer lies: cars stand on "roads", people on "foot"
  spawn: city.meta.spawn,
  // which side traffic keeps to, for the stop lines Blender paints (-1 left, as in Japan; see src/handedness.js)
  driveSide: DRIVE_SIDE,
  sun: [-0.38, 0.7, 0.6],
  // water polygons ({ p: outer ring, o: holes }, flat [x, z, ...] arrays), for anything that must stay off the rivers
  water: city.areas.filter((a) => a.k === 'water').map((a) => ({ p: a.p, o: a.o || [] })),
  landmarks,
  // every landmark's footprint box (centre x, z, length L along (cos a, sin a), width W, height h, m), so
  // Blender can dress particular buildings (Tokyo Station's red brick, blender_facade.DRESS) by where they stand
  landmarkBoxes: (city.landmarks || []).filter((l) => l.L && l.W).map(({ id, x, z, L, W, a, h }) => ({ id, x, z, L, W, a: a || 0, h })),
  // Tokyo Tower and Skytree: the mesh in city.glb holding each (already in place), where it stands, its
  // night light. glow: the per-vertex light in TEXCOORD_0/1 is the emission colour to use at night
  // (scaled by strength); lights: the few strong sources worth real lamps (deck windows, the top).
  towers: (city.towers || []).map((t) => ({ ...t, mesh: `tower_${t.id}`, glow: TOWER_NIGHT[t.id] })),
  lamps, // x, y, z of each
  farLamps, // x, y, z of each street light of the far city (empty with FAR=0)
  // street signs (meshes signs_vertical, signs_horizontal, signs_screens, signs_frames in city.glb): the
  // atlases their TEXCOORD_0 points into, relative to this file (glTF's convention, v down from the top
  // edge, so after Blender's import the picture is upright). At night a sign's picture is its light (emission = picture colour x glow); by day it is a printed
  // panel. Screens glow day and night.
  signs: { atlases: { vertical: SIGN_ATLASES[0], horizontal: SIGN_ATLASES[1], screens: SCREEN_ATLAS, posters: SIGN_ATLASES[1] }, screenProgramme: 1, count: city.signs ? city.signs.d.length / 10 : 0 },
  // street furniture and ground (meshes street_* in city.glb; src/street-furniture.js, street-ground.js)
  street: {
    atlas: 'street/atlas.png',
    // extra light on the ground at night (vending machines, bus shelters, lamps on utility poles): x, z, height, r, g, b
    lights: streetPlan.lights,
    // every signal head, in the order the bake's per-frame "signals" refer to: x, y, z, yaw, kind (0 vehicle, 1 pedestrian)
    signalHeads: [...streetPlan.head.items, ...streetPlan.pedHead.items].map((it, i) => (it.hidden ? null : [+it.x.toFixed(2), +it.y.toFixed(2), +it.z.toFixed(2), +it.yaw.toFixed(3), i < streetPlan.head.items.length ? 0 : 1])),
    // the trains (export/trains.glb: train_cab, train_car, shinkansen_cab, shinkansen_car at the origin, +z forward, rail head
    // at y = 0); per frame the bake lists each car; a route's stripe colour tints the faces with TEXCOORD_2.y = 1
    trains: { file: 'trains.glb', kinds: ['train_cab', 'train_car', 'shinkansen_cab', 'shinkansen_car'], routes: planTrains(city, streetData).routes.map((r) => ({ name: r.name, stripe: r.stripe, white: r.white })) },
    stats: streetPlan.stats,
  },
  cars: {
    // len, w: the size the game fits each model to; flip: its nose points +z in the file; ownColour: never repainted
    types: carTypes.map((t) => ({ id: t, file: `cars/${carFiles[t].file}`, len: CAR_TYPES[t].len, w: CAR_TYPES[t].w, flip: !!carFiles[t].flip, ownColour: !!CAR_TYPES[t].tint })),
    parked, // x, z, heading, type index, r, g, b
  },
  trees: {
    // one entry per tree model (species_individual, src/tree-geometry.js TREE_MODELS); instances' 4th value indexes it.
    // Each GLB has two materials, "bark" and "leaves" (alpha-masked leaf texture), and a _LEAF vertex attribute (1 on leaves).
    species: TREE_MODELS.map((m) => ({ id: m.id, height: m.height, file: treeFiles[m.id] ? `trees/${treeFiles[m.id].file}` : null })),
    instances,
    tints, // r, g, b per instance: multiplies the leaves' colour
  },
};
// the sign atlases travel with the export
await mkdir(`${OUT}/signs`, { recursive: true });
for (const f of [...SIGN_ATLASES, SCREEN_ATLAS]) await copyFile(`public/${f}`, `${OUT}/${f}`);
await mkdir(`${OUT}/street`, { recursive: true });
await copyFile('public/street/atlas.png', `${OUT}/street/atlas.png`);
// the big screens' pictures and the Ginza houses' name plates and strips (signs_facades; src/signs.js facade())
await copyFile('public/signs/signs-s.png', `${OUT}/signs/signs-s.png`);
await writeFile(`${OUT}/scene.json`, JSON.stringify(scene));

for (const m of meshes) console.log(`${m.name}: ${m.count.toLocaleString()} vertices, ${(m.idx.length / 3).toLocaleString()} triangles`);
console.log(`landmarks: ${landmarks.map((l) => l.id).join(', ') || '(none)'}`);
console.log(`towers: ${scene.towers.map((t) => `${t.id} (${t.mesh})`).join(', ') || '(none)'}`);
console.log(`trees: ${(instances.length / 5).toLocaleString()} of ${scene.trees.species.filter((s) => s.file).length} modelled species`);
console.log(`cars: ${(parked.length / 7).toLocaleString()} parked, ${carTypes.length} types; lamps: ${(lamps.length / 3).toLocaleString()}`);
console.log(`${OUT}/city.glb: ${(glb.length / 1e6).toFixed(1)} MB`);
