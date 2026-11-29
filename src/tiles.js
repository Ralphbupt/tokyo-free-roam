// The land between the districts in full detail: 1 km tiles (public/tiles/v1, docs/TILES.md) loaded around the
// player while flying, and let go behind. Each tile is built exactly as a district is (district.js), from a
// file of the same shape, so it has the district's buildings, streets, trees, lights, traffic and solids.
//
// Where: the tiles are cut in one world frame (tools/world.mjs). The session's frame is the first district's
// (datasets.js), and the other districts are placed in it by a plain shift, which leaves each of them up to
// about half a metre off where the world frame has it (docs/TILES.md, "District to world"). So the tiles are
// placed by a plain shift too, one per region (all of a region's tiles share it, so their seams meet
// exactly), chosen to sit best against the districts the region touches as those are placed in this session:
// what is left is at most about a metre along a tile-district edge (measured: 0.2 to 1.1 m by start district).
//
// Overlaps: a tile never draws what lies inside a district's box (whether that district is loaded or not;
// the tile's buildings, trees, furniture and lights there are left out when it is built: district.js
// excludeBoxes). The far city (far-city.js) keeps those places in that district's bucket only, so they show
// as far city until the district itself comes. The rest of a tile's box is the tile's bucket in the far city,
// hidden while the tile is shown. A tile wholly inside districts is never loaded.
//
// How much: tiles and districts share one budget, the bytes of their city files: no more than the two
// largest districts' together, which is the most stage B ever held (two districts); a tile's cost is weighted
// up to hold that in measured heap and geometry too (tileDatasets). Nearer things come
// first: a tile loads if it fits, or if tiles or districts (not the one the player is in) at least TILE_SWAP
// further off can make room; a district (main.js) evicts tiles further off than itself to fit.
//
// Missing tiles (a fork, a dev copy without `npm run data:pull`): loadTileIndex() gives null and nothing here runs.

import { DATASETS, boxIn, boxDistance, offsetIn } from './datasets.js';
import { District } from './district.js';

export const TILE_LOAD = 1200, TILE_KEEP = 2000, TILE_SWAP = 150; // m from the tile's box; m nearer to evict
const TILE_FIXED = 2.5e5; // (bytes-equivalent each tile costs over its files: see cost below)
const BASE = '/tiles/v1';

// public/tiles/v1/index.json, or null (absent: the host's HTML fallback, a 404, a parse error)
export async function loadTileIndex() {
  try {
    const res = await fetch(`${BASE}/index.json`);
    if (!res.ok || !/json/.test(res.headers.get('content-type') || '')) return null;
    const index = await res.json();
    return index?.schema === 'tokyo-tile/1' && index.tiles ? index : null;
  } catch {
    return null;
  }
}

// The shift (x, z) that takes a region's world-frame metres into the session frame (frame: the first
// district's dataset), fitted against the districts the region's tiles overlap as they are placed this session.
function regionShift(index, region, frameDs) {
  const xs = [], zs = [];
  for (const key of region.tiles) {
    const t = index.tiles[key];
    if (!t) continue;
    for (const dk of Object.keys(t.coverage || {})) {
      const T = index.districts[dk], ds = DATASETS.find((d) => d.key === dk);
      if (!T || !ds) continue;
      const o = offsetIn(frameDs, ds);
      // a world point x sits at (x - bx) / a in that district's own metres, which it places at + o.x
      for (const x of [t.bbox.x0, t.bbox.x1]) xs.push((x - T.bx) / T.a + o.x - x);
      zs.push(o.z - T.bz);
    }
  }
  if (!xs.length) {
    // a region touching no district: the session frame's own transform at the region's middle
    const T = index.districts[frameDs.key];
    let cx = 0, n = 0;
    for (const key of region.tiles) if (index.tiles[key]) { cx += (index.tiles[key].bbox.x0 + index.tiles[key].bbox.x1) / 2; n++; }
    cx /= n || 1;
    return { x: (cx - T.bx) / T.a - cx, z: -T.bz };
  }
  const mid = (v) => (Math.min(...v) + Math.max(...v)) / 2;
  return { x: mid(xs), z: mid(zs) };
}

// Every tile as a dataset for District: { key, files, bounds (its own metres), place (its shift), tile }
export function tileDatasets(index, frameDs) {
  if (!index || !index.districts?.[frameDs.key]) return [];
  const out = [];
  for (const [rk, region] of Object.entries(index.regions || {})) {
    const shift = regionShift(index, region, frameDs);
    for (const id of region.tiles) {
      const t = index.tiles[id];
      if (!t) continue;
      const cover = Object.values(t.coverage || {}).reduce((s, v) => s + v, 0);
      if (cover >= 0.995) continue; // all of it is districts'
      out.push({
        key: `tile-${id}`, id, region: rk, tile: true, files: `${BASE}/${id}`,
        bounds: { ...t.bbox }, place: { x: shift.x, z: shift.z },
        // what it costs to hold, in the districts' measure (their city files' bytes). Calibrated on JS heap and
        // geometry after GC: a tile holds more per byte than a district (what every built place has whatever
        // its size), and its part inside districts saves only half (the file is read whole)
        cost: (t.files?.city?.bytes || 5e5) * (1 - 0.5 * Math.min(1, cover)) + TILE_FIXED,
      });
    }
  }
  return out;
}

// The tiles' boxes for the far city (far-city.js buckets), in the given district's metres: each with the
// districts' boxes it must not claim (those places stay the district's).
export function farTileBoxes(tiles, wframe, d) {
  const districtBoxes = DATASETS.map((ds) => boxIn(wframe, ds));
  const local = (b) => ({ x0: b.x0 - d.offset.x, x1: b.x1 - d.offset.x, z0: b.z0 - d.offset.z, z1: b.z1 - d.offset.z });
  return tiles.map((ds) => {
    const b = boxOf(ds);
    return { key: ds.key, box: local(b), minus: districtBoxes.filter((x) => overlaps(x, b)).map(local) };
  });
}
export const boxOf = (ds) => ({ x0: ds.bounds.x0 + ds.place.x, x1: ds.bounds.x1 + ds.place.x, z0: ds.bounds.z0 + ds.place.z, z1: ds.bounds.z1 + ds.place.z });
const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1;

// Bytes of a district's city file (the production build tells; else a typical size).
export function districtCost(key) {
  // eslint-disable-next-line no-undef
  const b = typeof __CITY_BYTES__ !== 'undefined' ? __CITY_BYTES__[key]?.json : 0;
  return b || 3.5e6;
}
// the most stage B held: its two largest districts
export function streamBudget() {
  const c = DATASETS.map((ds) => districtCost(ds.key)).sort((a, b) => b - a);
  return (c[0] || 0) + (c[1] || 0);
}

// The streaming of tiles. ctx (main.js): { wframe, shared, slice() -> a frame slicer, fetchBinary, warm(d),
// arrive(d) (into the scene, with its fade), leave(d, done) (out, with its fade), districts() (loaded or
// loading), districtBusy() (a district or far city is being built), districtWanted() }
export class TileStream {
  constructor(datasets, ctx) {
    this.all = datasets;
    this.ctx = ctx;
    this.tiles = []; // District objects: loading, ready (shown) or leaving
    this.loading = null;
    this.log = [];
    this.budget = streamBudget();
    this._boxes = new Map(datasets.map((ds) => [ds.key, boxOf(ds)]));
  }
  note(msg) {
    this.log.push([Math.round(performance.now()), msg]);
    if (this.log.length > 400) this.log.shift();
  }
  busy() {
    return !!this.loading;
  }
  count() {
    return this.tiles.filter((t) => t.state === 'ready').length;
  }
  shown() {
    return this.tiles.filter((t) => t.state === 'ready' && t.shown);
  }
  dist(ds, p) {
    return boxDistance(this._boxes.get(ds.key), p.x, p.z);
  }
  used() {
    let c = 0;
    for (const d of this.ctx.districts()) c += districtCost(d.key);
    for (const t of this.tiles) if (t.state !== 'gone') c += t.ds.cost;
    return c;
  }
  // Make room for `cost` by letting go what is further than `than` m, furthest first: tiles, and (for a tile,
  // withDistricts) districts other than the one the player is in (ctx.districtVictims). Nothing goes unless
  // enough can. True if it fits now.
  makeRoom(cost, than, p, withDistricts = false, dry = false) {
    let free = this.budget - this.used();
    if (free >= cost) return true;
    const victims = this.tiles.filter((t) => t.state === 'ready' && t.shown && this.dist(t.ds, p) > than)
      .map((t) => ({ dist: this.dist(t.ds, p), cost: t.ds.cost, go: () => this.release(t, 'room') }));
    if (withDistricts) for (const v of this.ctx.districtVictims(p)) if (v.dist > than) victims.push(v);
    victims.sort((a, b) => b.dist - a.dist);
    let can = free;
    for (const v of victims) can += v.cost;
    if (can < cost) return false;
    if (dry) return true;
    for (const v of victims) {
      if (free >= cost) break;
      free += v.cost;
      v.go();
    }
    return true;
  }
  release(t, why) {
    if (t.state === 'loading') {
      t.state = 'gone';
      return;
    }
    if (!t.shown) return;
    t.shown = false;
    this.note(`release ${t.key} (${why})`);
    this.ctx.leave(t, () => {
      const i = this.tiles.indexOf(t);
      if (i >= 0) this.tiles.splice(i, 1);
    });
  }
  // every 0.25 s (main.js streamWorld): p, the player in world metres
  update(p) {
    // let go what is far behind
    for (const t of [...this.tiles]) if (t.shown && this.dist(t.ds, p) > TILE_KEEP) this.release(t, 'far');
    const density = this.ctx.density();
    for (const t of this.shown()) this.trafficShare(t, p, density);
    if (this.loading && this.dist(this.loading.ds, p) > TILE_KEEP) this.loading.state = 'gone';
    if (this.loading || this.ctx.districtBusy() || this.ctx.districtWanted()) return;
    const want = this.all.filter((ds) => !this.tiles.some((t) => t.key === ds.key) && this.dist(ds, p) < TILE_LOAD).sort((a, b) => this.dist(a, p) - this.dist(b, p))[0];
    if (!want) return;
    if (!this.makeRoom(want.cost, this.dist(want, p) + TILE_SWAP, p, true)) return;
    this.load(want);
  }
  async load(ds) {
    const { wframe, shared, fetchBinary } = this.ctx;
    const t = new District(ds, wframe);
    this.tiles.push(t);
    this.loading = t;
    const t0 = performance.now();
    this.note(`load ${ds.key}`);
    try {
      // what lies inside a district's box is that district's, loaded or not
      const box = this._boxes.get(ds.key);
      const exclude = DATASETS.map((x) => ({ key: x.key, box: boxIn(wframe, x) })).filter((e) => overlaps(e.box, box));
      await t.load({ shared, exclude, standIns: false, slice: this.ctx.slice(), fetchBinary });
      await this.ctx.warm(t);
      if (t.state !== 'ready') throw new Error('cancelled');
      t.shown = true;
      await this.ctx.arrive(t);
      this.note(`ready ${ds.key} ${Math.round(performance.now() - t0)} ms`);
    } catch (err) {
      if (err.message !== 'cancelled') console.warn('tile', ds.key, err);
      else this.note(`cancelled ${ds.key}`);
      const i = this.tiles.indexOf(t);
      if (i >= 0) this.tiles.splice(i, 1);
      t.shown = false;
      t.dispose(this.ctx.scene);
    } finally {
      if (this.loading === t) this.loading = null;
    }
  }
  // per frame: the tiles' traffic as dense as a district's, not each tile as dense as a whole district
  // (a Traffic fills its disc around the focus wherever it has roads: traffic.js)
  trafficShare(t, focus, density) {
    const r = 420 + Math.min(Math.max(focus.y, 0), 500) * 0.8, b = t.box;
    // the part of the disc over the tile, on a 6 x 6 grid
    let n = 0;
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 6; j++) {
        const x = focus.x + ((i + 0.5) / 6 - 0.5) * 2 * r, z = focus.z + ((j + 0.5) / 6 - 0.5) * 2 * r;
        if ((x - focus.x) ** 2 + (z - focus.z) ** 2 <= r * r && x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1) n++;
      }
    t.traffic.density = density * Math.min(1, n / 28.3); // (28.3 of the 36 cells lie in the disc)
  }
}
