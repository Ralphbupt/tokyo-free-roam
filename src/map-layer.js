// The map's pieces on the page: asks src/map-engine.js (in a worker when it can draw there) for the pieces a
// map needs, keeps what comes back, and draws them. Both maps (src/nav.js) share it: the round minimap asks
// for the pieces round the player, the big map for what it shows. Nothing runs until a map first asks, and
// nothing runs per frame but drawing pieces already made (a handful of images).
//
//   const layer = new MapLayer(init)          init: the engine's init message (map-engine.js)
//   layer.draw(ctx, view, ppm, who)           ctx set up in metres; view [x0, z0, x1, z1]; ppm: device pixels
//                                             per metre; who: 'big' | 'mini' (each one's wanted pieces)
//   layer.onChange = () => {}                 a piece arrived (draw again)
//   layer.onNetwork = (net) => {}             the merged railway network ({ lines, stations })
//   layer.onTiles = (tiles) => {}             the tiles' boxes
//   layer.onPlaces = (key, places) => {}      a district's or tile's named places, once its file is read

import { MapEngine, PX, MAX_LEVEL, DETAIL, ppmOf, spanOf } from './map-engine.js';

const CAP = 170; // pieces kept (256 x 256: 0.26 MB each)
const KEEP_CLOSED = 48; // pieces kept once the big map closes

export class MapLayer {
  constructor(init) {
    this.init = init;
    this.cache = new Map(); // 'n:i:j' -> { img, n, i, j, used }
    this.asked = new Set();
    this.wants = { big: [], mini: [] };
    this.sent = '';
    this.sentAt = this.gotAt = 0;
    this.use = 0;
    this.onChange = this.onNetwork = this.onTiles = this.onPlaces = () => {};
    this.engine = null;
    this.stats = { pieces: 0, ms: 0, loads: [] }; // (what the engine has done: tools)
  }

  start() {
    if (this.engine) return;
    const on = (m) => this._on(m);
    let worker = null;
    try {
      const probe = typeof OffscreenCanvas !== 'undefined' && new OffscreenCanvas(1, 1);
      if (probe && probe.getContext('2d') && probe.transferToImageBitmap) {
        worker = new Worker(new URL('./map-worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = (e) => on(e.data);
        worker.onerror = (e) => console.warn('map worker', e.message);
      }
    } catch {
      worker = null;
    }
    if (worker) this.engine = { send: (m) => worker.postMessage(m) };
    else {
      // (no drawing in a worker here: the same engine on the page, a piece between frames)
      const eng = new MapEngine(
        (m) => setTimeout(() => on(m)),
        (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }),
        (cv) => cv,
      );
      this.engine = { send: (m) => setTimeout(() => eng.onMessage(m)) };
    }
    this.engine.send(this.init);
  }

  _on(m) {
    if (m.t === 'piece') {
      this.stats.pieces++;
      this.gotAt = performance.now();
      this.stats.ms += m.ms || 0;
      const [n, i, j] = m.key.split(':').map(Number);
      this.asked.delete(m.key);
      this.cache.set(m.key, { img: m.image, n, i, j, used: this.use });
      this._trim(CAP);
      this.onChange();
    } else if (m.t === 'loaded') {
      this.stats.loads.push([m.key, ...(m.ms || []).map(Math.round)]);
      // pieces drawn without it, before it came: again
      const b = m.box;
      if (m.low) for (const [k, p] of this.cache) {
        if (p.n >= DETAIL) continue;
        const S = spanOf(p.n);
        if (p.i * S < b.x1 && (p.i + 1) * S > b.x0 && p.j * S < b.z1 && (p.j + 1) * S > b.z0) this._drop(k);
      }
      this.onPlaces(m.key, m.places);
      this.onChange();
    } else if (m.t === 'network') this.onNetwork(m);
    else if (m.t === 'tiles') this.onTiles(m.tiles);
    else if (m.t === 'error') console.warn('map', m.msg);
  }
  _drop(k) {
    const p = this.cache.get(k);
    p?.img.close?.();
    this.cache.delete(k);
  }
  _trim(cap) {
    if (this.cache.size <= cap) return;
    const old = [...this.cache].sort((a, b) => a[1].used - b[1].used);
    for (let i = 0; i < old.length - cap; i++) this._drop(old[i][0]);
  }
  // the big map closed: keep only the most recently drawn
  trim() {
    this._trim(KEEP_CLOSED);
    this.wants.big = [];
    this._send();
  }

  // the level for ppm device pixels per metre: the first whose pieces are at most a little enlarged
  level(ppm) {
    for (let n = 0; n <= MAX_LEVEL; n++) if (ppmOf(n) >= ppm * 0.75) return n;
    return MAX_LEVEL;
  }

  draw(ctx, view, ppm, who) {
    this.start();
    this.use++;
    const n = this.level(ppm);
    const [vx0, vz0, vx1, vz1] = view, cx = (vx0 + vx1) / 2, cz = (vz0 + vz1) / 2;
    const range = (lvl) => {
      const S = spanOf(lvl);
      return [Math.floor(vx0 / S), Math.floor(vz0 / S), Math.floor(vx1 / S), Math.floor(vz1 / S), S];
    };
    // what is missing at this level (nearest the middle first), and a coarse level to show meanwhile
    const missing = [];
    const [i0, j0, i1, j1, S] = range(n);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const k = `${n}:${i}:${j}`;
        if (!this.cache.has(k)) missing.push([k, ((i + 0.5) * S - cx) ** 2 + ((j + 0.5) * S - cz) ** 2]);
      }
    missing.sort((a, b) => a[1] - b[1]);
    const want = [];
    if (missing.length && n > 0) {
      const fb = Math.max(0, Math.min(n - 1, DETAIL - 1));
      const [a0, b0, a1, b1] = range(fb);
      for (let j = b0; j <= b1; j++) for (let i = a0; i <= a1; i++) if (!this.cache.has(`${fb}:${i}:${j}`)) want.push(`${fb}:${i}:${j}`);
    }
    for (const [k] of missing) want.push(k);
    this.wants[who] = want;
    this._send();
    // draw: coarser levels underneath only where this level is not all here yet
    ctx.imageSmoothingEnabled = true;
    const from = missing.length ? Math.max(0, n - 4) : n;
    for (let lvl = from; lvl <= n; lvl++) {
      const [a0, b0, a1, b1, s] = range(lvl);
      for (let j = b0; j <= b1; j++)
        for (let i = a0; i <= a1; i++) {
          const p = this.cache.get(`${lvl}:${i}:${j}`);
          if (!p) continue;
          p.used = this.use;
          // (a hair over a piece's size, so no seam shows between pieces)
          ctx.drawImage(p.img, i * s, j * s, s + s / PX * 0.5, s + s / PX * 0.5);
        }
    }
    return missing.length === 0;
  }

  _send() {
    if (this._pending) return;
    this._pending = true;
    queueMicrotask(() => {
      this._pending = false;
      const list = [...new Set([...this.wants.big, ...this.wants.mini])].slice(0, 160);
      const s = list.join(','), now = performance.now();
      // (the same list again only if nothing has come for a while: the engine may have let one go)
      if (s === this.sent && !(list.length && now - this.sentAt > 1500 && now - this.gotAt > 1500)) return;
      this.sent = s;
      this.sentAt = now;
      this.engine.send({ t: 'want', list });
    });
  }
}
