import * as THREE from 'three';
import { flatMaterial } from './shaders.js';
import { pauses, whole } from './steps.js';

const QUEENSBORO = 'Queensboro Bridge';
const SLAB_UNDERSIDE = 0.15 - 0.9; // addRibbon's raised offset minus addDeck's slab thickness
const PIER_SPACING = 32;
const MERGE_DISTANCE = 13;
const CELL = 48;
const EPS = 1e-6;
const mix = (a, b, t) => a + (b - a) * t;

class Grid {
  cells = new Map();

  add(item, x0, z0, x1 = x0, z1 = z0) {
    this.visit(x0, z0, x1, z1, (key) => {
      if (!this.cells.has(key)) this.cells.set(key, []);
      this.cells.get(key).push(item);
    });
  }

  near(x, z, radius) {
    const items = new Set();
    this.visit(x - radius, z - radius, x + radius, z + radius, (key) => {
      for (const item of this.cells.get(key) ?? []) items.add(item);
    });
    return items;
  }

  visit(x0, z0, x1, z1, visitCell) {
    for (let z = Math.floor(z0 / CELL); z <= Math.floor(z1 / CELL); z++) {
      for (let x = Math.floor(x0 / CELL); x <= Math.floor(x1 / CELL); x++) {
        visitCell(x + 65536 * z);
      }
    }
  }
}

function segments(road) {
  const edges = [];
  for (let i = 0; i + 3 < road.p.length; i += 2) {
    const x = road.p[i], z = road.p[i + 1], ex = road.p[i + 2], ez = road.p[i + 3];
    const y = road.y?.[i / 2] ?? 0, ey = road.y?.[i / 2 + 1] ?? 0;
    const length = Math.hypot(ex - x, ez - z);
    if (length > EPS) edges.push({ x, z, y, ex, ez, ey, length, w: road.w, road });
  }
  return edges;
}

function orientedEdge(edge, forward, s) {
  const { x, z, y, ex, ez, ey, length } = edge;
  const points = forward ? { x, z, y, ex, ez, ey } : { x: ex, z: ez, y: ey, ex: x, ez: z, ey: y };
  const direction = forward ? 1 : -1;
  return { ...edge, ...points, s, tx: direction * (ex - x) / length, tz: direction * (ez - z) / length };
}

// Walk through matching way ends so each 32 m rhythm continues across data splits.
function roadPaths(ways) {
  const ends = new Map(), paths = [], used = new Set();
  for (const way of ways) {
    const first = way.edges[0], last = way.edges.at(-1);
    way.keys = [`${first.x},${first.z},${first.y},${way.road.k}`,
      `${last.ex},${last.ez},${last.ey},${way.road.k}`];
    for (const key of way.keys) {
      if (!ends.has(key)) ends.set(key, []);
      ends.get(key).push(way);
    }
  }
  function walk(way, key) {
    const edges = [];
    let length = 0;
    while (way && !used.has(way)) {
      used.add(way);
      const forward = way.keys[0] === key;
      const append = (edge) => {
        edges.push(orientedEdge(edge, forward, length));
        length += edge.length;
      };
      if (forward) {
        for (const e of way.edges) append(e);
      } else {
        for (let i = way.edges.length - 1; i >= 0; i--) append(way.edges[i]);
      }
      key = way.keys[forward ? 1 : 0];
      const next = ends.get(key);
      way = next.length === 2 ? next.find((candidate) => !used.has(candidate)) : null;
    }
    paths.push({ edges, length });
  }
  for (const [key, adjacent] of ends) {
    if (adjacent.length === 2) continue;
    for (const way of adjacent) if (!used.has(way)) walk(way, key);
  }
  for (const way of ways) if (!used.has(way)) walk(way, way.keys[0]);
  return paths;
}

function pointAt(path, s) {
  let lo = 0, hi = path.edges.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (path.edges[mid].s <= s) lo = mid;
    else hi = mid - 1;
  }
  const e = path.edges[lo], t = (s - e.s) / e.length;
  return { x: mix(e.x, e.ex, t), z: mix(e.z, e.ez, t), y: mix(e.y, e.ey, t),
    tx: e.tx, tz: e.tz, w: e.w, road: e.road };
}

function heightRanges(path, y) {
  const runs = [];
  for (const e of path.edges) {
    if (Math.max(e.y, e.ey) <= y) continue;
    const cross = (e.y > y && e.ey > y) ? 0 : e.length * (y - e.y) / (e.ey - e.y);
    const start = e.s + (e.y > y ? 0 : cross);
    const end = e.s + (e.ey > y ? e.length : cross);
    const last = runs.at(-1);
    if (last && Math.abs(last[1] - start) < EPS) last[1] = end;
    else runs.push([start, end]);
  }
  return runs;
}

function indexEdge(grid, e, pad = 0) {
  grid.add(e, Math.min(e.x, e.ex) - pad, Math.min(e.z, e.ez) - pad,
    Math.max(e.x, e.ex) + pad, Math.max(e.z, e.ez) + pad);
}

function clipHeight(e, lo, hi) {
  if (Math.max(e.y, e.ey) < lo || Math.min(e.y, e.ey) > hi) return null;
  if (Math.min(e.y, e.ey) >= lo && Math.max(e.y, e.ey) <= hi) return e;
  const a = (lo - e.y) / (e.ey - e.y), b = (hi - e.y) / (e.ey - e.y);
  const t = Math.max(0, Math.min(a, b)), u = Math.min(1, Math.max(a, b));
  return { ...e, x: mix(e.x, e.ex, t), z: mix(e.z, e.ez, t),
    ex: mix(e.x, e.ex, u), ez: mix(e.z, e.ez, u) };
}

function indexGroundRoad(grid, road) {
  for (const e of segments(road)) {
    const low = clipHeight(e, -Infinity, 0.3);
    if (low) indexEdge(grid, low, road.w / 2 + 0.25);
  }
}

function bounds(ring) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]);
    z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]);
  }
  return { x0, z0, x1, z1 };
}

function insideRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const zi = ring[i + 1], zj = ring[j + 1];
    if ((zi > z) !== (zj > z) && x < ring[i] + (ring[j] - ring[i]) * (z - zi) / (zj - zi)) {
      inside = !inside;
    }
  }
  return inside;
}

function segmentHitsBox(p, halfLength, halfWidth, x, z, ex, ez, pad = 0) {
  const ax = (x - p.x) * p.tx + (z - p.z) * p.tz;
  const az = (z - p.z) * p.tx - (x - p.x) * p.tz;
  const bx = (ex - p.x) * p.tx + (ez - p.z) * p.tz;
  const bz = (ez - p.z) * p.tx - (ex - p.x) * p.tz;
  const l = halfLength + pad, w = halfWidth + pad;
  return Math.min(ax, bx) <= l && Math.max(ax, bx) >= -l &&
    Math.min(az, bz) <= w && Math.max(az, bz) >= -w &&
    Math.abs(ax * bz - az * bx) <= l * Math.abs(bz - az) + w * Math.abs(bx - ax);
}

function waterMap(areas) {
  const polygons = [], edges = new Grid();
  for (const a of areas) {
    if (a.k !== 'water' || a.p.length < 6) continue;
    polygons.push({ ...a, ...bounds(a.p) });
    for (const ring of [a.p, ...(a.o ?? [])]) {
      for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
        indexEdge(edges, { x: ring[j], z: ring[j + 1], ex: ring[i], ez: ring[i + 1] });
      }
    }
  }
  const contains = (x, z) => polygons.some((p) => x >= p.x0 && x <= p.x1 &&
    z >= p.z0 && z <= p.z1 && insideRing(x, z, p.p) && !p.o?.some((hole) => insideRing(x, z, hole)));
  return { edges, contains };
}

function shorelineStations(path, start, water) {
  const cuts = [start, path.length];
  for (const e of path.edges) {
    if (e.s + e.length <= start) continue;
    for (const f of water.edges.near((e.x + e.ex) / 2, (e.z + e.ez) / 2, e.length / 2)) {
      const dx = f.ex - f.x, dz = f.ez - f.z;
      const divisor = e.tx * dz - e.tz * dx;
      if (Math.abs(divisor) < EPS) continue;
      const x = f.x - e.x, z = f.z - e.z;
      const along = (x * dz - z * dx) / divisor;
      const across = (x * e.tz - z * e.tx) / divisor;
      if (along >= 0 && along <= e.length && across >= 0 && across <= 1 &&
          e.s + along > start + EPS && e.s + along < path.length - EPS) cuts.push(e.s + along);
    }
  }
  cuts.sort((a, b) => a - b);
  const breaks = cuts.filter((s, i) => !i || s - cuts[i - 1] > EPS);
  const towers = [];
  let wet;
  for (let i = 1; i < breaks.length; i++) {
    const p = pointAt(path, (breaks[i - 1] + breaks[i]) / 2);
    const next = water.contains(p.x, p.z);
    if (i > 1 && wet !== next) towers.push(breaks[i - 1]);
    wet = next;
  }
  return towers;
}

// Intersect a deck edge with the cross-section at p. Parallel carriageways can
// contribute to the same cap or truss panel, even when their way ends differ.
function deckAt(p, e) {
  const ax = e.x - p.x, az = e.z - p.z, dx = e.ex - e.x, dz = e.ez - e.z;
  const forward = dx * p.tx + dz * p.tz;
  if (Math.abs(forward) < e.length * 0.92) return null;
  const t = -(ax * p.tx + az * p.tz) / forward;
  if (t < -EPS || t > 1 + EPS) return null;
  return { y: mix(e.y, e.ey, t), offset: (az + dz * t) * p.tx - (ax + dx * t) * p.tz };
}

function* addPiers(boxes, paths, decks, ground, water, towers, due) {
  const candidates = [], placed = new Grid();
  for (const path of paths) {
    if (due()) yield 'bridges';
    const raised = heightRanges(path, 0.3);
    for (const [a, b] of heightRanges(path, 3)) {
      const [lo, hi] = raised.find(([lo, hi]) => lo <= a + EPS && hi >= b - EPS);
      const start = Math.max(a, pointAt(path, lo).y <= 0.3 + EPS ? lo + 7 : lo);
      const end = Math.min(b, pointAt(path, hi).y <= 0.3 + EPS ? hi - 7 : hi);
      if (end - start < 2) continue;
      const count = Math.max(1, Math.round((end - start) / PIER_SPACING));
      const step = (end - start) / count;
      for (let i = 0; i < count; i++) {
        const s = start + (i + 0.5) * step;
        candidates.push({ path, s, slide: step / 2 - 1, y: pointAt(path, s).y });
      }
    }
  }
  candidates.sort((a, b) => b.y - a.y);
  const nearPier = (p) => [...placed.near(p.x, p.z, MERGE_DISTANCE)]
    .some((q) => Math.hypot(p.x - q.x, p.z - q.z) < MERGE_DISTANCE);
  const hitsWater = (p, l, w) => water.contains(p.x, p.z) ||
    [...water.edges.near(p.x, p.z, Math.hypot(l, w))]
      .some((e) => segmentHitsBox(p, l, w, e.x, e.z, e.ex, e.ez));
  const hitsGround = (p, l, w) => [...ground.near(p.x, p.z, Math.hypot(l, w))]
    .some((e) => segmentHitsBox(p, l, w, e.x, e.z, e.ex, e.ez, e.w / 2 + 0.25));
  const overlapsTower = (p) => towers.some((t) => Math.hypot(t.x - p.x, t.z - p.z) < 21);
  const hitsRoad = (p, l, w, edges) => edges.some((e) =>
    segmentHitsBox(p, l, w, e.x, e.z, e.ex, e.ez, e.w / 2 + 0.25));

  let piers = 0;
  for (const { path, s, slide } of candidates) {
    if (due()) yield 'bridges';
    const target = pointAt(path, s);
    if (nearPier(target)) continue;
    for (const delta of [0, 4, -4, 8, -8, 12, -12]) {
      if (Math.abs(delta) > slide) continue;
      const p = delta ? pointAt(path, s + delta) : target;
      if (p.y <= 3 || nearPier(p) || overlapsTower(p) || water.contains(p.x, p.z)) continue;

      const top = p.y + SLAB_UNDERSIDE;
      const capHeight = Math.min(1.35, 0.55 + p.w * 0.045);
      const capBase = top - capHeight;
      const halfCap = p.w * 0.43;
      let left = -halfCap, right = halfCap;
      const lowerRoads = [], lowClearance = [];
      for (const e of decks.near(p.x, p.z, 24)) {
        if (e.road === p.road) continue;
        const q = deckAt(p, e);
        if (q && Math.abs(q.y - p.y) <= 0.2 &&
            Math.abs(q.offset) <= Math.min(13, (p.w + e.w) / 2 + 2)) {
          left = Math.min(left, Math.max(-14, q.offset - e.w * 0.43));
          right = Math.max(right, Math.min(14, q.offset + e.w * 0.43));
        }
        if (e.road.k === 0) {
          const lower = clipHeight(e, 0.3, p.y - 0.75);
          if (lower) lowerRoads.push(lower);
          const close = clipHeight(e, Math.max(0.3, capBase - 4.8 - 0.15), p.y - 0.75);
          if (close) lowClearance.push(close);
        }
      }
      const shaftWidth = Math.max(0.85, Math.min(10, (right - left) * 0.5));
      const shaftLength = Math.max(1.35, Math.min(3.6, p.w * 0.2));
      const capLength = shaftLength + 0.8;
      const capSpans = [[left, right]];
      if (left < -halfCap || right > halfCap) capSpans.push([-halfCap, halfCap]);

      // An eccentric hammerhead keeps its shaft outside a lower carriageway
      // while the cap still reaches the upper deck at the sampled station.
      let built = false;
      for (const shift of [0, 2, -2, 4, -4, 6, -6, 8, -8]) {
        if (shift && (!lowerRoads.length || Math.abs(shift) > Math.max(4, p.w * 0.8))) continue;
        const shaft = shift ? offset(p, 0, shift) : p;
        const l = shaftLength / 2, w = shaftWidth / 2;
        if (nearPier(shaft) || overlapsTower(shaft) || hitsWater(shaft, l, w) ||
            hitsGround(shaft, l, w) || hitsRoad(shaft, l, w, lowerRoads)) continue;

        for (const [a, b] of capSpans) {
          const lo = Math.min(a, shift - w - 0.15), hi = Math.max(b, shift + w + 0.15);
          const cap = offset(p, 0, (lo + hi) / 2), halfWidth = (hi - lo) / 2;
          if (hitsWater(cap, capLength / 2, halfWidth) ||
              hitsGround(cap, capLength / 2, halfWidth) ||
              hitsRoad(cap, capLength / 2, halfWidth, lowClearance)) continue;
          boxes.pier(shaft, cap, capBase, top, shaftLength, shaftWidth, capLength, halfWidth * 2);
          placed.add(shaft, shaft.x, shaft.z);
          if (shift) placed.add(p, p.x, p.z);
          piers++;
          built = true;
          break;
        }
        if (built) break;
      }
      if (built) break;
    }
  }
  return piers;
}

function offset(p, along, across) {
  return { ...p, x: p.x + along * p.tx - across * p.tz, z: p.z + along * p.tz + across * p.tx };
}

function nearestStation(path, x, z) {
  let best = Infinity, station = 0;
  for (const e of path.edges) {
    const d = Math.max(0, Math.min(e.length, (x - e.x) * e.tx + (z - e.z) * e.tz));
    const distance = Math.hypot(x - e.x - d * e.tx, z - e.z - d * e.tz);
    if (distance < best) { best = distance; station = e.s + d; }
  }
  return { station, distance: best };
}

function queensboroProfile(ways, water) {
  if (!ways.length) return null;
  const paths = roadPaths(ways);
  // The cross-river part of the city export can be carried by the path alone.
  // Follow the easternmost continuous line and recover the approach crest from the vehicle decks.
  const east = (path) => Math.max(path.edges[0].x, path.edges.at(-1).ex);
  paths.sort((a, b) => east(b) - east(a) || b.length - a.length);
  let path = paths[0];
  if (path.edges[0].x > path.edges.at(-1).ex) {
    path = { ...path, edges: path.edges.slice().reverse()
      .map((e) => orientedEdge(e, false, Math.max(0, path.length - e.s - e.length))) };
  }

  const all = ways.flatMap((way) => way.edges);
  const approach = [];
  for (const e of all) {
    if (e.road.k !== 0) continue;
    for (const [x, z, y] of [[e.x, e.z, e.y], [e.ex, e.ez, e.ey]]) {
      const { station, distance } = nearestStation(path, x, z);
      if (distance <= 22) approach.push({ station, y });
    }
  }
  const height = Math.max(...(approach.length ? approach.map((p) => p.y) : path.edges.map((e) => Math.max(e.y, e.ey))));
  if (height <= 3) return null;
  const crest = approach.length
    ? Math.min(...approach.filter((p) => p.y >= height - 0.25).map((p) => p.station))
    : heightRanges(path, height - 0.25)[0][0];
  const run = heightRanges(path, 3).find(([a, b]) => a <= crest && crest <= b);
  if (!run || run[1] - crest < 2) return null;
  const start = path.edges.find((e) => e.s >= crest && e.s < Math.min(crest + 8, run[1] - 2))?.s ?? crest;
  path = { ...path, length: run[1] };
  const shores = shorelineStations(path, start, water);

  function profile(s) {
    const p = pointAt(path, s);
    let lower = p.y, upper = p.y, halfWidth = 13;
    for (const e of all) {
      const q = deckAt(p, e);
      if (!q || q.y <= 3 || Math.abs(q.offset) > 15) continue;
      lower = Math.min(lower, q.y);
      upper = Math.max(upper, q.y);
      halfWidth = Math.max(halfWidth, Math.abs(q.offset) + e.w / 2 + 1.5);
    }
    const bottom = lower + 0.15 - 0.35;
    const clearance = Math.max(upper, Math.min(height, lower + 11)) + 8.5;
    let peak = 0;
    for (let i = 0; i < shores.length; i++) {
      const shore = shores[i];
      const left = i ? (shores[i - 1] + shore) / 2 : start;
      const right = i + 1 < shores.length ? (shore + shores[i + 1]) / 2 : path.length;
      const fade = s < shore ? (s - left) / (shore - left) : (right - s) / (right - shore);
      peak = Math.max(peak, fade);
    }
    const top = clearance + Math.min(32, Math.max(14, lower * 1.3)) * peak ** 1.25;
    return { ...p, s, bottom, top, lower, halfWidth };
  }

  const stations = [start, ...shores, path.length];
  for (let i = 1; i < shores.length; i++) stations.push((shores[i - 1] + shores[i]) / 2);
  for (const e of path.edges) if (e.s > start && e.s < path.length) stations.push(e.s);
  stations.sort((a, b) => a - b);
  const panels = [profile(start)];
  for (let i = 1; i < stations.length; i++) {
    const a = stations[i - 1], b = stations[i];
    if (b - a < EPS) continue;
    const count = Math.ceil((b - a) / 18);
    for (let j = 1; j <= count; j++) panels.push(profile(mix(a, b, j / count)));
  }
  return { panels, towers: shores.map(profile) };
}

const STEEL = 0xc0b295, WEB = 0xa99d84, BRACE = 0x9c927d;
const atHeight = (p, y) => ({ ...p, y });

function addTruss(boxes, panels) {
  let last;
  for (const p of panels) {
    const feet = [-1, 1].map((side) => offset(p, 0, side * p.halfWidth));
    const top = feet.map((q) => atHeight(q, p.top));
    const bottom = feet.map((q) => atHeight(q, p.bottom));
    for (let side = 0; side < 2; side++) boxes.beam(bottom[side], top[side], 0.8, WEB);
    boxes.beam(top[0], top[1], 0.88, STEEL);
    const floor = feet.map((q) => atHeight(q, p.lower - 1));
    boxes.beam(floor[0], floor[1], 0.55, WEB);
    if (last) {
      for (let side = 0; side < 2; side++) {
        boxes.beam(last.top[side], top[side], 1.25, STEEL);
        boxes.beam(last.bottom[side], bottom[side], 1.15, STEEL);
        const rising = p.top > last.height;
        boxes.beam(rising ? last.bottom[side] : last.top[side],
          rising ? top[side] : bottom[side], 0.84, WEB);
      }
      boxes.beam(last.top[0], top[1], 0.48, BRACE);
      boxes.beam(last.top[1], top[0], 0.48, BRACE);
      boxes.beam(last.floor[0], floor[1], 0.42, BRACE);
      boxes.beam(last.floor[1], floor[0], 0.42, BRACE);
    }
    last = { top, bottom, floor, height: p.top };
  }
}

function addTower(boxes, p) {
  const ledge = p.lower + SLAB_UNDERSIDE;
  const foot = Math.min(1.6, ledge * 0.22);
  const width = 2 * p.halfWidth;
  boxes.tower(p, 0, foot, 12.5, width + 8, 0x857e6d);
  boxes.tower(p, foot, ledge - 0.65, 10, width + 6, 0xa49b88);
  boxes.tower(p, ledge - 0.65, ledge, 11, width + 7, 0xb8ad97);
  for (const side of [-1, 1]) {
    const mast = offset(p, 0, side * p.halfWidth);
    boxes.tower(mast, ledge, ledge + 0.45, 5.9, 5.9, 0xb8ad97);
    const corners = (t) => {
      const r = mix(2.3, 1.25, t);
      const y = mix(ledge + 0.45, p.top, t);
      return [[-r, -r], [r, -r], [r, r], [-r, r]].map(([a, b]) => atHeight(offset(mast, a, b), y));
    };
    const lifts = Math.max(1, Math.ceil((p.top - ledge) / 7));
    let lower = corners(0);
    for (let i = 1; i <= lifts; i++) {
      const upper = corners(i / lifts);
      for (let j = 0; j < 4; j++) {
        const k = (j + 1) % 4;
        boxes.beam(lower[j], upper[j], 0.78, STEEL);
        boxes.beam(upper[j], upper[k], 0.43, WEB);
        boxes.beam(lower[j], upper[k], 0.41, WEB);
        boxes.beam(lower[k], upper[j], 0.41, WEB);
      }
      lower = upper;
    }
    boxes.tower(mast, p.top, p.top + 0.55, 3.7, 3.7, 0xc0b295);
    boxes.tower(mast, p.top + 0.55, p.top + 1.25, 2.45, 2.45, 0xb6aa90);
    boxes.tower(mast, p.top + 1.25, p.top + 2.55, 1.1, 1.1, 0xc0b295);
    boxes.tower(mast, p.top + 2.55, p.top + 3.45, 0.42, 0.42, 0xd2c4a6);
  }
}

function structureBoxes() {
  const batches = new Map();
  const axisY = new THREE.Vector3(), axisX = new THREE.Vector3(), axisZ = new THREE.Vector3();
  const position = new THREE.Vector3(), scale = new THREE.Vector3();
  const rotation = new THREE.Quaternion(), basis = new THREE.Matrix4(), matrix = new THREE.Matrix4();
  let members = 0;
  function push(name, x, y, z, length, height, width, colour) {
    if (!batches.has(name)) batches.set(name, []);
    batches.get(name).push({
      matrix: matrix.compose(position.set(x, y, z), rotation, scale.set(length, height, width)).clone(),
      colour,
    });
  }
  function block(name, p, base, top, length, width, colour) {
    rotation.setFromAxisAngle(axisY.set(0, 1, 0), Math.atan2(-p.tz, p.tx));
    push(name, p.x, (base + top) / 2, p.z, length, top - base, width, colour);
  }
  return {
    pier(shaft, cap, capBase, top, shaftLength, shaftWidth, capLength, capWidth) {
      const name = `Bridge piers ${Math.floor(shaft.x / 500)},${Math.floor(shaft.z / 500)}`;
      block(name, shaft, 0, capBase, shaftLength, shaftWidth, 0x9f998c);
      block(name, cap, capBase, top, capLength, capWidth, 0xb2aa9b);
    },
    tower: (...args) => block('Queensboro tower masonry and trim', ...args),
    beam(a, b, width, colour) {
      axisY.set(b.x - a.x, b.y - a.y, b.z - a.z);
      const length = axisY.length();
      if (length <= EPS) return;
      axisY.divideScalar(length);
      axisX.set(axisY.z, 0, -axisY.x);
      if (axisX.lengthSq() < EPS * EPS) axisX.set(1, 0, 0);
      else axisX.normalize();
      axisZ.crossVectors(axisX, axisY).normalize();
      rotation.setFromRotationMatrix(basis.makeBasis(axisX, axisY, axisZ));
      push('Queensboro steel', (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2,
        width, length, width, colour);
      members++;
    },
    flush(scene) {
      if (!batches.size) return { members, triangles: 0 };
      const geometry = new THREE.BoxGeometry(1, 1, 1);
      geometry.deleteAttribute('uv');
      const colours = new Uint8Array(geometry.attributes.position.count * 3).fill(255);
      geometry.setAttribute('aColor', new THREE.BufferAttribute(colours, 3, true));
      const material = flatMaterial(), tint = new THREE.Color();
      let triangles = 0;
      for (const [name, boxes] of batches) {
        const mesh = new THREE.InstancedMesh(geometry, material, boxes.length);
        mesh.name = name;
        boxes.forEach((box, i) => {
          mesh.setMatrixAt(i, box.matrix);
          // flatMaterial lights authored colours directly in display space.
          mesh.setColorAt(i, tint.setHex(box.colour, THREE.LinearSRGBColorSpace));
        });
        mesh.layers.enable(1);
        mesh.computeBoundingSphere();
        scene.add(mesh);
        triangles += boxes.length * geometry.index.count / 3;
      }
      return { members, triangles };
    },
  };
}

// Builds the structure under and around raised roads and adds it to the scene.
export function addBridgeStructures(scene, city) {
  return whole(addBridgeStructuresSteps(scene, city));
}
// The same in steps (a generator: a pause every few ms), for a district built between frames (district.js).
export function* addBridgeStructuresSteps(scene, city, due = pauses()) {
  const roads = city.roads ?? [];
  const ways = [];
  for (const road of roads) {
    if (due()) yield 'bridges';
    if (!road.y?.some((y) => y > 0.3)) continue;
    const edges = segments(road);
    if (edges.length) ways.push({ road, edges });
  }
  if (!ways.length) return { piers: 0, members: 0, towers: 0, triangles: 0 };

  const water = waterMap(city.areas ?? []);
  const bridge = queensboroProfile(ways.filter((way) => way.road.n === QUEENSBORO), water);
  const ground = new Grid(), decks = new Grid();
  for (const road of roads) {
    if (due()) yield 'bridges';
    if (road.k === 0) indexGroundRoad(ground, road);
  }
  for (const way of ways) for (const e of way.edges) {
    indexEdge(decks, e, e.w / 2);
  }
  yield 'bridges';

  const boxes = structureBoxes();
  const towers = bridge?.towers ?? [];
  const paths = roadPaths(ways);
  if (due()) yield 'bridges';
  const piers = yield* addPiers(boxes, paths, decks, ground, water, towers, due);
  if (bridge) {
    addTruss(boxes, bridge.panels);
    for (const tower of towers) addTower(boxes, tower);
  }
  const { members, triangles } = boxes.flush(scene);
  return { piers, members, towers: towers.length, triangles };
}
