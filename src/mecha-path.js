// The mecha film's flight paths, shared by the recording driver in the page (tools/mecha-driver.js) and by
// the tools in Node (tools/mecha-film.mjs: checks, diagrams, the bake for Blender), so that both feed the
// game's own MechaRig (src/mecha.js) the same input at the same moments and get the same pose.
//
// A shot's `mecha` field (shots/mecha/<area>.json):
//   keys:   [[t, x, y, z], ...]  where the flyer's eye is (the game's player.pos while flying; the mecha's
//           centre is about 1.15 m below it), t in seconds of the shot, metres in the district's frame
//   yaw:    [[t, degrees], ...]  (optional) where it faces when it is not moving (compass, clockwise from north)
//   roll:   [[t, degrees], ...]  (optional) an extra roll about the line of flight on top of the rig's own
//           banking (a barrel roll, a knife edge): applyRoll() turns the posed rig
//   reach:  [[t, 0..1], ...]  (optional) a film pose: the right arm stretched forward along the line of flight,
//           the left swept back, the legs trailing (src/mecha.js, s.reach)
//   face:   (optional) true: inside the yaw track's span its facing is the rig's, whatever the velocity (a turn
//           while still braking); otherwise the rig faces along its velocity and takes the track only when slow
//   unfold: seconds into the shot at which it appears and unfolds round the flyer (absent: already flying,
//           unfolded during the recorder's lead-in)
// Between keys the path is a natural cubic spline in time (continuous position, velocity and acceleration);
// before t = 0 it carries on backwards along its first velocity for PREROLL seconds and holds there, so the
// rig's smoothing has settled by the first frame.

import * as THREE from 'three';

export const FILM_MECHA = { colour: '#ff3b1f', seed: 3.7, t: 1.3 }; // the rig's paint, flicker seed and clock at creation
export const PREROLL = 1.5;

// natural cubic spline through (ts[i], vs[i]): value, first and second derivative
export function spline(ts, vs) {
  const n = ts.length;
  if (n === 1) return { f: () => vs[0], d: () => 0, dd: () => 0 };
  const h = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) h.push(ts[i + 1] - ts[i]);
  if (n > 2) {
    // tridiagonal system for the second derivatives (natural ends: m[0] = m[n-1] = 0)
    const a = [], b = [], c = [], r = [];
    for (let i = 1; i < n - 1; i++) {
      a.push(h[i - 1]);
      b.push(2 * (h[i - 1] + h[i]));
      c.push(h[i]);
      r.push(6 * ((vs[i + 1] - vs[i]) / h[i] - (vs[i] - vs[i - 1]) / h[i - 1]));
    }
    const k = b.length;
    for (let i = 1; i < k; i++) {
      const w = a[i] / b[i - 1];
      b[i] -= w * c[i - 1];
      r[i] -= w * r[i - 1];
    }
    const x = new Array(k);
    x[k - 1] = r[k - 1] / b[k - 1];
    for (let i = k - 2; i >= 0; i--) x[i] = (r[i] - c[i] * x[i + 1]) / b[i];
    for (let i = 0; i < k; i++) m[i + 1] = x[i];
  }
  const seg = (t) => {
    let i = 0;
    while (i < n - 2 && t > ts[i + 1]) i++;
    return i;
  };
  const f = (t) => {
    const i = seg(t), hi = h[i], A = (ts[i + 1] - t) / hi, B = (t - ts[i]) / hi;
    return A * vs[i] + B * vs[i + 1] + ((A ** 3 - A) * m[i] + (B ** 3 - B) * m[i + 1]) * hi * hi / 6;
  };
  const d = (t) => {
    const i = seg(t), hi = h[i], A = (ts[i + 1] - t) / hi, B = (t - ts[i]) / hi;
    return (vs[i + 1] - vs[i]) / hi + ((1 - 3 * A * A) * m[i] + (3 * B * B - 1) * m[i + 1]) * hi / 6;
  };
  const dd = (t) => {
    const i = seg(t), hi = h[i], A = (ts[i + 1] - t) / hi, B = (t - ts[i]) / hi;
    return A * m[i] + B * m[i + 1];
  };
  return { f, d, dd };
}

const D2R = Math.PI / 180;

// monotone cubic (Fritsch-Carlson) through (ts[i], vs[i]): never overshoots its keys
export function monotone(ts, vs) {
  const n = ts.length;
  if (n === 1) return { f: () => vs[0] };
  const h = [], dl = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) { h.push(ts[i + 1] - ts[i]); dl.push((vs[i + 1] - vs[i]) / h[i]); }
  m[0] = dl[0]; m[n - 1] = dl[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = dl[i - 1] * dl[i] <= 0 ? 0 : (3 * (h[i - 1] + h[i])) / ((2 * h[i] + h[i - 1]) / dl[i - 1] + (h[i] + 2 * h[i - 1]) / dl[i]);
  for (let i = 0; i < n - 1; i++) if (dl[i] === 0) m[i] = m[i + 1] = 0;
  return {
    f(t) {
      let i = 0;
      while (i < n - 2 && t > ts[i + 1]) i++;
      const u = Math.min(1, Math.max(0, (t - ts[i]) / h[i])), u2 = u * u, u3 = u2 * u;
      return (2 * u3 - 3 * u2 + 1) * vs[i] + (u3 - 2 * u2 + u) * h[i] * m[i] + (-2 * u3 + 3 * u2) * vs[i + 1] + (u3 - u2) * h[i] * m[i + 1];
    },
  };
}
const wrapDeg = (a) => a - 360 * Math.round(a / 360);

// A shot's mecha path: at(t, out) fills { x, y, z, vx, vy, vz, ax, ay, az, yaw (radians), shown }
export function mechaPath(spec) {
  const keys = spec.keys;
  const ts = keys.map((k) => k[0]);
  const sx = spline(ts, keys.map((k) => k[1])), sy = spline(ts, keys.map((k) => k[2])), sz = spline(ts, keys.map((k) => k[3]));
  // the facing at rest: unwrapped so the spline turns the short way
  let yawS = null;
  if (spec.yaw?.length) {
    const yt = spec.yaw.map((k) => k[0]), yv = [];
    for (const k of spec.yaw) yv.push(yv.length ? yv[yv.length - 1] + wrapDeg(k[1] - yv[yv.length - 1]) : k[1]);
    yawS = monotone(yt, yv); // (no overshoot: a turn keys as one way round stays one way round)
  }
  const rollS = spec.roll?.length ? spline(spec.roll.map((k) => k[0]), spec.roll.map((k) => k[1])) : null;
  const reachS = spec.reach?.length ? spline(spec.reach.map((k) => k[0]), spec.reach.map((k) => k[1])) : null;
  const r0 = rollS ? spec.roll[0][0] : 0, r1 = rollS ? spec.roll[spec.roll.length - 1][0] : 0;
  const t0 = ts[0], t1 = ts[ts.length - 1];
  return {
    spec,
    start: t0,
    end: t1,
    unfold: spec.unfold ?? null,
    at(t, out = {}) {
      // before the first key: straight back along the first velocity (held after PREROLL); after the last: on along the last
      const u = t < t0 ? t0 : t > t1 ? t1 : t;
      const vx = sx.d(u), vy = sy.d(u), vz = sz.d(u);
      const off = t < t0 ? Math.max(t - t0, -PREROLL) : t > t1 ? t - t1 : 0;
      out.x = sx.f(u) + vx * off;
      out.y = sy.f(u) + vy * off;
      out.z = sz.f(u) + vz * off;
      out.vx = vx; out.vy = vy; out.vz = vz;
      const inside = t >= t0 && t <= t1;
      out.ax = inside ? sx.dd(u) : 0; out.ay = inside ? sy.dd(u) : 0; out.az = inside ? sz.dd(u) : 0;
      const hs = Math.hypot(vx, vz);
      out.yaw = yawS ? yawS.f(Math.min(Math.max(t, spec.yaw[0][0]), spec.yaw[spec.yaw.length - 1][0])) * D2R : hs > 1e-3 ? Math.atan2(vx, -vz) : 0;
      out.shown = this.unfold == null || t >= this.unfold;
      out.facing = spec.face && yawS && t >= spec.yaw[0][0] && t <= spec.yaw[spec.yaw.length - 1][0] ? out.yaw : undefined;
      out.reach = reachS ? Math.min(1, Math.max(0, reachS.f(Math.min(Math.max(t, spec.reach[0][0]), spec.reach[spec.reach.length - 1][0])))) : 0;
      out.roll = rollS ? rollS.f(Math.min(Math.max(t, r0), r1)) * D2R : 0;
      return out;
    },
  };
}

// The game's clock (env.uTime) when the recorder draws frame i is (i + 1) / fps, while the camera is the
// director's at i / fps (src/recorder.js; the same in every fine step of a frame). The mecha keeps to the
// camera: shot time = clock - 1 / fps.
export const shotTime = (clock, fps) => clock - 1 / fps;

// One step of the rig, exactly as the page does it (tools/mecha-driver.js): hidden, the game's SelfSword.hide()
// folds it away at once (and the rig is not updated at all); shown, Avatar.drawMecha() updates it with the
// flyer's pose (y: the eye).
export function stepRig(rig, dt, p) {
  if (!p.shown) {
    rig.deploy = 0;
    rig.visible = rig.trail.visible = false;
    rig.flying = false;
    return false;
  }
  const s = rig._filmIn || (rig._filmIn = {});
  s.flying = true; s.x = p.x; s.y = p.y; s.z = p.z; s.vx = p.vx; s.vy = p.vy; s.vz = p.vz; s.yaw = p.yaw; s.facing = p.facing; s.reach = p.reach || 0;
  rig.update(dt, s);
  if (p.roll) applyRoll(rig, p.roll, p);
  return true;
}

// Turn a posed rig by `angle` (radians, clockwise seen from behind) about its line of flight through its
// centre: the part matrices and every point and direction the drawing and the bake read.
const _R = new THREE.Matrix4(), _T = new THREE.Matrix4(), _a = new THREE.Vector3();
export function applyRoll(rig, angle, v) {
  if (!angle || !rig.visible) return;
  _a.set(v.vx, v.vy, v.vz);
  if (_a.lengthSq() < 1e-4) _a.set(Math.sin(rig.yaw ?? 0), 0, -Math.cos(rig.yaw ?? 0));
  _a.normalize();
  _R.makeRotationAxis(_a, -angle);
  const c = rig.centre;
  _T.makeTranslation(c.x, c.y, c.z).multiply(_R).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  for (const m of rig.mats) m.premultiply(_T);
  rig.body?.premultiply(_T);
  rig.seatMatrix?.premultiply(_T);
  for (const p of [...rig.nozzleAt, ...rig.bootAt, ...rig.tipAt, rig.eyeAt, rig.coreAt, rig.seatAt, rig.spillAt]) p.applyMatrix4(_T);
  for (const d of [...rig.nozzleDir, ...rig.bootDir]) d.transformDirection(_R);
}

// The recorder's step sequence for a shot (src/recorder.js): `lead` steps of 1/fps before the first frame,
// then for each frame `sub` fine steps (sub = 1 without motion blur). Calls step(dt, clock, frame, last)
// with the clock after the step, as tick() has it (env.uTime is advanced first); frame is -1 in the lead-in,
// last is true on the step a frame is drawn after.
export function recorderSteps({ duration, fps, samples = 1, shutter = 0.5, lead = 6, events = [] }, step) {
  const dt = 1 / fps;
  const sub = samples > 1 ? Math.max(samples, Math.round(samples / Math.min(Math.max(shutter, 0.05), 1))) : 1;
  const fineDt = dt / sub;
  const ahead = Math.max(lead, ...events.map((e) => 0.5 - e.t));
  const n = Math.round(ahead * fps), frames = Math.round(duration * fps);
  let clock = -n * dt;
  for (let i = n; i > 0; i--) {
    clock += dt;
    step(dt, clock, -1, false);
  }
  for (let i = 0; i < frames; i++) {
    if (sub === 1) {
      clock += dt;
      step(dt, clock, i, true);
    } else
      for (let j = 1; j <= sub; j++) {
        clock += fineDt;
        step(fineDt, clock, i, j === sub);
      }
  }
  return { sub, frames, lead: n };
}
