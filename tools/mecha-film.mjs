// The mecha film: six shots of the player's mecha flying through Tokyo, about 30 s, dusk into night.
// The choreography is data plus small generators in tools/mecha-shots.mjs; this tool turns it into the
// game's shot files, checks it against the game's own colliders with the game's own MechaRig, draws a
// diagram per shot, and bakes what Blender needs.
//
//   node tools/mecha-film.mjs plan  [--fps 30] [--out renders/mecha-plan]
//        writes shots/mecha/<area>.json (Director files with a `mecha` field per shot), shots/mecha/film.json
//        (the order, for record.mjs --film and assemble.mjs) and shots/mecha/cues.json (for the score),
//        checks every shot (collisions, screen size, line of sight, speeds) and draws <out>/NN-<shot>.png
//   node tools/mecha-film.mjs bake  [--fps 60] [--samples 16] [--shutter 0.5] [--lead 6] [--shot N]
//        the mecha per frame for Blender, run exactly as the recorder steps it, to export/<area>/mecha/NN-<shot>.json
//        (the camera, cars, trains and fireworks of the same shots: node tools/bake-shots.mjs shots/mecha/<area>.json --fps 60)
//   node tools/mecha-film.mjs model [--out export/mecha]
//        the near-detail mecha, 16 parts, as model.json (for tools/blender_mecha.py) and mecha.glb
//
// Coordinates are the game's: metres, +x east, +y up, +z south, each district's own frame.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { Colliders } from '../src/collide.js';
import { Director } from '../src/director.js';
import { MechaRig, MechaSystem, PARTS } from '../src/mecha.js';
import { FILM_MECHA, mechaPath, recorderSteps, shotTime, stepRig } from '../src/mecha-path.js';
import { Surfaces } from '../src/surfaces.js';
import { towerColliders } from '../src/towers.js';
import { FILM, SHOTS } from './mecha-shots.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    fps: { type: 'string' },
    samples: { type: 'string', default: '16' },
    shutter: { type: 'string', default: '0.5' },
    lead: { type: 'string', default: '6' },
    out: { type: 'string' },
    shot: { type: 'string' },
    quiet: { type: 'boolean', default: false },
    area: { type: 'string' },
    at: { type: 'string' },
    side: { type: 'string' },
  },
});
const command = positionals[0] || 'plan';
const ASPECT = FILM.size[0] / FILM.size[1];
const MECHA_R = 3, CAMERA_R = 1;
const r1 = (v) => Math.round(v * 10) / 10, r2 = (v) => Math.round(v * 100) / 100, r4 = (v) => Math.round(v * 1e4) / 1e4;
const slug = (name) => name.normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase().replace(/[^\p{Letter}\p{Number}]+/gu, '-').replace(/^-|-$/g, '') || 'shot';

// ---------------------------------------------------------------- the world a shot flies through
const worlds = new Map();
async function world(area) {
  if (worlds.has(area)) return worlds.get(area);
  const city = JSON.parse(await readFile(join(ROOT, `public/cities/${area}.json`), 'utf8'));
  const towers = towerColliders(city);
  const w = {
    area,
    city,
    colliders: new Colliders(city.buildings.concat(towers)),
    surfaces: new Surfaces(city.roads),
    // the towers as round solids (the lattice between the colliders' boxes is see-through, but solid to fly into)
    towers: (city.towers || []).map((t) => ({ ...t, radius: towerRadius(t, towers) })),
    rails: [],
    trees: city.trees || [],
  };
  for (const r of city.rails?.t || []) {
    if (!r.y || !r.y.some((v) => v > 3)) continue;
    for (let i = 0; i + 3 < r.p.length; i += 2) w.rails.push({ x0: r.p[i], z0: r.p[i + 1], y0: r.y[i / 2], x1: r.p[i + 2], z1: r.p[i + 3], y1: r.y[i / 2 + 1] });
  }
  worlds.set(area, w);
  return w;
}
// Tokyo Tower's legs as built (src/towers.js TT.half: half the distance between leg centres, by height)
const TT_HALF = [[0, 44], [20, 36.6], [40, 30.6], [60, 25.8], [80, 22], [100, 19], [120, 16.6], [141.1, 14.5], [200, 9.4], [252.65, 4.9], [333, 2]];
const curveAt = (pts, y) => {
  if (y <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (y <= pts[i][0]) return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * (y - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]);
  return pts[pts.length - 1][1];
};
// the distance from a tower's axis inside which it is solid at height y: its colliders' outer corners,
// and for Tokyo Tower the lattice itself between them (leg centres at TT_HALF, legs up to 8 m thick)
function towerRadius(t, boxes) {
  const mine = boxes.filter((b) => {
    let cx = 0, cz = 0;
    for (let i = 0; i < b.p.length; i += 2) { cx += b.p[i]; cz += b.p[i + 1]; }
    return Math.hypot(cx / (b.p.length / 2) - t.x, cz / (b.p.length / 2) - t.z) < 80;
  });
  return (y) => {
    if (y < 0 || y > t.h) return 0;
    let r = 0;
    for (const b of mine) if (y >= b.m && y <= b.h) for (let i = 0; i < b.p.length; i += 2) r = Math.max(r, Math.hypot(b.p[i] - t.x, b.p[i + 1] - t.z));
    if (t.id === 'tokyotower') r = Math.max(r, curveAt(TT_HALF, y) * Math.SQRT2 + 0.75 + 6.8 * Math.exp(-y / 48) / 2);
    return r;
  };
}

// How far (x, y, z) is from the nearest solid thing, up to `reach` metres: building walls and roofs, the
// towers, raised road decks, elevated railways (a train's height above them) and the ground. Negative inside.
function clearance(w, x, y, z, reach = 40) {
  let best = y; // the ground
  const deck = w.surfaces.heightAt(x, z, y + reach, reach * 2);
  if (deck > -Infinity && Math.abs(y - deck) < best) best = Math.min(best, Math.abs(y - deck)); // (a deck above or below)
  const C = w.colliders, CELL = 40, seen = new Set();
  for (let i = Math.floor((x - reach) / CELL); i <= Math.floor((x + reach) / CELL); i++)
    for (let j = Math.floor((z - reach) / CELL); j <= Math.floor((z + reach) / CELL); j++)
      for (const idx of C.grid.get(i * 65536 + j) || []) {
        if (seen.has(idx)) continue;
        seen.add(idx);
        const it = C.items[idx];
        if (x < it.x0 - reach || x > it.x1 + reach || z < it.z0 - reach || z > it.z1 + reach) continue;
        const inside = C._inside(it, x, z);
        let dh = inside ? 0 : ringDistance(it.p, x, z);
        if (dh > reach) continue;
        // vertical: above the roof, below the underside, or within the span
        const dv = y > it.y1 ? y - it.y1 : y < it.y0 ? it.y0 - y : 0;
        const d = dv > 0 ? Math.hypot(dh, dv) : inside ? -Math.min(y - it.y0, it.y1 - y) : dh;
        if (d < best) best = d;
      }
  for (const t of w.towers) {
    const dh = Math.hypot(x - t.x, z - t.z);
    if (dh > 120) continue;
    for (const dy of [-2, 0, 2]) {
      const r = t.radius(y + dy);
      if (r > 0) best = Math.min(best, Math.hypot(Math.max(0, dh - r), dy) * (dh < r ? -1 : 1));
    }
    if (y > t.h && dh < 6) best = Math.min(best, y - t.h);
  }
  // street trees: a crown about 3.5 m round on a trunk, up to about 10 m (times the tree's scale)
  if (y < 20) for (let i = 0; i < w.trees.length; i += 3) {
    const dx = x - w.trees[i], dz = z - w.trees[i + 1];
    if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
    const s = w.trees[i + 2], top = 10 * s, dv = y > top ? y - top : 0;
    best = Math.min(best, Math.hypot(Math.max(0, Math.hypot(dx, dz) - 3.5 * s), dv));
  }
  for (const s of w.rails) {
    const dx = s.x1 - s.x0, dz = s.z1 - s.z0, l2 = dx * dx + dz * dz;
    let u = l2 > 0 ? ((x - s.x0) * dx + (z - s.z0) * dz) / l2 : 0;
    u = Math.max(0, Math.min(1, u));
    const dh = Math.max(0, Math.hypot(x - s.x0 - dx * u, z - s.z0 - dz * u) - 6);
    if (dh > reach) continue;
    const ry = s.y0 + (s.y1 - s.y0) * u; // deck; trains and wires up to 6 m above it
    const dv = y > ry + 6 ? y - ry - 6 : y < ry - 1 ? ry - 1 - y : 0;
    best = Math.min(best, Math.hypot(dh, dv));
  }
  return best;
}
function ringDistance(p, x, z) {
  let best = Infinity;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const ax = p[j], az = p[j + 1], bx = p[i], bz = p[i + 1], dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    let u = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
    u = Math.max(0, Math.min(1, u));
    best = Math.min(best, Math.hypot(x - ax - dx * u, z - az - dz * u));
  }
  return best;
}
// is the straight line a -> b through something solid? (every 0.75 m; the ends themselves are left out)
function blocked(w, a, b, skipEnd = 2.5) {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), n = Math.ceil(d / 0.75);
  for (let k = 1; k < n; k++) {
    const u = k / n;
    if (u * d < 1 || (1 - u) * d < skipEnd) continue;
    const x = a[0] + (b[0] - a[0]) * u, y = a[1] + (b[1] - a[1]) * u, z = a[2] + (b[2] - a[2]) * u;
    if (y < 0.2) return 'ground';
    if (w.colliders.hitPoint(x, z, y - 0.01, y + 0.01)) return 'building';
    const deck = w.surfaces.heightAt(x, z, y, 0.6);
    if (deck > -Infinity && y > deck - 1.2 && y < deck + 0.2) return 'deck';
    for (const t of w.towers) if (inLeg(t, x, y, z)) return 'tower';
  }
  return null;
}
// Tokyo Tower's four legs between the Main Deck and the Top Deck (the colliders stop at the Main Deck; above
// it the tower is open lattice: a line of sight is hidden only where a leg crosses it)
function inLeg(t, x, y, z) {
  if (t.id !== 'tokyotower' || y < 158 || y > 244.6) return false;
  const a = (-t.yaw * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), dx = x - t.x, dz = z - t.z;
  const u = dx * c - dz * s, v = dx * s + dz * c, h = curveAt(TT_HALF, y), side = (1.25 + 6.8 * Math.exp(-y / 48)) / 2 + 0.3;
  return Math.abs(Math.abs(u) - h) < side && Math.abs(Math.abs(v) - h) < side;
}
// How much of Tokyo Tower a camera at `cam` sees, ignoring the frame (the tower's own structure never blocks
// it): points up its axis every 9 m from the ground to the antenna tip, and its four feet. A sight line is
// marched from the camera; points within the tower's own outline (its legs' spread at that height, plus 6 m)
// are skipped. Returns { share: of the axis points seen, feet: how many of 4 are seen, seen: [bool per axis
// point], ys: their heights }.
// The Skytree: its own outline is its section's radius (src/towers.js ST.radius, the decks wider), plus 6 m;
// its "feet" are three points round its base.
const ST_R = (y) => (y > 325 && y < 362 ? 27 : y > 434 && y < 462 ? 18.5 : y > 496 ? 4 : curveAt([[0, 24.5], [40, 22.6], [100, 20.6], [180, 18.9], [260, 17.7], [320, 17.0], [360, 16.3], [420, 15.2], [450, 14.4], [470, 12.6], [485, 9.6], [496, 6.0]], y));
// (the Tocho: its east face, the line of points 1 m out from it, nothing of its own in the way)
const TOCHO = { id: 'tocho', x: -806, z: 166, h: 243, yaw: 0 }, TOCHO_W = { ...TOCHO, x: -873 }; // (TOCHO_W: its west face)
const sightRadius = (t, y) => t.id === 'tocho' ? 0 : (t.id === 'skytree' ? ST_R(Math.max(0, y)) : curveAt(TT_HALF, Math.max(0, y)) * Math.SQRT2);
function towerSight(w, cam, t = w.towers.find((q) => q.id === 'tokyotower' || q.id === 'skytree')) {
  const ys = [], seen = [];
  const a = (-t.yaw * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
  const hidden = (b) => {
    const d = Math.hypot(b[0] - cam[0], b[1] - cam[1], b[2] - cam[2]), n = Math.ceil(d / 1.5);
    for (let k = 1; k < n; k++) {
      const u = k / n, x = cam[0] + (b[0] - cam[0]) * u, y = cam[1] + (b[1] - cam[1]) * u, z = cam[2] + (b[2] - cam[2]) * u;
      if (u * d < 1) continue;
      if (Math.hypot(x - t.x, z - t.z) < sightRadius(t, y) + 6) continue;
      if (y < 0.2) return true;
      if (w.colliders.hitPoint(x, z, y - 0.01, y + 0.01)) return true;
      const deck = w.surfaces.heightAt(x, z, y, 0.6);
      if (deck > -Infinity && y > deck - 1.2 && y < deck + 0.2) return true;
    }
    return false;
  };
  for (let y = 2; y <= t.h; y += 9) { ys.push(y); seen.push(!hidden([t.x, y, t.z])); }
  ys.push(t.h); seen.push(!hidden([t.x, t.h, t.z]));
  let feet = 0;
  const footAt = [], footSeen = [];
  const corners = t.id === 'skytree' ? [0, 120, 240].map((d) => [Math.sin(d * D2R) / Math.SQRT2, Math.cos(d * D2R) / Math.SQRT2]) : [[1, 1], [1, -1], [-1, -1], [-1, 1]];
  if (t.id === 'tocho') {
    for (const dz of [-46, 0, 46]) { const q = [t.x, 3, t.z + dz], ok = !hidden(q); if (ok) feet++; footAt.push(q); footSeen.push(ok); }
    return { share: seen.filter(Boolean).length / seen.length, feet, seen, ys, footAt, footSeen, t };
  }
  for (const [sx, sz] of corners) {
    const h = t.id === 'skytree' ? 24 * Math.SQRT2 : curveAt(TT_HALF, 3), u = sx * h, v = sz * h, q = [t.x + u * c + v * sn, 3, t.z - u * sn + v * c];
    const ok = !hidden(q);
    if (ok) feet++;
    footAt.push(q); footSeen.push(ok);
  }
  return { share: seen.filter(Boolean).length / seen.length, feet, seen, ys, footAt, footSeen, t };
}
// does the line a -> b pass through a tower's lattice (visible through it, but partly hidden)?
function throughLattice(w, a, b) {
  for (const t of w.towers) {
    for (let k = 1; k < 40; k++) {
      const u = k / 40, x = a[0] + (b[0] - a[0]) * u, y = a[1] + (b[1] - a[1]) * u, z = a[2] + (b[2] - a[2]) * u;
      if (Math.hypot(x - t.x, z - t.z) < t.radius(y)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------- the shots as the game reads them
// the mecha as a function of shot time (for the camera's generators): the eye, its velocity, the centre
function mechaOf(shot) {
  const path = mechaPath(shot.mecha), s = {};
  return {
    path,
    at: (t) => ({ ...path.at(t, s) }),
    eye: (t) => { const p = path.at(t, s); return [p.x, p.y, p.z]; },
    centre: (t) => { const p = path.at(t, s); return [p.x, p.y - 1.15, p.z]; },
    vel: (t) => { const p = path.at(t, s); return [p.vx, p.vy, p.vz]; },
    heading: (t) => { const p = path.at(t, s); return Math.atan2(p.vx, -p.vz); },
  };
}
// The camera of a shot as Director keys: its generators sampled finely, smoothed (a Gaussian of `smooth`
// seconds; position and aim separately), then keyed every 1/KEY_RATE s with explicit times.
const KEY_RATE = 20, SAMPLE_RATE = 120;
const D2R = Math.PI / 180;
function cameraKeys(shot) {
  const M = mechaOf(shot), cam = shot.camera, D = shot.duration;
  const pad = 0.6, n = Math.round((D + 2 * pad) * SAMPLE_RATE);
  const T = [], P = [], L = [], F = [], R = [];
  for (let i = 0; i <= n; i++) {
    const t = -pad + i / SAMPLE_RATE;
    T.push(t);
    P.push(cam.pos(t, M));
    L.push(cam.look(t, M));
    F.push(cam.fov ? cam.fov(t, M) : 55);
    R.push(cam.roll ? cam.roll(t, M) : 0);
  }
  const gauss = (arr, sigma) => {
    if (!sigma) return arr;
    const k = Math.ceil(3 * sigma * SAMPLE_RATE), wts = [];
    for (let j = -k; j <= k; j++) wts.push(Math.exp(-0.5 * (j / (sigma * SAMPLE_RATE)) ** 2));
    return arr.map((_, i) => {
      let out = Array.isArray(arr[0]) ? arr[0].map(() => 0) : 0;
      let sum = 0;
      for (let j = -k; j <= k; j++) {
        const v = arr[Math.max(0, Math.min(arr.length - 1, i + j))], wt = wts[j + k];
        sum += wt;
        if (Array.isArray(out)) for (let c = 0; c < out.length; c++) out[c] += v[c] * wt;
        else out += v * wt;
      }
      return Array.isArray(out) ? out.map((v) => v / sum) : out / sum;
    });
  };
  const Ps = gauss(P, cam.smooth ?? 0.08), Ls = gauss(L, cam.smoothLook ?? cam.smooth ?? 0.08), Fs = gauss(F, 0.1), Rs = gauss(R, 0.1);
  const keys = [];
  let lastYaw = null;
  for (let i = 0; i <= Math.round(D * KEY_RATE); i++) {
    const t = i / KEY_RATE, j = Math.round((t + pad) * SAMPLE_RATE);
    const p = Ps[j], l = Ls[j], dx = l[0] - p[0], dy = l[1] - p[1], dz = l[2] - p[2];
    let yaw = Math.atan2(dx, -dz);
    if (lastYaw !== null) yaw = lastYaw + Math.atan2(Math.sin(yaw - lastYaw), Math.cos(yaw - lastYaw)); // (unwrapped)
    lastYaw = yaw;
    // handheld or impact shake on top of the smoothed move: cam.shake(t) is its size in degrees
    const sh = cam.shake ? cam.shake(t, M) * D2R : 0;
    const wob = (a, b, c) => (Math.sin(2 * Math.PI * a * t + 1.3) + 0.6 * Math.sin(2 * Math.PI * b * t + 4.1) + 0.35 * Math.sin(2 * Math.PI * c * t + 2.2)) / 1.95;
    const key = { pos: p.map(r4), yaw: r4(yaw + sh * wob(3.1, 5.7, 8.3)), pitch: r4(Math.atan2(dy, Math.hypot(dx, dz)) + sh * wob(4.3, 6.9, 9.1)), fov: r2(Fs[j]), time: r4(t / D) };
    const roll = Rs[j] + 0.5 * sh * wob(2.3, 4.9, 7.4);
    if (Math.abs(roll) > 1e-4) key.roll = r4(roll);
    keys.push(key);
  }
  keys[0].time = 0;
  keys[keys.length - 1].time = 1;
  return keys;
}
function shotEntry(shot) {
  const entry = { name: shot.name, duration: shot.duration, ease: 'linear', keys: cameraKeys(shot), night: shot.night, mecha: shot.mecha, intent: shot.intent };
  if (shot.sky) entry.sky = shot.sky;
  if (shot.fx) entry.fx = shot.fx; // (the film's look: tools/mecha-driver.js)
  if (shot.events?.length) entry.events = shot.events;
  return entry;
}
function shotFiles() {
  const files = new Map(); // area -> Director file
  const index = new Map(); // shot -> { area, index, file }
  for (const shot of SHOTS) {
    if (!files.has(shot.area)) files.set(shot.area, { version: 1, area: shot.area, about: 'The mecha film (tools/mecha-film.mjs plan writes this file from tools/mecha-shots.mjs: change it there). Each shot carries `mecha`, the flyer\'s path, which tools/mecha-driver.js plays in the page while record.mjs records it.', shots: [] });
    const f = files.get(shot.area);
    index.set(shot, { area: shot.area, index: f.shots.length, file: `shots/mecha/${shot.area}.json` });
    f.shots.push(shotEntry(shot));
  }
  return { files, index };
}

// ---------------------------------------------------------------- the rig, run as the recorder runs it
function newRig() {
  const rig = new MechaRig(FILM_MECHA.colour);
  rig.seed = FILM_MECHA.seed;
  rig.t = FILM_MECHA.t;
  return rig;
}
// frames: one record per recorded frame, after its last step (the state the frame is drawn with)
function simulate(shot, { fps, samples = 1, shutter = 0.5, lead = 6 }, record) {
  const rig = newRig(), path = mechaPath(shot.mecha), p = {};
  const info = recorderSteps({ duration: shot.duration, fps, samples, shutter, lead, events: shot.events || [] }, (dt, clock, frame, last) => {
    const tau = shotTime(clock, fps);
    path.at(tau, p);
    stepRig(rig, dt, p);
    if (last) record(rig, frame, tau, p);
  });
  return info;
}

// the mecha's vertices by part, near detail (the game's own geometry: MechaSystem's, model type 0)
let modelCache = null;
function mechaModel() {
  if (modelCache) return modelCache;
  const sys = new MechaSystem(null), g = sys.mesh.geometry, A = g.attributes;
  const av = A.aAv.array, pos = A.position.array, nor = A.normal.array, col = A.aColor.array, glw = A.aGlow.array, fin = A.aFinish.array, idx = g.index.array;
  const parts = Array.from({ length: PARTS }, () => ({ pos: [], nor: [], col: [], glow: [], finish: [], accent: [], idx: [], map: new Map() }));
  const vert = (v) => {
    const part = parts[Math.round(av[v * 4])];
    let k = part.map.get(v);
    if (k === undefined) {
      k = part.pos.length / 3;
      part.map.set(v, k);
      part.pos.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
      part.nor.push(nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2]);
      part.col.push(col[v * 3], col[v * 3 + 1], col[v * 3 + 2]);
      part.glow.push(glw[v * 3], glw[v * 3 + 1], glw[v * 3 + 2]);
      part.finish.push(fin[v] / 255);
      part.accent.push(av[v * 4 + 1], av[v * 4 + 3]);
    }
    return k;
  };
  for (let i = 0; i < idx.length; i += 3) {
    if (av[idx[i] * 4 + 2] !== 0) continue; // (the far model)
    const part = parts[Math.round(av[idx[i] * 4])];
    part.idx.push(vert(idx[i]), vert(idx[i + 1]), vert(idx[i + 2]));
  }
  for (const part of parts) delete part.map;
  modelCache = parts;
  return parts;
}
// a thinned set of model points per part, for projecting onto the screen
let pointCache = null;
function mechaPoints() {
  if (pointCache) return pointCache;
  pointCache = mechaModel().map((part) => {
    const out = [];
    for (let i = 0; i < part.pos.length / 3; i += 5) out.push(new Vector3(part.pos[i * 3], part.pos[i * 3 + 1], part.pos[i * 3 + 2]));
    return out;
  });
  return pointCache;
}

// ---------------------------------------------------------------- checks
function project(cam, p, out) {
  // cam: { pos, quat, fov }; returns false behind the camera
  out.copy(p).sub(cam._p).applyQuaternion(cam._qi);
  if (out.z > -0.05) return false;
  const ty = Math.tan((cam.fov * Math.PI) / 360);
  out.set(out.x / -out.z / (ty * ASPECT), out.y / -out.z / ty, -out.z);
  return true;
}
async function checkShot(shot, fps) {
  const w = await world(shot.area);
  const director = new Director();
  director.fromJSON({ version: 1, shots: [shotEntry(shot)] });
  const cams = director.bake(fps).frames.map(({ pos, quat, fov }) => ({ pos, quat, fov, _p: new Vector3(...pos), _qi: new Quaternion(...quat).invert() }));
  const pts = mechaPoints(), v = new Vector3(), q = new Vector3();
  const rows = [];
  simulate(shot, { fps, samples: 1, lead: 6 }, (rig, i, tau, p) => {
    const cam = cams[i];
    const row = { t: i / fps, tau, visible: rig.visible, deploy: rig.deploy, centre: rig.centre.toArray(), eye: [p.x, p.y, p.z], vel: [p.vx, p.vy, p.vz], acc: [p.ax, p.ay, p.az], cam: cam.pos, fov: cam.fov, flame: rig.flame.len, bright: rig.flame.bright, brake: rig.brake, fast: rig.fast, flash: rig.flash, yaw: rig.yaw };
    // on the screen: the bounding box of the model's points, and how much of it is inside the frame
    if (rig.visible) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, behind = 0;
      for (let k = 0; k < PARTS; k++)
        for (const pt of pts[k]) {
          q.copy(pt).applyMatrix4(rig.mats[k]);
          if (!project(cam, q, v)) { behind++; continue; }
          x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
        }
      row.box = behind ? null : [x0, y0, x1, y1];
      row.height = behind ? 0 : (y1 - y0) / 2; // of the frame's height
      const cx0 = Math.max(-1, x0), cx1 = Math.min(1, x1), cy0 = Math.max(-1, y0), cy1 = Math.min(1, y1);
      row.inFrame = behind || x1 <= x0 ? 0 : Math.max(0, cx1 - cx0) * Math.max(0, cy1 - cy0) / ((x1 - x0) * (y1 - y0));
      row.onScreenHeight = behind ? 0 : Math.max(0, cy1 - cy0) / 2;
      project(cam, q.fromArray(row.centre), v) ? (row.at = [v.x, v.y]) : (row.at = null);
      row.distance = Math.hypot(cam.pos[0] - row.centre[0], cam.pos[1] - row.centre[1], cam.pos[2] - row.centre[2]);
      const toCore = blocked(w, cam.pos, rig.coreAt.toArray()), toCentre = blocked(w, cam.pos, row.centre), toEye = blocked(w, cam.pos, rig.eyeAt.toArray());
      row.los = toCore && toCentre && toEye ? toCentre : null;
      row.lattice = throughLattice(w, cam.pos, row.centre);
      // its face or chest towards the camera: the body's or the head's forward (-z) within about 70 degrees of
      // the line to the camera
      const to = new Vector3(...cam.pos).sub(rig.centre).normalize();
      const fwd = (k) => new Vector3(0, 0, -1).transformDirection(rig.mats[k]).dot(to);
      row.facing = Math.max(fwd(0), fwd(1));
      // the points the shot keeps out of the frame (shot.avoid), seen
      if (shot.avoid) row.avoid = shot.avoid.some((pt) => project(cam, q.fromArray(pt), v) && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 && !blocked(w, cam.pos, pt, 1));
    }
    // Tokyo Tower: how much of its height is in the frame and not hidden (every 3rd frame; the rest copy it)
    const mark = shot.landmark ? { yaw: 0, ...shot.landmark } : w.towers.find((t) => t.id === 'tokyotower' || t.id === 'skytree');
    if (mark) {
      if (i % 3 === 0 || !rows.length) {
        const ts = towerSight(w, cam.pos, mark), inF = (pt) => project(cam, q.fromArray(pt), v) && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1;
        // its width on screen at the mecha's height: the span between two points either side of the axis
        const T = ts.t, my = Math.min(Math.max(row.centre[1], 1), T.h - 1), dx = T.x - cam.pos[0], dz = T.z - cam.pos[2], dl = Math.hypot(dx, dz) || 1;
        const rad = sightRadius(T, my), side = [-dz / dl, dx / dl];
        let width = 0;
        if (project(cam, q.set(T.x + side[0] * rad, my, T.z + side[1] * rad), v)) { const a = v.x; if (project(cam, q.set(T.x - side[0] * rad, my, T.z - side[1] * rad), v)) width = Math.abs(v.x - a) / 2; }
        const vis = ts.ys.map((y, k) => ts.seen[k] && inF([ts.t.x, y, ts.t.z]));
        const deckK = ts.ys.findIndex((y) => y >= 150);
        row.tower = { id: T.id, width, share: vis.filter(Boolean).length / vis.length, tip: vis[vis.length - 1], deck: vis[deckK], feet: ts.footAt.filter((pt, k) => ts.footSeen[k] && inF(pt)).length, base: vis[0] };
      } else row.tower = rows[rows.length - 1].tower;
    }
    row.mClear = clearance(w, ...row.centre);
    row.cClear = clearance(w, ...cam.pos);
    rows.push(row);
  });
  if (process.env.MECHA_ROWS) // (a per-tenth table, for tuning)
    for (const r of rows) if (Math.round(r.t * fps) % Math.max(1, Math.round(fps / 10)) === 0)
      console.log(`  ${r.t.toFixed(2)}  h ${((r.height ?? 0) * 100).toFixed(1).padStart(5)} %  in ${(r.inFrame ?? 0).toFixed(2)}  at ${r.at ? r.at.map((v) => v.toFixed(2)).join(',') : '-'}  d ${(r.distance ?? 0).toFixed(1)}  face ${(r.facing ?? 0).toFixed(2)}  tower ${r.tower ? (r.tower.share * 100).toFixed(0) : '-'}  acc ${Math.hypot(...r.acc).toFixed(0)}  horizon ${(() => { const q = r.cam && cams[Math.round(r.t * fps)]; if (!q) return '-'; const f = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...q.quat)); return (-Math.tan(Math.asin(f.y)) / Math.tan((q.fov * Math.PI) / 360)).toFixed(2); })()}`);
  return { shot, rows, cams, fps, world: w };
}

function stats(result) {
  const { rows, fps, shot } = result, dt = 1 / fps, out = { name: shot.name, area: shot.area, frames: rows.length };
  const mag = (a) => Math.hypot(...a);
  const seen = rows.filter((r) => r.visible);
  out.mechaSpeed = Math.max(...rows.map((r) => mag(r.vel)));
  out.mechaAccel = Math.max(...rows.map((r) => mag(r.acc)));
  out.mechaAccelAt = rows[rows.map((r) => mag(r.acc)).indexOf(out.mechaAccel)].t;
  out.mechaClear = Math.min(...seen.map((r) => r.mClear));
  out.mechaHits = seen.filter((r) => r.mClear < MECHA_R).map((r) => r.t);
  out.cameraClear = Math.min(...rows.map((r) => r.cClear));
  out.cameraHits = rows.filter((r) => r.cClear < CAMERA_R).map((r) => r.t);
  // the camera's motion, from the baked frames (what is recorded)
  const P = rows.map((r) => r.cam);
  const d1 = (A, i) => A[i + 1].map((v, c) => (v - A[i][c]) / dt);
  const V = P.slice(0, -1).map((_, i) => d1(P, i)), Ac = V.slice(0, -1).map((_, i) => d1(V, i)), J = Ac.slice(0, -1).map((_, i) => d1(Ac, i));
  out.cameraSpeed = Math.max(...V.map(mag));
  out.cameraAccel = Math.max(...Ac.map(mag));
  // (jerk and the change of turn leave out two frames at each end: the cut is a jump anyway, and the Director's
  // first spline segment starts with a small kink)
  const Jm = J.map(mag), inner = (A) => A.map((v, i) => (i < 2 || i > A.length - 3 ? 0 : v));
  out.cameraJerk = Math.max(...inner(Jm));
  out.cameraJerkAt = inner(Jm).indexOf(out.cameraJerk) * dt;
  out.cameraJerkEnds = Math.max(...Jm.slice(0, 2), ...Jm.slice(-2));
  out.cameraJerkMedian = Jm.slice().sort((a, b) => a - b)[J.length >> 1];
  // how fast the view turns (degrees a second), and how fast that changes
  const dirs = result.cams.map((c) => new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...c.quat)));
  const W = dirs.slice(0, -1).map((d, i) => (Math.acos(Math.min(1, d.dot(dirs[i + 1]))) * 180) / Math.PI / dt);
  out.turn = Math.max(...W);
  out.turnAt = W.indexOf(out.turn) * dt;
  out.turnAccel = Math.max(...W.slice(2, -3).map((w, i) => Math.abs(W[i + 3] - w) / dt));
  out.turnSpikes = W.slice(1, -1).filter((w, i) => w > 30 && w > 1.8 * Math.max(W[i], W[i + 2])).length; // a single frame turning much faster than both neighbours
  // where it is on the screen: the range its centre covers, as shares of the frame's width and height
  const at = seen.filter((r) => r.at && Math.abs(r.at[0]) <= 1.2 && Math.abs(r.at[1]) <= 1.2).map((r) => r.at);
  out.travel = at.length ? [(Math.max(...at.map((a) => Math.min(a[0], 1))) - Math.min(...at.map((a) => Math.max(a[0], -1)))) / 2, (Math.max(...at.map((a) => Math.min(a[1], 1))) - Math.min(...at.map((a) => Math.max(a[1], -1)))) / 2] : [0, 0];
  out.facing = rows.filter((r) => r.visible && (r.inFrame ?? 0) > 0.3 && r.facing > 0.34).length / rows.length;
  out.facingT = rows.filter((r) => r.visible && (r.inFrame ?? 0) > 0.3 && r.facing > 0.34).map((r) => r.t);
  out.avoid = rows.filter((r) => r.avoid).map((r) => r.t);
  // turns faster than 100 degrees a second, outside a pass (the mecha within 8 m of the lens)
  out.fastTurns = W.map((w, i) => (w > 100 && !((rows[i]?.distance ?? 99) < 8 || (rows[i + 1]?.distance ?? 99) < 8) ? i * dt : null)).filter((t) => t != null);
  const H = seen.map((r) => r.onScreenHeight * 100).sort((a, b) => a - b);
  out.height = H.length ? { min: H[0], median: H[H.length >> 1], max: H[H.length - 1] } : null;
  out.small = seen.filter((r) => r.onScreenHeight < 0.15).map((r) => r.t);
  out.large = seen.filter((r) => r.onScreenHeight > 0.45).map((r) => r.t);
  out.out = seen.filter((r) => (r.inFrame ?? 0) < 0.5).map((r) => r.t);
  out.hidden = seen.filter((r) => r.los).map((r) => `${r.t.toFixed(2)}${r.los[0]}`);
  out.lattice = seen.filter((r) => r.lattice).map((r) => r.t);
  out.distance = seen.length ? [Math.min(...seen.map((r) => r.distance)), Math.max(...seen.map((r) => r.distance))] : null;
  // Tokyo Tower in the frame: the share of its height seen; "whole": 97 % or more, with its tip, its Main Deck
  // and at least three feet (the fourth is often behind the others or the Foot Town block)
  if (rows.some((r) => r.tower)) {
    const sh = rows.map((r) => r.tower?.share ?? 0).sort((a, b) => a - b);
    const wd = rows.map((r) => r.tower?.width ?? 0).sort((a, b) => a - b);
    out.tower = { wmin: wd[0], wmedian: wd[wd.length >> 1], wmax: wd[wd.length - 1], min: sh[0], median: sh[sh.length >> 1], max: sh[sh.length - 1], name: { skytree: 'the Skytree', tocho: 'the Tocho', tokyotower: 'Tokyo Tower' }[rows.find((r) => r.tower)?.tower.id], whole: rows.filter((r) => r.tower && r.tower.tip && r.tower.deck && (r.tower.id === 'tokyotower' ? r.tower.share >= 0.97 && r.tower.feet >= 3 : r.tower.share >= 0.9)).map((r) => r.t) };
  }
  // the mecha's facing: a turn that reverses (turning one way, then back) where the shot does not ask for one
  // (shot.mecha.yawReverse: [[t0, t1], ...] allowed). Runs of the rig's yaw rate above 20 °/s of one sign that
  // turn it at least 8 degrees each; a reversal is two such runs of opposite sign within 0.6 s of each other.
  {
    const R2D = 180 / Math.PI, wrapR = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
    const runs = [];
    let cur = null;
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1], b = rows[i];
      if (!a.visible || !b.visible || a.yaw == null || b.yaw == null) { cur = null; continue; }
      const rate = (wrapR(b.yaw - a.yaw) * R2D) / dt, sg = Math.abs(rate) > 20 ? Math.sign(rate) : 0;
      if (!sg) { cur = null; continue; }
      if (!cur || cur.sg !== sg) runs.push((cur = { sg, t0: a.t, t1: b.t, turn: 0 }));
      cur.t1 = b.t;
      cur.turn += Math.abs(rate) * dt;
    }
    const big = runs.filter((r) => r.turn >= 8), allowed = shot.mecha.yawReverse || [];
    out.yawRuns = big;
    out.yawReversals = [];
    for (let i = 1; i < big.length; i++) {
      const a = big[i - 1], b = big[i];
      if (a.sg === b.sg || b.t0 - a.t1 > 0.6) continue;
      const at = (a.t1 + b.t0) / 2;
      if (!allowed.some(([t0, t1]) => at >= t0 && at <= t1)) out.yawReversals.push({ at, before: a.sg * a.turn, after: b.sg * b.turn });
    }
  }
  return out;
}
const spans = (times, fps) => {
  // [0.1, 0.133, 0.166, 1.2] -> "0.10-0.17, 1.20" (runs of consecutive frames)
  if (!times.length) return '-';
  const out = [];
  let a = times[0], b = times[0];
  for (const t of times.slice(1)) {
    if (t - b < 1.5 / fps) b = t;
    else { out.push(a === b ? a.toFixed(2) : `${a.toFixed(2)}-${b.toFixed(2)}`); a = b = t; }
  }
  out.push(a === b ? a.toFixed(2) : `${a.toFixed(2)}-${b.toFixed(2)}`);
  return `${out.join(', ')} (${times.length} f)`;
};

// ---------------------------------------------------------------- the diagram
function diagram(result, st) {
  const { rows, shot, world: w } = result;
  const W = 1500, H = 1090, svg = [];
  const vis = rows.filter((r) => r.visible);
  const allX = rows.map((r) => r.cam[0]).concat(vis.map((r) => r.centre[0])), allZ = rows.map((r) => r.cam[2]).concat(vis.map((r) => r.centre[2])), allY = rows.map((r) => r.cam[1]).concat(vis.map((r) => r.centre[1]));
  let x0 = Math.min(...allX), x1 = Math.max(...allX), z0 = Math.min(...allZ), z1 = Math.max(...allZ);
  const span = Math.max(x1 - x0, z1 - z0, 80) * 1.25, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  x0 = cx - span / 2; x1 = cx + span / 2; z0 = cz - span / 2; z1 = cz + span / 2;
  const S = 640 / span, ox = 20, oy = 60;
  const X = (x) => (ox + (x - x0) * S).toFixed(1), Z = (z) => (oy + (z - z0) * S).toFixed(1);
  const yMin = Math.min(...allY), yMax = Math.max(...allY);
  svg.push(`<rect width="${W}" height="${H}" fill="#15171c"/>`);
  svg.push(`<text x="20" y="30" fill="#fff" font-size="20" font-family="Helvetica">${shot.film[0]}-${shot.film[1]} s · ${shot.name} · ${shot.area} · ${(shot.intent || '').slice(0, 95)}${(shot.intent || '').length > 95 ? '…' : ''}</text>`);
  svg.push(`<text x="20" y="50" fill="#aaa" font-size="12" font-family="Helvetica">top view, north up, grid 50 m; red roofs reach the flight band (${Math.round(yMin - 5)}-${Math.round(yMax + 5)} m)</text>`);
  svg.push(`<text x="20" y="${oy + 656}" fill="#aaa" font-size="12" font-family="Helvetica">orange: mecha centre (labels: seconds), cyan: camera, grey lines: sight lines every 0.5 s (red: blocked); purple: raised decks; amber rings: tower solids</text>`);
  svg.push(`<clipPath id="c"><rect x="${ox}" y="${oy}" width="640" height="640"/></clipPath><g clip-path="url(#c)"><rect x="${ox}" y="${oy}" width="640" height="640" fill="#202329"/>`);
  for (const a of w.city.areas || []) if (a.k === 'water') svg.push(`<polygon points="${ring(a.p, X, Z)}" fill="#1d3a60"/>`);
  for (const r of w.city.roads) if (near(r.p, x0, x1, z0, z1)) svg.push(`<polyline points="${ring(r.p, X, Z)}" fill="none" stroke="${r.y?.some((v) => v > 0.3) ? '#9c55c8' : '#3a3e46'}" stroke-width="${Math.max(1, r.w * S)}"/>`);
  for (const b of w.city.buildings) {
    if (!near(b.p, x0, x1, z0, z1)) continue;
    const inBand = b.h > yMin - 5 && (b.m || 0) < yMax + 5;
    const k = Math.min(1, b.h / 250);
    svg.push(`<polygon points="${ring(b.p, X, Z)}" fill="${inBand ? `rgb(${170 + 80 * k | 0},70,60)` : `rgb(${70 + 90 * k | 0},${74 + 90 * k | 0},${84 + 90 * k | 0})`}"/>`);
  }
  for (const t of w.towers) for (let y = 0; y < t.h; y += 40) svg.push(`<circle cx="${X(t.x)}" cy="${Z(t.z)}" r="${(t.radius(y) * S).toFixed(1)}" fill="none" stroke="#ffb04080"/>`);
  for (let x = Math.ceil(x0 / 50) * 50; x < x1; x += 50) svg.push(`<line x1="${X(x)}" y1="${oy}" x2="${X(x)}" y2="${oy + 640}" stroke="#ffffff18"/>`);
  for (let z = Math.ceil(z0 / 50) * 50; z < z1; z += 50) svg.push(`<line x1="${ox}" y1="${Z(z)}" x2="${ox + 640}" y2="${Z(z)}" stroke="#ffffff18"/>`);
  const step = Math.round(result.fps / 2);
  rows.forEach((r, i) => {
    if (i % step || !r.visible) return;
    svg.push(`<line x1="${X(r.cam[0])}" y1="${Z(r.cam[2])}" x2="${X(r.centre[0])}" y2="${Z(r.centre[2])}" stroke="${r.los ? '#ff3030' : '#ffffff50'}" stroke-width="1"/>`);
    svg.push(`<text x="${+X(r.centre[0]) + 4}" y="${+Z(r.centre[2]) - 4}" fill="#ffb070" font-size="11">${r.t.toFixed(1)}</text>`);
  });
  svg.push(`<polyline points="${rows.map((r) => `${X(r.cam[0])},${Z(r.cam[2])}`).join(' ')}" fill="none" stroke="#40d0ff" stroke-width="2.5"/>`);
  svg.push(`<polyline points="${rows.filter((r) => r.visible).map((r) => `${X(r.centre[0])},${Z(r.centre[2])}`).join(' ')}" fill="none" stroke="#ff9040" stroke-width="3"/>`);
  for (const r of rows.filter((r) => r.visible && r.mClear < MECHA_R)) svg.push(`<circle cx="${X(r.centre[0])}" cy="${Z(r.centre[2])}" r="5" fill="#ff0000"/>`);
  for (const r of rows.filter((r) => r.cClear < CAMERA_R)) svg.push(`<circle cx="${X(r.cam[0])}" cy="${Z(r.cam[2])}" r="5" fill="#ff00ff"/>`);
  const r0 = rows[0];
  svg.push(`<circle cx="${X(r0.cam[0])}" cy="${Z(r0.cam[2])}" r="5" fill="#40d0ff"/><circle cx="${X(r0.centre[0])}" cy="${Z(r0.centre[2])}" r="5" fill="#ff9040"/>`);
  svg.push('</g>');
  // side view: altitude against time, with the tallest roof (or the tower) under the mecha's and the camera's track
  const sx0 = 700, sw = 770, sy0 = 60, sh = 300, T = shot.duration;
  const top = Math.max(yMax + 20, 40), TX = (t) => (sx0 + (t / T) * sw).toFixed(1), YY = (y) => (sy0 + sh - (y / top) * sh).toFixed(1);
  svg.push(`<rect x="${sx0}" y="${sy0}" width="${sw}" height="${sh}" fill="#202329"/>`);
  svg.push(`<text x="${sx0}" y="${sy0 - 6}" fill="#aaa" font-size="13">side: altitude (m) by time: mecha (orange), camera (cyan); grey: highest roof or deck within 6 m under each</text>`);
  for (let y = 0; y <= top; y += top > 200 ? 50 : top > 80 ? 20 : 10) svg.push(`<line x1="${sx0}" y1="${YY(y)}" x2="${sx0 + sw}" y2="${YY(y)}" stroke="#ffffff18"/><text x="${sx0 - 30}" y="${+YY(y) + 4}" fill="#888" font-size="11">${y}</text>`);
  const roofs = (pick) => rows.map((r) => `${TX(r.t)},${YY(roofUnder(w, pick(r)))}`).join(' ');
  svg.push(`<polyline points="${vis.map((r) => `${TX(r.t)},${YY(roofUnder(w, r.centre))}`).join(' ')}" fill="none" stroke="#999" stroke-width="2"/>`);
  svg.push(`<polyline points="${roofs((r) => r.cam)}" fill="none" stroke="#666" stroke-width="1.5" stroke-dasharray="4 3"/>`);
  svg.push(`<polyline points="${rows.map((r) => `${TX(r.t)},${YY(r.cam[1])}`).join(' ')}" fill="none" stroke="#40d0ff" stroke-width="2"/>`);
  svg.push(`<polyline points="${rows.filter((r) => r.visible).map((r) => `${TX(r.t)},${YY(r.centre[1])}`).join(' ')}" fill="none" stroke="#ff9040" stroke-width="2.5"/>`);
  // timeline: on-screen height (%), speed, clearances
  const gy0 = 420, gh = 200, GY = (v, top) => (gy0 + gh - (Math.min(v, top) / top) * gh).toFixed(1);
  svg.push(`<rect x="${sx0}" y="${gy0}" width="${sw}" height="${gh}" fill="#202329"/>`);
  svg.push(`<rect x="${sx0}" y="${GY(45, 60)}" width="${sw}" height="${(+GY(15, 60) - +GY(45, 60)).toFixed(1)}" fill="#3a5a3a55"/>`);
  svg.push(`<text x="${sx0}" y="${gy0 - 6}" fill="#aaa" font-size="13">mecha on screen: height % of frame (white; band 15-45 %); share inside frame (green dots, top = all); red: sight blocked; amber: through lattice</text>`);
  for (const y of [0, 15, 30, 45, 60]) svg.push(`<text x="${sx0 - 30}" y="${+GY(y, 60) + 4}" fill="#888" font-size="11">${y}</text>`);
  svg.push(`<polyline points="${rows.filter((r) => r.visible).map((r) => `${TX(r.t)},${GY(r.onScreenHeight * 100, 60)}`).join(' ')}" fill="none" stroke="#fff" stroke-width="2"/>`);
  for (const r of rows) {
    if (!r.visible) continue;
    svg.push(`<circle cx="${TX(r.t)}" cy="${GY((r.inFrame ?? 0) * 60, 60)}" r="1.3" fill="#60d060"/>`);
    if (r.los) svg.push(`<rect x="${TX(r.t)}" y="${gy0 + gh - 8}" width="3" height="8" fill="#ff3030"/>`);
    if (r.lattice) svg.push(`<rect x="${TX(r.t)}" y="${gy0 + gh - 16}" width="3" height="8" fill="#ffb040"/>`);
  }
  const gy1 = 680, VY = (v, top) => (gy1 + gh - (Math.min(v, top) / top) * gh).toFixed(1), vtop = Math.max(20, ...rows.map((r) => Math.hypot(...r.vel))) * 1.1;
  svg.push(`<rect x="${sx0}" y="${gy1}" width="${sw}" height="${gh}" fill="#202329"/>`);
  svg.push(`<text x="${sx0}" y="${gy1 - 6}" fill="#aaa" font-size="13">speed (orange, top ${vtop.toFixed(0)} m/s), flame (yellow); clearance to solids, cap 40 m: mecha (red), camera (cyan); dashed: ${MECHA_R} m</text>`);
  svg.push(`<polyline points="${rows.map((r) => `${TX(r.t)},${VY(Math.hypot(...r.vel), vtop)}`).join(' ')}" fill="none" stroke="#ff9040" stroke-width="2"/>`);
  svg.push(`<polyline points="${rows.map((r) => `${TX(r.t)},${VY(r.flame * 10 * vtop / 60, vtop)}`).join(' ')}" fill="none" stroke="#f0e040" stroke-width="1.5"/>`);
  svg.push(`<polyline points="${rows.filter((r) => r.visible).map((r) => `${TX(r.t)},${VY(Math.max(0, r.mClear), 40)}`).join(' ')}" fill="none" stroke="#ff5050" stroke-width="1.5"/>`);
  svg.push(`<polyline points="${rows.map((r) => `${TX(r.t)},${VY(Math.max(0, r.cClear), 40)}`).join(' ')}" fill="none" stroke="#40d0ff" stroke-width="1.5"/>`);
  svg.push(`<line x1="${sx0}" y1="${VY(MECHA_R, 40)}" x2="${sx0 + sw}" y2="${VY(MECHA_R, 40)}" stroke="#ff5050" stroke-dasharray="5 4"/>`);
  for (let t = 0; t <= T + 1e-6; t += 0.5) for (const y of [sy0 + sh, gy0 + gh, gy1 + gh]) svg.push(`<text x="${+TX(t) - 6}" y="${y + 14}" fill="#888" font-size="11">${t}</text>`);
  // the numbers
  const lines = report(st, result.fps).split('\n');
  lines.forEach((l, i) => svg.push(`<text x="20" y="${745 + i * 16}" fill="#ddd" font-size="12.5" font-family="Menlo, monospace">${esc(l)}</text>`));
  // thumbnails of the framing: the mecha's box in the frame every 0.5 s
  const fw = 96, fh = fw / ASPECT;
  rows.forEach((r, i) => {
    if (i % step || !r.box) return;
    const k = i / step, x = 20 + (k % 12) * (fw + 4), y = 920 + Math.floor(k / 12) * (fh + 4);
    if (y + fh > H) return;
    const [bx0, by0, bx1, by1] = r.box, BX = (v) => (x + ((v + 1) / 2) * fw).toFixed(1), BY = (v) => (y + ((1 - v) / 2) * fh).toFixed(1);
    svg.push(`<g><clipPath id="t${i}"><rect x="${x}" y="${y}" width="${fw}" height="${fh}"/></clipPath><rect x="${x}" y="${y}" width="${fw}" height="${fh}" fill="#2a2e36"/><rect clip-path="url(#t${i})" x="${BX(bx0)}" y="${BY(by1)}" width="${(+BX(bx1) - +BX(bx0)).toFixed(1)}" height="${(+BY(by0) - +BY(by1)).toFixed(1)}" fill="${r.los ? '#ff303080' : '#ff904080'}" stroke="#ff9040"/><text x="${x + 2}" y="${y + 10}" fill="#ccc" font-size="9">${r.t.toFixed(1)}</text></g>`);
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="Helvetica">${svg.join('')}</svg>`;
}
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const ring = (p, X, Z) => { let s = ''; for (let i = 0; i < p.length; i += 2) s += `${X(p[i])},${Z(p[i + 1])} `; return s; };
const near = (p, x0, x1, z0, z1) => { for (let i = 0; i < p.length; i += 2) if (p[i] > x0 - 30 && p[i] < x1 + 30 && p[i + 1] > z0 - 30 && p[i + 1] < z1 + 30) return true; return false; };
function roofUnder(w, [x, , z]) {
  let h = 0;
  for (const [dx, dz] of [[0, 0], [6, 0], [-6, 0], [0, 6], [0, -6]]) {
    const cell = w.colliders._cell(x + dx, z + dz) || [];
    for (const idx of cell) { const it = w.colliders.items[idx]; if (it.y1 > h && w.colliders._inside(it, x + dx, z + dz)) h = it.y1; }
    const deck = w.surfaces.heightAt(x + dx, z + dz, 1e4, 2e4);
    if (deck > h) h = deck;
  }
  return h;
}

function report(st, fps) {
  const f = (v, d = 1) => (v == null ? '-' : v.toFixed(d));
  return [
    `${st.name} (${st.area}), ${st.frames} frames at ${fps} fps`,
    `mecha: speed max ${f(st.mechaSpeed)} m/s, accel max ${f(st.mechaAccel)} m/s² (${f(st.mechaAccel / 9.81)} g) at ${f(st.mechaAccelAt, 2)} s; clearance min ${f(st.mechaClear)} m (limit ${MECHA_R}); inside: ${spans(st.mechaHits, fps)}`,
    `camera: speed max ${f(st.cameraSpeed)} m/s, accel max ${f(st.cameraAccel)} m/s², jerk max ${f(st.cameraJerk, 0)} at ${f(st.cameraJerkAt, 2)} s (median ${f(st.cameraJerkMedian, 0)}, first/last 2 frames ${f(st.cameraJerkEnds, 0)}) m/s³; clearance min ${f(st.cameraClear)} m (limit ${CAMERA_R}); inside: ${spans(st.cameraHits, fps)}`,
    `view turn: max ${f(st.turn, 0)} °/s at ${f(st.turnAt, 2)} s, change max ${f(st.turnAccel, 0)} °/s², single-frame spikes: ${st.turnSpikes}`,
    ...(st.tower ? [`${st.tower.name} in frame: share of its height seen min ${f(100 * st.tower.min, 0)} %, median ${f(100 * st.tower.median, 0)} %, max ${f(100 * st.tower.max, 0)} %; whole (tip, deck, and 3+ feet for Tokyo Tower; 90 % of the height for the Skytree, whose base the Solamachi block hides): ${spans(st.tower.whole, fps)} (${f(st.tower.whole.length / fps, 2)} s); width at the mecha's height min ${f(100 * st.tower.wmin, 0)} %, median ${f(100 * st.tower.wmedian, 0)} %, max ${f(100 * st.tower.wmax, 0)} %`] : []),
    `screen travel (its centre): ${f(100 * st.travel[0], 0)} % of the width, ${f(100 * st.travel[1], 0)} % of the height; face or chest to the camera ${f(100 * st.facing, 0)} % of the shot (${spans(st.facingT, fps)}); turns over 100 °/s outside a pass: ${spans(st.fastTurns, fps)}${st.avoid.length ? `; AVOID points in frame: ${spans(st.avoid, fps)}` : ''}`,
    `mecha facing: turns ${st.yawRuns.map((r) => `${f(r.t0, 2)}-${f(r.t1, 2)} ${r.sg > 0 ? 'right' : 'left'} ${f(r.turn, 0)}°`).join(', ') || '-'}; reversals: ${st.yawReversals.map((r) => `${f(r.at, 2)} s (${f(r.before, 0)}° then ${f(r.after, 0)}°)`).join(', ') || '-'}`,
    `mecha height on screen: ${st.height ? `min ${f(st.height.min)} %, median ${f(st.height.median)} %, max ${f(st.height.max)} %` : '-'}; distance ${st.distance ? `${f(st.distance[0])}-${f(st.distance[1])} m` : '-'}`,
    `  under 15 %: ${spans(st.small, fps)}`,
    `  over 45 %: ${spans(st.large, fps)}`,
    `  less than half in frame: ${spans(st.out, fps)}`,
    `  sight blocked (b building, t tower, g ground, d deck): ${st.hidden.length ? st.hidden.join(' ') : '-'}`,
    `  seen through a tower's lattice: ${spans(st.lattice, fps)}`,
  ].join('\n');
}

// ---------------------------------------------------------------- the film's order and the score's cues
function filmFile(index) {
  const clips = SHOTS.map((shot) => {
    const at = index.get(shot);
    return { area: shot.area, shots: at.file, shot: shot.name, start: 0, end: shot.duration, file: `renders/capture/${shot.name}.mp4`, film: shot.film, ...(shot.fx?.traffic ? { traffic: shot.fx.traffic } : {}) }; // (traffic: bake-shots.mjs --film bakes that density)
  });
  return {
    fps: FILM.fps, size: FILM.size, fadeIn: 0.25, fadeOut: 0.6,
    about: 'The mecha film\'s order (tools/mecha-film.mjs plan writes it from tools/mecha-shots.mjs). Record a draft (the dev server on): node tools/record.mjs --film shots/mecha/film.json --assemble renders/preview/mecha.mp4; "inject" puts tools/mecha-driver.js in the page, which flies the mecha. Each clip is one whole shot; cuts are hard cuts on the beat of the score (shots/mecha/cues.json, tools/mecha_score.py).',
    inject: 'tools/mecha-driver.js',
    clips,
    title: { ...FILM.title },
    audio: { file: 'renders/mecha/score.wav', gain: 0, fadeOut: 0.5 },
  };
}
// what the score needs to know, film-wide, at 60 frames a second: when the cuts are, when the mecha appears,
// its thrusters, how near it is to the camera and how fast it closes (whooshes), and the fireworks' bursts
async function cues(results) {
  const out = { fps: results[0].fps, length: FILM.length, cuts: SHOTS.slice(1).map((s) => s.film[0]), shots: [], frames: [], bursts: [], unfold: [], brake: [] };
  for (const { shot, rows } of results) {
    out.shots.push({ name: shot.name, from: shot.film[0], to: shot.film[1], area: shot.area, music: shot.music || null });
    if (shot.mecha.unfold != null) out.unfold.push(r2(shot.film[0] + shot.mecha.unfold));
    let lastBrake = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i], t = shot.film[0] + r.t, prev = rows[Math.max(0, i - 1)];
      const d = Math.hypot(r.cam[0] - r.centre[0], r.cam[1] - r.centre[1], r.cam[2] - r.centre[2]);
      const dp = Math.hypot(prev.cam[0] - prev.centre[0], prev.cam[1] - prev.centre[1], prev.cam[2] - prev.centre[2]);
      // left-right position for panning: the mecha's x on screen
      out.frames.push([r2(t), r.visible ? r2(r.flame * r.bright) : 0, r1(Math.hypot(...r.vel)), r1(d), r1(i ? (d - dp) * out.fps : 0), r.at ? r2(Math.max(-1, Math.min(1, r.at[0]))) : 0, r2(r.brake)]);
      if (r.brake > 0.5 && lastBrake <= 0.5) out.brake.push(r2(t));
      lastBrake = r.brake;
    }
    for (const e of shot.events || []) if (e.fireworks) for (const s of e.fireworks.shells || []) out.bursts.push({ t: r2(shot.film[0] + e.t + s.burst), type: s.type, h: s.h, size: s.size, at: s.at, distance: r1(Math.hypot(s.at[0] - rows[0].cam[0], s.h - rows[0].cam[1], s.at[1] - rows[0].cam[2])) });
  }
  out.bursts.sort((a, b) => a.t - b.t);
  out.columns = ['film time s', 'thruster (flame length x brightness)', 'mecha speed m/s', 'camera distance m', 'closing m/s (negative: nearing)', 'screen x -1..1', 'air brake 0..1'];
  return out;
}

// ---------------------------------------------------------------- the bake for Blender
function frameRecord(rig, p) {
  const v3 = (v) => [r4(v.x), r4(v.y), r4(v.z)];
  const rows = [];
  for (const m of rig.mats) { const e = m.elements; rows.push(r4(e[0]), r4(e[4]), r4(e[8]), r4(e[12]), r4(e[1]), r4(e[5]), r4(e[9]), r4(e[13]), r4(e[2]), r4(e[6]), r4(e[10]), r4(e[14])); }
  return {
    vis: rig.visible ? 1 : 0, deploy: r4(rig.deploy), scale: r4(rig.scale), fast: r4(rig.fast), brake: r4(rig.brake), flash: r4(rig.flash),
    m: rows,
    flame: [r4(rig.flame.len), r4(rig.flame.bright)],
    nozzle: [0, 1].map((k) => [...v3(rig.nozzleAt[k]), ...v3(rig.nozzleDir[k])]),
    boot: [0, 1].map((k) => [...v3(rig.bootAt[k]), ...v3(rig.bootDir[k])]),
    trailF: r4(rig.trailF || 0),
    trail: rig.trailPts.map((pts) => pts.flatMap((q) => [r2(q.x), r2(q.y), r2(q.z)])),
    tip: [0, 1].map((k) => v3(rig.tipAt[k])),
    eye: v3(rig.eyeAt), core: v3(rig.coreAt), seat: v3(rig.seatAt), centre: v3(rig.centre), spill: v3(rig.spillAt),
    flyer: [r2(p.x), r2(p.y), r2(p.z), r2(p.vx), r2(p.vy), r2(p.vz)],
  };
}
async function bake() {
  const fps = Number(values.fps || 60), samples = Number(values.samples), shutter = Number(values.shutter), lead = Number(values.lead);
  const { index } = shotFiles();
  const only = values.shot ? Number(values.shot) : null;
  for (const [n, shot] of SHOTS.entries()) {
    if (only && only !== n + 1) continue;
    const at = index.get(shot), dir = join(ROOT, 'export', shot.area, 'mecha');
    await mkdir(dir, { recursive: true });
    const frames = [];
    const info = simulate(shot, { fps, samples, shutter, lead }, (rig, i, tau, p) => (frames[i] = frameRecord(rig, p)));
    const file = join(dir, `${String(at.index + 1).padStart(2, '0')}-${slug(shot.name)}.json`);
    const meta = {
      name: shot.name, area: shot.area, fps, frames: frames.length, night: shot.night, colour: FILM_MECHA.colour, fx: shot.fx || {},
      model: relative(dir, join(ROOT, 'export/mecha/model.json')),
      steps: { samples, shutter, lead, sub: info.sub, leadFrames: info.lead },
      about: 'The mecha per frame, as the recorder draws it (tools/mecha-film.mjs bake). Game axes (+x east, +y up, +z south). m: 16 part matrices, 12 numbers each (the top three rows, row by row), model space to world; nozzle/boot: [x, y, z, dx, dy, dz] where the fire comes out and which way; flame: [length m, brightness]; trail: the wing-tip ribbons\' points, newest first (x, y, z each); trailF: their strength. The pairing shot file (camera, cars, trains, fireworks) is export/<area>/shots/ of the same name, from tools/bake-shots.mjs shots/mecha/<area>.json at the same fps.',
    };
    await writeFile(file, JSON.stringify({ ...meta, frame: frames }));
    console.log(`${file}: ${frames.length} frames at ${fps} fps, ${info.sub} steps a frame, ${info.lead} lead-in steps`);
  }
}

// ---------------------------------------------------------------- the model for Blender
async function model() {
  const dir = values.out ? join(process.cwd(), values.out) : join(ROOT, 'export/mecha');
  await mkdir(dir, { recursive: true });
  const parts = mechaModel(), names = ['body', 'head', 'wing_l0', 'wing_l1', 'wing_l2', 'wing_r0', 'wing_r1', 'wing_r2', 'arm_l', 'arm_r', 'thigh_l', 'thigh_r', 'shin_l', 'shin_r', 'core', 'thrusters'];
  const b64 = (arr, T) => Buffer.from(new T(arr).buffer).toString('base64');
  const json = {
    about: 'The game\'s near-detail mecha (src/mecha.js), one mesh per part in model space (metres, game axes: +y up, -z forward; the seat at [0, 2.3, -0.2]). Per vertex: colour (the paint, 0..1), glow (light it gives off, rgb), finish (0 matte rubber .. 0.92 bare steel; 0.49 clear-coated paint), accent (how much the player\'s colour replaces the paint) and accentGlow. Arrays are little-endian base64: positions, normals, colour, glow float32; finish, accent, accentGlow float32; index uint32.',
    colour: FILM_MECHA.colour,
    parts: parts.map((p, i) => ({
      name: names[i], part: i, vertices: p.pos.length / 3, triangles: p.idx.length / 3,
      position: b64(p.pos, Float32Array), normal: b64(p.nor, Float32Array), colour: b64(p.col, Float32Array), glow: b64(p.glow, Float32Array),
      finish: b64(p.finish, Float32Array), accent: b64(p.accent.filter((_, k) => k % 2 === 0), Float32Array), accentGlow: b64(p.accent.filter((_, k) => k % 2 === 1), Float32Array), index: b64(p.idx, Uint32Array),
    })),
  };
  await writeFile(join(dir, 'model.json'), JSON.stringify(json));
  await writeFile(join(dir, 'mecha.glb'), glb(parts, names));
  const tri = parts.reduce((s, p) => s + p.idx.length / 3, 0), vert = parts.reduce((s, p) => s + p.pos.length / 3, 0);
  console.log(`${dir}/model.json, mecha.glb: ${PARTS} parts, ${vert} vertices, ${tri} triangles`);
}
// a plain glTF binary: one node and mesh per part, COLOR_0 the paint, custom _GLOW, _FINISH, _ACCENT
function glb(parts, names) {
  const chunks = [], views = [], accessors = [], meshes = [], nodes = [];
  let offset = 0;
  const add = (typed, target) => {
    const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength), pad = (4 - (buf.length % 4)) % 4;
    chunks.push(buf, Buffer.alloc(pad));
    views.push({ buffer: 0, byteOffset: offset, byteLength: buf.length, ...(target ? { target } : {}) });
    offset += buf.length + pad;
    return views.length - 1;
  };
  const acc = (arr, type, comps, target) => {
    const typed = new Float32Array(arr), view = add(typed, target), a = { bufferView: view, componentType: 5126, count: arr.length / comps, type };
    if (type === 'VEC3' && target) {
      a.min = [0, 1, 2].map((c) => Math.min(...arr.filter((_, k) => k % 3 === c)));
      a.max = [0, 1, 2].map((c) => Math.max(...arr.filter((_, k) => k % 3 === c)));
    }
    accessors.push(a);
    return accessors.length - 1;
  };
  parts.forEach((p, i) => {
    const attributes = {
      POSITION: acc(p.pos, 'VEC3', 3, 34962), NORMAL: acc(p.nor, 'VEC3', 3, 34962), COLOR_0: acc(p.col, 'VEC3', 3, 34962),
      _GLOW: acc(p.glow, 'VEC3', 3, 34962), _FINISH: acc(p.finish, 'SCALAR', 1, 34962), _ACCENT: acc(p.accent, 'VEC2', 2, 34962),
    };
    const iv = add(new Uint32Array(p.idx), 34963);
    accessors.push({ bufferView: iv, componentType: 5125, count: p.idx.length, type: 'SCALAR' });
    meshes.push({ name: names[i], primitives: [{ attributes, indices: accessors.length - 1, material: 0 }] });
    nodes.push({ name: names[i], mesh: i });
  });
  const bin = Buffer.concat(chunks);
  const gltf = {
    asset: { version: '2.0', generator: 'tokyo-blender tools/mecha-film.mjs' },
    scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, accessors, bufferViews: views,
    buffers: [{ byteLength: bin.length }],
    materials: [{ name: 'mecha armour', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.3, roughnessFactor: 0.45 } }],
  };
  let text = Buffer.from(JSON.stringify(gltf));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  jh.writeUInt32LE(text.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jh, text, bh, bin]);
}

// ---------------------------------------------------------------- plan
async function plan() {
  const fps = Number(values.fps || 30), outDir = join(process.cwd(), values.out || 'renders/mecha-plan');
  await mkdir(outDir, { recursive: true });
  await mkdir(join(ROOT, 'shots/mecha'), { recursive: true });
  const { files, index } = shotFiles();
  for (const [area, f] of files) await writeFile(join(ROOT, `shots/mecha/${area}.json`), JSON.stringify(f, null, 1) + '\n');
  await writeFile(join(ROOT, 'shots/mecha/film.json'), JSON.stringify(filmFile(index), null, 1) + '\n');
  const sharp = (await import('sharp')).default;
  const results = [], summary = [];
  const only = values.shot ? Number(values.shot) : null;
  for (const [n, shot] of SHOTS.entries()) {
    if (only && only !== n + 1) continue;
    const result = await checkShot(shot, fps);
    const st = stats(result);
    results.push(result);
    summary.push(st);
    const name = `${String(n + 1).padStart(2, '0')}-${shot.name}`;
    await sharp(Buffer.from(diagram(result, st))).png().toFile(join(outDir, `${name}.png`));
    if (!values.quiet) console.log(`\n== ${shot.film[0]}-${shot.film[1]} s  ${join(outDir, name)}.png\n${report(st, fps)}`);
  }
  if (!only) {
    await writeFile(join(ROOT, 'shots/mecha/cues.json'), JSON.stringify(await cues(results)) + '\n');
    // the film as a whole: how much of it shows the mecha's face or chest
    const total = summary.reduce((a, st) => a + st.frames, 0), facing = summary.reduce((a, st) => a + st.facing * st.frames, 0);
    if (!values.quiet) console.log(`\n== the film: face or chest to the camera ${(100 * facing / total).toFixed(0)} % (wanted 40 % or more)`);
  }
  await writeFile(join(outDir, 'report.json'), JSON.stringify(summary, null, 1));
}

// node tools/mecha-film.mjs towerview: where a camera sees the whole of Tokyo Tower, feet to tip
// (--area asakusa: the Skytree, at 600-800 m)
async function towerview() {
  const area = values.area || 'tower', w = await world(area), t = area === 'shinjuku' ? (values.side === 'west' ? TOCHO_W : TOCHO) : w.towers.find((q) => q.id === (area === 'asakusa' ? 'skytree' : 'tokyotower')), rows = [];
  if (values.at) {
    // --at x,y,z;x,y,z...: these camera points only
    for (const q of values.at.split(';')) {
      const cam = q.split(',').map(Number), v = towerSight(w, cam, t);
      console.log(`at ${cam.join(', ')}: ${Math.round(Math.hypot(cam[0] - t.x, cam[2] - t.z))} m off, sees ${(100 * v.share).toFixed(0)} % of the axis, ${v.feet} feet, lowest seen ${v.ys[v.seen.indexOf(true)] ?? '-'} m, hidden: ${v.ys.filter((y, k) => !v.seen[k]).join(' ') || '-'}`);
    }
    return;
  }
  const Ds = t.id === 'skytree' ? [600, 650, 700, 750, 800] : t.id === 'tocho' ? [250, 300, 350, 400, 450] : [400, 450, 500, 550];
  const Hs = t.id === 'skytree' ? [20, 40, 60, 90, 120, 160] : t.id === 'tocho' ? [10, 30, 50, 80, 110, 140] : [30, 60, 90, 120, 160, 200];
  const bs = t.id === 'tocho' ? [60, 70, 80, 90, 100, 110, 120] : Array.from({ length: 24 }, (_, i) => i * 15);
  for (const b of bs)
    for (const D of Ds)
      for (const H of Hs) {
        const cam = [t.x + Math.sin(b * D2R) * D, H, t.z - Math.cos(b * D2R) * D];
        if (w.colliders.hitPoint(cam[0], cam[2], H - 2, H + 2)) continue;
        const v = towerSight(w, cam, t);
        rows.push({ b, D, H, share: v.share, feet: v.feet, low: v.ys[v.seen.indexOf(true)] ?? null });
      }
  for (const b of bs) {
    const best = rows.filter((r) => r.b === b).sort((p, q) => q.feet - p.feet || q.share - p.share || p.H - q.H)[0];
    if (best) console.log(`bearing ${String(b).padStart(3)}: best D ${best.D} m, height ${best.H} m: sees ${(100 * best.share).toFixed(0)} % of the axis, ${best.feet} feet, lowest seen ${best.low} m`);
  }
  const full = rows.filter((r) => r.feet === (t.id === 'tokyotower' ? 4 : 3) && r.share > 0.99).sort((p, q) => p.H - q.H);
  console.log(`\nwhole tower and all four feet: ${full.length} of ${rows.length} positions; lowest: ` + full.slice(0, 12).map((r) => `b${r.b} D${r.D} H${r.H}`).join(', '));
}

// node tools/mecha-film.mjs motion <video> [--fps 10]: how much the picture changes, per half second (the mean
// absolute difference of successive frames at 10 fps, 96x54, grey, 0-255); a frozen stretch is under 4
async function motion() {
  const file = positionals[1], fps = Number(values.fps || 10);
  const { spawnSync } = await import('node:child_process');
  const out = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `fps=${fps},scale=96:54,format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 30 });
  const buf = out.stdout, n = 96 * 54, frames = Math.floor(buf.length / n), per = [];
  for (let i = 1; i < frames; i++) { let d = 0; for (let k = 0; k < n; k++) d += Math.abs(buf[i * n + k] - buf[(i - 1) * n + k]); per.push(d / n); }
  const half = Math.max(1, Math.round(fps / 2)), rows = [];
  for (let i = 0; i < per.length; i += half) { const seg = per.slice(i, i + half); rows.push([(i + 1) / fps, seg.reduce((a, b) => a + b, 0) / seg.length]); }
  for (const [t, m] of rows) console.log(`${t.toFixed(1).padStart(5)} s  ${m.toFixed(1).padStart(5)} ${'#'.repeat(Math.min(60, Math.round(m)))}${m < 4 ? '  <- under 4' : ''}`);
}

// node tools/mecha-film.mjs pose --shot N [--at 0,0.5,1] [--out file.png]: the mecha alone, as the shot's camera
// sees it at those times (flat-shaded triangles of the game's own model, no city): to judge the pose and which
// side shows without a browser
async function poseSheet() {
  const n = Number(values.shot), shot = SHOTS[n - 1], fps = 30;
  const ts = (values.at || '0,0.5,1,1.5,2').split(',').map(Number);
  const director = new Director();
  director.fromJSON({ version: 1, shots: [shotEntry(shot)] });
  const cams = director.bake(fps).frames.map(({ pos, quat, fov }) => ({ pos, quat, fov, _p: new Vector3(...pos), _qi: new Quaternion(...quat).invert() }));
  const want = new Map(ts.map((t) => [Math.min(cams.length - 1, Math.round(t * fps)), t])), grabbed = new Map();
  simulate(shot, { fps, samples: 1, lead: 6 }, (rig, i) => { if (want.has(i) && rig.visible) grabbed.set(i, rig.mats.map((m) => m.clone())); });
  const parts = mechaModel(), W = 480, H = 270, cols = Math.min(ts.length, 4), rows = Math.ceil(ts.length / cols), svg = [];
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), e1 = new Vector3(), e2 = new Vector3(), nn = new Vector3(), pa = new Vector3(), pb = new Vector3(), pc = new Vector3();
  [...want.entries()].forEach(([i, t], k) => {
    const ox = (k % cols) * W, oy = Math.floor(k / cols) * H, cam = cams[i], mats = grabbed.get(i), tris = [];
    svg.push(`<rect x="${ox}" y="${oy}" width="${W}" height="${H}" fill="#20242c" stroke="#555"/>`);
    for (const g of [1, 2]) { svg.push(`<line x1="${ox + (W * g) / 3}" y1="${oy}" x2="${ox + (W * g) / 3}" y2="${oy + H}" stroke="#444"/><line x1="${ox}" y1="${oy + (H * g) / 3}" x2="${ox + W}" y2="${oy + (H * g) / 3}" stroke="#444"/>`); }
    svg.push(`<text x="${ox + 6}" y="${oy + 16}" fill="#ccc" font-size="13">${t.toFixed(2)} s</text>`);
    if (!mats) return;
    parts.forEach((part, pi) => {
      const P = part.pos, I = part.idx, M = mats[pi];
      for (let q = 0; q < I.length; q += 3) {
        a.fromArray(P, I[q] * 3).applyMatrix4(M); b.fromArray(P, I[q + 1] * 3).applyMatrix4(M); c.fromArray(P, I[q + 2] * 3).applyMatrix4(M);
        nn.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a)).normalize();
        const toCam = e1.copy(cam._p).sub(a).normalize(), lit = nn.dot(toCam);
        if (lit <= 0) continue; // (back faces)
        if (!project(cam, a, pa) || !project(cam, b, pb) || !project(cam, c, pc)) continue;
        const col = [0, 1, 2].map((ch) => Math.round(255 * Math.min(1, part.col[I[q] * 3 + ch] * (0.35 + 0.75 * lit) + part.glow[I[q] * 3 + ch] * 0.8)));
        const xy = (v) => `${(ox + (v.x + 1) * W / 2).toFixed(1)},${(oy + (1 - v.y) * H / 2).toFixed(1)}`;
        tris.push([pa.z + pb.z + pc.z, `<polygon points="${xy(pa)} ${xy(pb)} ${xy(pc)}" fill="rgb(${col})"/>`]);
      }
    });
    tris.sort((x, y) => y[0] - x[0]);
    svg.push(`<svg x="${ox}" y="${oy}" width="${W}" height="${H}" overflow="hidden"><g transform="translate(${-ox},${-oy})">${tris.map((x) => x[1]).join('')}</g></svg>`);
  });
  const sharp = (await import('sharp')).default, out = values.out || `renders/mecha-plan/pose-${n}.png`;
  await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${cols * W}" height="${rows * H}" font-family="Helvetica">${svg.join('')}</svg>`)).png().toFile(out);
  console.log(out);
}

if (command === 'plan') await plan();
else if (command === 'pose') await poseSheet();
else if (command === 'motion') await motion();
else if (command === 'towerview') await towerview();
else if (command === 'bake') await bake();
else if (command === 'model') await model();
else {
  console.error('Usage: node tools/mecha-film.mjs plan|bake|model [options] (see the top of this file)');
  process.exit(1);
}
