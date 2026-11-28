// Trains on the district's railways (city.rails from tools/rails.mjs): Tokyo commuter trains of
// stainless steel with their line's colour in a stripe below the windows (the Yamanote's green, the
// Chuo's orange...), white Shinkansen, lit windows at night.
//
// Routes: the OSM tracks (one per way, cut at every switch) are chained end to end, always taking the
// straightest way on, into runs of at least ROUTE_MIN metres; sidings are left out. Each route is
// travelled one way only, the way keep-left running gives it: of two parallel tracks, a train has the
// other on its right. Its line (for the colours) is the OSM name nearest the route (street.json: rail, lines).
//
// Motion is a pure function of time: on each route trains follow each other every HEADWAY seconds at
// SPEED, entering at one end and leaving at the other. So a recording and the Blender bake, given the same
// time, have every car in the same place (tools/bake-shots.mjs writes them per frame: trainCars()).

import * as THREE from 'three';
import { Shape, streetMaterial } from './street-kit.js';

const ROUTE_MIN = 300, SPEED = 13.5, HEADWAY = 70, CAR = 20, BOGIE = 7;
// line colours by name (stripe), and which trains are white (Shinkansen)
const LINES = [
  [/山手線(?!貨物)/, [0.55, 0.76, 0.2]],
  [/京浜東北/, [0.0, 0.66, 0.88]],
  [/中央・総武|総武|緩行/, [1.0, 0.82, 0.0]],
  [/中央/, [0.95, 0.38, 0.12]],
  [/埼京|山手貨物|りんかい/, [0.0, 0.62, 0.55]],
  [/湘南新宿|東海道|東北本線|宇都宮|高崎/, [0.95, 0.52, 0.12]],
  [/新幹線/, [0.12, 0.3, 0.68], 'white'],
  [/成田エクスプレス/, [0.75, 0.1, 0.12], 'white'],
  [/小田急/, [0.15, 0.45, 0.8]],
  [/京王|井の頭/, [0.6, 0.38, 0.72]],
  [/西武/, [0.95, 0.75, 0.1]],
  [/東武/, [0.9, 0.35, 0.15]],
  [/京成/, [0.8, 0.1, 0.2]],
];
const DEFAULT_STRIPE = [0.2, 0.45, 0.75];
const CARS = (white) => (white ? 12 : 10);

// ---------------------------------------------------------------- the cars
// Along +z, front at +z, the rail head at y = 0, 2.9 m wide. Body (not tinted) silver or white; the
// stripe is tinted per train (aTint); windows lit at night (lamp 5); a cab has a dark windscreen and
// headlights at its front.
function carShape(white, cab) {
  const s = new Shape();
  const body = white ? [0.92, 0.93, 0.93] : [0.74, 0.76, 0.78], dark = [0.16, 0.17, 0.18], roof = white ? [0.85, 0.86, 0.86] : [0.6, 0.62, 0.63];
  const U = 7; // not tinted
  const hz = CAR / 2 - 0.25, hw = 1.45;
  const side = (sx) => {
    // per side: lower panel, stripe, window band broken by doors, upper panel
    const q = (z0, z1, y0, y1, col, lamp = U) => {
      if (sx > 0) s.quad([hw, y0, z1], [hw, y0, z0], [hw, y1, z0], [hw, y1, z1], col, null, null, lamp);
      else s.quad([-hw, y0, z0], [-hw, y0, z1], [-hw, y1, z1], [-hw, y1, z0], col, null, null, lamp);
    };
    q(-hz, hz, 0.6, 1.05, body);
    q(-hz, hz, 1.05, 1.28, [1, 1, 1], -1); // the line's stripe
    q(-hz, hz, 2.72, 3.3, body);
    const doors = white ? [-hz + 1.2, hz - 1.2] : [-7.4, -2.5, 2.5, 7.4];
    let z = -hz;
    for (const d of doors) {
      const a = d - 0.65, b = d + 0.65;
      if (a > z) {
        q(z, z + 0.25, 1.28, 2.72, body);
        q(z + 0.25, a - 0.25, 1.28, 1.42, body);
        q(z + 0.25, a - 0.25, 1.42, 2.6, dark, 5); // windows
        q(z + 0.25, a - 0.25, 2.6, 2.72, body);
        q(a - 0.25, a, 1.28, 2.72, body);
      }
      // the door: a narrow window in it
      q(a, b, 1.28, 1.6, body);
      q(a, b, 1.6, 2.5, dark, 5);
      q(a, b, 2.5, 2.72, body);
      z = b;
    }
    if (z < hz) {
      q(z, z + 0.25, 1.28, 2.72, body);
      q(z + 0.25, hz - 0.25, 1.28, 1.42, body);
      q(z + 0.25, hz - 0.25, 1.42, 2.6, dark, 5);
      q(z + 0.25, hz - 0.25, 2.6, 2.72, body);
      q(hz - 0.25, hz, 1.28, 2.72, body);
    }
  };
  side(1);
  side(-1);
  // roof, slightly rounded: two slopes and a flat top
  s.quad([hw, 3.3, hz], [hw, 3.3, -hz], [1.1, 3.62, -hz], [1.1, 3.62, hz], roof, null, null, U);
  s.quad([-hw, 3.3, -hz], [-hw, 3.3, hz], [-1.1, 3.62, hz], [-1.1, 3.62, -hz], roof, null, null, U);
  s.quad([-1.1, 3.62, -hz], [-1.1, 3.62, hz], [1.1, 3.62, hz], [1.1, 3.62, -hz], roof, null, null, U);
  if (!white) for (const z of [-5, 5]) { const o = new Shape(); o.box(-0.9, 3.62, z - 1.6, 0.9, 3.95, z + 1.6, [0.66, 0.68, 0.69]); o.lamp.fill(U); s.merge(o); }
  // ends
  const end = (zz, front) => {
    const n = front ? 1 : -1;
    const q = (x0, x1, y0, y1, col, glow = null, lamp = U) => {
      if (n > 0) s.quad([-x1, y0, zz], [-x0, y0, zz], [-x0, y1, zz], [-x1, y1, zz], col, null, glow, lamp);
      else s.quad([x0, y0, zz], [x1, y0, zz], [x1, y1, zz], [x0, y1, zz], col, null, glow, lamp);
    };
    if (front && cab) {
      q(-hw, hw, 0.6, 1.55, body);
      q(-hw, hw, 1.55, 2.85, [0.06, 0.07, 0.08]); // windscreen
      q(-hw, hw, 2.85, 3.3, body);
      // headlights low on the front
      for (const x of [-1.05, 0.75]) q(x, x + 0.3, 0.85, 1.05, [0.9, 0.9, 0.85], [2.2, 2.1, 1.8, 0.25]);
      q(-hw, hw, 1.05, 1.28, [1, 1, 1], null, -1);
    } else q(-hw, hw, 0.6, 3.3, [0.35, 0.36, 0.37]); // the gangway end
  };
  end(hz, true);
  end(-hz, false);
  if (white && cab) {
    // a Shinkansen's long nose, simply: a sloping wedge in front of the cab
    s.quad([-hw, 0.6, hz], [hw, 0.6, hz], [0.4, 0.8, hz + 4.5], [-0.4, 0.8, hz + 4.5], body, null, null, U);
    s.quad([-hw, 3.3, hz], [-0.4, 0.8, hz + 4.5], [0.4, 0.8, hz + 4.5], [hw, 3.3, hz], body, null, null, U);
    s.quad([hw, 0.6, hz], [hw, 3.3, hz], [0.4, 0.8, hz + 4.5], [0.4, 0.8, hz + 4.5], body, null, null, U);
    s.quad([-hw, 3.3, hz], [-hw, 0.6, hz], [-0.4, 0.8, hz + 4.5], [-0.4, 0.8, hz + 4.5], body, null, null, U);
  }
  // under the floor: equipment boxes and the bogies
  const o = new Shape();
  o.box(-1.2, 0.25, -hz + 3.5, 1.2, 0.6, hz - 3.5, [0.12, 0.12, 0.13], '+y');
  for (const z of [-BOGIE, BOGIE]) o.box(-1.25, 0.0, z - 1.3, 1.25, 0.6, z + 1.3, [0.1, 0.1, 0.1], '+y');
  for (const k of o.lamp.keys()) o.lamp[k] = U;
  s.merge(o);
  return s;
}

// ---------------------------------------------------------------- routes
export function planTrains(city, street = null) {
  const tracks = (city.rails?.t || []).filter((t) => !t.s && t.p.length >= 4);
  const key = (x, z) => Math.round(x) * 100003 + Math.round(z);
  const ends = new Map();
  const lenOf = (t) => { let L = 0; for (let i = 2; i < t.p.length; i += 2) L += Math.hypot(t.p[i] - t.p[i - 2], t.p[i + 1] - t.p[i - 1]); return L; };
  tracks.forEach((t, i) => {
    t.len = lenOf(t);
    for (const end of [0, 1]) {
      const j = end ? t.p.length - 2 : 0;
      // the point and its neighbours: rounding can split one point between keys, so add to all four around it
      for (const dx of [0, 1]) for (const dz of [0, 1]) {
        const k = key(t.p[j] - 0.5 + dx, t.p[j + 1] - 0.5 + dz);
        if (!ends.has(k)) ends.set(k, []);
        ends.get(k).push([i, end]);
      }
    }
  });
  const used = new Set();
  // points of track i walked from end `from` (0: start)
  const walk = (i, from) => {
    const t = tracks[i], n = t.p.length / 2, out = [];
    for (let k = 0; k < n; k++) {
      const j = from ? n - 1 - k : k;
      out.push([t.p[2 * j], t.y[j], t.p[2 * j + 1]]);
    }
    return out;
  };
  const extend = (pts) => {
    for (;;) {
      const a = pts[pts.length - 2], b = pts[pts.length - 1];
      const dx = b[0] - a[0], dz = b[2] - a[2], dl = Math.hypot(dx, dz) || 1;
      let best = null, bd = 0.94;
      for (const [i, end] of ends.get(key(b[0], b[2])) || []) {
        if (used.has(i)) continue;
        const w = walk(i, end);
        if (Math.hypot(w[0][0] - b[0], w[0][2] - b[2]) > 1.5) continue;
        const ex = w[1][0] - w[0][0], ez = w[1][2] - w[0][2], el = Math.hypot(ex, ez) || 1;
        const dot = (dx * ex + dz * ez) / (dl * el);
        if (dot > bd) { bd = dot; best = [i, w]; }
      }
      if (!best) return;
      used.add(best[0]);
      for (let k = 1; k < best[1].length; k++) pts.push(best[1][k]);
    }
  };
  const routes = [];
  tracks.map((t, i) => [t.len, i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => {
    if (used.has(i)) return;
    used.add(i);
    let pts = walk(i, 0);
    extend(pts);
    pts.reverse();
    extend(pts);
    // cumulative length
    const cum = [0];
    for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][2] - pts[k - 1][2]));
    const L = cum[cum.length - 1];
    if (L >= ROUTE_MIN) routes.push({ pts, cum, len: L });
  });
  // the line, by the nearest named track points; and which way the trains run
  const named = new Map();
  const rail = street?.rail || [], lines = street?.lines || [];
  for (let i = 0; i < rail.length; i += 3) {
    const k = Math.floor(rail[i] / 30) * 65536 + Math.floor(rail[i + 1] / 30);
    if (!named.has(k)) named.set(k, []);
    named.get(k).push(rail[i], rail[i + 1], rail[i + 2]);
  }
  const lineAt = (x, z) => {
    let best = -1, bd = 36;
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
      {
        const l = named.get((Math.floor(x / 30) + a) * 65536 + Math.floor(z / 30) + b) || [];
        for (let i = 0; i < l.length; i += 3) {
          const d = (l[i] - x) ** 2 + (l[i + 1] - z) ** 2;
          if (d < bd) { bd = d; best = l[i + 2]; }
        }
      }
    return best;
  };
  const at = (r, s, out = [0, 0, 0]) => {
    s = Math.max(0, Math.min(r.len, s));
    let lo = 0, hi = r.cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (r.cum[m] <= s) lo = m; else hi = m; }
    const f = (s - r.cum[lo]) / Math.max(r.cum[hi] - r.cum[lo], 1e-6), a = r.pts[lo], b = r.pts[hi];
    out[0] = a[0] + (b[0] - a[0]) * f; out[1] = a[1] + (b[1] - a[1]) * f; out[2] = a[2] + (b[2] - a[2]) * f;
    return out;
  };
  routes.forEach((r, ri) => {
    const votes = new Map();
    for (let s = 10; s < r.len; s += 40) {
      const p = at(r, s), l = lineAt(p[0], p[2]);
      if (l >= 0) votes.set(l, (votes.get(l) || 0) + 1);
    }
    const line = [...votes].sort((a, b) => b[1] - a[1])[0];
    const name = line ? lines[line[0]] : '';
    const style = LINES.find(([re]) => re.test(name));
    r.name = name;
    r.stripe = style ? style[1] : DEFAULT_STRIPE;
    r.white = !!(style && style[2] === 'white');
    r.monorail = /モノレール/.test(name);
    r.cars = CARS(r.white);
  });
  routes.forEach((r, ri) => {
    // keep left: the other track of a pair (the nearest parallel route of the same line, else any) lies on our right
    let side = 0;
    for (const sameLine of [true, false]) {
      for (let s = r.len * 0.2; s < r.len * 0.85; s += r.len * 0.15) {
        const p = at(r, s), q = at(r, s + 5), dx = q[0] - p[0], dz = q[2] - p[2], dl = Math.hypot(dx, dz) || 1;
        const rx = -dz / dl, rz = dx / dl;
        let best = null, bd = 49;
        for (const o of routes) {
          if (o === r || (sameLine && o.name !== r.name)) continue;
          for (let k = 0; k < o.pts.length; k++) {
            const ox = o.pts[k][0] - p[0], oz = o.pts[k][2] - p[2], d2 = ox * ox + oz * oz;
            if (d2 < bd && d2 > 4) { bd = d2; best = ox * rx + oz * rz; }
          }
        }
        if (best !== null) side += Math.sign(best);
      }
      if (side) break;
    }
    r.reverse = side < 0 || (side === 0 && ri % 2 === 1);
    r.phase = ((ri * 0.6180339) % 1) * HEADWAY;
  });
  // street.trainOffset: seconds added to the clock, chosen by tools/street-data.mjs so that the film's shots
  // in this district catch trains passing
  return { routes: routes.filter((r) => !r.monorail), at, offset: street?.trainOffset || 0 };
}

// Every car of every train at time t (seconds): [x, y, z, yaw, pitch, kind (0 cab 1 car, +2 white), route, ...]
// where yaw turns the car's +z (its front) to (sin yaw, cos yaw) and pitch raises its front.
export function trainCars(plan, t, out = []) {
  out.length = 0;
  t += plan.offset || 0;
  const p = [0, 0, 0], q = [0, 0, 0];
  plan.routes.forEach((r, ri) => {
    const trainLen = r.cars * CAR, cycle = Math.ceil((r.len + trainLen) / (SPEED * HEADWAY) + 1) * HEADWAY;
    for (let k = 0; k * HEADWAY < cycle; k++) {
      let head = ((((t + r.phase + k * HEADWAY) % cycle) + cycle) % cycle) * SPEED; // metres the head has run since entering
      if (head - trainLen > r.len) continue;
      for (let c = 0; c < r.cars; c++) {
        const mid = head - CAR / 2 - c * CAR;
        if (mid < -CAR / 2 || mid > r.len + CAR / 2) continue;
        let f = mid + BOGIE, b = mid - BOGIE;
        if (r.reverse) { f = r.len - f; b = r.len - b; }
        plan.at(r, f, p);
        plan.at(r, b, q);
        const dx = p[0] - q[0], dz = p[2] - q[2], dy = p[1] - q[1], h = Math.hypot(dx, dz) || 1;
        // rail head: the trackbed's base (tools/rails.mjs) plus ballast and rail (src/rails.js BED_TOP 0.36)
        out.push((p[0] + q[0]) / 2, (p[1] + q[1]) / 2 + 0.53, (p[2] + q[2]) / 2, Math.atan2(dx, dz), Math.atan2(dy, h), (c === 0 ? 0 : 1) + (r.white ? 2 : 0), ri);
      }
    }
  });
  return out;
}

// ---------------------------------------------------------------- in the game
export function addTrains(scene, city, street) {
  const plan = planTrains(city, street);
  const material = streetMaterial({ instanced: true });
  const shapes = [carShape(false, true), carShape(false, false), carShape(true, true), carShape(true, false)];
  const maxCars = Math.max(1, plan.routes.reduce((s, r) => s + r.cars * Math.ceil((r.len + r.cars * CAR) / (SPEED * HEADWAY) + 2), 0));
  // the four shapes in one mesh, one draw call: each car draws only its own (street-kit.js aVar / aVariant)
  const merged = new Shape(), variant = [];
  shapes.forEach((sh, k) => { merged.merge(sh); for (let i = 0; i < sh.n; i++) variant.push(k); });
  const g = merged.geometry();
  g.setAttribute('aVariant', new THREE.Float32BufferAttribute(variant, 1));
  g.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(maxCars * 3), 3));
  g.setAttribute('aPhase', new THREE.InstancedBufferAttribute(new Float32Array(maxCars), 1));
  g.setAttribute('aUvOff', new THREE.InstancedBufferAttribute(new Float32Array(maxCars * 2), 2));
  g.setAttribute('aVar', new THREE.InstancedBufferAttribute(new Float32Array(maxCars), 1));
  const mesh = new THREE.InstancedMesh(g, material, maxCars);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.name = 'Trains';
  mesh.layers.enable(1);
  scene.add(mesh);
  const list = [], mat = new THREE.Matrix4(), quat = new THREE.Quaternion(), euler = new THREE.Euler(0, 0, 0, 'YXZ'), pos = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
  return {
    plan, meshes: [mesh],
    stats: { routes: plan.routes.length, lines: [...new Set(plan.routes.map((r) => r.name || '?'))], km: Math.round(plan.routes.reduce((s, r) => s + r.len, 0) / 100) / 10, trianglesPerCar: shapes[1].triangles, drawCalls: 1 },
    update(t) {
      trainCars(plan, t, list);
      const n = Math.min(maxCars, list.length / 7);
      for (let c = 0; c < n; c++) {
        const i = 7 * c;
        euler.set(-list[i + 4], list[i + 3], 0);
        quat.setFromEuler(euler);
        mat.compose(pos.set(list[i], list[i + 1], list[i + 2]), quat, one);
        mesh.setMatrixAt(c, mat);
        const col = plan.routes[list[i + 6]].stripe;
        g.attributes.aTint.setXYZ(c, col[0], col[1], col[2]);
        g.attributes.aVar.setX(c, list[i + 5]);
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = g.attributes.aTint.needsUpdate = g.attributes.aVar.needsUpdate = true;
    },
  };
}
// the four car shapes, for Blender (at the origin; a frame's cars are placed from the bake)
export function trainShapes() {
  return { train_cab: carShape(false, true), train_car: carShape(false, false), shinkansen_cab: carShape(true, true), shinkansen_car: carShape(true, false) };
}
