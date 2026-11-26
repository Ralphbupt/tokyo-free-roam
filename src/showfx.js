// The light show's set pieces, as plain numbers, so that the game (lightshow.js) and the Blender export
// (tools/bake-shots.mjs) show exactly the same thing:
//   laser fans from the crowns of the tallest towers, switched on by the shock wave as it reaches them;
//   a swarm of drones that climbs out of a park and writes a word in the sky.
// Metres, +x east, +y up, +z south; times in seconds. Nothing here touches the screen.

import { decodeLod2 } from './lod2.js';

export const WAVE_SPEED = 230; // how fast a shock front spreads, as in showAt() (shaders.js)

const smooth = (lo, hi, x) => {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};
// a steady pseudo-random number in 0..1 for the i-th thing's k-th property
const rnd = (i, k) => {
  const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

// ---------------------------------------------------------------- lasers
// [x, height of the crown, z, colour, fans]: the towers that carry lasers
export const LASER_TOWERS = [
  [-140, 443, 891, [1.0, 0.3, 0.15], 2], // Empire State (colour: warm white; the magenta read as too pink)
  [460, 427, 390, [1.0, 0.85, 0.45], 1], // One Vanderbilt
  [730, 319, 542, [1.0, 0.6, 0.2], 1], // Chrysler
  [-37, 366, 115, [1.0, 0.95, 0.8], 1], // Bank of America Tower
  [271, 472, -1094, [1.0, 0.3, 0.15], 2], // Central Park Tower
  [-1417, 395, 274, [1.0, 0.85, 0.45], 1], // 30 Hudson Yards
  [1025, 426, -566, [1.0, 0.95, 0.8], 1], // 432 Park Avenue
  [394, 260, -279, [1.0, 0.6, 0.2], 1], // 30 Rockefeller Plaza
];
// The list above is Manhattan's. A city file brings its own: its tallest landmarks and towers (Tokyo Tower,
// Skytree) at least 60 m high, then its tallest other buildings, eight in all and none within 80 m of
// another. A beam starts on the roof itself: the top of the landmark's highest part, and on a landmark that
// ends in two towers (the Metropolitan Government Building) one fan on each. Each takes over the colour and
// number of fans of the slot it fills, so that MAX_BEAMS stays what it was. Call once the city is loaded,
// before the show; the game (main.js) and the Blender bake (bake-shots.mjs) both do.
function roofCentre(p) {
  let a = 0, x = 0, z = 0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const c = p[j] * p[i + 1] - p[i] * p[j + 1];
    a += c;
    x += (p[j] + p[i]) * c;
    z += (p[j + 1] + p[i + 1]) * c;
  }
  if (Math.abs(a) < 1e-6) {
    for (let i = 0; i < p.length; i += 2) {
      x += p[i];
      z += p[i + 1];
    }
    return [x / (p.length / 2), z / (p.length / 2)];
  }
  return [x / (3 * a), z / (3 * a)];
}
// The top of a building drawn in its PLATEAU LOD2 shape (city.lod2Data: the bytes of the city's .lod2.bin,
// as main.js and bake-shots.mjs load it): the highest roof points inside the outline p, [x, y, z] (where
// several stand level, the middle of them), or null. The outline's own height is only its main roof:
// crowns, twin tops and peaks rise above it, and setbacks can leave its middle empty.
function lod2Peaks(buffer) {
  const d = decodeLod2(buffer), cells = new Map(), C = 32;
  for (let p = 0, v = 0; p < d.head.polygons; v += d.counts[2 * p], p++) {
    if (d.info[4 * p + 1] <= 127) continue; // walls
    for (let i = v; i < v + d.counts[2 * p]; i++) {
      const x = d.pos[3 * i], y = d.pos[3 * i + 1], z = d.pos[3 * i + 2], k = Math.floor(x / C) * 65536 + Math.floor(z / C);
      (cells.get(k) || cells.set(k, []).get(k)).push(x, y, z);
    }
  }
  const inside = (x, z, p) => {
    let c = false;
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if (p[i + 1] > z !== p[j + 1] > z && x < ((p[j] - p[i]) * (z - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c;
    return c;
  };
  return (p) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]);
    }
    const pts = [];
    for (let i = Math.floor(x0 / C); i <= Math.floor(x1 / C); i++)
      for (let j = Math.floor(z0 / C); j <= Math.floor(z1 / C); j++) {
        const l = cells.get(i * 65536 + j) || [];
        for (let k = 0; k < l.length; k += 3) if (inside(l[k], l[k + 2], p)) pts.push(l[k], l[k + 1], l[k + 2]);
      }
    if (!pts.length) return null;
    // from the highest level down, the first that is a roof and not the tip of a mast or a spike: its
    // points (those within 1.5 m of it) spread at least 6 m across
    const levels = [];
    for (let k = 1; k < pts.length; k += 3) levels.push(pts[k]);
    levels.sort((a, b) => b - a);
    for (const top of levels) {
      let x = 0, z = 0, n = 0, a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (let k = 0; k < pts.length; k += 3) {
        if (pts[k + 1] > top + 0.01 || pts[k + 1] < top - 1.5) continue;
        x += pts[k]; z += pts[k + 2]; n++;
        a0 = Math.min(a0, pts[k]); a1 = Math.max(a1, pts[k]); b0 = Math.min(b0, pts[k + 2]); b1 = Math.max(b1, pts[k + 2]);
      }
      if (Math.hypot(a1 - a0, b1 - b0) >= 6) return [x / n, top, z / n];
    }
    return null;
  };
}
export function useCityLasers(city) {
  const picks = [];
  const peaks = city.lod2Data ? lod2Peaks(city.lod2Data) : null;
  // where a fan stands on building b: on its real top if it is drawn in LOD2, else in the middle of its roof
  const roofOf = (b) => {
    const real = b.l2 && peaks ? peaks(b.p) : null;
    if (real) return real;
    const [x, z] = roofCentre(b.p);
    return [x, b.h, z];
  };
  const add = (x, top, z, apart = 80) => {
    if (picks.length < LASER_TOWERS.length && top > 0 && !picks.some((p) => Math.hypot(p[0] - x, p[2] - z) < apart)) picks.push([x, top, z]);
  };
  // the roofs of each landmark's highest parts
  const parts = new Map();
  for (const b of city.buildings || []) {
    if (b.lm == null) continue;
    const [x, h, z] = roofOf(b);
    (parts.get(b.lm) || parts.set(b.lm, []).get(b.lm)).push({ x, z, h });
  }
  const famous = [
    ...(city.landmarks || []).map((l, i) => ({ l, tops: parts.get(i) })),
    ...(city.towers || []).map((l) => ({ l, tops: null })),
  ].filter(({ l }) => l.h >= 60).sort((a, b) => b.l.h - a.l.h);
  for (const { l, tops } of famous) {
    const top = tops ? Math.max(...tops.map((t) => t.h)) : l.h;
    // the parts that reach the top (within 3 m; on LOD2 tops, whose twin crowns can differ, within a tenth),
    // one per place (an outline can enclose another part's top)
    const crowns = [];
    for (const t of (tops || []).slice().sort((a, b) => b.h - a.h)) {
      if (t.h >= Math.min(top - 3, peaks ? top * 0.9 : top - 3) && !crowns.some((c) => Math.hypot(c.x - t.x, c.z - t.z) < 15)) crowns.push(t);
    }
    if (!crowns.length) add(l.x, l.h, l.z);
    else if (crowns.length > 1 && Math.hypot(crowns[0].x - crowns[1].x, crowns[0].z - crowns[1].z) > 30) {
      // twin towers: a fan on each (they stand closer than 80 m, so the usual spacing is waived between them)
      const before = picks.length;
      add(crowns[0].x, crowns[0].h, crowns[0].z);
      if (picks.length > before) add(crowns[1].x, crowns[1].h, crowns[1].z, 30);
    } else add(crowns[0].x, crowns[0].h, crowns[0].z);
  }
  const rest = (city.buildings || []).filter((b) => b.h >= 60 && !b.m && b.lm == null).sort((a, b) => (b.t || b.h) - (a.t || a.h));
  for (const b of rest) {
    if (picks.length >= LASER_TOWERS.length) break;
    const [x, h, z] = roofOf(b);
    add(x, h, z);
  }
  picks.forEach((p, i) => (LASER_TOWERS[i] = [p[0], p[1], p[2], LASER_TOWERS[i][3], LASER_TOWERS[i][4]]));
  LASER_TOWERS.length = picks.length;
  return picks;
}

// Where the drones should write, for someone at `eye` ([x, y, z]) looking along compass bearing `yaw` and
// `pitch` degrees up (a camera of vertical field `fov`, `aspect` wide): ahead of them, in open sky, the
// whole word in the picture and nothing tall standing in front of it or behind it (Tokyo Tower, Skytree,
// the towers of Shinjuku). Tries the word a little to either side, higher or lower, nearer or further, and
// takes the least change that is clear. Returns a config for planDrones(): first TOKYO, then 東京.
export function placeDrones(city, eye, yaw, pitch = 0, { fov = 60, aspect = 16 / 9, then = true } = {}) {
  const rad = Math.PI / 180;
  const tall = [];
  for (const t of city.towers || []) tall.push({ x: t.x, z: t.z, h: t.h, r: t.id === 'skytree' ? 35 : 30 });
  for (const b of city.buildings || []) {
    if ((b.t || b.h) < 120) continue;
    const [x, z] = roofCentre(b.p);
    let r = 0;
    for (let i = 0; i < b.p.length; i += 2) r = Math.max(r, Math.hypot(b.p[i] - x, b.p[i + 1] - z));
    tall.push({ x, z, h: b.t || b.h, r });
  }
  const vHalf = fov / 2, hHalf = Math.atan(Math.tan(vHalf * rad) * aspect) / rad;
  const angle = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
  const base = Math.max(520, eye[1] + 260);
  let best = null;
  // (a smaller word when the full-size one has nowhere clear: Skytree straight ahead)
  for (const width of [1200, 950, 750]) {
  const halfW = width / 2, halfH = (205 * width) / 1200; // (the larger of the two words: TOKYO's width, 東京's height)
  for (const D of [1100, 1300, 900, 1550]) {
    const aw = Math.atan(halfW / D) / rad;
    for (const off of [0, 5, -5, 10, -10, 15, -15, 20, -20, 26, -26]) {
      if (Math.abs(off) + aw > hHalf - 2) continue;
      const bearing = yaw + off;
      const x = eye[0] + Math.sin(bearing * rad) * D, z = eye[2] - Math.cos(bearing * rad) * D;
      for (const lift of [0, 60, -60, 120, -120, 180, 240, 300, -180, 360, 420]) {
        const cy = base + lift;
        if (cy - halfH < 200) continue;
        const top = Math.atan((cy + halfH - eye[1]) / D) / rad, bottom = Math.atan((cy - halfH - eye[1]) / D) / rad;
        if (top > pitch + vHalf - 2 || bottom < pitch - vHalf + 3) continue;
        let clear = true;
        for (const t of tall) {
          const dx = t.x - eye[0], dz = t.z - eye[2], d = Math.hypot(dx, dz);
          if (d < 1) continue;
          // (nor may the word stand right over one: the drones climb past it, and it looks impaled)
          const along = (t.x - x) * Math.cos(bearing * rad) + (t.z - z) * Math.sin(bearing * rad);
          const across = Math.hypot(t.x - x - along * Math.cos(bearing * rad), t.z - z - along * Math.sin(bearing * rad));
          if (Math.abs(along) < halfW + t.r + 120 && across < t.r + 150 && cy - halfH < t.h + 120) {
            clear = false;
            break;
          }
          const tb = Math.atan2(dx, -dz) / rad, tw = Math.atan(t.r / d) / rad + 1.5;
          if (Math.abs(angle(tb - bearing)) > aw + tw) continue;
          if (Math.atan((t.h - eye[1]) / d) / rad > bottom - 1.5) {
            clear = false;
            break;
          }
        }
        if (!clear) continue;
        const cost = Math.abs(off) + Math.abs(lift) / 30 + Math.abs(D - 1100) / 100 + (1200 - width) / 40;
        if (!best || cost < best.cost) best = { cost, centre: [x, cy, z], bearing, width };
      }
    }
  }
  }
  if (!best) {
    // nowhere clear: straight ahead, high
    const x = eye[0] + Math.sin(yaw * rad) * 1100, z = eye[2] - Math.cos(yaw * rad) * 1100;
    best = { centre: [x, base + 200, z], bearing: yaw, width: 1200 };
  }
  const c = best.centre.map((v) => Math.round(v));
  // the drones take off from the nearest park or lawn under the word (within a kilometre), else below it
  let from = [c[0], c[2]], fd = 1000;
  for (const a of city.areas || []) {
    if (!/^(park|grass|pitch|garden)$/.test(a.k) || !a.p || a.p.length < 6) continue;
    const [px, pz] = roofCentre(a.p);
    const d = Math.hypot(px - c[0], pz - c[2]);
    if (d < fd && !tall.some((t) => Math.hypot(t.x - px, t.z - pz) < t.r + 100)) {
      fd = d;
      from = [Math.round(px), Math.round(pz)];
    }
  }
  return { text: 'TOKYO', centre: c, yaw: Math.round(best.bearing * 10) / 10, width: best.width, from, ...(then ? { then: { text: '東京', at: 16 } } : {}) };
}
const FLIGHT = 4.2, STAGGER = 1.6; // seconds a drone takes to its place; how far apart the first and last leave
export const DRONES_READY = FLIGHT + STAGGER; // seconds after the start when the word stands complete
export const BEAMS_PER_FAN = 9;
export const BEAM_REACH = 1500, BEAM_FOLDED = 300; // how far a beam is drawn: sweeping the sky, and folded under the drones' word
export const MAX_BEAMS = LASER_TOWERS.reduce((n, t) => n + t[4] * BEAMS_PER_FAN, 0);

export const BEAM_STRIDE = 11;

// The beams alight at `now`. waves: [[x, z, the time it started], ...]. Fills `out` with BEAM_STRIDE numbers
// a beam (where it starts x, y, z; its direction x, y, z; its colour r, g, b; its strength 0..1; its length)
// and returns how many. formation: { plan, tau } while drones are up (planDrones(), seconds since they
// left): as their word comes together the fans stop sweeping, turn to face its reader and fold down into
// a short low spray on either side of each crown, so that the sky where the word stands is left clear.
export function beamsAt(waves, now, out, formation = null) {
  let n = 0;
  const gather = formation ? smooth(DRONES_READY - 2.5, DRONES_READY, formation.tau) : 0;
  const mid = (BEAMS_PER_FAN - 1) / 2;
  LASER_TOWERS.forEach(([x, top, z, colour, fans], ti) => {
    let lit = 0, since = 0;
    for (const [wx, wz, t0] of waves) {
      const age = now - t0;
      if (age < 0 || age > 42) continue;
      const after = age - Math.hypot(x - wx, z - wz) / WAVE_SPEED; // since the front passed this tower
      if (after < 0) continue;
      const k = smooth(0, 1.2, after) * (1 - smooth(28, 42, age));
      if (k > lit) {
        lit = k;
        since = after;
      }
    }
    if (lit < 0.01) return;
    // a fan opens from straight up, then breathes and turns slowly; a second fan stands across the first
    const spread = (1.9 * smooth(0, 3, since) * (0.78 + 0.22 * Math.sin(now * 0.9 + ti * 2.1))) / 2;
    for (let f = 0; f < fans; f++) {
      const turn = ti * 1.3 + now * 0.2 * (ti % 2 ? 1 : -1) + (f * Math.PI) / 2;
      let hx = Math.sin(turn), hz = -Math.cos(turn);
      const lean = 0.3 * Math.sin(now * 0.5 + ti + f * 1.7); // the whole fan nods from side to side
      if (gather > 0) {
        // swing the fan round to stand across the reader's view (whichever way round is nearer)
        let [rx, rz] = formation.plan.right;
        if (rx * hx + rz * hz < 0) {
          rx = -rx;
          rz = -rz;
        }
        hx += (rx - hx) * gather;
        hz += (rz - hz) * gather;
        const len = Math.hypot(hx, hz) || 1;
        hx /= len;
        hz /= len;
      }
      for (let b = 0; b < BEAMS_PER_FAN; b++) {
        let a = (b / (BEAMS_PER_FAN - 1) - 0.5) * 2 * spread + lean, strength = 1;
        if (gather > 0) {
          // folded: 72 to 86 degrees from straight up on either side, nothing in between
          const side = Math.sign(b - mid), low = side * (1.26 + 0.24 * ((Math.abs(b - mid) - 1) / (mid - 1)));
          a += (low - a) * gather;
          strength = f > 0 || side === 0 ? 1 - gather : 1 - 0.15 * gather; // the middle beam and a tower's second fan go out
        }
        if (strength < 0.01) continue;
        const o = n * BEAM_STRIDE;
        out[o] = x;
        out[o + 1] = top;
        out[o + 2] = z;
        out[o + 3] = hx * Math.sin(a);
        out[o + 4] = Math.cos(a);
        out[o + 5] = hz * Math.sin(a);
        out[o + 6] = colour[0];
        out[o + 7] = colour[1];
        out[o + 8] = colour[2];
        out[o + 9] = lit * strength * (0.72 + 0.28 * Math.sin(now * 3.1 + b * 1.7 + ti));
        out[o + 10] = BEAM_REACH + (BEAM_FOLDED - BEAM_REACH) * gather;
        n++;
      }
    }
  });
  return n;
}

// ---------------------------------------------------------------- drones
// a five-by-seven dot-matrix alphabet: seven rows a letter, top first
const FONT = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '11111 00100 00100 00100 00100 00100 11111', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 11001 10101 10011 10001 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 11011 10001', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10001 10011 10101 11001 10001 01110', 1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00010 00100 01000 11111', 3: '11110 00001 00001 01110 00001 00001 11110',
  4: '00010 00110 01010 10010 11111 00010 00010', 5: '11111 10000 11110 00001 00001 10001 01110',
  6: '00110 01000 10000 11110 10001 10001 01110', 7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110', 9: '01110 10001 10001 01111 00001 00010 01100',
  ' ': '00000 00000 00000 00000 00000 00000 00000',
};
// 東京, drawn by hand on a 13 by 14 grid (a font's glyph shrunk this far goes to mush)
const KANJI = {
  東: [
    '......#......', '#############', '......#......', '.###########.', '.#....#....#.', '.###########.', '.#....#....#.',
    '.###########.', '.....###.....', '....#.#.#....', '...#..#..#...', '..#...#...#..', '.#....#....#.', '#.....#.....#',
  ],
  京: [
    '......#......', '......#......', '#############', '.............', '..#########..', '..#.......#..', '..#.......#..',
    '..#########..', '......#......', '......#......', '..#...#...#..', '.#....#....#.', '#.....#.....#', '.....##......',
  ],
};

// Plan a formation. centre: the middle of the word [x, y, z]; yaw: the compass bearing (degrees) of whoever
// should read it, i.e. the way a camera looks when it faces the word; width: the word's width in metres;
// from: [x, z] of the lawn the drones take off from; then: { text, at } a second word the same drones
// re-form into `at` seconds after they left (東京 after TOKYO). Returns what dronesAt() needs.
function wordDots(text, centre, rx, rz, width) {
  const out = [];
  if ([...text].some((ch) => KANJI[ch])) {
    // kanji: 13-wide glyphs a column apart, at seven tenths of the alphabet's cell (half again as tall)
    const glyphs = [...text].map((ch) => KANJI[ch] || KANJI['東']);
    const columns = glyphs.length * 14 - 1, cell = (width / 29) * 0.72;
    glyphs.forEach((rows, gi) => rows.forEach((row, r) => [...row].forEach((bit, c) => {
      if (bit !== '#') return;
      // one drone a dot, and one more halfway to the next dot of the same stroke to the right and below,
      // so that the strokes read as lines and stay thin
      const put = (cc, rr) => {
        const u = (gi * 14 + cc + 0.5 - columns / 2) * cell, v = (6.5 - rr) * cell;
        out.push([centre[0] + rx * u, centre[1] + v, centre[2] + rz * u, u]);
      };
      put(c, r);
      if (row[c + 1] === '#') put(c + 0.5, r);
      if (rows[r + 1]?.[c] === '#') put(c, r + 0.5);
      // (and along a diagonal stroke)
      for (const k of [-1, 1]) if (rows[r + 1]?.[c + k] === '#' && row[c + k] !== '#' && rows[r + 1]?.[c] !== '#') put(c + k / 2, r + 0.5);
    })));
    return out;
  }
  const letters = [...text.toUpperCase()].map((ch) => (FONT[ch] || FONT[' ']).split(' '));
  const columns = letters.length * 6 - 1, cell = width / columns;
  letters.forEach((rows, li) => {
    rows.forEach((row, r) => {
      [...row].forEach((bit, c) => {
        if (bit !== '1') return;
        for (const du of [-0.25, 0.25]) {
          for (const dv of [-0.25, 0.25]) {
            const u = (li * 6 + c + 0.5 + du - columns / 2) * cell, v = (3 - r + dv) * cell;
            out.push([centre[0] + rx * u, centre[1] + v, centre[2] + rz * u, u]);
          }
        }
      });
    });
  });
  return out;
}
// Who goes where between the two words: the assignment of drones to dots with the least total travel
// (squared distance), by the Hungarian method on a square cost matrix (rows: the first word's dots, columns:
// the second's; where one word has fewer dots the rest are free). Deterministic: the same words give the
// same answer, in the game and in the Blender bake.
function leastTravel(cost, n) {
  const INF = 1e18, u = new Float64Array(n + 1), v = new Float64Array(n + 1), p = new Int32Array(n + 1), way = new Int32Array(n + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1).fill(INF), used = new Uint8Array(n + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = INF, j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = cost[(i0 - 1) * n + (j - 1)] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }
  const match = new Int32Array(n); // row -> column
  for (let j = 1; j <= n; j++) match[p[j] - 1] = j - 1;
  return match;
}

export function planDrones({ text = 'TOKYO', centre, yaw = 0, width = 1200, from, then = null }) {
  const rx = Math.cos((yaw * Math.PI) / 180), rz = Math.sin((yaw * Math.PI) / 180); // the reader's right
  const first = wordDots(text, centre, rx, rz, width);
  const second = then ? wordDots(then.text, centre, rx, rz, width) : null;
  const count = Math.max(first.length, second ? second.length : 0);
  let target = first.flatMap((d) => d.slice(0, 3)), target2 = null, lit1 = null, lit2 = null, wave = null;
  if (second) {
    // Each drone goes to the nearest free dot of the second word, as a whole (least total travel), so paths
    // are short and seldom cross. A word with fewer dots than drones leaves some drones dark: a drone that
    // has no dot in the first word waits, unlit, at its place in the second; one with no dot in the second
    // goes out where it is.
    const cost = new Float64Array(count * count);
    for (let i = 0; i < count; i++)
      for (let j = 0; j < count; j++) {
        const a = first[i], b = second[j];
        cost[i * count + j] = a && b ? (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 : 0;
      }
    const match = leastTravel(cost, count);
    target = [];
    target2 = [];
    lit1 = [];
    lit2 = [];
    wave = [];
    const u0 = -width / 2;
    for (let i = 0; i < count; i++) {
      const a = first[i], b = second[match[i]];
      const p = a || b, q = b || a;
      target.push(p[0], p[1], p[2]);
      target2.push(q[0], q[1], q[2]);
      lit1.push(a ? 1 : 0);
      lit2.push(b ? 1 : 0);
      // the re-forming runs across the word from left to right, by where each drone starts and ends
      wave.push(Math.min(1, Math.max(0, ((p[3] + q[3]) / 2 - u0) / width)));
    }
  }
  const side = Math.ceil(Math.sqrt(count));
  const ground = [], mid = [], delay = [];
  const lawn = from || [centre[0], centre[2]];
  for (let i = 0; i < count; i++) {
    // parked in rows on the lawn, three metres apart
    ground.push(lawn[0] + ((i % side) - side / 2) * 3, 1.5, lawn[1] + (Math.floor(i / side) - side / 2) * 3);
    // on the way up each one swings wide round the column of the swarm
    const swing = rnd(i, 1) * Math.PI * 2, far = 60 + 160 * rnd(i, 2);
    mid.push((lawn[0] + centre[0]) / 2 + Math.cos(swing) * far, centre[1] * (0.45 + 0.25 * rnd(i, 3)), (lawn[1] + centre[2]) / 2 + Math.sin(swing) * far);
    delay.push(STAGGER * rnd(i, 4));
  }
  return { count, ground, mid, target, delay, right: [rx, rz], ...(second ? { target2, lit1, lit2, wave, morphAt: then.at } : {}) };
}

// Where each drone is `tau` seconds after the formation started: fills `out` (x, y, z a drone) and
// returns how many there are (none before the start).
// The re-forming: a wave crosses the word from left to right over WAVE seconds, and each drone, when the
// wave reaches it, takes HOP seconds to its new dot (WAVE + HOP = the old MORPH plus its stagger, so the
// film's beats still land). A drone dims as it leaves and comes up again as it arrives, so the eye sees the
// first word dissolve and the second resolve rather than a swarm in flight; one that barely moves (a dot
// the two words share) stays lit.
const WAVE = 1.2, HOP = 3.36;
const smoothstep = smooth;

// Where each drone is `tau` seconds after the formation started: fills `out` (x, y, z a drone) and
// returns how many there are (none before the start). light: if given, filled with each drone's brightness
// (0 dark .. 1 fully lit).
export function dronesAt(plan, tau, out, light = null) {
  if (!plan || tau < 0) return 0;
  const { count, ground, mid, target, delay, target2, morphAt, lit1, lit2, wave } = plan;
  const [rx, rz] = plan.right;
  for (let i = 0; i < count; i++) {
    const on1 = lit1 ? lit1[i] : 1;
    if (target2 && tau > morphAt) {
      const s = Math.min(1, Math.max(0, (tau - morphAt - (wave ? wave[i] * WAVE : delay[i] * 0.6)) / HOP));
      const e = s * s * s * (s * (s * 6 - 15) + 10);
      const dx = target2[i * 3] - target[i * 3], dy = target2[i * 3 + 1] - target[i * 3 + 1], dz = target2[i * 3 + 2] - target[i * 3 + 2];
      const far = Math.hypot(dx, dy, dz);
      // a slight bow towards the reader, more for longer hops, so that crossing paths pass at different depths
      const bow = Math.sin(Math.PI * e) * Math.min(30, far * 0.25) * (rnd(i, 8) < 0.5 ? 1 : -1);
      const fx = rz, fz = -rx; // the way the reader looks
      const drift = 0.5;
      out[i * 3] = target[i * 3] + dx * e - fx * bow + drift * Math.sin(tau * (1.1 + 0.4 * rnd(i, 5)) + i);
      out[i * 3 + 1] = target[i * 3 + 1] + dy * e + drift * Math.sin(tau * (1.1 + 0.4 * rnd(i, 6)) + i * 2);
      out[i * 3 + 2] = target[i * 3 + 2] + dz * e - fz * bow + drift * Math.sin(tau * (1.1 + 0.4 * rnd(i, 7)) + i * 3);
      if (light) {
        const on2 = lit2 ? lit2[i] : 1;
        // out as it sets off, back as it settles; a drone that stays all but put keeps its light
        const away = far < 12 ? 0 : smoothstep(0.0, 0.22, s) * (1 - smoothstep(0.72, 1.0, s));
        // (a drone the second word has no dot for goes out early, as the wave passes; one that only the
        // second word needs comes up as it settles)
        const base = on2 ? on1 + (1 - on1) * smoothstep(0.55, 1.0, s) : on1 * (1 - smoothstep(0.0, 0.3, s));
        light[i] = base * (1 - 0.92 * away);
      }
      continue;
    }
    const s = Math.min(1, Math.max(0, (tau - delay[i]) / FLIGHT));
    const e = s * s * s * (s * (s * 6 - 15) + 10); // leaves and arrives gently
    const a = (1 - e) * (1 - e), b = 2 * e * (1 - e), c = e * e;
    // in place, a drone still drifts a little: it is hovering, not nailed to the sky
    const drift = s >= 1 ? 0.5 : 0;
    for (let k = 0; k < 3; k++) {
      out[i * 3 + k] = a * ground[i * 3 + k] + b * mid[i * 3 + k] + c * target[i * 3 + k] + drift * Math.sin(tau * (1.1 + 0.4 * rnd(i, 5 + k)) + i * (k + 1));
    }
    if (light) light[i] = on1;
  }
  return count;
}
