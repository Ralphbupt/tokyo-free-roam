// Reading, cutting and joining the PLATEAU LOD2 files (L2B1, written by tools/lod2-city.mjs, read by
// src/lod2.js). Every polygon in the file is self-contained (its own vertices and triangles), and a building
// is a run of polygons, so a file splits into tiles and joins again building by building, unchanged.
// Used by tools/tiles-cut.mjs and tools/tiles-as-area.mjs.

import { decodeLod2 } from '../src/lod2.js';

const CHUNK = 500; // as src/city.js

// buffer (Node Buffer or ArrayBuffer) -> [{ b: the head's building entry, polys: [{ counts: [nV, nT], fl, nor, col, info, pos, tri }] }]
export function readLod2(buffer) {
  const ab = buffer.buffer ? buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) : buffer;
  const d = decodeLod2(ab);
  const P = d.head.polygons, vStart = new Uint32Array(P + 1), tStart = new Uint32Array(P + 1);
  for (let p = 0; p < P; p++) {
    vStart[p + 1] = vStart[p] + d.counts[2 * p];
    tStart[p + 1] = tStart[p] + d.counts[2 * p + 1];
  }
  return {
    head: d.head,
    buildings: d.head.buildings.map((b) => {
      const polys = [];
      for (let p = b.p0; p < b.p0 + b.pn; p++) {
        polys.push({
          counts: [d.counts[2 * p], d.counts[2 * p + 1]],
          fl: Array.from(d.fl.subarray(8 * p, 8 * p + 8)),
          nor: Array.from(d.nor.subarray(4 * p, 4 * p + 4)),
          col: Array.from(d.col.subarray(4 * p, 4 * p + 4)),
          info: Array.from(d.info.subarray(4 * p, 4 * p + 4)),
          pos: d.pos.subarray(3 * vStart[p], 3 * vStart[p + 1]),
          tri: d.tri.subarray(3 * tStart[p], 3 * tStart[p + 1]),
        });
      }
      return { b, polys };
    }),
  };
}

// the middle of a building's vertices (x, z), for saying which tile it belongs to
export function centreOf({ polys }) {
  let x = 0, z = 0, n = 0;
  for (const q of polys) for (let i = 0; i < q.pos.length; i += 3) { x += q.pos[i]; z += q.pos[i + 2]; n++; }
  return n ? [x / n, z / n] : [0, 0];
}

// [{ b, polys }] -> Buffer, laid out exactly as tools/lod2-city.mjs writes it
export function writeLod2(list, extraHead = {}) {
  const polys = [];
  const heads = [];
  let vertices = 0, triangles = 0;
  for (const { b, polys: ps } of list) {
    const first = polys.length;
    for (const q of ps) {
      polys.push(q);
      vertices += q.counts[0];
      triangles += q.counts[1];
    }
    heads.push({ ...b, p0: first, pn: ps.length });
  }
  const P = polys.length;
  const counts = new Uint16Array(P * 2), fl = new Float32Array(P * 8), nor = new Int8Array(P * 4), col = new Uint8Array(P * 4), info = new Uint8Array(P * 4);
  const pos = new Float32Array(vertices * 3), tri = new Uint16Array(triangles * 3);
  let v = 0, t = 0;
  polys.forEach((q, i) => {
    counts[2 * i] = q.counts[0];
    counts[2 * i + 1] = q.counts[1];
    fl.set(q.fl, 8 * i);
    nor.set(q.nor, 4 * i);
    col.set(q.col, 4 * i);
    info.set(q.info, 4 * i);
    pos.set(q.pos, v);
    tri.set(q.tri, t);
    v += q.pos.length;
    t += q.tri.length;
  });
  const head = { v: 1, buildings: heads, polygons: P, vertices, triangles, ...extraHead };
  let json = Buffer.from(JSON.stringify(head));
  json = Buffer.concat([json, Buffer.alloc((4 - ((8 + json.length) % 4)) % 4, 0x20)]);
  const top = Buffer.alloc(8);
  top.write('L2B1', 0, 'ascii');
  top.writeUInt32LE(json.length, 4);
  const part = (a) => {
    const b = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
    return Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
  };
  return { buffer: Buffer.concat([top, json, part(counts), part(fl), part(nor), part(col), part(info), part(pos), part(tri)]), buildings: heads.length, triangles };
}

export const chunkOf = (x, z) => Math.floor(x / CHUNK) * 4096 + Math.floor(z / CHUNK);
