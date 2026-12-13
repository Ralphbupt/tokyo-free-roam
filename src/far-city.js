// The rest of Tokyo around the district: PLATEAU buildings, water, parks and main roads out to the
// horizon (public/cities/<key>.far.json, written by tools/far-city.mjs), and Tokyo Tower and Skytree.
//
// Buildings go through the same building material as the district's own, so day and night, lit windows
// and the haze all match; only their colours and facade styles are chosen here (lookOf: the districts' own
// palette and mix), because PLATEAU has heights and outlines but no materials.
// The ground layers are decals at y = 0 like the district's (city.js), drawn just before them so that
// where the two overlap at the seam the district's own wins.

import * as THREE from 'three';
import { buildingsMeshSteps } from './city.js';
import { pauses, whole, stepped } from './steps.js';
import { env, buildingMaterial, flatMaterial, waterMaterial, lightsMaterial, SHADER_COMMON } from './shaders.js';
import { NearWoods } from './near-woods.js';

const tick = () => new Promise((r) => setTimeout(r));
const hash = (a, b) => {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
};

// The far city's buildings take the same palette, the same mix by height and the same facade styles as the
// districts' and tiles' own buildings where OpenStreetMap says nothing of their walls (tools/build-city.mjs
// fallbackColour, styleOf), so that when a district or tile comes in over them (fade.js) the city keeps its
// tone: a building may change colour, the neighbourhood does not. (Measured on the tiles: low buildings
// were 10-18 % brighter out here, and the mid-rise had no glass at all.) PLATEAU gives no materials.
const PAL = {
  white: [0xe4e2dc, 0xdcd9d1, 0xe9e6de, 0xd3d1ca, 0xdfdcd2, 0xcfcdc8, 0xe6e1d6],
  beige: [0xd6ccb6, 0xcec3ab, 0xdbd2bf, 0xc6baa2, 0xd2c7b4, 0xbfb49e],
  grey: [0xa9a9a5, 0x9c9d9d, 0xb4b3ad, 0x8e9092, 0xbdbbb5, 0x84878a],
  brown: [0x8c7765, 0x7d6a5c, 0x9a8672, 0x6f6157, 0xa39080],
  dark: [0x5a5d60, 0x4c4f53, 0x66686a, 0x54514e],
  glass: [0x6f8ea3, 0x5f7f96, 0x7c9aa9, 0x53708a, 0x86a2ae, 0x4d6679, 0x6a8791],
  steel: [0x5c6468, 0x6b7378, 0x4b5257, 0x7a8287],
};
// [share, palette, glass] by height, as tools/build-city.mjs
const MIX = [
  [100, [[0.6, 'glass', 1], [0.16, 'steel', 1], [0.16, 'white', 0], [0.08, 'grey', 0]]],
  [45, [[0.38, 'glass', 1], [0.1, 'steel', 1], [0.26, 'white', 0], [0.16, 'grey', 0], [0.1, 'beige', 0]]],
  [15, [[0.1, 'glass', 1], [0.34, 'white', 0], [0.22, 'grey', 0], [0.18, 'beige', 0], [0.1, 'brown', 0], [0.06, 'dark', 0]]],
  [-1, [[0.4, 'white', 0], [0.2, 'beige', 0], [0.2, 'grey', 0], [0.12, 'brown', 0], [0.08, 'dark', 0]]],
];
// roofs of houses: grey or dark slate metal and tile, now and then a brown one
const HOUSE_ROOF = [0x6b6d70, 0x5d6166, 0x7c7d7c, 0x6f655c];
const pick = (list, r) => list[Math.floor(r * list.length) % list.length];
// tools/build-city.mjs styleOf
function styleOf(c, g, h, k) {
  const r = (c >> 16) & 255, gr = (c >> 8) & 255, b = c & 255;
  const l = 0.299 * r + 0.587 * gr + 0.114 * b, spread = Math.max(r, gr, b) - Math.min(r, gr, b);
  if (g) return l < 118 && spread < 26 ? 5 : h < 40 && k < 0.5 ? 4 : 3;
  if (h < 13) return 1;
  return h < 60 && k >= 0.68 ? 0 : 4;
}

// What a PLATEAU outline and height becomes: a building record as city.json has them (see tools/build-city.mjs:
// c colour, s seed 0..999, st facade style, g glass, rc roof colour).
// (x, z: world metres, so the same building looks the same whichever district's far city draws it)
function lookOf(h, x, z) {
  const ix = Math.round(x), iz = Math.round(z);
  const r = hash(ix, iz), r2 = hash(iz + 7, ix - 3), r3 = hash(ix * 3 + 1, iz * 5 + 2);
  const rec = { s: Math.floor(r3 * 1000) };
  const table = MIX.find(([above]) => h > above)[1];
  let acc = 0, row = table[table.length - 1];
  for (const t of table) if (r < (acc += t[0])) { row = t; break; }
  rec.c = pick(PAL[row[1]], r2);
  if (row[2]) rec.g = 1;
  rec.st = styleOf(rec.c, row[2], h, hash(ix * 5 + 3, iz * 7 + 1));
  if (h < 12 && !row[2] && r3 > 0.35) rec.rc = pick(HOUSE_ROOF, r);
  return rec;
}

// Buildings are grouped by direction and distance from the district so the renderer can skip what is
// behind the camera, and so no one mesh gets too big.
const SECTORS = 12;
const RINGS = [2000, 6000, Infinity];

// Which of the other districts' boxes a point lies in, as a key ('' for none, '2', '1,3'): the far city's
// buildings, lamps and crowns inside a district's box are hidden while that district is drawn in full.
// (a box may carry `minus`, boxes it does not claim: a tile's box less the districts' boxes, src/tiles.js)
const inside = (b, x, z) => x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1;
const bucketOf = (boxes, x, z) => {
  let k = '';
  for (let i = 0; i < boxes.length; i++) {
    if (inside(boxes[i].box, x, z) && !boxes[i].minus?.some((m) => inside(m, x, z))) k += (k ? ',' : '') + i;
  }
  return k;
};

async function farBuildings(scene, far, bounds, lamps, opts) {
  const { h, n, p } = far.buildings;
  const { boxes, ox, oz, slice, sliced } = opts;
  // built between frames (sliced): a breath every few ms, inside each mesh too; else (boot, the tools) as always
  const due = sliced ? pauses() : () => false;
  const groups = new Map();
  let at = 0;
  for (let i = 0; i < h.length; i++) {
    if (sliced ? due() : i % 4000 === 3999) await slice();
    const ring = new Array(2 * n[i]);
    let x = 0, z = 0;
    for (let k = 0; k < n[i]; k++) {
      x += p[at++];
      z += p[at++];
      ring[2 * k] = x / 10;
      ring[2 * k + 1] = z / 10;
    }
    const cx = ring[0], cz = ring[1];
    const d = Math.hypot(Math.max(bounds.x0 - cx, 0, cx - bounds.x1), Math.max(bounds.z0 - cz, 0, cz - bounds.z1));
    // the side streets between low buildings have lamps too: put one by every other building's corner
    if (d < 4000 && h[i] < 25 && hash(i, 77) < 0.5 && n[i] > 2) {
      const ax = ring[2] - ring[0], az = ring[3] - ring[1], bx = ring[ring.length - 2] - ring[0], bz = ring[ring.length - 1] - ring[1];
      const la = Math.hypot(ax, az) || 1, lb = Math.hypot(bx, bz) || 1;
      const lx = -(ax / la + bx / lb), lz = -(az / la + bz / lb);
      const lo = Math.hypot(lx, lz) || 1;
      lamps.push(cx + (lx / lo) * 3, 6, cz + (lz / lo) * 3);
    }
    const sector = Math.floor(((Math.atan2(cz, cx) / (2 * Math.PI) + 1) % 1) * SECTORS);
    // (which district box it stands in goes by its middle, as the districts' own files were cut: tools/plateau.mjs)
    let bucket = '';
    if (boxes.length) {
      let mx = 0, mz = 0;
      for (let k = 0; k < ring.length; k += 2) { mx += ring[k]; mz += ring[k + 1]; }
      bucket = bucketOf(boxes, (2 * mx) / ring.length, (2 * mz) / ring.length);
    }
    const key = (RINGS.findIndex((r) => d < r) * SECTORS + sector) + '|' + bucket;
    let list = groups.get(key);
    if (!list) groups.set(key, (list = []));
    list.bucket = bucket;
    list.push({ p: ring, h: h[i], ...lookOf(h[i], cx + ox, cz + oz), d });
  }
  const material = buildingMaterial();
  const meshes = [];
  for (const list of groups.values()) {
    await slice();
    // nearest the district first: seen from in or over it, nearer walls then hide what is behind them
    // before the (costly) facade shader runs for it
    list.sort((a, b) => a.d - b.d);
    const mesh = sliced ? await stepped(buildingsMeshSteps(list, material, due), slice) : whole(buildingsMeshSteps(list, material));
    mesh.name = 'Far buildings';
    // placed at its middle rather than at the origin, so that the renderer draws the meshes near to far
    mesh.geometry.computeBoundingSphere();
    const c = mesh.geometry.boundingSphere.center.clone();
    // (moved by hand: geometry.translate() also turns every normal through a matrix, a tenth of a second here)
    const pos = mesh.geometry.attributes.position.array;
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] -= c.x;
      pos[i + 1] -= c.y;
      pos[i + 2] -= c.z;
      if (i % 30000 === 0 && due()) await slice();
    }
    mesh.geometry.boundingSphere.center.set(0, 0, 0);
    mesh.geometry.boundingBox = null;
    mesh.position.copy(c);
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    // nothing reads these buffers back (no collisions or picking out here), so once they are on the
    // graphics card the copies in memory are let go: about 100 MB for Shibuya's surroundings
    const free = function () {
      this.array = null;
    };
    for (const attribute of Object.values(mesh.geometry.attributes)) attribute.onUpload(free);
    mesh.geometry.index.onUpload(free);
    mesh.userData.bucket = list.bucket;
    scene.add(mesh);
    meshes.push(mesh);
  }
  return meshes;
}

// ---------------------------------------------------------------- ground
// Parks here are mostly trees seen from above, so a deeper green than the district's lawns.
// wood, park, cemetery, grass, shrine or palace forest (see tools/far-city.mjs)
const GREEN = [[92, 136, 64], [104, 146, 74], [120, 136, 100], [122, 158, 88], [62, 98, 58]];

function trianglesMesh(tris, colourOf, material, order) {
  const count = tris.length / 2;
  const pos = new Float32Array(count * 3), col = new Uint8Array(count * 3), nor = new Int8Array(count * 3);
  for (let i = 0; i < count; i++) {
    pos[3 * i] = tris[2 * i];
    pos[3 * i + 2] = tris[2 * i + 1];
    nor[3 * i + 1] = 127;
    const c = colourOf(Math.floor(i / 3));
    col[3 * i] = c[0];
    col[3 * i + 1] = c[1];
    col[3 * i + 2] = c[2];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3, true));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3, true));
  const mesh = new THREE.Mesh(geo, material);
  mesh.renderOrder = order;
  mesh.frustumCulled = false; // decals: drawn without depth, in a fixed order
  return mesh;
}

// ---------------------------------------------------------------- tree crowns over the woods
// Near the district the woods and parks are not flat: a canopy of crowns stands over them, so the forests
// at the box edge go on past it. One mesh (one draw call): a height field on a jittered grid laid over the
// wooded green, the crowns about tree height, sinking to the flat green over the last stretch out. The
// grid starts at the box edge, where the canopy rises from the ground behind the district's own trees.
// The height field is for looking at from afar: within a few hundred metres of the viewer it sinks into the
// ground and real trees stand on the same wooded cells instead (near-woods.js; the crowns' grid is kept for it).
const CANOPY_CELL = 8; // m between crowns
const CANOPY_REACH = 2600, CANOPY_FADE = 900; // m from the box edge: the canopy is gone by the reach
// per green kind: the part of it under trees, crown height (m), colour (sRGB 0-255)
const CANOPY = [
  { share: 1, height: 14, colour: [46, 70, 38] }, // wood
  { share: 0.62, height: 12, colour: [52, 78, 40] }, // park: groves, the lawns open
  { share: 0.45, height: 11, colour: [52, 76, 42] }, // cemetery
  null, // grass
  { share: 1, height: 17, colour: [30, 48, 32] }, // shrine and palace forest: dark evergreen
];

function valueNoise(x, z, scale, salt) {
  const ix = Math.floor(x / scale), iz = Math.floor(z / scale);
  let u = x / scale - ix, v = z / scale - iz;
  u = u * u * (3 - 2 * u);
  v = v * v * (3 - 2 * v);
  const h = (a, b) => hash(a * 7 + salt, b * 13 - salt);
  return (h(ix, iz) * (1 - u) + h(ix + 1, iz) * u) * (1 - v) + (h(ix, iz + 1) * (1 - u) + h(ix + 1, iz + 1) * u) * v;
}

async function farCanopy(far, triKind, bounds, boxes = [], slice = async () => {}, due = null) {
  // (due: built between frames, a breath every few ms; else every 64 rows, as always)
  const every = (i) => (due ? due() : i % 64 === 63);
  const R = CANOPY_REACH;
  // the cells a little stretched so that the box edges are grid lines
  const SX = (bounds.x1 - bounds.x0) / Math.round((bounds.x1 - bounds.x0) / CANOPY_CELL);
  const SZ = (bounds.z1 - bounds.z0) / Math.round((bounds.z1 - bounds.z0) / CANOPY_CELL), S = (SX + SZ) / 2;
  const gx0 = bounds.x0 - Math.ceil(R / SX) * SX, gz0 = bounds.z0 - Math.ceil(R / SZ) * SZ;
  const nx = Math.ceil((bounds.x1 + R - gx0) / SX) + 1, nz = Math.ceil((bounds.z1 + R - gz0) / SZ) + 1;
  const kind = new Uint8Array(nx * nz); // green kind + 1 under each grid point, 0 for none
  // Fill the grid points inside each triangle of a list with a value (later triangles win, as drawn).
  const raster = async (tris, valueOf) => {
    for (let t = 0; t < tris.length / 6; t++) {
      if (due?.()) await slice();
      const value = valueOf(t);
      if (value < 0) continue;
      const ax = tris[6 * t], az = tris[6 * t + 1], bx = tris[6 * t + 2], bz = tris[6 * t + 3], cx = tris[6 * t + 4], cz = tris[6 * t + 5];
      const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - gx0) / SX)), i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - gx0) / SX));
      const j0 = Math.max(0, Math.ceil((Math.min(az, bz, cz) - gz0) / SZ)), j1 = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - gz0) / SZ));
      if (i0 > i1 || j0 > j1) continue;
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-9) continue;
      for (let i = i0; i <= i1; i++) {
        const x = gx0 + i * SX;
        for (let j = j0; j <= j1; j++) {
          const z = gz0 + j * SZ;
          const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d, l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
          if (l1 >= 0 && l2 >= 0 && l1 + l2 <= 1) kind[i * nz + j] = value;
        }
      }
    }
  };
  await raster(far.green, (t) => (CANOPY[triKind[t]] ? triKind[t] + 1 : 0));
  await slice();
  await raster(far.water, () => 0);
  await slice();

  // the crown height at each grid point (0: open ground)
  const height = new Float32Array(nx * nz);
  const edge = (x, z) => Math.hypot(Math.max(bounds.x0 - x, 0, x - bounds.x1), Math.max(bounds.z0 - z, 0, z - bounds.z1));
  for (let i = 0; i < nx; i++) {
    if (every(i)) await slice();
    for (let j = 0; j < nz; j++) {
      const k = kind[i * nz + j];
      if (!k) continue;
      const x = gx0 + i * SX, z = gz0 + j * SZ;
      if (x > bounds.x0 && x < bounds.x1 && z > bounds.z0 && z < bounds.z1) continue;
      const d = edge(x, z);
      if (d >= R) continue;
      const c = CANOPY[k - 1];
      // parks: groves where a slow noise field is high, open lawns where it is low
      if (c.share < 1 && valueNoise(x, z, 70, 3) * 0.75 + valueNoise(x, z, 23, 5) * 0.25 > c.share * 0.62 + 0.19) continue;
      const fade = Math.min(1, (R - d) / CANOPY_FADE);
      height[i * nz + j] = c.height * (0.6 + 0.3 * valueNoise(x, z, 15, 9) + 0.32 * hash(i, j)) * fade * fade * (3 - 2 * fade);
    }
  }

  // the cells that have any crown, two triangles each; the grid points jittered so no rows show
  const index = new Int32Array(nx * nz).fill(-1);
  const pos = [], col = [], idxOf = new Map(); // triangles by bucket (bucketOf)
  const vertex = (i, j) => {
    const g = i * nz + j;
    if (index[g] >= 0) return index[g];
    let x = gx0 + i * SX, z = gz0 + j * SZ;
    const onBox = x >= bounds.x0 - 0.01 && x <= bounds.x1 + 0.01 && z >= bounds.z0 - 0.01 && z <= bounds.z1 + 0.01;
    if (!onBox) {
      x += (hash(i * 3 + 1, j) - 0.5) * S * 0.7;
      z += (hash(i, j * 3 + 1) - 0.5) * S * 0.7;
    }
    // at the box edge the canopy starts at the ground (the district's trees stand in front of it); a point
    // under crowns next to open ground is a crown's edge, lower
    let h = onBox ? 0 : height[g];
    if (h > 0) {
      let open = 0;
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + a, jj = j + b;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= nz || height[ii * nz + jj] <= 0) open++;
      }
      h *= 1 - open * 0.16;
    }
    const c = CANOPY[Math.max(1, kind[g]) - 1] ?? CANOPY[0], tone = (0.88 + 0.24 * hash(j * 5 + 3, i)) * (0.62 + 0.45 * Math.min(1, h / c.height));
    pos.push(x, Math.max(h, 0.4), z);
    col.push(Math.min(255, c.colour[0] * tone), Math.min(255, c.colour[1] * tone), Math.min(255, c.colour[2] * tone));
    return (index[g] = pos.length / 3 - 1);
  };
  for (let i = 0; i + 1 < nx; i++) {
    if (every(i)) await slice();
    for (let j = 0; j + 1 < nz; j++) {
      const a = i * nz + j, b = a + nz;
      if (!(height[a] > 0 || height[a + 1] > 0 || height[b] > 0 || height[b + 1] > 0)) continue;
      const mx = gx0 + (i + 0.5) * SX, mz = gz0 + (j + 0.5) * SZ;
      if (mx > bounds.x0 && mx < bounds.x1 && mz > bounds.z0 && mz < bounds.z1) continue;
      const v00 = vertex(i, j), v01 = vertex(i, j + 1), v10 = vertex(i + 1, j), v11 = vertex(i + 1, j + 1);
      const bucket = boxes.length ? bucketOf(boxes, mx, mz) : '';
      let idx = idxOf.get(bucket);
      if (!idx) idxOf.set(bucket, (idx = []));
      idx.push(v00, v01, v10, v10, v01, v11);
    }
  }
  // what near-woods.js plants from: the crown height (in 1/8 m) and green kind of every grid point
  const grid = { gx0, gz0, SX, SZ, nx, nz, kind, height: new Uint8Array(nx * nz) };
  for (let g = 0; g < height.length; g++) {
    if (g % 65536 === 65535 && due?.()) await slice();
    grid.height[g] = Math.min(255, Math.round(height[g] * 8));
  }
  if (!idxOf.size) return { meshes: [], grid };
  // one geometry for the shape (normals from every triangle), then one mesh per bucket sharing its buffers
  if (due) await slice();
  const all = [].concat(...idxOf.values());
  const big = pos.length / 3 > 65535;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(new Uint8Array(col), 3, true));
  geo.setIndex(new THREE.BufferAttribute(big ? new Uint32Array(all) : new Uint16Array(all), 1));
  if (due) await slice();
  geo.computeVertexNormals();
  const material = sinkNear(flatMaterial({ surface: 6 }));
  const meshes = [];
  for (const [bucket, idx] of idxOf) {
    if (due?.()) await slice();
    const g = new THREE.BufferGeometry();
    for (const name of ['position', 'aColor', 'normal']) g.setAttribute(name, geo.attributes[name]);
    g.setIndex(new THREE.BufferAttribute(big ? new Uint32Array(idx) : new Uint16Array(idx), 1));
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, material);
    mesh.name = 'Far tree crowns';
    mesh.userData.bucket = bucket;
    meshes.push(mesh);
  }
  return { meshes, grid, material };
}

// The crowns sink into the ground near a point (uNear: x, z in world metres, then the radii where the sinking
// starts and ends) and are not drawn inside the first radius, where near-woods.js has planted trees.
function sinkNear(material) {
  material.uniforms.uNear = { value: new THREE.Vector4(0, 0, -2, -1) }; // (nowhere: everything at full height)
  const vs = material.vertexShader, fs = material.fragmentShader;
  const at = 'vec4 wp = modelMatrix * vec4(p, 1.0);';
  if (!vs.includes(at) || !fs.includes('void main() {')) return material; // (shaders.js changed: no sinking)
  material.vertexShader = 'uniform vec4 uNear;\n' + vs.replace(at, `${at}\n        wp.y *= smoothstep(uNear.z, uNear.w, distance(wp.xz, uNear.xy));`);
  material.fragmentShader = fs.replace('void main() {', 'uniform vec4 uNear;\n      void main() {\n        if (distance(vWorld.xz, uNear.xy) < uNear.z) discard;');
  return material;
}

const ROAD = [74, 76, 81];
// Main roads as flat ribbons, and their street lights. At night the ribbons glow faintly (the light the
// lamps throw on them, which the district gets from its baked street-light map).
function farRoads(scene, far, lamps) {
  const { w, n, p } = far.roads;
  const pos = [], idx = [];
  let at = 0;
  for (let r = 0; r < w.length; r++) {
    const hw = w[r] / 2, v0 = pos.length / 3, m = n[r];
    let carry = 25, side = 1;
    for (let i = 0; i < m; i++) {
      const x = p[at + 2 * i], z = p[at + 2 * i + 1];
      const a = i > 0 ? i - 1 : i, b = i < m - 1 ? i + 1 : i;
      let tx = p[at + 2 * b] - p[at + 2 * a], tz = p[at + 2 * b + 1] - p[at + 2 * a + 1];
      const l = Math.hypot(tx, tz) || 1;
      tx /= l;
      tz /= l;
      pos.push(x - tz * hw, 0, z + tx * hw, x + tz * hw, 0, z - tx * hw);
      if (i < m - 1) {
        const v = v0 + 2 * i;
        idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
        // a lamp every 45 m, both sides on the wide roads
        const x1 = p[at + 2 * i + 2], z1 = p[at + 2 * i + 3], len = Math.hypot(x1 - x, z1 - z);
        const nx = -(z1 - z) / (len || 1), nz = (x1 - x) / (len || 1);
        while (carry < len) {
          const t = carry / len, off = (hw + 0.8) * side;
          lamps.push(x + (x1 - x) * t + nx * off, 9, z + (z1 - z) * t + nz * off);
          if (hw > 6) side = -side;
          carry += 45;
        }
        carry -= len;
      }
    }
    at += 2 * m;
  }
  const count = pos.length / 3;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  const nor = new Int8Array(count * 3), col = new Uint8Array(count * 3);
  for (let i = 0; i < count; i++) {
    nor[3 * i + 1] = 127;
    col.set(ROAD, 3 * i);
  }
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3, true));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3, true));
  geo.setIndex(new THREE.BufferAttribute(count > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1));
  const mesh = new THREE.Mesh(geo, flatMaterial({ decal: true, doubleSide: true, emissive: [0.11, 0.08, 0.045], surface: 3 }));
  mesh.name = 'Far roads';
  mesh.renderOrder = -49.5;
  mesh.frustumCulled = false;
  scene.add(mesh);
  return mesh;
}

// The lamps: the same points as the district's street lights, sized for whatever picture is being drawn.
function farLamps(scene, lamps, bucket = '') {
  const lampGeo = new THREE.BufferGeometry();
  lampGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(lamps), 3));
  const lights = new THREE.Points(lampGeo, lightsMaterial());
  lights.userData.bucket = bucket;
  lights.name = 'Far street lights';
  lights.frustumCulled = false;
  const size = new THREE.Vector2();
  lights.onBeforeRender = (renderer, _scene, camera) => {
    const target = renderer.getRenderTarget();
    const high = target ? target.height : renderer.getDrawingBufferSize(size).y;
    lights.material.uniforms.uScale.value = high / (2 * Math.tan((camera.fov * Math.PI) / 360));
  };
  scene.add(lights);
  return lights;
}

// The ground between the far buildings: the district's paving colour at the seam, darkening over the first
// few hundred metres to the tone of a city of low roofs and narrow streets, and further out to the dark of
// a dense city seen from afar (the low buildings there are not drawn; what shows between the tall ones is
// mostly roofs in each other's shade). The vertices carry the colour, so the grid is fine near the seam.
const GROUND = [150, 149, 145], CITY_FLOOR = [124, 122, 117], CITY_FAR = [64, 64, 64];
function farGround(scene, bounds, reach) {
  const steps = () => {
    const out = [];
    for (let d = 0; ; ) {
      out.push(d);
      if (d >= reach) break;
      d = Math.min(reach, d + (d < 800 ? 100 : d < 3000 ? 400 : 2000));
    }
    return out;
  };
  const out = steps();
  const xs = [...out.slice(1).reverse().map((d) => bounds.x0 - d), bounds.x0, bounds.x1, ...out.slice(1).map((d) => bounds.x1 + d)];
  const zs = [...out.slice(1).reverse().map((d) => bounds.z0 - d), bounds.z0, bounds.z1, ...out.slice(1).map((d) => bounds.z1 + d)];
  // the box's own sides, split so the vertices along the seam match the grid outside it
  const split = (a, b) => {
    const k = Math.max(1, Math.round((b - a) / 100)), o = [];
    for (let i = 1; i < k; i++) o.push(a + ((b - a) * i) / k);
    return o;
  };
  const gx = [...xs.slice(0, out.length), ...split(bounds.x0, bounds.x1), ...xs.slice(out.length)];
  const gz = [...zs.slice(0, out.length), ...split(bounds.z0, bounds.z1), ...zs.slice(out.length)];
  const pos = [], col = [], idx = [];
  const colourAt = (x, z) => {
    const d = Math.hypot(Math.max(bounds.x0 - x, 0, x - bounds.x1), Math.max(bounds.z0 - z, 0, z - bounds.z1));
    const t = Math.min(1, d / 700), e = t * t * (3 - 2 * t), f = Math.min(1, Math.max(0, (d - 700) / 1800));
    // patches of darker and lighter neighbourhoods
    const j = (hash(Math.round(x / 100), Math.round(z / 100)) - 0.5) * 16 * e;
    return GROUND.map((g, k) => Math.round(g + (CITY_FLOOR[k] - g) * e + (CITY_FAR[k] - CITY_FLOOR[k]) * f + j));
  };
  const at = (i, j) => i * gz.length + j;
  for (const x of gx) for (const z of gz) {
    pos.push(x, 0, z);
    col.push(...colourAt(x, z));
  }
  for (let i = 0; i + 1 < gx.length; i++)
    for (let j = 0; j + 1 < gz.length; j++) {
      const mx = (gx[i] + gx[i + 1]) / 2, mz = (gz[j] + gz[j + 1]) / 2;
      if (mx > bounds.x0 && mx < bounds.x1 && mz > bounds.z0 && mz < bounds.z1) continue; // the district has its own
      idx.push(at(i, j), at(i, j + 1), at(i + 1, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1));
    }
  const count = pos.length / 3, nor = new Int8Array(count * 3);
  for (let i = 0; i < count; i++) nor[3 * i + 1] = 127;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3, true));
  geo.setAttribute('aColor', new THREE.BufferAttribute(new Uint8Array(col), 3, true));
  geo.setIndex(new THREE.BufferAttribute(count > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1));
  const mesh = new THREE.Mesh(geo, flatMaterial({ decal: true, doubleSide: true, surface: 1 }));
  mesh.name = 'Far ground';
  mesh.renderOrder = -49.9;
  mesh.frustumCulled = false;
  scene.add(mesh);
  return mesh;
}

// ---------------------------------------------------------------- Tokyo Tower and Skytree
// Both are seen from kilometres away, so each is a handful of tapering rings: a square lattice tower for
// Tokyo Tower, a round shaft for Skytree, with their observation decks and antennas. The lattice is cut out
// in the shader where it is big enough on screen to show. Haze is thinner up there than at street level, so
// the upper parts keep more of their colour than a building at the same distance.
function towerMaterial(kind) {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uKind: { value: kind } },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute vec2 aPart;  // x: 0 lattice, 1 deck (glazed), 2 solid; y: across the face (m), signed
      varying vec3 vWorld, vNormal, vColor;
      varying vec2 vPart;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz; vNormal = normalize(mat3(modelMatrix) * normal); vColor = aColor; vPart = aPart;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${SHADER_COMMON}
      uniform float uKind;
      varying vec3 vWorld, vNormal, vColor;
      varying vec2 vPart;
      void main() {
        vec3 n = normalize(vNormal);
        if (!gl_FrontFacing) n = -n;
        float y = vWorld.y, across = vPart.y, part = vPart.x;
        float dist = length(cameraPosition - vWorld);
        // lattice: diagonal bracing between the corner members, in panels about as tall as the face is wide
        if (part < 0.5) {
          float panel = uKind < 0.5 ? 9.0 : 7.0;
          vec2 q = vec2(across / panel, y / panel);
          vec2 g = abs(fract(vec2(q.x + q.y, q.x - q.y) * 0.5) - 0.5);
          float member = min(g.x, g.y);
          float px = fwidth(q.y);
          // only where a panel is more than a few pixels across; further off the face reads as solid
          float show = clamp(1.6 - px * 6.0, 0.0, 1.0);
          if (show > 0.0 && member > 0.1 + px && fract(q.y) > 0.12) discard;
          // Tokyo Tower stands on four legs: arches cut into each face below the first platform
          if (uKind < 0.5 && y < 48.0) {
            float open = (30.0 - y * 0.42) * sqrt(max(0.0, 1.0 - pow(y / 48.0, 2.0)));
            if (abs(across) < open) discard;
          }
        }
        vec3 col = vColor;
        float sun = max(dot(n, uSunDir), 0.0);
        vec3 light = mix(uGndCol, uSkyCol, n.y * 0.5 + 0.5) + uSunCol * sun;
        col *= light;
        // decks: a band of windows, dark glass by day and lit at night
        float glazed = step(0.5, part) * step(part, 1.5);
        vec3 glow;
        if (uKind < 0.5) glow = mix(vec3(1.0, 0.42, 0.12), vec3(1.0, 0.86, 0.62), step(-0.4, vColor.b - vColor.r)) * 0.9; // the white bands glow paler
        else glow = mix(vec3(0.42, 0.6, 0.86), vec3(0.85, 0.92, 1.0), smoothstep(120.0, 520.0, y)) * 0.62; // pale blue, whiter towards the top
        glow = mix(glow, vec3(1.0, 0.92, 0.78) * 1.3, glazed);
        col = mix(col, mix(vec3(0.16, 0.19, 0.23) * light + vec3(0.05), col, 0.15), glazed * (1.0 - uNight));
        col = mix(col, glow, uNight * 0.92);
        // thinner haze higher up
        float d = dist * uFogDensity * mix(1.0, 0.55, smoothstep(40.0, 400.0, y));
        col = mix(col, hazeAt(normalize(vWorld - cameraPosition)), 1.0 - exp(-d * d));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

// A tower as stacked rings. profile: [[y, radius, colour, part], ...]; each band between one entry and the
// next takes that entry's colour and part. sides: 4 (square, faces square to the axes) or more (round).
function lathe(profile, sides, x, z, kind) {
  const pos = [], nor = [], col = [], part = [], idx = [];
  const corner = (k, r) => {
    const a = sides === 4 ? Math.PI / 4 + (k * Math.PI) / 2 : (k * 2 * Math.PI) / sides;
    return [Math.cos(a) * r, Math.sin(a) * r];
  };
  const quad = (a0, a1, b0, b1, y0, y1, c, kindOfPart, flat = false) => {
    // a: the ring at y0, b: the ring at y1 (corner pairs); flat: a horizontal annulus
    const v = pos.length / 3;
    const w0 = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]) / 2, w1 = Math.hypot(b1[0] - b0[0], b1[1] - b0[1]) / 2;
    pos.push(x + a0[0], y0, z + a0[1], x + a1[0], y0, z + a1[1], x + b1[0], y1, z + b1[1], x + b0[0], y1, z + b0[1]);
    // sides face outwards (the taper is too slight to matter for the light); ledges face up
    const midx = (a0[0] + a1[0]) / 2, midz = (a0[1] + a1[1]) / 2, l = Math.hypot(midx, midz) || 1;
    const [nx, ny, nz] = flat ? [0, 1, 0] : [midx / l, 0, midz / l];
    for (let k = 0; k < 4; k++) {
      nor.push(nx, ny, nz);
      col.push(...c);
    }
    part.push(kindOfPart, -w0, kindOfPart, w0, kindOfPart, w1, kindOfPart, -w1);
    idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
  };
  for (let i = 0; i + 1 < profile.length; i++) {
    const [y0, r0, c, kp] = profile[i], [y1, r1] = profile[i + 1];
    for (let k = 0; k < sides; k++) {
      const a0 = corner(k, r0), a1 = corner(k + 1, r0), b0 = corner(k, r1), b1 = corner(k + 1, r1);
      if (y1 > y0) quad(a0, a1, b0, b1, y0, y1, c, kp);
      else quad(a0, a1, b0, b1, y0, y1 + 0.001, c, 2, true); // a step in the profile: a ledge
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(col), 3));
  geo.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(part), 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return new THREE.Mesh(geo, towerMaterial(kind));
}

const ORANGE = [0.93, 0.36, 0.12], WHITE = [0.93, 0.92, 0.88], DECK = [0.85, 0.86, 0.86];
function tokyoTower(x, z) {
  // half-widths of the square section (m), from the published profile: 80 m square at the foot,
  // the main deck at 145-155 m, the top deck at 223-250 m, the antenna to 333 m.
  const whiteBands = [[80, 112], [175, 190], [205, 216], [262, 271], [286, 294], [309, 316]];
  const colourAt = (y) => (whiteBands.some(([a, b]) => y >= a && y < b) ? WHITE : ORANGE);
  const shaft = (y) => 40 * Math.pow(1 - y / 333, 2.1) + 1.2;
  const prof = [];
  const levels = [0, 20, 48, 64, 80, 112, 140];
  for (const y of levels) prof.push([y, shaft(y), colourAt(y + 1), 0]);
  // main deck
  prof.push([143, shaft(143), DECK, 2], [143, 19, DECK, 2], [145, 19, DECK, 1], [156, 19, DECK, 2], [158, 18, DECK, 2], [158, shaft(158), ORANGE, 0]);
  for (const y of [175, 190, 205, 216]) prof.push([y, shaft(y), colourAt(y + 1), 0]);
  // top deck
  prof.push([223, shaft(223), DECK, 2], [223, 8, DECK, 2], [226, 8, DECK, 1], [236, 8, DECK, 2], [238, 6, ORANGE, 2], [250, 4.2, ORANGE, 2]);
  // antenna, banded
  for (const y of [250, 262, 271, 286, 294, 309, 316]) prof.push([y, Math.max(0.6, 3 * (1 - (y - 250) / 100)), colourAt(y + 0.5), 2]);
  prof.push([333, 0.4, WHITE, 2]);
  return lathe(prof, 4, x, z, 0);
}

const SKY_WHITE = [0.97, 0.99, 1.0], SKY_DECK = [0.88, 0.9, 0.93];
function skytree(x, z) {
  const r = (y) => 33 - 19 * Math.pow(y / 450, 0.85);
  const prof = [];
  for (const y of [0, 60, 130, 210, 290]) prof.push([y, r(y), SKY_WHITE, 0]);
  // Tembo Deck, 340-360 m: a wide drum
  prof.push([335, r(335), SKY_DECK, 2], [335, 22, SKY_DECK, 2], [340, 23, SKY_DECK, 1], [358, 23, SKY_DECK, 2], [362, 21, SKY_DECK, 2], [366, r(366), SKY_WHITE, 0]);
  for (const y of [400, 435]) prof.push([y, r(y), SKY_WHITE, 0]);
  // Tembo Galleria, 445-452 m
  prof.push([441, r(441), SKY_DECK, 2], [441, 17, SKY_DECK, 2], [444, 17.5, SKY_DECK, 1], [453, 17.5, SKY_DECK, 2], [456, r(456), SKY_WHITE, 0]);
  prof.push([480, 12.5, SKY_WHITE, 0], [497, 11.5, SKY_WHITE, 2], [497, 6, SKY_WHITE, 2], [560, 4.5, SKY_WHITE, 0], [620, 3, SKY_WHITE, 2], [634, 1.2, SKY_WHITE, 2]);
  return lathe(prof, 12, x, z, 1);
}

// ---------------------------------------------------------------- everything
// far: the parsed .far.json. Returns what it made (for measuring and for the console).
// opts (for a world of several districts, src/datasets.js): offset { x, z } where this far city's district
// sits in the world (its meshes go in group.root, placed there); boxes: [{ key, box }] the other districts'
// boxes in this district's metres, whose far buildings, lamps, crowns and towers are kept apart so that they
// can be hidden while that district is drawn in full (setShown); slice: an async breath between steps;
// sliced: built between frames, so a breath every few ms inside the long loops too (steps.js).
export async function addFarCity(scene, city, far, onProgress = () => {}, opts = {}) {
  const bounds = city.meta.bounds;
  const boxes = opts.boxes || [], slice = opts.slice || tick;
  const ox = opts.offset?.x || 0, oz = opts.offset?.z || 0;
  const root = new THREE.Group();
  root.name = `Far city of ${far.meta?.key || city.meta.key}`;
  root.position.set(ox, 0, oz);
  root.visible = !opts.hidden; // (built out of sight, to be swapped for another far city at once: main.js)
  scene.add(root);
  scene = root;
  const group = { root, buildings: [], ground: [], towers: [], crowns: [], lamps: [] };
  onProgress('铺设远处的城市…');
  // green, in the order the file gives (big areas first, smaller ones inside them drawn over them)
  const kinds = far.greenKinds, triKind = new Uint8Array(far.green.length / 6);
  for (let i = 0, t = 0; i < kinds.length; i += 2) triKind.fill(kinds[i], t, (t += kinds[i + 1]));
  const tone = (i) => {
    const c = GREEN[triKind[i]], j = (hash(triKind[i] * 31 + 7, Math.floor(far.green[6 * i] / 300)) - 0.5) * 10;
    return [c[0] + j, c[1] + j, c[2] + j * 0.6];
  };
  const green = trianglesMesh(far.green, tone, flatMaterial({ decal: true, doubleSide: true, surface: 2 }), -49.7);
  const water = trianglesMesh(far.water, () => [0, 0, 0], waterMaterial(), -49.6);
  green.name = 'Far parks';
  water.name = 'Far water';
  scene.add(green, water);
  const lamps = [];
  const ground = farGround(scene, bounds, far.meta.reach);
  const roads = farRoads(scene, far, lamps);
  group.ground.push(ground, green, water, roads);
  await slice();
  const due = opts.sliced ? pauses() : null;
  const canopy = await farCanopy(far, triKind, bounds, boxes, slice, due);
  for (const mesh of canopy.meshes) {
    scene.add(mesh);
    group.crowns.push(mesh);
  }
  // real trees on the wooded cells near the viewer, in place of the crowns' height field (near-woods.js)
  group.near = new NearWoods({ root, grid: canopy.grid, material: canopy.material, roads: far.roads, bounds, boxes, offset: { x: ox, z: oz }, ...opts.near });
  await slice();
  onProgress(`建造远处的楼宇 ${far.buildings.h.length.toLocaleString()} 栋…`);
  await slice();
  group.buildings = await farBuildings(scene, far, bounds, lamps, { boxes, ox, oz, slice, sliced: !!opts.sliced });
  // the lamps, a set per bucket
  const byBucket = new Map();
  for (let i = 0; i < lamps.length; i += 3) {
    if (due?.()) await slice();
    const k = boxes.length ? bucketOf(boxes, lamps[i], lamps[i + 2]) : '';
    let l = byBucket.get(k);
    if (!l) byBucket.set(k, (l = []));
    l.push(lamps[i], lamps[i + 1], lamps[i + 2]);
  }
  for (const [k, l] of byBucket) group.lamps.push(farLamps(scene, l, k));
  group.ground.push(...group.lamps);
  // A tower inside this district is drawn in full by src/towers.js; the skyline silhouette is for the others.
  const b0 = city.meta.bounds;
  for (const t of far.towers) {
    if (t.x > b0.x0 && t.x < b0.x1 && t.z > b0.z0 && t.z < b0.z1) continue;
    const mesh = t.id === 'tokyo-tower' ? tokyoTower(t.x, t.z) : t.id === 'skytree' ? skytree(t.x, t.z) : null;
    if (!mesh) continue;
    mesh.name = t.id === 'tokyo-tower' ? 'Tokyo Tower' : 'Tokyo Skytree';
    mesh.userData.bucket = boxes.length ? bucketOf(boxes, t.x, t.z) : '';
    scene.add(mesh);
    group.towers.push(mesh);
  }
  group.boxes = boxes;
  group.stats = { buildings: far.buildings.h.length, lamps: lamps.length / 3, crownTriangles: group.crowns.reduce((n, m) => n + m.geometry.index.count / 3, 0) };
  return group;
}

// Which of a far city's meshes to draw. settings: { on (graphics.far), range (graphics.farRange, m from the
// district's box) }; shown: the keys of the districts drawn in full right now (their boxes' far buildings,
// lamps, crowns and towers are hidden).
export function showFarCity(group, bounds, { on = true, range = Infinity, shown = new Set() } = {}) {
  const hiddenBucket = (k) => !!k && k.split(',').some((i) => shown.has(group.boxes[+i]?.key));
  for (const m of group.ground) m.visible = on && !hiddenBucket(m.userData.bucket);
  for (const m of group.crowns.concat(group.towers)) m.visible = on && !hiddenBucket(m.userData.bucket);
  group.near?.show(on, shown);
  for (const m of group.buildings) m.visible = on && !hiddenBucket(m.userData.bucket) && Math.hypot(Math.max(bounds.x0 - m.position.x, 0, m.position.x - bounds.x1), Math.max(bounds.z0 - m.position.z, 0, m.position.z - bounds.z1)) < range;
}

// Free everything a far city made.
export function disposeFarCity(group) {
  group.near?.dispose(); // (first: its trees draw from shapes and atlases other trees share)
  group.root.removeFromParent();
  group.root.traverse((o) => {
    o.geometry?.dispose();
    o.material?.dispose();
  });
}
