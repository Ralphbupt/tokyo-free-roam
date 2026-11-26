// Railways for the city file: surface and elevated tracks from OSM (data/raw/<area>/rails.json, fetched by
// tools/fetch-osm.mjs), with a height for every point, and the platforms beside them. Subways, tunnels and
// anything below ground are left out. tools/build-city.mjs calls this; src/rails.js draws the result.
//
// Output (city.rails):
//   t:  tracks, one per OSM way (so a four-track line is four of them), each { p: [x, z, ...], y: [...],
//       k: [...] } with a point at least every STEP metres. y is the height of the trackbed's base (the top of
//       the viaduct deck, or the ground); k says what holds it up there: 0 the ground, 1 a bridge or viaduct
//       (piers), 2 an embankment or the low part of a bridge's approach (solid walls). s: 1 for sidings and yard tracks.
//   pf: platforms { p: [x, z, ...] outline, y: top of the platform, b: [x, z, length, width, angle] the
//       tightest box around it (for the canopy) }
//
// Heights: OSM marks bridges (bridge=*, with layer) and embankments; it says nothing about the slopes in
// between. A bridge deck stands at full height (BRIDGE_H for layer 1, LAYER_STEP more per extra layer) and
// the track ramps down from it at RAMP, outwards along the track, so a track always clears the road it is
// tagged as bridging; the ramp sits on what was tagged as ground. Where a ground or embankment track passes
// under a raised road that is tagged a higher layer, the track is held at least CLEARANCE below the road.

const STEP = 8; // m between points along a track
const BRIDGE_H = 7, LAYER_STEP = 6, EMBANKMENT_H = 4;
const RAMP = 0.035; // rise per metre
const CLEARANCE = 5.5;
const KINDS = /^(rail|light_rail|monorail|narrow_gauge|tram)$/;

const r1 = (v) => Math.round(v * 10) / 10;
const num = (v) => {
  const m = v == null ? null : String(v).match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : NaN;
};
const yes = (v) => v != null && v !== 'no';
// (covered=yes on a platform is its roof, and on a track usually a station building over it: both kept)
const below = (t) => num(t.layer) < 0 || num(t.level) < 0 || t.location === 'underground' || yes(t.tunnel) ||
  t.subway === 'yes' || t.station === 'subway';

// A small binary heap keyed by a number (largest first when sign = -1).
function heap(sign) {
  const a = [];
  return {
    get size() { return a.length; },
    push(k, v) {
      a.push([k * sign, v]);
      let i = a.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (a[p][0] <= a[i][0]) break;
        [a[p], a[i]] = [a[i], a[p]];
        i = p;
      }
    },
    pop() {
      const top = a[0], last = a.pop();
      if (a.length) {
        a[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < a.length && a[l][0] < a[m][0]) m = l;
          if (r < a.length && a[r][0] < a[m][0]) m = r;
          if (m === i) break;
          [a[m], a[i]] = [a[i], a[m]];
          i = m;
        }
      }
      return top[1];
    },
  };
}

// Do segments ab and cd cross? Returns [t along ab, u along cd] or null.
function cross(ax, az, bx, bz, cx, cz, dx, dz) {
  const rx = bx - ax, rz = bz - az, sx = dx - cx, sz = dz - cz;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((cx - ax) * sz - (cz - az) * sx) / den, u = ((cx - ax) * rz - (cz - az) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [t, u] : null;
}

class Grid {
  constructor(cell) { this.cell = cell; this.m = new Map(); }
  add(item, x0, z0, x1, z1) {
    const c = this.cell;
    for (let i = Math.floor(x0 / c); i <= Math.floor(x1 / c); i++)
      for (let j = Math.floor(z0 / c); j <= Math.floor(z1 / c); j++) {
        const k = i * 65536 + j;
        if (!this.m.has(k)) this.m.set(k, []);
        this.m.get(k).push(item);
      }
  }
  near(x, z) { return this.m.get(Math.floor(x / this.cell) * 65536 + Math.floor(z / this.cell)) || []; }
}

// raw: the Overpass elements; X, Z: the projection; box: the area tracks are kept in; roads: city.roads
// (raised ones, with y, are what tracks must pass under).
export function buildRails(raw, { X, Z, box, roads = [] }) {
  const tracks = [], platformsRaw = [];
  for (const el of raw) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) continue;
    const t = el.tags || {};
    if (t.railway === 'platform' || t.public_transport === 'platform') {
      if (!below(t)) platformsRaw.push(el);
      continue;
    }
    if (!KINDS.test(t.railway || '') || below(t)) continue;
    tracks.push(el);
  }

  // ---- a dense graph of points along every track: OSM nodes are shared where tracks join
  const nodes = []; // { x, z, base, cap, h, adj: [[node, d]] }
  const byKey = new Map();
  const node = (x, z, key) => {
    if (key && byKey.has(key)) return byKey.get(key);
    const n = { x, z, base: 0, cap: Infinity, h: 0, adj: [] };
    nodes.push(n);
    if (key) byKey.set(key, n);
    return n;
  };
  const link = (a, b) => {
    const d = Math.hypot(a.x - b.x, a.z - b.z);
    a.adj.push([b, d]);
    b.adj.push([a, d]);
  };
  const ways = [];
  for (const el of tracks) {
    const t = el.tags;
    const bridge = yes(t.bridge) || t.viaduct === 'yes';
    const layer = Math.max(1, Math.min(4, Math.round(num(t.layer) || 1)));
    const base = bridge ? BRIDGE_H + (layer - 1) * LAYER_STEP : yes(t.embankment) ? EMBANKMENT_H : 0;
    const kind = bridge ? 1 : base > 0 ? 2 : 0;
    const pts = [];
    const g = el.geometry;
    for (let i = 0; i < g.length; i++) {
      const x = X(g[i].lon), z = Z(g[i].lat);
      const n = node(x, z, `${g[i].lat},${g[i].lon}`);
      if (i > 0) {
        const prev = pts[pts.length - 1];
        const d = Math.hypot(x - prev.x, z - prev.z);
        if (d < 0.05) continue;
        const steps = Math.ceil(d / STEP);
        for (let s = 1; s < steps; s++) {
          const m = node(prev.x + ((x - prev.x) * s) / steps, prev.z + ((z - prev.z) * s) / steps);
          link(pts[pts.length - 1], m);
          pts.push(m);
        }
        link(pts[pts.length - 1], n);
      }
      pts.push(n);
    }
    for (const n of pts) {
      n.base = Math.max(n.base, base);
      n.kind = Math.max(n.kind || 0, kind);
      if (kind === 2) n.emb = true;
    }
    ways.push({ el, pts, layer: bridge ? layer : 0, siding: /^(siding|yard|spur|crossover)$/.test(t.service || '') });
  }

  // ---- raised roads that a lower track passes under hold it down
  const raised = roads.filter((r) => r.y && r.y.some((v) => v > 3));
  if (raised.length) {
    const grid = new Grid(60);
    for (const r of raised) {
      const top = Math.max(...r.y);
      for (let i = 0; i + 3 < r.p.length; i += 2) {
        const s = { ax: r.p[i], az: r.p[i + 1], bx: r.p[i + 2], bz: r.p[i + 3], ay: r.y[i / 2], by: r.y[i / 2 + 1], layer: Math.round(top / 9) };
        grid.add(s, Math.min(s.ax, s.bx), Math.min(s.az, s.bz), Math.max(s.ax, s.bx), Math.max(s.az, s.bz));
      }
    }
    for (const w of ways) {
      for (let i = 1; i < w.pts.length; i++) {
        const a = w.pts[i - 1], b = w.pts[i];
        const seen = new Set();
        for (const s of grid.near((a.x + b.x) / 2, (a.z + b.z) / 2)) {
          if (seen.has(s)) continue;
          seen.add(s);
          if (w.layer >= s.layer) continue; // tagged as level with or above the road: it goes over
          const hit = cross(a.x, a.z, b.x, b.z, s.ax, s.az, s.bx, s.bz);
          if (!hit) continue;
          const roadY = s.ay + (s.by - s.ay) * hit[1];
          if (roadY < 3) continue;
          const cap = Math.max(0, roadY - CLEARANCE);
          a.cap = Math.min(a.cap, cap);
          b.cap = Math.min(b.cap, cap);
        }
      }
    }
  }

  // ---- heights: ramps down from every raised point (largest first), then caps spread out the same way
  {
    for (const n of nodes) n.h = n.base;
    const q = heap(-1);
    for (const n of nodes) if (n.h > 0) q.push(n.h, n);
    while (q.size) {
      const n = q.pop();
      for (const [m, d] of n.adj) {
        const v = n.h - RAMP * d;
        if (v > m.h + 1e-6) {
          m.h = v;
          q.push(v, m);
        }
      }
    }
    const c = heap(1);
    for (const n of nodes) if (n.cap < Infinity) c.push(n.cap, n);
    while (c.size) {
      const n = c.pop();
      for (const [m, d] of n.adj) {
        const v = n.cap + RAMP * d;
        if (v < m.cap - 1e-6) {
          m.cap = v;
          c.push(v, m);
        }
      }
    }
    for (const n of nodes) n.h = Math.max(0, Math.min(n.h, n.cap));
  }

  // ---- write the tracks, cut to the box
  const out = [];
  const inBox = (n) => n.x >= box.x0 && n.x <= box.x1 && n.z >= box.z0 && n.z <= box.z1;
  let length = 0;
  for (const w of ways) {
    let run = null;
    const flush = () => {
      if (run && run.p.length >= 4) out.push(run);
      run = null;
    };
    for (let i = 0; i < w.pts.length; i++) {
      const n = w.pts[i];
      if (!inBox(n)) { flush(); continue; }
      if (!run) {
        run = { p: [], y: [], k: [] };
        if (w.siding) run.s = 1;
      } else length += Math.hypot(n.x - w.pts[i - 1].x, n.z - w.pts[i - 1].z);
      run.p.push(r1(n.x), r1(n.z));
      run.y.push(r1(n.h));
      // A raised point that is not on a bridge is an embankment or a bridge's approach: walls down to the
      // ground while it is low, a viaduct on piers once it is nearly up at bridge height (in Tokyo a line
      // that high between two bridges is almost always on a viaduct).
      run.k.push(n.h < 0.5 ? 0 : n.kind === 1 && n.h >= n.base - 0.05 ? 1 : !n.emb && n.h >= 5.5 ? 1 : 2);
    }
    flush();
  }

  // ---- platforms: only those beside a track we kept (that leaves out the subway's, whatever their tags)
  const tgrid = new Grid(40);
  for (const n of nodes) if (inBox(n)) tgrid.add(n, n.x, n.z, n.x, n.z);
  const nearTrack = (x, z, r) => {
    let best = null, bd = r * r;
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const n of tgrid.near(x + i * 40, z + j * 40)) {
          const d = (n.x - x) ** 2 + (n.z - z) ** 2;
          if (d < bd) { bd = d; best = n; }
        }
    return best;
  };
  const pf = [];
  for (const el of platformsRaw) {
    let ring = el.geometry.map((g) => [X(g.lon), Z(g.lat)]);
    const a = el.geometry[0], b = el.geometry[el.geometry.length - 1];
    const closed = a.lat === b.lat && a.lon === b.lon && ring.length >= 4;
    if (closed) ring.pop();
    else {
      // a platform drawn as a line (its edge or its middle): give it a width
      const left = [], right = [];
      for (let i = 0; i < ring.length; i++) {
        const p = ring[Math.max(0, i - 1)], q = ring[Math.min(ring.length - 1, i + 1)];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
        const nx = -(q[1] - p[1]) / len, nz = (q[0] - p[0]) / len;
        left.push([ring[i][0] + nx * 2.5, ring[i][1] + nz * 2.5]);
        right.push([ring[i][0] - nx * 2.5, ring[i][1] - nz * 2.5]);
      }
      ring = left.concat(right.reverse());
    }
    if (ring.length < 3) continue;
    // sample the outline: every sample needs a track close by, and the platform takes their height
    const hs = [];
    let near = 0, total = 0;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      const steps = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 10));
      for (let s = 0; s < steps; s++) {
        const x = p[0] + ((q[0] - p[0]) * s) / steps, z = p[1] + ((q[1] - p[1]) * s) / steps;
        total++;
        const n = nearTrack(x, z, 9);
        if (n) { near++; hs.push(n.h); }
      }
    }
    if (!hs.length || near < total * 0.3) continue;
    let cx = 0, cz = 0;
    for (const [x, z] of ring) { cx += x; cz += z; }
    cx /= ring.length;
    cz /= ring.length;
    if (cx < box.x0 || cx > box.x1 || cz < box.z0 || cz > box.z1) continue;
    hs.sort((u, v) => u - v);
    const h = hs[hs.length >> 1];
    const bx = tightBox(ring);
    if (!bx || bx.W < 1.5 || bx.L < 8) continue;
    pf.push({ p: ring.flatMap(([x, z]) => [r1(x), r1(z)]), y: r1(h + 1.45), b: [r1(bx.x), r1(bx.z), r1(bx.L), r1(bx.W), Math.round(bx.a * 1000) / 1000] });
  }
  return { rails: { t: out, pf }, length };
}

function tightBox(ring) {
  let best = null;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.5) continue;
    const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, z] of ring) {
      const u = x * ux + z * uz, v = -x * uz + z * ux;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (best && area >= best.area) continue;
    const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2, long = u1 - u0 >= v1 - v0;
    best = { area, x: cu * ux - cv * uz, z: cu * uz + cv * ux, L: Math.max(u1 - u0, v1 - v0), W: Math.min(u1 - u0, v1 - v0),
      a: long ? Math.atan2(uz, ux) : Math.atan2(ux, -uz) };
  }
  return best;
}

// Trees may not stand on a trackbed, under a viaduct or on a platform: drop those within reach of a track.
export function clearRailTrees(trees, rails, reach = 4.5) {
  if (!rails || !rails.t.length) return 0;
  const grid = new Grid(30);
  for (const t of rails.t)
    for (let i = 0; i + 3 < t.p.length; i += 2) {
      const s = [t.p[i], t.p[i + 1], t.p[i + 2], t.p[i + 3]];
      grid.add(s, Math.min(s[0], s[2]) - reach, Math.min(s[1], s[3]) - reach, Math.max(s[0], s[2]) + reach, Math.max(s[1], s[3]) + reach);
    }
  const boxes = rails.pf.map((p) => p.b);
  let w = 0;
  const before = trees.length / 3;
  for (let r = 0; r < trees.length; r += 3) {
    const x = trees[r], z = trees[r + 1];
    let hit = false;
    for (const [ax, az, bx, bz] of grid.near(x, z)) {
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      if ((x - ax - dx * t) ** 2 + (z - az - dz * t) ** 2 < reach * reach) { hit = true; break; }
    }
    if (!hit)
      for (const [bx, bz, L, W, a] of boxes) {
        const u = (x - bx) * Math.cos(a) + (z - bz) * Math.sin(a), v = -(x - bx) * Math.sin(a) + (z - bz) * Math.cos(a);
        if (Math.abs(u) < L / 2 + 2 && Math.abs(v) < W / 2 + 2) { hit = true; break; }
      }
    if (hit) continue;
    trees[w++] = trees[r]; trees[w++] = trees[r + 1]; trees[w++] = trees[r + 2];
  }
  trees.length = w;
  return before - w / 3;
}
