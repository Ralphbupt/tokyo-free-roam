// Cameras that film a car: the player's views (chase, hood, bumper, orbit) and a few for the film
// (side, front, flyby, high). Every one keeps out of buildings and above the road.
//
// No DOM or scene in here: the game moves its camera with it, the recorder films the scripted drive with
// it (autodrive.js), and the bake (tools/bake-shots.mjs) works out the same camera in Node.
// Conventions as everywhere: metres, +x east, +z south, y up; heading 0 = north (-z), positive = clockwise.

import { Matrix4, Quaternion, Vector3 } from 'three';

export const PLAYER_VIEWS = ['chase', 'hood', 'bumper', 'orbit'];
export const VIEW_NAMES = { chase: '追车', hood: '车头', bumper: '保险杠', orbit: '环绕', side: '侧跟', front: '前导', flyby: '路边', high: '高空' };

const wrap = (a) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
// a deterministic wobble in -1..1 (sums of incommensurate sines)
const wobble = (t, k) => Math.sin(t * 7.13 + k) * 0.55 + Math.sin(t * 13.7 + 2.1 * k) * 0.3 + Math.sin(t * 23.3 + 0.7 * k) * 0.15;
const m4 = new Matrix4(), up = new Vector3(0, 1, 0);

export class DriveCam {
  // colliders: building footprints (collide.js); surfaces: raised road decks (surfaces.js), may be null
  constructor(colliders, surfaces = null) {
    this.colliders = colliders;
    this.surfaces = surfaces;
    this.pos = new Vector3();
    this.target = new Vector3();
    this.quat = new Quaternion();
    this.fov = 60;
    this.mode = 'chase';
    this.time = 0;
    this.fresh = true;
  }

  // Forget the camera's lag (after a cut, a reset or a change of view).
  reset() {
    this.fresh = true;
  }

  setMode(mode) {
    if (mode !== this.mode) this.fresh = true;
    this.mode = mode;
  }

  // How far a straight line from a to b gets before a building: the fraction 0..1 of the way.
  _clear(ax, ay, az, bx, by, bz, steps = 16) {
    const c = this.colliders;
    if (!c) return 1;
    for (let i = 1; i <= steps; i++) {
      const k = i / steps, x = ax + (bx - ax) * k, y = ay + (by - ay) * k, z = az + (bz - az) * k;
      if (c.hitPoint(x, z, y - 0.35, y + 0.35)) return (i - 1) / steps;
    }
    return 1;
  }
  _ground(x, z, y) {
    return Math.max(0, this.surfaces ? this.surfaces.heightAt(x, z, y, 2) : 0);
  }

  // car: a Vehicle (drive.js), or the same fields (x, y, z, h, vx, vz, speed, yawRate, len, impact, body).
  // opts: { orbit, orbitPitch, idle (seconds since the mouse moved), boost, route (for flyby: { ahead(d) }) }
  update(dt, car, opts = {}) {
    this.time += dt;
    const fresh = this.fresh;
    this.fresh = false;
    const v = Math.abs(car.speed), sin = Math.sin(car.h), cos = Math.cos(car.h);
    const fx = sin, fz = -cos, rx = cos, rz = sin; // forward and right on the ground
    const size = Math.pow(Math.max(car.len, 3.5) / 4.6, 0.8);
    const k = (rate) => (fresh ? 1 : 1 - Math.exp(-dt * rate));
    // the shake of a crash, and a faint road rumble at speed
    this.shake = Math.max((this.shake || 0) * Math.exp(-dt * 5), fresh ? 0 : Math.min(1, (car.impact || 0) / 12));
    // (opts.shake: the player's camera-shake setting, 0..1; 1 unless set)
    const rumble = opts.shake === undefined ? 0.006 * smooth(18, 42, v) + 0.12 * this.shake : (0.006 * smooth(18, 42, v) + 0.12 * this.shake) * opts.shake;
    const mode = this.mode;
    let fov = 60, px, py, pz, tx, ty, tz;

    if (mode === 'chase' || mode === 'high') {
      // follow where the car is going: between its nose and its velocity, so a slide shows as a slide
      const moving = Math.hypot(car.vx, car.vz);
      const vel = moving > 3 ? Math.atan2(car.vx, -car.vz) : car.h;
      const ref = car.h + wrap(vel - car.h) * (car.speed >= 0 ? 0.45 : 0) + (opts.orbit || 0);
      if (this.yaw === undefined || fresh) this.yaw = ref, this.yawVel = 0;
      // a critically damped spring: the camera swings round after the car, never overshooting
      // (slow enough that a tap of A or D turns the car and not the picture: the view comes round only in a held turn)
      const w = mode === 'high' ? 2.6 : opts.calm ? 2.2 : 4.2, err = wrap(ref - this.yaw);
      this.yawVel += (w * w * err - 2 * w * this.yawVel) * dt;
      if (fresh) this.yawVel = 0;
      this.yaw = wrap(this.yaw + this.yawVel * dt);
      const dx = Math.sin(this.yaw), dz = -Math.cos(this.yaw);
      // look into the bend: the aim leads the car by its turn rate
      const lead = opts.calm ? clamp((car.yawRate || 0) * 0.15, -0.12, 0.12) : clamp((car.yawRate || 0) * 0.5, -0.38, 0.38); // (calm, the player's own car: a small look into the turn; more made people queasy. Film shots keep the livelier camera)
      const ax = Math.sin(car.h + lead), az = -Math.cos(car.h + lead);
      const pivotY = car.y + 1.25 * size;
      let dist, height;
      if (mode === 'high') {
        dist = 15 * size;
        height = 13;
      } else {
        const pitch = opts.orbitPitch ?? 0.22;
        dist = (5.3 + 0.05 * Math.min(v, 45)) * size;
        if (opts.zoom) dist *= opts.zoom; // the wheel's chase distance (player.js); films leave it out
        height = 0.55 + Math.tan(pitch) * dist * 0.85 + 0.008 * Math.min(v, 45);
      }
      // the arm: pulled in at once where a building is in the way, let out again slowly
      const want = { x: car.x - dx * dist, y: pivotY + height, z: car.z - dz * dist };
      const free = this._clear(car.x, pivotY, car.z, want.x, want.y, want.z, 20);
      const allowed = Math.max(0.12, free * Math.hypot(dist, height) - 0.45) / Math.hypot(dist, height);
      if (this.arm === undefined || fresh || allowed < this.arm) this.arm = allowed;
      else this.arm += (allowed - this.arm) * k(2.2);
      const a = this.arm;
      px = car.x + (want.x - car.x) * a;
      pz = car.z + (want.z - car.z) * a;
      // close in, rise over the roof rather than look into it
      py = pivotY + height * a + (1 - a) * (mode === 'high' ? 4 : 1.6);
      const reach = mode === 'high' ? 12 : 3 + Math.min(v, 40) * 0.22;
      tx = car.x + ax * reach;
      tz = car.z + az * reach;
      ty = car.y + (mode === 'high' ? 0 : 0.95 * size);
      // the lens widens with speed
      fov = mode === 'high' ? 55 : 58 + (opts.calm ? 6 : 16) * smooth(5, 40, v) + (opts.boost ? (opts.calm ? 2 : 4) : 0); // (calm: the lens barely widens with speed; a strong widening is a common cause of motion sickness)
    } else if (mode === 'hood' || mode === 'bumper') {
      // fixed to the car: it moves with the body, so the springs show as a gentle sway
      const b = car.body || { roll: 0, pitch: 0, lift: 0 };
      // the hood view sits just above the windscreen's top edge, so the bonnet shows below the picture's middle
      const H = mode === 'hood' ? (car.top || 1.45) + 0.16 : 0.55;
      const along = mode === 'hood' ? 0.06 * car.len : car.len / 2 + 0.12;
      const lift = H + b.lift * 0.8 + along * Math.sin((car.pitch || 0) + b.pitch);
      px = car.x + fx * along;
      pz = car.z + fz * along;
      py = car.y + lift;
      const lead = clamp((car.yawRate || 0) * 0.25, -0.25, 0.25);
      const lx = Math.sin(car.h + lead), lz = -Math.cos(car.h + lead), far = 30;
      tx = px + lx * far;
      tz = pz + lz * far;
      ty = py + far * Math.tan((car.pitch || 0) + b.pitch * 0.6) - (mode === 'hood' ? 2.6 : 0.25);
      this.roll = -b.roll * 0.6;
      fov = (mode === 'hood' ? 66 : 70) + 8 * smooth(8, 40, v);
    } else if (mode === 'orbit') {
      // a slow walk round the car, a little above it
      if (this.orbitAngle === undefined || fresh) this.orbitAngle = car.h + Math.PI * 0.8;
      this.orbitAngle += dt * 0.28;
      const r = 7.6 * size, h = 1.7 + 0.7 * Math.sin(this.time * 0.19);
      const wx = car.x + Math.sin(this.orbitAngle) * r, wz = car.z - Math.cos(this.orbitAngle) * r;
      const pivotY = car.y + 1.0;
      const free = this._clear(car.x, pivotY, car.z, wx, pivotY + h, wz, 16);
      const allowed = Math.max(0.3, free - 0.06);
      if (this.arm === undefined || fresh || allowed < this.arm) this.arm = allowed;
      else this.arm += (allowed - this.arm) * k(1.5);
      px = car.x + (wx - car.x) * this.arm;
      pz = car.z + (wz - car.z) * this.arm;
      py = pivotY + h * this.arm + (1 - this.arm) * 1.5;
      tx = car.x + fx * 1.2;
      tz = car.z + fz * 1.2;
      ty = car.y + 0.8;
      fov = 52;
    } else if (mode === 'side' || mode === 'front') {
      // travelling with the car: beside it (on the right, over the oncoming lanes, where there is room),
      // or ahead of it looking back. The rig lags a little, as a camera car would.
      const side = mode === 'side';
      const off = side ? { a: 0.9, r: 5.4 * size, y: 1.15 } : { a: (8.5 + 0.06 * v) * size, r: 1.1, y: 1.55 };
      let wx = car.x + fx * off.a + rx * off.r, wz = car.z + fz * off.a + rz * off.r;
      const pivotY = car.y + 1.0;
      const free = this._clear(car.x, pivotY, car.z, wx, car.y + off.y, wz, 16);
      if (free < 1) {
        const f = Math.max(0.25, free - 0.08);
        wx = car.x + (wx - car.x) * f;
        wz = car.z + (wz - car.z) * f;
      }
      if (!this.rig || fresh) this.rig = { x: wx, z: wz };
      this.rig.x += (wx - this.rig.x) * k(5);
      this.rig.z += (wz - this.rig.z) * k(5);
      px = this.rig.x;
      pz = this.rig.z;
      py = car.y + off.y;
      const look = side ? 0.5 : -0.6;
      tx = car.x + fx * look;
      tz = car.z + fz * look;
      ty = car.y + (side ? 0.75 : 0.85);
      fov = side ? 50 : 44;
    } else if (mode === 'flyby') {
      // standing at the roadside: the car comes towards the lens, passes, and the camera picks the next spot
      const ahead = (d) => (opts.route ? opts.route.ahead(d) : { x: car.x + fx * d, z: car.z + fz * d, h: car.h, y: car.y, half: 5 });
      const passed = () => {
        if (!this.spot) return true;
        const dx = this.spot.x - car.x, dz = this.spot.z - car.z;
        return dx * fx + dz * fz < -9; // the car is 9 m past it
      };
      if (fresh || passed()) {
        const p = ahead(22 + v * 2.2);
        const pr = Math.cos(p.h), pz2 = Math.sin(p.h);
        // the kerb on our left first (a pedestrian's view), else across the road
        let spot = null;
        for (const s of [-1, 1]) {
          const w = (p.half || 5) + 1.6;
          const x = p.x + pr * w * s, z = p.z + pz2 * w * s, y = (p.y || 0) + 1.25;
          if (this.colliders && this.colliders.hit(x, z, y - 0.6, y + 0.6, 0.6)) continue;
          spot = { x, y, z };
          break;
        }
        this.spot = spot || { x: p.x + pr * 3, y: (p.y || 0) + 3.2, z: p.z + pz2 * 3 };
        this.aim = null;
        this.cut = true; // a new spot is a cut: the lens starts where it should be
      }
      px = this.spot.x;
      py = this.spot.y;
      pz = this.spot.z;
      const want = { x: car.x + fx * 1.5, y: car.y + 0.9, z: car.z + fz * 1.5 };
      if (!this.aim) this.aim = { ...want };
      // a panning head with a little lag
      this.aim.x += (want.x - this.aim.x) * k(6);
      this.aim.y += (want.y - this.aim.y) * k(6);
      this.aim.z += (want.z - this.aim.z) * k(6);
      tx = this.aim.x;
      ty = this.aim.y;
      tz = this.aim.z;
      const d = Math.hypot(px - car.x, pz - car.z);
      // a long lens while the car is far, widening as it comes past: it keeps about the same size in the frame
      fov = clamp((2 * Math.atan(5.5 / Math.max(d, 1)) * 180) / Math.PI, 16, 62);
    }

    if (mode !== 'hood' && mode !== 'bumper') this.roll = 0;
    // never under the road (or a deck), and a camera that shakes when the car does
    py = Math.max(py, this._ground(px, pz, py) + 0.35);
    if (rumble > 0) {
      px += wobble(this.time, 1) * rumble;
      py += wobble(this.time, 2) * rumble;
      pz += wobble(this.time, 3) * rumble;
    }
    // the lens moves smoothly between widths
    if (this.fovNow === undefined || fresh || this.cut) this.fovNow = fov;
    this.cut = false;
    this.fovNow += (fov - this.fovNow) * k(3);
    this.fov = this.fovNow;
    this.pos.set(px, py, pz);
    this.target.set(tx, ty, tz);
    m4.lookAt(this.pos, this.target, up);
    this.quat.setFromRotationMatrix(m4);
    if (this.roll) this.quat.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), this.roll));
    return this;
  }
}
