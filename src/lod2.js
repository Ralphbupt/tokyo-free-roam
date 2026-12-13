// PLATEAU LOD2 buildings: the real shapes (setbacks, crowns, slanted tops, curved plans, temple roofs) of
// the buildings that matter, from public/cities/<area>.lod2.bin (written by tools/lod2-city.mjs). They are
// drawn with the same building shader and the same per-vertex data as the extruded outlines (src/city.js),
// so windows, night lights, the light show and the Blender export treat them alike. The outlines they
// replace are marked l2 in city.buildings and not drawn.
//
// The file stores each face once, with the numbers its vertices share: here they are spread to the vertices.
// For a wall, the bay coordinate is u = (x * tx + z * tz - u0) / bayWidth, which runs along the wall's
// horizontal direction and continues across coplanar faces and round curved façades.

import * as THREE from 'three';
import { pauses, whole } from './steps.js';

export function decodeLod2(buffer) {
  const dv = new DataView(buffer);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'L2B1') throw new Error('lod2: not an L2B1 file');
  const jlen = dv.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, jlen)));
  let at = 8 + jlen;
  const take = (Type, n) => {
    const a = new Type(buffer, at, n);
    at += Math.ceil(a.byteLength / 4) * 4;
    return a;
  };
  const P = head.polygons;
  return {
    head,
    counts: take(Uint16Array, P * 2),
    fl: take(Float32Array, P * 8),
    nor: take(Int8Array, P * 4),
    col: take(Uint8Array, P * 4),
    info: take(Uint8Array, P * 4),
    pos: take(Float32Array, head.vertices * 3),
    tri: take(Uint16Array, head.triangles * 3),
  };
}

// The geometry of a list of buildings (entries of head.buildings), with the attributes of src/city.js.
// (a generator: it may pause between buildings when due() says so; steps.js)
function* geometrySteps(d, list, vStart, tStart, due) {
  let nv = 0, nt = 0;
  for (const b of list) for (let p = b.p0; p < b.p0 + b.pn; p++) { nv += d.counts[2 * p]; nt += d.counts[2 * p + 1]; }
  const pos = new Float32Array(nv * 3), nor = new Int8Array(nv * 3), col = new Uint8Array(nv * 3), uv = new Float32Array(nv * 4);
  const info = new Uint8Array(nv * 4), bb = new Float32Array(nv * 2), idx = nv > 65535 ? new Uint32Array(nt * 3) : new Uint16Array(nt * 3);
  let v = 0, t = 0;
  for (const b of list) {
    if (due()) yield 'lod2';
    for (let p = b.p0; p < b.p0 + b.pn; p++) {
      const n = d.counts[2 * p], m = d.counts[2 * p + 1], f = 8 * p;
      const base = d.fl[f], top = d.fl[f + 1], crown = d.fl[f + 2], bay = d.fl[f + 3], tx = d.fl[f + 4], tz = d.fl[f + 5], u0 = d.fl[f + 6], win = d.fl[f + 7];
      const roof = d.info[4 * p + 1] > 127;
      const vs = vStart[p], ts = tStart[p];
      for (let i = 0; i < n; i++) {
        const k = v + i, x = d.pos[3 * (vs + i)], y = d.pos[3 * (vs + i) + 1], z = d.pos[3 * (vs + i) + 2];
        pos[3 * k] = x; pos[3 * k + 1] = y; pos[3 * k + 2] = z;
        nor[3 * k] = d.nor[4 * p]; nor[3 * k + 1] = d.nor[4 * p + 1]; nor[3 * k + 2] = d.nor[4 * p + 2];
        col[3 * k] = d.col[4 * p]; col[3 * k + 1] = d.col[4 * p + 1]; col[3 * k + 2] = d.col[4 * p + 2];
        // as src/city.js: walls (bays along, height, base, top); roofs (0, height, height, height)
        uv[4 * k] = win > 0 ? (x * tx + z * tz - u0) / bay : 0;
        uv[4 * k + 1] = y;
        uv[4 * k + 2] = roof ? y : base;
        uv[4 * k + 3] = roof ? y : top;
        info[4 * k] = d.info[4 * p]; info[4 * k + 1] = d.info[4 * p + 1]; info[4 * k + 2] = d.info[4 * p + 2]; info[4 * k + 3] = d.info[4 * p + 3];
        bb[2 * k] = crown;
        bb[2 * k + 1] = win > 0 ? bay : 1;
      }
      for (let i = 0; i < m * 3; i++) idx[t + i] = v + d.tri[3 * ts + i];
      v += n;
      t += m * 3;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3, true));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3, true));
  geo.setAttribute('aUv', new THREE.BufferAttribute(uv, 4));
  geo.setAttribute('aInfo', new THREE.BufferAttribute(info, 4, true));
  geo.setAttribute('aB', new THREE.BufferAttribute(bb, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  return geo;
}

// Adds the LOD2 buildings to the scene, one mesh per 500 m square (as the extruded ones), drawn with
// `material` (the building material) and casting sun shadows. Returns the number of triangles.
// keep(x, z): which buildings to draw, by their first corner (district.js), or every one
export function addLod2(scene, buffer, material, keep = null) {
  return whole(addLod2Steps(scene, buffer, material, keep));
}
// The same in steps (a generator: a pause every few ms), for a district built between frames (city.js).
export function* addLod2Steps(scene, buffer, material, keep = null, due = pauses()) {
  const d = decodeLod2(buffer);
  const P = d.head.polygons, vStart = new Uint32Array(P), tStart = new Uint32Array(P);
  for (let p = 0, v = 0, t = 0; p < P; p++) {
    vStart[p] = v;
    tStart[p] = t;
    v += d.counts[2 * p];
    t += d.counts[2 * p + 1];
  }
  const chunks = new Map();
  for (const b of d.head.buildings) {
    if (due()) yield 'lod2';
    if (keep && b.pn && !keep(d.pos[3 * vStart[b.p0]], d.pos[3 * vStart[b.p0] + 2])) continue;
    if (!chunks.has(b.chunk)) chunks.set(b.chunk, []);
    chunks.get(b.chunk).push(b);
  }
  let triangles = 0;
  for (const list of chunks.values()) {
    const mesh = new THREE.Mesh(yield* geometrySteps(d, list, vStart, tStart, due), material);
    mesh.name = 'LOD2 buildings';
    mesh.layers.enable(1); // casts sun shadows
    mesh.layers.enable(2); // a building: the contact map draws it (shadows.js ContactMap)
    scene.add(mesh);
    triangles += mesh.geometry.index.count / 3;
  }
  return { triangles, buildings: d.head.buildings.length, meshes: chunks.size };
}
