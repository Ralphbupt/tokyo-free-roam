// Finding your way: the round minimap, place search, the big map (T), and a route with a light beam at the
// destination. The railway and subway lines (transit.js) are drawn on both maps once they have loaded.

import { t, placeName, placeSub } from './i18n.js';
import * as THREE from 'three';
import { env } from './shaders.js';
import { norm, lineName } from './transit.js';

const S = 0.4; // map pixels per metre in the pre-drawn city map
const MARGIN = 400;
const AREA_FILL = { water: '#1b3c58', pier: '#3d434c', plaza: '#363c45' };

export class Nav {
  constructor(city, graph, scene) {
    this.city = city;
    this.graph = graph;
    this.dest = null;
    this.route = null;
    this.routeAge = 9;
    this.arrived = 0;
    this.searching = false;
    this.onOpen = () => {};
    this.onClose = () => {};

    this.canvas = document.getElementById('minimap');
    const px = Math.round(this.canvas.clientWidth * Math.min(window.devicePixelRatio || 1, 2)) || 380;
    this.canvas.width = this.canvas.height = px;
    this.ctx = this.canvas.getContext('2d');
    this.frame = 0;
    this._drawCityMap();
    this._makeBeacon(scene);
    this._wireSearch();
  }

  // ---------------------------------------------------------------- the city, drawn once from above
  _drawCityMap() {
    const b = this.city.meta.bounds;
    this.x0 = b.x0 - MARGIN;
    this.z0 = b.z0 - MARGIN;
    const map = document.createElement('canvas');
    map.width = Math.ceil((b.x1 - b.x0 + 2 * MARGIN) * S);
    map.height = Math.ceil((b.z1 - b.z0 + 2 * MARGIN) * S);
    const c = map.getContext('2d');
    c.fillStyle = '#2a2f37';
    c.fillRect(0, 0, map.width, map.height);
    const ring = (p) => {
      c.moveTo((p[0] - this.x0) * S, (p[1] - this.z0) * S);
      for (let i = 2; i < p.length; i += 2) c.lineTo((p[i] - this.x0) * S, (p[i + 1] - this.z0) * S);
      c.closePath();
    };
    const fill = (p, holes) => {
      c.beginPath();
      ring(p);
      if (holes) for (const h of holes) ring(h);
      c.fill('evenodd');
    };
    for (const a of this.city.areas) {
      c.fillStyle = AREA_FILL[a.k] || '#2b5236';
      fill(a.p, a.o);
    }
    c.fillStyle = '#434b58';
    for (const bd of this.city.buildings) if (!bd.m) fill(bd.p, bd.o);
    c.lineCap = c.lineJoin = 'round';
    for (const pass of [1, 0]) {
      // footpaths faintly first, then streets on top
      c.strokeStyle = pass ? 'rgba(170, 178, 190, 0.25)' : '#a3adbd';
      for (const r of this.city.roads) {
        if ((r.k === 0) === !!pass || r.k === 2) continue;
        c.lineWidth = pass ? 0.7 : Math.max(1.2, r.w * S * 0.75);
        c.beginPath();
        c.moveTo((r.p[0] - this.x0) * S, (r.p[1] - this.z0) * S);
        for (let i = 2; i < r.p.length; i += 2) c.lineTo((r.p[i] - this.x0) * S, (r.p[i + 1] - this.z0) * S);
        c.stroke();
      }
    }
    this.map = map;
  }

  // ---------------------------------------------------------------- destination beam
  _makeBeacon(scene) {
    const geo = new THREE.CylinderGeometry(7, 7, 900, 20, 1, true);
    geo.translate(0, 450, 0);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: env.uTime },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        varying float vH;
        void main() {
          vH = position.y / 900.0;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying float vH;
        void main() {
          float pulse = 0.75 + 0.25 * sin(uTime * 3.0 - vH * 30.0);
          float a = (0.12 + 0.5 * pow(1.0 - vH, 2.0)) * pulse;
          gl_FragColor = vec4(vec3(1.0, 0.8, 0.3) * a, 1.0);
        }`,
    });
    this.beacon = new THREE.Mesh(geo, mat);
    this.beacon.visible = false;
    this.beacon.frustumCulled = false;
    scene.add(this.beacon);
  }

  // ---------------------------------------------------------------- search
  // Names are compared without case, accents, spaces or punctuation, and with kanji in their simplified
  // forms (transit.js norm), so "omotesando" finds Omote-sando and 涩谷 finds 渋谷. A station is also found
  // by the lines that stop there (p.alias: 銀座線, Ginza Line, 银座线).
  find(query) {
    const q = norm(query);
    if (!q) return [];
    const hits = [];
    for (const p of this.city.places) {
      const names = (p._norm ||= [p.n, p.en, p.ja, p.zh].filter(Boolean).map(norm));
      let score = 0;
      names.forEach((s, i) => {
        if (s.startsWith(q)) score = Math.max(score, 100);
        else if (s.includes(q)) score = Math.max(score, i === 0 ? 50 : 60);
      });
      if (p.alias) for (const s of p.alias) {
        if (s.startsWith(q)) score = Math.max(score, 60);
        else if (q.length > 1 && s.includes(q)) score = Math.max(score, 35);
      }
      if (!score) continue;
      // the whole name typed: that place first (渋谷 -> 渋谷駅, before the towers called 渋谷 something)
      const st = p.station;
      if (names.includes(q) || (st && (st._norm ||= [st.ja, st.en, st.zh].map(norm)).includes(q))) score += 60;
      // famous places (the ones with a Chinese name, stations among them) and tall towers first, big
      // interchanges before small stations, short names before long ones
      const len = (p.en || p.n).length;
      hits.push({ p, score: score + (p.star || p.zh ? 45 : 0) + (p.pin ? 20 : 0) + Math.min(p.h || 0, 450) / 12 + (p.station ? Math.min(p.station.l.length, 6) : 0) - len * 0.15 });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, 8).map((h) => h.p);
  }

  // Another district becomes the one the player is in (flying across Tokyo: main.js): its map, its places,
  // its streets for routes. scene: where the destination beam goes (the district's group).
  setCity(city, graph, scene) {
    this.city = city;
    this.graph = graph;
    this.transit = null;
    this.setDestination(null);
    this.route = null;
    this._drawCityMap();
    if (scene && this.beacon.parent !== scene) scene.add(this.beacon);
    this.famous = this.city.places.filter((p) => p.pin && p.zh).slice(0, 3);
    this.relabel?.();
    if (this.mapOpen) this._drawBigMap();
  }

  // the railway and subway network (transit.js), once it has loaded: its stations become places to search for
  setTransit(transit) {
    this.transit = transit;
    transit.addPlaces(this.city.places);
  }

  _wireSearch() {
    const box = (this.box = document.getElementById('search'));
    const input = (this.input = document.getElementById('search-input'));
    const list = (this.list = document.getElementById('search-results'));
    let results = [], index = 0;
    // a few of this district's sights, as examples of what to type
    // (names in the chosen language, src/i18n.js; the search itself matches English, Japanese and Chinese)
    this.famous = this.city.places.filter((p) => p.pin && p.zh).slice(0, 3);
    const examples = () => this.famous.map(placeName).join(t('list.sep'));
    this.relabel = () => {
      input.placeholder = this.famous.length ? t('search.ph.ex', { ex: examples() }) : t('search.ph');
      render();
    };
    const render = () => {
      list.innerHTML = '';
      results.forEach((p, i) => {
        const li = document.createElement('li');
        if (i === index) li.className = 'on';
        const name = document.createElement('b');
        const sub = placeSub(p);
        name.textContent = sub ? `${placeName(p)}  ${sub}` : placeName(p);
        const info = document.createElement('span');
        info.textContent = p.h ? `${Math.round(p.h)} m` : '';
        li.append(name, info);
        // a station: the lines that stop there, each a coloured dot and its name
        if (p.station && p.station.lines.length) {
          li.classList.add('st');
          const lines = document.createElement('small');
          // (the line that was searched for first)
          const q = norm(input.value);
          const first = p.station.lines.filter((l) => [l.ja, l.en, l.zh].some((n) => norm(n).startsWith(q)));
          for (const l of new Set([...first, ...p.station.lines])) {
            const one = document.createElement('span');
            const dot = document.createElement('i');
            dot.style.background = l.c;
            one.append(dot, lineName(l, true));
            lines.append(one);
          }
          li.append(lines);
        }
        li.addEventListener('mousedown', (e) => {
          e.preventDefault();
          this.closeSearch(p);
        });
        list.append(li);
      });
      if (!results.length && input.value.trim()) {
        const li = document.createElement('li');
        li.className = 'none';
        li.textContent = this.famous.length ? t('search.none', { ex: examples() }) : t('search.none.plain');
        list.append(li);
      }
    };
    this.relabel();
    input.addEventListener('input', () => {
      results = this.find(input.value);
      index = 0;
      render();
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') this.closeSearch(null);
      else if (e.key === 'Enter') this.closeSearch(results[index] || null);
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        index = (index + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % Math.max(results.length, 1);
        render();
      }
    });
    input.addEventListener('keyup', (e) => e.stopPropagation());
    this._resetSearch = () => {
      results = [];
      index = 0;
      input.value = '';
      render();
    };
  }

  openSearch() {
    if (this.searching) return;
    this.searching = true;
    this.onOpen();
    this._resetSearch();
    this.box.classList.add('show');
    // focus after the key that opened the box has finished, so its letter is not typed into it
    setTimeout(() => this.input.focus(), 0);
  }

  closeSearch(place) {
    if (!this.searching) return;
    this.searching = false;
    this.box.classList.remove('show');
    this.input.blur();
    if (place) this.setDestination(place);
    this.onClose();
  }

  // ---------------------------------------------------------------- destination and route
  setDestination(place) {
    // (a station's place may stand in its building, for its label; place.go is the street spot beside it)
    if (place?.go) place = { ...place, x: place.go.x, z: place.go.z };
    this.dest = place;
    this.route = null;
    this.routeAge = 9;
    this.arrived = 0;
    this.beacon.visible = !!place;
    if (place) this.beacon.position.set(place.x, 0, place.z);
  }

  _nearestNode(x, z) {
    let best = null, bd = Infinity;
    for (const n of this.graph.nodes) {
      const d = (n.x - x) ** 2 + (n.z - z) ** 2;
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }

  // Shortest way along the streets. Driving obeys one-way streets; on foot or in the air it need not.
  _route(from, to, driving) {
    const nodes = this.graph.nodes, n = nodes.length;
    const a = this._nearestNode(from.x, from.z), b = this._nearestNode(to.x, to.z);
    if (!a || !b) return null;
    const dist = new Float32Array(n).fill(Infinity), done = new Uint8Array(n), via = new Array(n), prev = new Int32Array(n).fill(-1);
    dist[a.id] = 0;
    for (;;) {
      let u = -1, best = Infinity;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i] < best) { best = dist[i]; u = i; }
      if (u < 0 || u === b.id) break;
      done[u] = 1;
      for (const link of driving ? nodes[u].out : nodes[u].adj) {
        const v = link.to.id, d = best + link.edge.len;
        if (d < dist[v]) { dist[v] = d; prev[v] = u; via[v] = link; }
      }
    }
    if (dist[b.id] === Infinity) return null;
    const links = [];
    for (let v = b.id; v !== a.id; v = prev[v]) links.push(via[v]);
    links.reverse();
    const pts = [from.x, from.z];
    for (const link of links) {
      const p = link.edge.pts, count = p.length / 3;
      for (let i = 0; i < count; i++) {
        const j = link.forward ? i : count - 1 - i;
        pts.push(p[3 * j], p[3 * j + 1]);
      }
    }
    pts.push(to.x, to.z);
    return { pts, length: dist[b.id] };
  }

  // focus: { x, z } where the player (or their car) is. heading: which way "up" on the map should be.
  update(dt, focus, heading, altitude, driving, hudDest) {
    if (this.dest) {
      const d = Math.hypot(this.dest.x - focus.x, this.dest.z - focus.z);
      this.routeAge += dt;
      if (this.routeAge > 2.5) {
        this.routeAge = 0;
        this.route = this._route(focus, this.dest, driving);
      }
      const name = placeName(this.dest);
      hudDest.row.hidden = false;
      hudDest.text.textContent = `${name} · ${d >= 1000 ? (d / 1000).toFixed(1) + ' km' : Math.round(d) + ' m'}`;
      if (d < 45) {
        this.arrived = 4;
        this.arrivedName = name;
        this.setDestination(null);
      }
    } else if (this.arrived > 0) {
      this.arrived -= dt;
      hudDest.row.hidden = false;
      hudDest.text.textContent = t('nav.arrived', { name: this.arrivedName });
    } else hudDest.row.hidden = true;

    this.focus = focus;
    this.heading = heading;
    if (++this.frame % 2 === 0) this._drawMinimap(focus, heading, altitude);
    if (this.mapOpen && this.frame % 6 === 0) this._drawBigMap();
  }

  _drawMinimap(focus, heading, altitude) {
    const ctx = this.ctx, size = this.canvas.width, c = size / 2, rim = c - 3;
    const range = Math.min(1300, 230 + altitude * 1.3); // metres from the centre to the rim
    const k = rim / (range * S);
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.beginPath();
    ctx.arc(c, c, rim, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#2a2f37';
    ctx.fillRect(0, 0, size, size);
    ctx.translate(c, c);
    ctx.rotate(-heading);
    ctx.scale(k, k);
    ctx.drawImage(this.map, -(focus.x - this.x0) * S, -(focus.z - this.z0) * S);
    // the railway and subway lines (settings game.transit: off, maps, maps and city)
    if (this.transit && this.transit.mode !== 'off') {
      const r = range * 1.45;
      this.transit.drawLines(ctx, focus.x, focus.z, S, size / 190 / k, [focus.x - r, focus.z - r, focus.x + r, focus.z + r]);
    }
    if (this.route) {
      const p = this.route.pts;
      ctx.beginPath();
      ctx.moveTo((p[0] - focus.x) * S, (p[1] - focus.z) * S);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo((p[i] - focus.x) * S, (p[i + 1] - focus.z) * S);
      ctx.strokeStyle = '#ffd76a';
      ctx.lineWidth = (size / 60) / k;
      ctx.lineJoin = ctx.lineCap = 'round';
      ctx.stroke();
    }
    ctx.restore();

    // things drawn the right way up: destination pin (held at the rim when far), north mark, player arrow
    const cos = Math.cos(-heading), sin = Math.sin(-heading);
    if (this.dest) {
      const dx = (this.dest.x - focus.x) * S * k, dz = (this.dest.z - focus.z) * S * k;
      let sx = dx * cos - dz * sin, sy = dx * sin + dz * cos;
      const len = Math.hypot(sx, sy), max = rim - size * 0.045;
      if (len > max) { sx *= max / len; sy *= max / len; }
      ctx.beginPath();
      ctx.arc(c + sx, c + sy, size * 0.035, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd76a';
      ctx.fill();
      ctx.lineWidth = size * 0.012;
      ctx.strokeStyle = '#1a1f27';
      ctx.stroke();
    }
    ctx.font = `700 ${Math.round(size * 0.075)}px -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ff7a6a';
    ctx.fillText('N', c + sin * (rim - size * 0.07), c - cos * (rim - size * 0.07));
    ctx.beginPath();
    ctx.moveTo(c, c - size * 0.06);
    ctx.lineTo(c + size * 0.04, c + size * 0.045);
    ctx.lineTo(c, c + size * 0.022);
    ctx.lineTo(c - size * 0.04, c + size * 0.045);
    ctx.closePath();
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.lineWidth = size * 0.01;
    ctx.strokeStyle = '#1a1f27';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c, c, rim, 0, Math.PI * 2);
    ctx.lineWidth = size * 0.014;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.stroke();
  }

  // ---------------------------------------------------------------- the big map (T)
  // The whole district from above, with the railway and subway lines, the stations' names, where you are
  // and where you are going. Click a station (or any place on the map near one) to go there.
  openMap() {
    if (this.mapOpen || this.searching) return;
    if (!this.mapEl) this._makeBigMap();
    this.mapOpen = true;
    this.onOpen();
    this.mapEl.classList.add('show');
    this._fillLegend();
    this._drawBigMap();
  }

  closeMap(place) {
    if (!this.mapOpen) return;
    this.mapOpen = false;
    this.mapEl.classList.remove('show');
    if (place) this.setDestination(place);
    this.onClose();
  }

  _makeBigMap() {
    const el = (this.mapEl = document.createElement('div'));
    el.id = 'bigmap';
    el.innerHTML = '<canvas></canvas><aside class="panel"><b></b><ul></ul><label><input type="checkbox"> <span></span></label><p></p></aside>';
    document.body.append(el);
    this.mapCanvas = el.querySelector('canvas');
    const box = el.querySelector('input');
    box.addEventListener('change', () => this.onTransitMode?.(box.checked ? 'all' : 'map'));
    // (the keys while it is open: T or Esc close it, F opens the search instead; nothing reaches the game)
    window.addEventListener('keydown', (e) => {
      if (!this.mapOpen) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (e.repeat) return;
      if (e.code === 'Escape' || this.isMapKey?.(e)) this.closeMap(null);
      else if (e.code === 'KeyF') {
        // straight over to the search box (the game stays paused in between)
        this.mapOpen = false;
        this.mapEl.classList.remove('show');
        this.openSearch();
      }
    }, true);
    window.addEventListener('keyup', (e) => this.mapOpen && e.stopImmediatePropagation(), true);
    this.mapCanvas.addEventListener('mousemove', (e) => (this.mapCanvas.style.cursor = this._stationAt(e) ? 'pointer' : 'default'));
    this.mapCanvas.addEventListener('click', (e) => {
      const st = this._stationAt(e);
      if (st) this.closeMap(st.place);
    });
    el.querySelector('aside').addEventListener('click', (e) => e.stopPropagation());
    window.addEventListener('resize', () => this.mapOpen && this._drawBigMap());
  }

  _fillLegend() {
    const aside = this.mapEl.querySelector('aside');
    aside.querySelector('b').textContent = t('map.title');
    const ul = aside.querySelector('ul');
    ul.innerHTML = '';
    for (const l of this.transit ? this.transit.legend() : []) {
      const li = document.createElement('li');
      const bar = document.createElement('i');
      bar.style.background = l.c;
      li.append(bar, document.createTextNode(lineName(l)));
      li.title = lineName(l);
      ul.append(li);
    }
    const label = aside.querySelector('label');
    label.hidden = !this.transit;
    label.querySelector('input').checked = this.transit?.mode === 'all';
    label.querySelector('span').textContent = t('map.city');
    aside.querySelector('p').textContent = t(this.transit ? 'map.hint' : 'map.hint.plain', { key: this.mapKeyName?.() || 'T' });
  }

  // how the map fits the window: the district and its margin, left of the legend on a wide window
  _fit() {
    const W = window.innerWidth, H = window.innerHeight;
    const side = W > 900 ? 300 : 0, pad = 24;
    const f = Math.min((W - side - 2 * pad) / this.map.width, (H - 2 * pad) / this.map.height);
    const w = this.map.width * f, h = this.map.height * f;
    return { W, H, f, left: (W - side - w) / 2, top: (H - h) / 2, w, h };
  }

  _stationAt(e) {
    if (!this.transit) return null;
    const { f, left, top } = this._fit();
    let best = null, bd = 16 * 16;
    for (const st of this.transit.stations) {
      const x = left + (st.sx - this.x0) * S * f, y = top + (st.sz - this.z0) * S * f;
      const d = (x - e.clientX) ** 2 + (y - e.clientY) ** 2;
      if (d < bd) { bd = d; best = st; }
    }
    return best;
  }

  _drawBigMap() {
    const cv = this.mapCanvas, dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { W, H, f, left, top, w, h } = this._fit();
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(left, top, w, h, 14);
    ctx.clip();
    ctx.drawImage(this.map, left, top, w, h);
    // the district's own box; outside it the city is only the far skyline
    const b = this.city.meta.bounds, k = S * f;
    const X = (x) => left + (x - this.x0) * k, Y = (z) => top + (z - this.z0) * k;
    ctx.fillStyle = 'rgba(8, 12, 18, 0.35)';
    ctx.beginPath();
    ctx.rect(left, top, w, h);
    ctx.rect(X(b.x1), Y(b.z0), X(b.x0) - X(b.x1), Y(b.z1) - Y(b.z0));
    ctx.fill('evenodd');
    ctx.translate(left, top);
    if (this.transit && this.transit.mode !== 'off') this.transit.drawLines(ctx, this.x0, this.z0, k, 1, null, { width: 3.4, dot: 4.2 });
    ctx.translate(-left, -top);
    if (this.route) {
      const p = this.route.pts;
      ctx.beginPath();
      ctx.moveTo(X(p[0]), Y(p[1]));
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(X(p[i]), Y(p[i + 1]));
      ctx.strokeStyle = '#ffd76a';
      ctx.lineWidth = 3;
      ctx.lineJoin = ctx.lineCap = 'round';
      ctx.stroke();
    }
    // the stations' names, the busiest first; one that would overlap another is left out
    if (this.transit && this.transit.mode !== 'off') {
      ctx.font = `600 13px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans', sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      const placed = [];
      for (const st of this.transit.stations) {
        const name = placeName(st.place);
        const tw = ctx.measureText(name).width, x = X(st.sx), y = Y(st.sz);
        // right of the dot, else left, else above
        const tries = [[x + 9, y, 'left'], [x - 9, y, 'right'], [x, y - 15, 'center'], [x, y + 15, 'center']];
        for (const [tx, ty, align] of tries) {
          const x0 = align === 'left' ? tx : align === 'right' ? tx - tw : tx - tw / 2;
          const box = [x0 - 2, ty - 9, x0 + tw + 2, ty + 9];
          if (box[0] < left || box[2] > left + w || box[1] < top || box[3] > top + h) continue;
          if (placed.some((q) => box[0] < q[2] && box[2] > q[0] && box[1] < q[3] && box[3] > q[1])) continue;
          placed.push(box, [x - 6, y - 6, x + 6, y + 6]);
          ctx.textAlign = align;
          ctx.lineWidth = 4;
          ctx.strokeStyle = 'rgba(10, 14, 20, 0.9)';
          ctx.strokeText(name, tx, ty);
          ctx.fillStyle = '#fff';
          ctx.fillText(name, tx, ty);
          break;
        }
      }
    }
    ctx.restore();
    // the destination, and you (an arrow pointing the way you face)
    if (this.dest) {
      ctx.beginPath();
      ctx.arc(X(this.dest.x), Y(this.dest.z), 7, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd76a';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#1a1f27';
      ctx.stroke();
    }
    if (this.focus) {
      ctx.save();
      ctx.translate(X(this.focus.x), Y(this.focus.z));
      ctx.rotate(this.heading || 0);
      ctx.beginPath();
      ctx.moveTo(0, -12);
      ctx.lineTo(8, 9);
      ctx.lineTo(0, 4.5);
      ctx.lineTo(-8, 9);
      ctx.closePath();
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#1a1f27';
      ctx.stroke();
      ctx.restore();
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.beginPath();
    ctx.roundRect(left + 0.5, top + 0.5, w - 1, h - 1, 14);
    ctx.stroke();
  }
}
