// Planting for a Tokyo district: which trees go where, and as what kind (src/tree-kinds.js). Called from the
// trees section of tools/build-city.mjs. Coordinates and all clearances are in metres.
import { KIND } from '../src/tree-kinds.js';

const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
const round = (x, places) => Math.round(x * places) / places;
const square = (x) => x * x;
const pointKey = (x, z) => `${x},${z}`;
// Pack local grid coordinates with room for over 67 million rows.
const cellKey = (x, z) => x * 0x4000000 + z;

function random(seed, x, z, salt = 0) {
  let h = seed ^ Math.imul(x, 0x9e3779b1) ^ Math.imul(z, 0x85ebca77) ^ Math.imul(salt, 0xc2b2ae3d);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

class Grid {
  constructor(cell) {
    this.cell = cell;
    this.cells = new Map();
  }

  insert(item, x0, z0, x1 = x0, z1 = z0) {
    const c = this.cell;
    for (let x = Math.floor(x0 / c); x <= Math.floor(x1 / c); x++) {
      for (let z = Math.floor(z0 / c); z <= Math.floor(z1 / c); z++) {
        const key = cellKey(x, z);
        let list = this.cells.get(key);
        if (!list) this.cells.set(key, (list = []));
        list.push(item);
      }
    }
  }

  key(x, z) {
    return cellKey(Math.floor(x / this.cell), Math.floor(z / this.cell));
  }

  at(x, z) {
    return this.cells.get(this.key(x, z)) ?? [];
  }
}

function boundsOf(p) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < p.length; i += 2) {
    x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
    z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]);
  }
  return { x0, z0, x1, z1 };
}

function polygonArea(p) {
  let sum = 0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    sum += p[j] * p[i + 1] - p[i] * p[j + 1];
  }
  return Math.abs(sum) / 2;
}

function inRing(x, z, p) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const zi = p[i + 1], zj = p[j + 1];
    if (zi > z !== zj > z && x < p[i] + (p[j] - p[i]) * (z - zi) / (zj - zi)) inside = !inside;
  }
  return inside;
}

const inPolygon = (x, z, a) =>
  x >= a.x0 && x <= a.x1 && z >= a.z0 && z <= a.z1 &&
  inRing(x, z, a.p) && !a.o?.some((p) => inRing(x, z, p));

function segment(x, z, bx, bz) {
  const length = Math.hypot(bx - x, bz - z);
  return { x, z, bx, bz, length, ux: (bx - x) / (length || 1), uz: (bz - z) / (length || 1) };
}

const along = (x, z, s) => (x - s.x) * s.ux + (z - s.z) * s.uz;
const across = (x, z, s) => (z - s.z) * s.ux - (x - s.x) * s.uz;

function segmentDistanceSq(x, z, s) {
  const d = clamp(along(x, z, s), 0, s.length);
  return square(x - s.x - d * s.ux) + square(z - s.z - d * s.uz);
}

function edges(p) {
  const result = [];
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    result.push(segment(p[j], p[j + 1], p[i], p[i + 1]));
  }
  return result;
}

const nearEdges = (x, z, border, radius) => border.some((s) => segmentDistanceSq(x, z, s) <= radius * radius);

function indexPolygon(grid, a, margin = 0) {
  grid.insert(a, a.x0 - margin, a.z0 - margin, a.x1 + margin, a.z1 + margin);
}

function indexSegment(grid, s, margin) {
  grid.insert(s, Math.min(s.x, s.bx) - margin, Math.min(s.z, s.bz) - margin,
    Math.max(s.x, s.bx) + margin, Math.max(s.z, s.bz) + margin);
}

function isRaised(r) {
  // The export omits tunnels entirely and adds a height profile to every bridge, even its ramps.
  return r.y != null || r.bridge === true || r.tunnel === true;
}

// ---------------------------------------------------------------- what Tokyo plants where
//
// Streets: only the main roads (OSM trunk, primary, secondary) get kerb rows, tidy and all of one kind along
// a road; named tertiary roads of some width get them now and then; ordinary narrow streets get none, as in
// Tokyo. A few avenues are known by name (Omotesando's zelkovas, Gyoko-dori's ginkgos, the Naka-dori rows).
// Parks: groves on a slow noise field with the lawns left open, rows along the paths. Woods: dense.
// Grounds (GROUNDS below: Meiji Jingu, the Imperial Palace, shrine groves): every wood, park and big garden
// in them is planted as dark evergreen forest, and the ground no polygon claims is filled with it too,
// leaving clearings around the halls. The Kokyo Gaien is lawn with scattered black pines; Sumida Park has
// rows of cherries along the river. Cemeteries are half wooded. Between low houses a garden tree here and
// there, never at the kerb.

// Grounds that are woods even where OSM maps no wood: [lat, lon] outlines or [lat, lon, radius m] circles.
//   fill: the kind planted there   clearing: m kept open around buildings of more than `hall` m²
//   share: the part of the open ground planted (1 = all of it)
export const GROUNDS = [
  // the shrine precinct, from the Yamanote line to Sangubashi, from Harajuku to its north gate; its
  // south-west edge runs along Yoyogi Park
  { name: 'Meiji Jingu', fill: 'forest', clearing: 22, hall: 400, share: 1, ring: [
    [35.6801, 139.69525], [35.6801, 139.70233], [35.67848, 139.7036], [35.67468, 139.70371], [35.67034, 139.70293],
    [35.66939, 139.70205], [35.6698, 139.70056], [35.67179, 139.69879], [35.67378, 139.69735], [35.67486, 139.69525]] },
  // inside the inner moats: Fukiage, the palace, the East Gardens (not the Kokyo Gaien outside them)
  { name: 'Imperial Palace', fill: 'forest', clearing: 22, hall: 400, share: 1, ring: [
    [35.68929, 139.7440], [35.69018, 139.75334], [35.69038, 139.75626], [35.68968, 139.76064], [35.6861, 139.76112],
    [35.68332, 139.76064], [35.68332, 139.75626], [35.68093, 139.75553], [35.67934, 139.7548], [35.67814, 139.75285],
    [35.67814, 139.7440]] },
  // shrine and temple groves
  { name: 'Togo Shrine', fill: 'forest', clearing: 6, hall: 60, share: 0.85, circle: [35.6705, 139.7063, 70] },
  { name: 'Shibuya Hikawa Shrine', fill: 'forest', clearing: 6, hall: 60, share: 0.85, circle: [35.6538, 139.7106, 70] },
  { name: 'Konno Hachimangu', fill: 'forest', clearing: 5, hall: 60, share: 0.7, circle: [35.6573, 139.7065, 35] },
  { name: 'Hanazono Shrine', fill: 'forest', clearing: 6, hall: 60, share: 0.6, circle: [35.6932, 139.7052, 45] },
  { name: 'Atago Shrine', fill: 'forest', clearing: 6, hall: 60, share: 0.9, circle: [35.6650, 139.7487, 90] },
  { name: 'Akasaka Hikawa Shrine', fill: 'forest', clearing: 6, hall: 60, share: 0.85, circle: [35.6697, 139.7366, 70] },
  { name: 'Zojoji', fill: 'wood', clearing: 12, hall: 150, share: 0.35, circle: [35.6575, 139.7484, 110] },
  { name: 'Sensoji', fill: 'wood', clearing: 12, hall: 150, share: 0.3, circle: [35.7148, 139.7967, 120] },
];
// Parks known by name (their OSM name or name:en)
const GAIEN = /皇居外苑|Kokyo Gaien/i;
const SUMIDA = /^(隅田公園|Sumida Park)$/im; // (name and name:en are kept one per line)

// Streets with their own planting, by name. size: the trees' scale (one size along the road, a little
// variation), spacing (m), share: the part of the sites planted.
const AVENUES = [
  { name: /^表参道$/, kind: 'zelkova', size: [1.5, 1.68], spacing: 11, share: 0.98 },
  { name: /^行幸通り$/, kind: 'ginkgo', size: [1.04, 1.12], spacing: 8, share: 1 },
  { name: /仲通り$/, kind: 'zelkova', size: [0.92, 1.02], spacing: 9, share: 0.97 },
  { name: /^(青山通り|外苑西通り|外苑東通り|御堂筋|昭和通り)$/, kind: 'ginkgo', size: [1.0, 1.12], spacing: 9, share: 0.92 },
  // Avenues known by place, where the street's OSM name runs on far beyond them: `at` is a [south, west,
  // north, east] box, and only the stretches of the street inside it count (needs the projection).
  // Jingu Gaien's ginkgo avenue: the stretch of route 414 (四谷角筈線) from Aoyama-dori to the picture gallery
  { name: /^四谷角筈線$/, at: [35.6736, 139.7172, 35.6785, 139.7196], kind: 'ginkgo', size: [1.5, 1.72], spacing: 8.5, share: 1 },
];
// the `at` boxes above in metres, set by generate() from its projection (none without one)
let avenueBoxes = [];
const MAJOR = { spacing: 9.5, share: 0.88, bare: 0.12, size: [0.98, 1.16] }; // trunk, primary, secondary
const MINOR = { spacing: 10, share: 0.55, bare: 0.5, size: [0.9, 1.08] }; // named tertiary roads 11 m or wider
// the usual street trees of a main road, picked by its name
const STREET_KINDS = [['ginkgo', 0.45], ['zelkova', 0.33], ['plane', 0.22]];

const TREE_SIZES = {
  street: [1.0, 1.16],
  woodland: [1.16, 1.60],
  grove: [1.32, 1.78],
  lawn: [1.05, 1.52],
  'path row': [0.84, 1.24],
  plaza: [0.62, 0.96],
  garden: [0.66, 1.04],
  waterfront: [0.78, 1.19],
  cemetery: [0.9, 1.3],
  cherry: [0.98, 1.16],
  pine: [0.86, 1.14],
  yard: [0.66, 0.92],
};
const DEFAULT_KIND = {
  street: 'plane', woodland: 'wood', grove: 'forest', lawn: 'park', 'path row': 'park', plaza: 'park',
  garden: 'park', waterfront: 'park', cemetery: 'park', cherry: 'cherry', pine: 'pine', yard: 'park',
};

const textSeed = (text) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
};

function streetRule(r) {
  if (r.k !== 0 || isRaised(r) || r.c == null || r.c > 2) return null;
  const name = r.n ?? '';
  const mid = r.p.length >= 4 ? [(r.p[0] + r.p[r.p.length - 2]) / 2, (r.p[1] + r.p[r.p.length - 1]) / 2] : null;
  const named = AVENUES.findIndex((a, i) => a.name.test(name) && (!a.at || (mid && avenueBoxes[i] &&
    mid[0] >= avenueBoxes[i].x0 && mid[0] <= avenueBoxes[i].x1 && mid[1] >= avenueBoxes[i].z0 && mid[1] <= avenueBoxes[i].z1)));
  if (named >= 0) return 'avenue ' + named;
  if (r.c <= 1) return r.w >= 9 ? 'major' : null; // not the ramps and links
  return name && r.w >= 11 ? 'minor' : null;
}

function makeRoadNetwork(roads) {
  const index = new Grid(16);
  const raised = new Grid(24);
  const nodes = new Map();
  const streetSegments = [];
  const paths = [];
  const mitres = new Grid(22);
  const node = (x, z) => {
    const key = pointKey(x, z);
    let n = nodes.get(key);
    if (!n) nodes.set(key, (n = []));
    return n;
  };

  for (const r of roads) {
    const kind = streetRule(r);
    const up = isRaised(r);
    const segments = [];
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      const s = segment(r.p[i], r.p[i + 1], r.p[i + 2], r.p[i + 3]);
      if (s.length === 0) continue;
      const half = r.w / 2;
      let setback = 0.4;
      if (r.k === 2) setback = 1.75;
      else if (up) setback = 1.25;
      else if (r.k === 0) setback = r.c === 3 ? 1.8 : 0.65;
      const junction = r.k === 0 && r.c !== 3 && !up;
      const reach = half + (junction ? 3.4 : setback);
      const x0 = Math.min(s.x, s.bx) - reach, x1 = Math.max(s.x, s.bx) + reach;
      const z0 = Math.min(s.z, s.bz) - reach, z1 = Math.max(s.z, s.bz) + reach;
      Object.assign(s, { r, kind, half, flow: 1, junction, x0, z0, x1, z1, clearance: square(half + setback) });
      index.insert(s, x0, z0, x1, z1);
      // a crown beside a viaduct must not grow through its deck
      if (up) indexSegment(raised, s, half + 6);
      segments.push(s);
      if (r.k === 0 && r.c !== 3 && !up) {
        s.a = node(s.x, s.z);
        s.b = node(s.bx, s.bz);
        s.a.push(s);
        s.b.push(s);
      }
      if (kind) streetSegments.push(s);
    }
    if (r.k === 1 && !up && segments.length) paths.push({ r, segments });
    // Extra coverage where the rendered road ribbon extends outside the round centreline buffer.
    for (let i = 1; i < segments.length; i++) {
      const a = segments[i - 1], b = segments[i];
      const dot = a.ux * b.ux + a.uz * b.uz;
      if (dot > 0.995 || dot < -0.999999) continue;
      const norm = Math.hypot(a.ux + b.ux, a.uz + b.uz);
      const tx = (a.ux + b.ux) / norm, tz = (a.uz + b.uz) / norm;
      const width = b.half * Math.min(2.2, 1 / Math.max(tx * b.ux + tz * b.uz, 0.4));
      const turn = Math.sign(a.ux * b.uz - a.uz * b.ux);
      const p = [
        b.x + turn * a.uz * b.half, b.z - turn * a.ux * b.half,
        b.x + turn * tz * width, b.z - turn * tx * width,
        b.x + turn * b.uz * b.half, b.z - turn * b.ux * b.half,
      ];
      indexPolygon(mitres, { p, ...boundsOf(p), border: edges(p) }, 0.45);
    }
  }

  const continuation = (s, end) => {
    const n = end ? s.b : s.a;
    if (n.length !== 2) return null;
    const other = n[0] === s ? n[1] : n[0];
    if (!other.kind || s.r.n !== other.r.n || s.kind !== other.kind) return null;
    const direction = (other.a === n) === end ? 1 : -1;
    return direction * (s.ux * other.ux + s.uz * other.uz) >= 0.6 ? other : null;
  };

  // Continue through shape vertices and OSM way splits. A branching road starts a new block.
  const visited = new Set();
  const blocks = [];
  const trace = (first, forward) => {
    const run = [];
    let s = first;
    while (s && !visited.has(s)) {
      visited.add(s);
      run.push(forward ? s : { ...s, ...segment(s.bx, s.bz, s.x, s.z), flow: -1 });
      const next = continuation(s, forward);
      forward = next?.a === (forward ? s.b : s.a);
      s = next;
    }
    blocks.push(run);
  };
  for (const s of streetSegments) {
    if (visited.has(s)) continue;
    if (!continuation(s, false)) trace(s, true);
    else if (!continuation(s, true)) trace(s, false);
  }
  for (const s of streetSegments) if (!visited.has(s)) trace(s, true);
  return { index, raised, mitres, blocks, paths };
}

function lineSampler(segments) {
  const length = segments.reduce((sum, s) => sum + s.length, 0);
  let i = 0, start = 0;
  return {
    length,
    at(distance) {
      while (i + 1 < segments.length && distance > start + segments[i].length) start += segments[i++].length;
      return { s: segments[i], t: clamp(distance - start, 0, segments[i].length) };
    },
  };
}

function makeAreaExclusions(polygons) {
  const areas = new Grid(28);
  const borders = new Grid(28);
  for (const a of polygons) {
    if (a.k !== 'water' && a.k !== 'pitch' && a.k !== 'play') continue;
    indexPolygon(areas, a);
    const setback = a.k === 'water' ? 0.7 : 1.05;
    for (const s of a.border) indexSegment(borders, { ...s, area: a, setback }, setback);
  }
  const cache = new Map();
  return (x, z) => {
    const key = areas.key(x, z);
    let cell = cache.get(key);
    if (!cell) {
      // With no edge in this cell, one containment test classifies the entire cell.
      // River polygons span thousands of metres, so most candidates need no ray test.
      const edges = borders.cells.get(key) ?? [];
      const boundaryAreas = new Set(edges.map((s) => s.area));
      const partial = [];
      let full = false;
      for (const a of areas.cells.get(key) ?? []) {
        if (boundaryAreas.has(a)) partial.push(a);
        else if (inPolygon(x, z, a)) { full = true; break; }
      }
      cell = { full, partial, edges };
      cache.set(key, cell);
    }
    return cell.full || cell.partial.some((a) => inPolygon(x, z, a)) ||
      cell.edges.some((s) => segmentDistanceSq(x, z, s) <= square(s.setback));
  };
}

const prepared = (a) => ({
  ...a, ...boundsOf(a.p), area: polygonArea(a.p) - (a.o ?? []).reduce((sum, p) => sum + polygonArea(p), 0),
  border: [a.p, ...(a.o ?? [])].flatMap(edges),
});

function groundsIn(project, bounds) {
  if (!project) return [];
  const out = [];
  for (const g of GROUNDS) {
    let p;
    if (g.circle) {
      const [cx, cz] = project(g.circle[0], g.circle[1]), r = g.circle[2];
      p = [];
      for (let k = 0; k < 20; k++) p.push(cx + r * Math.cos(k * Math.PI / 10), cz + r * Math.sin(k * Math.PI / 10));
    } else p = g.ring.flatMap(([lat, lon]) => project(lat, lon));
    const a = prepared({ k: 'ground', p });
    if (a.x1 < bounds.x0 || a.x0 > bounds.x1 || a.z1 < bounds.z0 || a.z0 > bounds.z1) continue;
    out.push({ ...a, ...g });
  }
  return out;
}

function newSite(city, mapped, extra, grounds) {
  const buildings = new Grid(32);
  const halls = new Grid(40);
  const clearing = Math.max(0, ...grounds.map((g) => g.clearing));
  for (const b of city.buildings) {
    const rec = { ...b, ...boundsOf(b.p), border: [b.p, ...(b.o ?? [])].flatMap(edges) };
    rec.area = polygonArea(b.p);
    indexPolygon(buildings, rec, 4.6);
    if (clearing) indexPolygon(halls, rec, clearing);
  }
  const areas = new Grid(42);
  const shore = new Grid(42);
  const shoreSegments = [];
  const polygons = city.areas.map(prepared);
  for (const a of polygons) {
    indexPolygon(areas, a);
    if (a.k === 'water' && a.area > 250000) {
      for (const s of a.border) {
        indexSegment(shore, s, 62);
        shoreSegments.push(s);
      }
    }
  }
  const named = extra.filter((e) => e.k === 'named').map(prepared);
  const cemeteries = extra.filter((e) => e.k === 'cemetery').map(prepared);
  const trees = new Grid(8);
  for (let i = 0; i + 2 < mapped.length; i += 3) {
    const [x, z, size] = [mapped[i], mapped[i + 1], mapped[i + 2]];
    trees.insert({ x, z, size, kind: 'mapped' }, x - 7.5, z - 7.5, x + 7.5, z + 7.5);
  }
  const inNamed = (x, z, pattern) => named.some((a) => pattern.test(a.name) && inPolygon(x, z, a));
  return { buildings, halls, areas, shore, shoreSegments, polygons, trees, named, cemeteries, grounds, inNamed,
    groundAt: (x, z) => grounds.find((g) => inPolygon(x, z, g)) ?? null,
    excludedArea: makeAreaExclusions(polygons), roads: makeRoadNetwork(city.roads) };
}

function roadBlocked(x, z, roads, owner) {
  for (const s of roads.index.at(x, z)) {
    if (x < s.x0 || x > s.x1 || z < s.z0 || z > s.z1) continue;
    const junction = s.junction && owner && s.r !== owner.r &&
      Math.abs(owner.ux * s.ux + owner.uz * s.uz) < 0.86;
    if (segmentDistanceSq(x, z, s) <= (junction ? square(s.half + 3.4) : s.clearance)) return true;
  }
  return roads.mitres.at(x, z).some((m) => inPolygon(x, z, m) || nearEdges(x, z, m.border, 0.4));
}

const distanceTo = (x, z, point) => point ? Math.hypot(x - point.x, z - point.z) : Infinity;

// Kerb rows along the main roads: one kind of tree and one size along a road, evenly spaced, the same
// distance from the kerb.
function plantStreets(site, put, seed, boost) {
  for (const block of site.roads.blocks) {
    const first = block[0];
    const rule = first.kind.startsWith('avenue') ? AVENUES[+first.kind.split(' ')[1]] : first.kind === 'major' ? MAJOR : MINOR;
    const sample = lineSampler(block);
    const endGap = 8;
    if (sample.length < 2 * endGap + 2) continue;
    const mid = sample.at(sample.length / 2);
    const mx = mid.s.x + mid.t * mid.s.ux, mz = mid.s.z + mid.t * mid.s.uz;
    const bx = Math.round(mx * 2), bz = Math.round(mz * 2);
    if (random(seed, bx, bz, 1) < (rule.bare ?? 0)) continue;
    const road = textSeed(first.r.n ?? `${bx},${bz}`);
    let kind = rule.kind;
    if (!kind) {
      let pick = random(seed, road, 0, 2);
      kind = STREET_KINDS.find(([, w]) => (pick -= w) < 0)?.[0] ?? STREET_KINDS[0][0];
    }
    const [lo, hi] = rule.size;
    const size = lo + (hi - lo) * random(seed, road, 0, 5);
    const spacing = Math.max(6.4, rule.spacing / boost);
    for (const side of [-1, 1]) {
      const line = lineSampler(block);
      let slot = 0;
      const phase = random(seed, bx, bz, 3 + side);
      for (let d = endGap + spacing * phase * 0.6; d < line.length - endGap; slot++) {
        const { s, t } = line.at(d);
        d += spacing * (0.97 + 0.06 * random(seed, bx + slot, bz, side + 11));
        if (random(seed, bx + slot, bz, side + 15) > rule.share) continue;
        const x = s.x + s.ux * t, z = s.z + s.uz * t;
        // Shift a missed site a little along the kerb when a crossing or a driveway takes its spot; keep the
        // line itself straight.
        for (const shift of [0, 1.4, -1.4]) {
          if (t + shift < 0 || t + shift > s.length) continue;
          const planted = [1.5, 1.1, 2.1].some((offset) => {
            const gap = side * (s.half + offset);
            return put(x + s.ux * shift - s.uz * gap, z + s.uz * shift + s.ux * gap, 'street', s,
              { kind, size: [size * 0.97, size * 1.03] });
          });
          if (planted) break;
        }
      }
    }
  }
}

function plantPaths(site, put, seed, boost) {
  for (const { r, segments } of site.roads.paths) {
    const lineLength = segments.reduce((sum, s) => sum + s.length, 0);
    if (lineLength < 23) continue;
    const { x, z } = segments[0];
    const u = Math.round(x), v = Math.round(z);
    const choice = random(seed, u, v, 75);
    if (choice < 0.30 && r.w < 3) continue;
    for (const side of [-1, 1]) {
      const sample = lineSampler(segments);
      const phase = random(seed, u, v, 77 + side);
      const step = Math.max(7.3, (r.w >= 3 ? 10.8 : 12.6) / boost);
      let slot = 0;
      for (let t = 4 + step * phase; t < lineLength - 4; slot++) {
        const { s, t: d } = sample.at(t);
        t += step * (0.87 + 0.26 * random(seed, u + slot, v, 80 + side));
        const offset = (s.half + 2.0) * side;
        const x = s.x + s.ux * d - s.uz * offset, z = s.z + s.uz * d + s.ux * offset;
        const at = site.areas.at(x, z);
        if (site.inNamed(x, z, GAIEN)) continue;
        const shore = nearEdges(x, z, site.shore.at(x, z), 62);
        const greens = at.filter((a) => ['grass', 'wood', 'park', 'garden', 'pier'].includes(a.k) && inPolygon(x, z, a));
        if (greens.some((a) => a.k === 'grass') && !shore) continue;
        if (greens.some((a) => a.k === 'wood') && (r.w < 3 || choice < 0.78)) continue;
        if (!greens.some((a) => a.k === 'park' || a.k === 'garden' || (shore && a.k === 'pier'))) continue;
        const rowThreshold = r.w >= 3 ? 0.25 : side === 1 ? 0.48 : 0.66;
        const ground = site.groundAt(x, z);
        if (shore || choice > rowThreshold) put(x, z, shore ? 'waterfront' : 'path row', s, ground ? { kind: ground.fill } : {});
      }
    }
  }
}

// Sumida Park: two rows of cherries along the river wall.
function plantCherryRows(site, put, seed, boost) {
  const parks = site.named.filter((a) => SUMIDA.test(a.name));
  if (!parks.length) return;
  const step = Math.max(6, 7.5 / boost);
  for (const s of site.shoreSegments) {
    if (s.length < 10) continue;
    const near = parks.filter((a) => Math.max(s.x, s.bx) > a.x0 - 20 && Math.min(s.x, s.bx) < a.x1 + 20 &&
      Math.max(s.z, s.bz) > a.z0 - 20 && Math.min(s.z, s.bz) < a.z1 + 20);
    if (!near.length) continue;
    const sx = Math.round(s.x), sz = Math.round(s.z);
    for (let t = step * random(seed, sx, sz, 130); t < s.length; t += step) {
      for (const [row, offset] of [[0, 7], [1, 13.5]]) {
        const d = t + row * step / 2;
        if (d > s.length) continue;
        for (const side of [-1, 1]) {
          const x = s.x + s.ux * d - s.uz * offset * side, z = s.z + s.uz * d + s.ux * offset * side;
          if (near.some((a) => inPolygon(x, z, a))) put(x, z, 'cherry');
        }
      }
    }
  }
}

function noise(seed, x, z, scale, salt) {
  const ix = Math.floor(x / scale), iz = Math.floor(z / scale);
  const tx = x / scale - ix, tz = z / scale - iz;
  const u = tx * tx * (3 - 2 * tx), v = tz * tz * (3 - 2 * tz);
  const a = random(seed, ix, iz, salt) * (1 - u) + random(seed, ix + 1, iz, salt) * u;
  const b = random(seed, ix, iz + 1, salt) * (1 - u) + random(seed, ix + 1, iz + 1, salt) * u;
  return a * (1 - v) + b * v;
}

function sampleArea(a, bounds, step, seed, salt, visit) {
  const i0 = Math.floor(Math.max(a.x0, bounds.x0) / step), i1 = Math.floor(Math.min(a.x1, bounds.x1) / step);
  const j0 = Math.floor(Math.max(a.z0, bounds.z0) / step), j1 = Math.floor(Math.min(a.z1, bounds.z1) / step);
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const x = (i + random(seed, i, j, salt)) * step;
      const z = (j + random(seed, i, j, salt + 1)) * step;
      if (inPolygon(x, z, a)) visit(x, z, random(seed, i, j, salt + 2));
    }
  }
}

const OPEN = new Set(['grass', 'garden', 'plaza', 'pitch', 'play', 'water', 'pier']);

function plantGreens(site, bounds, put, seed, boost) {
  const polygons = site.polygons;
  const inside = (x, z, k, not) => site.areas.at(x, z).some((p) => p !== not && k(p.k, p) && inPolygon(x, z, p));
  // A world-aligned jittered sample shares the same sites across overlapping OSM polygons.
  for (const a of polygons) {
    const bigGarden = a.k === 'garden' && a.area >= 20000;
    if (a.k !== 'wood' && a.k !== 'park' && !bigGarden) continue;
    const explicit = a.k === 'wood';
    sampleArea(a, bounds, Math.max(3.4, (explicit || bigGarden ? 4.35 : 5.15) / boost), seed, explicit ? 90 : 94, (x, z, pick) => {
      const ground = site.groundAt(x, z);
      if (bigGarden && !ground) return; // an ordinary big garden is planted as a garden below
      // the open parts inside: lawns, squares, small gardens (a big garden around a wood is wooded too)
      if (inside(x, z, (k, p) => k === 'grass' || k === 'plaza' || (k === 'garden' && p.area < 20000) ||
        (!explicit && k === 'wood'), a)) return;
      if (site.inNamed(x, z, GAIEN)) return; // gravel and lawn: the pines go on the lawns (below)
      const shore = nearEdges(x, z, site.shore.at(x, z), 62);
      const canopy = 0.75 * noise(seed, x, z, 57, 98) + 0.25 * noise(seed, x, z, 22, 99);
      const options = ground ? { kind: ground.fill } : {};
      if (ground && (explicit || bigGarden || canopy > 0.36)) {
        put(x, z, 'grove', null, options);
        return;
      }
      const cutoff = a.area > 40000 && !shore ? 0.55 : 0.60;
      if (explicit || (canopy > cutoff && pick < clamp((canopy - cutoff) * 5.5, 0, 0.95))) {
        put(x, z, shore ? 'waterfront' : 'woodland', null, options);
      } else if (canopy > cutoff - 0.10 && pick < (shore ? 0.06 : 0.028)) {
        put(x, z, shore ? 'waterfront' : 'lawn', null, options);
      }
    });
  }
  // Cemeteries: half wooded, in clumps.
  for (const a of site.cemeteries) {
    sampleArea(a, bounds, Math.max(4, 6 / boost), seed, 140, (x, z, pick) => {
      if (inside(x, z, (k) => k !== 'grass')) return;
      const canopy = 0.7 * noise(seed, x, z, 40, 141) + 0.3 * noise(seed, x, z, 15, 142);
      if (canopy > 0.47 && pick < clamp((canopy - 0.47) * 4, 0, 0.9)) put(x, z, 'cemetery');
    });
  }
  for (const a of polygons) {
    if (a.k === 'grass' && a.area >= 400) {
      sampleArea(a, bounds, Math.max(10, 21 / boost), seed, 102, (x, z, pick) => {
        if (site.cemeteries.some((c) => inPolygon(x, z, c))) return;
        if (site.inNamed(x, z, GAIEN)) {
          // black pines dotted over the lawns
          if (pick < 0.6 && !nearEdges(x, z, a.border, 3)) put(x, z, 'pine');
          if (pick > 0.93) put(x + 5, z + 3, 'pine');
          return;
        }
        if (pick < 0.76 && nearEdges(x, z, a.border, a.area > 2400 ? 8 : 4)) put(x, z, 'lawn');
        else if (a.area > 3000 && pick < 0.035) put(x, z, 'lawn');
      });
    } else if (a.k === 'garden' && a.area >= 16 && a.area < 20000) {
      const step = Math.max(4.8, 8.5 / boost);
      sampleArea(a, bounds, step, seed, 106, (x, z, pick) => {
        if (site.groundAt(x, z)) return; // in the shrine and palace grounds, the gardens are the open parts
        if (pick < 0.78 && !nearEdges(x, z, a.border, 0.85)) put(x, z, 'garden');
      });
      if (a.area < 100) {
        const x = (a.x0 + a.x1) / 2, z = (a.z0 + a.z1) / 2;
        if (random(seed, Math.round(x), Math.round(z), 110) < 0.70 &&
          inPolygon(x, z, a) && !nearEdges(x, z, a.border, 1.1)) put(x, z, 'garden');
      }
    } else if (a.k === 'garden' && a.area >= 20000) {
      // an ordinary big garden (outside the grounds): trees here and there
      sampleArea(a, bounds, Math.max(4.8, 8.5 / boost), seed, 106, (x, z, pick) => {
        if (site.groundAt(x, z) || inside(x, z, (k) => k !== 'park' && k !== 'garden', a)) return;
        if (pick < 0.5 && !nearEdges(x, z, a.border, 0.85)) put(x, z, 'garden');
      });
    }
  }
}

// The open ground of the shrine and palace grounds that no OSM polygon claims: forest, with clearings
// around the halls.
function plantGrounds(site, bounds, put, seed, boost) {
  for (const g of site.grounds) {
    sampleArea(g, bounds, Math.max(3.4, 4.5 / boost), seed, 150, (x, z, pick) => {
      if (pick > g.share) return;
      if (site.areas.at(x, z).some((p) => inPolygon(x, z, p))) return;
      for (const b of site.halls.at(x, z)) {
        if (b.area < g.hall) continue;
        if (x < b.x0 - g.clearing || x > b.x1 + g.clearing || z < b.z0 - g.clearing || z > b.z1 + g.clearing) continue;
        if (inPolygon(x, z, b) || nearEdges(x, z, b.border, g.clearing)) return;
      }
      put(x, z, g.fill === 'forest' ? 'grove' : 'woodland', null, { kind: g.fill });
    });
  }
}

// Garden trees between low houses: not along the streets, now and then in a yard wide enough for one.
function plantYards(site, bounds, put, seed, boost) {
  const step = Math.max(10, 17 / boost);
  const all = { ...bounds, p: [bounds.x0, bounds.z0, bounds.x1, bounds.z0, bounds.x1, bounds.z1, bounds.x0, bounds.z1] };
  sampleArea(all, bounds, step, seed, 160, (x, z, pick) => {
    if (pick > 0.3) return;
    if (site.areas.at(x, z).some((p) => inPolygon(x, z, p)) || site.groundAt(x, z)) return;
    // well back from any street
    for (const s of site.roads.index.at(x, z)) {
      if (s.r.k === 0 && segmentDistanceSq(x, z, s) < square(s.half + 3.5)) return;
    }
    // beside a low building (a house or a small block), not out in an open lot
    let near = Infinity, tall = false;
    for (const b of site.buildings.at(x, z)) {
      for (const e of b.border) {
        const d = segmentDistanceSq(x, z, e);
        if (d < near) { near = d; tall = b.h > 16; }
      }
    }
    if (near > 36 || tall) return;
    put(x, z, 'yard');
  });
}

function plantPlazas(site, put, seed, boost) {
  for (const a of site.polygons) {
    if (a.k !== 'plaza' || a.area < 75) continue;
    const box = rotatedBox(a.p);
    if (!box || Math.min(box.u1 - box.u0, box.v1 - box.v0) < 5.4) continue;
    const { u0, u1, v0, v1, ux, uz } = box;
    const cx = (a.x0 + a.x1) / 2, cz = (a.z0 + a.z1) / 2;
    if (site.groundAt(cx, cz)) continue; // the gravel courts of the shrine and the palace stay bare
    // Tokyo's paved squares are mostly bare: a third of them get a few trees round the edge
    if (random(seed, Math.round(cx), Math.round(cz), 114) < 0.66) continue;
    const step = Math.max(8, 12.8 / boost);
    const nu = Math.max(1, Math.floor((u1 - u0 - 4) / step) + 1);
    const nv = Math.max(1, Math.floor((v1 - v0 - 4) / step) + 1);
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        if (nu >= 3 && nv >= 3 && i > 0 && i < nu - 1 && j > 0 && j < nv - 1) continue;
        const u = (u0 + u1) / 2 + (i - (nu - 1) / 2) * step;
        const v = (v0 + v1) / 2 + (j - (nv - 1) / 2) * step;
        const x = ux * u - uz * v, z = uz * u + ux * v;
        if (inPolygon(x, z, a) && !nearEdges(x, z, a.border, 2.5) &&
          !site.areas.at(x, z).some((p) => ['grass', 'wood', 'garden'].includes(p.k) && inPolygon(x, z, p))) {
          put(x, z, 'plaza');
        }
      }
    }
  }
}

function rotatedBox(p) {
  let best;
  for (const s of edges(p)) {
    if (s.length < 0.5) continue;
    let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      const u = p[i] * s.ux + p[i + 1] * s.uz;
      const v = p[i + 1] * s.ux - p[i] * s.uz;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u);
      v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { u0, v0, u1, v1, ux: s.ux, uz: s.uz, area };
  }
  return best;
}

function thin(trees, count, seed) {
  if (count >= trees.length) return trees;
  const groups = new Map();
  for (const t of trees) {
    const key = `${Math.floor(t.x / 170)},${Math.floor(t.z / 170)},${t.type}`;
    let group = groups.get(key);
    if (!group) groups.set(key, (group = []));
    group.push(t);
  }
  // Proportional sampling in each neighbourhood and planting type, with a shared rounding
  // remainder. Picking within groups by seeded rank avoids truncating any one row or district.
  const selected = [];
  const phase = random(seed, 0, 0, 120);
  let seen = 0;
  let allocated = 0;
  const score = (t) => random(seed, Math.round(t.x * 10), Math.round(t.z * 10), 121);
  for (const group of groups.values()) {
    seen += group.length;
    const quota = Math.floor(seen * count / trees.length + phase);
    const take = quota - allocated;
    allocated = quota;
    if (take > 0) {
      group.sort((a, b) => score(a) - score(b));
      for (let i = 0; i < take; i++) selected.push(group[i]);
    }
  }
  return selected;
}

function generate(city, mapped, { seed = 1, density = 1, max = 90000, extra = [], project = null } = {}) {
  if (!(density > 0) || !(max >= 1)) return [];
  const { bounds } = city.meta;
  avenueBoxes = AVENUES.map((a) => {
    if (!a.at || !project) return null;
    const [x0, z1] = project(a.at[0], a.at[1]), [x1, z0] = project(a.at[2], a.at[3]);
    return { x0, x1, z0, z1 };
  });
  const site = newSite(city, mapped, extra, groundsIn(project, bounds));
  const planted = [];
  const boost = Math.sqrt(Math.max(1, density));
  // type: the planting rule (TREE_SIZES); owner: the street segment a kerb tree belongs to;
  // options: kind (tree-kinds.js; else the type's own), size: [lo, hi] instead of the type's.
  const put = (x, z, type, owner = null, options = {}) => {
    x = round(x, 10); z = round(z, 10);
    if (x < bounds.x0 || x > bounds.x1 || z < bounds.z0 || z > bounds.z1) return false;
    if (site.excludedArea(x, z)) return false;
    if (roadBlocked(x, z, site.roads, owner)) return false;
    const [lo, hi] = options.size ?? TREE_SIZES[type];
    let size = lo + (hi - lo) * random(seed, Math.round(10 * x), Math.round(10 * z), 125);
    // Crown radius per unit of size kept clear of walls and viaduct decks. Street trees may brush the
    // facades (their crowns are narrow at the bottom and are pruned back in the city).
    const crown = type === 'street' ? 1.9 : 2.7;
    const least = type === 'street' ? Math.max(0.6, lo * 0.62) : Math.max(0.60, lo - 0.13);
    for (const b of site.buildings.at(x, z)) {
      if (inPolygon(x, z, b)) return false;
      for (const s of b.border) {
        const gap = segmentDistanceSq(x, z, s);
        if (gap < square(crown * size + 0.25)) size = (Math.sqrt(gap) - 0.25) / crown;
      }
    }
    for (const s of site.roads.raised.at(x, z)) {
      const gap = Math.sqrt(segmentDistanceSq(x, z, s)) - s.half;
      if (gap < crown * size) size = gap / crown;
    }
    if (size < least) return false;
    size = Math.floor(size * 100) / 100;
    for (const t of site.trees.at(x, z)) {
      const distance = Math.max(3.25, 1.85 * (size + t.size));
      if (square(x - t.x) + square(z - t.z) < square(distance)) return false;
    }
    const t = { x, z, size, type, kind: KIND[options.kind ?? DEFAULT_KIND[type]] ?? 0 };
    planted.push(t);
    site.trees.insert(t, x - 7.5, z - 7.5, x + 7.5, z + 7.5);
    return true;
  };

  plantStreets(site, put, seed, boost);
  plantCherryRows(site, put, seed, boost);
  plantPaths(site, put, seed, boost);
  plantGreens(site, bounds, put, seed, boost);
  plantGrounds(site, bounds, put, seed, boost);
  plantPlazas(site, put, seed, boost);
  plantYards(site, bounds, put, seed, boost);
  const count = Math.min(Math.floor(max), Math.round(planted.length * Math.min(1, density)));
  return thin(planted, count, seed);
}

// Plants the district. city: { buildings, roads, areas, meta: { bounds } } as city.json has them;
// mapped: the trees OSM maps (flat x, z, size), which planted trees keep clear of.
// options: seed; density (1 = as designed); max (cap on trees added);
//   extra: OSM polygons the city file does not keep apart, [{ k: 'cemetery' | 'named', name, p: [x, z, ...], o }]
//   project: (lat, lon) => [x, z] for the hand-listed GROUNDS (without it they are left out)
// Returns the added trees as flat x, z, size triples, their kinds (index into src/tree-kinds.js) and how
// many each planting rule added.
export function plantCity(city, mapped, options = {}) {
  const trees = generate(city, mapped, options);
  const counts = {};
  for (const t of trees) counts[t.type] = (counts[t.type] ?? 0) + 1;
  return { trees: trees.flatMap(({ x, z, size }) => [x, z, size]), kinds: trees.map((t) => t.kind), counts };
}

// The same, only the flat x, z, size triples.
export function plantTrees(city, mapped, options = {}) {
  return plantCity(city, mapped, options).trees;
}
