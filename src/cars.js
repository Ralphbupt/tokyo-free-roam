// Car models and their instanced rendering.
//
// Every car is one instance of a per-type mesh, in one of two levels of detail. Bodies are modelled
// in white and multiplied by a per-instance tint, so one mesh gives every paint colour.
// Parked cars are static and grouped into square chunks; moving cars are re-uploaded each frame.
//
// The shapes built here are simple stand-ins. loadModels() swaps a type's close-up shape for a real
// textured model when one exists; far away, cars stay as the stand-in.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { flatMaterial, glowMaterial, carMaterial } from './shaders.js';
import { DRIVE_SIDE } from './handedness.js';
import { smoothNormals, prepareModel, wheelGeometry, carBodyMaterial, wheelMaterial, wheelMatrices, rollWheels } from './car-parts.js';

// Model space: the car faces -z, sits on y = 0, and is centred on x and z.
// These are the only kinds that drive or park, in the game and in the Blender export (which both list
// them from here). public/models/cars/ also holds taxi, schoolbus, pickup, police, ambulance and firetruck
// models from the Manhattan original. They read as American (a yellow New York cab, a yellow school bus,
// US emergency liveries), so they are no longer used, but the files are kept. The taxi's livery is baked
// into its texture in yellow, which cannot be multiplied to a Tokyo taxi's black or navy: it comes out
// mustard brown with windows as dark as the body.
export const CAR_TYPES = {
  sedan: { len: 4.6, w: 1.85, h: 1.45 },
  suv: { len: 4.8, w: 1.95, h: 1.75 },
  van: { len: 5.3, w: 2.0, h: 2.1 },
  truck: { len: 7.6, w: 2.4, h: 3.2 },
  bus: { len: 12, w: 2.55, h: 3.1, tint: [1, 1, 1] },
};
const PAINT = [
  [22, [1, 1, 1]], [14, [0.75, 0.77, 0.8]], [16, [0.5, 0.52, 0.55]], [20, [0.15, 0.15, 0.17]], [8, [0.2, 0.28, 0.48]],
  [7, [0.72, 0.16, 0.14]], [5, [0.25, 0.45, 0.75]], [3, [0.2, 0.36, 0.27]], [3, [0.82, 0.76, 0.62]], [2, [0.42, 0.3, 0.22]],
];
const PAINT_TOTAL = PAINT.reduce((s, p) => s + p[0], 0);
export function paintFor(type, r) {
  if (CAR_TYPES[type].tint) return CAR_TYPES[type].tint;
  let t = r * (type === 'truck' || type === 'van' ? 52 : PAINT_TOTAL); // vans and trucks: white to grey only
  for (const [w, c] of PAINT) if ((t -= w) < 0) return c;
  return PAINT[0][1];
}

// ---------------------------------------------------------------- stand-in geometry
const WHITE = [236, 236, 236], GLASS = [38, 48, 60], TYRE = [24, 24, 27], BLUE = [40, 84, 152], GREY = [150, 152, 156];

function quad(o, p0, p1, p2, p3, col) {
  const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
  const wx = p3[0] - p0[0], wy = p3[1] - p0[1], wz = p3[2] - p0[2];
  let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
  const l = Math.hypot(nx, ny, nz) || 1;
  nx /= l; ny /= l; nz /= l;
  // corners are given so that the normal should point away from the car's centre line
  const cx = (p0[0] + p2[0]) / 2, cy = (p0[1] + p2[1]) / 2 - o.cy, cz = (p0[2] + p2[2]) / 2 - o.cz;
  const flip = nx * (cx - o.cx) + ny * cy + nz * cz < 0;
  if (flip) { nx = -nx; ny = -ny; nz = -nz; }
  const v = o.pos.length / 3;
  o.pos.push(...p0, ...p1, ...p2, ...p3);
  for (let i = 0; i < 4; i++) {
    o.nor.push(Math.round(nx * 127), Math.round(ny * 127), Math.round(nz * 127));
    o.col.push(...col);
  }
  if (flip) o.idx.push(v, v + 2, v + 1, v, v + 3, v + 2);
  else o.idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
}
// A box whose top face may be shorter than its base (zt0..zt1), which gives sloped windscreens.
function prism(o, x0, x1, y0, y1, z0, z1, col, zt0 = z0, zt1 = z1) {
  o.cx = (x0 + x1) / 2; o.cy = (y0 + y1) / 2; o.cz = (z0 + z1) / 2;
  quad(o, [x0, y0, z0], [x1, y0, z0], [x1, y1, zt0], [x0, y1, zt0], col); // front
  quad(o, [x0, y0, z1], [x1, y0, z1], [x1, y1, zt1], [x0, y1, zt1], col); // back
  quad(o, [x0, y0, z0], [x0, y0, z1], [x0, y1, zt1], [x0, y1, zt0], col); // left
  quad(o, [x1, y0, z0], [x1, y0, z1], [x1, y1, zt1], [x1, y1, zt0], col); // right
  quad(o, [x0, y1, zt0], [x1, y1, zt0], [x1, y1, zt1], [x0, y1, zt1], col); // top
}
function wheels(o, w, zs) {
  for (const z of zs)
    for (const s of [-1, 1]) {
      const x = s * (w / 2 - 0.11);
      prism(o, x - 0.13, x + 0.13, 0, 0.66, z - 0.33, z + 0.33, TYRE);
    }
}
function standIn(type, detailed) {
  const { len: L, w: W, h: H } = CAR_TYPES[type];
  const o = { pos: [], nor: [], col: [], idx: [], cx: 0, cy: 0, cz: 0 };
  const f = -L / 2, b = L / 2, x = W / 2;
  if (type === 'bus') {
    prism(o, -x, x, 0.32, 1.25, f, b, BLUE);
    prism(o, -x + 0.03, x - 0.03, 1.25, 2.3, f + 0.05, b - 0.05, GLASS);
    prism(o, -x, x, 2.3, H, f, b, WHITE);
    if (detailed) wheels(o, W, [f + 2.2, b - 2.6]);
  } else if (type === 'truck') {
    const cab = f + L * 0.27;
    prism(o, -x + 0.1, x - 0.1, 0.45, 1.5, f, cab, WHITE);
    prism(o, -x + 0.14, x - 0.14, 1.5, 2.45, f + 0.05, cab, GLASS, f + 0.5, cab);
    prism(o, -x, x, 0.85, H, cab + 0.15, b, WHITE);
    prism(o, -x + 0.3, x - 0.3, 0.45, 0.85, cab, b - 0.2, GREY);
    if (detailed) wheels(o, W, [f + 1.1, b - 2.4, b - 1.3]);
  } else if (type === 'van') {
    prism(o, -x, x, 0.3, 1.05, f, b, WHITE);
    prism(o, -x + 0.05, x - 0.05, 1.05, H, f + 0.75, f + 2.0, GLASS, f + 1.35, f + 2.0);
    prism(o, -x, x, 1.05, H, f + 2.0, b, WHITE);
    if (detailed) wheels(o, W, [f + 0.95, b - 1.05]);
  } else {
    const tall = type === 'suv';
    const belt = tall ? 1.0 : 0.82;
    prism(o, -x, x, 0.28, belt, f, b, WHITE);
    // glasshouse, then a thin painted roof on top of it
    const c0 = f + L * (tall ? 0.26 : 0.3), c1 = b - L * (tall ? 0.06 : 0.16);
    prism(o, -x + 0.1, x - 0.1, belt, H - 0.07, c0, c1, GLASS, c0 + 0.55, c1 - (tall ? 0.2 : 0.5));
    prism(o, -x + 0.16, x - 0.16, H - 0.07, H, c0 + 0.55, c1 - (tall ? 0.2 : 0.5), WHITE);
    if (detailed) wheels(o, W, [f + L * 0.19, b - L * 0.2]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(o.pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(o.nor), 3, true));
  geo.setAttribute('aColor', new THREE.BufferAttribute(new Uint8Array(o.col), 3, true));
  geo.setIndex(o.idx);
  return geo;
}

// Head- and tail-lights for one car, in a unit box (x and z in -0.5..0.5; the front is -z) scaled per
// car, with the light the headlamps throw on the road ahead. Colours are light added to the picture
// (see glowMaterial), brighter than white for the lamps themselves so that they glow.
function lightsGeometry() {
  const pos = [], col = [], idx = [];
  const lamp = (x, y, z, s, t, c) => {
    const v = pos.length / 3;
    pos.push(x - s, y - t, z, x + s, y - t, z, x + s, y + t, z, x - s, y + t, z);
    for (let i = 0; i < 4; i++) col.push(...c);
    idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
  };
  // White running lights with an amber corner, and L-shaped tail lenses.
  for (const side of [-1, 1]) {
    lamp(side * 0.33, 0.6, -0.505, 0.088, 0.031, [2.25, 2.22, 2.1]);
    lamp(side * 0.427, 0.59, -0.505, 0.014, 0.024, [1.65, 0.69, 0.12]);
    lamp(side * 0.346, 0.694, 0.505, 0.086, 0.021, [3.2, 0.12, 0.076]);
    lamp(side * 0.41, 0.634, 0.505, 0.022, 0.039, [2.52, 0.09, 0.056]);
  }
  // the beam on the road: a fan widening ahead of the car, brightest a few metres out
  const rows = [[-0.52, 0], [-0.95, 0.09], [-1.7, 0.07], [-2.8, 0.03], [-4.0, 0]], across = [[-1, 0], [-0.5, 0.7], [0, 1], [0.5, 0.7], [1, 0]];
  const first = pos.length / 3;
  for (const [r, [z, along]] of rows.entries())
    for (const [x, side] of across) {
      pos.push(x * (0.75 + 0.38 * r), 0.03, z);
      col.push(along * side, along * side * 0.93, along * side * 0.76);
    }
  for (let r = 0; r + 1 < rows.length; r++)
    for (let c = 0; c + 1 < across.length; c++) {
      const v = first + r * across.length + c;
      idx.push(v, v + across.length, v + 1, v + 1, v + across.length, v + across.length + 1);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(col), 3));
  geo.setIndex(idx);
  return geo;
}

// The shade a car casts straight down on the road (sky light blocked by the body), which keeps it on the
// ground rather than floating, by day and at night: a soft rounded patch, multiplied into the road.
// A unit square (x, z in -0.5..0.5) scaled per car; instanced or not.
export function contactShadowMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {},
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.SrcColorFactor,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
    vertexShader: /* glsl */ `
      varying vec2 vQ;
      void main() {
        vQ = position.xz * 2.0;
        vec4 p = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * p;
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vQ;
      void main() {
        vec2 q = abs(vQ);
        float d = length(max(q - vec2(0.55, 0.72), 0.0)) / 0.36;
        float occ = (1.0 - smoothstep(0.0, 1.0, d)) * (0.42 + 0.2 * (1.0 - smoothstep(0.0, 0.8, max(q.x, q.y))));
        gl_FragColor = vec4(vec3(1.0 - occ), 1.0);
      }`,
  });
}
export const contactShadowGeometry = () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0, 0.03, 0);

// ---------------------------------------------------------------- real models
// Merge everything in a loaded glTF scene into one geometry (position, normal, uv) and find its colour map.
export function bake(scene) {
  scene.updateMatrixWorld(true);
  const parts = [];
  let map = null;
  scene.traverse((o) => {
    if (!o.isMesh) return;
    let g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    if (g.index) g = g.toNonIndexed();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    parts.push(g);
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!map && m && m.map) map = m.map;
  });
  if (!parts.length) throw new Error('model has no meshes');
  if (map) {
    map.colorSpace = THREE.NoColorSpace; // colours are used as authored, like everything else here
    map.anisotropy = 4;
    map.needsUpdate = true;
  }
  return { geo: parts.length === 1 ? parts[0] : mergeGeometries(parts), map };
}

// Put a baked model into the game's car frame: nose towards -z, wheels on y = 0, centred, and sized
// to the type's nominal dimensions.
function normalise(scene, dims, flip) {
  const { geo, map } = bake(scene);
  geo.computeBoundingBox();
  const size = geo.boundingBox.getSize(new THREE.Vector3());
  if (size.x > size.z) geo.rotateY(Math.PI / 2);
  if (flip) geo.rotateY(Math.PI);
  geo.computeBoundingBox();
  const b = geo.boundingBox;
  geo.translate(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2);
  // Generated cars tend to be stubbier than real ones. Fit the width to the lane first, then allow a
  // slight lengthwise stretch towards the nominal length (not enough to make the wheels look oval).
  const L = b.max.z - b.min.z, W = b.max.x - b.min.x;
  const s = Math.min(dims.len / L, (dims.w * 1.06) / W);
  const stretch = Math.min(dims.len / (L * s), 1.12);
  geo.scale(s, s, s * stretch);
  return { geo, map };
}

// ---------------------------------------------------------------- instancing
const CHUNK = 250, NEAR = 170, CLOSE = 120, FAR = 1500, CAP = 640;
// the near look (real wheels) to NEAR_FULL m, dissolving into the whole model over the next NEAR_FADE m
const NEAR_FULL = 62, NEAR_FADE = 16, WHEEL_CAP = 2400;
const wheelM = [];
// a geometry for instancing, with each car's fade (see carBodyMaterial in car-parts.js)
const withFade = (geo) => {
  geo.setAttribute('aFade', new THREE.InstancedBufferAttribute(new Float32Array(CAP), 1).setUsage(THREE.DynamicDrawUsage));
  return geo;
};
const UNPAINTED = [1, 1, 1];
const m4 = new THREE.Matrix4(), s4 = new THREE.Matrix4(), tint = new THREE.Color();
const HIDE = new THREE.Matrix4().makeScale(0, 0, 0);
const tiltM = new THREE.Matrix4();
// (a car may carry ox, oz: the offset of the district whose traffic it is, src/district.js)
const place = (c) => {
  m4.makeRotationY(-c.h);
  if (c.pitch) m4.multiply(tiltM.makeRotationX(c.pitch));
  return m4.setPosition(c.x + (c.ox || 0), c.y || 0, c.z + (c.oz || 0));
};

export class Cars {
  constructor(scene) {
    this.scene = scene;
    this.material = flatMaterial();
    this.models = {};
    this.dynamic = {};
    for (const type of Object.keys(CAR_TYPES)) {
      this.models[type] = { hi: standIn(type, true), lo: standIn(type, false), material: this.material };
      const pair = {};
      for (const lod of ['hi', 'lo']) {
        const mesh = new THREE.InstancedMesh(this.models[type][lod], this.material, CAP);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.setColorAt(0, tint.setRGB(1, 1, 1));
        mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        mesh.count = 0;
        mesh.frustumCulled = false;
        scene.add(mesh);
        pair[lod] = mesh;
      }
      this.dynamic[type] = pair;
    }
    // real wheels on the near cars (car-parts.js): one instanced mesh per kind of wheel
    this.wheelMeshes = {};
    for (const kind of ['car', 'heavy']) {
      const geo = wheelGeometry(kind);
      geo.setAttribute('aFade', new THREE.InstancedBufferAttribute(new Float32Array(WHEEL_CAP), 1).setUsage(THREE.DynamicDrawUsage));
      const mesh = new THREE.InstancedMesh(geo, wheelMaterial(), WHEEL_CAP);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      scene.add(mesh);
      this.wheelMeshes[kind] = mesh;
    }
    this.shades = new THREE.InstancedMesh(contactShadowGeometry(), contactShadowMaterial(), CAP * 2);
    this.shades.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shades.count = 0;
    this.shades.frustumCulled = false;
    this.shades.renderOrder = 1;
    scene.add(this.shades);
    this.lights = new THREE.InstancedMesh(lightsGeometry(), glowMaterial(), CAP * 2);
    this.lights.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.lights.count = 0;
    this.lights.frustumCulled = false;
    scene.add(this.lights);
    this.chunks = new Map(); // the parked cars of the first set (tag '')
    this.chunkSets = new Map([['', this.chunks]]); // tag -> chunks: one set per district (world metres)
    this.parkedCount = 0;
    this.closeSet = new Set();
    this.closeList = [];
    this.tick = 0;
  }

  _instanced(geo, material) {
    const mesh = new THREE.InstancedMesh(geo, material, CAP);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, tint.setRGB(1, 1, 1));
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    return mesh;
  }

  // Load whichever real models exist (public/models/cars/manifest.json, written by tools/build-models.mjs).
  // They replace the close-up shape only; distant cars stay as the cheap stand-in. Returns the types loaded.
  async loadModels(base = '/models/cars/') {
    let manifest;
    try {
      const res = await fetch(base + 'manifest.json');
      if (!res.ok) return [];
      manifest = await res.json();
    } catch {
      return [];
    }
    const loader = new GLTFLoader();
    const loaded = [];
    // all fetched at once rather than one after another, then set up in the manifest's order
    const files = Object.entries(manifest).filter(([type]) => CAR_TYPES[type]);
    const gltfs = await Promise.allSettled(files.map(([, cfg]) => loader.loadAsync(base + cfg.file)));
    for (const [n, [type, cfg]] of files.entries()) {
      try {
        if (gltfs[n].status === 'rejected') throw gltfs[n].reason;
        const gltf = gltfs[n].value;
        const { geo, map } = normalise(gltf.scene, CAR_TYPES[type], cfg.flip);
        if (!map) throw new Error('model has no colour texture');
        const model = this.models[type];
        // (car-parts.js) smooth shading; then the near look: the moulded wheels cut out, number plates added,
        // and where its real wheels go. The far look keeps the moulded wheels.
        smoothNormals(geo);
        const near = prepareModel(geo, type);
        geo.setAttribute('aPlate', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3));
        model.hi = geo;
        model.near = near.body;
        model.wheels = near;
        model.hiMaterial = carBodyMaterial(map);
        // a model that comes with its own livery (the bus) must not be multiplied by the stand-in's paint
        model.ownColour = !!CAR_TYPES[type].tint;
        model.hiMaterial.uniforms.uOwn.value = model.ownColour ? 1 : 0;
        // the instanced meshes get their own copies of the geometry, with the per-car fade
        this.dynamic[type].hi.geometry = withFade(geo.clone());
        this.dynamic[type].hi.material = model.hiMaterial;
        this.dynamic[type].near = this._instanced(withFade(near.body.clone()), model.hiMaterial);
        loaded.push(type);
      } catch (err) {
        console.warn(`car model "${type}" not used:`, err.message);
      }
    }
    return loaded;
  }

  // list: [{ x, z, h, type, tint }] in world metres; tag: whose they are (a district's key), for dropParked
  buildParked(list, tag = '') {
    const groups = new Map();
    const chunks = this.chunkSets.get(tag) || new Map();
    this.chunkSets.set(tag, chunks);
    for (const car of list) {
      const k = Math.floor(car.x / CHUNK) * 4096 + Math.floor(car.z / CHUNK);
      let chunk = groups.get(k);
      if (!chunk) groups.set(k, (chunk = { x: 0, z: 0, n: 0, types: {}, cars: [] }));
      chunk.cars.push(car);
      chunk.x += car.x;
      chunk.z += car.z;
      chunk.n++;
    }
    for (const [k, chunk] of groups) {
      chunk.x /= chunk.n;
      chunk.z /= chunk.n;
      const byType = {};
      for (const car of chunk.cars) (byType[car.type] ||= []).push(car);
      for (const [type, cars] of Object.entries(byType)) {
        // one cheap stand-in mesh per chunk and type; the few cars near the camera are drawn in
        // full detail by drawDynamic instead (see refreshCloseUps)
        const mesh = new THREE.InstancedMesh(this.models[type].lo, this.material, cars.length);
        cars.forEach((car, i) => {
          mesh.setMatrixAt(i, place(car));
          mesh.setColorAt(i, tint.setRGB(car.tint[0], car.tint[1], car.tint[2]));
          car.slot = i;
          car.chunk = chunk;
        });
        mesh.computeBoundingSphere();
        mesh.visible = false;
        this.scene.add(mesh);
        chunk.types[type] = mesh;
      }
      chunks.set(k, chunk);
    }
    this.parkedCount = 0;
    for (const set of this.chunkSets.values()) for (const c of set.values()) this.parkedCount += c.n;
  }

  // Take a set of parked cars away (a district that is unloaded), and free their meshes.
  dropParked(tag) {
    const chunks = this.chunkSets.get(tag);
    if (!chunks) return;
    for (const chunk of chunks.values())
      for (const mesh of Object.values(chunk.types)) {
        mesh.removeFromParent();
        mesh.dispose();
      }
    for (const car of this.closeSet) if (car.chunk && [...chunks.values()].includes(car.chunk)) this.closeSet.delete(car);
    this.closeList = this.closeList.filter((car) => this.closeSet.has(car));
    if (tag === '') chunks.clear();
    else this.chunkSets.delete(tag);
    this.parkedCount = 0;
    for (const set of this.chunkSets.values()) for (const c of set.values()) this.parkedCount += c.n;
  }

  updateParked(cam) {
    for (const chunks of this.chunkSets.values())
      for (const chunk of chunks.values()) {
        const show = Math.hypot(chunk.x - cam.x, cam.y, chunk.z - cam.z) < FAR;
        for (const mesh of Object.values(chunk.types)) mesh.visible = show;
      }
    if (++this.tick % 12 === 0) this.refreshCloseUps(cam);
  }

  // Parked cars within CLOSE metres swap their stand-in for the full model (drawn with the moving cars).
  refreshCloseUps(cam) {
    const list = cam.y > 160 ? [] : this.parkedNear(cam.x, cam.z, CLOSE, []);
    const next = new Set(list);
    for (const car of this.closeSet) if (!next.has(car) && !car.gone) this._standIn(car, true);
    for (const car of list) if (!this.closeSet.has(car)) this._standIn(car, false);
    this.closeSet = next;
    this.closeList = list;
  }
  _standIn(car, on) {
    const mesh = car.chunk.types[car.type];
    mesh.setMatrixAt(car.slot, on ? place(car) : HIDE);
    mesh.instanceMatrix.needsUpdate = true;
  }

  // Parked cars within r of (x, z).
  parkedNear(x, z, r, out = []) {
    out.length = 0;
    const i0 = Math.floor((x - r) / CHUNK), i1 = Math.floor((x + r) / CHUNK);
    const j0 = Math.floor((z - r) / CHUNK), j1 = Math.floor((z + r) / CHUNK);
    for (const chunks of this.chunkSets.values())
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++) {
          const chunk = chunks.get(i * 4096 + j);
          if (!chunk) continue;
          for (const car of chunk.cars) if (!car.gone && (car.x - x) ** 2 + (car.z - z) ** 2 < r * r) out.push(car);
        }
    return out;
  }

  // Take a parked car off the kerb (it becomes a driven car).
  removeParked(car) {
    car.gone = true;
    this._standIn(car, false);
    const i = this.closeList.indexOf(car);
    if (i >= 0) this.closeList.splice(i, 1);
    this.closeSet.delete(car);
  }

  // cars: [{ type, tint, x, y, z, h }], re-uploaded every frame.
  // Three looks by distance: near (up to NEAR_FULL m) the body without its moulded wheels and with real
  // ones that roll and steer (car-parts.js); then, dissolving over NEAR_FADE m, the whole model; past NEAR
  // the cheap stand-in.
  drawDynamic(cars, cam, night) {
    for (const pair of Object.values(this.dynamic)) {
      pair.hi.count = pair.lo.count = 0;
      if (pair.near) pair.near.count = 0;
    }
    for (const w of Object.values(this.wheelMeshes)) w.count = 0;
    let lamps = 0, shades = 0;
    for (const c of this.closeList.length ? cars.concat(this.closeList) : cars) {
      const d2 = (c.x + (c.ox || 0) - cam.x) ** 2 + (c.z + (c.oz || 0) - cam.z) ** 2 + cam.y * cam.y;
      const close = d2 < NEAR * NEAR;
      const model = this.models[c.type], pair = this.dynamic[c.type];
      const paint = close && model.ownColour ? UNPAINTED : c.tint;
      place(c);
      // how much of the near look shows: 1 inside NEAR_FULL, 0 past NEAR_FULL + NEAR_FADE
      const d = Math.sqrt(d2), f = pair.near ? Math.max(0, Math.min(1, (NEAR_FULL + NEAR_FADE - d) / NEAR_FADE)) : 0;
      if (f > 0 && pair.near.count < CAP) {
        const mesh = pair.near, info = model.wheels, wheels = this.wheelMeshes[info.kind];
        mesh.setMatrixAt(mesh.count, m4);
        mesh.setColorAt(mesh.count, tint.setRGB(paint[0], paint[1], paint[2]));
        mesh.geometry.attributes.aFade.array[mesh.count++] = f;
        rollWheels(c, info.R);
        const n = wheelMatrices(info, c._steer, c._spin, wheelM);
        for (let k = 0; k < n && wheels.count < WHEEL_CAP; k++) {
          wheels.setMatrixAt(wheels.count, s4.multiplyMatrices(m4, wheelM[k]));
          wheels.geometry.attributes.aFade.array[wheels.count++] = f;
        }
      }
      if (f < 1) {
        const mesh = pair[close ? 'hi' : 'lo'];
        if (mesh.count >= CAP) continue;
        mesh.setMatrixAt(mesh.count, m4);
        mesh.setColorAt(mesh.count, tint.setRGB(paint[0], paint[1], paint[2]));
        if (close && mesh.geometry.attributes.aFade) mesh.geometry.attributes.aFade.array[mesh.count] = 2 + f; // (the far look: the pixels the near one leaves)
        mesh.count++;
      }
      if (close && shades < CAP * 2) {
        const t = CAR_TYPES[c.type];
        this.shades.setMatrixAt(shades++, s4.copy(m4).multiply(tiltM.makeScale(t.w + 0.5, 1, t.len + 0.7)));
      }
      if (night > 0.02 && !c.dark && !this.closeSet.has(c) && lamps < CAP * 2) { // (parked cars stand dark)
        const t = CAR_TYPES[c.type];
        this.lights.setMatrixAt(lamps++, m4.multiply(s4.makeScale(t.w, Math.min(t.h / 1.45, 1.5), t.len)));
      }
    }
    for (const pair of Object.values(this.dynamic))
      for (const mesh of [pair.hi, pair.lo, pair.near]) {
        if (!mesh) continue;
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor.needsUpdate = true;
        if (mesh.geometry.attributes.aFade) mesh.geometry.attributes.aFade.needsUpdate = true;
      }
    for (const w of Object.values(this.wheelMeshes)) {
      w.instanceMatrix.needsUpdate = true;
      w.geometry.attributes.aFade.needsUpdate = true;
    }
    this.shades.count = shades;
    this.shades.instanceMatrix.needsUpdate = true;
    this.lights.count = lamps;
    this.lights.visible = lamps > 0;
    this.lights.instanceMatrix.needsUpdate = true;
  }
}

// ---------------------------------------------------------------- kerbside parking
// Fills the kerbs of ordinary streets with parked cars, on the kerbs whose street has a parking strip there
// (e.layout, see road-layout.js: narrow streets park on one kerb or none). graph: RoadGraph (see traffic.js).
export function parkCars(graph, seed = 7) {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const list = [], p = { x: 0, y: 0, z: 0, h: 0 };
  for (const e of graph.edges) {
    if (e.cls === 0 || e.elevated || e.len < 34) continue;
    const fill = e.cls === 1 ? 0.5 : 0.68;
    for (const side of [1, -1]) {
      // side 1 is the kerb on the DRIVE_SIDE of the drawing direction (the forward traffic's), -1 the other.
      if (!(side === 1 ? e.layout.parkFwd : e.layout.parkRev)) continue;
      // Cars park facing the way the traffic beside them goes. On a two-way street each kerb belongs to
      // one direction: that direction's own DRIVE_SIDE (the left in Japan), so the two kerbs face opposite
      // ways. On a one-way street both kerbs face the one direction.
      const de = side === 1 || e.oneway ? e.fwd : e.rev;
      const lat = (e.oneway ? side * DRIVE_SIDE : DRIVE_SIDE) * (e.w / 2 - 1.12);
      for (let s = 13 + rnd() * 3; s < e.len - 13; s += 5.9 + rnd() * 0.9) {
        if (rnd() > fill) continue;
        graph.pose(de, s, lat, p);
        const r = rnd();
        const type = r < 0.5 ? 'sedan' : r < 0.8 ? 'suv' : r < 0.92 ? 'van' : 'sedan';
        list.push({ x: p.x, y: 0, z: p.z, h: p.h + (rnd() - 0.5) * 0.04, type, tint: paintFor(type, rnd()), dark: true });
      }
    }
  }
  return list;
}
