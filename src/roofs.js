// Rooftop clutter, generated: plant rooms and air handlers as plain boxes, and on older mid-rise
// buildings the wooden water towers New York is known for. Everything is instanced, grouped into the
// same 500 m squares as the buildings so off-screen roofs cost nothing.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { flatMaterial } from './shaders.js';
import { pauses, whole } from './steps.js';

const CHUNK = 500;

function inRing(x, z, p) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
const inside = (b, x, z) => inRing(x, z, b.p) && !(b.o && b.o.some((h) => inRing(x, z, h)));

function coloured(geo, rgb) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const n = g.attributes.position.count, col = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) col.set(rgb, i * 3);
  g.setAttribute('aColor', new THREE.BufferAttribute(col, 3, true));
  g.deleteAttribute('uv');
  return g;
}
function boxGeometry() {
  const g = new THREE.BoxGeometry(1, 1, 1);
  g.translate(0, 0.5, 0);
  return coloured(g, [255, 255, 255]);
}
function towerGeometry() {
  const stand = new THREE.BoxGeometry(2.3, 2.4, 2.3);
  stand.translate(0, 1.2, 0);
  const tank = new THREE.CylinderGeometry(1.75, 1.75, 3.1, 10, 1, true);
  tank.translate(0, 3.95, 0);
  const lid = new THREE.ConeGeometry(1.95, 1.1, 10, 1, true);
  lid.translate(0, 6.05, 0);
  // Galvanised retaining bands, sharing the tank's facets and draw call.
  const bands = [2.62, 5.28].map(y => coloured(
    new THREE.CylinderGeometry(1.79, 1.79, 0.13, 10, 1, true).translate(0, y, 0), [104, 112, 123]));
  return mergeGeometries([...bands, coloured(stand, [58, 54, 50]), coloured(tank, [212, 207, 190]), coloured(lid, [188, 184, 170])]);
}

// skip: landmark numbers drawn as models (no clutter on those). signs: city.signs (tools/signage.mjs): no
// plant room or water tank is put where a rooftop billboard stands (they are tried elsewhere on the roof).
export function addRoofDetails(scene, buildings, colliders, skip = new Set(), signs = null) {
  return whole(addRoofDetailsSteps(scene, buildings, colliders, skip, signs));
}
// The same in steps (a generator: a pause every few ms), for a district built between frames (district.js).
export function* addRoofDetailsSteps(scene, buildings, colliders, skip = new Set(), signs = null, due = pauses()) {
  // the rooftop billboards' footprints, legs and all: [x, z, sin yaw, cos yaw, half width, half depth, bottom]
  const boards = [];
  const d = signs?.d || [];
  for (let i = 0; i < d.length; i += 10) {
    if (d[i] !== 2 || d[i + 3] - d[i + 7] / 2 < 6) continue; // (billboards only, and only those up on a roof)
    const s = Math.sin(d[i + 5]), c = Math.cos(d[i + 5]);
    // the board and its legs reach about 1 m behind its face
    boards.push([d[i + 2] - s * 0.5, d[i + 4] - c * 0.5, s, c, d[i + 6] / 2 + 0.3, 1.1, d[i + 3] - d[i + 7] / 2 - 2]);
  }
  const boardGrid = new Map();
  for (const b of boards) {
    const k = Math.floor(b[0] / 50) * 4096 + Math.floor(b[1] / 50);
    (boardGrid.get(k) || boardGrid.set(k, []).get(k)).push(b);
  }
  // does a footprint of radius r centred at (x, z) on a roof at height y touch a billboard?
  const onBoard = (x, z, r, y) => {
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const b of boardGrid.get((Math.floor(x / 50) + i) * 4096 + Math.floor(z / 50) + j) || []) {
          if (Math.abs(b[6] - y) > 4) continue;
          const dx = x - b[0], dz = z - b[1];
          const along = dx * b[3] - dz * b[2], out = dx * b[2] + dz * b[3]; // (along the board, out of its face)
          if (Math.abs(along) < b[4] + r && Math.abs(out) < b[5] + r) return true;
        }
    return false;
  };
  const groups = new Map();
  const group = (x, z) => {
    const k = Math.floor(x / CHUNK) * 4096 + Math.floor(z / CHUNK);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { boxes: [], towers: [] }));
    return g;
  };
  let count = 0;
  for (let index = 0; index < buildings.length; index++) {
    const b = buildings[index];
    if (due()) yield 'roofs';
    if (b.r || b.nr || b.cr || b.l2 || b.h < 11 || b.p.length < 8 || (b.lm != null && skip.has(b.lm))) continue;
    let area = 0, x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, best = 0, ex = 1, ez = 0;
    const n = b.p.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = b.p[2 * i], az = b.p[2 * i + 1], bx = b.p[2 * j], bz = b.p[2 * j + 1];
      area += ax * bz - bx * az;
      x0 = Math.min(x0, ax); x1 = Math.max(x1, ax); z0 = Math.min(z0, az); z1 = Math.max(z1, az);
      const len = Math.hypot(bx - ax, bz - az);
      if (len > best) { best = len; ex = (bx - ax) / len; ez = (bz - az) / len; }
    }
    area = Math.abs(area) / 2;
    if (area < 110) continue;
    // a small repeatable random stream per building
    let seed = (b.s * 7919 + index * 104729) >>> 0;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const angle = Math.atan2(-ez, ex); // everything on a roof lines up with the building's longest wall

    // Does a w x d footprint centred at (x, z) sit wholly on this roof, with nothing taller on top of it?
    const fits = (x, z, w, d) => {
      for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const px = x + ex * sx * w * 0.5 - ez * sz * d * 0.5, pz = z + ez * sx * w * 0.5 + ex * sz * d * 0.5;
        if (!inside(b, px, pz)) return false;
      }
      if (boards.length && onBoard(x, z, Math.hypot(w, d) / 2, b.h)) return false;
      return !colliders.hitPoint(x, z, b.h + 0.4, b.h + 3);
    };
    const place = (w, d, tries = 7) => {
      for (let t = 0; t < tries; t++) {
        const x = x0 + (0.15 + 0.7 * rnd()) * (x1 - x0), z = z0 + (0.15 + 0.7 * rnd()) * (z1 - z0);
        if (fits(x, z, w + 1.6, d + 1.6)) return [x, z];
      }
      return null;
    };

    const side = Math.sqrt(area);
    // plant rooms: more of them, and bigger, on bigger roofs
    const boxes = Math.min(4, 1 + Math.floor(area / 500 + rnd() * 1.4));
    for (let i = 0; i < boxes; i++) {
      const w = Math.min(side * 0.42, 2.4 + rnd() * 6), d = Math.min(side * 0.36, 2 + rnd() * 4.5), h = 1.4 + rnd() * (b.h > 60 ? 4.5 : 2.4);
      const at = place(w, d);
      if (!at) continue;
      const shade = 0.42 + rnd() * 0.3;
      group(at[0], at[1]).boxes.push({ x: at[0], y: b.h, z: at[1], w, h, d, angle, shade });
      count++;
    }
    // Roof water tanks. In New York these are wooden; in Tokyo they are pale fibreglass tanks on a steel
    // stand, on older mid-rise blocks, and rarer (newer buildings pump directly). Colours in towerGeometry.
    if (!b.g && b.h > 14 && b.h < 45 && area > 170 && area < 2400 && rnd() < 0.2) {
      const at = place(2.6, 2.6, 10);
      if (at) {
        group(at[0], at[1]).towers.push({ x: at[0], y: b.h, z: at[1], angle: rnd() * 6.28, s: 0.85 + rnd() * 0.35 });
        count++;
      }
    }
  }

  const box = boxGeometry(), tower = towerGeometry(), mat = flatMaterial();
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3(), scl = new THREE.Vector3(), tint = new THREE.Color();
  let triangles = 0;
  const add = (geo, list, each) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((it, i) => {
      each(it);
      mesh.setMatrixAt(i, m.compose(pos, q, scl));
      mesh.setColorAt(i, tint);
    });
    mesh.computeBoundingSphere();
    mesh.layers.enable(1); // they cast shadows too
    scene.add(mesh);
    triangles += (geo.attributes.position.count / 3) * list.length;
  };
  for (const g of groups.values()) {
    if (due()) yield 'roofs';
    add(box, g.boxes, (it) => {
      pos.set(it.x, it.y, it.z);
      q.setFromAxisAngle(up, it.angle);
      scl.set(it.w, it.h, it.d);
      tint.setRGB(it.shade, it.shade, it.shade * 1.03);
    });
    add(tower, g.towers, (it) => {
      pos.set(it.x, it.y, it.z);
      q.setFromAxisAngle(up, it.angle);
      scl.setScalar(it.s);
      tint.setRGB(1, 1, 1);
    });
  }
  return { count, triangles: Math.round(triangles) };
}
