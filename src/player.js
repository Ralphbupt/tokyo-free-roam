// First-person player with two modes: free flight, and walking with gravity.
// this.pos is the eye position. Yaw 0 looks north (-z); positive yaw turns right (east).

import * as THREE from 'three';
import { DriveCam, PLAYER_VIEWS } from './drive-cam.js';
import { t } from './i18n.js';

const EYE = 1.7;
const FLY_SPEED = 55, FLY_BOOST = 250;
const WALK_SPEED = 2.2, RUN_SPEED = 6; // a brisk walk by default, a run with Shift (was a jog and a sprint: too fast on foot)
// Flying is slow near the ground and fast up high: the speed grows with the height above the street, so
// the same key press is a stroll between the buildings and a flight across the district from 300 m.
const flySpeed = (y) => 9 + (FLY_SPEED - 9) * Math.min(1, Math.max(0, (y - 12) / 150));
const GRAVITY = 28, TERMINAL = 75, JUMP = 9;
const wrap = (a) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;

export class Player {
  constructor(camera, colliders, spawn, bounds) {
    this.camera = camera;
    this.colliders = colliders;
    this.bounds = bounds;
    this.pos = new THREE.Vector3(spawn.x, spawn.y, spawn.z);
    this.yaw = ((spawn.yaw || 0) * Math.PI) / 180;
    this.pitch = -0.16;
    this.vel = new THREE.Vector3();
    this.mode = 'fly';
    this.onGround = false;
    this.speed = 0;
    this.keys = new Set();
    this.active = false; // set once the player has clicked to start
    // On foot the camera normally sits behind the player's own figure (C switches to first person).
    this.thirdPerson = true;
    this.figure = { x: 0, y: 0, z: 0, h: this.yaw, speed: 0, phase: 0, kind: -1, scale: 1, tilt: 0 };
    this.view = 'chase'; // which camera films the car (drive-cam.js): C cycles PLAYER_VIEWS
    // the view's controls (look.js and settings.js set these): the on-foot camera arm (the wheel zooms it
    // in to first person), the chase distance in a car, the flight-speed factor, holding to look behind
    this.armLen = 4.2;
    this.chaseZoom = 1;
    this.flyMul = 1;
    this.lookBack = false;
    this.prefs = { flyPitchMove: true, autoCentre: true, centreDelay: 2 };
    this.reverseT = 0;
    this.autopilot = null; // (car, dt) -> input: someone else drives (src/tour.js); the keys and pad are ignored
  }

  // The wheel (look.js): steps > 0 = away / slower. Returns a short notice for the screen, or ''.
  zoom(steps) {
    const f = Math.pow(1.15, steps);
    if (this.mode === 'walk') {
      if (!this.thirdPerson) {
        if (steps <= 0) return '';
        this.thirdPerson = true;
        this.armLen = 1.6;
        return t('zoom.third');
      }
      this.armLen *= f;
      if (this.armLen < 1.1) {
        this.thirdPerson = false;
        this.armLen = 1.6;
        return t('zoom.first');
      }
      this.armLen = Math.min(9, this.armLen);
      return '';
    }
    if (this.mode === 'drive') {
      this.chaseZoom = Math.max(0.6, Math.min(2.2, this.chaseZoom * f));
      return t('zoom.chase', { p: Math.round(this.chaseZoom * 100) });
    }
    this.flyMul = Math.max(0.25, Math.min(4, this.flyMul / f));
    return t('zoom.fly', { v: this.flyMul.toFixed(2) });
  }

  // The gamepad's right stick, after a round dead zone: { x, y } in -1..1, or null.
  padLook(dead = 0.15) {
    const list = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    for (const g of list || []) {
      if (!g || g.mapping !== 'standard') continue;
      const x = g.axes[2] || 0, y = g.axes[3] || 0, m = Math.hypot(x, y);
      if (m <= dead) continue;
      const k = Math.min(1, (m - dead) / (1 - dead)) ** 1.6 / m; // a gentle curve: fine aim near the centre
      return { x: x * k, y: y * k };
    }
    return null;
  }

  // C while driving: the next camera
  nextView() {
    this.view = PLAYER_VIEWS[(PLAYER_VIEWS.indexOf(this.view) + 1) % PLAYER_VIEWS.length];
    this.orbit = 0;
    this.driveCam?.reset();
  }

  // A gamepad in the standard mapping, if one is connected: right trigger throttle, left trigger brake and
  // reverse, left stick steering, A handbrake, right bumper boost. Null when there is none (or it is idle).
  pad() {
    const list = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    for (const g of list || []) {
      if (!g || g.mapping !== 'standard') continue;
      const b = (i) => (g.buttons[i] ? g.buttons[i].value : 0), stick = g.axes[0] || 0;
      const r = Math.abs(stick) < 0.12 ? 0 : (stick - Math.sign(stick) * 0.12) / 0.88;
      const f = b(7) - b(6);
      if (!f && !r && !b(0) && !b(5)) continue;
      return { f, r, handbrake: b(0) > 0.5, boost: b(5) > 0.5 };
    }
    return null;
  }

  // mouse counts (kept for old callers): 0.0022 rad a count
  look(dx, dy) {
    this.lookBy(dx * 0.0022, -dy * 0.0022);
  }
  // Turn the view by radians (look.js): yaw to the right, pitch up. In a car it swings the chase camera.
  lookBy(dyaw, dpitch, driveSens = 1) {
    if (this.mode === 'drive') {
      this.orbit = wrap(this.orbit + dyaw * 1.35 * driveSens);
      this.orbitPitch = Math.max(0.04, Math.min(1.25, this.orbitPitch - dpitch * 0.9 * driveSens));
      this.orbitIdle = 0;
      return;
    }
    this.yaw = wrap(this.yaw + dyaw);
    this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + dpitch)); // just short of straight up/down: no flip
  }

  // Get into a car (walk -> drive).
  enter(vehicle) {
    this.mode = 'drive';
    this.vehicle = vehicle;
    vehicle.dark = false;
    this.camH = vehicle.h;
    this.orbit = 0;
    this.orbitPitch = 0.22;
    this.driveCam?.reset();
    this.orbitIdle = 9;
    this.vel.set(0, 0, 0);
  }

  // Step out beside the car (drive -> walk). Returns false if there is no room on either side.
  exit() {
    const v = this.vehicle;
    const cos = Math.cos(v.h), sin = Math.sin(v.h);
    for (const side of [-1, 1, 0]) {
      // driver's side first, then the passenger side, then behind the car
      const x = side ? v.x + cos * side * 2.1 : v.x - sin * (v.len / 2 + 1.2);
      const z = side ? v.z + sin * side * 2.1 : v.z + cos * (v.len / 2 + 1.2);
      if (this.colliders.hit(x, z, v.y + 0.7, v.y + 1.85, 0.35)) continue;
      v.vx = v.vz = 0;
      v.dark = true;
      this.camera.fov = 70; // (the driving cameras change the lens)
      this.camera.updateProjectionMatrix();
      this.vehicle = null;
      this.mode = 'walk';
      this.pos.set(x, v.y + EYE, z);
      this.yaw = v.h;
      this.pitch = -0.05;
      this.vel.set(0, 0, 0);
      this.onGround = false;
      return true;
    }
    return false;
  }

  _drive(dt) {
    const v = this.vehicle;
    const keys = this._axes();
    const pad = this.active ? this.pad() : null;
    const input = this.autopilot ? this.autopilot(v, dt) : pad || { f: keys.f, r: keys.r, handbrake: this.active && this.key('Space'), boost: keys.boost };
    // (driveColliders: one district's own solids, whose grid drive.js reads; main.js sets it, as the player's
    // colliders answer for every loaded district at once)
    v.update(dt, input, this.driveColliders || this.colliders, this.solids ? this.solids(v) : [], this.bounds, this.surfaces, this.obstacles);
    this.speed = Math.abs(v.speed);

    // the camera (drive-cam.js); the mouse swings the chase view round, and once you stop touching it (and
    // the car is moving) it eases back behind the car, quicker at speed. Held: look behind. Reversing for a
    // moment turns the camera round to look where the car goes.
    this.orbitIdle += dt;
    const pr = this.prefs;
    if (pr.autoCentre && this.orbitIdle > pr.centreDelay && this.speed > 2) {
      const back = 1 - Math.exp(-dt * (1.2 + this.speed * 0.06));
      this.orbit -= this.orbit * back;
      this.orbitPitch += (0.22 - this.orbitPitch) * back;
    }
    this.reverseT = v.speed < -1.5 ? this.reverseT + dt : Math.max(0, this.reverseT - dt * 2);
    const behind = this.lookBack || (this.active && this.key('KeyQ'));
    if (!this.driveCam) this.driveCam = new DriveCam(this.colliders, this.surfaces);
    const cam = this.driveCam;
    if (behind !== this.wasBehind) cam.reset(); // looking back is a cut, not a swing
    this.wasBehind = behind;
    cam.setMode(behind ? 'chase' : this.view);
    const turn = (behind ? Math.PI : 0) + (this.reverseT > 1 ? Math.PI : 0);
    cam.update(dt, v, { calm: true, orbit: (this.view === 'chase' || behind ? this.orbit : 0) + turn, orbitPitch: this.orbitPitch, boost: input.boost && input.f > 0, zoom: this.chaseZoom, shake: this.shake ?? 1 });
    this.camH = v.h;
    this.pos.copy(cam.pos);
    this.camera.position.copy(cam.pos);
    this.camera.quaternion.copy(cam.quat);
    if (Math.abs(this.camera.fov - cam.fov) > 0.01) {
      this.camera.fov = cam.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  toggleMode() {
    if (this.mode === 'drive') return;
    this.mode = this.mode === 'fly' ? 'walk' : 'fly';
    if (this.mode === 'walk') {
      this.vel.set(0, Math.min(this.vel.y, 0), 0);
      this.onGround = false;
    } else {
      this.vel.set(0, 6, 0); // a little hop into the air
    }
  }

  key(code) {
    return this.keys.has(code);
  }

  update(dt) {
    if (this.mode === 'drive') {
      this._drive(dt);
      return;
    }
    const before = this.pos.clone();
    if (this.mode === 'fly') this._fly(dt);
    else this._walk(dt);

    // stay near the city
    const b = this.bounds, m = 1800;
    this.pos.x = Math.max(b.x0 - m, Math.min(b.x1 + m, this.pos.x));
    this.pos.z = Math.max(b.z0 - m, Math.min(b.z1 + m, this.pos.z));

    this.speed = dt > 0 ? before.distanceTo(this.pos) / dt : 0;

    // the figure faces the way it is moving, and its walk cycle advances with the distance covered
    const fig = this.figure, pace = Math.hypot(this.vel.x, this.vel.z);
    if (this.mode === 'walk' && pace > 0.4) fig.h += wrap(Math.atan2(this.vel.x, -this.vel.z) - fig.h) * Math.min(1, dt * 10);
    fig.x = this.pos.x;
    fig.y = this.pos.y - EYE;
    fig.z = this.pos.z;
    fig.speed = this.onGround ? pace : 0;
    // time spent off the ground, for the jump animation
    fig.air = this.mode === 'walk' && !this.onGround ? (fig.air || 0) + dt : 0;
    fig.phase += pace * dt * ((2 * Math.PI) / 1.4); // same convention as the passers-by: 2*pi per 1.4 m

    this.camera.rotation.set(this.pitch, -this.yaw, 0, 'YXZ');
    if (this.mode !== 'walk' || !this.thirdPerson) {
      this.camera.position.copy(this.pos);
      return;
    }
    // third person: a spring arm from just above the head, a little over the right shoulder, back along the
    // view. Anything solid between head and camera shortens the arm at once (the camera keeps 0.35 m clear
    // of walls, so the near plane never cuts into them); it lets out again smoothly.
    const cp = Math.cos(this.pitch), dx = Math.sin(this.yaw) * cp, dy = Math.sin(this.pitch), dz = -Math.cos(this.yaw) * cp;
    const R = 0.45; // the camera's clearance (its near plane is 0.4 m)
    // the arm's pivot and length suit the avatar (multiplayer.js: a shiba is framed lower and closer)
    const hy = this.pos.y - EYE + (this.aimHeight ?? EYE + 0.25), reach = this.armLen * (this.armScale ?? 1);
    // over the right shoulder when there is room beside the head, else straight behind it
    let shoulder = 0.35 * Math.min(1, this.armLen / 3);
    if (this.colliders.hit(this.pos.x + Math.cos(this.yaw) * shoulder, this.pos.z + Math.sin(this.yaw) * shoulder, hy - 0.3, hy + 0.3, R)) shoulder = 0;
    const hx = this.pos.x + Math.cos(this.yaw) * shoulder, hz = this.pos.z + Math.sin(this.yaw) * shoulder;
    let t = 1;
    if (this.colliders.hit(hx, hz, hy - 0.3, hy + 0.3, R)) t = 0;
    else
      for (let i = 1; i <= 24; i++) {
        const k = i / 24, py = hy - dy * reach * k + 0.3 * k;
        if (py < fig.y + 0.3 || this.colliders.hit(hx - dx * reach * k, hz - dz * reach * k, py - 0.3, py + 0.3, R)) {
          t = (i - 1) / 24;
          break;
        }
      }
    if (this.arm === undefined || t < this.arm) this.arm = t;
    else this.arm += (t - this.arm) * (1 - Math.exp(-dt * 4));
    const a = this.arm;
    this.camera.position.set(hx - dx * reach * a, hy - dy * reach * a + 0.3 * a, hz - dz * reach * a);
  }

  // The player's figure, when it should be drawn (on foot in third person), else null.
  get visibleFigure() {
    return this.mode === 'walk' && this.thirdPerson ? this.figure : null;
  }

  _axes() {
    const a = this.active;
    // (this.stick: touch.js's joystick and climb / sink buttons, -1..1, added to the keys')
    const s = a && this.stick, clamp = (v) => Math.max(-1, Math.min(1, v));
    return {
      f: a ? clamp((this.key('KeyW') || this.key('ArrowUp') ? 1 : 0) - (this.key('KeyS') || this.key('ArrowDown') ? 1 : 0) + (s ? s.f : 0)) : 0,
      r: a ? clamp((this.key('KeyD') || this.key('ArrowRight') ? 1 : 0) - (this.key('KeyA') || this.key('ArrowLeft') ? 1 : 0) + (s ? s.r : 0)) : 0,
      u: a ? clamp((this.key('Space') || this.key('KeyE') ? 1 : 0) - (this.key('KeyQ') || this.key('KeyC') ? 1 : 0) + (s ? s.u : 0)) : 0,
      boost: a && (this.key('ShiftLeft') || this.key('ShiftRight') || !!(s && s.boost)),
    };
  }

  _fly(dt) {
    const { f, r, u, boost } = this._axes();
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch), sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    // forward is along the ground by default (Space/E and Q/C climb and sink); optionally along the view
    const along = this.prefs.flyPitchMove;
    const want = along ? new THREE.Vector3(sy * cp * f + cy * r, sp * f + u, -cy * cp * f + sy * r) : new THREE.Vector3(sy * f + cy * r, u, -cy * f + sy * r);
    if (want.lengthSq() > 1) want.normalize();
    const base = flySpeed(this.pos.y) * this.flyMul;
    want.multiplyScalar(boost ? Math.min(FLY_BOOST, base * 4.5) : base);
    this.vel.lerp(want, 1 - Math.exp(-dt * 5));
    if (this.vel.lengthSq() < 0.0004) this.vel.set(0, 0, 0);

    // the street is solid, and so is every building
    const blocked = (x, y, z) => y < 1.2 || this.colliders.hit(x, z, y - 0.9, y + 0.4, 0.4);
    this._sweep(this.vel.x * dt, this.vel.y * dt, this.vel.z * dt, blocked);
    this.pos.y = Math.min(this.pos.y, 2500);
  }

  _walk(dt) {
    const { f, r, boost } = this._axes();
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const want = new THREE.Vector3(sy * f + cy * r, 0, -cy * f + sy * r);
    if (want.lengthSq() > 1) want.normalize();
    want.multiplyScalar(boost ? RUN_SPEED : WALK_SPEED);
    const k = 1 - Math.exp(-dt * (this.onGround ? 12 : 2.5));
    this.vel.x += (want.x - this.vel.x) * k;
    this.vel.z += (want.z - this.vel.z) * k;

    // horizontal move: blocked by anything taller than a step
    const feet0 = this.pos.y - EYE;
    const blocked = (x, y, z) => this.colliders.hit(x, z, y - EYE + 0.7, y + 0.15, 0.35);
    this._sweep(this.vel.x * dt, 0, this.vel.z * dt, blocked);

    // vertical move: gravity, then land on whatever is underneath (street or roof)
    if (this.onGround && this.active && this.key('Space')) {
      this.vel.y = JUMP;
      this.onGround = false;
    }
    this.vel.y = Math.max(this.vel.y - GRAVITY * dt, -TERMINAL);
    let feet = feet0 + this.vel.y * dt;
    // roofs and raised road decks both count as ground
    const deck = this.surfaces ? this.surfaces.heightAt(this.pos.x, this.pos.z, feet0, 0.6) : 0;
    const floor = Math.max(this.colliders.floor(this.pos.x, this.pos.z, feet0, 0.6), deck);
    if (feet <= floor) {
      feet = floor;
      this.vel.y = 0;
      this.onGround = true;
    } else {
      this.onGround = false;
    }
    this.pos.y = feet + EYE;
  }

  // Move in small steps, sliding along whichever axis is still free.
  _sweep(dx, dy, dz, blocked) {
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-6) return;
    const steps = Math.min(Math.ceil(dist / 1.5), 60);
    const sx = dx / steps, sy = dy / steps, sz = dz / steps;
    const p = this.pos;
    for (let i = 0; i < steps; i++) {
      // If we are somehow already inside something (e.g. the collision shape changed with the mode),
      // let the move through so the player can never get stuck.
      if (blocked(p.x, p.y, p.z) || !blocked(p.x + sx, p.y + sy, p.z + sz)) {
        p.x += sx; p.y += sy; p.z += sz;
        continue;
      }
      let moved = false;
      if (sx) {
        if (!blocked(p.x + sx, p.y, p.z)) { p.x += sx; moved = true; } else this.vel.x *= 0.5;
      }
      if (sz) {
        if (!blocked(p.x, p.y, p.z + sz)) { p.z += sz; moved = true; } else this.vel.z *= 0.5;
      }
      if (sy) {
        if (!blocked(p.x, p.y + sy, p.z)) { p.y += sy; moved = true; } else this.vel.y *= 0.5;
      }
      if (!moved) break;
    }
  }
}
