// The ground of the streets, beyond plain paving and asphalt:
//   - pavements along the main roads: a concrete gutter at the road's edge, kerb stones, small pavers,
//     and the yellow tactile line (点字ブロック) with its dotted warning pad where it meets a crossing;
//   - paint from the street atlas: 止まれ before the stop lines of minor streets, the ◇ before crossings,
//     speed numbers, blue bicycle-lane arrows (positions from street-furniture.js, plan.paint);
//   - OSM's open lots (public/cities/<area>.street.json): car parks with painted bays and parked cars,
//     school grounds of sand with a running track, shrine and temple gravel with a torii at the shrine's
//     entrance, building sites behind white hoardings, waste ground.
// All flat layers are drawn like the city's own (city.js): in a fixed order at y = 0, depth test off.
// The patterns are box-filtered on the pixel's footprint, so they fade to an even tone from the air.

import * as THREE from 'three';
import { Earcut } from 'three/src/extras/Earcut.js';
import { env, SHADER_COMMON } from './shaders.js';
import { Shape, RECTS, PAINT, streetMaterial, streetAtlas } from './street-kit.js';
import { paintFor } from './cars.js';
import { planSquares } from './squares.js';
import { whole } from './steps.js';

const hash2 = (x, z, k = 0) => {
  let h = (Math.imul(Math.round(x * 10) | 0, 73856093) ^ Math.imul(Math.round(z * 10) | 0, 19349663) ^ Math.imul(k + 1, 83492791)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const NODE_KEY = (x, z) => Math.round(x * 10) * 100003 + Math.round(z * 10);
const segDist = (ax, az, bx, bz, x, z) => {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
};
function inRing(x, z, p) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

// ---------------------------------------------------------------- pavements
// One band per side of each stretch of main road between junctions: from the gutter (0.3 m inside the
// road's edge) to the back of the pavement. Per vertex: aWalk = (d from the kerb line m: < 0 the gutter,
// along m, stretch length m, pavement width m), aWalkF = flags (1 junction at the start, 2 at the end).
export function planPavements(city) {
  const roads = city.roads;
  // vehicle segments in a grid, to keep a band off a neighbouring carriageway
  const cell = 40, grid = new Map();
  roads.forEach((r, ri) => {
    if (r.k !== 0) return;
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      const raised = r.y ? Math.max(r.y[i / 2], r.y[i / 2 + 1]) > 0.3 : false;
      if (raised) continue;
      const s = [r.p[i], r.p[i + 1], r.p[i + 2], r.p[i + 3], r.w / 2, ri];
      for (let x = Math.floor((Math.min(s[0], s[2]) - s[4]) / cell); x <= Math.floor((Math.max(s[0], s[2]) + s[4]) / cell); x++)
        for (let z = Math.floor((Math.min(s[1], s[3]) - s[4]) / cell); z <= Math.floor((Math.max(s[1], s[3]) + s[4]) / cell); z++) {
          const k = x * 65536 + z;
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push(s);
        }
    }
  });
  const onOther = (x, z, ri) => {
    for (const s of grid.get(Math.floor(x / cell) * 65536 + Math.floor(z / cell)) || []) if (s[5] !== ri && segDist(s[0], s[1], s[2], s[3], x, z) < s[4] + 0.2) return true;
    return false;
  };
  // junctions as city.js finds them (3 or more street ends), with the roads that meet there
  const at = new Map();
  roads.forEach((r, ri) => {
    if (r.k !== 0 || r.c > 2) return;
    for (let i = 0; i < r.p.length; i += 2) {
      const k = NODE_KEY(r.p[i], r.p[i + 1]);
      let e = at.get(k);
      if (!e) at.set(k, (e = { deg: 0, ways: [] }));
      e.deg += i === 0 || i === r.p.length - 2 ? 1 : 2;
      // the directions out of this point along the road, with its width
      for (const j of [i - 2, i + 2]) {
        if (j < 0 || j >= r.p.length) continue;
        const dx = r.p[j] - r.p[i], dz = r.p[j + 1] - r.p[i + 1], l = Math.hypot(dx, dz) || 1;
        e.ways.push([dx / l, dz / l, r.w, ri]);
      }
    }
  });
  const bands = [];
  roads.forEach((r, ri) => {
    if (r.k !== 0 || r.y || !(r.c <= 1 || (r.c === 2 && r.w >= 9))) return;
    const sw = r.c <= 1 ? (r.w >= 14 ? 4.0 : 3.4) : 2.4;
    const n = r.p.length / 2;
    const isJ = (i) => (at.get(NODE_KEY(r.p[2 * i], r.p[2 * i + 1]))?.deg || 0) >= 3;
    // how far back from a junction the pavement must stop so as not to cover the crossing road
    const trimAt = (i, dirx, dirz) => {
      const e = at.get(NODE_KEY(r.p[2 * i], r.p[2 * i + 1]));
      let trim = 0;
      for (const [ux, uz, w, rj] of e.ways) {
        if (rj === ri && Math.abs(ux * dirx + uz * dirz) > 0.9) continue; // ourselves
        const s = Math.max(Math.abs(dirx * uz - dirz * ux), 0.35), c = Math.abs(dirx * ux + dirz * uz);
        trim = Math.max(trim, (w / 2) / s + (r.w / 2 + sw) * c / s);
      }
      return Math.min(trim + 0.3, 30);
    };
    let start = 0;
    for (let i = 1; i < n; i++) {
      if (i < n - 1 && !isJ(i)) continue;
      const pts = [];
      for (let k = start; k <= i; k++) pts.push([r.p[2 * k], r.p[2 * k + 1]]);
      const j0 = isJ(start), j1 = isJ(i);
      let len = 0;
      for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
      const d0 = [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]], dl0 = Math.hypot(...d0) || 1;
      const m = pts.length - 1, d1 = [pts[m - 1][0] - pts[m][0], pts[m - 1][1] - pts[m][1]], dl1 = Math.hypot(...d1) || 1;
      const t0 = j0 ? trimAt(start, d0[0] / dl0, d0[1] / dl0) : 0, t1 = j1 ? trimAt(i, d1[0] / dl1, d1[1] / dl1) : 0;
      if (len - t0 - t1 > 3) {
        for (const side of [1, -1]) {
          // leave out a side whose pavement would lie on another carriageway (a divided road's other half)
          let blocked = 0, tries = 0;
          for (let k = 0; k < m; k++) {
            const ax = pts[k][0], az = pts[k][1], bx = pts[k + 1][0], bz = pts[k + 1][1], L = Math.hypot(bx - ax, bz - az) || 1;
            const nx = (-(bz - az) / L) * side, nz = ((bx - ax) / L) * side;
            for (const f of [0.25, 0.75]) {
              const cx = ax + (bx - ax) * f, cz = az + (bz - az) * f;
              tries++;
              if (onOther(cx + nx * (r.w / 2 + sw * 0.5), cz + nz * (r.w / 2 + sw * 0.5), ri) || onOther(cx + nx * (r.w / 2 + sw - 0.3), cz + nz * (r.w / 2 + sw - 0.3), ri)) blocked++;
            }
          }
          if (blocked > tries * 0.25) continue;
          bands.push({ pts, side, w: r.w, sw, len, t0, t1, flags: (j0 ? 1 : 0) + (j1 ? 2 : 0) });
        }
      }
      start = i;
    }
  });
  return bands;
}
function pavementGeometry(bands) {
  const pos = [], wa = [], wf = [], idx = [];
  let n = 0;
  for (const b of bands) {
    const { pts, side } = b;
    const o1 = b.w / 2 - 0.3, o2 = b.w / 2 + b.sw;
    // cut the polyline to [t0, len - t1]
    const cut = [];
    let acc = 0;
    for (let k = 0; k < pts.length; k++) {
      if (k) acc += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
      cut.push([pts[k][0], pts[k][1], acc]);
    }
    const lerpAt = (s) => {
      for (let k = 1; k < cut.length; k++)
        if (cut[k][2] >= s) {
          const f = (s - cut[k - 1][2]) / Math.max(cut[k][2] - cut[k - 1][2], 1e-6);
          return [cut[k - 1][0] + (cut[k][0] - cut[k - 1][0]) * f, cut[k - 1][1] + (cut[k][1] - cut[k - 1][1]) * f, s];
        }
      return cut[cut.length - 1];
    };
    const s0 = b.t0, s1 = b.len - b.t1;
    const line = [lerpAt(s0)];
    for (const c of cut) if (c[2] > s0 + 0.05 && c[2] < s1 - 0.05) line.push(c);
    line.push(lerpAt(s1));
    for (let k = 0; k < line.length; k++) {
      const [x, z, s] = line[k];
      let ax = 0, az = 0, bx = 0, bz = 0;
      if (k > 0) { ax = x - line[k - 1][0]; az = z - line[k - 1][1]; const l = Math.hypot(ax, az) || 1; ax /= l; az /= l; }
      if (k < line.length - 1) { bx = line[k + 1][0] - x; bz = line[k + 1][1] - z; const l = Math.hypot(bx, bz) || 1; bx /= l; bz /= l; }
      if (k === 0) { ax = bx; az = bz; }
      if (k === line.length - 1) { bx = ax; bz = az; }
      let tx = ax + bx, tz = az + bz;
      const tl = Math.hypot(tx, tz);
      if (tl < 1e-4) { tx = bx; tz = bz; } else { tx /= tl; tz /= tl; }
      const mit = Math.min(1 / Math.max(tx * bx + tz * bz, 0.4), 2.2);
      const nx = -tz * side * mit, nz = tx * side * mit;
      pos.push(x + nx * o1, 0, z + nz * o1, x + nx * o2, 0, z + nz * o2);
      wa.push(-0.3, s, b.len, b.sw, b.sw, s, b.len, b.sw);
      wf.push(b.flags, b.flags);
      if (k < line.length - 1) {
        // wound to face up whichever side the band is on
        if (side > 0) idx.push(n, n + 1, n + 2, n + 1, n + 3, n + 2);
        else idx.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
      }
      n += 2;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aWalk', new THREE.Float32BufferAttribute(wa, 4));
  g.setAttribute('aWalkF', new THREE.Float32BufferAttribute(wf, 1));
  g.setIndex(n > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  return g;
}
// The pavement: d across from the kerb line (gutter below 0, kerb stones 0-0.18 m, then pavers), along.
// Pavers: 30 x 15 cm in stretcher bond, light grey with a warm cast and per-paver shade; on the widest
// pavements a 20 cm band of darker pavers every 3 m. The tactile line: 30 cm of yellow, 0.9 m in from
// the kerb, raised bars along the way; where the pavement meets a junction (its trimmed end), a pad of
// dotted warning blocks across it.
export const PAVEMENT_GLSL = /* glsl */ `
  float boxCover(float d, float hw, float px) { return clamp(min(d + 0.5 * px, hw) - max(d - 0.5 * px, -hw), 0.0, px) / px; }
  // 0..1 joint coverage of a grid of cells (size s) along x
  float joints(float x, float s, float w, float px) { float f = abs(fract(x / s + 0.5) - 0.5) * s; return boxCover(f, w, px) * clamp(1.5 - px / (s * 0.25), 0.0, 1.0); }
  vec3 pavement(vec3 world, float d, float along, float len, float sw, float flags, out float level) {
    level = 1.0;
    float pd = fwidth(d) + 1e-4, pa = fwidth(along) + 1e-4;
    vec3 col;
    if (d < 0.0) {
      // the concrete gutter, slightly dished, joints every metre
      col = vec3(0.6, 0.6, 0.58) * (0.95 - 0.08 * smoothstep(-0.3, 0.0, d)) * (1.0 - 0.35 * joints(along, 1.0, 0.006, pa));
    } else if (d < 0.18) {
      // kerb stones, 60 cm long, their road face in shadow
      col = vec3(0.74, 0.74, 0.71) * (1.0 - 0.35 * joints(along, 0.6, 0.005, pa)) * (0.78 + 0.22 * smoothstep(0.0, 0.05, d));
    } else {
      float row = floor(d / 0.15);
      float x = along + mod(row, 2.0) * 0.15;
      vec2 cellId = vec2(floor(x / 0.3), row);
      float j = max(joints(x, 0.3, 0.006, pa), joints(d, 0.15, 0.006, pd));
      float tone = 0.92 + 0.12 * hash21(cellId + floor(world.xz * 0.01));
      col = vec3(0.7, 0.68, 0.64) * mix(1.0, tone, clamp(1.5 - max(pa, pd) * 8.0, 0.0, 1.0)) * (1.0 - 0.18 * j);
      // Cool stone edging and a fine sunlit lip on the leading edge of each paver.
      float border = boxCover(d - 0.33, 0.15, pd) + boxCover(d - sw + 0.15, 0.15, pd);
      float lip = joints(x - 0.012, 0.3, 0.005, pa) + joints(d - 0.012, 0.15, 0.005, pd);
      col *= mix(vec3(1.0), vec3(0.71, 0.76, 0.84), min(border, 1.0)) * (1.0 + 0.13 * lip);
      // darker bands across wide pavements
      if (sw > 3.6) col *= 1.0 - 0.12 * boxCover(abs(fract(along / 3.0 + 0.5) - 0.5) * 3.0, 0.1, pa);
      // the tactile line, and at a junction end the warning pad
      float atStart = mod(flags, 2.0), atEnd = floor(flags / 2.0);
      float endDist = min(mix(1e4, along, atStart), mix(1e4, len - along, atEnd));
      float lineD = abs(d - 1.05);
      float line = boxCover(lineD, 0.15, pd) * step(1.2, endDist);
      float pad = boxCover(endDist - 0.6, 0.3, pa) * boxCover(d - min(sw * 0.5, 1.6), min(sw * 0.5, 1.6) - 0.25, pd);
      // (from afar the yellow is kept down: a faint line, not a painted stripe)
      float tactile = max(line, pad) * step(1.8, sw) * mix(0.4, 1.0, clamp(1.3 - max(pa, pd) * 14.0, 0.0, 1.0));
      if (tactile > 0.0) {
        vec3 yellow = vec3(0.86, 0.68, 0.1);
        // raised bars along the line, dots on the pad: a little light and shade up close
        float detail = clamp(1.2 - max(pa, pd) * 25.0, 0.0, 1.0);
        float bars = 0.5 + 0.5 * sin(d * 6.2832 / 0.075);
        vec2 q = fract(vec2(along, d) / 0.075) - 0.5;
        float dots = 1.0 - smoothstep(0.18, 0.28, length(q));
        float relief = pad > line ? dots : bars;
        yellow *= 1.0 - detail * 0.26 * (1.0 - relief);
        yellow *= 1.0 - 0.18 * joints(along, 0.3, 0.005, pa);
        col = mix(col, yellow, tactile);
      }
    }
    // wear and stains, any distance
    col *= 0.94 + 0.1 * vnoise(world.xz * 0.11);
    return col;
  }`;
function pavementMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env },
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec4 aWalk;
      attribute float aWalkF;
      varying vec4 vWalk;
      varying float vWalkF;
      varying vec3 vWorld;
      void main() {
        vWalk = aWalk; vWalkF = aWalkF;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${SHADER_COMMON}
      ${PAVEMENT_GLSL}
      varying vec4 vWalk;
      varying float vWalkF;
      varying vec3 vWorld;
      void main() {
        float level;
        vec3 base = pavement(vWorld, vWalk.x, vWalk.y, vWalk.z, vWalk.w, vWalkF, level);
        vec3 col = base * lambert(vec3(0.0, 1.0, 0.0), vWorld) + vec3(0.012, 0.01, 0.008) * uNight;
        col = wetGround(col, vec3(0.0, 1.0, 0.0), vWorld, 1.0); // (rain, shaders.js; dry: unchanged)
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------- road paint from the atlas
function paintShape(list) {
  const s = new Shape();
  for (const p of list) {
    const rect = RECTS.paint(PAINT[p.k]);
    // u to the right of 'up' (tx, tz), which in this frame is (-tz, tx); v up the picture
    const hw = p.w / 2, hl = p.l / 2;
    const c = (u, v) => [p.x - p.tz * u + p.tx * v, 0, p.z + p.tx * u + p.tz * v];
    // a = left-bottom (near the driver), b = right-bottom, c = right-top, d = left-top
    s.quad(c(-hw, -hl), c(hw, -hl), c(hw, hl), c(-hw, hl), [1, 1, 1], rect);
  }
  return s;
}
function paintMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uAtlas: { value: streetAtlas() } },
    depthTest: false,
    depthWrite: false,
    transparent: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec2 aUv;
      varying vec2 vUv;
      varying vec3 vWorld;
      void main() {
        vUv = aUv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${SHADER_COMMON}
      uniform sampler2D uAtlas;
      varying vec2 vUv;
      varying vec3 vWorld;
      void main() {
        vec3 t = texture2D(uAtlas, vUv).rgb;
        float a = max(t.r, max(t.g, t.b));
        if (a < 0.01) discard;
        vec3 paint = t / a * vec3(0.82, 0.82, 0.78);
        float eye = length(cameraPosition - vWorld);
        float wear = mix(0.84, 0.66 + 0.3 * vnoise(vWorld.xz * vec2(1.7, 2.3)), clamp(1.0 - eye / 70.0, 0.0, 1.0));
        vec3 col = paint * lambert(vec3(0.0, 1.0, 0.0), vWorld);
        col = wetGround(col, vec3(0.0, 1.0, 0.0), vWorld, 0.0); // (rain, shaders.js; dry: unchanged)
        gl_FragColor = vec4(applyFog(col, vWorld), a * wear);
      }`,
  });
}

// ---------------------------------------------------------------- open lots
// kind codes for the shader
const LOT = { parking: 0, school: 1, shrine: 2, temple: 2, site: 3, waste: 4, track: 5, bikes: 6, stone: 7 };
// the tightest box around a ring: [cx, cz, L, W, angle] (its long side along the angle)
function tightBox(p) {
  let best = null;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length, a = Math.atan2(p[j + 1] - p[i + 1], p[j] - p[i]), c = Math.cos(a), s = Math.sin(a);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let k = 0; k < p.length; k += 2) {
      const u = p[k] * c + p[k + 1] * s, v = -p[k] * s + p[k + 1] * c;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { area, a, u0, u1, v0, v1 };
  }
  let { a, u0, u1, v0, v1 } = best;
  if (v1 - v0 > u1 - u0) { a += Math.PI / 2; [u0, u1, v0, v1] = [v0, v1, -u1, -u0]; }
  const c = Math.cos(a), s = Math.sin(a), cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
  return { cx: cu * c - cv * s, cz: cu * s + cv * c, L: u1 - u0, W: v1 - v0, a, u0, v0 };
}
export function planLots(city, street, { colliders = null } = {}) {
  const lots = [], cars = [], fences = new Shape(), torii = new Shape();
  const squares = colliders ? planSquares(city, street, colliders) : null;
  if (!street?.lots?.length) return { lots, cars: (squares?.cars || []).slice(), fences, torii };
  const bcount = (p) => {
    // how much of the lot the buildings cover, sampled
    if (!colliders) return 0;
    const box = tightBox(p), c = Math.cos(box.a), s = Math.sin(box.a);
    let n = 0, hit = 0;
    for (let i = 0.1; i < 1; i += 0.2)
      for (let j = 0.1; j < 1; j += 0.2) {
        const u = box.u0 + box.L * i, v = box.v0 + box.W * j, x = u * c - v * s, z = u * s + v * c;
        if (!inRing(x, z, p)) continue;
        n++;
        if (colliders.hitPoint(x, z, 0.5, 2)) hit++;
      }
    return n ? hit / n : 1;
  };
  for (const l of street.lots) {
    if (l.k === 'bikes') continue;
    const covered = bcount(l.p);
    if (covered > 0.6) continue; // a building has gone up on it since it was mapped
    const box = tightBox(l.p);
    lots.push({ k: l.k, p: l.p, box });
    const c = Math.cos(box.a), s = Math.sin(box.a);
    if (l.k === 'parking' && box.W >= 5 && box.L >= 5) {
      // bays 2.5 m wide and 5 m deep facing 6 m aisles, rows every 16 m across the lot; about two in three taken
      for (let v = box.v0 + 0.5; v + 5 <= box.v0 + box.W - 0.3; v += 16)
        for (const row of [0, 11]) {
          const vv = v + row;
          if (vv + 5 > box.v0 + box.W - 0.3) continue;
          for (let u = box.u0 + 0.6; u + 2.5 <= box.u0 + box.L - 0.4; u += 2.5) {
            const cu = u + 1.25, cv = vv + 2.5;
            const x = cu * c - cv * s, z = cu * s + cv * c;
            const corners = [[-1.1, -2.3], [1.1, -2.3], [1.1, 2.3], [-1.1, 2.3]].map(([du, dv]) => [(cu + du) * c - (cv + dv) * s, (cu + du) * s + (cv + dv) * c]);
            if (!corners.every(([px, pz]) => inRing(px, pz, l.p))) continue;
            if (colliders && corners.some(([px, pz]) => colliders.hitPoint(px, pz, 0.2, 1.6))) continue;
            const h = hash2(x, z, 11);
            if (h > 0.68) continue;
            // nose in (towards the row's back line), heading across the lot
            const dir = row === 0 ? -1 : 1;
            const hx = -s * dir, hz = c * dir;
            const r = hash2(x, z, 12), type = r < 0.55 ? 'sedan' : r < 0.85 ? 'suv' : 'van';
            cars.push({ x, y: 0, z, h: Math.atan2(hx, -hz) + (hash2(x, z, 13) - 0.5) * 0.06, type, tint: paintFor(type, hash2(x, z, 14)), dark: true });
          }
        }
    }
    if (l.k === 'site') {
      // white hoardings 3 m high round the site, with darker steel posts
      for (let i = 0; i < l.p.length; i += 2) {
        const j = (i + 2) % l.p.length, ax = l.p[i], az = l.p[i + 1], bx = l.p[j], bz = l.p[j + 1];
        const L = Math.hypot(bx - ax, bz - az);
        if (L < 1) continue;
        const mx = (ax + bx) / 2, mz = (az + bz) / 2;
        if (colliders && colliders.hitPoint(mx, mz, 0.5, 2.5)) continue;
        fences.quad([ax, 0, az], [bx, 0, bz], [bx, 3, bz], [ax, 3, az], [0.86, 0.87, 0.84]);
        fences.quad([bx, 0, bz], [ax, 0, az], [ax, 3, az], [bx, 3, bz], [0.8, 0.81, 0.78]);
        for (let t = 0; t <= L; t += 3.6) {
          const px = ax + (bx - ax) * (t / L), pz = az + (bz - az) * (t / L);
          fences.box(px - 0.05, 0, pz - 0.05, px + 0.05, 3.1, pz + 0.05, [0.45, 0.47, 0.5]);
        }
      }
    }
    if (l.k === 'shrine' && box.L > 12 && box.W > 8) {
      // a torii at the side of the shrine's ground nearest the box's long end (its approach), facing out
      const big = box.L > 60;
      const H = big ? 7.5 : 4.6, span = big ? 6 : 3.4, col = [0.8, 0.22, 0.1], black = [0.1, 0.09, 0.09];
      const u = box.u0 + 2.5, v = box.v0 + box.W / 2;
      const x = u * c - v * s, z = u * s + v * c;
      if (!colliders || !colliders.hit(x, z, 0.2, H, span / 2 + 0.5)) {
        const t = new Shape(), r = big ? 0.32 : 0.2;
        t.post(-span / 2, 0, 0, H, r, r * 0.9, col, 8);
        t.post(span / 2, 0, 0, H, r, r * 0.9, col, 8);
        t.box(-span / 2 - 0.25, H * 0.78, -r * 0.7, span / 2 + 0.25, H * 0.78 + r * 1.1, r * 0.7, col, ''); // nuki
        t.box(-span / 2 - 0.9, H, -r * 1.1, span / 2 + 0.9, H + r * 1.0, r * 1.1, col, ''); // shimaki
        t.box(-span / 2 - 1.2, H + r * 1.0, -r * 1.3, span / 2 + 1.2, H + r * 2.0, r * 1.3, black, ''); // kasagi
        t.box(-0.12, H * 0.78 + r * 1.1, -0.1, 0.12, H, 0.1, col, ''); // gakuzuka
        // facing along the box's long axis, outwards
        const m = new THREE.Matrix4().makeRotationY(-box.a + Math.PI / 2).setPosition(x, 0, z);
        torii.merge(t, m);
      }
    }
  }
  // the squares' taxis and buses (src/squares.js)
  for (const c of squares?.cars || []) cars.push(c);
  return { lots, cars, fences, torii };
}
function lotGeometry(lots) {
  const pos = [], la = [], lb = [], idx = [];
  let n = 0;
  for (const l of lots) {
    const tris = Earcut.triangulate(l.p, null, 2);
    const { box } = l, c = Math.cos(box.a), s = Math.sin(box.a);
    for (let i = 0; i < l.p.length; i += 2) {
      const x = l.p[i], z = l.p[i + 1];
      pos.push(x, 0, z);
      la.push(x * c + z * s - box.u0, -x * s + z * c - box.v0);
      lb.push(box.L, box.W, LOT[l.k], hash2(x, z));
    }
    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i], b = tris[i + 1], d = tris[i + 2];
      const cross = (l.p[2 * b] - l.p[2 * a]) * (l.p[2 * d + 1] - l.p[2 * a + 1]) - (l.p[2 * b + 1] - l.p[2 * a + 1]) * (l.p[2 * d] - l.p[2 * a]);
      if (cross > 0) idx.push(n + a, n + d, n + b);
      else idx.push(n + a, n + b, n + d);
    }
    n += l.p.length / 2;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aLot', new THREE.Float32BufferAttribute(la, 2));
  g.setAttribute('aLotB', new THREE.Float32BufferAttribute(lb, 4));
  g.setIndex(n > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  return g;
}
// u along the lot's long side, v across, from its corner; L, W its size; kind (LOT); seed
export const LOT_GLSL = /* glsl */ `
  float lcover(float d, float hw, float px) { return clamp(min(d + 0.5 * px, hw) - max(d - 0.5 * px, -hw), 0.0, px) / px; }
  vec3 lotGround(vec3 world, vec2 uv, vec4 info) {
    float kind = info.z, L = info.x, W = info.y;
    float pu = fwidth(uv.x) + 1e-4, pv = fwidth(uv.y) + 1e-4;
    vec3 col;
    if (kind < 0.5) {
      // asphalt car park, white bay lines: 2.5 m bays, 5 m deep, rows facing 6 m aisles (16 m repeat)
      col = vec3(0.3, 0.305, 0.31) * (0.9 + 0.2 * vnoise(world.xz * 0.3));
      float v = mod(uv.y - 0.5, 16.0);
      float inBay = step(v, 5.0) + step(11.0, v) * step(v, 16.0);
      float sep = lcover(abs(fract((uv.x - 0.6) / 2.5 + 0.5) - 0.5) * 2.5, 0.06, pu) * inBay;
      float ends = lcover(v - 0.0, 0.06, pv) + lcover(v - 16.0, 0.06, pv);
      float fade = clamp(1.5 - max(pu, pv) * 6.0, 0.0, 1.0);
      col = mix(col, vec3(0.8, 0.8, 0.76), clamp(max(sep, ends), 0.0, 1.0) * fade * step(0.5, uv.x) * step(uv.x, L - 0.4));
    } else if (kind < 1.5) {
      // a school ground: packed sand, and a white running track if there is room
      col = vec3(0.7, 0.6, 0.47) * (0.88 + 0.2 * fbm(world.xz * 0.06));
      if (L > 50.0 && W > 28.0) {
        vec2 c = uv - vec2(L, W) * 0.5;
        float r = min(W * 0.5 - 3.0, 22.0), hl = min(L * 0.5 - 3.0 - r, 40.0);
        vec2 q = vec2(max(abs(c.x) - hl, 0.0), c.y);
        float d = length(q);
        float lanes = 0.0;
        for (int i = 0; i < 4; i++) lanes = max(lanes, lcover(d - (r - float(i) * 1.2), 0.05, max(pu, pv)));
        col = mix(col, vec3(0.86, 0.85, 0.8), lanes * clamp(1.5 - max(pu, pv) * 5.0, 0.0, 1.0));
      }
    } else if (kind < 2.5) {
      // raked gravel of a shrine or temple, and a stone path up the middle of its long side
      col = vec3(0.7, 0.68, 0.63) * (0.92 + 0.12 * vnoise(world.xz * 3.0) * clamp(1.0 - pu * 20.0, 0.0, 1.0));
      float path = lcover(uv.y - W * 0.5, 1.3, pv);
      float flags = 1.0 - 0.25 * lcover(abs(fract(uv.x / 0.9 + 0.5) - 0.5) * 0.9, 0.02, pu) * clamp(1.5 - pu * 20.0, 0.0, 1.0);
      col = mix(col, vec3(0.6, 0.58, 0.55) * flags, path);
    } else if (kind < 3.5) {
      // a building site: trodden earth, gravel, puddle-dark patches
      col = vec3(0.52, 0.45, 0.36) * (0.8 + 0.35 * fbm(world.xz * 0.15));
    } else if (kind < 4.5) {
      col = vec3(0.56, 0.53, 0.47) * (0.85 + 0.25 * fbm(world.xz * 0.1));
    } else if (kind > 6.5) {
      // a station square of pale granite: 90 cm slabs, each its own shade, in fields framed by darker bands
      vec2 q = uv / 0.9, id = floor(q);
      float jt = max(lcover(abs(fract(q.x + 0.5) - 0.5) * 0.9, 0.006, pu), lcover(abs(fract(q.y + 0.5) - 0.5) * 0.9, 0.006, pv));
      float detail = clamp(1.4 - max(pu, pv) * 12.0, 0.0, 1.0);
      col = vec3(0.71, 0.7, 0.68) * (1.0 + detail * (0.07 * (hash21(id) - 0.5) - 0.16 * jt));
      float band = max(lcover(abs(fract(uv.x / 9.0 + 0.5) - 0.5) * 9.0, 0.3, pu), lcover(abs(fract(uv.y / 9.0 + 0.5) - 0.5) * 9.0, 0.3, pv));
      col = mix(col, vec3(0.6, 0.59, 0.57), band * 0.8);
      col *= 0.96 + 0.06 * vnoise(world.xz * 0.05);
    } else {
      // a running track, terracotta, white lanes along its length
      col = vec3(0.66, 0.33, 0.24) * (0.94 + 0.1 * vnoise(world.xz * 0.5));
      float lanes = lcover(abs(fract(uv.y / 1.22 + 0.5) - 0.5) * 1.22, 0.025, pv);
      col = mix(col, vec3(0.88), lanes * clamp(1.5 - pv * 10.0, 0.0, 1.0));
    }
    return col;
  }`;
function lotMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env },
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec2 aLot;
      attribute vec4 aLotB;
      varying vec2 vLot;
      varying vec4 vLotB;
      varying vec3 vWorld;
      void main() {
        vLot = aLot; vLotB = aLotB;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${SHADER_COMMON}
      ${LOT_GLSL}
      varying vec2 vLot;
      varying vec4 vLotB;
      varying vec3 vWorld;
      void main() {
        vec3 base = lotGround(vWorld, vLot, vLotB);
        vec3 col = base * lambert(vec3(0.0, 1.0, 0.0), vWorld);
        col = wetGround(col, vec3(0.0, 1.0, 0.0), vWorld, 0.5); // (rain, shaders.js; dry: unchanged)
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------- in the game
// plan: from planStreet (its paint); lots: from planLots. Returns the meshes and their stats.
export function addStreetGround(scene, city, plan, lots) {
  return whole(addStreetGroundSteps(scene, city, plan, lots));
}
// The same in steps (a generator: a pause between the layers), for a district built between frames (district.js).
export function* addStreetGroundSteps(scene, city, plan, lots) {
  const meshes = [];
  const add = (geo, material, order, name) => {
    if (!geo.index || !geo.index.count) return null;
    const m = new THREE.Mesh(geo, material);
    m.renderOrder = order;
    m.frustumCulled = false;
    m.name = name;
    scene.add(m);
    meshes.push(m);
    return m;
  };
  // lots lie on the ground, under the parks and everything else; pavements after the roads, before the
  // crossings; paint after the crossings
  add(lotGeometry(lots.lots), lotMaterial(), -49.5, 'Open lots');
  yield 'lots';
  const bands = planPavements(city);
  yield 'pavements';
  add(pavementGeometry(bands), pavementMaterial(), -44.5, 'Pavements');
  yield 'pavements';
  const paint = paintShape(plan.paint);
  yield 'paint';
  if (paint.n) add(paint.geometry(), paintMaterial(), -43.5, 'Road paint');
  yield 'paint';
  const solid = new Shape().merge(lots.fences).merge(lots.torii);
  if (solid.n) {
    const m = new THREE.Mesh(solid.geometry(), streetMaterial({ instanced: false, side: THREE.DoubleSide }));
    m.name = 'Hoardings and torii';
    m.layers.enable(1);
    scene.add(m);
    meshes.push(m);
  }
  const triangles = meshes.reduce((s, m) => s + m.geometry.index.count / 3, 0);
  return { meshes, bands, stats: { pavements: bands.length, paint: plan.paint.length, lots: lots.lots.length, lotCars: lots.cars.length, triangles, drawCalls: meshes.length } };
}

// ---------------------------------------------------------------- for Blender
// The flat layers as plain geometry with their pattern coordinates (see tools/export-blender.mjs), and
// the hoardings and torii as coloured solids.
export function bakeStreetGround(city, plan, lots) {
  const bands = planPavements(city);
  return {
    pavement: pavementGeometry(bands),
    lots: lotGeometry(lots.lots),
    paint: paintShape(plan.paint),
    solids: new Shape().merge(lots.fences).merge(lots.torii),
  };
}
