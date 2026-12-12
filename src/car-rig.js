// The one car seen up close: the player's (or the film's scripted car). It is drawn on its own, not as an
// instance among the traffic, so that it can move like a car: wheels that roll and steer, a body that leans
// and dips on its springs, brake lights, reversing lights, head- and tail-lamps that light the road at night,
// and paint that picks up the colours of the street (a cheap stand-in for reflections).
//
// The body is the traffic's own model (cars.js) with its moulded wheels cut out; the wheels are drawn here.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { env, SHADER_COMMON, flatMaterial } from './shaders.js';
import { CAR_TYPES, contactShadowMaterial, contactShadowGeometry } from './cars.js';
import { wheelGeometry as wheelGeometryUnit, wheelMaterial as wheelMaterialParts, wheelMatrices } from './car-parts.js';

// ---------------------------------------------------------------- materials
// The paint: the model's texture times the car's colour, lit like everything else, plus a reflection made
// up from what is around: the sky above (by day), and at night the light of the street lamps, signs and
// screens (the same light map the streets are lit from, looked up a few metres off along the reflected ray).
function paintMaterial(map) {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uMap: { value: map }, uTint: { value: new THREE.Color(1, 1, 1) }, uBack: { value: 2 }, uLamps: { value: new THREE.Vector2() } },
    vertexShader: /* glsl */ `
      attribute vec3 aPlate;
      varying vec3 vWorld, vNormal, vLocal, vPlate;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vPlate = aPlate;
        vLocal = position;
        vNormal = normalize(mat3(modelMatrix) * normal);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${SHADER_COMMON}
      uniform sampler2D uMap;
      uniform vec3 uTint; // (uZenith: SHADER_COMMON)
      uniform float uBack; // where the tail is (model z)
      uniform vec2 uLamps; // x: lamps on, y: braking
      varying vec3 vWorld, vNormal, vLocal, vPlate;
      varying vec2 vUv;
      void main() {
        vec3 n = normalize(vNormal);
        vec3 toCam = cameraPosition - vWorld;
        float dist = length(toCam);
        vec3 v = toCam / dist;
        vec3 tex = texture2D(uMap, vUv).rgb;
        // the texture is painted white where the paint goes; dark where glass, tyres and grilles are
        float lum = dot(tex, vec3(0.333));
        float sat = max(tex.r, max(tex.g, tex.b)) - min(tex.r, min(tex.g, tex.b));
        float paint = smoothstep(0.35, 0.6, lum) * (1.0 - smoothstep(0.12, 0.3, sat));
        float glass = 1.0 - smoothstep(0.08, 0.3, lum);
        vec3 albedo = tex * mix(vec3(1.0), uTint, paint);
        if (vPlate.x > 0.5) {
          // a number plate (car-parts.js): white, a thin dark-green rim
          vec2 q = abs(vPlate.yz - 0.5);
          albedo = max(q.x, q.y) > 0.44 ? vec3(0.12, 0.26, 0.16) : vec3(0.88, 0.89, 0.86);
          paint = 0.0; glass = 0.0;
        }
        vec3 col = albedo * lambert(n, vWorld);
        // what the surface mirrors
        vec3 r = reflect(-v, n);
        float fres = 0.04 + 0.96 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
        vec3 skyC = mix(uFogCol, uZenith, smoothstep(-0.05, 0.6, r.y)) * (1.0 + 0.6 * (1.0 - uNight));
        vec3 street = vec3(0.0);
        if (uNight > 0.001) {
          // the light on the road and the walls around: near along the ray for low reflections, further for level ones
          vec2 at = vWorld.xz + r.xz * mix(4.0, 22.0, smoothstep(-0.4, 0.15, r.y));
          vec3 l = texture2D(uStreet, (at - uStreetBox.xy) * uStreetBox.zw).rgb;
          street = l / (1.0 + 0.5 * max(l.r, max(l.g, l.b))) * uNight * (1.0 - smoothstep(0.2, 0.7, r.y)) * 1.6 * smoothstep(-0.5, 0.2, n.y);
        }
        vec3 mirror = skyC * mix(1.0, 0.25, uNight) + street;
        float shine = paint * 0.55 + glass * 0.9 + 0.1;
        col += mirror * fres * shine;
        // a crisp highlight of the sun by day
        float spec = pow(max(dot(reflect(-uSunDir, n), v), 0.0), 90.0);
        col += uSunCol * spec * (paint + glass) * 0.9 * (1.0 - uNight);
        // the tail lamps are painted red in the texture: they light up, brighter when braking
        float red = smoothstep(0.08, 0.25, tex.r - max(tex.g, tex.b)) * smoothstep(uBack - 0.7, uBack - 0.25, vLocal.z);
        col += vec3(1.0, 0.07, 0.03) * red * (uLamps.x * uNight * 1.3 + uLamps.y * 2.6);
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
      }`,
  });
}

// The lamps themselves: soft glows, facing out of the nose (white) and the tail (red; brighter when
// braking; white for reversing), drawn as points whose size is in metres (the street lamps' way, shaders.js).
// A glow reads as a lamp from any side, which a flat quad on a curved body does not.
function glowMaterial(scale) {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uScale: scale || { value: 600 }, uLamp: { value: new THREE.Vector3(1, 0, 0) } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uScale, uFogDensity, uNight;
      uniform vec3 uLamp; // on, braking, reversing
      attribute vec3 aColor;
      attribute vec4 aKind; // facing (x, z in the car), kind (0 head, 1 tail, 2 reverse), size (m)
      varying vec3 vColor;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vec4 mv = viewMatrix * wp;
        gl_Position = projectionMatrix * mv;
        float d = max(-mv.z, 0.1);
        vec3 face = normalize(mat3(modelMatrix) * vec3(aKind.x, 0.0, aKind.y));
        float toward = dot(normalize(cameraPosition - wp.xyz), face);
        float k = aKind.z, lit;
        if (k < 0.5) lit = uLamp.x * (0.15 + 0.85 * uNight);
        else if (k < 1.5) lit = uLamp.x * uNight * 0.55 + uLamp.y * (0.5 + 0.6 * uNight);
        else lit = uLamp.z;
        lit *= smoothstep(-0.1, 0.5, toward);
        float f = d * uFogDensity;
        vColor = aColor * lit * exp(-f * f);
        gl_PointSize = lit > 0.001 ? clamp(aKind.w * uScale / d, 1.5, 90.0) : 0.0;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        float a = exp(-r * r * 5.0) + 0.6 * smoothstep(0.32, 0.0, r);
        gl_FragColor = vec4(vColor * a, 1.0);
      }`,
  });
}

// The headlamps' light on the road ahead, and a red glow behind when braking: one quad lying on the ground,
// shaded as two beams from the lamps (a cone, falling off with distance), added to the picture at night.
function poolMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uOn: { value: 1 }, uBrake: { value: 0 }, uHalf: { value: 1 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -6,
    vertexShader: /* glsl */ `
      varying vec2 vLocal;
      varying float vDist;
      void main() {
        vLocal = position.xz;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vDist = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${SHADER_COMMON}
      uniform float uOn, uBrake, uHalf; // uHalf: half the car's length (the lamps' distance from the centre)
      varying vec2 vLocal;
      varying float vDist;
      float beam(vec2 p, vec2 lamp) {
        vec2 d = p - lamp;
        float ahead = -d.y;
        if (ahead <= 0.0) return 0.0;
        float ang = abs(atan(d.x, ahead));
        float cone = 1.0 - smoothstep(0.12, 0.42, ang);
        float fall = 1.0 / (1.0 + pow(ahead / 16.0, 2.0));
        float near = smoothstep(0.6, 4.0, ahead);
        return cone * fall * near;
      }
      void main() {
        float l = beam(vLocal, vec2(-0.62, -uHalf)) + beam(vLocal, vec2(0.62, -uHalf));
        vec3 col = vec3(1.0, 0.9, 0.74) * l * 0.17 * uOn;
        // braking: the tail lamps redden the road just behind
        vec2 b = vLocal - vec2(0.0, uHalf + 0.8);
        float red = exp(-dot(b * vec2(0.55, 0.9), b * vec2(0.55, 0.9))) * (0.12 * uOn + 0.3 * uBrake);
        col += vec3(1.0, 0.06, 0.03) * red;
        float f = vDist * uFogDensity;
        gl_FragColor = vec4(col * uNight * exp(-f * f), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------- geometry
// A wheel with its axle along x, centred on the origin: a tyre (tread and both walls), and a five-spoke rim
// on both faces (left and right wheels then need no mirroring).
function wheelGeometry(R, W) {
  const parts = [];
  const paint = (geo, rgb) => {
    const n = geo.attributes.position.count, c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.set(rgb, i * 3);
    geo.setAttribute('aColor', new THREE.BufferAttribute(c, 3));
    for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'aColor'].includes(k)) geo.deleteAttribute(k);
    return geo.index ? geo.toNonIndexed() : geo;
  };
  const tyre = new THREE.CylinderGeometry(R, R, W, 28, 1, true).rotateZ(Math.PI / 2);
  parts.push(paint(tyre, [0.07, 0.07, 0.08]));
  for (const s of [-1, 1]) {
    // the tyre's wall, then the rim, set back a little from it
    const wall = new THREE.RingGeometry(R * 0.66, R, 28).rotateY((s * Math.PI) / 2).translate((s * W) / 2, 0, 0);
    parts.push(paint(wall, [0.09, 0.09, 0.1]));
    const face = s * (W / 2 - 0.025);
    const dish = new THREE.CircleGeometry(R * 0.66, 24).rotateY((s * Math.PI) / 2).translate(face - s * 0.03, 0, 0);
    parts.push(paint(dish, [0.2, 0.21, 0.23]));
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const spoke = new THREE.BoxGeometry(0.035, R * 0.56, 0.07).translate(face, R * 0.33, 0).rotateX(a);
      parts.push(paint(spoke, [0.78, 0.79, 0.82]));
    }
    const hub = new THREE.CylinderGeometry(R * 0.16, R * 0.16, 0.05, 12).rotateZ(Math.PI / 2).translate(face, 0, 0);
    parts.push(paint(hub, [0.62, 0.63, 0.66]));
    // the rim's lip
    const lip = new THREE.RingGeometry(R * 0.6, R * 0.67, 28).rotateY((s * Math.PI) / 2).translate(face + s * 0.005, 0, 0);
    parts.push(paint(lip, [0.7, 0.71, 0.74]));
  }
  return mergeGeometries(parts);
}

// Cut the moulded wheels out of a model (they cannot turn), and say where they were.
function splitWheels(geo, R) {
  const p = geo.attributes.position;
  // the axles: the lowest vertices gather under the tyres, ahead of and behind the middle
  let fz = 0, fn = 0, rz = 0, rn = 0;
  for (let i = 0; i < p.count; i++) {
    if (p.getY(i) > 0.06) continue;
    const z = p.getZ(i);
    if (z < 0) { fz += z; fn++; } else { rz += z; rn++; }
  }
  const axles = [fn ? fz / fn : -1.3, rn ? rz / rn : 1.3];
  // how far out the tyres' faces are
  let out = 0;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i), z = p.getZ(i);
    if (axles.some((a) => (y - R) ** 2 + (z - a) ** 2 < (R * 0.8) ** 2)) out = Math.max(out, Math.abs(p.getX(i)));
  }
  const inner = out - 0.3, reach = (R + 0.035) ** 2;
  const inWheel = (i) => Math.abs(p.getX(i)) > inner && axles.some((a) => (p.getY(i) - R) ** 2 + (p.getZ(i) - a) ** 2 < reach);
  const keep = [];
  for (let t = 0; t < p.count; t += 3) if (!(inWheel(t) && inWheel(t + 1) && inWheel(t + 2))) keep.push(t);
  const body = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(geo.attributes)) {
    const size = attr.itemSize, src = attr.array, dst = new src.constructor(keep.length * 3 * size);
    keep.forEach((t, k) => dst.set(src.subarray(t * size, (t + 3) * size), k * 3 * size));
    body.setAttribute(name, new THREE.BufferAttribute(dst, size, attr.normalized));
  }
  return { body, axles, track: out - 0.13, width: 0.26 };
}

// The lamps' glows for a car of the given bounding box (front at min z).
function glowGeometry(box) {
  const pos = [], col = [], kind = [];
  const W = box.max.x - box.min.x, H = box.max.y;
  const hy = Math.min(0.72, H * 0.45), ty = Math.min(0.95, H * 0.55);
  for (const s of [-1, 1]) {
    pos.push(s * W * 0.34, hy, box.min.z + 0.12); col.push(1.6, 1.5, 1.3); kind.push(0, -1, 0, 0.55);
    pos.push(s * W * 0.37, ty, box.max.z - 0.06); col.push(1.5, 0.08, 0.03); kind.push(0, 1, 1, 0.42);
    pos.push(s * W * 0.25, ty - 0.1, box.max.z - 0.04); col.push(1.1, 1.1, 1.05); kind.push(0, 1, 2, 0.3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(col), 3));
  geo.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(kind), 4));
  return geo;
}

// ---------------------------------------------------------------- the rig
export class CarRig {
  // cars: the Cars (cars.js), for its models. glowScale: the street lamps' uScale uniform (pixels per metre
  // at a metre's distance), which main.js keeps up to date with the picture's size and lens
  constructor(scene, cars, glowScale = null) {
    this.glowScale = glowScale;
    this.scene = scene;
    this.cars = cars;
    this.kinds = {};
    this.root = new THREE.Group();
    this.root.visible = false;
    scene.add(this.root);
    this.wheelMaterial = wheelMaterialParts();
    this.current = null;
  }

  _build(type) {
    const model = this.cars.models[type];
    const R = type === 'suv' ? 0.36 : type === 'truck' || type === 'bus' ? 0.5 : 0.33;
    const hasModel = !!model.hiMaterial;
    const geo = model.hi;
    geo.computeBoundingBox();
    const box = geo.boundingBox.clone();
    const kind = { type, chassis: new THREE.Group(), body: new THREE.Group(), wheels: [] };
    let paint;
    if (hasModel && model.wheels) {
      // the body and wheels the traffic's near look uses (car-parts.js: wheels cut out once per model)
      paint = paintMaterial(model.hiMaterial.uniforms.uMap.value);
      kind.body.add(new THREE.Mesh(model.near, paint));
      kind.info = model.wheels;
      const wg = (this.wheelGeos ||= {})[model.wheels.kind] ||= wheelGeometryUnit(model.wheels.kind);
      const n = wheelMatrices(model.wheels, 0, 0, []);
      for (let k = 0; k < n; k++) {
        const w = new THREE.Mesh(wg, this.wheelMaterial);
        w.matrixAutoUpdate = false;
        kind.chassis.add(w);
        kind.wheels.push(w);
      }
    } else if (hasModel) {
      const { body, axles, track, width } = splitWheels(geo, R);
      paint = paintMaterial(model.hiMaterial.uniforms.uMap.value);
      kind.body.add(new THREE.Mesh(body, paint));
      const wg = wheelGeometry(R, width);
      for (const [i, z] of axles.entries())
        for (const s of [-1, 1]) {
          const w = new THREE.Mesh(wg, this.wheelMaterial);
          w.position.set(s * track, R, z);
          w.rotation.order = 'YXZ';
          w.userData.front = i === 0;
          kind.chassis.add(w);
          kind.wheels.push(w);
        }
    } else {
      // no real model: the stand-in shape, wheels and all
      kind.body.add(new THREE.Mesh(model.hi, model.material));
    }
    kind.paint = paint;
    if (paint) paint.uniforms.uBack.value = box.max.z;
    kind.lamps = new THREE.Points(glowGeometry(box), glowMaterial(this.glowScale));
    kind.lamps.frustumCulled = false;
    kind.lamps.renderOrder = 3;
    kind.body.add(kind.lamps);
    const half = (box.max.z - box.min.z) / 2;
    const poolGeo = new THREE.PlaneGeometry(16, 2 * half + 34).rotateX(-Math.PI / 2).translate(0, 0.05, -13);
    kind.pool = new THREE.Mesh(poolGeo, poolMaterial());
    kind.pool.material.uniforms.uHalf.value = half;
    kind.pool.frustumCulled = false;
    kind.pool.renderOrder = 2;
    kind.chassis.add(kind.pool);
    const t = CAR_TYPES[type];
    kind.shade = new THREE.Mesh(contactShadowGeometry().scale(t.w + 0.5, 1, t.len + 0.7), contactShadowMaterial());
    kind.shade.renderOrder = 1;
    kind.chassis.add(kind.shade);
    kind.chassis.add(kind.body);
    kind.chassis.visible = false;
    this.root.add(kind.chassis);
    return kind;
  }

  // car: what to draw (a Vehicle, or the same fields: type, tint, x, y, z, h, pitch, steer, spin, body,
  // braking, handbrake, gear, dark), or null to draw nothing.
  update(car) {
    if (!car) {
      this.root.visible = false;
      return;
    }
    const kind = (this.kinds[car.type] ||= this._build(car.type));
    if (this.current && this.current !== kind) this.current.chassis.visible = false;
    this.current = kind;
    this.root.visible = kind.chassis.visible = true;
    const ch = kind.chassis, b = car.body || { roll: 0, pitch: 0, lift: 0 };
    ch.position.set(car.x, car.y || 0, car.z);
    ch.rotation.set(car.pitch || 0, -car.h, 0, 'YXZ');
    kind.body.position.y = b.lift;
    kind.body.rotation.set(b.pitch, 0, -b.roll, 'YXZ');
    if (kind.info) {
      const ms = this._wm || (this._wm = []);
      wheelMatrices(kind.info, car.steer || 0, ((car.spin || 0) * (car.wheel || kind.info.R)) / kind.info.R, ms);
      kind.wheels.forEach((w, k) => w.matrix.copy(ms[k]));
    } else for (const w of kind.wheels) {
      w.rotation.y = w.userData.front ? -(car.steer || 0) : 0;
      w.rotation.x = -(car.spin || 0);
    }
    if (kind.paint) kind.paint.uniforms.uTint.value.setRGB(...car.tint);
    else kind.body.children[0].material = this.cars.material;
    const on = car.dark ? 0 : 1, brake = car.braking || car.handbrake ? 1 : 0;
    kind.lamps.material.uniforms.uLamp.value.set(on, brake, car.gear < 0 ? 1 : 0);
    if (kind.paint) kind.paint.uniforms.uLamps.value.set(on, brake);
    const pool = kind.pool.material.uniforms;
    pool.uOn.value = on;
    pool.uBrake.value = brake;
  }
}
