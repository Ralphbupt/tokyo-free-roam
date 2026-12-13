// Finding your way: the round minimap, place search, the big map of Tokyo (T), and a route with a light beam
// at the destination.
//
// Both maps show the whole playable world (the five districts and the tiles between them, the rest of Tokyo
// dimly behind), drawn in pieces off the game's thread and kept (map-layer.js, map-engine.js), with every
// district's and tile's railway and subway lines merged into one network (rail-map.js). The big map pans
// (drag), zooms (wheel, pinch, + and -), picks out a line from the legend, and a click on it opens a small card
// for the place there (a station when near one): 导航 sets it as the destination, 传送 puts the player there at
// once in the mode they are in (main.js teleportTo). A click on the destination's own dot offers 取消导航. The search finds the stations of the whole network and the named
// places of everything loaded.
//
// Coordinates: the game's are the session's metres (datasets.js), and a district's own are those less its
// offset. The route, the destination (nav.dest) and update()'s focus are in the current district's metres
// (as main.js and touch.js use them); the maps work in the session's (nav.dest.wx, wz), so the destination
// stays put when the player crosses into another district.

import { t, tAll, placeName, placeSub, has } from './i18n.js';
import * as THREE from 'three';
import { env } from './shaders.js';
import { norm, lineName } from './transit.js';
import { inBox } from './datasets.js';
import { MapLayer } from './map-layer.js';
import { RailMap } from './rail-map.js';

const K_MAX = 3; // the big map's closest: screen pixels per metre
const WORLD_SPAN = 15000; // m: the most it shows across its shorter side
const FONT = `-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans', 'Noto Sans CJK JP', sans-serif`;
const ICON = {
  search: '<circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/>',
  in: '<path d="M12 5v14M5 12h14"/>',
  out: '<path d="M5 12h14"/>',
  me: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4"/><circle cx="12" cy="12" r="7"/>',
};
const svg = (d) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">${d}</svg>`;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const distanceLabel = d => d >= 1000 ? (d / 1000).toFixed(1) + ' km' : Math.round(d) + ' m';

export class Nav {
  // world (main.js): { init: the map engine's init message (map-engine.js), districts: [{ key, box }] (session
  // metres), canGo(x, z) -> 'ok' | 'far' | 'notile' | { district }, switchTo(key, x, z), shown() -> the
  // districts and tiles drawn now ({ key, city, offset }) }
  constructor(city, graph, scene, world = {}) {
    this.city = city;
    this.graph = graph;
    this.world = world;
    this.offset = { x: 0, z: 0 }; // the current district's in the session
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
    this.miniShown = true;

    // the map's pieces, the network, the tiles' boxes and the places read for the map
    this.loaded = new Map();
    this.tiles = [];
    this.regions = [];
    this.layer = new MapLayer(world.init || { t: 'init', far: null, districts: [], tiles: null, transit: [] });
    this.layer.onChange = () => this.mapOpen && this._redraw();
    this.layer.onNetwork = (net) => {
      this.net = new RailMap(net);
      if (this.mapOpen) {
        this._fillLegend();
        this._redraw();
      }
    };
    this.layer.onTiles = (tiles) => {
      this.tiles = tiles;
      const by = new Map();
      for (const tl of tiles) {
        const b = by.get(tl.region) || by.set(tl.region, { key: tl.region, x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity, boxes: [] }).get(tl.region);
        b.x0 = Math.min(b.x0, tl.box.x0); b.z0 = Math.min(b.z0, tl.box.z0);
        b.x1 = Math.max(b.x1, tl.box.x1); b.z1 = Math.max(b.z1, tl.box.z1);
        b.boxes.push(tl.box);
      }
      this.regions = [...by.values()];
    };
    this.layer.onPlaces = (key, places) => this.loaded.set(key, places);
    this._makeBeacon(scene);
    this._wireSearch();
    this._wireKeys();
  }

  _wireKeys() {
    // (the keys while it is open: T or Esc close it, F opens the search instead, + and - zoom, the arrows
    // move; nothing reaches the game)
    window.addEventListener('keydown', (e) => {
      if (this.asking) {
        e.stopImmediatePropagation();
        if (e.code === 'Escape') {
          e.preventDefault();
          this._askEnd?.(-1);
        }
        return;
      }
      if (!this.mapOpen) return;
      e.stopImmediatePropagation();
      // the place card: Enter is its first button (导航, as a click on the map always was), Esc closes it;
      // Tab moves between its buttons; any other key closes it and goes on to the map
      if (this.card) {
        if (e.code === 'Tab') return;
        e.preventDefault();
        if (e.repeat) return;
        if (e.code === 'Enter' || e.code === 'NumpadEnter') return this.card.act(0);
        if (e.code === 'Escape') return this._closeCard();
        this._closeCard();
      }
      e.preventDefault();
      const a = this._region(), step = 120;
      if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') return this._zoomAt(a.mx, a.my, 1.4);
      if (e.key === '-' || e.code === 'NumpadSubtract') return this._zoomAt(a.mx, a.my, 1 / 1.4);
      const pan = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.code];
      if (pan) {
        this.view.cx += pan[0] / this.view.k;
        this.view.cz += pan[1] / this.view.k;
        return this._redraw();
      }
      if (e.repeat) return;
      if (e.code === 'Escape' || this.isMapKey?.(e)) this.closeMap(null);
      else if (e.code === 'KeyF') this._mapSearch();
    }, true);
    window.addEventListener('keyup', (e) => (this.mapOpen || this.asking) && e.stopImmediatePropagation(), true);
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
          // A soft amber shaft with one rising band, fading into the skyline.
          float band = fract(vH * 2.0 - uTime * 0.38);
          float pulse = 1.0 - smoothstep(0.0, 0.08, abs(band - 0.5));
          float fade = 1.0 - smoothstep(0.18, 1.0, vH);
          float a = (0.095 + 0.14 * pulse + 0.17 * exp(-vH * 12.0)) * fade;
          gl_FragColor = vec4(vec3(1.0, 0.74, 0.22) * a, 1.0);
        }`,
    });
    this.beacon = new THREE.Mesh(geo, mat);
    this.beacon.visible = false;
    this.beacon.frustumCulled = false;
    scene.add(this.beacon);
  }

  // ---------------------------------------------------------------- places, in session metres
  // a place of a set whose own metres are shifted by (ox, oz), in the session's
  _sess(p, ox, oz) {
    if (!ox && !oz) return p;
    return { ...p, x: p.x + ox, z: p.z + oz, ...(p.go && { go: { x: p.go.x + ox, z: p.go.z + oz } }) };
  }
  // and back into the current district's metres (for setDestination, touch.js flyTo)
  _local(p) {
    const { x: ox, z: oz } = this.offset;
    if (!ox && !oz) return p;
    return { ...p, x: p.x - ox, z: p.z - oz, ...(p.go && { go: { x: p.go.x - ox, z: p.go.z - oz } }) };
  }
  // every set of places there is now: the current district's (its stations among them, with their street
  // spot), the other districts and tiles drawn, those the map has read, and the whole network's stations
  _placeSets() {
    const sets = [{ places: this.city.places, ox: this.offset.x, oz: this.offset.z, key: '' }];
    for (const d of this.world.shown?.() || []) if (d.city && d.city !== this.city) sets.push({ places: d.city.places, ox: d.offset.x, oz: d.offset.z, key: d.key });
    for (const [key, places] of this.loaded) if (!sets.some((s) => s.key === key)) sets.push({ places, ox: 0, oz: 0, key });
    if (this.net) sets.push({ places: this.net.stations.map((st) => st.place), ox: 0, oz: 0, key: 'net' });
    return sets;
  }
  _me() {
    const f = this.focus || this.city.meta.spawn || { x: 0, z: 0 };
    return { x: f.x + this.offset.x, z: f.z + this.offset.z };
  }

  // ---------------------------------------------------------------- search
  // Names are compared without case, accents, spaces or punctuation, and with kanji in their simplified
  // forms (transit.js norm), so "omotesando" finds Omote-sando and 涩谷 finds 渋谷. A station is also found
  // by the lines that stop there (p.alias: 銀座線, Ginza Line, 银座线). Places nearer the player come first
  // among equals. Results are in session metres.
  find(query) {
    const q = norm(query);
    if (!q) return [];
    const hits = [], me = this._me();
    for (const set of this._placeSets())
      for (const p of set.places) {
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
        // interchanges before small stations, short names before long ones, near before far
        const len = (p.en || p.n).length;
        const km = Math.hypot(p.x + set.ox - me.x, p.z + set.oz - me.z) / 1000;
        hits.push({ p, set, score: score + (p.star || p.zh ? 45 : 0) + (p.pin ? 20 : 0) + Math.min(p.h || 0, 450) / 12 + (p.station ? Math.min(p.station.lines.length, 6) : 0) - len * 0.15 - Math.min(20, km * 2) });
      }
    hits.sort((a, b) => b.score - a.score);
    // one of each: the same name within 400 m is the same place (a station in two files, a district's
    // place that the map has read too)
    const out = [];
    for (const h of hits) {
      const p = this._sess(h.p, h.set.ox, h.set.oz), name = norm(placeName(p));
      if (out.some((o) => norm(placeName(o)) === name && Math.hypot(o.x - p.x, o.z - p.z) < 400)) continue;
      out.push(p);
      if (out.length >= 8) break;
    }
    return out;
  }

  // Another district becomes the one the player is in (flying across Tokyo: main.js): its streets for routes,
  // its places first in the search. scene: where the destination beam goes (the district's group); offset:
  // where its origin is in the session. The destination stays where it is.
  setCity(city, graph, scene, offset) {
    this.city = city;
    this.graph = graph;
    this.offset = { x: offset?.x || 0, z: offset?.z || 0 };
    this.transit = null;
    this.route = null;
    this.routeAge = 9;
    if (this.dest) {
      this.dest.x = this.dest.wx - this.offset.x;
      this.dest.z = this.dest.wz - this.offset.z;
      this.beacon.position.set(this.dest.x, 0, this.dest.z);
    }
    if (scene && this.beacon.parent !== scene) scene.add(this.beacon);
    this.famous = this.city.places.filter((p) => p.pin && p.zh).slice(0, 3);
    this.relabel?.();
    if (this.mapOpen) this._redraw();
  }

  // the current district's railway and subway file (transit.js), once it has loaded: its stations become
  // places to search for (with the street spot to go to)
  setTransit(transit) {
    this.transit = transit;
    transit.addPlaces(this.city.places);
  }

  _mapSearch() {
    this._closeCard();
    this.mapOpen = false;
    this.mapEl.classList.remove('show');
    this.layer.trim();
    this.openSearch();
    this.input.focus(); // Keep the tap gesture for the iOS keyboard.
  }

  _wireSearch() {
    const box = (this.box = document.getElementById('search'));
    const input = (this.input = document.getElementById('search-input'));
    const list = (this.list = document.getElementById('search-results'));
    const heading = document.createElement('div');
    heading.className = 'search-heading';
    list.before(heading);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('aria-autocomplete', 'list');
    list.setAttribute('role', 'listbox');
    let results = [], index = 0;
    const suggestions = () => {
      const me = this._me();
      const distance = p => Math.hypot(p.x - me.x, p.z - me.z);
      return this.city.places.filter(p => p.pin || p.star)
        .map(p => this._sess(p, this.offset.x, this.offset.z))
        .sort((a, b) => distance(a) - distance(b)).slice(0, 5);
    };
    // a few of this district's sights, as examples of what to type
    // (names in the chosen language, src/i18n.js; the search itself matches English, Japanese and Chinese)
    this.famous = this.city.places.filter((p) => p.pin && p.zh).slice(0, 3);
    const examples = () => this.famous.map(placeName).join(t('list.sep'));
    this.relabel = () => {
      input.placeholder = this.famous.length ? t('search.ph.ex', { ex: examples() }) : t('search.ph');
      render();
    };
    const render = () => {
      const me = this._me();
      input.setAttribute('aria-label', t('search.ph'));
      heading.hidden = !results.length;
      heading.textContent = input.value.trim() ? t('search.pick') : t('search.local');
      const distance = document.createElement('span');
      distance.textContent = t('search.distance');
      heading.append(distance);
      list.replaceChildren();
      input.removeAttribute('aria-activedescendant');
      results.forEach((p, i) => {
        const li = document.createElement('li');
        li.id = 'search-option-' + i;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', String(i === index));
        if (i === index) {
          li.className = 'on';
          input.setAttribute('aria-activedescendant', li.id);
        }
        const name = document.createElement('b');
        const sub = placeSub(p);
        name.textContent = placeName(p);
        const note = document.createElement('em');
        note.textContent = [sub, p.h && !p.station ? t('search.height') + ' ' + Math.round(p.h) + ' m' : ''].filter(Boolean).join(' · ');
        if (note.textContent) name.append(note);
        const info = document.createElement('span');
        info.textContent = distanceLabel(Math.hypot(p.x - me.x, p.z - me.z));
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
      results = input.value.trim() ? this.find(input.value) : suggestions();
      index = 0;
      list.scrollTop = 0;
      render();
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') this.closeSearch(null);
      else if (e.key === 'Enter') this.closeSearch(results[index] || null);
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        index = (index + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % Math.max(results.length, 1);
        render();
        list.children[index]?.scrollIntoView({ block: 'nearest' });
      }
    });
    input.addEventListener('keyup', (e) => e.stopPropagation());
    this._resetSearch = () => {
      results = suggestions();
      index = 0;
      input.value = '';
      render();
    };
  }

  openSearch() {
    if (this.searching || this.asking) return;
    this.layer.start(); // (the whole network's stations, if not yet)
    this.searching = true;
    this.onOpen();
    this._resetSearch();
    this.box.classList.add('show');
    this.input.setAttribute('aria-expanded', 'true');
    this.list.scrollTop = 0;
    // focus after the key that opened the box has finished, so its letter is not typed into it
    setTimeout(() => this.input.focus(), 0);
  }

  // place: a search result (session metres), or null
  closeSearch(place) {
    if (!this.searching) return;
    this.searching = false;
    this.box.classList.remove('show');
    this.input.setAttribute('aria-expanded', 'false');
    this.input.blur();
    if (!place) return this.onClose();
    this.choose(place).then((ok) => {
      if (ok) this.setDestination(this._local(place));
      this.onClose();
    });
  }

  // ---------------------------------------------------------------- can it be gone to?
  // A place in session metres: true if it can be the destination here. Else says why (a small card), and on
  // a device that streams no districts offers to switch to the district it is in (the page reloads).
  async choose(place) {
    const can = this.world.canGo ? this.world.canGo(place.x, place.z) : 'ok';
    if (can === 'ok') return true;
    if (can?.district) {
      const go = await this._ask(t('map.switch', { name: placeName(place), area: t(`d.${can.district}`) }), ['map.switch.go', 'map.cancel']);
      if (go === 0) this.world.switchTo(can.district, place.x, place.z);
      return false;
    }
    await this._ask(t(can === 'notile' ? 'map.notile' : 'map.toofar'), ['map.ok']);
    return false;
  }
  _ask(text, buttons) {
    if (!this.askEl) {
      this.askEl = document.createElement('div');
      this.askEl.id = 'nav-ask';
      this.askEl.className = 'panel';
      this.askEl.innerHTML = '<p></p><div></div>';
      document.body.append(this.askEl);
    }
    const el = this.askEl, row = el.querySelector('div');
    el.querySelector('p').textContent = text;
    row.innerHTML = '';
    this.asking = true;
    el.classList.add('show');
    return new Promise((done) => {
      const end = (i) => {
        el.classList.remove('show');
        this.asking = false;
        this._askEnd = null;
        done(i);
      };
      this._askEnd = end;
      buttons.forEach((key, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = t(key);
        if (i === 0) b.className = 'go';
        b.addEventListener('click', () => end(i));
        row.append(b);
      });
      row.firstChild.focus();
    });
  }

  // ---------------------------------------------------------------- destination and route
  // place: in the current district's metres (as touch.js and the old callers give it)
  setDestination(place) {
    // (a station's place may stand in its building, for its label; place.go is the street spot beside it)
    if (place?.go) place = { ...place, x: place.go.x, z: place.go.z };
    if (place) place = { ...place, wx: place.x + this.offset.x, wz: place.z + this.offset.z };
    this.dest = place;
    this.route = null;
    this.routeAge = 9;
    this.arrived = 0;
    this.beacon.visible = !!place;
    if (place) this.beacon.position.set(place.x, 0, place.z);
  }

  // 取消导航 (the HUD's × and the big map's card): the destination, its route, its beam and the HUD's row go
  // at once, with no "arrived". (The destination is the player's own: nothing of it goes to the room.)
  cancelDestination() {
    this.setDestination(null);
    this.arrived = 0;
    if (this.hudRow) {
      this.hudRow.hidden = true;
      this.hudRow.classList.remove('navigating');
    }
    this.onCancel?.();
  }

  // A pin on the map at (x, z), session metres: named after the district or tile region it is in.
  pinAt(x, z) {
    const d = (this.world.districts || []).find((q) => inBox(q.box, x, z));
    const r = d ? null : this.regions.find((q) => q.boxes.some((b) => inBox(b, x, z)));
    const area = d ? `d.${d.key}` : r && has(`r.${r.key}`) ? `r.${r.key}` : null;
    const name = area ? tAll('map.pin', { area }) : tAll('map.pin.plain');
    return { n: name.en, en: name.en, ja: name.ja, zh: name.zh, x, z, h: 0, mapPin: true };
  }

  // ?dest=x,z (in the current district's metres): a destination brought over from another district's map
  // (switchTo, main.js), taken out of the address again. (Its sibling ?tp=x,z,mode,yaw,y is a teleport brought
  // over the same way: main.js arriveFromUrl puts the player there, in that mode, with no destination.)
  destFromUrl() {
    const u = new URL(location.href), v = u.searchParams.get('dest');
    if (!v) return;
    u.searchParams.delete('dest');
    history.replaceState(null, '', u);
    const [x, z] = v.split(',').map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    // the named place there, if there is one, else a pin
    let best = null, bd = 60 * 60;
    for (const p of this.city.places) {
      if (!(p.pin || p.zh || p.station)) continue;
      const d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    this.setDestination(best || this._local(this.pinAt(x + this.offset.x, z + this.offset.z)));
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

  // focus: { x, z } where the player (or their car) is, in the current district's metres. heading: which
  // way "up" on the map should be.
  update(dt, focus, heading, altitude, driving, hudDest) {
    this.hudRow = hudDest.row;
    if (this.dest) {
      const d = Math.hypot(this.dest.x - focus.x, this.dest.z - focus.z);
      // along the streets while both ends are in this district; else straight there (a dashed line)
      const b = this.city.meta.bounds, here = inBox(b, this.dest.x, this.dest.z) && inBox(b, focus.x, focus.z, 60);
      this.routeAge += dt;
      if (!here) this.route = { pts: [focus.x, focus.z, this.dest.x, this.dest.z], direct: true };
      else if (this.routeAge > 2.5 || this.route?.direct) {
        this.routeAge = 0;
        this.route = this._route(focus, this.dest, driving);
      }
      const name = placeName(this.dest);
      hudDest.row.hidden = false;
      hudDest.text.textContent = `${name} · ${distanceLabel(d)}`;
      const turn = Math.atan2(this.dest.x - focus.x, focus.z - this.dest.z) - heading;
      hudDest.row.style.setProperty('--bearing', turn + 'rad');
      hudDest.row.classList.add('navigating');
      if (d < 45) {
        this.setDestination(null);
        this.arrived = 4;
        this.arrivedName = name;
      }
    } else if (this.arrived > 0) {
      hudDest.row.classList.remove('navigating');
      this.arrived -= dt;
      hudDest.row.hidden = false;
      hudDest.text.textContent = t('nav.arrived', { name: this.arrivedName });
    } else hudDest.row.hidden = true;

    this.focus = focus;
    this.heading = heading;
    // (hidden on phones and with the HUD off: not drawn, and its pieces never asked for)
    if (this.frame % 60 === 0) this.miniShown = this.canvas.offsetWidth > 0;
    if (++this.frame % 2 === 0 && this.miniShown) this._drawMinimap(focus, heading, altitude);
  }

  _linesOn() {
    return this.net && (!this.transit || this.transit.mode !== 'off');
  }

  // the route in session metres, into the current path
  _routePath(ctx) {
    const p = this.route.pts, { x: ox, z: oz } = this.offset;
    ctx.beginPath();
    ctx.moveTo(p[0] + ox, p[1] + oz);
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i] + ox, p[i + 1] + oz);
  }

  _headingCone(ctx, x, y, radius) {
    const cone = ctx.createRadialGradient(x, y, 0, x, y, radius);
    cone.addColorStop(0, 'rgba(102, 250, 226, .55)');
    cone.addColorStop(1, 'rgba(102, 250, 226, 0)');
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.arc(x, y, radius, -2.16, -0.98);
    ctx.fillStyle = cone;
    ctx.fill();
  }

  _drawMinimap(focus, heading, altitude) {
    const ctx = this.ctx, size = this.canvas.width, c = size / 2, rim = c - 3;
    const range = Math.min(1300, 230 + altitude * 1.3); // metres from the centre to the rim
    const ppm = rim / range, u = size / 190 / ppm; // pixels per metre; metres per (190-pixel map) pixel
    const wx = focus.x + this.offset.x, wz = focus.z + this.offset.z;
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.beginPath();
    ctx.arc(c, c, rim, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#1b1f26';
    ctx.fillRect(0, 0, size, size);
    ctx.translate(c, c);
    ctx.rotate(-heading);
    ctx.scale(ppm, ppm);
    ctx.translate(-wx, -wz);
    const r = range * 1.45, view = [wx - r, wz - r, wx + r, wz + r];
    this.layer.draw(ctx, view, ppm, 'mini');
    // the railway and subway lines (settings game.transit: off, maps, maps and city)
    if (this._linesOn()) this.net.draw(ctx, u, view);
    if (this.route) {
      this._routePath(ctx);
      ctx.strokeStyle = '#ffd76a';
      ctx.lineWidth = 3.2 * u;
      ctx.lineJoin = ctx.lineCap = 'round';
      if (this.route.direct) ctx.setLineDash([7 * u, 6 * u]);
      ctx.save();
      ctx.strokeStyle = '#101c31';
      ctx.lineWidth *= 1.85;
      ctx.stroke();
      ctx.restore();
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    // things drawn the right way up: destination pin (held at the rim when far), north mark, player arrow
    const cos = Math.cos(-heading), sin = Math.sin(-heading);
    if (this.dest) {
      const dx = (this.dest.wx - wx) * ppm, dz = (this.dest.wz - wz) * ppm;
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
    ctx.lineWidth = size * 0.018;
    ctx.strokeStyle = '#09172b';
    const nx = c + sin * (rim - size * 0.07), ny = c - cos * (rim - size * 0.07);
    ctx.strokeText('N', nx, ny);
    ctx.fillText('N', nx, ny);
    this._headingCone(ctx, c, c, size * 0.27);
    ctx.beginPath();
    ctx.moveTo(c, c - size * 0.06);
    ctx.lineTo(c + size * 0.04, c + size * 0.045);
    ctx.lineTo(c, c + size * 0.022);
    ctx.lineTo(c - size * 0.04, c + size * 0.045);
    ctx.closePath();
    ctx.fillStyle = '#9bfff0';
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
  // All of the playable Tokyo from above, opened on the player: the lines and stations, where you are and
  // where you are going. Drag to move, wheel or pinch to zoom; click anywhere to go there.
  openMap() {
    if (this.mapOpen || this.searching || this.asking) return;
    if (!this.mapEl) this._makeBigMap();
    this.mapOpen = true;
    this.onOpen();
    this.mapEl.classList.add('show');
    this.hi = this.hover = null;
    this._fillLegend();
    const me = this._me(), a = this._region();
    this.view = { cx: me.x, cz: me.z, k: clamp(Math.min(a.w, a.h) / 3200, 0.12, 0.5) };
    const t0 = performance.now();
    this._draw();
    this.openMs = performance.now() - t0; // (measured: tools, docs)
  }

  // place: in the current district's metres, or null
  closeMap(place) {
    if (!this.mapOpen) return;
    this._closeCard();
    this.mapOpen = false;
    this.mapEl.classList.remove('show');
    this.layer.trim();
    if (place) this.setDestination(place);
    this.onClose();
  }

  _makeBigMap() {
    const el = (this.mapEl = document.createElement('div'));
    el.id = 'bigmap';
    el.innerHTML = `<canvas></canvas><div class="map-ctl"><button type="button" data-z="in">${svg(ICON.in)}</button><button type="button" data-z="out">${svg(ICON.out)}</button><button type="button" data-z="me">${svg(ICON.me)}</button><button type="button" data-z="search">${svg(ICON.search)}</button></div>` +
      '<aside class="panel"><b></b><h4></h4><div class="groups"></div><label><input type="checkbox"> <span></span></label><p></p></aside>';
    document.body.append(el);
    const cv = (this.mapCanvas = el.querySelector('canvas'));
    const box = el.querySelector('input');
    box.addEventListener('change', () => this.onTransitMode?.(box.checked ? 'all' : 'map'));
    for (const b of el.querySelectorAll('.map-ctl button'))
      b.addEventListener('click', () => {
        const a = this._region();
        if (b.dataset.z === 'search') return this._mapSearch();
        if (b.dataset.z === 'me') {
          const me = this._me();
          this.view.cx = me.x;
          this.view.cz = me.z;
          this._redraw();
        } else this._zoomAt(a.mx, a.my, b.dataset.z === 'in' ? 1.6 : 1 / 1.6);
      });

    // drag to move, wheel and pinch to zoom, a click or tap (that did not move) to go there
    const pts = new Map();
    let g = null;
    cv.style.touchAction = 'none';
    cv.addEventListener('pointerdown', (e) => {
      cv.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      // (a press while the place card is open closes it, and is not a click that opens another)
      const closing = pts.size === 1 && !!this.card;
      if (closing) this._closeCard();
      if (pts.size === 1) g = { x: e.clientX, y: e.clientY, cx: this.view.cx, cz: this.view.cz, moved: false, multi: closing };
      else if (g) {
        g.multi = true;
        const [p, q] = [...pts.values()];
        g.pinch = { d: Math.hypot(p.x - q.x, p.y - q.y) || 1, mx: (p.x + q.x) / 2, my: (p.y + q.y) / 2, k: this.view.k, cx: this.view.cx, cz: this.view.cz };
      }
    });
    cv.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) {
        if (e.pointerType === 'mouse') cv.style.cursor = this._stationAt(e.clientX, e.clientY) ? 'pointer' : 'grab';
        return;
      }
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!g) return;
      if (pts.size >= 2 && g.pinch) {
        const [p, q] = [...pts.values()], P = g.pinch;
        const k = clamp(P.k * (Math.hypot(p.x - q.x, p.y - q.y) / P.d), this._kMin(), K_MAX);
        const a = this._region(), mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
        // the point under the fingers' middle at the start stays under it
        const wx = P.cx + (P.mx - a.mx) / P.k, wz = P.cz + (P.my - a.my) / P.k;
        this.view.k = k;
        this.view.cx = wx - (mx - a.mx) / k;
        this.view.cz = wz - (my - a.my) / k;
        g.moved = true;
        this._redraw();
        return;
      }
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (!g.moved && Math.hypot(dx, dy) < 6) return;
      g.moved = true;
      cv.style.cursor = 'grabbing';
      this.view.cx = g.cx - dx / this.view.k;
      this.view.cz = g.cz - dy / this.view.k;
      this._redraw();
    });
    const up = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size === 1 && g?.pinch) {
        // one finger left after a pinch: it drags on from here
        const [p] = [...pts.values()];
        g = { x: p.x, y: p.y, cx: this.view.cx, cz: this.view.cz, moved: true, multi: true };
        return;
      }
      if (pts.size) return;
      const tap = g && !g.moved && !g.multi && e.type === 'pointerup';
      g = null;
      cv.style.cursor = 'grab';
      if (tap) this._clickAt(e.clientX, e.clientY);
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      // (a trackpad pinch comes as a wheel with ctrlKey and small steps)
      const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : e.deltaMode ? 0.05 : 0.0022));
      this._zoomAt(e.clientX, e.clientY, f);
    }, { passive: false });
    el.querySelector('aside').addEventListener('click', (e) => e.stopPropagation());
    window.addEventListener('resize', () => this.mapOpen && this._redraw());
  }

  _fillLegend() {
    const aside = this.mapEl.querySelector('aside');
    aside.querySelector('b').textContent = t('map.title');
    aside.querySelector('h4').textContent = t('map.lines');
    const wrap = aside.querySelector('.groups');
    wrap.innerHTML = '';
    this.legendItems = [];
    // which groups are open: remembered; at first all but the small railways on a wide window, none on a narrow
    if (!this.open) {
      try {
        this.open = new Set(JSON.parse(localStorage.getItem('tokyo.map.groups')));
      } catch {
        this.open = null;
      }
      if (!(this.open instanceof Set) || !localStorage.getItem('tokyo.map.groups'))
        this.open = new Set(window.innerWidth > 900 && !document.documentElement.classList.contains('touch-device') ? ['metro', 'toei', 'jr'] : []);
    }
    const save = () => {
      try {
        localStorage.setItem('tokyo.map.groups', JSON.stringify([...this.open]));
      } catch {}
    };
    for (const grp of this.net ? this.net.groups() : []) {
      const det = document.createElement('details');
      det.open = this.open.has(grp.key);
      const sum = document.createElement('summary');
      const name = document.createElement('span');
      name.textContent = t(`map.g.${grp.key}`);
      const sw = document.createElement('span');
      sw.className = 'sw';
      for (const l of grp.lines) {
        const d = document.createElement('i');
        d.style.background = l.c;
        sw.append(d);
      }
      sum.append(name, sw);
      det.append(sum);
      det.addEventListener('toggle', () => {
        if (det.open) this.open.add(grp.key);
        else this.open.delete(grp.key);
        save();
      });
      const ul = document.createElement('ul');
      for (const l of grp.lines) {
        const li = document.createElement('li');
        const bar = document.createElement('i');
        bar.style.background = l.c;
        // (the operator is the group's name; the small railways keep theirs)
        li.append(bar, document.createTextNode(lineName(l, grp.key !== 'other')));
        li.title = lineName(l);
        li.addEventListener('pointerenter', (e) => {
          if (e.pointerType !== 'mouse') return;
          this.hover = l.id;
          this._redraw();
        });
        li.addEventListener('pointerleave', () => {
          if (this.hover !== l.id) return;
          this.hover = null;
          this._redraw();
        });
        li.addEventListener('click', () => {
          this.hi = this.hi === l.id ? null : l.id;
          for (const it of this.legendItems) it.li.classList.toggle('on', it.l.id === this.hi);
          this._redraw();
        });
        this.legendItems.push({ li, l });
        ul.append(li);
      }
      det.append(ul);
      wrap.append(det);
    }
    const label = aside.querySelector('label');
    label.hidden = !this.transit;
    label.querySelector('input').checked = this.transit?.mode === 'all';
    label.querySelector('span').textContent = t('map.city');
    aside.querySelector('p').textContent = t('map.hint', { key: this.mapKeyName?.() || 'T' });
    const [zin, zout, me, search] = this.mapEl.querySelectorAll('.map-ctl button');
    for (const [b, key] of [[zin, 'map.zoomin'], [zout, 'map.zoomout'], [me, 'map.recenter'], [search, 'touch.search']]) {
      b.title = t(key);
      b.setAttribute('aria-label', t(key));
    }
  }

  // the part of the window the map shows in (the legend covers the rest): its size and middle
  _region() {
    const W = window.innerWidth, H = window.innerHeight;
    let w = W, h = H;
    const r = this.mapEl?.querySelector('aside')?.getBoundingClientRect();
    if (r && r.width) {
      if (r.left > W * 0.5) w = r.left - 8;
      else if (r.top > H * 0.4) h = r.top - 8;
    }
    return { W, H, w, h, mx: w / 2, my: h / 2 };
  }
  _kMin() {
    const a = this._region();
    return Math.min(a.w, a.h) / WORLD_SPAN;
  }
  _zoomAt(sx, sy, f) {
    const a = this._region(), v = this.view;
    const k = clamp(v.k * f, this._kMin(), K_MAX);
    const wx = v.cx + (sx - a.mx) / v.k, wz = v.cz + (sy - a.my) / v.k;
    v.k = k;
    v.cx = wx - (sx - a.mx) / k;
    v.cz = wz - (sy - a.my) / k;
    this._redraw();
  }
  _toWorld(sx, sy) {
    const a = this._region(), v = this.view;
    return { x: v.cx + (sx - a.mx) / v.k, z: v.cz + (sy - a.my) / v.k };
  }

  _stationAt(sx, sy) {
    if (!this.net || !this._linesOn()) return null;
    const p = this._toWorld(sx, sy);
    return this.net.stationAt(p.x, p.z, 14 / this.view.k);
  }

  // a click on the map: the destination's own dot (to stop navigating), else the station there, else a named
  // sight there, else a pin; a card for it with the choices
  _clickAt(sx, sy) {
    if (this.dest) {
      const v = this.view, a = this._region();
      const dx = a.mx + (this.dest.wx - v.cx) * v.k - sx, dy = a.my + (this.dest.wz - v.cz) * v.k - sy;
      if (Math.hypot(dx, dy) < 13) return this._openCard({ ...this.dest, x: this.dest.wx, z: this.dest.wz }, sx, sy, true, { x: this.dest.wx, z: this.dest.wz });
    }
    const st = this._stationAt(sx, sy), p = this._toWorld(sx, sy);
    let place = st ? st.place : null;
    if (!place) {
      let bd = (10 / this.view.k) ** 2;
      for (const set of this._placeSets())
        for (const q of set.places) {
          if (!(q.pin || q.star)) continue;
          const d = (q.x + set.ox - p.x) ** 2 + (q.z + set.oz - p.z) ** 2;
          if (d < bd) { bd = d; place = this._sess(q, set.ox, set.oz); }
        }
    }
    place ||= this.pinAt(p.x, p.z);
    this._openCard(place, sx, sy, false, st ? { x: st.sx, z: st.sz } : place);
  }

  // The place card (a click on the big map): the place's name, and 导航 (or, on the destination itself, 取消导航)
  // and 传送. place: in session metres; (sx, sy): where on the screen it was clicked. Enter is the first button,
  // Esc or a press anywhere else on the map closes it.
  // (mark: where the ring goes on the map, session metres: a station's dot, else the place)
  _openCard(place, sx, sy, isDest, mark = place) {
    this._closeCard();
    if (!this.cardEl) {
      const el = (this.cardEl = document.createElement('div'));
      el.id = 'nav-card';
      el.className = 'panel';
      el.setAttribute('role', 'dialog');
      el.innerHTML = '<b></b><small></small><div></div>';
      for (const ev of ['pointerdown', 'mousedown', 'wheel']) el.addEventListener(ev, (e) => e.stopPropagation());
      this.mapEl.append(el);
    }
    const el = this.cardEl, row = el.querySelector('div');
    el.querySelector('b').textContent = placeName(place);
    const sub = isDest ? t('map.card.dest') : placeSub(place);
    el.querySelector('small').textContent = sub || '';
    el.querySelector('small').hidden = !sub;
    el.setAttribute('aria-label', placeName(place));
    row.replaceChildren();
    const acts = [
      isDest ? ['map.card.stop', () => { this._closeCard(); this.cancelDestination(); this._redraw(); }]
        : ['map.card.nav', () => { this._closeCard(); this.choose(place).then((ok) => ok && this.closeMap(this._local(place))); }],
      ['map.card.tp', () => { this._closeCard(); this._teleport(place, mark); }],
    ];
    acts.forEach(([key, fn], i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = t(key);
      b.className = i === 0 ? 'go' : 'tp';
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
      row.append(b);
    });
    this.card = { place, isDest, mark: { x: mark.x, z: mark.z }, act: (i) => acts[i][1]() };
    el.classList.add('show');
    // beside the spot: above it if there is room, kept inside the map's part of the window
    const a = this._region(), w = el.offsetWidth, h = el.offsetHeight, m = 10;
    const x = clamp(sx - w / 2, m, Math.max(m, a.w - w - m));
    const y = sy - h - 18 >= m ? sy - h - 18 : clamp(sy + 18, m, Math.max(m, a.h - h - m));
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    row.firstChild.focus({ preventScroll: true });
    this._redraw();
  }
  _closeCard() {
    if (!this.card) return;
    this.card = null;
    this.cardEl.classList.remove('show');
    this._redraw();
  }
  // 传送: there now (main.js teleportTo), if it can be gone to; another district (where none stream, or
  // walking or driving into one not drawn) is the page again there, arriving as a teleport (?tp=). Where:
  // the place's street spot if it has one, else the spot clicked (mark: a station's dot on the map, which a
  // network station's place, the middle of all its platforms, may be well away from)
  async _teleport(place, mark = place) {
    const at = place.go ? { x: place.go.x, z: place.go.z } : { x: mark.x, z: mark.z };
    const can = this.world.canTeleport ? this.world.canTeleport(at.x, at.z) : this.world.canGo ? this.world.canGo(at.x, at.z) : 'ok';
    if (can === 'ok') {
      this.closeMap(null);
      return this.onTeleport?.({ ...place, x: at.x, z: at.z, go: null });
    }
    if (can?.district) {
      const go = await this._ask(t('map.switch', { name: placeName(place), area: t(`d.${can.district}`) }), ['map.switch.go', 'map.cancel']);
      if (go === 0) this.world.switchTo(can.district, at.x, at.z, { teleport: true });
      return;
    }
    await this._ask(t(can === 'notile' ? 'map.notile' : 'map.toofar'), ['map.ok']);
  }

  _redraw() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      if (this.mapOpen) this._draw();
    });
  }

  _draw() {
    const cv = this.mapCanvas, dpr = Math.min(window.devicePixelRatio || 1, 2);
    const a = this._region(), { W, H } = a, v = this.view;
    // (kept within reach of the playable world)
    v.k = clamp(v.k, this._kMin(), K_MAX);
    const ext = this._extent();
    v.cx = clamp(v.cx, ext.x0, ext.x1);
    v.cz = clamp(v.cz, ext.z0, ext.z1);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    const ctx = cv.getContext('2d'), k = v.k;
    const X = (x) => a.mx + (x - v.cx) * k, Y = (z) => a.my + (z - v.cz) * k;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#1b1f26';
    ctx.fillRect(0, 0, W, H);
    const view = [v.cx - a.mx / k, v.cz - a.my / k, v.cx + (W - a.mx) / k, v.cz + (H - a.my) / k];
    ctx.save();
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (a.mx - v.cx * k), dpr * (a.my - v.cz * k));
    this.layer.draw(ctx, view, k * dpr, 'big');
    const hi = this.hover || this.hi;
    const small = k < 0.12;
    if (this._linesOn()) this.net.draw(ctx, 1 / k, view, { width: small ? 2.4 : 3.4, dot: small ? 2.6 : 4.2, hi });
    if (this.route) {
      this._routePath(ctx);
      ctx.strokeStyle = '#ffd76a';
      ctx.lineWidth = 3 / k;
      ctx.lineJoin = ctx.lineCap = 'round';
      if (this.route.direct) ctx.setLineDash([8 / k, 7 / k]);
      ctx.save();
      ctx.strokeStyle = '#101c31';
      ctx.lineWidth *= 1.85;
      ctx.stroke();
      ctx.restore();
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    const placed = [];
    const me = this._me();
    placed.push([X(me.x) - 12, Y(me.z) - 12, X(me.x) + 12, Y(me.z) + 12]);
    if (this.dest) placed.push([X(this.dest.wx) - 9, Y(this.dest.wz) - 9, X(this.dest.wx) + 9, Y(this.dest.wz) + 9]);
    const label = (text, x, y, { size = 13, weight = 600, align = 'left', color = '#fff', halo = 'rgba(10, 14, 20, 0.9)', alpha = 1 } = {}) => {
      ctx.font = `${weight} ${size}px ${FONT}`;
      const tw = ctx.measureText(text).width, h = size * 0.7;
      const x0 = align === 'left' ? x : align === 'right' ? x - tw : x - tw / 2;
      const box = [x0 - 2, y - h, x0 + tw + 2, y + h];
      if (box[0] < 0 || box[2] > a.w || box[1] < 0 || box[3] > a.h) return false;
      if (placed.some((q) => box[0] < q[2] && box[2] > q[0] && box[1] < q[3] && box[3] > q[1])) return false;
      placed.push(box);
      ctx.globalAlpha = alpha;
      ctx.textAlign = align;
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(3, size * 0.32);
      ctx.strokeStyle = halo;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
      ctx.globalAlpha = 1;
      return true;
    };
    // the districts' and the tile regions' names, while zoomed out
    if (k < 0.3) {
      const alpha = clamp((0.3 - k) / 0.08, 0, 1);
      const big = clamp(13 + (0.2 - k) * 40, 14, 19);
      for (const d of this.world.districts || []) label(t(`d.${d.key}`), X((d.box.x0 + d.box.x1) / 2), Y((d.box.z0 + d.box.z1) / 2), { size: big, weight: 700, align: 'center', color: '#ffe7a8', alpha });
      for (const r of this.regions) if (has(`r.${r.key}`)) label(t(`r.${r.key}`), X((r.x0 + r.x1) / 2), Y((r.z0 + r.z1) / 2), { size: big - 3, weight: 600, align: 'center', color: '#cfe3ff', alpha });
    }
    // the stations' names, the busiest first (zoomed far out only the big interchanges; with a line picked
    // out, its stations); one that would overlap another is left out
    if (this._linesOn()) {
      const pick = hi && this.net.lines.find((l) => l.id === hi);
      const min = pick ? 0 : k < 0.09 ? 9 : k < 0.16 ? 3 : 0;
      for (const st of this.net.stations) {
        if (pick ? !st.lines.includes(pick) : st.l.length < min) continue;
        const x = X(st.sx), y = Y(st.sz);
        if (x < -40 || y < -20 || x > a.w + 40 || y > a.h + 20) continue;
        const name = placeName(st.place);
        // right of the dot, else left, else above, else below
        for (const [tx, ty, align] of [[x + 9, y, 'left'], [x - 9, y, 'right'], [x, y - 15, 'center'], [x, y + 15, 'center']])
          if (label(name, tx, ty, { align })) {
            placed.push([x - 6, y - 6, x + 6, y + 6]);
            break;
          }
      }
    }
    // the place the card is open for: a ring
    if (this.card) {
      ctx.beginPath();
      ctx.arc(X(this.card.mark.x), Y(this.card.mark.z), 9, 0, Math.PI * 2);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#98f5ea';
      ctx.stroke();
    }
    // the destination, and you (an arrow pointing the way you face)
    if (this.dest) {
      ctx.beginPath();
      ctx.arc(X(this.dest.wx), Y(this.dest.wz), 7, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd76a';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#1a1f27';
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(X(me.x), Y(me.z));
    ctx.rotate(this.heading || 0);
    this._headingCone(ctx, 0, 0, 68);
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.lineTo(8, 9);
    ctx.lineTo(0, 4.5);
    ctx.lineTo(-8, 9);
    ctx.closePath();
    ctx.fillStyle = '#9bfff0';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#1a1f27';
    ctx.stroke();
    ctx.restore();
    // a scale, and where the map comes from
    const len = [50, 100, 200, 500, 1000, 2000, 5000].find((m) => m * k >= 70) || 5000, sx = 64, sy = a.h - 22;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(sx, sy - 5);
    ctx.lineTo(sx, sy);
    ctx.lineTo(sx + len * k, sy);
    ctx.lineTo(sx + len * k, sy - 5);
    ctx.stroke();
    ctx.font = `600 11px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fillText(len >= 1000 ? `${len / 1000} km` : `${len} m`, sx + len * k + 6, sy + 2);
    ctx.font = `500 10px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.fillText('出典：国土交通省 Project PLATEAU · © OpenStreetMap contributors', a.w - 10, a.h - 6);
  }

  // how far the middle of the map may go: the playable world and a margin
  _extent() {
    const bs = (this.world.districts || []).map((d) => d.box).concat(this.tiles.map((tl) => tl.box));
    if (!bs.length) return { x0: -6000, x1: 6000, z0: -6000, z1: 6000 };
    return { x0: Math.min(...bs.map((b) => b.x0)) - 3000, x1: Math.max(...bs.map((b) => b.x1)) + 3000, z0: Math.min(...bs.map((b) => b.z0)) - 3000, z1: Math.max(...bs.map((b) => b.z1)) + 3000 };
  }
}
