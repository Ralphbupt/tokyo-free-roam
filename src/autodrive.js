// A scripted drive for the film: a car follows a chosen route through the streets with the player's own car
// physics (drive.js), filmed by one of the drive cameras (drive-cam.js), among the ordinary traffic.
//
// Everything here is a pure function of the drive's own clock: the car, the traffic around it (its random
// choices come from a seeded generator) and the camera are stepped at a fixed rate (STEP), whatever the
// frame rate of the recording, and what is drawn between two steps is interpolated. So every recording of
// the same drive is the same drive (only the camera differs), and the bake (tools/bake-shots.mjs) can run
// it again in Node for Blender. No DOM, no scene.
//
// A drive shot (in a shots file, next to ordinary shots; shots/drive/<area>.json has the film's):
//   { "name": "...", "duration": 12, "night": true, "keys": [],
//     "drive": { "route": [[x, z], ...] waypoints, "seed": 1, "car": "sedan", "tint": [r, g, b],
//                "from": seconds into the drive at the shot's first frame, "camera": "chase" | "bumper" |
//                "hood" | "orbit" | "side" | "front" | "flyby" | "high", "pace": 1 (speed scale) } }
//
// The car keeps left, takes the junctions when the signal lets it (film logic: as it comes up to a signal
// it takes its turn of green if nobody has it, and holds it until it is through), follows the car ahead
// and waits behind it, and the traffic gives way to it.

import { Vehicle, maxSteer } from './drive.js';
import { DriveCam } from './drive-cam.js';
import { DRIVE_SIDE } from './handedness.js';

export const STEP = 1 / 240; // the drive's fixed step, s
const WARM = 4; // seconds the traffic runs before the car sets off
const WHEELBASE = 2.7;
const wrap = (a) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let n = Math.imul(state ^ (state >>> 15), state | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- the route
// Through the waypoints along the streets (one-way streets obeyed), in the keep-left lane of each street,
// as an evenly spaced line with its corners rounded, and the speed it can be driven at, point by point.
export class Route {
  constructor(graph, waypoints, { pace = 1 } = {}) {
    this.graph = graph;
    // Each waypoint is taken to the junction near it that makes the shortest way on: on a divided avenue
    // that is the carriageway going our way, not the one beside it.
    const near = (x, z) => {
      const list = graph.nodes.filter((n) => n.out.length && (n.x - x) ** 2 + (n.z - z) ** 2 < 40 * 40);
      return list.length ? list : [nearestNode(graph, x, z)];
    };
    const des = [];
    let at = nearestNode(graph, waypoints[0][0], waypoints[0][1]);
    for (let i = 1; i < waypoints.length; i++) {
      const next = i + 1 < waypoints.length ? nearestNode(graph, waypoints[i + 1][0], waypoints[i + 1][1]) : null;
      let best = null;
      for (const c of near(waypoints[i][0], waypoints[i][1])) {
        const leg = shortest(graph, at, c, des.at(-1));
        if (!leg) continue;
        const on = next ? shortest(graph, c, next, leg.at(-1) || des.at(-1)) : [];
        if (!on) continue;
        const cost = leg.reduce((s, de) => s + de.edge.len, 0) + on.reduce((s, de) => s + de.edge.len, 0);
        if (!best || cost < best.cost) best = { cost, leg, c };
      }
      if (!best) throw new Error(`no way by road from waypoint ${i} to ${i + 1}`);
      des.push(...best.leg);
      at = best.c;
    }
    if (!des.length) throw new Error('the route is empty');
    this.des = des;
    // the lane line, a point a metre
    const raw = [], p = { x: 0, y: 0, z: 0, h: 0 }, starts = [];
    for (const [k, de] of des.entries()) {
      const e = de.edge, lat = keepLeftLane(graph, e, de.forward);
      const limit = (e.elevated ? 21 : [16.5, 13.5, 10.5][e.cls] ?? 10.5) * pace;
      starts.push(raw.length);
      for (let s = k ? 1 : 0; s <= e.len; s += 1) {
        graph.pose(de, Math.min(s, e.len), lat, p);
        raw.push([p.x, p.z, p.y, limit, e.w]);
      }
    }
    // round the corners (and lane changes): repeated neighbour averaging, ends held
    let pts = raw.map((r) => r.slice());
    for (let pass = 0; pass < 70; pass++) {
      const next = pts.map((q) => q.slice());
      for (let i = 1; i + 1 < pts.length; i++) {
        next[i][0] = 0.25 * pts[i - 1][0] + 0.5 * pts[i][0] + 0.25 * pts[i + 1][0];
        next[i][1] = 0.25 * pts[i - 1][1] + 0.5 * pts[i][1] + 0.25 * pts[i + 1][1];
        next[i][2] = 0.25 * pts[i - 1][2] + 0.5 * pts[i][2] + 0.25 * pts[i + 1][2];
      }
      pts = next;
    }
    // even spacing again (smoothing bunches points up on the inside of bends)
    const out = [pts[0]];
    let carry = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let t = 1 - carry;
      while (t <= d) {
        const u = t / d;
        out.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, Math.min(a[3], b[3]), a[4]]);
        t += 1;
      }
      carry = d - (t - 1);
    }
    const n = out.length;
    this.n = n;
    this.x = new Float32Array(n);
    this.z = new Float32Array(n);
    this.y = new Float32Array(n);
    this.h = new Float32Array(n);
    this.v = new Float32Array(n);
    this.half = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      this.x[i] = out[i][0];
      this.z[i] = out[i][1];
      this.y[i] = out[i][2];
      this.half[i] = out[i][4] / 2;
    }
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      this.h[i] = Math.atan2(this.x[b] - this.x[a], -(this.z[b] - this.z[a]));
    }
    // how fast: the street's own pace, less in bends (about a third of a g sideways), and braking in time
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 4), b = Math.min(n - 1, i + 4);
      const bend = Math.abs(wrap(this.h[b] - this.h[a])) / Math.max(1, b - a);
      this.v[i] = Math.min(out[i][3], Math.sqrt(3.4 / Math.max(bend, 1e-4)));
    }
    this.v[n - 1] = 0;
    for (let i = n - 2; i >= 0; i--) this.v[i] = Math.min(this.v[i], Math.sqrt(this.v[i + 1] ** 2 + 2 * 2.6));
    // signalised junctions on the way: where along the line, and by which approach
    this.junctions = [];
    let along = 0;
    for (let k = 0; k < des.length; k++) {
      along += des[k].edge.len;
      const node = des[k].to;
      if (node.deg >= 3 && k + 1 < des.length) this.junctions.push({ node, de: des[k], s: this._sNear(node.x, node.z, along) });
    }
  }

  // index of the route point nearest (x, z), searching around `hint`
  nearest(x, z, hint = 0, span = 40) {
    let best = hint, bd = Infinity;
    for (let i = Math.max(0, hint - span); i < Math.min(this.n, hint + span); i++) {
      const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }
  _sNear(x, z, guess) {
    return this.nearest(x, z, Math.min(this.n - 1, Math.round(guess)), 80);
  }
  // the route d metres on from point i (clamped to the end)
  at(i, out = {}) {
    const k = clamp(Math.round(i), 0, this.n - 1);
    out.x = this.x[k];
    out.z = this.z[k];
    out.y = this.y[k];
    out.h = this.h[k];
    out.half = this.half[k];
    return out;
  }
}

// The lane to drive in: the one on the side we keep to (the left), or on a street of three lanes or more
// each way, the next one in (the kerb lane is for buses and turning). Its offset, as RoadGraph.pose takes it.
export function keepLeftLane(graph, e, forward) {
  const n = graph.laneCount(e), offs = [];
  for (let l = 0; l < n; l++) offs.push(graph.laneOffset(e, l, forward));
  offs.sort((a, b) => DRIVE_SIDE * b - DRIVE_SIDE * a); // the kerb side first
  return offs[Math.min(n >= 3 ? 1 : 0, n - 1)];
}

function nearestNode(graph, x, z) {
  let best = null, bd = Infinity;
  for (const n of graph.nodes) {
    if (!n.out.length) continue;
    const d = (n.x - x) ** 2 + (n.z - z) ** 2;
    if (d < bd) { bd = d; best = n; }
  }
  return best;
}

// Shortest way by directed edges from node a to node b, not starting with a U-turn back along `after`.
function shortest(graph, a, b, after) {
  if (a === b) return [];
  const n = graph.nodes.length, dist = new Float64Array(n).fill(Infinity), via = new Array(n), done = new Uint8Array(n);
  dist[a.id] = 0;
  const heap = [[0, a.id]];
  const push = (d, id) => {
    heap.push([d, id]);
    for (let i = heap.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  while (heap.length) {
    const [d, u] = pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === b.id) break;
    for (const de of graph.nodes[u].out) {
      if (u === a.id && after && de.edge === after.edge) continue;
      // a small cost for turning, so the way keeps to the bigger streets and straight lines
      const w = de.edge.len * (1 + 0.12 * de.edge.cls) * (de.edge.tight ? 20 : 1); // (round tight streets: traffic.js)
      if (d + w < dist[de.to.id]) {
        dist[de.to.id] = d + w;
        via[de.to.id] = de;
        push(d + w, de.to.id);
      }
    }
  }
  if (!via[b.id]) return null;
  const list = [];
  for (let id = b.id; id !== a.id; id = via[id].from.id) list.push(via[id]);
  return list.reverse();
}

// ---------------------------------------------------------------- the driver
// Steers along the line (pure pursuit), drives at the route's speed, keeps its distance to anything in its
// lane ahead, and stops at a red light it cannot claim.
export class Pilot {
  constructor(route) {
    this.route = route;
    this.i = 0;
    this.waiting = 0;
  }

  input(car, traffic, time, dt) {
    const R = this.route;
    this.i = R.nearest(car.x, car.z, this.i);
    const v = car.speed;
    // where to aim: further ahead the faster we go
    const look = 4 + Math.abs(v) * 0.42;
    const t = R.at(this.i + look);
    const rearX = car.x - Math.sin(car.h) * WHEELBASE * 0.5, rearZ = car.z + Math.cos(car.h) * WHEELBASE * 0.5;
    const alpha = wrap(Math.atan2(t.x - rearX, -(t.z - rearZ)) - car.h);
    const L = Math.max(2, Math.hypot(t.x - rearX, t.z - rearZ));
    const delta = Math.atan((2 * WHEELBASE * Math.sin(alpha)) / L);
    const r = clamp(delta / Math.max(maxSteer(v), 0.02), -1, 1);

    // how fast: the route's speed a moment ahead
    let target = R.v[Math.min(R.n - 1, this.i + Math.round(2 + Math.max(v, 0) * 0.5))];
    target = Math.min(target, R.v[this.i] + 3);
    let blockedBy = null;
    // anything on our line ahead (traffic in our lane, a car turning across)
    const sin = Math.sin(car.h), cos = Math.cos(car.h);
    for (const c of traffic.cars) {
      const dx = c.x - car.x, dz = c.z - car.z;
      if (dx * dx + dz * dz > 60 * 60 || Math.abs((c.y || 0) - car.y) > 2.5) continue;
      const ahead = dx * sin - dz * cos;
      if (ahead < 0) continue;
      const p = R.at(this.i + ahead);
      const lat = Math.hypot(c.x - p.x, c.z - p.z);
      if (lat > 2.3) continue;
      const theirs = (c.v || 0) * Math.cos(wrap(c.h - p.h));
      const gap = ahead - c.half - car.len / 2 - 2.8;
      const allowed = Math.max(0, Math.min(Math.max(theirs, 0) + 0.45 * gap, Math.sqrt(Math.max(0, 2 * 4.5 * gap))));
      if (allowed < target) {
        target = allowed;
        blockedBy = c;
      }
    }
    // the signals: take our turn of green as we come up, hold it until we are through; else stop at the line
    for (const j of R.junctions) {
      const d = j.s - this.i;
      if (d < -car.len || d > 90) continue;
      const node = j.node, eta = Math.max(d, 0) / Math.max(v, 4);
      const ours = node.phase === j.de.id && time < node.until;
      if (ours) node.until = Math.max(node.until, time + eta + 1.8);
      else if (time >= node.until + 1.1 && d < 70) {
        node.phase = j.de.id;
        node.until = time + eta + 2.5;
      } else if (d > 0) {
        // film logic: the cross street's green is cut short as we come up, so we never wait long
        if (d < 60) node.until = Math.min(node.until, time + 2);
        const stop = d - 4.5 - car.len / 2;
        target = Math.min(target, Math.sqrt(Math.max(0, 2 * 3.2 * stop)));
        if (stop < 0.6) target = 0;
      }
    }
    // a hopeless jam (a car stopped across our line that will not move): film logic, it quietly goes
    this.waiting = blockedBy && v < 0.5 ? this.waiting + dt : 0;
    if (this.waiting > 6 && blockedBy) {
      blockedBy.done = true;
      this.waiting = 0;
    }
    if (this.i >= R.n - 3) target = 0;
    // pressed against a wall (a corner too tight for one sweep): back up a little with the wheels the other
    // way, then go on — a three-point turn
    if (this.backing > 0) {
      this.backing -= dt;
      return { f: -0.6, r: -Math.sign(r || 1), handbrake: false, boost: false };
    }
    this.pressing = target > 1 && !blockedBy && v < 0.3 ? (this.pressing || 0) + dt : 0;
    if (this.pressing > 0.8) {
      this.pressing = 0;
      this.backing = 1.4;
    }
    const err = target - v;
    let f = clamp(err * 0.7, -1, 1);
    if (target < 0.2 && v < 0.6) f = v > 0.05 ? -0.4 : 0;
    return { f, r, handbrake: false, boost: false, noReverse: true };
  }
}

// ---------------------------------------------------------------- the drive
// world: { graph, traffic, colliders, surfaces, bounds }. spec: the shot's "drive".
export class DriveSim {
  constructor(world, spec) {
    this.world = world;
    this.spec = spec;
    this.route = new Route(world.graph, spec.route, { pace: spec.pace || 1 });
    this.car = new Vehicle(spec.car || 'sedan', spec.tint || [0.13, 0.19, 0.36], 0, 0, 0);
    this.car.dark = false;
    this.cam = new DriveCam(world.colliders, world.surfaces);
    this.view = { ...this._state(), body: { roll: 0, pitch: 0, lift: 0 } };
    this.pose = { pos: [0, 0, 0], quat: [0, 0, 0, 1], fov: 60 };
    this.reset();
  }

  // Back to the start: the car at the beginning of the route, the traffic emptied and run for a while
  // with its own seeded dice, the clock at 0 (the car sets off at once).
  reset() {
    const { traffic, graph } = this.world, R = this.route;
    traffic.cars.length = 0;
    for (const e of graph.edges) {
      e.fwd.cars.length = 0;
      if (e.rev) e.rev.cars.length = 0;
    }
    for (const n of graph.nodes) {
      n.phase = -1;
      n.until = 0;
    }
    traffic.random = seededRandom(this.spec.seed ?? 1);
    traffic.time = -WARM;
    traffic.filled = false;
    const c = this.car;
    c.place(R.x[0], R.z[0], R.h[0], R.y[0]);
    this.pilot = new Pilot(R);
    this.t = 0; // the drive's clock
    this.simT = 0;
    // the traffic settles in around the waiting car (and anything spawned on top of it is cleared away)
    for (let i = Math.round(WARM / STEP); i > 0; i--) {
      if (i % 4 === 0) traffic.update(STEP * 4, c, [c]);
      for (const o of traffic.cars) if (Math.hypot(o.x - c.x, o.z - c.z) < 9) o.done = true;
    }
    traffic.time = 0;
    this.cam.setMode(this.spec.camera || 'chase');
    this.cam.reset();
    this.prev = null;
    this._camStep(0);
    this._keep();
    this._keep();
    this._show(1);
  }

  // Move the drive's clock on by dt: as many fixed steps as fit, then what is drawn interpolated.
  advance(dt) {
    this.t += dt;
    while (this.simT + STEP <= this.t + 1e-9) {
      this._step();
      this.simT += STEP;
    }
    this._show((this.t - this.simT) / STEP);
  }

  _step() {
    const { traffic, colliders, surfaces, bounds } = this.world, c = this.car;
    this._keep();
    const input = this.pilot.input(c, traffic, traffic.time, STEP);
    this.input = input;
    const solids = [];
    for (const o of traffic.cars) {
      if ((o.x - c.x) ** 2 + (o.z - c.z) ** 2 > 900) continue;
      const off = o.half * 0.52, s = Math.sin(o.h), k = Math.cos(o.h), r = o.half > 3 ? 1.4 : 1.1, y = o.y || 0;
      solids.push({ x: o.x + s * off, y, z: o.z - k * off, r, car: o }, { x: o.x - s * off, y, z: o.z + k * off, r, car: o });
    }
    c.update(STEP, input, colliders, solids, bounds, surfaces);
    traffic.update(STEP, c, [c]);
    this._camStep(STEP);
  }

  _camStep(dt) {
    const R = this.route, pilot = this.pilot;
    this.cam.update(dt, this.car, { route: { ahead: (d) => R.at(pilot.i + d) } });
  }

  _state() {
    const c = this.car;
    return {
      x: c.x, y: c.y, z: c.z, h: c.h, pitch: c.pitch, steer: c.steer, spin: c.spin,
      roll: c.body.roll, bpitch: c.body.pitch, lift: c.body.lift,
      cx: this.cam.pos.x, cy: this.cam.pos.y, cz: this.cam.pos.z, tx: this.cam.target.x, ty: this.cam.target.y, tz: this.cam.target.z,
      q: this.cam.quat.toArray(), fov: this.cam.fov,
    };
  }
  _keep() {
    this.prev = this.cur || this._state();
    this.cur = this._state();
  }

  _show(a) {
    const p = this.prev, q = this.cur, c = this.car, v = this.view;
    const mix = (k) => p[k] + (q[k] - p[k]) * a;
    v.type = c.type;
    v.tint = c.tint;
    v.len = c.len;
    v.top = c.top;
    v.x = mix('x');
    v.y = mix('y');
    v.z = mix('z');
    v.h = p.h + wrap(q.h - p.h) * a;
    v.pitch = mix('pitch');
    v.steer = mix('steer');
    v.spin = p.spin + wrap(q.spin - p.spin) * a;
    v.body.roll = mix('roll');
    v.body.pitch = mix('bpitch');
    v.body.lift = mix('lift');
    v.speed = c.speed;
    v.braking = c.braking;
    v.handbrake = c.handbrake;
    v.gear = c.gear;
    v.rpm = c.rpm;
    v.dark = false;
    // the camera: position, and its turn by spherical interpolation
    this.pose.pos = [mix('cx'), mix('cy'), mix('cz')];
    this.pose.fov = mix('fov');
    this.pose.quat = slerp(p.q, q.q, a);
  }

  // The state worth keeping per frame (for the bake, and to check that two recordings drove the same).
  sample() {
    const v = this.view, r = (x, k = 100) => Math.round(x * k) / k;
    return {
      t: r(this.t, 1000),
      car: [r(v.x), r(v.y), r(v.z), r(v.h, 1000), r(v.pitch, 1000), r(v.body.roll, 1000), r(v.body.pitch, 1000), r(v.body.lift, 1000), r(v.steer, 1000), r(v.spin, 1000), v.braking ? 1 : 0, v.gear < 0 ? 1 : 0],
      speed: r(v.speed),
      rpm: Math.round(v.rpm),
      gear: v.gear,
      throttle: r(this.input ? this.input.f : 0),
      slip: r(this.car.slip),
      cam: { pos: this.pose.pos.map((x) => r(x, 1000)), quat: this.pose.quat.map((x) => r(x, 100000)), fov: r(this.pose.fov, 1000) },
    };
  }
}

function slerp(a, b, t) {
  let [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  let cos = ax * bx + ay * by + az * bz + aw * bw;
  if (cos < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; cos = -cos; }
  let k0 = 1 - t, k1 = t;
  if (cos < 0.9995) {
    const th = Math.acos(cos), s = Math.sin(th);
    k0 = Math.sin(k0 * th) / s;
    k1 = Math.sin(k1 * th) / s;
  }
  const x = ax * k0 + bx * k1, y = ay * k0 + by * k1, z = az * k0 + bz * k1, w = aw * k0 + bw * k1;
  const l = Math.hypot(x, y, z, w) || 1;
  return [x / l, y / l, z / l, w / l];
}
