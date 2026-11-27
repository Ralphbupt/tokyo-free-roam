// Names over the district's headline sights (the landmarks marked `pin` in tools/landmarks.mjs, which
// reach city.json as places with pin: 1). Plain HTML laid over the canvas, so they are part of the HUD:
// H hides them with the rest, and they never appear in stills or recorded shots (those draw the canvas).

import { placeName, placeSub } from './i18n.js';
import * as THREE from 'three';

const CSS = `
#labels { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
#labels .lbl {
  position: absolute; left: 0; top: 0; display: none; white-space: nowrap; transform-origin: 50% 100%;
  font-size: 13px; font-weight: 600; letter-spacing: 0.02em; color: #fff;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85), 0 0 6px rgba(0, 0, 0, 0.55);
}
#labels .lbl::after {
  content: ''; position: absolute; left: 50%; top: 100%; width: 1px; height: 14px; margin-left: -0.5px;
  background: linear-gradient(rgba(255, 255, 255, 0.85), rgba(255, 255, 255, 0));
}
#labels .lbl small { display: block; font-size: 10px; font-weight: 400; opacity: 0.75; text-align: center; }
`;

export class Labels {
  // city: city.json (or null); parent: the element to draw into (the HUD)
  constructor(city, parent) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    this.root = document.createElement('div');
    this.root.id = 'labels';
    parent.prepend(this.root);
    this.items = [];
    if (city) this.addSet('', city.places);
    this.v = new THREE.Vector3();
    this.visible = true;
  }

  // A district's names (src/district.js): its places, in its own metres, and where its origin is in the world.
  addSet(key, places, offset = { x: 0, z: 0 }) {
    this.removeSet(key);
    for (const p of places || []) {
      if (!p.pin) continue;
      const el = document.createElement('div');
      el.className = 'lbl';
      // the name in the chosen language, the other form below (src/i18n.js placeName / placeSub)
      const name = document.createTextNode(placeName(p));
      const en = document.createElement('small');
      en.textContent = placeSub(p);
      el.append(name, en);
      this.root.append(el);
      // over the roof of a building or tower; over a street, park or bridge, a little above the ground
      this.items.push({ key, p, el, at: new THREE.Vector3(p.x + offset.x, (p.h || 0) + (p.h ? 10 : 30), p.z + offset.z), w: 0, shown: false });
    }
  }
  removeSet(key) {
    this.items = this.items.filter((it) => {
      if (it.key !== key) return true;
      it.el.remove();
      return false;
    });
  }

  // Is a building between the camera and this label's point? (this.colliders: the buildings, collide.js;
  // samples every 3 m along the sight line)
  _hidden(it, camera) {
    if (this._seen.has(it)) return this._seen.get(it);
    const a = camera.position, b = it.at, d = a.distanceTo(b), n = Math.ceil(d / 3);
    let hidden = false;
    for (let k = 1; k < n && !hidden; k++) {
      const t = k / n, y = a.y + (b.y - a.y) * t;
      if (this.colliders.hitPoint(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t, y - 0.01, y + 0.01)) hidden = true;
    }
    this._seen.set(it, hidden);
    return hidden;
  }

  // near: how far labels reach (metres): far when flying high, short on the ground
  // a language switch: every name again (src/i18n.js)
  relabel() {
    for (const it of this.items) {
      it.el.firstChild.textContent = placeName(it.p);
      it.el.lastChild.textContent = placeSub(it.p);
      it.w = 0;
    }
  }

  update(camera, near = 6000) {
    // the player can switch the names off (settings: game.labels)
    if (this.enabled === false) { if (!this.hidden) { this.hidden = true; this.root && (this.root.style.display = 'none'); } return; }
    if (this.hidden) { this.hidden = false; this.root && (this.root.style.display = ''); }
    const W = this.root.clientWidth, H = this.root.clientHeight;
    const low = !!this.colliders && camera.position.y < 45;
    if (low) near = Math.min(near, 700);
    // the sight lines are tested a few times a second (or when the camera has moved far), and remembered
    const now = performance.now();
    if (!this._at || now - this._at > 250 || this._from.distanceToSquared(camera.position) > 25) {
      this._at = now;
      (this._from ||= new THREE.Vector3()).copy(camera.position);
      this._seen = new Map();
    }
    const placed = [];
    const order = this.items.map((it) => ({ it, d: camera.position.distanceTo(it.at) })).sort((a, b) => a.d - b.d);
    for (const { it, d } of order) {
      const fade = this.visible ? Math.min(1, (near - d) / (near * 0.25)) : 0;
      this.v.copy(it.at).project(camera);
      let show = fade > 0.02 && this.v.z < 1 && Math.abs(this.v.x) < 1.1 && Math.abs(this.v.y) < 1.1;
      // from street level (walking, driving, a low flight): only a label whose point can be seen past the
      // buildings, and not the one for the place you are standing in (it would hang over your head)
      if (show && low) show = d > 60 && !this._hidden(it, camera);
      let x = 0, y = 0;
      if (show) {
        if (!it.w) {
          // measured once, laid out but unseen
          it.el.style.visibility = 'hidden';
          it.el.style.display = 'block';
          it.w = it.el.offsetWidth || 80;
          it.el.style.display = 'none';
          it.el.style.visibility = '';
        }
        x = (this.v.x * 0.5 + 0.5) * W;
        y = (-this.v.y * 0.5 + 0.5) * H - 14; // the stem stands on the point
        // nearer labels win where two would overlap
        const box = [x - it.w / 2 - 4, y - 32, x + it.w / 2 + 4, y];
        if (placed.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) show = false;
        else placed.push(box);
      }
      if (!show) {
        if (it.shown) it.el.style.display = 'none';
        it.shown = false;
        continue;
      }
      if (!it.shown) it.el.style.display = 'block';
      it.shown = true;
      it.el.style.opacity = fade.toFixed(2);
      it.el.style.transform = `translate(${(x - it.w / 2).toFixed(1)}px, ${(y - 32).toFixed(1)}px)`;
    }
  }
}
