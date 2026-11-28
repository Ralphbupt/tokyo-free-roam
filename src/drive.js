// The car the player drives (and the film's scripted car, autodrive.js): an arcade model that keeps a real
// velocity vector, so the car can slide, with an automatic gearbox, grip that runs out (a mild drift, more
// with the handbrake), steering that tightens as the speed rises, and a body on springs for the picture
// (roll, pitch and bounce, wheels that spin and steer). It has no DOM or three.js in it, so the bake
// (tools/bake-shots.mjs) can run the same car in Node.
// Heading h follows the same convention as the player's yaw: 0 = north (-z), positive = clockwise.

import { CAR_TYPES } from './cars.js';
import { buildingContact } from './obstacles.js';

// the car's body as circles along its length (fractions of its length from the middle): against walls and
// furniture five, against other cars three
const BODY = [-0.36, -0.18, 0, 0.18, 0.36], CAR_BODY = [-0.3, 0, 0.3];

const WHEELBASE = 2.7;
const REVERSE = 9; // m/s
// Automatic gearbox: the speed (m/s) at which each gear reaches the red line, and the push it gives (m/s²).
const GEAR_TOP = [13, 21, 30, 39, 49, 64];
const GEAR_PUSH = [5.6, 4.3, 3.3, 2.6, 2.05, 1.65];
const IDLE = 850, RED = 6600;
const GRIP = 10.5; // sideways grip, m/s² (a little over 1 g: arcade)
const wrap = (a) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// How far the front wheels may turn at a given speed: tight in a car park, gentle on an avenue, so that a
// held key never asks for more than the tyres can give (the grip limit below still lets it slide a little).
export function maxSteer(v) {
  const s = Math.abs(v);
  return Math.min(0.6, Math.atan((WHEELBASE * GRIP * 1.25) / Math.max(s * s, 1)));
}

export class Vehicle {
  constructor(type, tint, x, z, h) {
    const t = CAR_TYPES[type];
    this.type = type;
    this.tint = tint;
    this.len = t.len;
    this.top = t.h; // roof height, m
    this.radius = t.w / 2 + 0.15;
    this.wheel = type === 'truck' || type === 'bus' ? 0.5 : type === 'suv' ? 0.36 : 0.33; // wheel radius, m
    this.x = x;
    this.y = 0;
    this.z = z;
    this.h = h;
    this.vx = 0;
    this.vz = 0;
    this.vy = 0;
    this.yawRate = 0;
    this.pitch = 0; // the ground's slope under the car: nose up when climbing a ramp
    this.steer = 0; // front wheel angle, radians, + = right
    this.speed = 0; // signed, along the nose
    this.slip = 0; // sideways speed, m/s
    this.impact = 0; // speed of the latest crash, for the camera and the sound to react to
    this.dark = true; // lights off until someone is driving
    // gearbox and engine
    this.gear = 1; // 1..6, or -1 reverse
    this.rpm = IDLE;
    this.shift = 0; // seconds left of a gear change (no push meanwhile)
    this.throttle = 0;
    this.braking = false;
    this.handbrake = false;
    // the body on its springs, for the picture only: roll (+ = leaning right), pitch (+ = nose up), lift (m)
    this.body = { roll: 0, pitch: 0, lift: 0, vroll: 0, vpitch: 0, vlift: 0 };
    this.spin = 0; // wheel rotation, radians
    this._ax = 0; // smoothed accelerations the body feels
    this._ay = 0;
    this._y = 0;
  }

  // input: { f: -1..1 throttle (+) or brake/reverse (-), r: -1..1 steering, handbrake, boost }
  // solids: [{ x, y, z, r, car? }] other cars nearby. surfaces: raised road decks (see surfaces.js)
  // obstacles: the street's furniture and trees (obstacles.js), may be absent
  update(dt, input, colliders, solids, bounds, surfaces, obstacles = null) {
    if (dt <= 0) return;
    const sin = Math.sin(this.h), cos = Math.cos(this.h);
    let vf = this.vx * sin - this.vz * cos; // along the nose
    let vr = this.vx * cos + this.vz * sin; // sideways, + = to the right
    const f = clamp(input.f || 0, -1, 1);
    const before = vf;

    // ---- engine, brakes, gearbox
    this.handbrake = !!input.handbrake;
    this.braking = false;
    let push = 0;
    if (this.gear < 0) {
      // reverse: S pushes back, W brakes, and back to first once stopped
      if (f < 0) push = -3.2 * -f * clamp(1 + vf / REVERSE, 0, 1);
      else if (f > 0) {
        if (vf < -0.3) { push = 8 * f; this.braking = true; } else this.gear = 1;
      }
    } else {
      if (f > 0) {
        const g = this.gear - 1, top = GEAR_TOP[g] * (input.boost ? 1.12 : 1);
        const torque = 0.78 + 0.22 * Math.sin(Math.PI * clamp((this.rpm - IDLE) / (RED - IDLE), 0, 1));
        push = this.shift > 0 ? 0 : f * GEAR_PUSH[g] * torque * (input.boost ? 1.45 : 1) * (vf > top ? 0.15 : 1);
        if (vf < -0.3) { push = 9 * f; this.braking = true; } // rolling back: the throttle brakes first
      } else if (f < 0) {
        if (vf > 0.4 || input.noReverse) { push = -Math.min(9.5 * -f, Math.max(vf, 0) / dt); this.braking = true; } else { this.gear = -1; push = -3.2 * -f; }
      }
    }
    vf += push * dt;
    // engine braking, rolling resistance and air
    const drag = 0.0009 * vf * Math.abs(vf) + Math.sign(vf) * (f > 0 ? 0.18 : 0.55);
    vf -= Math.abs(drag * dt) > Math.abs(vf) ? vf : drag * dt;
    if (this.handbrake) vf -= Math.sign(vf) * Math.min(Math.abs(vf), 6.5 * dt);
    this.throttle = f;

    // ---- steering: the wheels turn at a finite rate, and less far the faster we go
    const want = clamp(input.r || 0, -1, 1) * maxSteer(vf) * (this.handbrake ? 1.35 : 1);
    const rate = (Math.abs(want) < Math.abs(this.steer) || want * this.steer < 0 ? 4.5 : 2.6) * dt;
    this.steer += clamp(want - this.steer, -rate, rate);

    // ---- yaw: the bicycle model's turn rate, which the tyres can only follow so fast; the handbrake lets
    // the tail swing out beyond what the grip allows
    let yawWant = (vf * Math.tan(this.steer)) / WHEELBASE;
    const fast = Math.max(Math.abs(vf), 2);
    const yawGrip = (GRIP * (this.handbrake ? 1.9 : 1.08)) / fast;
    yawWant = clamp(yawWant * (this.handbrake && Math.abs(vf) > 5 ? 1.5 : 1), -yawGrip, yawGrip);
    this.yawRate += (yawWant - this.yawRate) * (1 - Math.exp(-dt * (this.handbrake ? 5 : 11)));
    if (Math.abs(vf) < 0.05 && Math.abs(vr) < 0.05) this.yawRate = 0;
    this.h = wrap(this.h + this.yawRate * dt);

    // ---- the velocity follows the new heading only as fast as the tyres' grip allows: that is the slide
    const s2 = Math.sin(this.h), c2 = Math.cos(this.h);
    const wx = sin * vf + cos * vr, wz = -cos * vf + sin * vr; // world velocity before the turn
    vf = wx * s2 - wz * c2;
    vr = wx * c2 + wz * s2;
    const grip = (this.handbrake ? 3.2 : GRIP) * (f > 0.5 && this.gear === 1 ? 0.85 : 1);
    const fix = Math.min(Math.abs(vr) * (1 - Math.exp(-dt * 9)), grip * dt) * Math.sign(vr);
    vr -= fix;
    vf -= Math.sign(vf) * Math.abs(fix) * 0.25; // a slide scrubs speed
    this.slip = vr;
    this.vx = s2 * vf + c2 * vr;
    this.vz = -c2 * vf + s2 * vr;
    this.speed = vf;
    this.impact = 0;

    // ---- gearbox and revs
    if (this.shift > 0) this.shift -= dt;
    if (this.gear > 0) {
      const g = this.gear - 1, top = GEAR_TOP[g];
      const r = IDLE + (RED - IDLE) * clamp(Math.abs(vf) / top, 0, 1.05);
      if (this.gear < 6 && (r > (f > 0.6 ? 6200 : 4300) || (f <= 0.6 && Math.abs(vf) > top * 0.62)) && Math.abs(vf) > top * 0.55) {
        this.gear++;
        this.shift = 0.16;
      } else if (this.gear > 1 && Math.abs(vf) < GEAR_TOP[g - 1] * (f > 0.6 ? 0.72 : 0.38)) this.gear--;
      const target = IDLE + (RED - IDLE) * clamp(Math.abs(vf) / GEAR_TOP[this.gear - 1], 0, 1.04) + (f > 0 && Math.abs(vf) < 3 ? 1400 * f : 0);
      this.rpm += (target - this.rpm) * (1 - Math.exp(-dt * (this.shift > 0 ? 18 : 10)));
    } else this.rpm += (IDLE + 2600 * clamp(-vf / REVERSE, 0, 1) - this.rpm) * (1 - Math.exp(-dt * 10));

    // ---- collisions (buildings, the street's furniture, raised-road edges, other cars). The car is a row of
    // five circles down its length (its corners and sides covered); it is moved, then pushed out of whatever
    // it overlaps along the contact's normal, in the same step: speed into the obstacle is lost (a little
    // bounce off hard things), speed along it kept less a scrape, and an off-centre hit turns the car. A fast
    // car is moved in pieces of at most 0.3 m so that it cannot pass through a pole between two steps.
    const mvx = this.vx * dt, mvz = this.vz * dt, move = Math.hypot(mvx, mvz);
    const pieces = Math.max(1, Math.ceil(move / 0.3));
    for (let k = 0; k < pieces; k++) {
      const fx = this.x, fz = this.z;
      if (pieces === 1) {
        this.x = this.x + this.vx * dt;
        this.z = this.z + this.vz * dt;
      } else {
        this.x += mvx / pieces;
        this.z += mvz / pieces;
      }
      this._edges(surfaces, fx, fz);
      for (let pass = 0; pass < 3; pass++) if (!this._resolve(colliders, solids, obstacles)) break;
    }

    if (bounds) {
      this.x = clamp(this.x, bounds.x0 - 200, bounds.x1 + 200);
      this.z = clamp(this.z, bounds.z0 - 200, bounds.z1 + 200);
    }

    // ---- height: ride whatever deck is underneath (a ramp lifts the car a little each step), or fall to it
    const deckAt = (x, z) => Math.max(0, surfaces ? surfaces.heightAt(x, z, this.y, 1.3) : 0);
    const floor = deckAt(this.x, this.z);
    const y0 = this.y;
    if (this.y > floor + 0.03) {
      this.vy -= 28 * dt;
      this.y += this.vy * dt;
      if (this.y <= floor) {
        if (this.vy < -7) this.impact = Math.max(this.impact, -this.vy);
        this.body.vlift += this.vy * 0.35; // the springs take the landing
        this.y = floor;
        this.vy = 0;
      }
    } else {
      this.y = floor;
      this.vy = 0;
    }
    const s4 = Math.sin(this.h), c4 = Math.cos(this.h), reach = this.len * 0.3;
    const nose = deckAt(this.x + s4 * reach, this.z - c4 * reach), tail = deckAt(this.x - s4 * reach, this.z + c4 * reach);
    const tilt = this.y > floor + 0.3 ? 0 : Math.atan2(nose - tail, reach * 2);
    this.pitch += (tilt - this.pitch) * Math.min(1, dt * 8);

    // ---- the body on its springs: it leans out of turns, dips under braking, squats when pulling away,
    // and soaks up a sudden change of ground height (a ramp's foot, a deck's joint) instead of passing it on
    const ax = (vf - before) / dt, ay = vf * this.yawRate;
    this._ax += (clamp(ax, -14, 10) - this._ax) * (1 - Math.exp(-dt * 12));
    this._ay += (clamp(ay, -14, 14) - this._ay) * (1 - Math.exp(-dt * 12));
    const step = this.y - y0;
    if (Math.abs(step) > 0.02 && Math.abs(step) < 1) this.body.lift -= step * 0.6; // the wheels rise first
    const b = this.body, k = 90, c = 9.5; // spring stiffness, damping (per unit mass): ~1.5 Hz, lively
    b.vroll += (k * (-this._ay * 0.0042 - b.roll) - c * b.vroll) * dt;
    b.vpitch += (k * (this._ax * 0.0045 - b.pitch) - c * b.vpitch) * dt; // nose down under braking, up pulling away
    b.vlift += (k * (0 - b.lift) - c * b.vlift) * dt;
    b.roll = clamp(b.roll + b.vroll * dt, -0.08, 0.08);
    b.pitch = clamp(b.pitch + b.vpitch * dt, -0.07, 0.07);
    b.lift = clamp(b.lift + b.vlift * dt, -0.15, 0.15);
    // wheels: rolling with the ground (a locked rear under the handbrake shows in the sound, not here)
    this.spin = (this.spin + (vf * dt) / this.wheel) % (Math.PI * 2);
  }

  // One round of pushing the car out of everything it overlaps. Returns whether anything was touched.
  _resolve(colliders, solids, obstacles) {
    const sin = Math.sin(this.h), cos = Math.cos(this.h), r = this.radius - 0.08, y = this.y;
    let touched = false;
    for (const off of BODY) {
      const o = off * this.len, cx = this.x + sin * o, cz = this.z - cos * o;
      // buildings
      if (colliders) {
        const c = buildingContact(colliders, cx, cz, r, y + 0.3, y + 1.5);
        if (c && c.depth > 1e-4) { this._hit(c.nx, c.nz, c.depth, o, 'hard'); touched = true; }
      }
      // the street's furniture and trees
      if (obstacles)
        obstacles.contacts(cx, cz, r, y, (nx, nz, depth, hard) => {
          if (depth > 1e-4) { this._hit(nx, nz, depth, o, hard ? 'hard' : 'soft'); touched = true; }
        });
    }
    // other cars: their circles against ours; a moving car that gets hit is nudged and stops for a moment
    for (const s of solids || []) {
      if (Math.abs((s.y || 0) - y) > 2.2) continue; // on a different level (under or over a bridge)
      for (const off of CAR_BODY) {
        const o = off * this.len, cx = this.x + sin * o, cz = this.z - cos * o;
        const dx = cx - s.x, dz = cz - s.z, d = Math.hypot(dx, dz), min = this.radius + s.r;
        if (d >= min || d < 1e-4) continue;
        const ux = dx / d, uz = dz / d, into = this.vx * ux + this.vz * uz;
        this._hit(ux, uz, min - d, o, 'car');
        touched = true;
        if (into < 0) {
          if (s.car && -into > 1.5) {
            s.car.hit = 2.5;
            // knocked a little way along (its lane pull brings it back), and it brakes
            s.car.x -= ux * Math.min(0.4, -into * 0.03);
            s.car.z -= uz * Math.min(0.4, -into * 0.03);
          }
          // a stationary car gets knocked along; whoever owns the list turns this into motion
          if (!s.car && !s.remote && -into > 1.2) s.shove = { vx: ux * into * 0.4, vz: uz * into * 0.4 }; // (a firm nudge, not a launch)
        }
      }
    }
    return touched;
  }

  // A contact: normal (nx, nz) out of the obstacle, how deep, where along the car (m from the middle), and
  // what it is ('hard' stops the car, 'soft' only slows it, 'car' as hard but a softer bounce).
  _hit(nx, nz, depth, along, kind) {
    const push = kind === 'soft' ? Math.min(depth, 0.02) : depth;
    this.x += nx * push;
    this.z += nz * push;
    const vn = this.vx * nx + this.vz * nz;
    if (vn >= 0) return;
    if (kind === 'soft') {
      // a bollard, a bicycle, a planter: it gives, and costs a little speed
      this.vx *= 0.985;
      this.vz *= 0.985;
      this.impact = Math.max(this.impact, Math.min(-vn, 2));
      return;
    }
    const speed = Math.hypot(this.vx, this.vz) || 1, head = -vn / speed; // 1 head-on, 0 grazing
    const bounce = kind === 'car' ? 0.25 : 0.12;
    this.vx -= (1 + bounce) * vn * nx;
    this.vz -= (1 + bounce) * vn * nz;
    // the scrape along the obstacle: a glancing touch keeps most of the speed, a square hit little of it
    const keep = 1 - 0.45 * head;
    this.vx *= keep;
    this.vz *= keep;
    // an off-centre hit turns the car (the nose or tail swings away from the obstacle)
    const sin = Math.sin(this.h), cos = Math.cos(this.h);
    const lever = along * (sin * nz + cos * nx); // (the contact point's offset crossed with the push)
    this.yawRate += Math.max(-1.5, Math.min(1.5, lever * -vn * 0.09));
    this.impact = Math.max(this.impact, -vn);
  }

  // The edges of raised roads: a car on a deck cannot drive off its side (the parapet), only along it.
  _edges(surfaces, fx, fz) {
    if (!surfaces || this.y < 0.5) return;
    // all four corners still over the deck (or a ramp down)?
    const sin = Math.sin(this.h), cos = Math.cos(this.h), hw = this.radius - 0.2, hl = this.len * 0.42;
    const offAt = (x, z) => {
      let n = 0;
      for (const [a, b] of [[hw, hl], [-hw, hl], [hw, -hl], [-hw, -hl]])
        if (surfaces.heightAt(x + cos * a + sin * b, z + sin * a - cos * b, this.y, 1.3) <= this.y - 1.0) n++;
      return n;
    };
    // (only stepping further off counts: a car already hanging over, on a narrow ramp, may drive on)
    if (offAt(this.x, this.z) <= offAt(fx, fz)) return;
    // which way the deck is: away from the corners that went over the edge
    let nx = 0, nz = 0;
    for (const [a, b] of [[hw, hl], [-hw, hl], [hw, -hl], [-hw, -hl]]) {
      const ox = cos * a + sin * b, oz = sin * a - cos * b;
      if (surfaces.heightAt(this.x + ox, this.z + oz, this.y, 1.3) <= this.y - 1.0) { nx -= ox; nz -= oz; }
    }
    const l = Math.hypot(nx, nz);
    this.x = fx;
    this.z = fz;
    if (l < 1e-6) return;
    this._hit(nx / l, nz / l, 0, 0, 'hard');
  }

  // Put the car down at (x, z) facing h, stopped (the reset key, and the autodrive's start).
  place(x, z, h, y = 0) {
    this.x = x;
    this.z = z;
    this.h = h;
    this.y = y;
    this.vx = this.vz = this.vy = 0;
    this.yawRate = this.steer = this.speed = this.slip = 0;
    this.gear = 1;
    this.rpm = IDLE;
    this.pitch = 0;
    Object.assign(this.body, { roll: 0, pitch: 0, lift: 0, vroll: 0, vpitch: 0, vlift: 0 });
    this._ax = this._ay = 0;
  }
}

// The cars a player can call up (N): existing models in a few tasteful paints, under names of their own.
export const LINEUP = [
  { name: '夜航', type: 'sedan', tint: [0.13, 0.19, 0.36] }, // midnight blue
  { name: '朱鹭', type: 'suv', tint: [0.58, 0.11, 0.1] }, // deep vermilion
  { name: '白鹭', type: 'sedan', tint: [0.93, 0.93, 0.91] }, // pearl white
  { name: '若竹', type: 'van', tint: [0.44, 0.53, 0.4] }, // young-bamboo green
  { name: '墨', type: 'suv', tint: [0.1, 0.1, 0.11] }, // ink black
];
