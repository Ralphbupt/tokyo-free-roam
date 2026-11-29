// The map's data and drawing, away from the game: runs in a worker (map-worker.js), or on the page where a
// worker cannot draw (no OffscreenCanvas). Used by src/map-layer.js; the maps themselves are in src/nav.js.
//
// What it holds, all in the session's metres (+x east, +z south; the first district's frame, datasets.js):
//   far        the rest of Tokyo around the first district (public/cities/<key>.far.json): water, green, the
//              big roads and PLATEAU outlines, drawn dimly as the backdrop everywhere
//   districts  the five districts' city files (public/cities/<key>.json), fetched only when a part of the map
//              that shows them closely is asked for
//   tiles      the 1 km tiles between them (public/tiles/v1/<ix>_<iz>.json), the same way
//   network    every district's and tile region's railway and subway lines and stations, merged (stations of
//              the same name close together become one; where two files hold the same stretch of a line, the
//              first file's is kept), with a lane for each point where lines run side by side (for drawing
//              them apart on a zoomed-out map)
// A district or tile is drawn from the same fields either way (areas, buildings, roads), so they look alike.
//
// The map is cut into square pieces of PX pixels at levels n = 0..MAX_LEVEL, where level n has 2^n / 16
// pixels per metre (level 0: a piece is 4 km, level 6: 64 m). Pieces are drawn on request ('want': the
// pieces the page needs, most wanted first), each once, and sent back as images; the page keeps them
// (map-layer.js). Under DETAIL the districts and tiles are drawn from the far city's outlines (a little
// brighter than the rest), except the one district the far city's file leaves out, which is drawn in full.
//
// Messages in:  { t: 'init', far, districts: [{ key, url, ox, oz, box }], tiles: { index, shift } | null, transit: [...] }
//               { t: 'want', list: ['n:i:j', ...] }
// Messages out: { t: 'tiles', tiles: [{ key, id, region, box }] }, { t: 'network', lines, stations },
//               { t: 'piece', key, image }, { t: 'loaded', key, box, places }, { t: 'error', msg }

export const PX = 256;
export const MAX_LEVEL = 6;
export const DETAIL = 2; // levels from here (0.25 px/m) draw districts and tiles in full, fetching them if needed
export const ppmOf = (n) => 2 ** n / 16;
export const spanOf = (n) => PX / ppmOf(n); // metres across a piece

// ---------------------------------------------------------------- the look
const OUT = { bg: '#1b1f26', water: '#162a3c', green: '#1c3024', road: '#363d48', bld: '#272c34' };
const IN = { bg: '#2a2f37', water: '#1b3c58', pier: '#3d434c', plaza: '#363c45', green: '#2b5236', bld: '#434b58', street: '#a3adbd', foot: 'rgba(170, 178, 190, 0.25)', farBld: '#3a414c', farRoad: '#6f7888' };

// ---------------------------------------------------------------- shapes, packed
// Many rings (outlines or lines) as one Float32Array of x, z; features are runs of rings with a box.
class Shapes {
  constructor(attrs = 0) {
    this.attrs = attrs;
    this._c = [];
    this._r = [];
    this._f = [];
    this._b = [];
    this._a = [];
  }
  // rings: arrays of flat x, z (already in session metres); attr: numbers
  add(rings, attr) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    this._f.push(this._r.length, rings.length);
    for (const p of rings) {
      this._r.push(this._c.length / 2);
      for (let i = 0; i < p.length; i += 2) {
        const x = p[i], z = p[i + 1];
        this._c.push(x, z);
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
    }
    this._b.push(x0, z0, x1, z1);
    if (this.attrs) this._a.push(...attr);
  }
  finish() {
    this._r.push(this._c.length / 2);
    this.c = new Float32Array(this._c);
    this.r = new Uint32Array(this._r);
    this.f = new Uint32Array(this._f);
    this.b = new Float32Array(this._b);
    this.a = new Float32Array(this._a);
    this.n = this.f.length / 2;
    this._c = this._r = this._f = this._b = this._a = null;
    return this;
  }
  // every feature whose box meets [x0, z0, x1, z1]
  *within(x0, z0, x1, z1) {
    const b = this.b;
    for (let i = 0; i < this.n; i++) if (b[4 * i] <= x1 && b[4 * i + 2] >= x0 && b[4 * i + 1] <= z1 && b[4 * i + 3] >= z0) yield i;
  }
  // the rings of feature i into the current path (closed: outlines; open: lines)
  path(ctx, i, closed) {
    const c = this.c, r = this.r, f0 = this.f[2 * i], nr = this.f[2 * i + 1];
    for (let k = f0; k < f0 + nr; k++) {
      const a = r[k], e = r[k + 1];
      if (e - a < 2) continue;
      ctx.moveTo(c[2 * a], c[2 * a + 1]);
      for (let j = a + 1; j < e; j++) ctx.lineTo(c[2 * j], c[2 * j + 1]);
      if (closed) ctx.closePath();
    }
  }
}

const AREA_KIND = { water: 1, pier: 2, plaza: 3 }; // else green
const shift = (p, ox, oz) => {
  const out = new Array(p.length);
  for (let i = 0; i < p.length; i += 2) {
    out[i] = p[i] + ox;
    out[i + 1] = p[i + 1] + oz;
  }
  return out;
};

// A city file (district or tile) -> what the map draws of it, and its named places (session metres)
function cityLayer(city, ox, oz) {
  const areas = new Shapes(1), buildings = new Shapes(), roads = new Shapes(2);
  for (const a of city.areas || []) areas.add([shift(a.p, ox, oz), ...(a.o || []).map((h) => shift(h, ox, oz))], [AREA_KIND[a.k] || 0]);
  for (const b of city.buildings || []) if (!b.m) buildings.add([shift(b.p, ox, oz), ...(b.o || []).map((h) => shift(h, ox, oz))]);
  for (const r of city.roads || []) if (r.k !== 2) roads.add([shift(r.p, ox, oz)], [r.k, r.w || 6]);
  const places = (city.places || []).map((p) => ({ ...p, x: p.x + ox, z: p.z + oz, ...(p.go && { go: { x: p.go.x + ox, z: p.go.z + oz } }) }));
  return { areas: areas.finish(), buildings: buildings.finish(), roads: roads.finish(), places };
}

// The far city (tools/far-city.mjs layout) -> shapes in session metres
function farLayer(far, ox, oz) {
  const water = new Shapes(), green = new Shapes(), roads = new Shapes(1), buildings = new Shapes();
  // ground: triangles, gathered by where they lie (cells of CELL m: a piece of the map reads only its own)
  const CELL = 400;
  const tris = (flat, out) => {
    const cells = new Map();
    for (let i = 0; i + 5 < flat.length; i += 6) {
      const cx = Math.floor((flat[i] + flat[i + 2] + flat[i + 4]) / 3 / CELL), cz = Math.floor((flat[i + 1] + flat[i + 3] + flat[i + 5]) / 3 / CELL);
      const k = `${cx},${cz}`;
      (cells.get(k) || cells.set(k, []).get(k)).push([flat[i] + ox, flat[i + 1] + oz, flat[i + 2] + ox, flat[i + 3] + oz, flat[i + 4] + ox, flat[i + 5] + oz]);
    }
    for (const rings of cells.values()) out.add(rings);
  };
  tris(far.water || [], water);
  tris(far.green || [], green);
  const rd = far.roads;
  if (rd) {
    let k = 0;
    for (let i = 0; i < rd.n.length; i++) {
      const n = rd.n[i], p = [];
      for (let j = 0; j < n; j++, k += 2) p.push(rd.p[k] + ox, rd.p[k + 1] + oz);
      roads.add([p], [rd.w[i]]);
    }
  }
  const bd = far.buildings;
  if (bd) {
    let k = 0;
    for (let i = 0; i < bd.n.length; i++) {
      const n = bd.n[i], p = [];
      let x = 0, z = 0;
      for (let j = 0; j < n; j++, k += 2) {
        x += bd.p[k];
        z += bd.p[k + 1];
        p.push(x / 10 + ox, z / 10 + oz);
      }
      buildings.add([p]);
    }
  }
  return { water: water.finish(), green: green.finish(), roads: roads.finish(), buildings: buildings.finish() };
}

// ---------------------------------------------------------------- the network
const LANE_R = [30, 110]; // m: lines this close and running the same way share a corridor (two scales)
const STEP = 30; // m between points along a line, for the lanes
const TIE = 7; // m: closer than this across is the same track
const PIECE = 48; // points per drawn piece (each with its own box)

function clipRuns(p, owned) {
  // the runs of points not owned by an earlier file, each reaching one point into the owned part (so the
  // two files' lines meet)
  const n = p.length / 2, runs = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const own = i < n && owned(p[2 * i], p[2 * i + 1]);
    if (i < n && !own) {
      if (start < 0) start = Math.max(0, i - 1);
    } else if (start >= 0) {
      const end = Math.min(n - 1, i);
      if (end > start) runs.push(p.slice(2 * start, 2 * end + 2));
      start = -1;
    }
  }
  return runs;
}
function resample(p) {
  const out = [p[0], p[1]];
  for (let i = 2; i < p.length; i += 2) {
    const ax = p[i - 2], az = p[i - 1], bx = p[i], bz = p[i + 1], d = Math.hypot(bx - ax, bz - az), k = Math.ceil(d / STEP);
    for (let j = 1; j <= k; j++) out.push(ax + ((bx - ax) * j) / k, az + ((bz - az) * j) / k);
  }
  return out;
}

// The files leave short gaps in a line (at some stations, where two files meet): runs of the same line whose
// ends are close and point at each other become one.
const JOIN = 160; // m
function joinRuns(runs) {
  const dir = (p, atEnd) => {
    const n = p.length;
    const [ax, az, bx, bz] = atEnd ? [p[n - 4], p[n - 3], p[n - 2], p[n - 1]] : [p[2], p[3], p[0], p[1]];
    const d = Math.hypot(bx - ax, bz - az) || 1;
    return [(bx - ax) / d, (bz - az) / d]; // pointing out of the run
  };
  const rev = (p) => {
    const out = [];
    for (let i = p.length - 2; i >= 0; i -= 2) out.push(p[i], p[i + 1]);
    return out;
  };
  for (let again = true; again; ) {
    again = false;
    let best = null;
    for (let i = 0; i < runs.length; i++)
      for (let j = 0; j < runs.length; j++) {
        if (i === j || runs[i].u !== runs[j].u) continue;
        const a = runs[i].p, b = runs[j].p;
        // a's end to b's start, or to b's end
        for (const bEnd of [false, true]) {
          if (bEnd && j < i) continue;
          const ax = a[a.length - 2], az = a[a.length - 1], bx = bEnd ? b[b.length - 2] : b[0], bz = bEnd ? b[b.length - 1] : b[1];
          const d = Math.hypot(bx - ax, bz - az);
          if (d > JOIN || (best && d >= best.d)) continue;
          const da = dir(a, true), db = dir(b, bEnd);
          // (a closing gap: the two ends face each other along the gap)
          if (d > 1) {
            const gx = (bx - ax) / d, gz = (bz - az) / d;
            if (da[0] * gx + da[1] * gz < 0.8 || -(db[0] * gx + db[1] * gz) < 0.8) continue;
          } else if (da[0] * db[0] + da[1] * db[1] > -0.8) continue;
          best = { i, j, bEnd, d };
        }
      }
    if (best) {
      const a = runs[best.i].p, b = runs[best.j].p;
      runs[best.i].p = a.concat(best.bEnd ? rev(b) : b);
      runs.splice(best.j, 1);
      again = true;
    }
  }
  return runs;
}

// files: [{ data, ox, oz, box }] in priority order (districts, then tile regions)
export function mergeNetwork(files) {
  const lines = [], byId = new Map(), stations = [];
  const boxes = [];
  for (const { data, ox, oz, box } of files) {
    if (!data) continue;
    const earlier = boxes.slice();
    const owned = (x, z) => earlier.some((b) => x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1);
    const map = data.lines.map((l) => {
      const id = l.id || l.ja;
      let m = byId.get(id);
      if (!m) {
        m = { id, ref: l.ref, c: l.c, ja: l.ja, en: l.en, zh: l.zh, op: l.op, runs: [] };
        byId.set(id, m);
        lines.push(m);
      }
      for (const s of l.s) {
        const p = shift(s.p, ox, oz);
        for (const run of clipRuns(p, owned)) m.runs.push({ u: s.u ? 1 : 0, p: run });
      }
      return m;
    });
    for (const st of data.stations) {
      const ls = st.l.map((i) => map[i]).filter(Boolean);
      const sx = st.sx + ox, sz = st.sz + oz;
      const same = stations.find((q) => q.ja === st.ja && Math.hypot(q.sx - sx, q.sz - sz) < 500);
      if (same) {
        for (const l of ls) if (!same.lines.includes(l)) same.lines.push(l);
        continue;
      }
      stations.push({ ja: st.ja, en: st.en, zh: st.zh, x: st.x + ox, z: st.z + oz, sx, sz, lines: ls });
    }
    boxes.push(box);
  }
  for (const l of lines) {
    l.runs = joinRuns(l.runs);
    for (const r of l.runs) r.p = resample(r.p);
  }
  lanes(lines);
  // drawn pieces with boxes; the busiest stations first
  for (const l of lines) {
    l.s = [];
    for (const r of l.runs)
      for (let a = 0; a < r.p.length / 2 - 1; a += PIECE - 1) {
        const b = Math.min(r.p.length / 2, a + PIECE);
        const p = Float32Array.from(r.p.slice(2 * a, 2 * b));
        const seg = { u: r.u, p, nrm: Float32Array.from(r.nrm.slice(2 * a, 2 * b)), l1: Float32Array.from(r.l1.slice(a, b)), l2: Float32Array.from(r.l2.slice(a, b)) };
        let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
        for (let i = 0; i < p.length; i += 2) {
          x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
          z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]);
        }
        seg.box = [x0, z0, x1, z1];
        l.s.push(seg);
      }
    delete l.runs;
  }
  const index = new Map(lines.map((l, i) => [l, i]));
  const out = stations
    .map((st, i) => ({ st, i }))
    .sort((a, b) => b.st.lines.length - a.st.lines.length || a.i - b.i)
    .map(({ st }) => ({ ...st, l: st.lines.map((l) => index.get(l)), lines: undefined }));
  return { lines, stations: out };
}

// For each point of each line: which lane it takes among the lines running beside it (0 alone; -1, 0, 1 for
// three side by side, ordered across the way they run so neighbours never cross), at two scales.
function lanes(lines) {
  const pts = []; // [line, run, i, x, z, dx, dz]
  lines.forEach((l, li) =>
    l.runs.forEach((r, ri) => {
      const p = r.p, n = p.length / 2;
      r.nrm = new Array(2 * n).fill(0);
      r.l1 = new Array(n).fill(0);
      r.l2 = new Array(n).fill(0);
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
        let dx = p[2 * b] - p[2 * a], dz = p[2 * b + 1] - p[2 * a + 1];
        const len = Math.hypot(dx, dz) || 1;
        dx /= len; dz /= len;
        r.nrm[2 * i] = -dz; // (to the right of the way the line is drawn)
        r.nrm[2 * i + 1] = dx;
        pts.push([li, ri, i, p[2 * i], p[2 * i + 1], dx, dz]);
      }
    }),
  );
  LANE_R.forEach((R, which) => {
    const cell = R, grid = new Map();
    const key = (x, z) => `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
    for (const q of pts) {
      const k = key(q[3], q[4]);
      (grid.get(k) || grid.set(k, []).get(k)).push(q);
    }
    for (const q of pts) {
      const [li, ri, i, x, z, dx, dz] = q;
      const gx = Math.floor(x / cell), gz = Math.floor(z / cell);
      const best = new Map(); // other line -> [dist², signed offset across]
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (const o of grid.get(`${gx + a},${gz + b}`) || []) {
            if (o[0] === li) continue;
            const ex = o[3] - x, ez = o[4] - z, d2 = ex * ex + ez * ez;
            if (d2 > R * R) continue;
            const dot = dx * o[5] + dz * o[6];
            if (Math.abs(dot) < 0.85) continue; // crossing, not running beside
            const was = best.get(o[0]);
            if (!was || d2 < was[0]) best.set(o[0], [d2, -dz * ex + dx * ez, dot]);
          }
      if (!best.size) continue;
      // across the way this line runs (its normal), others by their offset. Lines on the same track (closer
      // than TIE) in a fixed order: in the frame of the one listed first, the later one is on its right
      // (so both of a pair agree, whichever way each is drawn)
      const all = [[0, li]];
      for (const [l, [, s, dot]] of best) {
        const side = l > li ? 1 : dot > 0 ? -1 : 1;
        all.push([Math.abs(s) < TIE ? side * 1e-3 + (dot > 0 ? 1 : -1) * l * 1e-6 : s, l]);
      }
      all.sort((p1, p2) => p1[0] - p2[0]);
      const rank = all.findIndex((e) => e[1] === li);
      lines[li].runs[ri][which ? 'l2' : 'l1'][i] = rank - (all.length - 1) / 2;
    }
  });
  // smoothed along each line, so a line eases into its lane
  for (const l of lines)
    for (const r of l.runs)
      for (const k of ['l1', 'l2']) {
        // (a median first: a lane that flips for a point or two is noise, not a change of side)
        const v = r[k], n = v.length, med = new Array(n), s = new Array(n);
        for (let i = 0; i < n; i++) {
          const w = v.slice(Math.max(0, i - 5), Math.min(n, i + 6)).sort((a, b) => a - b);
          med[i] = w[w.length >> 1];
        }
        for (let i = 0; i < n; i++) {
          let sum = 0, c = 0;
          for (let j = Math.max(0, i - 3); j <= Math.min(n - 1, i + 3); j++) sum += med[j], c++;
          s[i] = sum / c;
        }
        r[k] = s;
      }
}

// ---------------------------------------------------------------- the engine
export class MapEngine {
  // post(msg, transfer): to the page; canvas(w, h): a 2D canvas to draw on; image(canvas): what is sent
  constructor(post, canvas, image) {
    this.post = post;
    this.canvas = canvas;
    this.image = image;
    this.queue = [];
    this.sources = new Map(); // key -> { key, kind, url, ox, oz, box, layer, state: 'idle'|'loading'|'ready'|'failed', minus }
    this.loads = 0;
    this.running = false;
    this.recent = new Map(); // piece -> when it was sent
  }
  async onMessage(m) {
    try {
      if (m.t === 'init') await this.init(m);
      else if (m.t === 'want') {
        // (a piece sent a moment ago may not have reached the page when it asked again)
        const now = Date.now();
        this.queue = m.list.filter((k) => !(now - (this.recent.get(k) || -1e9) < 400));
        this.pump();
      }
    } catch (err) {
      this.post({ t: 'error', msg: String(err?.stack || err) });
    }
  }
  async fetchJson(url) {
    try {
      const r = await fetch(url);
      if (!r.ok || !/json/.test(r.headers.get('content-type') || '')) return null;
      return await r.json();
    } catch {
      return null;
    }
  }
  async init(m) {
    this.districts = m.districts;
    this.home = m.home; // (the district the far city's file is cut round: drawn in full at every level)
    for (const d of m.districts) this.sources.set(d.key, { ...d, kind: 'district', state: 'idle' });
    // the tiles: those not all inside districts, each with the districts' boxes it must leave to them
    const tiles = [];
    const index = m.tiles ? await this.fetchJson(m.tiles.index) : null;
    if (index?.tiles && index.schema === 'tokyo-tile/1') {
      const { x: sx, z: sz } = m.tiles.shift;
      for (const [rk, region] of Object.entries(index.regions || {}))
        for (const id of region.tiles) {
          const t = index.tiles[id];
          if (!t) continue;
          const cover = Object.values(t.coverage || {}).reduce((s, v) => s + v, 0);
          if (cover >= 0.995) continue;
          const box = { x0: t.bbox.x0 + sx, x1: t.bbox.x1 + sx, z0: t.bbox.z0 + sz, z1: t.bbox.z1 + sz };
          const minus = m.districts.filter((d) => overlap(d.box, box)).map((d) => d.box);
          const s = { key: `tile-${id}`, id, region: rk, kind: 'tile', url: m.tiles.index.replace(/index\.json$/, `${id}.json`), ox: sx, oz: sz, box, minus, state: 'idle' };
          this.sources.set(s.key, s);
          tiles.push({ key: s.key, id, region: rk, box });
        }
      for (const [rk, region] of Object.entries(index.regions || {}))
        if (region.transit?.file) {
          const bs = tiles.filter((t) => t.region === rk).map((t) => t.box);
          if (!bs.length) continue;
          m.transit.push({ url: m.tiles.index.replace(/index\.json$/, region.transit.file), ox: sx, oz: sz, box: { x0: Math.min(...bs.map((b) => b.x0)), x1: Math.max(...bs.map((b) => b.x1)), z0: Math.min(...bs.map((b) => b.z0)), z1: Math.max(...bs.map((b) => b.z1)) } });
        }
    }
    this.post({ t: 'tiles', tiles });
    // the railway and subway lines of everything
    const files = await Promise.all(m.transit.map(async (f) => ({ ...f, data: await this.fetchJson(f.url) })));
    const net = mergeNetwork(files);
    this.post({ t: 'network', ...net });
    // the backdrop
    const far = m.far ? await this.fetchJson(m.far.url) : null;
    this.far = far ? farLayer(far, m.far.ox, m.far.oz) : null;
    this.ready = true;
    this.pump();
  }

  // the playable boxes a piece meets
  boxesIn(x0, z0, x1, z1) {
    const out = [];
    for (const s of this.sources.values()) if (s.box.x0 < x1 && s.box.x1 > x0 && s.box.z0 < z1 && s.box.z1 > z0) out.push(s);
    // tiles first, then districts over them
    return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'tile' ? -1 : 1));
  }
  load(s) {
    if (s.state !== 'idle') return;
    s.state = 'loading';
    this.loads++;
    const t0 = performance.now();
    this.fetchJson(s.url).then((data) => {
      this.loads--;
      const t1 = performance.now();
      if (!data) {
        s.state = 'failed';
        this.post({ t: 'error', msg: `no ${s.url}` });
      } else {
        s.layer = cityLayer(data, s.ox, s.oz);
        s.state = 'ready';
        const places = s.layer.places;
        s.layer.places = null;
        this.recent.clear();
        this.post({ t: 'loaded', key: s.key, box: s.box, low: s.key === this.home, places, ms: [t1 - t0, performance.now() - t1] });
      }
      this.pump();
    });
  }
  // the next piece whose data is all here; fetches what the wanted pieces need (two at a time)
  async pump() {
    if (this.running || !this.ready) return;
    this.running = true;
    try {
      while (this.queue.length) {
        let pick = -1;
        for (let q = 0; q < this.queue.length; q++) {
          const [n, i, j] = this.queue[q].split(':').map(Number);
          const S = spanOf(n), need = this.boxesIn(i * S, j * S, (i + 1) * S, (j + 1) * S).filter((s) => n >= DETAIL || s.key === this.home);
          const waiting = need.filter((s) => s.state === 'idle' || s.state === 'loading');
          for (const s of waiting) if (s.state === 'idle' && this.loads < 2) this.load(s);
          if (!waiting.length && pick < 0) pick = q;
          if (pick >= 0 && this.loads >= 2) break;
        }
        if (pick < 0) break; // (a load will call pump again)
        const key = this.queue.splice(pick, 1)[0];
        const [n, i, j] = key.split(':').map(Number);
        const cv = this.canvas(PX, PX), t0 = performance.now();
        this.draw(cv.getContext('2d'), n, i, j);
        const image = await this.image(cv);
        this.post({ t: 'piece', key, image, ms: performance.now() - t0 }, [image]);
        this.recent.set(key, Date.now());
        if (this.recent.size > 600) this.recent.clear();
        // (a breath between pieces, so a new want list can come in)
        await new Promise((r) => setTimeout(r, 0));
      }
    } finally {
      this.running = false;
    }
  }

  draw(ctx, n, i, j) {
    const ppm = ppmOf(n), S = spanOf(n), x0 = i * S, z0 = j * S, x1 = x0 + S, z1 = z0 + S;
    const px = 1 / ppm; // metres per pixel
    const m = 30 * px; // (a margin, so lines and outlines just outside still reach in)
    const X0 = x0 - m, Z0 = z0 - m, X1 = x1 + m, Z1 = z1 + m;
    ctx.setTransform(ppm, 0, 0, ppm, -x0 * ppm, -z0 * ppm);
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.fillStyle = OUT.bg;
    ctx.fillRect(x0, z0, S, S);
    const far = this.far;
    const fill = (shapes, c) => {
      ctx.beginPath();
      for (const k of shapes.within(Math.max(X0, c.x0 - m), Math.max(Z0, c.z0 - m), Math.min(X1, c.x1 + m), Math.min(Z1, c.z1 + m))) shapes.path(ctx, k, true);
      ctx.fill('evenodd');
    };
    const ground = (style, clip) => {
      if (!far) return;
      ctx.fillStyle = style.green;
      fill(far.green, clip);
      ctx.fillStyle = style.water;
      fill(far.water, clip);
      // the big roads
      ctx.strokeStyle = style === OUT ? OUT.road : IN.farRoad;
      for (const k of far.roads.within(clip.x0 - m, clip.z0 - m, clip.x1 + m, clip.z1 + m)) {
        ctx.lineWidth = Math.max(0.6 * px, far.roads.a[k] * (style === OUT ? 0.5 : 0.7));
        ctx.beginPath();
        far.roads.path(ctx, k, false);
        ctx.stroke();
      }
      ctx.fillStyle = style === OUT ? OUT.bld : IN.farBld;
      ctx.beginPath();
      for (const k of far.buildings.within(Math.max(X0, clip.x0 - m), Math.max(Z0, clip.z0 - m), Math.min(X1, clip.x1 + m), Math.min(Z1, clip.z1 + m))) far.buildings.path(ctx, k, true);
      ctx.fill();
    };
    ground(OUT, { x0, z0, x1, z1 });
    // the playable places: in full where loaded (always at DETAIL and up), else the far city a little brighter
    for (const s of this.boxesIn(x0, z0, x1, z1)) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(s.box.x0, s.box.z0, s.box.x1 - s.box.x0, s.box.z1 - s.box.z0);
      for (const b of s.minus || []) ctx.rect(b.x1, b.z0, b.x0 - b.x1, b.z1 - b.z0); // (the other way round: a hole)
      ctx.clip('evenodd');
      ctx.fillStyle = IN.bg;
      ctx.fillRect(x0, z0, S, S);
      const L = s.state === 'ready' && (n >= DETAIL || s.key === this.home) ? s.layer : null;
      if (!L) {
        ground(IN, s.box);
        ctx.restore();
        continue;
      }
      for (const k of L.areas.within(X0, Z0, X1, Z1)) {
        const kind = L.areas.a[k];
        ctx.fillStyle = kind === 1 ? IN.water : kind === 2 ? IN.pier : kind === 3 ? IN.plaza : IN.green;
        ctx.beginPath();
        L.areas.path(ctx, k, true);
        ctx.fill('evenodd');
      }
      ctx.fillStyle = IN.bld;
      ctx.beginPath();
      for (const k of L.buildings.within(X0, Z0, X1, Z1)) L.buildings.path(ctx, k, true);
      ctx.fill('evenodd');
      // footpaths faintly (only when close enough to tell), then the streets
      const R = L.roads;
      if (ppm >= 0.5) {
        ctx.strokeStyle = IN.foot;
        ctx.lineWidth = 0.7 * px;
        ctx.beginPath();
        for (const k of R.within(X0, Z0, X1, Z1)) if (R.a[2 * k] !== 0) R.path(ctx, k, false);
        ctx.stroke();
      }
      ctx.strokeStyle = IN.street;
      const minW = Math.min(1.2, Math.max(0.45, ppm * 2.4)) * px;
      for (const k of R.within(X0, Z0, X1, Z1)) {
        if (R.a[2 * k] !== 0) continue;
        ctx.lineWidth = Math.max(minW, R.a[2 * k + 1] * 0.75);
        ctx.beginPath();
        R.path(ctx, k, false);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}
const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1;
