// Tokyo's street signs: where the big screens, the vertical signboards that stick out from the facades
// (袖看板), the window signs and the rooftop billboards go. Run by tools/build-city.mjs; the result is
// city.signs, which src/signs.js draws and tools/export-blender.mjs exports.
//
// Each district has a few zones (below). A zone is a circle (lat, lon, r in metres) or, with `road`, the
// frontage of one named street within that circle. What it holds:
//   blade   vertical signboards per facade (1 = about one per 7 m of street frontage, stacked up the building)
//   flat    window and fascia signs on the upper floors (chance per floor)
//   bill    chance that a mid-rise roof facing the street carries a billboard
//   screens how many big screens; they go on the facades that face the zone's centre (or, on a street
//           zone, the street), one per building, sized to the facade
//   style   which shops: neon (nightlife), shop (a station's shopping streets), elegant (Ginza),
//           old (Asakusa), calm (the odd clinic or school sign on a main road)
//   allow   landmark ids that may carry a screen (landmarks carry nothing otherwise)
//   quiet   nothing at all here (temple grounds, the office districts)
// Outside every zone, main roads (9 m and wider) get a thin scatter (BASE), so ordinary streets stay calm.
//
// Placement rules: a sign only goes on a wall that faces a street or a railway across open ground (no
// other building between), never on shrines, temples, stations, schools or landmarks, and never below
// 4.8 m where it would stand over a road (lorries). Blades are 0.8 m deep, so they never reach a
// neighbour. All choices are hashed from the building, so a rebuild puts the same sign in the same place.

import { existsSync, readFileSync } from 'node:fs';
import { AREAS } from './area.mjs';

export const SIGN_ZONES = {
  shibuya: [
    // the Scramble: a bowl of light. Nearly every wall that faces the crossing from within 150 m carries
    // a screen (two faces of a corner building may), with more screens and lit panels stacked above it
    // where there is room; a tower gets a long band low down. `pool`: a broad glow over the crossing
    // itself (radius in lamp heights, colour), the light of all of them together.
    { id: 'scramble', lat: 35.65948, lon: 139.70056, r: 190, blade: 1.1, flat: 0.6, bill: 0.3, screens: 34, screenR: 150, sight: true, perBuilding: 2, stack: true, giant: 4, band: 60, screenMax: 30, pool: [30, 0.75, 0.66, 0.8], style: 'shop', allow: ['shibuya109'] },
    { id: 'centergai', lat: 35.6604, lon: 139.6986, r: 190, blade: 1.6, flat: 0.7, bill: 0.3, style: 'shop' },
    // the fork at 109: Dogenzaka and Bunkamura-dori part here, signs thick on every face
    { id: 'fork109', lat: 35.65954, lon: 139.69871, r: 95, blade: 1.7, flat: 0.7, bill: 0.35, screens: 3, screenR: 70, style: 'shop', allow: ['shibuya109'] },
    { id: 'dogenzaka', lat: 35.6577, lon: 139.6968, r: 170, blade: 1.4, flat: 0.55, bill: 0.3, style: 'neon' },
    { id: 'udagawa', lat: 35.6620, lon: 139.6985, r: 130, blade: 0.7, flat: 0.4, bill: 0.15, style: 'shop' },
    { id: 'east', lat: 35.6595, lon: 139.7040, r: 130, blade: 0.5, flat: 0.35, bill: 0.2, style: 'shop' },
    { id: 'takeshita', lat: 35.6710, lon: 139.7050, r: 110, blade: 0.45, flat: 0.3, bill: 0.05, style: 'shop' },
  ],
  shinjuku: [
    { id: 'kabukicho', lat: 35.6947, lon: 139.7022, r: 260, blade: 1.2, flat: 0.6, bill: 0.35, style: 'neon' },
    { id: 'cinecitta', lat: 35.6952, lon: 139.7012, r: 120, blade: 0, screens: 3, screenR: 95, style: 'neon' },
    // the east exit plaza: the Alta-like screen, the corner screen opposite the station
    { id: 'eastexit', lat: 35.6915, lon: 139.7010, r: 160, blade: 0.8, flat: 0.5, bill: 0.3, screens: 5, screenR: 120, style: 'shop' },
    { id: 'yasukuni', road: /靖国通り/, lat: 35.6935, lon: 139.7030, r: 480, blade: 0.7, flat: 0.4, bill: 0.35, screens: 2, style: 'shop' },
    { id: 'sanchome', lat: 35.6905, lon: 139.7055, r: 190, blade: 0.8, flat: 0.45, bill: 0.25, style: 'shop' },
    { id: 'omoide', lat: 35.6930, lon: 139.6996, r: 80, blade: 0.9, flat: 0.3, bill: 0.2, style: 'shop' },
    { id: 'westexit', lat: 35.6922, lon: 139.6985, r: 120, blade: 0.5, flat: 0.35, bill: 0.25, style: 'shop' },
  ],
  marunouchi: [
    // Ginza: restrained. Lit vertical name strips on both sides of Chuo-dori from 1- to 8-chome, two
    // screens at the 4-chome crossing, and a few flagship stores whose whole facade glows (`facades`:
    // how many, within facadeR of the centre, on the zone's street).
    { id: 'ginza4', lat: 35.67175, lon: 139.76545, r: 130, blade: 0.3, flat: 0.15, bill: 0, screens: 2, screenR: 100, style: 'elegant' },
    { id: 'chuodori', road: /中央通り/, lat: 35.67175, lon: 139.76545, r: 640, blade: 1.0, flat: 0.35, bill: 0, facades: 22, facadeR: 640, style: 'elegant' },
    { id: 'yurakucho', lat: 35.6748, lon: 139.7625, r: 150, blade: 0.75, flat: 0.4, bill: 0.25, screens: 1, screenR: 120, style: 'shop' },
    { id: 'yaesu', lat: 35.6805, lon: 139.7703, r: 180, blade: 0.5, flat: 0.3, bill: 0.1, style: 'shop' },
    { id: 'marunouchi', lat: 35.6815, lon: 139.7625, r: 520, quiet: true },
  ],
  tower: [
    { id: 'roppongi', lat: 35.66273, lon: 139.73133, r: 230, blade: 0.8, flat: 0.45, bill: 0.25, screens: 3, screenR: 90, style: 'neon' },
    { id: 'azabujuban', lat: 35.6560, lon: 139.7365, r: 160, blade: 0.5, flat: 0.3, bill: 0.1, style: 'shop' },
    { id: 'zojoji', lat: 35.6574, lon: 139.7483, r: 220, quiet: true },
  ],
  // The land between the districts (tools/world.mjs gaps), built only as tiles: a REGION run takes every zone
  // of this table that stands in its box. Shop names come from the sign atlas and are all invented.
  between: [
    // Akihabara: the electric town on Chuo-dori from Manseibashi to Suehirocho, a wall of signboards and
    // screens on both sides, lit store fronts; the station's east side calmer
    { id: 'akiba', lat: 35.6997, lon: 139.7717, r: 290, blade: 1.6, flat: 0.85, bill: 0.45, screens: 10, screenR: 230, perBuilding: 2, stack: true, style: 'electric' },
    { id: 'akibachuo', road: /中央通り/, lat: 35.7003, lon: 139.7713, r: 430, blade: 1.5, flat: 0.8, bill: 0.35, screens: 4, facades: 10, facadeR: 380, style: 'electric' },
    { id: 'akibaeast', lat: 35.6985, lon: 139.7750, r: 150, blade: 0.5, flat: 0.4, bill: 0.2, screens: 2, screenR: 110, style: 'shop' },
    // Kanda: izakaya under and beside the tracks north of the station
    { id: 'kanda', lat: 35.6930, lon: 139.7712, r: 190, blade: 1.0, flat: 0.5, bill: 0.25, style: 'shop' },
    { id: 'ogawamachi', road: /靖国通り/, lat: 35.6955, lon: 139.7660, r: 450, blade: 0.6, flat: 0.35, bill: 0.2, style: 'shop' },
    // Ueno: Ameyoko along the tracks from Okachimachi to Ueno, the station's busy front, the bars of Yushima;
    // the park and its museums dark
    { id: 'ameyoko', lat: 35.7100, lon: 139.7746, r: 230, blade: 1.4, flat: 0.6, bill: 0.3, style: 'market' },
    { id: 'uenofront', lat: 35.7108, lon: 139.7738, r: 140, blade: 0.8, flat: 0.5, bill: 0.35, screens: 3, screenR: 120, style: 'shop' },
    { id: 'okachimachi', lat: 35.7070, lon: 139.7740, r: 160, blade: 0.9, flat: 0.45, bill: 0.25, style: 'shop' },
    { id: 'yushima', lat: 35.7078, lon: 139.7703, r: 170, blade: 1.1, flat: 0.5, bill: 0.25, style: 'neon' },
    { id: 'uenopark', lat: 35.7160, lon: 139.7725, r: 480, quiet: true },
    // Aoyama: restrained, the fashion houses along Aoyama-dori and the Omotesando side (lit store fronts,
    // few signboards); Jingu Gaien and Aoyama Cemetery dark
    { id: 'aoyamadori', road: /青山通り/, lat: 35.6690, lon: 139.7195, r: 650, blade: 0.35, flat: 0.2, bill: 0.05, facades: 8, facadeR: 600, style: 'elegant' },
    { id: 'omotesandoeast', road: /表参道/, lat: 35.6650, lon: 139.7140, r: 260, blade: 0.4, flat: 0.25, bill: 0, facades: 4, facadeR: 260, style: 'elegant' },
    { id: 'gaienmae', lat: 35.6705, lon: 139.7178, r: 140, blade: 0.5, flat: 0.3, bill: 0.15, style: 'shop' },
    { id: 'gaien', lat: 35.6770, lon: 139.7165, r: 480, quiet: true },
    { id: 'aoyamabochi', lat: 35.6660, lon: 139.7220, r: 330, quiet: true },
  ],
  asakusa: [
    // very little: a few signs round the station and on Kokusai-dori; the temple stays dark and warm
    { id: 'station', lat: 35.7108, lon: 139.7975, r: 110, blade: 0.45, flat: 0.25, bill: 0.15, screens: 1, screenR: 70, style: 'old' },
    { id: 'kokusai', lat: 35.7130, lon: 139.7925, r: 160, blade: 0.3, flat: 0.2, bill: 0.1, style: 'old' },
    { id: 'sensoji', lat: 35.7136, lon: 139.7965, r: 175, quiet: true },
  ],
};
// the scatter along main roads outside the zones
const BASE = { shibuya: 0.12, shinjuku: 0.12, marunouchi: 0.08, tower: 0.1, asakusa: 0.03 }; // (Asakusa: a temple town, kept calm)
// (a REGION of tiles: each district's scatter inside its box, this outside them all)
const BASE_BOXES = Object.fromEntries(Object.entries(AREAS).map(([k, a]) => [k, a.bbox]));
const BASE_BETWEEN = 0.1;

// which shops each style draws from (categories in public/signs/signs.json), and how often
const MIX = {
  // Akihabara: arcades, manga and net cafes, ticket shops and drugstores, eateries for the crowds (no
  // electronics-shop signboards in the atlas yet: the electric town's own shops are the screens and the
  // billboards of the zone, see SIGN_ZONES.between)
  electric: { play: 4, cafe: 3, food: 2.5, drug: 2, karaoke: 1.5, service: 1.5, izakaya: 1 },
  // Ameyoko: a market street along the tracks, food stalls, drugstores, standing bars
  market: { food: 4, drug: 3, izakaya: 3, cafe: 1, service: 1 },
  neon: { bar: 4, karaoke: 3, izakaya: 3, play: 2, food: 2, cafe: 1, drug: 0.5, service: 0.5 },
  shop: { izakaya: 3, karaoke: 2, food: 3, drug: 1.5, cafe: 1.5, clinic: 1.5, service: 2, play: 1, bar: 1 },
  elegant: { elegant: 6 },
  old: { food: 3, izakaya: 2, cafe: 1.5, service: 1, drug: 0.5 },
  calm: { clinic: 3, service: 3, drug: 1.5, food: 1.5, cafe: 1 },
};

// kinds of sign (src/signs.js draws each)
export const KIND = { blade: 0, flat: 1, bill: 2, screen: 3, frame: 4, facade: 5 };
const MIN_Y = 4.8; // nothing hangs lower than this over a pavement or a road
const FLOOR = 3.2;

const EXCLUDE_BUILDING = /^(temple|shrine|church|cathedral|chapel|mosque|train_station|station|transportation|school|university|kindergarten|stadium|grandstand|government|public|religious)$/;
function excluded(t) {
  if (EXCLUDE_BUILDING.test(t.building || '')) return true;
  if (/^(place_of_worship|school|university|kindergarten|townhall)$/.test(t.amenity || '')) return true;
  if (t.railway === 'station' || t.public_transport === 'station' || t.historic) return true;
  return false;
}

// ---------------------------------------------------------------- small geometry
const hashN = (...v) => {
  let h = 2166136261;
  for (const x of v) {
    h ^= Math.round(x * 1000) | 0;
    h = Math.imul(h, 16777619);
    h ^= h >>> 13;
  }
  return ((h >>> 0) % 100000) / 100000;
};
function signedArea(p) {
  let s = 0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) s += p[j] * p[i + 1] - p[i] * p[j + 1];
  return s / 2;
}
function inFlat(x, z, p) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function inRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
const smooth = (e0, e1, x) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

class Grid {
  constructor(cell) {
    this.cell = cell;
    this.map = new Map();
  }
  add(x0, z0, x1, z1, item) {
    const c = this.cell;
    for (let i = Math.floor(x0 / c); i <= Math.floor(x1 / c); i++)
      for (let j = Math.floor(z0 / c); j <= Math.floor(z1 / c); j++) {
        const k = i * 65536 + j;
        let l = this.map.get(k);
        if (!l) this.map.set(k, (l = []));
        l.push(item);
      }
  }
  near(x, z, r = 0) {
    const c = this.cell, out = new Set();
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++)
      for (let j = Math.floor((z - r) / c); j <= Math.floor((z + r) / c); j++) for (const it of this.map.get(i * 65536 + j) || []) out.add(it);
    return out;
  }
}

// ---------------------------------------------------------------- placement
// buildings, roads: as city.json has them. outlines: the OSM/PLATEAU records with tags (rec.t,
// rec.poly.outer as [[x, z], ...]). landmarkIds: city.landmarks' ids by index. rails: city.rails or null.
// raw: the folder holding lod2.json. region: a REGION of 1 km tiles (tools/world.mjs) rather than a district:
// every zone of every district and gap that stands in it applies, and the scatter along main roads is that of
// the district a building stands in (BASE), or BASE_BETWEEN outside them all.
export function placeSigns({ area, raw = `data/raw/${area}`, region = false, buildings, roads, outlines, landmarkIds, rails, X, Z }) {
  const sheet = JSON.parse(readFileSync('public/signs/signs.json', 'utf8'));
  const byCat = { v: {}, h: {}, b: [] };
  for (const t of sheet.tiles) {
    if (t.kind === 'b') byCat.b.push(t);
    else (byCat[t.kind][t.cat] ||= []).push(t);
  }
  const zones = (region ? Object.values(SIGN_ZONES).flat() : SIGN_ZONES[area] || []).map((z) => ({ ...z, x: X(z.lon), z: Z(z.lat) }));
  const areaBase = BASE[area] ?? 0.1;
  const baseBoxes = region ? Object.entries(BASE_BOXES).map(([k, b]) => ({ v: BASE[k], x0: X(b.west), x1: X(b.east), z0: Z(b.north), z1: Z(b.south) })) : [];
  const baseAt = (x, z) => (region ? baseBoxes.find((b) => x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1)?.v ?? BASE_BETWEEN : areaBase);

  // buildings to keep clear of, and buildings that carry nothing
  const bGrid = new Grid(32);
  const info = buildings.map((b, i) => {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity, cx = 0, cz = 0;
    for (let k = 0; k < b.p.length; k += 2) {
      x0 = Math.min(x0, b.p[k]); x1 = Math.max(x1, b.p[k]);
      z0 = Math.min(z0, b.p[k + 1]); z1 = Math.max(z1, b.p[k + 1]);
      cx += b.p[k]; cz += b.p[k + 1];
    }
    const n = b.p.length / 2;
    bGrid.add(x0, z0, x1, z1, i);
    return { cx: cx / n, cz: cz / n };
  });
  const oGrid = new Grid(48);
  for (const o of outlines) {
    if (!excluded(o.t)) continue;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const [x, z] of o.poly.outer) {
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
    }
    oGrid.add(x0, z0, x1, z1, o);
  }
  const holy = (x, z) => [...oGrid.near(x, z)].some((o) => inRing(x, z, o.poly.outer));
  // is (x, z) at height y inside a building other than `self`?
  const solid = (x, z, y, self) => {
    for (const i of bGrid.near(x, z)) {
      if (i === self) continue;
      const b = buildings[i];
      if (y < (b.m || 0) - 0.3 || y > b.h + 0.3) continue;
      if (inFlat(x, z, b.p)) return true;
    }
    return false;
  };

  // PLATEAU LOD2 (tools/lod2-city.mjs): a building with l2 = 1 is drawn in its real shape, whose walls can
  // stand back from the outline the signs are placed on (podiums, setbacks, arcades), up to ten metres.
  // Its upright surfaces (data/raw/<area>/lod2.json) are gathered here: on such a building a sign goes only
  // where a real wall stands close behind it, and is moved onto that wall (`onReal`).
  const l2Grid = new Grid(16);
  const l2File = `${raw}/lod2.json`;
  if (buildings.some((b) => b.l2) && existsSync(l2File)) {
    for (const L of JSON.parse(readFileSync(l2File, 'utf8')).buildings || []) {
      for (const [, v] of L.s || []) {
        if (v.length < 9) continue;
        let nx = 0, ny = 0, nz = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (let i = 0; i < v.length; i += 3) {
          const j = (i + 3) % v.length;
          nx += (v[i + 1] - v[j + 1]) * (v[i + 2] + v[j + 2]);
          ny += (v[i + 2] - v[j + 2]) * (v[i] + v[j]);
          nz += (v[i] - v[j]) * (v[i + 1] + v[j + 1]);
          x0 = Math.min(x0, v[i]); x1 = Math.max(x1, v[i]); y0 = Math.min(y0, v[i + 1]); y1 = Math.max(y1, v[i + 1]); z0 = Math.min(z0, v[i + 2]); z1 = Math.max(z1, v[i + 2]);
        }
        const n = Math.hypot(nx, ny, nz);
        if (n < 1e-6 || Math.abs(ny / n) > 0.5) continue; // roofs, floors and slivers
        nx /= n; ny /= n; nz /= n;
        l2Grid.add(x0, z0, x1, z1, { v, nx, ny, nz, d: nx * v[0] + ny * v[1] + nz * v[2], y0, y1, ax: Math.abs(nx) > Math.abs(nz) ? 2 : 0 });
      }
    }
  }
  // is (a, y) inside the surface's polygon, seen along its normal? (a: x or z, whichever the wall runs along)
  const inSurface = (s, a, y) => {
    let inside = false;
    const v = s.v, k = s.ax;
    for (let i = 0, j = v.length - 3; i < v.length; j = i, i += 3) {
      const ai = v[i + k], yi = v[i + 1], aj = v[j + k], yj = v[j + 1];
      if (yi > y !== yj > y && a < ((aj - ai) * (y - yi)) / (yj - yi) + ai) inside = !inside;
    }
    return inside;
  };
  // How far along the outward normal (nx, nz) the real wall stands from (x, z) at height y (negative:
  // behind the outline), the nearest within `reach` either way; null where none stands there at that height.
  const realWall = (x, z, y, nx, nz, reach) => {
    let best = null;
    for (const s of l2Grid.near(x, z, reach)) {
      if (y < s.y0 || y > s.y1) continue;
      const den = s.nx * nx + s.nz * nz;
      if (Math.abs(den) < 0.5) continue; // at a steep angle to this wall (either winding: PLATEAU's vary)
      const t = (s.d - (s.nx * x + s.ny * y + s.nz * z)) / den;
      if (Math.abs(t) > reach) continue;
      if (!inSurface(s, s.ax === 2 ? z + nz * t : x + nx * t, y)) continue;
      if (best === null || Math.abs(t) < Math.abs(best)) best = t;
    }
    return best;
  };
  // For a sign on building bi at the points [[x, z, y], ...] of its back: 0 on an ordinary building; on an
  // LOD2 one, the shift along the normal that puts it on the real wall (every point must find the same wall,
  // within half a metre, no further than `most` away), or null: the sign does not go there.
  const l2Stats = { kept: 0, moved: 0, dropped: 0 };
  function onReal(bi, pts, nx, nz, most) {
    if (!buildings[bi].l2) return 0;
    const ts = [];
    for (const [x, z, y] of pts) {
      const t = realWall(x, z, y, nx, nz, Math.max(most, 1) + 1);
      if (t === null) return l2Stats.dropped++, null;
      ts.push(t);
    }
    const lo = Math.min(...ts), hi = Math.max(...ts), mid = (lo + hi) / 2;
    if (hi - lo > 0.5 || Math.abs(mid) > most) return l2Stats.dropped++, null;
    if (Math.abs(mid) > 0.15) l2Stats.moved++;
    else l2Stats.kept++;
    return mid;
  }

  // streets: vehicle roads on the ground and the wider pedestrian streets (Center-gai); railways too,
  // which only billboards turn to face
  const sGrid = new Grid(32);
  const addSeg = (ax, az, bx, bz, w, k, n) => {
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.5) return;
    sGrid.add(Math.min(ax, bx) - w, Math.min(az, bz) - w, Math.max(ax, bx) + w, Math.max(az, bz) + w, { ax, az, bx, bz, w, k, n, len, ux: (bx - ax) / len, uz: (bz - az) / len });
  };
  for (const r of roads) {
    if (r.y && r.y.some((v) => v > 2.5)) continue;
    if (!(r.k === 0 || (r.k === 1 && r.w >= 4.5))) continue;
    for (let i = 0; i + 3 < r.p.length; i += 2) addSeg(r.p[i], r.p[i + 1], r.p[i + 2], r.p[i + 3], r.w, r.k, r.n || '');
  }
  for (const t of rails?.t || []) for (let i = 0; i + 3 < t.p.length; i += 2) addSeg(t.p[i], t.p[i + 1], t.p[i + 2], t.p[i + 3], 8, 9, 'rail');

  // the street a wall looks onto: the nearest parallel street in front of it, with open ground between
  function facing(mx, mz, nx, nz, self, len) {
    let best = null, names = '';
    for (const s of sGrid.near(mx, mz, 30)) {
      if (Math.abs(s.ux * -nz + s.uz * nx) < 0.82) continue; // roughly parallel to the wall
      const dist = (s.ax - mx) * nx + (s.az - mz) * nz; // to the centre line, straight out from the wall
      if (dist <= 0) continue;
      const gap = dist - s.w / 2;
      if (gap < -1.5 || gap > (s.k === 9 ? 45 : s.w >= 9 ? 20 : 14)) continue; // (main roads: OSM's width is often the carriageway alone)
      const t = (mx - s.ax) * s.ux + (mz - s.az) * s.uz;
      if (t < -len / 2 - 2 || t > s.len + len / 2 + 2) continue;
      if (s.n) names += s.n + ';'; // (a footway may run between the wall and the street a zone names)
      if (!best || gap < best.gap || (best.s.k === 9 && s.k !== 9 && gap < best.gap + 10)) best = { s, gap, dist };
    }
    if (!best) return null;
    for (let t = 0.8; t < Math.max(best.gap, 1); t += 2) if (solid(mx + nx * t, mz + nz * t, 2, self)) return null;
    best.names = names;
    return best;
  }

  // How high something in front of the wall at (mx, mz) hides it from (x, z): the tallest building the
  // line between them crosses (0: nothing). The first few metres may cross a neighbour's corner, and the
  // last 25 are the crossing itself.
  function hiddenTo(mx, mz, x, z, self) {
    const d = Math.hypot(x - mx, z - mz);
    let top = 0;
    for (let t = 4; t < d - 25; t += 3) {
      const px = mx + ((x - mx) * t) / d, pz = mz + ((z - mz) * t) / d;
      for (const i of bGrid.near(px, pz)) {
        if (i === self || buildings[i].h <= top) continue;
        if (inFlat(px, pz, buildings[i].p)) top = buildings[i].h;
      }
    }
    return top;
  }

  // which zone governs a spot, and how strongly
  function zoneAt(x, z, roadName) {
    let best = null, quiet = false;
    for (const zn of zones) {
      const d = Math.hypot(x - zn.x, z - zn.z);
      if (d > zn.r) continue;
      if (zn.quiet) {
        if (d < zn.r) quiet = true;
        continue;
      }
      if (zn.road && !zn.road.test(roadName)) continue;
      const f = smooth(zn.r, zn.r * 0.6, d);
      if (!best || f * (zn.blade || 0.5) > best.f * (best.zn.blade || 0.5)) best = { zn, f };
    }
    if (quiet) return null;
    return best;
  }

  const pick = (pool, mix, r) => {
    const cats = Object.keys(mix).filter((c) => pool[c]?.length);
    let total = 0;
    for (const c of cats) total += mix[c];
    let u = r * total;
    for (const c of cats) {
      u -= mix[c];
      if (u <= 0) return pool[c];
    }
    return pool[cats[cats.length - 1]];
  };

  const out = [], lights = [], counts = { blade: 0, flat: 0, bill: 0, screen: 0, facades: 0 };
  const push = (kind, tile, x, y, z, yaw, w, h, d, glow) =>
    out.push(kind, tile, +x.toFixed(2), +y.toFixed(2), +z.toFixed(2), +yaw.toFixed(3), +w.toFixed(2), +h.toFixed(2), +d.toFixed(2), +glow.toFixed(2));
  const screenCands = new Map(), facadeCands = new Map(); // zone id -> [{...}]
  const billDone = new Set();

  // ---- the big screens: the best walls in each zone. They are chosen first, and nothing else goes on a
  // wall that has one. A zone with `perBuilding` above 1 lets a corner building carry screens on both
  // faces; with `stack`, a wall with room above its screen carries more: a second, smaller screen to one
  // side and a column of lit panels to the other; with `band`, a building at least that tall carries one
  // long low screen band instead (a tower would dwarf an ordinary screen).
  const screenWalls = new Set();
  const screenPics = sheet.screens || [];
  const tint = (seed) => {
    const m = screenPics.length ? screenPics[Math.floor(seed * 20) % Math.min(20, screenPics.length)].mean : [0.5, 0.5, 0.5];
    // the programme changes, but each screen leans to a colour: the light it throws is tinted, never grey
    const top = Math.max(...m, 0.05);
    return m.map((v) => 0.3 + 0.7 * (v / top));
  };
  function screenLight(x, z, nx, nz, w, h, seed, k = 1) {
    const c = tint(seed), s = Math.min(0.2 + (w * h) / 260, 1.15) * k;
    const out = Math.max(9, Math.min(16, w * 0.6));
    lights.push(+(x + nx * out).toFixed(1), +(z + nz * out).toFixed(1), +Math.max(9, Math.min(20, w * 0.7)).toFixed(1), +(c[0] * s).toFixed(3), +(c[1] * s).toFixed(3), +(c[2] * s).toFixed(3));
  }
  function selectScreens() {
  for (const zn of zones) {
    if (zn.pool) lights.push(zn.x, zn.z, zn.pool[0], zn.pool[1], zn.pool[2], zn.pool[3]); // the glow over the whole place
    const list = (screenCands.get(zn.id) || []).sort((a, b) => b.score - a.score);
    if (process.env.SIGN_DEBUG) console.log(zn.id, list.length, list.slice(0, 50).map((c) => `${Math.round(c.ax)},${Math.round(c.az)} h${Math.round(c.b.h)} L${Math.round(c.len)} s${c.b.s}`).join(" | "));
    const taken = new Map();
    let placed = 0;
    for (const c of list) {
      if (placed >= zn.screens) break;
      if ((taken.get(c.b.s) || 0) >= (zn.perBuilding || 1)) continue;
      const h = c.b.h, seed = hashN(c.b.s, c.e, 7);
      const at = c.len / 2;
      const fx = c.ax + c.tx * at, fz = c.az + c.tz * at;
      const put = (kind, tile, u, y, w, hh, d, glow) => {
        // u: along the wall from its middle
        // (on an LOD2 building: onto its real wall, if one stands within 3 m behind the whole screen)
        const pts = [[-0.42, 0], [0.42, 0], [0, -0.42], [0, 0.42], [-0.42, -0.42], [0.42, 0.42]].map(([a, b]) => [fx + c.tx * (u + a * w), fz + c.tz * (u + a * w), y + b * hh]);
        const off = onReal(c.bi, pts, c.nx, c.nz, 3);
        if (off === null) return false;
        const x = fx + c.tx * u + c.nx * (d / 2 + 0.05 + off), z = fz + c.tz * u + c.nz * (d / 2 + 0.05 + off);
        if (solid(fx + c.tx * u + c.nx * 0.8, fz + c.tz * u + c.nz * 0.8, y, c.bi)) return false;
        push(kind, tile, x, y, z, c.yaw, w, hh, d, glow);
        return true;
      };
      let ok = false;
      if (zn.band && h >= zn.band) {
        // a tower: one long band of screen low on its face
        const sw = Math.min(c.len * 0.92, 72), sh = Math.max(3.6, Math.min(sw * 0.11, 6.5));
        if (sw < 12) continue;
        ok = put(KIND.screen, byCat.b[placed % byCat.b.length].i, 0, 9 + sh / 2, sw, sh, 0.5, 1);
        if (ok) {
          screenLight(fx, fz, c.nx, c.nz, sw, sh, seed);
          counts.screen++;
        }
      } else {
        const y0 = Math.max(h < 14 ? 5.2 : 7, Math.min(12, h * 0.22), (c.above || 0) + 2);
        let sw = Math.min(c.len * 0.82, zn.screenMax || 26), sh = sw * 0.56;
        if (c.len < 10 && h > 30) sh = Math.min(sw * 1.7, h - y0 - 3); // a narrow wall: an upright screen
        sh = Math.min(sh, h - y0 - 2, zn.screenMax ? zn.screenMax * 0.62 : 16);
        if (placed < (zn.giant || 0) && !c.above && h > 24) {
          // the few best walls get a giant screen, most of the face (QFRONT's)
          sw = Math.min(c.len * 0.9, (zn.screenMax || 26) * 1.2);
          sh = Math.min(h - y0 - 3, sw / 1.45, 30); // (no squarer than the adverts can fill without cropping)
        }
        if (sw < 4.5 || sh < 3.5) continue;
        ok = put(KIND.screen, byCat.b[placed % byCat.b.length].i, 0, y0 + sh / 2, sw, sh, 0.5, 1);
        if (!ok) continue;
        screenLight(fx, fz, c.nx, c.nz, sw, sh, seed);
        counts.screen++;
        if (zn.stack) {
          // more above: on wide walls side by side, on narrow ones one over another
          let y = y0 + sh + 1.2;
          const side = seed < 0.5 ? -1 : 1;
          for (let k = 0; k < 3; k++) {
            const room = Math.min(h - 1.5, 48) - y;
            if (room < 4) break;
            if ((k + Math.floor(seed * 2)) % 2 === 0) {
              // another screen, smaller, to one side
              let w2 = Math.min(c.len * 0.55, 16), h2 = w2 * 0.56;
              if (c.len < 14) { w2 = Math.min(c.len * 0.6, 7); h2 = Math.min(w2 * 1.75, room - 0.5); }
              h2 = Math.min(h2, room - 0.5);
              if (w2 < 3.5 || h2 < 3) break;
              const u = side * Math.max(0, (c.len - w2) / 2 - 0.8) * 0.8;
              if (put(KIND.screen, byCat.b[(placed + 5 + k) % byCat.b.length].i, u, y + h2 / 2, w2, h2, 0.5, 1)) counts.screen++;
              y += h2 + 1.2;
            } else {
              // a column of lit panels (the posters of the billboard atlas), to the other side
              const bw = Math.min(c.len * 0.4, 9), bh = bw / 2;
              if (bw < 3) break;
              const n = Math.min(3, Math.floor((room + 0.5) / (bh + 0.5)));
              const u = -side * Math.max(0, (c.len - bw) / 2 - 0.8) * 0.8;
              for (let j = 0; j < n; j++) {
                const tile = byCat.b[(Math.floor(hashN(seed, 300 + k * 7) * byCat.b.length) + j * 5) % byCat.b.length]; // (no poster twice in a column)
                if (put(KIND.bill, tile.i, u, y + j * (bh + 0.5) + bh / 2, bw, bh, 0.3, 1.0)) counts.bill++;
              }
              y += n * (bh + 0.5) + 0.7;
            }
          }
        }
      }
      taken.set(c.b.s, (taken.get(c.b.s) || 0) + 1);
      screenWalls.add(c.bi + ':' + c.e);
      placed++;
    }
    // Ginza: the lit brand facades (a whole wall softly glowing, a name strip on it), well apart
    if (zn.facades) {
      const fl = (facadeCands.get(zn.id) || []).sort((a, b) => b.score - a.score), done = [];
      for (const c of fl) {
        if (done.length >= zn.facades) break;
        if (done.some((d) => d.s === c.b.s || Math.hypot(d.x - c.mx, d.z - c.mz) < 24)) continue;
        if (screenWalls.has(c.bi + ':' + c.e)) continue;
        // (a long wall gets a flagship's width of it, in its middle: no 100 m sheet of light)
        const y0 = 4.6, y1 = Math.min(c.b.h - 1.2, 46), w = Math.min(c.len - 1.2, 30);
        if (y1 - y0 < 10) continue;
        const tx = -c.nz, tz = c.nx;
        const off = onReal(c.bi, [[-0.45, y0 + 1], [0.45, y0 + 1], [-0.45, y1 - 1], [0.45, y1 - 1], [0, (y0 + y1) / 2]].map(([a, y]) => [c.mx + tx * a * w, c.mz + tz * a * w, y]), c.nx, c.nz, 3);
        if (off === null) continue;
        const x = c.mx + c.nx * (0.12 + off), z = c.mz + c.nz * (0.12 + off);
        // tile 200 + one of the eight fictional houses (make_signs.py BRAND), each used at most three times
        push(KIND.facade, 200 + (done.length * 3) % 8, x, (y0 + y1) / 2, z, c.yaw, w, y1 - y0, 0.14, 1.1);
        lights.push(+(c.mx + c.nx * 6).toFixed(1), +(c.mz + c.nz * 6).toFixed(1), 12, 0.42, 0.36, 0.27);
        screenWalls.add(c.bi + ':' + c.e);
        done.push({ s: c.b.s, x: c.mx, z: c.mz });
        counts.facades_lit = (counts.facades_lit || 0) + 1;
      }
    }
  }
  }

  for (const pass of [0, 1]) {
  if (pass === 1) selectScreens();
  buildings.forEach((b, bi) => {
    if ((b.m || 0) > 2 || b.h < 7) return;
    const lmId = b.lm != null ? landmarkIds[b.lm] : null;
    const { cx, cz } = info[bi];
    if (holy(cx, cz)) return;
    const p = signedArea(b.p) < 0 ? null : b.p; // walls are walked with the outside on the left
    const ring = [];
    for (let i = 0; i < b.p.length; i += 2) ring.push([b.p[i], b.p[i + 1]]);
    if (!p) ring.reverse();
    const n = ring.length;
    for (let e = 0; e < n; e++) {
      const [ax, az] = ring[e], [bx, bz] = ring[(e + 1) % n];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 2.5) continue;
      const tx = (bx - ax) / len, tz = (bz - az) / len;
      const nx = tz, nz = -tx; // outward
      const mx = (ax + bx) / 2, mz = (az + bz) / 2;
      if (inFlat(mx + nx * 0.4, mz + nz * 0.4, b.p)) continue; // (a wall that turned out to face inwards)
      const f = facing(mx, mz, nx, nz, bi, len);
      const yaw = Math.atan2(nx, nz);
      // A wall that looks across a square at a `sight` zone's centre (the Scramble's walls across the
      // Hachiko plaza) may carry a screen though no street runs right in front of it.
      if (!f) {
        if (pass === 0 && b.h >= 10 && len >= 5 && !lmId) {
          for (const zn of zones) {
            if (!zn.sight || !zn.screens) continue;
            const d = Math.hypot(mx - zn.x, mz - zn.z), R = zn.screenR || zn.r;
            if (d > R || d < 1) continue;
            const face = ((zn.x - mx) * nx + (zn.z - mz) * nz) / d;
            if (face < 0.5) continue;
            const above = hiddenTo(mx, mz, zn.x, zn.z, bi);
            if (b.h - above < 11) continue;
            const seed = hashN(b.s, Math.round(mx), Math.round(mz));
            (screenCands.get(zn.id) || screenCands.set(zn.id, []).get(zn.id)).push({ zn, bi, e, b, ax, az, tx, tz, nx, nz, len, yaw, above, score: Math.min(len, 30) * face * (1.3 - d / R) * (0.8 + 0.4 * seed) * (above ? 0.6 : 0.9) });
          }
        }
        continue;
      }
      const zone = zoneAt(mx, mz, f.names);
      const quietHere = zone === null && zones.some((zn) => zn.quiet && Math.hypot(mx - zn.x, mz - zn.z) < zn.r);
      if (quietHere) continue;
      const seed = hashN(b.s, Math.round(mx), Math.round(mz));

      // big screens: collected in the first pass, the best few per zone chosen between the passes
      if (pass === 0) {
      for (const zn of zones) {
        if (!zn.screens || f.s.k === 9 || b.h < (zn.sight ? 10 : 14)) continue;
        if (lmId && !(zn.allow || []).includes(lmId)) continue;
        if (b.h > 130 && !(zn.allow || []).includes(lmId) && !zn.band) continue;
        const d = Math.hypot(mx - zn.x, mz - zn.z), R = zn.screenR || zn.r;
        if (d > R) continue;
        let face = 1;
        if (zn.road) {
          if (!zn.road.test(f.names)) continue;
        } else {
          face = d < 1 ? 1 : ((zn.x - mx) * nx + (zn.z - mz) * nz) / d;
          if (face < (zn.sight ? 0.2 : 0.35)) continue; // (round the Scramble, walls down the side streets too)
        }
        if (len < 5) continue;
        // (in a `sight` zone a wall behind a lower building still shows above it: the screen goes higher)
        const above = zn.sight ? hiddenTo(mx, mz, zn.x, zn.z, bi) : 0;
        if (above && b.h - above < 11) continue;
        (screenCands.get(zn.id) || screenCands.set(zn.id, []).get(zn.id)).push({ zn, bi, e, b, ax, az, tx, tz, nx, nz, len, yaw, above, score: Math.min(len, 30) * face * (1.3 - d / R) * (0.8 + 0.4 * seed) * (above ? 0.6 : 1) });
      }
      for (const zn of zones) {
        if (!zn.facades || lmId || f.s.k === 9 || b.h < 16 || b.h > 90 || len < 9) continue;
        const d = Math.hypot(mx - zn.x, mz - zn.z);
        if (d > (zn.facadeR || zn.r) || (zn.road && !zn.road.test(f.names))) continue;
        (facadeCands.get(zn.id) || facadeCands.set(zn.id, []).get(zn.id)).push({ bi, e, b, mx, mz, nx, nz, len, yaw, score: Math.min(len, 30) * (1.3 - d / (zn.facadeR || zn.r)) * (0.6 + 0.8 * seed) });
      }
        continue;
      }
      if (screenWalls.has(bi + ':' + e)) continue;
      if (lmId) continue; // landmarks carry nothing else
      const main = f.s.k === 0 && f.s.w >= 9;
      const z = zone?.zn;
      const w = zone ? zone.f : 0;
      const base = baseAt(mx, mz);
      const bladeRate = z ? Math.max(z.blade * w, main ? base : 0) : main && b.h <= 50 ? base : 0;
      const style = z && w > 0.2 ? z.style : 'calm';
      const lit = []; // colours of what went on this wall, for the light it throws on the street

      // ---- vertical signboards
      if (f.s.k !== 9 && bladeRate > 0 && b.h >= 8 && b.h <= 75) {
        const expect = (bladeRate * len) / 7;
        let count = Math.floor(expect) + (hashN(seed, 1) < expect % 1 ? 1 : 0);
        count = Math.min(count, 3, Math.floor(len / 2.6));
        const used = [];
        const elegant = style === 'elegant';
        for (let k = 0; k < count; k++) {
          // the first at a corner of the wall, others spread along it
          const end = hashN(seed, 2) < 0.5;
          const at = k === 0 ? (end ? 0.75 : len - 0.75) : 0.75 + hashN(seed, 3 + k) * (len - 1.5);
          if (used.some((u) => Math.abs(u - at) < 2.6)) continue;
          const depth = elegant ? 1.0 : hashN(seed, 9 + k) < 0.3 ? 0.62 : 0.8;
          const segH = depth * 4;
          const fx = ax + tx * at, fz = az + tz * at;
          const ox = fx + nx * (0.15 + depth), oz = fz + nz * (0.15 + depth);
          if (solid(ox, oz, MIN_Y + 1, bi) || solid(fx + nx * 0.5, fz + nz * 0.5, MIN_Y + 1, bi)) continue;
          const room = Math.min(b.h - 1.2, 46) - MIN_Y;
          let stack = Math.floor((room + 0.2) / (segH + 0.2));
          const most = elegant ? 2 : style === 'calm' ? 1 + Math.floor(hashN(seed, 20 + k) * 2) : z ? 3 + Math.floor(w * 6 * hashN(seed, 21 + k)) + 1 : 2;
          stack = Math.min(stack, most);
          if (stack < 1) continue;
          // (on an LOD2 building only where its real wall stands right there, the whole height of the stack)
          const off = onReal(bi, [[fx, fz, MIN_Y + 0.5], [fx, fz, MIN_Y + stack * (segH + 0.2) - 0.5]], nx, nz, 0.6);
          if (off === null) continue;
          used.push(at);
          const pool = pick(byCat.v, MIX[style], hashN(seed, 30 + k));
          const glow = 0.8 + 0.4 * hashN(seed, 40 + k);
          const stackTiles = new Set(); // no shop twice in one stack
          for (let s = 0; s < stack; s++) {
            const pool2 = s === 0 ? pool : pick(byCat.v, MIX[style], hashN(seed, 50 + k * 13 + s));
            let tile = pool2[Math.floor(hashN(seed, 60 + k * 17 + s) * pool2.length)];
            for (let k2 = 0; k2 < pool2.length && stackTiles.has(tile.i); k2++) tile = pool2[(pool2.indexOf(tile) + 1) % pool2.length];
            stackTiles.add(tile.i);
            const y = MIN_Y + s * (segH + 0.2) + segH / 2;
            const cxs = fx + nx * (0.15 + depth / 2 + off), czs = fz + nz * (0.15 + depth / 2 + off);
            push(KIND.blade, tile.i, cxs, y, czs, yaw, 0.22, segH, depth, glow);
            lit.push(tile.mean);
            counts.blade++;
          }
          // the bracket that holds the stack to the wall
          push(KIND.frame, 0, fx + nx * (0.08 + off), MIN_Y + (stack * (segH + 0.2)) / 2, fz + nz * (0.08 + off), yaw, 0.12, stack * (segH + 0.2), 0.16, 0);
        }

        // ---- window signs on the floors above
        const flatRate = z ? (z.flat || 0) * w : 0;
        const floors = Math.min(Math.floor((b.h - MIN_Y - 1) / FLOOR), 6);
        if (flatRate > 0 && len >= 4) {
          for (let fl = 0; fl < floors; fl++) {
            if (hashN(seed, 70 + fl) > flatRate * 0.55) continue;
            const sw = Math.min(len - 1.6, elegant ? 3.6 : 3 + 2.2 * hashN(seed, 80 + fl)), sh = sw / 4;
            const at = 0.8 + sw / 2 + hashN(seed, 90 + fl) * Math.max(0, len - 1.6 - sw);
            if (used.some((u) => Math.abs(u - at) < sw / 2 + 0.5)) continue;
            const y = MIN_Y + fl * FLOOR + FLOOR * 0.62;
            if (y + sh / 2 > b.h - 0.8) break;
            const off = onReal(bi, [-0.45, 0.45].map((a) => [ax + tx * (at + a * sw), az + tz * (at + a * sw), y]), nx, nz, 0.6);
            if (off === null) continue;
            const pool = pick(byCat.h, MIX[style], hashN(seed, 100 + fl));
            const tile = pool[Math.floor(hashN(seed, 110 + fl) * pool.length)];
            push(KIND.flat, tile.i, ax + tx * at + nx * (0.07 + off), y, az + tz * at + nz * (0.07 + off), yaw, sw, sh, 0.12, 0.7 + 0.3 * hashN(seed, 120 + fl));
            lit.push(tile.mean);
            counts.flat++;
          }
        }
      }

      // ---- a billboard on the roof, facing the main road or the railway
      const billRate = z ? (z.bill || 0) * w : (main || f.s.k === 9) && style === 'calm' ? base * 0.35 : 0;
      if (!billDone.has(bi) && !b.l2 && billRate > 0 && b.h >= 9 && b.h <= 42 && !b.r && len >= 7 && (main || f.s.k === 9 || (z && w > 0.5)) && hashN(seed, 200) < billRate) {
        const bw = Math.min(len * 0.85, 6 + 6 * hashN(seed, 201)), bh = bw / 2;
        const at = len / 2 + (hashN(seed, 202) - 0.5) * (len - bw) * 0.8;
        const fx = ax + tx * at - nx * 1.2, fz = az + tz * at - nz * 1.2;
        const ok = [-0.5, 0.5].every((s) => inFlat(fx + tx * bw * s, fz + tz * bw * s, b.p) && inFlat(fx + tx * bw * s - nx * 0.6, fz + tz * bw * s - nz * 0.6, b.p));
        if (ok) {
          const tile = byCat.b[Math.floor(hashN(seed, 203) * byCat.b.length)];
          const legs = 1.4;
          push(KIND.bill, tile.i, fx, b.h + legs + bh / 2, fz, yaw, bw, bh, 0.35, 0.85);
          for (const s of [-0.35, 0.35]) push(KIND.frame, 0, fx + tx * bw * s - nx * 0.4, b.h + legs / 2, fz + tz * bw * s - nz * 0.4, yaw, 0.25, legs + 0.2, 0.25, 0);
          lit.push(tile.mean);
          billDone.add(bi);
          counts.bill++;
        }
      }

      if (lit.length) {
        counts.facades++;
        const c = [0, 1, 2].map((k) => lit.reduce((s, m) => s + m[k], 0) / lit.length);
        const s = Math.min(0.12 + 0.05 * lit.length, 0.45);
        lights.push(+(mx + nx * 3).toFixed(1), +(mz + nz * 3).toFixed(1), 7, +(c[0] * s).toFixed(3), +(c[1] * s).toFixed(3), +(c[2] * s).toFixed(3));
      }
    }
  });
  }

  // signs on LOD2 buildings: on the wall as it was, moved onto the real wall, left out
  if (l2Grid.map.size) Object.assign(counts, { l2_on_wall: l2Stats.kept, l2_moved: l2Stats.moved, l2_left_out: l2Stats.dropped });
  return { n: out.length / 10, d: out, l: lights, counts };
}
