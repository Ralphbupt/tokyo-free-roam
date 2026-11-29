// The railway and subway network (public/cities/<area>.transit.json, from tools/transit.mjs): stations as
// searchable places, the lines on the maps (nav.js draws them with drawLines), and, when the player asks
// for it (settings game.transit = 'all'), the lines in the city itself: a coloured band on the ground over
// every tunnel and a name over every station, seen from the air (they fade out below LOW metres).
//
// The file is loaded after the city is up (main.js), so the first load is no slower; nothing here runs
// per frame until the in-city overlay is switched on, and its meshes are only built then.
//
// Plain coloured lines, plain circles and the lines' names: no operator's symbols or logos.

import * as THREE from 'three';
import { lang, placeName } from './i18n.js';
import { simplify } from './kanji.js';

const LOW = 30, HIGH = 90; // m: camera heights over which the in-city overlay fades in

export async function loadTransit(key) {
  try {
    const res = await fetch(`/cities/${key}.transit.json`);
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

// a line's name in the chosen language: with its operator (東京メトロ銀座線), or short (銀座線)
export function lineName(l, short = false) {
  const i = { zh: 2, ja: 0, en: 1 }[lang()] ?? 1;
  const name = [l.ja, l.en, l.zh][i];
  if (short || !l.op[i]) return name;
  return i === 1 ? `${l.op[i]} ${name}` : `${l.op[i]}${name}`;
}

// what both sides of a search are compared as: no accents, case, spaces or punctuation, kanji simplified
export function norm(s) {
  return simplify(String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '')).toLowerCase().replace(/[\s\-‐'’"・·.,()〈〉（）「」_]/g, '');
}

export class Transit {
  // offset: where the district's origin lies in the world (src/datasets.js); its lines are drawn in its group
  constructor(data, city, offset = { x: 0, z: 0 }) {
    this.lines = data.lines;
    this.stations = data.stations;
    this.city = city;
    this.offset = offset;
    this.mode = 'map';
    // each segment's bounding box, so the minimap draws only what it shows
    for (const l of this.lines)
      for (const s of l.s) {
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (let i = 0; i < s.p.length; i += 2) {
          x0 = Math.min(x0, s.p[i]); x1 = Math.max(x1, s.p[i]);
          z0 = Math.min(z0, s.p[i + 1]); z1 = Math.max(z1, s.p[i + 1]);
        }
        s.box = [x0, z0, x1, z1];
      }
    for (const st of this.stations) st.lines = st.l.map((i) => this.lines[i]);
  }

  // ---------------------------------------------------------------- places
  // Every station becomes a place to search for (src/nav.js), found by any of its names or the names of
  // the lines that stop there. A landmark place for the same station (Shibuya Station in
  // tools/landmarks.mjs) keeps its own spot and gets the station's lines.
  addPlaces(places) {
    for (const st of this.stations) {
      const alias = [st.ja, st.en, st.zh];
      for (const l of st.lines) alias.push(l.ja, l.en, l.zh, l.op[0] + l.ja, `${l.op[1]} ${l.en}`, l.op[2] + l.zh);
      const ja = `${st.ja}駅`;
      const same = places.find((p) => (p.ja === ja || p.n === ja) && Math.hypot(p.x - st.x, p.z - st.z) < 600);
      const p = same || { n: `${st.en} Station`, en: `${st.en} Station`, ja, zh: `${st.zh}站`, x: st.x, z: st.z, h: 0 };
      if (same) {
        // (an OSM building or landmark named only in Japanese: give it the other names too)
        same.zh ||= `${st.zh}站`;
        same.ja ||= ja;
        if (!same.en && /[^\x00-\x7f]/.test(same.n)) same.en = `${st.en} Station`;
        // (its own spot is the middle of the station building: its label stays there, the way there goes
        // to the street spot: nav.js setDestination)
        same.go = { x: st.x, z: st.z };
        delete same._norm;
      }
      p.station = st;
      p.alias = alias.map(norm);
      if (!same) places.push(p);
      st.place = p;
    }
  }

  // ---------------------------------------------------------------- maps
  // Draw the lines and stations on a 2D canvas. ctx is set up so that (x - ox) * s, (z - oz) * s is a
  // point (s: canvas units per metre); px: how many canvas units make one pixel on screen.
  // view: [x0, z0, x1, z1] in metres, or null for everything.
  drawLines(ctx, ox, oz, s, px, view = null, opts = {}) {
    const width = (opts.width || 2.2) * px;
    const seen = (b) => !view || (b[2] > view[0] && b[0] < view[2] && b[3] > view[1] && b[1] < view[3]);
    const path = (p) => {
      ctx.beginPath();
      ctx.moveTo((p[0] - ox) * s, (p[1] - oz) * s);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo((p[i] - ox) * s, (p[i + 1] - oz) * s);
    };
    ctx.save();
    ctx.lineCap = ctx.lineJoin = 'round';
    // a dark casing under every line, then the colours; underground lines a little narrower and softer
    ctx.strokeStyle = 'rgba(14, 18, 26, 0.85)';
    for (const l of this.lines)
      for (const seg of l.s) {
        if (!seen(seg.box)) continue;
        ctx.lineWidth = (seg.u ? width : width * 1.25) + 2 * px;
        path(seg.p);
        ctx.stroke();
      }
    // (in reverse, so where lines share a track the subways and the Yamanote Line end up on top)
    for (const l of [...this.lines].reverse()) {
      ctx.strokeStyle = l.c;
      for (const seg of l.s) {
        if (!seen(seg.box)) continue;
        ctx.globalAlpha = seg.u ? 0.92 : 1;
        ctx.lineWidth = seg.u ? width : width * 1.25;
        path(seg.p);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    // stations: plain white circles, bigger where more lines meet
    const r0 = (opts.dot || 2.6) * px;
    for (const st of this.stations) {
      if (view && (st.sx < view[0] || st.sx > view[2] || st.sz < view[1] || st.sz > view[3])) continue;
      const r = r0 * (st.l.length > 2 ? 1.45 : st.l.length > 1 ? 1.2 : 1);
      ctx.beginPath();
      ctx.arc((st.sx - ox) * s, (st.sz - oz) * s, r, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.lineWidth = 1.4 * px;
      ctx.strokeStyle = '#141a24';
      ctx.stroke();
    }
    ctx.restore();
  }

  // every line on the map: the ones that stop in the district first
  legend() {
    const stops = new Set(this.stations.flatMap((st) => st.l));
    return this.lines
      .map((l, i) => ({ l, i, stops: stops.has(i) }))
      .sort((a, b) => b.stops - a.stops || a.i - b.i)
      .map(({ l }) => l);
  }

  // ---------------------------------------------------------------- the lines in the city
  setMode(mode, scene, hud) {
    this.mode = mode;
    const on = mode === 'all';
    if (on && !this.group) this._build(scene, hud);
    if (this.group) this.group.visible = on && this.fade > 0;
    if (this.root) this.root.style.display = on ? '' : 'none';
    if (!on && this.items) for (const it of this.items) it.shown = false, (it.el.style.display = 'none');
  }

  _build(scene, hud) {
    // one strip per underground run: two vertices per point, pushed apart across the line in the vertex
    // shader by a width that grows with distance, so a line reads the same from 100 m up and from 2 km
    const pos = [], side = [], col = [], idx = [];
    let n = 0;
    this.lines.forEach((l, li) => {
      const c = new THREE.Color(l.c);
      const y = 0.4 + li * 0.04; // lines sharing a tunnel route: a fixed order, no flicker
      for (const seg of l.s) {
        if (!seg.u) continue; // (tracks above ground are drawn as tracks: src/rails.js)
        const p = seg.p, m = p.length / 2;
        for (let i = 0; i < m; i++) {
          // the direction across the line at this point (mitred between the two neighbouring pieces)
          const ax = p[2 * Math.max(i - 1, 0)], az = p[2 * Math.max(i - 1, 0) + 1];
          const bx = p[2 * Math.min(i + 1, m - 1)], bz = p[2 * Math.min(i + 1, m - 1) + 1];
          let dx = bx - ax, dz = bz - az;
          const len = Math.hypot(dx, dz) || 1;
          dx /= len; dz /= len;
          for (const sgn of [-1, 1]) {
            pos.push(p[2 * i], y, p[2 * i + 1]);
            side.push(-dz * sgn, dx * sgn, sgn);
            col.push(c.r, c.g, c.b);
          }
          if (i < m - 1) idx.push(n, n + 1, n + 2, n + 1, n + 3, n + 2);
          n += 2;
        }
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 3));
    geo.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    this.uFade = { value: 0 };
    const mat = (through) =>
      new THREE.ShaderMaterial({
        uniforms: { uFade: this.uFade, uThrough: { value: through ? 1 : 0 } },
        transparent: true,
        depthWrite: false,
        depthTest: !through,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `
          attribute vec3 aSide, aColor;
          varying vec3 vColor;
          varying float vAcross;
          void main() {
            vec3 p = (modelMatrix * vec4(position, 1.0)).xyz; // (the district's group: src/district.js)
            float d = distance(cameraPosition, p);
            float w = clamp(d * 0.011, 3.5, 60.0); // about six pixels wide at any distance
            p.xz += aSide.xy * w * 0.5;
            vColor = aColor;
            vAcross = aSide.z;
            gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform float uFade, uThrough;
          varying vec3 vColor;
          varying float vAcross;
          void main() {
            float a = abs(vAcross);
            // a thin dark edge so a light line still reads on a light street
            vec3 c = mix(vColor, vColor * 0.35, smoothstep(0.62, 0.8, a));
            float alpha = (1.0 - smoothstep(0.86, 1.0, a)) * uFade * mix(0.95, 0.42, uThrough);
            gl_FragColor = vec4(c, alpha);
          }`,
      });
    const ground = new THREE.Mesh(geo, mat(false));
    // the same band seen through the buildings, faintly, so a line can be followed under a block
    const through = new THREE.Mesh(geo, mat(true));
    ground.renderOrder = 5;
    through.renderOrder = 4;
    ground.frustumCulled = through.frustumCulled = false;
    this.group = new THREE.Group();
    this.group.add(through, ground);
    scene.add(this.group);
    this.fade = 0;

    // the stations' names, as HTML over the canvas like labels.js (so they are part of the HUD: H hides them)
    const style = document.createElement('style');
    style.textContent = `
#transit-labels { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
#transit-labels .tl { position: absolute; left: 0; top: 0; display: none; white-space: nowrap; padding: 2px 7px 3px;
  border-radius: 6px; background: rgba(12, 18, 28, 0.72); border: 1px solid rgba(255, 255, 255, 0.22);
  font-size: 12px; font-weight: 600; color: #fff; }
#transit-labels .tl::after { content: ''; position: absolute; left: 50%; top: 100%; width: 2px; height: 16px; margin-left: -1px;
  background: linear-gradient(rgba(255, 255, 255, 0.9), rgba(255, 255, 255, 0)); }
#transit-labels .tl i { display: inline-block; width: 8px; height: 8px; margin: 0 0 1px 3px; border-radius: 50%;
  vertical-align: middle; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.5); }
#transit-labels .tl i:first-of-type { margin-left: 6px; }`;
    document.head.append(style);
    this.root = document.createElement('div');
    this.root.id = 'transit-labels';
    hud.prepend(this.root);
    this.items = this.stations.map((st) => {
      const el = document.createElement('div');
      el.className = 'tl';
      el.append(document.createTextNode(''));
      for (const l of st.lines) {
        const dot = document.createElement('i');
        dot.style.background = l.c;
        el.append(dot);
      }
      this.root.append(el);
      return { st, el, at: new THREE.Vector3(st.sx + this.offset.x, 0, st.sz + this.offset.z), w: 0, shown: false };
    });
    this.relabel();
    this.v = new THREE.Vector3();
  }

  // gone with its district (main.js): the in-city lines and the names
  dispose() {
    this.root?.remove();
    if (this.group) {
      this.group.removeFromParent();
      this.group.children[0].geometry.dispose();
      for (const m of this.group.children) m.material.dispose();
    }
    this.mode = 'off';
  }

  relabel() {
    if (!this.items) return;
    for (const it of this.items) {
      it.el.firstChild.textContent = it.st.place ? placeName(it.st.place) : it.st.ja;
      it.w = 0;
    }
  }

  // every frame (it returns at once unless the in-city overlay is on). film: a shot is playing or being
  // recorded, which never shows it
  update(camera, film = false) {
    if (this.mode !== 'all' || !this.group) return;
    const h = camera.position.y;
    const target = film ? 0 : Math.max(0, Math.min(1, (h - LOW) / (HIGH - LOW)));
    this.fade = film ? 0 : this.fade + (target - this.fade) * 0.15;
    if (Math.abs(this.fade - target) < 0.01) this.fade = target;
    this.uFade.value = this.fade;
    this.group.visible = this.fade > 0.01;
    const W = this.root.clientWidth, H = this.root.clientHeight, reach = 900 + h * 6;
    const placed = [];
    const order = this.items.map((it) => ({ it, d: camera.position.distanceTo(it.at) })).sort((a, b) => a.d - b.d);
    for (const { it, d } of order) {
      let show = this.fade > 0.05 && d < reach;
      let x = 0, y = 0;
      if (show) {
        this.v.copy(it.at).project(camera);
        show = this.v.z < 1 && Math.abs(this.v.x) < 1.05 && Math.abs(this.v.y) < 1.05;
      }
      if (show) {
        if (!it.w) {
          it.el.style.visibility = 'hidden';
          it.el.style.display = 'block';
          it.w = it.el.offsetWidth || 80;
          it.el.style.display = 'none';
          it.el.style.visibility = '';
        }
        x = (this.v.x * 0.5 + 0.5) * W;
        y = (-this.v.y * 0.5 + 0.5) * H - 16;
        const box = [x - it.w / 2 - 3, y - 24, x + it.w / 2 + 3, y];
        if (box[0] < 0 || box[2] > W || box[1] < 0) show = false; // whole, or not at all
        else if (placed.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) show = false;
        else placed.push(box);
      }
      if (!show) {
        if (it.shown) it.el.style.display = 'none';
        it.shown = false;
        continue;
      }
      if (!it.shown) it.el.style.display = 'block';
      it.shown = true;
      it.el.style.opacity = Math.min(1, this.fade * 1.2, (reach - d) / 300).toFixed(2);
      it.el.style.transform = `translate(${(x - it.w / 2).toFixed(1)}px, ${(y - 24).toFixed(1)}px)`;
    }
  }
}
