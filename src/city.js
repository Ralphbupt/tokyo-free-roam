// Builds every mesh in the scene from city.json.
//
// Draw order matters for the flat ground layers: they all sit at y = 0 and are painted back to front
// with depth testing off (ground, parks, water, piers, footpaths, roads, crossings), which avoids
// z-fighting entirely. Buildings and bridges are ordinary depth-tested geometry drawn afterwards.

import * as THREE from 'three';
import { Earcut } from 'three/src/extras/Earcut.js';
import { buildingMaterial, flatMaterial, waterMaterial, lightsMaterial, wallKey, shopsOnWall, shopTall } from './shaders.js';
import { roadLayout } from './road-layout.js';
import { addLod2Steps } from './lod2.js';
import { addStationSteps } from './station.js';
import { pauses, whole, stepped } from './steps.js';

const CHUNK = 500;
const tick = () => new Promise((r) => setTimeout(r));

function signedArea(p) {
  let s = 0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) s += p[j] * p[i + 1] - p[i] * p[j + 1];
  return s / 2;
}
function reversed(p) {
  const n = p.length / 2, out = new Array(p.length);
  for (let i = 0; i < n; i++) {
    out[2 * i] = p[2 * (n - 1 - i)];
    out[2 * i + 1] = p[2 * (n - 1 - i) + 1];
  }
  return out;
}
function centroid(p) {
  let cx = 0, cz = 0, a = 0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const f = p[j] * p[i + 1] - p[i] * p[j + 1];
    cx += (p[j] + p[i]) * f;
    cz += (p[j + 1] + p[i + 1]) * f;
    a += f;
  }
  return Math.abs(a) < 1e-6 ? [p[0], p[1]] : [cx / (3 * a), cz / (3 * a)];
}

// ---------------------------------------------------------------- buildings
function addBuilding(b, o) {
  const outer = signedArea(b.p) < 0 ? reversed(b.p) : b.p;
  const holes = (b.o || []).map((h) => (signedArea(h) > 0 ? reversed(h) : h));
  const base = b.m || 0;
  const pyramid = b.r && !holes.length ? b.r : 0;
  const top = b.h - pyramid;
  const seed = Math.round((b.s / 1000) * 255);
  const glass = b.g ? 255 : 0;
  const cr = (b.c >> 16) & 255, cg = (b.c >> 8) & 255, cb = b.c & 255;
  const rc = b.rc != null ? b.rc : null;
  const rr = rc != null ? (rc >> 16) & 255 : Math.round(cr * 0.35 + 78);
  const rg = rc != null ? (rc >> 8) & 255 : Math.round(cg * 0.35 + 77);
  const rb = rc != null ? rc & 255 : Math.round(cb * 0.35 + 75);
  // how wide one bay of windows is, by facade style (see the building shader)
  const st = b.st || 0;
  const bay = [3.2, 2.7, 3.0, 1.6, 3.0, 1.8][st] * (0.9 + 0.2 * (((b.s / 1000) * 7.3) % 1));
  const code = st + (b.cr ? 8 : 0) + (b.ts ? 16 : 0), crownTop = b.t || b.h;
  const flavour = (b.sf || 0) * 65536; // what kind of street the shop fronts are on (shopFlavours)

  const wall = (ring) => {
    const n = ring.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x0 = ring[2 * i], z0 = ring[2 * i + 1], x1 = ring[2 * j], z1 = ring[2 * j + 1];
      const dx = x1 - x0, dz = z1 - z0, len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const nx = Math.round((dz / len) * 127), nz = Math.round((-dx / len) * 127);
      const bays = len < 1.4 ? 0 : Math.max(1, Math.round(len / bay));
      const v = o.pos.length / 3;
      o.pos.push(x0, base, z0, x1, base, z1, x1, top, z1, x0, top, z0);
      o.uv.push(0, base, base, top, bays, base, base, top, bays, top, base, top, 0, top, base, top);
      for (let k = 0; k < 4; k++) {
        o.nor.push(nx, 0, nz);
        o.col.push(cr, cg, cb);
        o.info.push(seed, 0, glass, code);
        // (the wall's length and its own number, for the shop fronts: shaders.js shopsOnWall)
        o.b.push(crownTop, bays ? len / bays : len, len, wallKey(x0, z0, i) + flavour + 524288 * ((ring === outer && b.ns?.[i]) || 0));
      }
      o.idx.push(v, v + 2, v + 1, v, v + 3, v + 2);
    }
  };
  wall(outer);
  for (const h of holes) wall(h);

  // caps: roof (or the base of a pyramid) and, for raised parts, the underside
  const flat = holes.length ? outer.concat(...holes) : outer;
  let holeIdx = null;
  if (holes.length) {
    holeIdx = [];
    let at = outer.length / 2;
    for (const h of holes) {
      holeIdx.push(at);
      at += h.length / 2;
    }
  }
  const tris = Earcut.triangulate(flat, holeIdx, 2);
  const cap = (y, up, r, g, bl, roofFlag) => {
    const v0 = o.pos.length / 3;
    for (let i = 0; i < flat.length; i += 2) {
      o.pos.push(flat[i], y, flat[i + 1]);
      o.nor.push(0, up ? 127 : -127, 0);
      o.col.push(r, g, bl);
      o.info.push(seed, roofFlag, glass, code);
      o.uv.push(0, y, y, y);
      o.b.push(crownTop, 1, 0, 0);
    }
    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i], b2 = tris[i + 1], c = tris[i + 2];
      const cross = (flat[2 * b2] - flat[2 * a]) * (flat[2 * c + 1] - flat[2 * a + 1]) - (flat[2 * b2 + 1] - flat[2 * a + 1]) * (flat[2 * c] - flat[2 * a]);
      // a positive 2D cross product faces down in this frame
      if (cross > 0 === up) o.idx.push(v0 + a, v0 + c, v0 + b2);
      else o.idx.push(v0 + a, v0 + b2, v0 + c);
    }
  };
  if (!pyramid) cap(top, true, rr, rg, rb, 255);
  if (base > 0.5) cap(base, false, Math.round(cr * 0.6), Math.round(cg * 0.6), Math.round(cb * 0.6), 255);

  if (pyramid) {
    const [ax, az] = centroid(outer);
    const n = outer.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x0 = outer[2 * i], z0 = outer[2 * i + 1], x1 = outer[2 * j], z1 = outer[2 * j + 1];
      // face normal of (p0, apex, p1), flipped if it points down
      const ux = ax - x0, uy = pyramid, uz = az - z0, wx = x1 - x0, wz = z1 - z0;
      let nx = uy * wz, ny = uz * wx - ux * wz, nz = -uy * wx;
      const l = Math.hypot(nx, ny, nz) || 1;
      const flip = ny < 0;
      const s = (flip ? -127 : 127) / l;
      const v = o.pos.length / 3;
      o.pos.push(x0, top, z0, ax, b.h, az, x1, top, z1);
      for (let k = 0; k < 3; k++) {
        o.nor.push(Math.round(nx * s), Math.round(ny * s), Math.round(nz * s));
        o.col.push(rr, rg, rb);
        o.info.push(seed, 255, glass, code);
        o.uv.push(0, top, top, top);
        o.b.push(crownTop, 1, 0, 0);
      }
      if (flip) o.idx.push(v, v + 2, v + 1);
      else o.idx.push(v, v + 1, v + 2);
    }
  }
}

// What kind of street each building's shop fronts are on (b.sf, for the building shader and shopSpill), from
// the signs around it (city.signs, placed by tools/signage.mjs by each zone's style; their categories from
// public/signs/signs.json): 0 calm (few signs), 1 shopping, 2 nightlife, 3 elegant, 4 old town (Asakusa's).
const NIGHT_CATS = { bar: 1, karaoke: 1, play: 1, izakaya: 0.5 };
let sheetReq = null;
async function shopFlavours(city, due = () => false, breathe = null) {
  sheetReq ||= fetch('/signs/signs.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const sheet = await sheetReq, d = city.signs?.d;
  if (!sheet || !d || !d.length) return;
  const cat = sheet.tiles.map((t) => t.cat), C = 40, grid = new Map();
  for (let i = 0; i < d.length; i += 10) {
    if (d[i] > 1 || cat[d[i + 1]] == null) continue; // (signboards and window signs: the shops' own)
    const k = Math.floor(d[i + 2] / C) * 65536 + Math.floor(d[i + 4] / C);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(d[i + 2], d[i + 4], i);
  }
  const old = city.meta?.key === 'asakusa';
  for (const b of city.buildings) {
    if (due()) await breathe();
    const x = b.p[0], z = b.p[1];
    let n = 0, night = 0, fine = 0;
    for (let gx = -1; gx <= 1; gx++) for (let gz = -1; gz <= 1; gz++) {
      const l = grid.get((Math.floor(x / C) + gx) * 65536 + Math.floor(z / C) + gz);
      if (l) for (let q = 0; q < l.length; q += 3) {
        if (Math.abs(l[q] - x) > C || Math.abs(l[q + 1] - z) > C) continue;
        const c = cat[d[l[q + 2] + 1]];
        n++;
        night += NIGHT_CATS[c] || 0;
        if (c === 'elegant') fine++;
      }
    }
    b.sf = n < 3 ? 0 : fine > n * 0.35 ? 3 : old ? 4 : night > n * 0.42 ? 2 : 1;
  }
}

// Two shops side by side in buildings next to each other must not share a name. Where a wall starts at the
// end of another building's wall along the same street, and its first shop would be the same kind with the same
// name as that wall's last, the first shop takes another name (b.ns[wall]: how many names on, which addBuilding
// passes to the shader with the wall's number; shopsOnWall gives the names). A generator: it may pause when
// due() says so (steps.js).
function* shopNamesSteps(city, due) {
  const walls = [], ends = new Map(), G = 2;
  for (const b of city.buildings) {
    if (due()) yield 'shop names';
    if ((b.m || 0) >= 0.5 || (b.l2 && city.lod2Data)) continue;
    const p = signedArea(b.p) < 0 ? reversed(b.p) : b.p, n = p.length / 2, tall = shopTall(b), flav = Math.min(b.sf || 0, 4);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, x0 = p[2 * i], z0 = p[2 * i + 1], x1 = p[2 * j], z1 = p[2 * j + 1], len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 3) continue;
      const w = { b, i, x0, z0, ux: (x1 - x0) / len, uz: (z1 - z0) / len, shops: shopsOnWall(len, wallKey(x0, z0, i), flav, tall) };
      walls.push(w);
      const k = Math.round(x1 / G) * 65536 + Math.round(z1 / G);
      if (!ends.has(k)) ends.set(k, []);
      ends.get(k).push(w, x1, z1);
    }
  }
  const same = (a, c) => a.kind === c.kind && a.kind <= 4 && (a.kind !== 4 || a.sub === c.sub);
  for (const w of walls) {
    if (due()) yield 'shop names';
    const first = w.shops[0];
    if (!first) continue;
    let left = null;
    for (let gx = -1; gx <= 1 && !left; gx++) for (let gz = -1; gz <= 1 && !left; gz++) {
      const l = ends.get((Math.round(w.x0 / G) + gx) * 65536 + Math.round(w.z0 / G) + gz);
      if (l) for (let q = 0; q < l.length; q += 3) {
        const o = l[q];
        if (o.b !== w.b && Math.hypot(l[q + 1] - w.x0, l[q + 2] - w.z0) < 1.2 && o.ux * w.ux + o.uz * w.uz > 0.95) {
          const last = o.shops[o.shops.length - 1]; // (its name, as moved on already if it is that wall's first too)
          left = { ...last, ti: (last.ti + (last.j === 0 ? o.b.ns?.[o.i] || 0 : 0)) % last.R };
          break;
        }
      }
    }
    if (!left || !same(left, first)) continue;
    const right = w.shops[1] && same(w.shops[1], first) ? w.shops[1].ti : -1;
    for (let sh = 0; sh < first.R; sh++) {
      const t = (first.ti + sh) % first.R;
      if (t !== left.ti && t !== right) { if (sh) (w.b.ns ||= {})[w.i] = sh; break; }
    }
  }
}

// One mesh for a list of building records ({ p, h, c, s, st, g, m, ... } as in city.json), drawn with the
// given building material. For anything that wants more buildings than the map holds (src/surroundings.js).
export function buildingsMesh(records, material) {
  return whole(buildingsMeshSteps(records, material));
}
// The same in steps (a generator: it pauses when due() says so; steps.js), for the far city built between
// frames (far-city.js).
export function* buildingsMeshSteps(records, material, due = () => false) {
  const o = { pos: [], nor: [], col: [], uv: [], info: [], b: [], idx: [] };
  for (const b of records) {
    addBuilding(b, o);
    if (due()) yield 'buildings';
  }
  const mesh = new THREE.Mesh(yield* buildingGeometrySteps(o, due), material);
  mesh.layers.enable(2); // stands on the ground: the contact map draws it (shadows.js ContactMap)
  return mesh;
}

// (the typed arrays filled a piece at a time, as new Type(list) would fill them)
function* typed(Type, list, due) {
  const out = new Type(list.length);
  for (let i = 0; i < list.length; i += 16384) {
    out.set(list.length > 16384 ? list.slice(i, i + 16384) : list, i);
    if (due()) yield 'buildings';
  }
  return out;
}
function* buildingGeometrySteps(o, due = () => false) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(yield* typed(Float32Array, o.pos, due), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(yield* typed(Int8Array, o.nor, due), 3, true));
  geo.setAttribute('aColor', new THREE.BufferAttribute(yield* typed(Uint8Array, o.col, due), 3, true));
  geo.setAttribute('aUv', new THREE.BufferAttribute(yield* typed(Float32Array, o.uv, due), 4));
  geo.setAttribute('aInfo', new THREE.BufferAttribute(yield* typed(Uint8Array, o.info, due), 4, true));
  geo.setAttribute('aB', new THREE.BufferAttribute(yield* typed(Float32Array, o.b, due), 4));
  const count = o.pos.length / 3;
  geo.setIndex(new THREE.BufferAttribute(yield* typed(count > 65535 ? Uint32Array : Uint16Array, o.idx, due), 1));
  geo.computeBoundingSphere();
  return geo;
}

// ---------------------------------------------------------------- flat layers
const newFlat = () => ({ pos: [], col: [], idx: [] });
function flatGeometry(o, withColour = true) {
  const geo = new THREE.BufferGeometry();
  const n = o.pos.length / 3;
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(o.pos), 3));
  const nor = new Int8Array(n * 3);
  for (let i = 0; i < n; i++) nor[3 * i + 1] = 127;
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3, true));
  if (withColour) geo.setAttribute('aColor', new THREE.BufferAttribute(new Uint8Array(o.col), 3, true));
  if (o.ma) {
    geo.setAttribute('aMarkA', new THREE.BufferAttribute(new Float32Array(o.ma), 4));
    geo.setAttribute('aMarkB', new THREE.BufferAttribute(new Float32Array(o.mb), 4));
  }
  geo.setIndex(new THREE.BufferAttribute(n > 65535 ? new Uint32Array(o.idx) : new Uint16Array(o.idx), 1));
  geo.computeBoundingSphere();
  return geo;
}

function addPolygon(o, a, colour, y = 0) {
  let flat = a.p, holeIdx = null;
  if (a.o) {
    holeIdx = [];
    let at = a.p.length / 2;
    flat = a.p.slice();
    for (const h of a.o) {
      holeIdx.push(at);
      at += h.length / 2;
      for (const v of h) flat.push(v);
    }
  }
  const tris = Earcut.triangulate(flat, holeIdx, 2);
  const v0 = o.pos.length / 3;
  for (let i = 0; i < flat.length; i += 2) {
    o.pos.push(flat[i], y, flat[i + 1]);
    o.col.push(colour[0], colour[1], colour[2]);
  }
  // wind every triangle so that it faces up (a positive 2D cross product faces down in this frame)
  for (let i = 0; i < tris.length; i += 3) {
    const t0 = tris[i], t1 = tris[i + 1], t2 = tris[i + 2];
    const cross = (flat[2 * t1] - flat[2 * t0]) * (flat[2 * t2 + 1] - flat[2 * t0 + 1]) - (flat[2 * t1 + 1] - flat[2 * t0 + 1]) * (flat[2 * t2] - flat[2 * t0]);
    if (cross > 0) o.idx.push(v0 + t0, v0 + t2, v0 + t1);
    else o.idx.push(v0 + t0, v0 + t1, v0 + t2);
  }
}

// Layers that carry road paint also record, per vertex, where on the road it is (see MARKS in shaders.js).
const newRoad = () => ({ pos: [], col: [], idx: [], ma: [], mb: [] });
const NO_PAINT = { lw: 0, lanes: 0, flags: 0, edge: 0, kind: 0, centre: 0 };
const ZEBRA = { lw: 0, lanes: 0, flags: 0, edge: 0, kind: 2, centre: 0 };
const NODE_KEY = (x, z) => Math.round(x * 10) * 100003 + Math.round(z * 10);

// A road as a ribbon with mitred corners, from point i0 to point i1 of polyline p.
// ys (optional) lifts bridge vertices. paint (optional) says which lines to draw on it.
function addRibbon(o, p, width, ys, yOff, colour, paint = NO_PAINT, i0 = 0, i1 = p.length / 2 - 1) {
  if (i1 - i0 < 1) return;
  const hw = width / 2;
  const v0 = o.pos.length / 3;
  let length = 0, along = 0;
  const rim = ys ? [] : null; // raised ribbons also get a body, built from their edges afterwards
  if (o.ma) for (let i = i0; i < i1; i++) length += Math.hypot(p[2 * i + 2] - p[2 * i], p[2 * i + 3] - p[2 * i + 1]);
  for (let i = i0; i <= i1; i++) {
    const x = p[2 * i], z = p[2 * i + 1];
    let ax = 0, az = 0, bx = 0, bz = 0;
    if (i > i0) {
      ax = x - p[2 * i - 2];
      az = z - p[2 * i - 1];
      const l = Math.hypot(ax, az) || 1;
      along += l;
      ax /= l;
      az /= l;
    }
    if (i < i1) {
      bx = p[2 * i + 2] - x;
      bz = p[2 * i + 3] - z;
      const l = Math.hypot(bx, bz) || 1;
      bx /= l;
      bz /= l;
    }
    if (i === i0) { ax = bx; az = bz; }
    if (i === i1) { bx = ax; bz = az; }
    let tx = ax + bx, tz = az + bz;
    const tl = Math.hypot(tx, tz);
    if (tl < 1e-4) { tx = bx; tz = bz; } else { tx /= tl; tz /= tl; }
    const m = Math.min(1 / Math.max(tx * bx + tz * bz, 0.4), 2.2) * hw;
    const y = (ys ? ys[i] : 0) + yOff;
    // first vertex is the right-hand edge (looking along the road), second the left
    o.pos.push(x - tz * m, y, z + tx * m, x + tz * m, y, z - tx * m);
    o.col.push(colour[0], colour[1], colour[2], colour[0], colour[1], colour[2]);
    if (rim) rim.push(x - tz * m, z + tx * m, x + tz * m, z - tx * m, y, along);
    if (o.ma) {
      // across is measured from the street's centre line (or the middle of a one-way street's lanes)
      o.ma.push(hw - paint.centre, along, length, paint.lw, -hw - paint.centre, along, length, paint.lw);
      o.mb.push(paint.lanes, paint.flags, paint.edge, paint.kind, paint.lanes, paint.flags, paint.edge, paint.kind);
    }
    if (i < i1) {
      const a = v0 + 2 * (i - i0);
      o.idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); // wound to face up
    }
  }
  if (rim) addDeck(o, rim, length, paint.flags);
}

// Gives a raised ribbon some body: an underside, and a low wall along each edge. The walls shrink
// away near junctions so that roads merging on a bridge are not walled off from each other, and
// near the ground so that a ramp grows its walls as it rises.
const DECK_UNDER = [46, 48, 52], DECK_SIDE = [128, 126, 120];
function addDeck(o, rim, length, flags) {
  const n = rim.length / 6;
  const at = (i) => {
    const k = 6 * i, y = rim[k + 4], along = rim[k + 5];
    const gap = Math.min(flags & 2 ? along : 1000, flags & 4 ? length - along : 1000);
    const wall = Math.min(0.9, Math.max(0, y - 0.3)) * Math.min(1, Math.max(0, (gap - 10) / 8));
    return { rx: rim[k], rz: rim[k + 1], lx: rim[k + 2], lz: rim[k + 3], top: y + wall, under: Math.max(0.02, y - 0.9) };
  };
  const strip = (colour, corners) => {
    const v0 = o.pos.length / 3;
    for (let i = 0; i < n; i++) {
      o.pos.push(...corners(at(i)));
      o.col.push(...colour, ...colour);
      if (o.ma) {
        o.ma.push(0, 0, 0, 0, 0, 0, 0, 0);
        o.mb.push(0, 0, 0, 0, 0, 0, 0, 0);
      }
      if (i < n - 1) {
        const a = v0 + 2 * i;
        o.idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
  };
  strip(DECK_UNDER, (e) => [e.rx, e.under, e.rz, e.lx, e.under, e.lz]);
  strip(DECK_SIDE, (e) => [e.rx, e.top, e.rz, e.rx, e.under, e.rz]);
  strip(DECK_SIDE, (e) => [e.lx, e.top, e.lz, e.lx, e.under, e.lz]);
}

// Lane lines for a street, laid out exactly where traffic.js puts its lanes (both read road-layout.js).
// flags: 1 one-way, 2 junction at the start, 4 at the end, and 8 x the centre line (CENTRE in road-layout.js).
function lanePaint(r, junctionAtStart, junctionAtEnd) {
  const L = roadLayout(r.w, r.l, r.o, r.c);
  const flags = (r.o ? 1 : 0) + (junctionAtStart ? 2 : 0) + (junctionAtEnd ? 4 : 0) + 8 * L.line;
  return { lw: L.lw, lanes: L.n, flags, edge: L.edge, kind: 0, centre: L.centre };
}

const AREA_COLOUR = {
  park: [108, 143, 84], grass: [120, 155, 92], garden: [102, 145, 87], wood: [77, 117, 69], pitch: [92, 153, 97],
  play: [184, 163, 128], pier: [148, 145, 138], plaza: [176, 173, 166],
};
const ROAD_COLOUR = [[74, 76, 81], [171, 168, 160], [192, 191, 186]];
const GROUND_COLOUR = [150, 149, 145];

// The ground under everything: 60 km across, below every other ground layer (main.js puts one in the world).
export function groundPlane() {
  const g = new THREE.PlaneGeometry(60000, 60000);
  g.rotateX(-Math.PI / 2);
  const col = new Uint8Array(4 * 3);
  for (let i = 0; i < 4; i++) col.set(GROUND_COLOUR, i * 3);
  g.setAttribute('aColor', new THREE.BufferAttribute(col, 3, true));
  const ground = new THREE.Mesh(g, flatMaterial({ surface: 1 }));
  ground.renderOrder = -50;
  ground.frustumCulled = false;
  ground.name = 'Ground';
  return ground;
}

// ---------------------------------------------------------------- everything
// skip: landmark numbers that have their own model, whose plain extruded pieces should be left out.
// opts: ground (false: no ground plane; a district streamed in next to another has the first one's),
// slice (an async breath between the chunks of buildings: district.js), lod2Keep(x, z) (which LOD2
// buildings to draw: district.js leaves out those inside another district's box)
export async function buildCity(city, scene, onProgress = () => {}, skip = new Set(), opts = {}) {
  const stats = { triangles: 0, buildings: city.buildings.length, roads: city.roads.length, trees: city.trees.length / 3 };
  const breathe = opts.slice || tick;
  // built between frames (opts.slice): a breath every few ms inside the long loops too; else (the tools) at
  // the same places as always. (A pause never changes what is built: steps.js.)
  const due = opts.slice ? pauses() : () => false;
  const run = (gen) => (opts.slice ? stepped(gen, breathe) : whole(gen));

  // ground
  if (opts.ground !== false) scene.add(groundPlane());

  // parks, water, piers, plazas
  onProgress('铺设公园与河道…');
  const green = newFlat(), water = newFlat(), hard = newFlat();
  for (const a of city.areas) {
    if (due()) await breathe();
    if (a.k === 'water') addPolygon(water, a, [0, 0, 0]);
    else if (a.k === 'pier' || a.k === 'plaza') addPolygon(hard, a, AREA_COLOUR[a.k]);
    else {
      const c = AREA_COLOUR[a.k] || AREA_COLOUR.grass;
      const j = ((Math.abs(a.p[0] * 13.1 + a.p[1] * 7.7) % 1) - 0.5) * 14;
      addPolygon(green, a, [c[0] + j, c[1] + j, c[2] + j * 0.6]);
    }
  }
  const decal = (o, order, material) => {
    if (!o.pos.length) return null;
    const mesh = new THREE.Mesh(flatGeometry(o), material);
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    scene.add(mesh);
    stats.triangles += o.idx.length / 3;
    return mesh;
  };
  decal(green, -49, flatMaterial({ decal: true, doubleSide: true, surface: 2 }));
  decal(water, -48, waterMaterial());
  decal(hard, -47, flatMaterial({ decal: true, doubleSide: true, surface: 4 }));
  await breathe();

  // roads
  onProgress('铺设路网…');
  const layers = [newRoad(), newFlat(), newRoad()];
  const elevated = newRoad();
  const lamps = [];
  // How many street ends meet at each point: 3 or more is a junction, where lane paint stops.
  const degree = new Map();
  for (const r of city.roads) {
    if (due()) await breathe();
    if (r.k !== 0 || r.c > 2) continue;
    for (let i = 0; i < r.p.length; i += 2) {
      const k = NODE_KEY(r.p[i], r.p[i + 1]);
      degree.set(k, (degree.get(k) || 0) + (i === 0 || i === r.p.length - 2 ? 1 : 2));
    }
  }
  const junction = (r, i) => degree.get(NODE_KEY(r.p[2 * i], r.p[2 * i + 1])) >= 3;
  for (const r of city.roads) {
    if (due()) await breathe();
    const raised = r.y && r.y.some((v) => v > 0.3);
    const into = raised ? elevated : layers[r.k], ys = raised ? r.y : null, yOff = raised ? 0.15 : 0;
    if (r.k === 1) addRibbon(into, r.p, r.w, ys, yOff, ROAD_COLOUR[1]);
    else if (r.k === 2) addRibbon(into, r.p, r.w, ys, yOff, ROAD_COLOUR[0], ZEBRA);
    else if (r.c > 2) addRibbon(into, r.p, r.w, ys, yOff, ROAD_COLOUR[0]);
    else {
      // one ribbon per stretch between junctions, so each stretch knows where its ends are
      const last = r.p.length / 2 - 1;
      let start = 0;
      for (let i = 1; i <= last; i++) {
        if (i < last && !junction(r, i)) continue;
        addRibbon(into, r.p, r.w, ys, yOff, ROAD_COLOUR[0], lanePaint(r, junction(r, start), junction(r, i)), start, i);
        start = i;
      }
    }
    // park and plaza paths have lamps too: lower posts, closer together, all on one side
    const path = r.k === 1 && !raised;
    if (!path && (r.k !== 0 || r.w < 7)) continue;
    // street lights every ~40 m, alternating sides
    let carry = 20, side = 1;
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      const x0 = r.p[i], z0 = r.p[i + 1], x1 = r.p[i + 2], z1 = r.p[i + 3];
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 0.01) continue;
      const nx = -(z1 - z0) / len, nz = (x1 - x0) / len;
      while (carry < len) {
        const t = carry / len;
        const y = r.y ? r.y[i / 2] + (r.y[i / 2 + 1] - r.y[i / 2]) * t : 0;
        const off = (r.w / 2 + 0.8) * side;
        lamps.push(x0 + (x1 - x0) * t + nx * off, y + (path ? 4 : 8), z0 + (z1 - z0) * t + nz * off);
        if (!path) side = -side;
        carry += path ? 32 : 40;
      }
      carry -= len;
    }
  }
  decal(layers[1], -46, flatMaterial({ decal: true, doubleSide: true, emissive: [0.008, 0.007, 0.005], surface: 5 }));
  decal(layers[0], -45, flatMaterial({ decal: true, doubleSide: true, marks: true, emissive: [0.012, 0.01, 0.008], surface: 3 }));
  decal(layers[2], -44, flatMaterial({ decal: true, doubleSide: true, marks: true, emissive: [0.012, 0.01, 0.008], surface: 3 }));
  if (elevated.pos.length) {
    const mesh = new THREE.Mesh(flatGeometry(elevated), flatMaterial({ doubleSide: true, offset: true, marks: true, emissive: [0.012, 0.01, 0.008], surface: 3 }));
    mesh.frustumCulled = false;
    mesh.layers.enable(1); // bridges shade the streets under them
    scene.add(mesh);
    stats.triangles += elevated.idx.length / 3;
  }
  const lampGeo = new THREE.BufferGeometry();
  lampGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(lamps), 3));
  const lights = new THREE.Points(lampGeo, lightsMaterial());
  lights.frustumCulled = false;
  lights.visible = false;
  scene.add(lights);
  stats.lamps = lamps.length / 3;
  await breathe();

  // buildings, grouped into square chunks so the renderer can cull what is off screen
  await shopFlavours(city, due, breathe);
  await run(shopNamesSteps(city, due));
  const chunks = new Map();
  for (const b of city.buildings) {
    if (due()) await breathe();
    if (b.lm != null && skip.has(b.lm)) continue;
    if (b.l2 && city.lod2Data) continue; // drawn in its PLATEAU LOD2 shape instead (below, src/lod2.js)
    const k = Math.floor(b.p[0] / CHUNK) * 4096 + Math.floor(b.p[1] / CHUNK);
    let list = chunks.get(k);
    if (!list) chunks.set(k, (list = []));
    list.push(b);
  }
  const material = buildingMaterial();
  let done = 0;
  for (const list of chunks.values()) {
    const o = { pos: [], nor: [], col: [], uv: [], info: [], b: [], idx: [] };
    for (const b of list) {
      addBuilding(b, o);
      if (due()) await breathe();
    }
    const mesh = new THREE.Mesh(await run(buildingGeometrySteps(o, due)), material);
    mesh.layers.enable(1); // layer 1 = things that cast sun shadows
    mesh.layers.enable(2); // layer 2 = buildings, for the contact map (shadows.js ContactMap)
    scene.add(mesh);
    stats.triangles += o.idx.length / 3;
    done += list.length;
    onProgress(`建造楼宇 ${done.toLocaleString()} / ${city.buildings.length.toLocaleString()}`);
    await breathe();
  }
  // the PLATEAU LOD2 buildings (city.lod2Data: the bytes of public/<city.lod2.file>, loaded by the caller)
  if (city.lod2Data) {
    stats.lod2 = await run(addLod2Steps(scene, city.lod2Data, material, opts.lod2Keep, due));
    stats.triangles += stats.lod2.triangles;
  }
  // Tokyo Station, built in code on its LOD2 footprint (src/station.js; city.lod2.station)
  const station = await run(addStationSteps(scene, city, due));
  if (station) stats.triangles += station.userData.triangles;

  return { stats, lights };
}
