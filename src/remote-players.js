// Other players, drawn from the poses the room sends (net.js). Nobody is drawn as a person:
//  - on foot: the avatar each chose (avatars.js: a shiba, a lucky cat, a daruma, a fox-mask mascot, or the
//    old paper lantern), with the player's colour as its accent, walking, running and emoting
//  - flying: a slender glowing sword flying point first (御剑), banking into turns, trailing a ribbon of
//    light in the player's colour, the avatar riding on it; or, for those who picked it, a small mecha
//    (mecha.js) with the avatar in its open chest
//  - driving: one of the city's own cars, painted in the player's colour, lights on at night (main.js
//    draws these with the traffic: see `cars`)
// Over each one floats the player's nickname (plain text), fading with distance.
//
// Motion: every pose is stamped with the server's time; we draw everyone DELAY ms in the past, between the
// two poses around that moment, and carry on along the last velocity for up to EXTRAPOLATE ms if the next
// pose is late. A pose flagged as a teleport is jumped to, not glided to.

import * as THREE from 'three';
import { COLOURS, EMOTES, FLAG_TELEPORT, FLAG_REST, FLAG_BRAKE, FLAG_LIGHTS } from './net-protocol.js';
import { AvatarRig, avatarSystem, avatarKey, carBump } from './avatars.js';
import { MechaRig, mechaSystem, rideOf, avatarOf, SEATS } from './mecha.js';

const DELAY = 130;
const EXTRAPOLATE = 300;
const KEEP = 1500; // ms of poses kept per player
const TRAIL = 30; // points in a sword's light trail
const wrap = (a) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
const lerpAngle = (a, b, t) => a + wrap(b - a) * t;

// ---------------------------------------------------------------- shared look
let shared = null;
// A sword along -z (the point at -z), 2.6 m long: a flat diamond blade, a guard, a grip and a pommel.
function swordGeometries() {
  const blade = new THREE.BufferGeometry();
  const L = 1.9, W = 0.075, T = 0.018, tipLen = 0.32;
  // cross sections: at the guard (z = 0) and where the point begins, then the point
  const ring = (z, w) => [[0, T, z], [w, 0, z], [0, -T, z], [-w, 0, z]];
  const a = ring(0, W), b = ring(-(L - tipLen), W * 0.82), tip = [0, 0, -L];
  const pos = [], shade = [];
  const quad = (p, q, r, s, l) => { pos.push(...p, ...q, ...r, ...p, ...r, ...s); for (let i = 0; i < 6; i++) shade.push(l, l, l); };
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4, l = i % 2 ? 0.78 : 1.0; // two faces catch the light, two are in shade
    quad(a[i], a[j], b[j], b[i], l);
    pos.push(...b[i], ...b[j], ...tip);
    for (let k = 0; k < 3; k++) shade.push(l, l, l);
  }
  blade.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  blade.setAttribute('color', new THREE.Float32BufferAttribute(shade, 3));
  blade.computeVertexNormals();
  const guard = new THREE.BoxGeometry(0.36, 0.05, 0.07);
  const grip = new THREE.CylinderGeometry(0.022, 0.026, 0.42, 8).rotateX(Math.PI / 2).translate(0, 0, 0.24);
  const pommel = new THREE.SphereGeometry(0.045, 10, 8).translate(0, 0, 0.47);
  // the glow around the blade: a wider, flatter copy, drawn additively in the player's colour
  const halo = blade.clone().scale(2.6, 1.4, 1.04);
  return { blade, guard, grip, pommel, halo };
}
function makeShared() {
  return {
    sword: swordGeometries(),
    steel: new THREE.MeshBasicMaterial({ color: 0xdfe8f2, vertexColors: true }),
    gold: new THREE.MeshBasicMaterial({ color: 0xb48a46 }),
    wrap: new THREE.MeshBasicMaterial({ color: 0x3a2a24 }),
  };
}

// ---------------------------------------------------------------- one player's avatar
class Avatar {
  constructor(root, colour, key, ride = 'sword') {
    const S = shared, c = new THREE.Color(colour);
    this.colour = c;
    this.root = root;
    this.ride = ride; // 'sword' | 'mecha' (made when first needed)
    this.mecha = null;
    this.group = new THREE.Group();
    root.add(this.group);
    // the character (avatars.js draws every one of them in one call)
    this.rig = new AvatarRig(key, colour);
    this.sys = avatarSystem(root.parent || root);

    // the sword
    this.sword = new THREE.Group();
    const sw = S.sword;
    const haloMat = new THREE.MeshBasicMaterial({ color: c.clone().multiplyScalar(0.9), transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.sword.add(new THREE.Mesh(sw.blade, S.steel), new THREE.Mesh(sw.guard, S.gold), new THREE.Mesh(sw.grip, S.wrap), new THREE.Mesh(sw.pommel, S.gold), new THREE.Mesh(sw.halo, haloMat));
    this.sword.scale.setScalar(1.25);
    this.group.add(this.sword);

    // the light trail: a ribbon of TRAIL points, newest first
    this.trailPts = [];
    const g = new THREE.BufferGeometry();
    this.trailPos = new Float32Array(TRAIL * 2 * 3);
    this.trailCol = new Float32Array(TRAIL * 2 * 3);
    g.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.trailCol, 3));
    const idx = [];
    for (let i = 0; i < TRAIL - 1; i++) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
    g.setIndex(idx);
    this.trail = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    this.trail.frustumCulled = false;
    root.add(this.trail);
    this.roll = 0;
    this.lastYaw = null;
  }

  // p: { mode, x, y, z, yaw, pitch, vx, vy, vz }; y is the eye (fly) or the feet (walk)
  // more: { ground (on the ground, if known), remote (others' avatars: a car's bump is drawn as a hop) }
  draw(p, dt, time, night, more = null) {
    if (this.ride === 'mecha' || this.mecha?.visible) return this.drawMecha(p, dt, night, more);
    const flying = p.mode === 'fly', walking = p.mode === 'walk';
    this.group.visible = flying;
    this.sword.visible = flying;
    if (!flying) this.trailPts.length = 0;
    this.trail.visible = flying && this.trailPts.length > 1;
    const glow = 0.45 + 0.55 * night;
    const s = this.input || (this.input = {});
    s.x = p.x; s.y = p.y; s.z = p.z; s.vx = p.vx; s.vy = p.vy; s.vz = p.vz; s.look = p.yaw;
    s.ground = more?.ground ?? Math.abs(p.vy) < 0.6;
    s.remote = more?.remote ?? true;
    s.ride = null;
    s.turn = 0;
    if (walking) {
      this.rig.update(dt, s);
      this.sys.draw(this.rig);
      return;
    }
    if (!flying) {
      this.rig.visible = false;
      return;
    }
    // point first along the velocity when moving, else where the player looks; bank into turns
    const sp = Math.hypot(p.vx, p.vy, p.vz);
    const yaw = sp > 2 ? Math.atan2(p.vx, -p.vz) : p.yaw;
    const pitch = sp > 2 ? Math.atan2(p.vy, Math.hypot(p.vx, p.vz)) : p.pitch * 0.5;
    const turn = this.lastYaw === null || dt <= 0 ? 0 : wrap(yaw - this.lastYaw) / dt;
    this.lastYaw = yaw;
    this.roll += (Math.max(-0.9, Math.min(0.9, -turn * 0.35)) - this.roll) * (1 - Math.exp(-dt * 4));
    // the sword flies under the flyer's eye; the avatar rides on the blade
    this.group.position.set(p.x, p.y - 1.1 + Math.sin(time * 1.7) * 0.06, p.z);
    this.group.rotation.set(pitch, -yaw, this.roll, 'YXZ');
    this.sword.children[4].material.opacity = 0.3 + 0.35 * night;
    this.updateTrail(sp, glow); // (updates the group's matrix)
    s.ride = this.group.matrixWorld;
    s.turn = this.roll;
    this.rig.update(dt, s);
    this.sys.draw(this.rig);
  }

  // the mecha instead of the sword: it carries the avatar in its chest while flying, and folds away round it
  // after landing (on foot the avatar walks as usual meanwhile)
  drawMecha(p, dt, night, more) {
    const flying = p.mode === 'fly' && this.ride === 'mecha', walking = p.mode === 'walk';
    this.group.visible = this.sword.visible = this.trail.visible = false;
    this.trailPts.length = 0;
    if (!this.mecha) {
      this.mecha = new MechaRig(this.colour);
      this.mechaSys = mechaSystem(this.root.parent || this.root);
      this.root.add(this.mecha.trail);
    }
    const m = this.mecha, s = this.input || (this.input = {});
    s.x = p.x; s.y = p.y; s.z = p.z; s.vx = p.vx; s.vy = p.vy; s.vz = p.vz; s.look = p.yaw;
    s.ground = more?.ground ?? Math.abs(p.vy) < 0.6;
    s.remote = more?.remote ?? true;
    s.ride = null;
    s.seat = null;
    s.turn = 0;
    const mi = this.mechaIn || (this.mechaIn = {});
    mi.flying = flying; mi.x = p.x; mi.y = p.y; mi.z = p.z; mi.vx = p.vx; mi.vy = p.vy; mi.vz = p.vz; mi.yaw = p.yaw;
    if (flying) {
      m.update(dt, mi);
      s.ride = m.seatMatrix;
      s.seat = SEATS[this.rig.key] || SEATS.shiba;
      this.rig.update(dt, s);
      this.sys.draw(this.rig);
      this.mechaSys.draw(m);
      return;
    }
    if (walking) {
      this.rig.update(dt, s);
      this.sys.draw(this.rig);
    } else this.rig.visible = false;
    // folding away round where the avatar stands
    mi.heading = this.rig.h ?? p.yaw;
    mi.vx = mi.vy = mi.vz = 0;
    m.update(dt, mi);
    if (m.visible) this.mechaSys.draw(m);
  }

  updateTrail(speed, glow) {
    // the trail starts at the pommel and is laid down as the sword moves
    const g = this.group;
    g.updateMatrixWorld();
    const tail = new THREE.Vector3(0, 0, 0.6).applyMatrix4(g.matrixWorld);
    const side = new THREE.Vector3(1, 0, 0).transformDirection(g.matrixWorld);
    const pts = this.trailPts;
    if (!pts.length || pts[0].p.distanceToSquared(tail) > 0.25) pts.unshift({ p: tail.clone(), s: side.clone() });
    else pts[0].p.copy(tail);
    if (pts.length > TRAIL) pts.length = TRAIL;
    const c = this.colour, n = pts.length;
    for (let i = 0; i < TRAIL; i++) {
      const q = pts[Math.min(i, n - 1)], f = i < n ? 1 - i / n : 0;
      const w = 0.015 + 0.09 * f * Math.min(1, speed / 30); // widest at the sword, thinning away
      const k = 0.42 * glow * f ** 2.5; // fades out; kept dim enough that the city's glow pass does not blow it out
      for (let e = 0; e < 2; e++) {
        const o = (2 * i + e) * 3, sgn = e ? 1 : -1;
        this.trailPos[o] = q.p.x + q.s.x * w * sgn;
        this.trailPos[o + 1] = q.p.y + q.s.y * w * sgn;
        this.trailPos[o + 2] = q.p.z + q.s.z * w * sgn;
        this.trailCol[o] = c.r * k;
        this.trailCol[o + 1] = c.g * k;
        this.trailCol[o + 2] = c.b * k;
      }
    }
    this.trail.geometry.attributes.position.needsUpdate = true;
    this.trail.geometry.attributes.color.needsUpdate = true;
    this.trail.visible = n > 1;
  }

  dispose(root) {
    root.remove(this.group, this.trail);
    this.trail.geometry.dispose();
    this.mecha?.dispose();
  }
}

// ---------------------------------------------------------------- everyone
export class RemotePlayers {
  constructor(scene, hud) {
    shared ||= makeShared();
    this.root = new THREE.Group();
    this.root.name = 'remote players';
    scene.add(this.root);
    this.players = new Map(); // id -> { id, name, colour, samples: [{ t, pose }], view, avatar, car, label }
    this.cars = []; // car-shaped stand-ins for the drivers: main.js draws them with the traffic
    this.labels = document.createElement('div');
    this.labels.className = 'mp-labels';
    hud.prepend(this.labels);
    this.v = new THREE.Vector3();
    this.showNames = true;
    this.nameReach = 600;
    this.time = 0;
  }

  add({ id, name, colour, vf, av }) {
    let p = this.players.get(id);
    if (!p) {
      const hex = COLOURS[colour] || COLOURS[0];
      const label = document.createElement('div');
      label.className = 'mp-name';
      const dot = document.createElement('i');
      dot.style.background = hex;
      const text = document.createElement('span');
      const emote = document.createElement('b');
      label.append(emote, dot, text);
      this.labels.append(label);
      const c = new THREE.Color(hex);
      p = { id, samples: [], view: null, avatar: new Avatar(this.root, hex, avatarKey(avatarOf(av)), rideOf(av)), label, text, emote, emoteUntil: 0, hex,
        car: { x: 0, y: 0, z: 0, h: 0, pitch: 0, type: 'sedan', tint: [c.r, c.g, c.b], dark: false, len: 4.6, half: 2.3, speed: 0, remote: true } };
      this.players.set(id, p);
    }
    p.name = name;
    p.vf = !!vf;
    if (p.avatar.rig.key !== avatarKey(avatarOf(av))) p.avatar.rig.setLook(avatarKey(avatarOf(av)), p.hex);
    p.avatar.ride = rideOf(av); // (av = the avatar + 8 for the mecha: docs/PROTOCOL.md)
    p.text.textContent = name; // plain text only: names are never parsed as HTML
    return p;
  }
  remove(id) {
    const p = this.players.get(id);
    if (!p) return;
    p.avatar.dispose(this.root);
    p.label.remove();
    this.players.delete(id);
  }
  clear() {
    for (const id of [...this.players.keys()]) this.remove(id);
  }

  // a snapshot from the room: { time, players: [{ id, age, ...pose }] }
  receive(snap, selfId) {
    for (const s of snap.players) {
      if (s.id === selfId) continue;
      const p = this.players.get(s.id);
      if (!p) continue; // poses can arrive before the join; the next one will do
      const t = snap.time - s.age;
      const last = p.samples[p.samples.length - 1];
      if (last && t <= last.t) continue;
      p.samples.push({ t, pose: s });
      while (p.samples.length > 2 && p.samples[1].t < t - KEEP) p.samples.shift();
    }
  }
  emote(id, e) {
    const p = this.players.get(id);
    if (!p) return;
    p.emote.textContent = EMOTES[e] || '';
    p.emoteUntil = this.time + 2.5;
    p.avatar.rig.emote(e);
  }
  position(id) {
    return this.players.get(id)?.view || null;
  }

  // now: the server's clock (ms)
  update(dt, now, camera, night) {
    this.time += dt;
    const at = now - DELAY;
    this.cars.length = 0;
    const W = this.labels.clientWidth, H = this.labels.clientHeight;
    for (const p of this.players.values()) {
      const view = this.sample(p, at);
      p.view = view;
      if (!view) {
        p.avatar.group.visible = p.avatar.trail.visible = false;
        if (p.avatar.mecha) p.avatar.mecha.trail.visible = false;
        p.label.style.opacity = 0;
        continue;
      }
      if (view.mode === 'drive') {
        const c = p.car;
        c.x = view.x; c.y = view.y; c.z = view.z; c.h = view.yaw; c.pitch = view.pitch;
        c.type = view.vehicle || 'sedan';
        c.speed = Math.hypot(view.vx, view.vz);
        c.vx = view.vx; c.vz = view.vz;
        // what a CarRig needs to draw it moving (multiplayer.js gives the nearest few one)
        const ahead = view.vx * Math.sin(view.yaw) - view.vz * Math.cos(view.yaw);
        c.steer = view.steer * 0.6;
        c.spin = (c.spin || 0) + (ahead / 0.34) * dt;
        c.gear = ahead < -0.3 ? -1 : 1;
        c.braking = !!(view.flags & FLAG_BRAKE);
        c.dark = !(view.flags & FLAG_LIGHTS);
        c.body ||= { roll: 0, pitch: 0, lift: 0 };
        c.len = c.type === 'bus' ? 12 : c.type === 'truck' ? 7.6 : 4.8;
        c.half = c.len / 2;
        this.cars.push(c);
      }
      // a car of ours coming at someone on foot: they hop aside (our traffic is our own: only we see it)
      if (view.mode === 'walk' && this.traffic) {
        const push = carBump(view.x, view.y, view.z, this.traffic);
        if (push) p.avatar.rig.bump(push[0], push[1]);
      }
      p.avatar.draw(view, dt, this.time + p.id, night);
      // the name, over the head / the car / the sword
      const tall = p.avatar.rig.model.height * (p.avatar.rig.drawScale || 1);
      const lift = view.mode === 'drive' ? 2.1 : view.mode === 'walk' ? tall + 0.45 : p.avatar.ride === 'mecha' ? 2.4 : Math.max(0.4, tall - 0.6);
      this.v.set(view.x, view.y + lift, view.z);
      const d = camera.position.distanceTo(this.v);
      const reach = view.mode === 'fly' ? this.nameReach * 2 : this.nameReach;
      this.v.project(camera);
      const emoting = this.time < p.emoteUntil;
      p.emote.style.display = emoting ? '' : 'none';
      const fade = this.showNames || emoting ? Math.max(0, Math.min(1, (reach - d) / (reach * 0.4))) : 0;
      if (this.v.z > 1 || fade <= 0) {
        p.label.style.opacity = 0;
        continue;
      }
      p.label.style.opacity = fade.toFixed(2);
      const scale = Math.max(0.7, Math.min(1, 40 / Math.max(1, d) + 0.6));
      p.label.style.transform = `translate(${((this.v.x + 1) / 2) * W}px, ${((1 - this.v.y) / 2) * H}px) translate(-50%, -100%) scale(${scale.toFixed(2)})`;
    }
  }

  // where p was at time t (ms, server clock): between the two poses around t, or carried on from the last
  sample(p, t) {
    const s = p.samples;
    if (!s.length) return null;
    let i = s.length - 1;
    while (i > 0 && s[i].t > t) i--;
    const a = s[i], b = s[i + 1];
    const out = p.out || (p.out = {});
    if (!b || t < a.t) {
      // past the newest pose: carry on along its velocity for a moment (not after a 'rest')
      const q = a.pose, ahead = q.flags & FLAG_REST ? 0 : Math.max(0, Math.min(EXTRAPOLATE, t - a.t)) / 1000;
      return Object.assign(out, q, { x: q.x + q.vx * ahead, y: q.y + q.vy * ahead, z: q.z + q.vz * ahead });
    }
    // a teleport, or a change of mode: jump when its moment comes
    if (b.pose.flags & FLAG_TELEPORT || b.pose.mode !== a.pose.mode) return Object.assign(out, a.pose);
    const f = (t - a.t) / Math.max(1, b.t - a.t), A = a.pose, B = b.pose;
    Object.assign(out, B);
    out.x = A.x + (B.x - A.x) * f;
    out.y = A.y + (B.y - A.y) * f;
    out.z = A.z + (B.z - A.z) * f;
    out.yaw = lerpAngle(A.yaw, B.yaw, f);
    out.pitch = A.pitch + (B.pitch - A.pitch) * f;
    out.vx = A.vx + (B.vx - A.vx) * f;
    out.vy = A.vy + (B.vy - A.vy) * f;
    out.vz = A.vz + (B.vz - A.vz) * f;
    return out;
  }
}

// The local player's own sword (for the chase view while flying): the same avatar, drawn from our pose.
export class SelfSword {
  constructor(scene, colour, key, ride = 'sword') {
    shared ||= makeShared();
    this.root = new THREE.Group();
    scene.add(this.root);
    this.avatar = new Avatar(this.root, colour, key, ride);
    this.time = 0;
    this.hide();
  }
  setColour(colour, key = this.avatar.rig.key, ride = this.avatar.ride) {
    const parent = this.root, rig = this.avatar.rig;
    this.avatar.dispose(parent);
    this.avatar = new Avatar(parent, colour, key, ride);
    if (rig.key === this.avatar.rig.key) this.avatar.rig = rig; // keep its pose
    this.avatar.rig.setLook(key, colour);
  }
  get ride() {
    return this.avatar.ride;
  }
  get mecha() {
    return this.avatar.mecha;
  }
  get rig() {
    return this.avatar.rig;
  }
  hide() {
    this.avatar.group.visible = this.avatar.trail.visible = false;
    this.avatar.rig.visible = false;
    this.avatar.trailPts.length = 0;
    const m = this.avatar.mecha;
    if (m) {
      // (the first-person view: nothing of ours is drawn, and the mecha starts folded next time)
      m.deploy = 0;
      m.visible = m.trail.visible = false;
      m.flying = false;
    }
  }
  // more: { ground } (ours: the player's own physics knows)
  draw(pose, dt, night, more) {
    this.time += dt;
    this.avatar.rig.local = true; // (drawn life size: only others grow with distance)
    this.avatar.draw(pose, dt, this.time, night, { remote: false, ...more });
  }
}
