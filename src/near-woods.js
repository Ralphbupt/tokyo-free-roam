// Real trees on the far city's wooded ground near the viewer.
//
// The far city (far-city.js) lays a height field of crowns over its woods and parks: from a few hundred metres
// up and away it reads as forest, but close up, where no district or tile has been built (the user flew down
// beside the palace moat, 2026-12-16), it was a smooth dark-green hill over the road. So within NEAR_REACH of
// the viewer the field is swapped for trees: the game's own (trees.js: leaf geometry close by, impostors
// further), one on each wooded grid point of the field, as tall as the field is there. The field sinks into
// the ground between NEAR_SINK[0] and NEAR_SINK[1] from where the trees were planted round, and is not drawn
// inside the first radius (far-city.js sinkNear), so the trees take over before anyone is close enough to
// see the field as a shape.
//
// No tree stands on a road or its pavement: the far city's main roads and the roads of every district and
// tile drawn now (they run on past their boxes) keep a clear strip. Nor where a district or tile is drawn in
// full (those have their own trees): the same buckets the field is hidden by (far-city.js showFarCity).
//
// Cost: one planting round a point, made again when the viewer has gone NEAR_MOVE from it (or what is drawn
// in full changed), in steps of a few ms between frames (steps.js), shown in one frame when done. Nothing per
// frame but the trees' own update and a distance check.
import * as THREE from 'three';
import { Trees } from './trees.js';
import { KIND } from './tree-kinds.js';
import { pauses } from './steps.js';

export const NEAR_REACH = 470; // m round the planting point that get trees
export const NEAR_SINK = [300, 420]; // m: the field is gone inside the first, whole from the second
export const NEAR_MOVE = 110; // m the viewer may go before the planting is made again round them
const SPECIES_HEIGHT = 13; // m: a tree of size 1 (camphor and zelkova, the woods' usual trees)
const CLEAR = 4.5; // m past a road's edge kept free of trunks (the pavement), plus a share of the crown
const PATH = 2.5; // m: half widths below this are footpaths, which run through woods
const SEG_CELL = 32; // m: the cells road pieces are sorted into while planting
// far-city.js CANOPY index (green kind) -> tree kind (tree-kinds.js)
const KIND_OF = [KIND.wood, KIND.park, KIND.park, KIND.park, KIND.forest];

const hash = (a, b) => {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
};
const inside = (b, x, z) => x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1;

export class NearWoods {
  // root: the far city's group (placed at offset); grid: far-city.js farCanopy's; material: the crowns' (its
  // uNear); roads: far.roads ({ w, n, p }); bounds: the far city's own district box; boxes: its buckets' boxes
  // (far-city.js addFarCity); offset: the far city's place in the world. From main.js: slice() (wait for the
  // next frame), view(camera) (the camera moved into the far city's frame, as district.js LocalCamera),
  // lines() ([{ roads, ox, oz }]: the roads of what is drawn in full now, with their places in the world).
  constructor({ root, grid, material, roads, bounds, boxes, offset, slice = null, view = null, lines = () => [] }) {
    Object.assign(this, { grid, material, roads, bounds, boxes, offset, slice, view, lines });
    this.holder = new THREE.Group();
    this.holder.name = 'Near woods';
    root.add(this.holder);
    this.on = true;
    this.shownKey = '';
    this.shown = new Set();
    this.current = null; // { trees, scene, x, z, key }: the planting drawn now
    this.building = false;
    this.dead = false;
    this.stats = { builds: 0, trees: 0, ms: 0 };
  }

  // from far-city.js showFarCity: the far city on or off, and the keys of what is drawn in full
  show(on, shown) {
    this.on = on;
    this.holder.visible = on;
    const key = [...shown].sort().join(',');
    if (key !== this.shownKey) {
      this.shownKey = key;
      this.shown = new Set(shown);
      this.stale = true;
    }
    if (!on) this._sink(null);
    else if (this.current) this._sink(this.current);
  }

  // per frame (main.js), the camera's position in the world
  update(cam) {
    if (this.dead || !this.on || this.building || !this.slice) return;
    const x = cam.x - this.offset.x, z = cam.z - this.offset.z, c = this.current;
    if (c && !this.stale && Math.hypot(x - c.x, z - c.z) < NEAR_MOVE) return;
    if (!c && !this.stale && this._quiet && Math.hypot(x - this._quiet.x, z - this._quiet.z) < NEAR_MOVE) return;
    this.stale = false;
    this.building = true;
    this._plant(x, z).catch((e) => console.warn('near woods:', e)).finally(() => (this.building = false));
  }

  // from main.js's render hook, with the scene's camera
  beforeRender(renderer, scene, camera, target) {
    const c = this.current;
    if (!c || !this.on || !c.scene.onBeforeRender || !this.view) return;
    c.scene.onBeforeRender(renderer, scene, this.view(camera), target);
  }

  // The trees round (x, z) (far city metres), made in steps; then swapped in for the ones before.
  async _plant(x, z) {
    const t0 = performance.now(), due = pauses(2.5), slice = this.slice;
    let spent = 0, mark = performance.now();
    const breathe = async () => {
      spent += performance.now() - mark;
      await slice();
      mark = performance.now();
    };
    const { gx0, gz0, SX, SZ, nx, nz, kind, height } = this.grid;
    const R = NEAR_REACH, shown = this.shown;
    const hidden = this.boxes.filter((b) => shown.has(b.key) && b.box.x0 < x + R && b.box.x1 > x - R && b.box.z0 < z + R && b.box.z1 > z - R);
    const covered = (px, pz) => hidden.some((b) => inside(b.box, px, pz) && !b.minus?.some((m) => inside(m, px, pz)));

    // the wooded grid points within reach, a little off the grid so no rows show
    const cand = [];
    const i0 = Math.max(0, Math.floor((x - R - gx0) / SX)), i1 = Math.min(nx - 1, Math.ceil((x + R - gx0) / SX));
    const j0 = Math.max(0, Math.floor((z - R - gz0) / SZ)), j1 = Math.min(nz - 1, Math.ceil((z + R - gz0) / SZ));
    for (let i = i0; i <= i1; i++) {
      if (due()) await breathe();
      for (let j = j0; j <= j1; j++) {
        const g = i * nz + j;
        if (height[g] <= 12) continue; // (1.5 m)
        const px = gx0 + i * SX + (hash(i * 5 + 2, j) - 0.5) * SX * 0.8, pz = gz0 + j * SZ + (hash(i, j * 5 + 2) - 0.5) * SZ * 0.8;
        const dx = px - x, dz = pz - z;
        if (dx * dx + dz * dz > R * R || inside(this.bounds, px, pz) || covered(px, pz)) continue;
        cand.push(px, pz, g);
      }
    }
    // the road pieces near here, in cells: the far city's main roads and those of everything drawn in full
    const segs = new Map(), wx0 = x - R - 40, wx1 = x + R + 40, wz0 = z - R - 40, wz1 = z + R + 40;
    const addSeg = (ax, az, bx, bz, hw) => {
      if (Math.max(ax, bx) + hw < wx0 || Math.min(ax, bx) - hw > wx1 || Math.max(az, bz) + hw < wz0 || Math.min(az, bz) - hw > wz1) return;
      const reach = hw + CLEAR + 6;
      const i0 = Math.floor((Math.min(ax, bx) - reach) / SEG_CELL), i1 = Math.floor((Math.max(ax, bx) + reach) / SEG_CELL);
      const j0 = Math.floor((Math.min(az, bz) - reach) / SEG_CELL), j1 = Math.floor((Math.max(az, bz) + reach) / SEG_CELL);
      const s = [ax, az, bx, bz, hw];
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++) {
          const k = i * 65536 + j;
          const list = segs.get(k);
          if (list) list.push(s);
          else segs.set(k, [s]);
        }
    };
    const { w, n, p } = cand.length ? this.roads : { w: [], n: [], p: [] }; // (no woods here: no need)
    for (let r = 0, at = 0; r < w.length; at += 2 * n[r], r++) {
      if (due()) await breathe();
      for (let i = 0; i + 1 < n[r]; i++) addSeg(p[at + 2 * i], p[at + 2 * i + 1], p[at + 2 * i + 2], p[at + 2 * i + 3], w[r] / 2);
    }
    for (const { roads, ox, oz } of cand.length ? this.lines() : []) {
      const dx = ox - this.offset.x, dz = oz - this.offset.z;
      for (let r = 0; r < (roads?.length || 0); r++) {
        if (due()) await breathe();
        const q = roads[r].p, hw = (roads[r].w || 6) / 2;
        for (let i = 0; i + 3 < q.length; i += 2) addSeg(q[i] + dx, q[i + 1] + dz, q[i + 2] + dx, q[i + 3] + dz, hw);
      }
    }
    // how far a trunk at (px, pz) is from clear of every road (<= 0: clear)
    const onRoad = (px, pz, crown) => {
      const list = segs.get(Math.floor(px / SEG_CELL) * 65536 + Math.floor(pz / SEG_CELL));
      if (!list) return false;
      for (const [ax, az, bx, bz, hw] of list) {
        const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
        let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ox = px - ax - dx * t, oz = pz - az - dz * t, clear = hw < PATH ? hw + 1 : hw + CLEAR + crown; // (a footpath through the wood: only off the path itself)
        if (ox * ox + oz * oz < clear * clear) return true;
      }
      return false;
    };

    // one tree on each of them clear of the roads, as tall as the field is there
    const data = [], kinds = [];
    for (let c = 0; c < cand.length; c += 3) {
      if (due()) await breathe();
      const px = cand[c], pz = cand[c + 1], g = cand[c + 2], h = height[g] / 8;
      if (onRoad(px, pz, h * 0.15)) continue;
      data.push(Math.round(px * 10) / 10, Math.round(pz * 10) / 10, Math.round(Math.min(1.6, Math.max(0.6, h / SPECIES_HEIGHT)) * 100) / 100);
      kinds.push(KIND_OF[kind[g] - 1] ?? KIND.wood);
    }
    if (this.dead) return;

    // the trees themselves (trees.js), in a scene of their own whose render hook this calls (beforeRender)
    let next = null;
    if (data.length) {
      const scene = { add: (o) => this.holder.add(o), onBeforeRender: null };
      const trees = new Trees(scene, new Float32Array(data), kinds, { shareShapes: true });
      await trees.loadModels();
      mark = performance.now();
      const gen = trees.buildSteps(due);
      for (let r = gen.next(); !r.done; r = gen.next()) {
        await breathe();
        if (this.dead) break;
      }
      trees.root.visible = false;
      next = { trees, scene, x, z, key: this.shownKey };
      if (this.dead) return free(next);
    }
    // swap: the new trees in, the field sunk round them, the old trees out, in one frame
    const old = this.current;
    this.current = next;
    this._quiet = next ? null : { x, z };
    if (next) next.trees.root.visible = true;
    this._sink(this.on ? next : null);
    if (old) free(old);
    spent += performance.now() - mark;
    this.stats = { builds: this.stats.builds + 1, cells: cand.length / 3, trees: data.length / 3, ms: Math.round(spent * 10) / 10, wall: Math.round(performance.now() - t0) };
  }

  _sink(c) {
    const u = this.material?.uniforms?.uNear?.value;
    if (!u) return;
    if (c) u.set(c.x + this.offset.x, c.z + this.offset.z, NEAR_SINK[0], NEAR_SINK[1]);
    else u.set(0, 0, -2, -1);
  }

  dispose() {
    this.dead = true;
    if (this.current) free(this.current);
    this.current = null;
    this._sink(null);
    this.holder.removeFromParent();
  }
}

// Free one planting: its own buffers and materials, never the tree shapes or atlases it shares with every
// other tree (trees.js shareShapes; the atlases are shared too).
function free({ trees }) {
  const shared = new Set();
  for (const b of trees.local || []) for (const x of [b.core, b.detail]) shared.add(x.source);
  const geos = new Set(), mats = new Set();
  trees.root?.traverse((o) => {
    if (!o.isMesh) return;
    if (o.isInstancedMesh) o.dispose();
    geos.add(o.geometry);
    mats.add(o.material);
  });
  for (const b of trees.local || [])
    for (const x of [b.core, b.detail]) {
      // (an instanced copy of a shared shape: let go of the shape's buffers before freeing the rest)
      const g = x.mesh.geometry;
      for (const name of Object.keys(x.source.attributes)) g.deleteAttribute(name);
      g.setIndex(null);
    }
  trees.root?.removeFromParent();
  for (const g of geos) g.dispose();
  for (const m of mats) m.dispose();
  trees.plane?.dispose();
}
