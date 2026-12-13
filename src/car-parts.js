// What makes a car hold up close: real wheels (the models come with their wheels moulded into the body,
// dark lumps that cannot roll or steer), a body with smooth shading, glass that is glass, lit lamp lenses
// and number plates. Everything here is done once per model at load (cars.js) and shared by the traffic's
// instanced drawing and by the single cars drawn one by one (car-rig.js).
//
// Model space as in cars.js: the car faces -z, sits on y = 0, and is centred on x and z.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { env, SHADER_COMMON } from './shaders.js';

// Wheel radius (m) and tyre width for each kind; heavy ones (truck, bus) have steel wheels and twin tyres
// on the back axle.
export const WHEELS = {
  sedan: { R: 0.33, W: 0.23, kind: 'car' },
  suv: { R: 0.36, W: 0.25, kind: 'car' },
  van: { R: 0.33, W: 0.22, kind: 'car' },
  truck: { R: 0.49, W: 0.26, kind: 'heavy', twin: true },
  bus: { R: 0.5, W: 0.27, kind: 'heavy', twin: true },
};

// ---------------------------------------------------------------- geometry, once per model
// Smooth shading across the facets of a generated model (its normals come flat, so a rounded tailgate
// shows as one dark slab), keeping edges sharper than `crease` degrees.
export function smoothNormals(geo, crease = 50) {
  const p = geo.attributes.position, n = p.count, tri = n / 3;
  const fn = new Float32Array(tri * 3), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < tri; t++) {
    a.fromBufferAttribute(p, 3 * t); b.fromBufferAttribute(p, 3 * t + 1); c.fromBufferAttribute(p, 3 * t + 2);
    b.sub(a); c.sub(a); b.cross(c);
    const l = b.length() || 1;
    fn[3 * t] = b.x / l; fn[3 * t + 1] = b.y / l; fn[3 * t + 2] = b.z / l;
  }
  const key = (i) => `${Math.round(p.getX(i) * 1000)},${Math.round(p.getY(i) * 1000)},${Math.round(p.getZ(i) * 1000)}`;
  const at = new Map();
  for (let i = 0; i < n; i++) {
    const k = key(i);
    let list = at.get(k);
    if (!list) at.set(k, (list = []));
    list.push(i);
  }
  const cos = Math.cos((crease * Math.PI) / 180), out = new Float32Array(n * 3);
  for (const list of at.values())
    for (const i of list) {
      const t = (i / 3) | 0, x0 = fn[3 * t], y0 = fn[3 * t + 1], z0 = fn[3 * t + 2];
      let x = 0, y = 0, z = 0;
      for (const j of list) {
        const u = (j / 3) | 0, ux = fn[3 * u], uy = fn[3 * u + 1], uz = fn[3 * u + 2];
        if (ux * x0 + uy * y0 + uz * z0 >= cos) { x += ux; y += uy; z += uz; }
      }
      const l = Math.hypot(x, y, z) || 1;
      out[3 * i] = x / l; out[3 * i + 1] = y / l; out[3 * i + 2] = z / l;
    }
  geo.setAttribute('normal', new THREE.BufferAttribute(out, 3));
  return geo;
}

// Where the moulded wheels are: the axles (the lowest vertices gather in a cluster under each), and how far
// out the tyres' faces stand. Then the moulded wheels cut out of the body (any triangle wholly inside a
// wheel's cylinder), and the number plates added. Returns { body, axles: [z...], track, R, W, kind, twin }.
export function prepareModel(geo, type) {
  const spec = WHEELS[type] || WHEELS.sedan, R = spec.R;
  const p = geo.attributes.position;
  const low = [];
  for (let i = 0; i < p.count; i++) if (p.getY(i) < 0.06) low.push(p.getZ(i));
  low.sort((x, y) => x - y);
  const axles = [];
  let run = [];
  for (const z of low) {
    if (run.length && z - run[run.length - 1] > 0.45) { axles.push(run.reduce((s, v) => s + v, 0) / run.length); run = []; }
    run.push(z);
  }
  if (run.length) axles.push(run.reduce((s, v) => s + v, 0) / run.length);
  // a small model's two axles are enough; a long one keeps what it has (a lorry's tandem, if modelled)
  while (axles.length < 2) axles.push(axles.length ? -axles[0] : -1.3);
  let out = 0;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i), z = p.getZ(i);
    if (axles.some((a) => (y - R) ** 2 + (z - a) ** 2 < (R * 0.8) ** 2)) out = Math.max(out, Math.abs(p.getX(i)));
  }
  const inner = out - (spec.twin ? 0.62 : 0.32), reach = (R + 0.04) ** 2;
  const inWheel = (i) => Math.abs(p.getX(i)) > inner && axles.some((a) => (p.getY(i) - R) ** 2 + (p.getZ(i) - a) ** 2 < reach);
  const keep = [];
  for (let t = 0; t < p.count; t += 3) if (!(inWheel(t) && inWheel(t + 1) && inWheel(t + 2))) keep.push(t);
  const body = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(geo.attributes)) {
    const size = attr.itemSize, src = attr.array, dst = new src.constructor(keep.length * 3 * size);
    keep.forEach((t, k) => dst.set(src.subarray(t * size, (t + 3) * size), k * 3 * size));
    body.setAttribute(name, new THREE.BufferAttribute(dst, size, attr.normalized));
  }
  addPlates(body, type);
  return { body, axles, track: out - spec.W / 2 - 0.01, R, W: spec.W, kind: spec.kind, twin: !!spec.twin };
}

// Japanese number plates, front and back: plain white rectangles (no lettering) where the bumpers are
// furthest out. aPlate = (1 on a plate, u, v across it) tells the body's shader what to draw.
function addPlates(geo, type) {
  geo.computeBoundingBox();
  const b = geo.boundingBox, heavy = type === 'truck' || type === 'bus';
  const w = heavy ? 0.22 : 0.165, h = heavy ? 0.11 : 0.083;
  const P = geo.attributes.position;
  // each plate sits on the body's surface at its height: the furthest-out point of the middle of the bumper
  const surface = (y, face) => {
    let z = face < 0 ? Infinity : -Infinity;
    for (let i = 0; i < P.count; i++)
      if (Math.abs(P.getX(i)) < 0.3 && Math.abs(P.getY(i) - y) < 0.09) z = face < 0 ? Math.min(z, P.getZ(i)) : Math.max(z, P.getZ(i));
    return Number.isFinite(z) ? z : face < 0 ? b.min.z : b.max.z;
  };
  const rearY = { sedan: 0.62, suv: 0.93, van: 0.7, truck: 0.66, bus: 0.72 }[type] ?? 0.62, frontY = heavy ? 0.62 : 0.44;
  const quads = [[surface(frontY, -1) - 0.012, frontY, -1], [surface(rearY, 1) + 0.012, rearY, 1]];
  const n = geo.attributes.position.count, extra = quads.length * 6;
  const grow = (attr, size) => {
    const a = new attr.array.constructor((n + extra) * size);
    a.set(attr.array);
    return a;
  };
  const pos = grow(geo.attributes.position, 3), nor = grow(geo.attributes.normal, 3), uv = grow(geo.attributes.uv, 2);
  const plate = new Float32Array((n + extra) * 3);
  let k = n;
  for (const [z, y, face] of quads) {
    const corners = [[-w, -h, 0, 0], [w, -h, 1, 0], [w, h, 1, 1], [-w, -h, 0, 0], [w, h, 1, 1], [-w, h, 0, 1]];
    if (face < 0) corners.reverse(); // facing forward (-z): wound the other way
    for (const [x, dy, u, v] of corners) {
      pos.set([x, y + dy, z], 3 * k);
      nor.set([0, 0, face], 3 * k);
      uv.set([0, 0], 2 * k);
      plate.set([1, u, v], 3 * k);
      k++;
    }
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('aPlate', new THREE.BufferAttribute(plate, 3));
}

// A wheel of radius 1 and width 1, axle along x, centred on the origin, the rim's face towards +x (a left
// wheel is the same mirrored). 'car': a five-spoke alloy; 'heavy': a steel disc with a hub and nuts.
// About 200 triangles, so hundreds of cars' wheels stay cheap.
export function wheelGeometry(kind) {
  const parts = [];
  const paint = (geo, rgb) => {
    geo = geo.index ? geo.toNonIndexed() : geo;
    for (const k of Object.keys(geo.attributes)) if (!['position', 'normal'].includes(k)) geo.deleteAttribute(k);
    const c = new Float32Array(geo.attributes.position.count * 3);
    for (let i = 0; i < c.length; i += 3) c.set(rgb, i);
    geo.setAttribute('aColor', new THREE.BufferAttribute(c, 3));
    return geo;
  };
  const S = 18, face = 0.5;
  const tyre = [0.055, 0.055, 0.06], wall = [0.075, 0.075, 0.08];
  parts.push(paint(new THREE.CylinderGeometry(1, 1, 1, S, 1, true).rotateZ(Math.PI / 2), tyre));
  // the tyre's walls, outer and inner, rounded a little at the shoulder
  for (const s of [-1, 1]) {
    parts.push(paint(new THREE.RingGeometry(0.62, 0.97, S).rotateY((s * Math.PI) / 2).translate(s * face, 0, 0), wall));
    parts.push(paint(new THREE.CylinderGeometry(0.97, 1, 0.06, S, 1, true).rotateZ(Math.PI / 2).translate(s * (face - 0.03), 0, 0), tyre));
  }
  const rimC = kind === 'heavy' ? [0.66, 0.67, 0.69] : [0.72, 0.73, 0.76], dark = [0.13, 0.13, 0.15];
  const f = face - 0.08;
  // the rim's well behind the spokes, then the lip
  parts.push(paint(new THREE.CircleGeometry(0.62, S).rotateY(Math.PI / 2).translate(f - 0.1, 0, 0), dark));
  parts.push(paint(new THREE.RingGeometry(0.56, 0.64, S).rotateY(Math.PI / 2).translate(f + 0.01, 0, 0), rimC));
  if (kind === 'heavy') {
    parts.push(paint(new THREE.RingGeometry(0.2, 0.56, S).rotateY(Math.PI / 2).translate(f - 0.04, 0, 0), rimC));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      parts.push(paint(new THREE.CircleGeometry(0.05, 5).rotateY(Math.PI / 2).translate(f - 0.03, Math.cos(a) * 0.3, Math.sin(a) * 0.3), dark));
    }
    parts.push(paint(new THREE.CylinderGeometry(0.2, 0.2, 0.12, 10).rotateZ(Math.PI / 2).translate(f - 0.02, 0, 0), [0.4, 0.4, 0.42]));
  } else {
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      // Split spokes with a polished lip and a darker centre cap.
      for (const side of [-1, 1]) {
        const spoke = new THREE.BoxGeometry(0.055, 0.5, 0.066).translate(f - 0.03, 0.34, 0);
        parts.push(paint(spoke.rotateX(a + side * 0.127), side > 0 ? rimC : [0.46, 0.5, 0.56]));
      }
    }
    parts.push(paint(new THREE.CircleGeometry(0.087, 10).rotateY(Math.PI / 2).translate(f + 0.024, 0, 0), dark));
    parts.push(paint(new THREE.CylinderGeometry(0.14, 0.14, 0.1, 10).rotateZ(Math.PI / 2).translate(f - 0.03, 0, 0), [0.55, 0.56, 0.6]));
  }
  return mergeGeometries(parts);
}

// ---------------------------------------------------------------- materials
// Instanced or not. aFade (per instance) dissolves a car in or out over a few metres with a screen-door
// pattern, so the switch between the near and the far look never pops: 0..1 is how much of the near look
// shows; the far look gets 2 + that value and shows exactly the pixels the near one does not.
const DITHER = /* glsl */ `
  float ditherN() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); }
  bool faded(float f) { float n = ditherN(); return f < 1.5 ? n >= f : n < f - 2.0; }
`;

// The body: texture times paint where the texture is painted white (not on glass, tyres, grille or lamps),
// lit like the rest of the city, with a made-up reflection (sky by day; at night the light of the street,
// as car-rig.js does it); glass dark and glossy; red lamp lenses that glow at night; white number plates.
export function carBodyMaterial(map) {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uMap: { value: map }, uOwn: { value: 0 }, uFade: { value: 1 } },
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      attribute vec3 aPlate;
      #ifdef USE_INSTANCING
        attribute float aFade;
      #endif
      uniform float uFade;
      varying vec3 vWorld, vNormal, vColor, vPlate, vLocal;
      varying vec2 vUv;
      varying float vFade;
      void main() {
        vec3 p = position;
        vec3 n = normal;
        vLocal = position;
        vFade = uFade;
        #ifdef USE_INSTANCING
          p = (instanceMatrix * vec4(p, 1.0)).xyz;
          n = mat3(instanceMatrix) * n;
          vFade = aFade;
        #endif
        vColor = vec3(1.0);
        #ifdef USE_INSTANCING_COLOR
          vColor = instanceColor;
        #endif
        vUv = uv;
        vPlate = aPlate;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        vNormal = normalize(mat3(modelMatrix) * n);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${SHADER_COMMON}
      ${DITHER}
      uniform sampler2D uMap;
      // (uZenith: SHADER_COMMON)
      uniform float uOwn;
      varying vec3 vWorld, vNormal, vColor, vPlate, vLocal;
      varying vec2 vUv;
      varying float vFade;
      void main() {
        if (faded(vFade)) discard;
        vec3 n = normalize(vNormal);
        vec3 toCam = cameraPosition - vWorld;
        float dist = length(toCam);
        vec3 v = toCam / dist;
        vec3 tex = texture2D(uMap, vUv).rgb;
        float lum = dot(tex, vec3(0.333));
        float sat = max(tex.r, max(tex.g, tex.b)) - min(tex.r, min(tex.g, tex.b));
        float paint = uOwn > 0.5 ? 0.0 : smoothstep(0.32, 0.58, lum) * (1.0 - smoothstep(0.12, 0.3, sat));
        float glass = (1.0 - smoothstep(0.07, 0.24, lum)) * smoothstep(0.35, 0.8, vLocal.y / 1.6 + 0.2);
        vec3 albedo = tex * mix(vec3(1.0), vColor, paint);
        albedo = mix(albedo, vec3(0.035, 0.04, 0.05), glass * 0.75);
        float plate = vPlate.x;
        if (plate > 0.5) {
          // a white plate with a thin dark-green rim
          vec2 q = abs(vPlate.yz - 0.5);
          albedo = max(q.x, q.y) > 0.44 ? vec3(0.12, 0.26, 0.16) : vec3(0.88, 0.89, 0.86);
        }
        vec3 col = albedo * lambert(n, vWorld);
        vec3 r = reflect(-v, n);
        float fres = 0.04 + 0.96 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
        vec3 skyC = mix(uFogCol, uZenith, smoothstep(-0.05, 0.6, r.y)) * (1.0 + 0.6 * (1.0 - uNight));
        vec3 street = vec3(0.0);
        if (uNight > 0.001) {
          vec2 at = vWorld.xz + r.xz * mix(4.0, 22.0, smoothstep(-0.4, 0.15, r.y));
          vec3 l = texture2D(uStreet, (at - uStreetBox.xy) * uStreetBox.zw).rgb;
          street = l / (1.0 + 0.5 * max(l.r, max(l.g, l.b))) * uNight * (1.0 - smoothstep(0.2, 0.7, r.y)) * 1.5 * smoothstep(-0.5, 0.2, n.y);
        }
        float shine = (paint * 0.5 + glass * 0.9 + 0.08) * (1.0 - plate);
        // The clear coat picks up a bright sky above a darker reflected street.
        float skyline = smoothstep(-0.09, 0.19, r.y);
        float horizon = 1.0 - smoothstep(0.0, 0.34, abs(r.y - 0.17));
        skyC *= mix(0.32, 1.0, skyline);
        col += (skyC * mix(1.0, 0.36, uNight) + street) * (fres + 0.11 * glass + 0.065 * paint) * shine;
        col += vec3(0.15, 0.19, 0.23) * horizon * shine * (1.0 - 0.74 * uNight);
        float spec = pow(max(dot(reflect(-uSunDir, n), v), 0.0), 80.0);
        col += uSunCol * spec * (paint + glass) * 0.8 * (1.0 - uNight) * (1.0 - plate);
        // the lamp lenses keep their colour by day, and the red ones glow at night
        float red = smoothstep(0.08, 0.25, tex.r - max(tex.g, tex.b)) * (1.0 - plate);
        col += vec3(1.0, 0.08, 0.04) * red * (0.08 + 0.9 * uNight);
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
      }`,
  });
}

// The wheels: vertex colours, lit, dissolving with their car. Double-sided, as left wheels are mirrored.
export function wheelMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uFade: { value: 1 } },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      #ifdef USE_INSTANCING
        attribute float aFade;
      #endif
      uniform float uFade;
      varying vec3 vWorld, vNormal, vColor;
      varying float vFade;
      void main() {
        vec3 p = position, n = normal;
        vFade = uFade;
        #ifdef USE_INSTANCING
          p = (instanceMatrix * vec4(p, 1.0)).xyz;
          n = mat3(instanceMatrix) * n;
          vFade = aFade;
        #endif
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        vNormal = mat3(modelMatrix) * n;
        vColor = aColor;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${SHADER_COMMON}
      ${DITHER}
      varying vec3 vWorld, vNormal, vColor;
      varying float vFade;
      void main() {
        if (faded(vFade)) discard;
        vec3 n = normalize(vNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 v = normalize(cameraPosition - vWorld);
        vec3 col = vColor * lambert(n, vWorld);
        float metal = smoothstep(0.3, 0.5, vColor.r);
        col += uSunCol * pow(max(dot(reflect(-uSunDir, n), v), 0.0), 30.0) * metal * 0.6 * (1.0 - uNight);
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------- per frame
// Where each of a car's wheels is, as matrices in the car's frame: (x, R, axle) turned by the steer (front
// axle), rolled by spin, sized R and W, mirrored on the left. Twin tyres on the back of a heavy vehicle.
const tw = new THREE.Matrix4(), tr = new THREE.Matrix4(), ts = new THREE.Matrix4();
export function wheelMatrices(info, steer, spin, out) {
  let k = 0;
  info.axles.forEach((z, i) => {
    const front = i === 0, twin = info.twin && !front;
    for (const side of [-1, 1])
      for (const inner of twin ? [0, 1] : [0]) {
        const m = out[k] || (out[k] = new THREE.Matrix4());
        const x = side * (info.track - inner * (info.W + 0.03));
        m.makeTranslation(x, info.R, z);
        if (front && steer) m.multiply(tr.makeRotationY(-steer));
        m.multiply(tw.makeRotationX(-spin));
        m.multiply(ts.makeScale(side * info.W, info.R, info.R));
        k++;
      }
  });
  return k;
}

// Keeps a car's wheels turning: spin from the distance it has moved along its nose, steer from how its
// heading changes over that distance (smoothed). Parked cars: a seeded, mostly straight front wheel.
const wrap = (a) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
export function rollWheels(c, R) {
  if (c._wx === undefined) {
    c._wx = c.x; c._wz = c.z; c._wh = c.h; c._spin = 0;
    // parked: about one in four has its wheels turned a little, the way it was left
    const r = Math.abs(Math.sin(c.x * 12.9898 + c.z * 78.233) * 43758.5453) % 1;
    c._steer = c.de || r >= 0.25 ? 0 : (r * 4 - 0.5) * 0.6; // (moving traffic starts straight)
    return;
  }
  const dx = c.x - c._wx, dz = c.z - c._wz, ds = dx * Math.sin(c.h) - dz * Math.cos(c.h);
  if (Math.abs(ds) > 1e-4) {
    c._spin = (c._spin + ds / R) % (Math.PI * 2);
    const want = Math.max(-0.55, Math.min(0.55, Math.atan((2.7 * wrap(c.h - c._wh)) / Math.max(Math.abs(ds), 0.02)) * Math.sign(ds)));
    c._steer += (want - c._steer) * Math.min(1, Math.abs(ds) * 0.6);
  }
  c._wx = c.x; c._wz = c.z; c._wh = c.h;
}
