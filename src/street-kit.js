// Small shared pieces for what stands in the streets (street-furniture.js, street-ground.js, trains.js):
// a builder for low-poly shapes with a colour, an atlas picture and a light per vertex; the material
// that draws them, instanced or not; and a list of instances that shows only those near the camera.
//
// Per vertex: aColor (paint, 0..1), aUv (a place in public/street/atlas.png, or x < 0 for none),
// aGlow (rgb light it gives off, a = how much of it shows by day: 0 night only .. 1 always),
// aLamp (signal lamps: -1 none; 0 green, 1 amber, 2 red of a vehicle signal; 3 red, 4 green of a
// pedestrian signal; 5 a train's window, lit at night; 7 none, and not tinted).
// Per instance (InstancedMesh only): the matrix, aTint (multiplies aColor where aLamp is -1), aPhase (the signal's state:
// 0 green, 1 amber, 2 red) and aUvOff (moves the picture within the atlas: one machine front or board).

import * as THREE from 'three';
import { atlasUrl } from './perf.js';
import { env, SHADER_COMMON } from './shaders.js';

export const ATLAS = { url: '/street/atlas.png', w: 1024, h: 2560 };
// a rectangle of the atlas in pixels -> [u0, v0, u1, v1] (v up: the image is loaded flipped)
export const atlasRect = (x0, y0, x1, y1) => [(x0 + 0.5) / ATLAS.w, 1 - (y1 - 0.5) / ATLAS.h, (x1 - 0.5) / ATLAS.w, 1 - (y0 + 0.5) / ATLAS.h];
export const RECTS = {
  vending: (k) => atlasRect(k * 256, 0, k * 256 + 256, 468),
  sign: (k) => atlasRect(k * 128, 480, k * 128 + 128, 608),
  board: (k) => atlasRect((k % 2) * 512, 608 + Math.floor(k / 2) * 176, (k % 2) * 512 + 512, 608 + Math.floor(k / 2) * 176 + 176),
  paint: (k) => atlasRect(k * 256, 2048, k * 256 + 256, 2560),
};
export const SIGN = { stop: 0, limit40: 1, limit30: 2, noEntry: 3, bus: 4, parking: 5, oneWay: 6, noParking: 7 };
export const PAINT = { stop: 0, forty: 1, diamond: 2, bike: 3 };

// ---------------------------------------------------------------- shapes
export class Shape {
  constructor() {
    this.pos = []; this.nor = []; this.col = []; this.uv = []; this.glow = []; this.lamp = []; this.idx = [];
    this.n = 0;
  }
  vert(x, y, z, nx, ny, nz, c, uv = null, glow = null, lamp = -1) {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.col.push(c[0], c[1], c[2]);
    this.uv.push(uv ? uv[0] : -1, uv ? uv[1] : -1);
    this.glow.push(...(glow || [0, 0, 0, 0]));
    this.lamp.push(lamp);
    return this.n++;
  }
  // a flat quad a-b-c-d (counter-clockwise seen from the front), with optional uv rect [u0, v0, u1, v1]
  // laid a=(u0,v0) b=(u1,v0) c=(u1,v1) d=(u0,v1)
  quad(a, b, c, d, col, rect = null, glow = null, lamp = -1) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const uv = rect ? [[rect[0], rect[1]], [rect[2], rect[1]], [rect[2], rect[3]], [rect[0], rect[3]]] : [null, null, null, null];
    const i = this.n;
    [a, b, c, d].forEach((p, k) => this.vert(p[0], p[1], p[2], nx, ny, nz, col, uv[k], glow, lamp));
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  // an axis-aligned box; skip: faces to leave out ('-y' bottom, ...)
  box(x0, y0, z0, x1, y1, z1, col, skip = '-y') {
    const f = (name, a, b, c, d) => { if (!skip.includes(name)) this.quad(a, b, c, d, col); };
    f('+y', [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
    f('-y', [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
    f('+z', [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
    f('-z', [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
    f('+x', [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
    f('-x', [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
  }
  // an upright prism (sides only, plus a top), radius r0 at y0 tapering to r1 at y1
  post(x, z, y0, y1, r0, r1, col, sides = 6, top = true) {
    const i0 = this.n;
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      this.vert(x + c * r0, y0, z + s * r0, c, 0, s, col);
      this.vert(x + c * r1, y1, z + s * r1, c, 0, s, col);
    }
    for (let k = 0; k < sides; k++) {
      const a = i0 + 2 * k;
      this.idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
    if (top) {
      const c0 = this.vert(x, y1, z, 0, 1, 0, col);
      for (let k = 0; k < sides; k++) {
        const a = (k / sides) * Math.PI * 2, b = ((k + 1) / sides) * Math.PI * 2;
        const p = this.vert(x + Math.cos(a) * r1, y1, z + Math.sin(a) * r1, 0, 1, 0, col);
        const q = this.vert(x + Math.cos(b) * r1, y1, z + Math.sin(b) * r1, 0, 1, 0, col);
        this.idx.push(c0, q, p);
      }
    }
  }
  // a lying cylinder along x from x0 to x1 at (y, z)
  rod(x0, x1, y, z, r, col, sides = 6) {
    const i0 = this.n;
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      this.vert(x0, y + c * r, z + s * r, 0, c, s, col);
      this.vert(x1, y + c * r, z + s * r, 0, c, s, col);
    }
    for (let k = 0; k < sides; k++) {
      const a = i0 + 2 * k;
      this.idx.push(a, a + 3, a + 1, a, a + 2, a + 3);
    }
  }
  // a flat disc facing +z at z, centre (x, y)
  disc(x, y, z, r, col, sides = 10, glow = null, lamp = -1, facing = 1) {
    const c0 = this.vert(x, y, z, 0, 0, facing, col, null, glow, lamp);
    for (let k = 0; k < sides; k++) this.vert(x + Math.cos((k / sides) * Math.PI * 2) * r, y + Math.sin((k / sides) * Math.PI * 2) * r, z, 0, 0, facing, col, null, glow, lamp);
    for (let k = 0; k < sides; k++) facing > 0 ? this.idx.push(c0, c0 + 1 + k, c0 + 1 + ((k + 1) % sides)) : this.idx.push(c0, c0 + 1 + ((k + 1) % sides), c0 + 1 + k);
  }
  merge(o, m = null) {
    const base = this.n, v = new THREE.Vector3(), nm = m ? new THREE.Matrix3().getNormalMatrix(m) : null;
    for (let i = 0; i < o.n; i++) {
      v.set(o.pos[3 * i], o.pos[3 * i + 1], o.pos[3 * i + 2]);
      if (m) v.applyMatrix4(m);
      this.pos.push(v.x, v.y, v.z);
      v.set(o.nor[3 * i], o.nor[3 * i + 1], o.nor[3 * i + 2]);
      if (m) v.applyMatrix3(nm).normalize();
      this.nor.push(v.x, v.y, v.z);
    }
    for (const v of o.col) this.col.push(v);
    for (const v of o.uv) this.uv.push(v);
    for (const v of o.glow) this.glow.push(v);
    for (const v of o.lamp) this.lamp.push(v);
    for (const i of o.idx) this.idx.push(base + i);
    this.n += o.n;
    return this;
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aColor', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aUv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aGlow', new THREE.Float32BufferAttribute(this.glow, 4));
    g.setAttribute('aLamp', new THREE.Float32BufferAttribute(this.lamp, 1));
    g.setIndex(this.n > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    return g;
  }
  get triangles() { return this.idx.length / 3; }
}

// ---------------------------------------------------------------- the material
let atlasTexture = null;
export function streetAtlas() {
  if (!atlasTexture && typeof document !== 'undefined') {
    atlasTexture = new THREE.TextureLoader().load(atlasUrl(ATLAS.url));
    atlasTexture.userData.shared = true; // (one copy for every district: src/district.js never frees it)
    atlasTexture.anisotropy = 8;
    atlasTexture.colorSpace = THREE.NoColorSpace;
  }
  return atlasTexture;
}
// the colours a lit signal lamp gives off (linear-ish display values, bright enough to bloom at night)
const LAMP_GLSL = /* glsl */ `
  vec3 lampColour(float lamp) {
    if (lamp < 0.5) return vec3(0.15, 1.0, 0.75);   // green (Japanese 'blue-green')
    if (lamp < 1.5) return vec3(1.0, 0.62, 0.08);   // amber
    if (lamp < 2.5) return vec3(1.0, 0.1, 0.06);    // red
    if (lamp < 3.5) return vec3(1.0, 0.16, 0.1);    // pedestrian red
    if (lamp < 4.5) return vec3(0.2, 1.0, 0.7);     // pedestrian green
    return vec3(0.92, 0.96, 1.0);                   // a train's window (white tube light)
  }
  float lampOn(float lamp, float phase) {
    if (lamp < 2.5) return 1.0 - step(0.5, abs(lamp - phase));
    if (lamp < 3.5) return step(1.5, phase);   // a pedestrian signal's phase: 0 walk, 2 wait
    if (lamp < 4.5) return 1.0 - step(0.5, phase);
    return uNight;
  }`;
export function streetMaterial({ instanced = true, textured = false, side = THREE.FrontSide, alphaTest = 0 } = {}) {
  return new THREE.ShaderMaterial({
    defines: { ...(textured ? { TEXTURED: 1 } : {}), ...(instanced ? { STREET_INSTANCED: 1 } : {}) },
    uniforms: { ...env, uAtlas: { value: textured ? streetAtlas() : null } },
    side,
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute vec2 aUv;
      attribute vec4 aGlow;
      attribute float aLamp;
      #ifdef STREET_INSTANCED
        attribute vec3 aTint;
        attribute float aPhase;
        attribute vec2 aUvOff;
        attribute float aVar;     // which of the merged shapes this instance is (PlacedGroup)
        attribute float aVariant; // which shape this vertex belongs to
      #endif
      varying vec3 vWorld, vNormal, vColor;
      varying vec2 vUv;
      varying vec4 vGlow;
      varying float vLamp, vPhase;
      void main() {
        vec3 p = position, n = normal, c = aColor;
        vec2 uv = aUv;
        vPhase = 2.0;
        #ifdef STREET_INSTANCED
          // a vertex of one of the other shapes in this mesh: out of the way (its triangles have no area)
          if (abs(aVariant - aVar) > 0.5) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
        #endif
        #ifdef USE_INSTANCING
          p = (instanceMatrix * vec4(p, 1.0)).xyz;
          n = mat3(instanceMatrix) * n;
        #endif
        #ifdef STREET_INSTANCED
          if (aLamp < -0.5) c *= aTint;
          vPhase = aPhase;
          if (uv.x >= 0.0) uv += aUvOff;
        #endif
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz; vNormal = n; vColor = c; vUv = uv; vGlow = aGlow; vLamp = aLamp;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${SHADER_COMMON}
      uniform sampler2D uAtlas;
      varying vec3 vWorld, vNormal, vColor;
      varying vec2 vUv;
      varying vec4 vGlow;
      varying float vLamp, vPhase;
      ${LAMP_GLSL}
      void main() {
        vec3 n = normalize(vNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 base = vColor, picture = vec3(1.0);
        #ifdef TEXTURED
          if (vUv.x >= 0.0) { picture = texture2D(uAtlas, vUv).rgb; base *= picture; }
        #endif
        vec3 light = vGlow.rgb * mix(vGlow.a, 1.0, uNight);
        #ifdef TEXTURED
          light *= picture;
        #endif
        if (vLamp > 4.5 && vLamp < 5.5) {
          // a train's windows: dark glass by day, lit from inside at night
          base = vec3(0.07, 0.08, 0.09);
          light += lampColour(vLamp) * uNight * 0.95;
        } else if (vLamp > -0.5 && vLamp < 4.5) {
          float on = lampOn(vLamp, vPhase);
          // an unlit lens is dark glass with a hint of its colour; a lit one shines, more at night
          base = mix(vec3(0.05), lampColour(vLamp) * 0.25, 0.5);
          light += lampColour(vLamp) * on * mix(1.1, 2.6, uNight);
        }
        vec3 col = base * lambert(n, vWorld) + light;
        gl_FragColor = vec4(applyFog(col, length(cameraPosition - vWorld)), 1.0);
      }`,
  });
}

// ---------------------------------------------------------------- instances near the camera
// A kind of thing placed many times (every street lamp, every signal head...): one InstancedMesh holding
// only the instances within `reach` of the camera, refilled as the camera moves. Instances are added with
// add(x, y, z, yaw, extra) where yaw turns the shape's +z (its front) to face (sin yaw, cos yaw).
const CELL = 100;
export class Placed {
  constructor(shape, material, { reach = 600, capacity = 0, name = '', shadows = false } = {}) {
    this.shape = shape;
    this.material = material;
    this.reach = reach;
    this.name = name;
    this.shadows = shadows;
    this.items = []; // [x, y, z, yaw, sx, sy, sz, tint r, g, b, phase, uvOff u, v, key]
    this.cells = new Map();
    this.mesh = null;
    this.last = new THREE.Vector3(1e9, 0, 0);
    this.capacity = capacity;
  }
  add(x, y, z, yaw, { scale = null, tint = null, phase = 2, uvOff = null, key = -1 } = {}) {
    const i = this.items.length;
    this.items.push({ x, y, z, yaw, s: scale || [1, 1, 1], tint: tint || [1, 1, 1], phase, uvOff: uvOff || [0, 0], key });
    const k = Math.floor(x / CELL) * 65536 + Math.floor(z / CELL);
    let l = this.cells.get(k);
    if (!l) this.cells.set(k, (l = []));
    l.push(i);
    return i;
  }
  get count() { return this.items.length; }
  get shownCount() { return this.items.reduce((n, it) => n + !it.hidden, 0); }
  matrixOf(it, m = new THREE.Matrix4()) {
    const c = Math.cos(it.yaw), s = Math.sin(it.yaw);
    // rotation about y taking +z to (sin yaw, 0, cos yaw)
    m.set(c * it.s[0], 0, s * it.s[2], it.x, 0, it.s[1], 0, it.y, -s * it.s[0], 0, c * it.s[2], it.z, 0, 0, 0, 1);
    return m;
  }
  build(scene) {
    if (!this.items.length) return null;
    const cap = Math.min(this.items.length, this.capacity || this.items.length);
    const geo = this.shape.geometry();
    geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3));
    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(new Float32Array(cap), 1));
    geo.setAttribute('aUvOff', new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2));
    const mesh = new THREE.InstancedMesh(geo, this.material, cap);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.name = this.name;
    if (this.shadows) mesh.layers.enable(1);
    this.mesh = mesh;
    this.shown = [];
    scene.add(mesh);
    return mesh;
  }
  // which instances to draw, from the camera's position
  update(cam, force = false) {
    if (!this.mesh) return;
    if (!force && this.last.distanceToSquared(cam) < 15 * 15) return;
    this.last.copy(cam);
    const r = this.reach, r2 = r * r, shown = this.shown;
    shown.length = 0;
    const x0 = Math.floor((cam.x - r) / CELL), x1 = Math.floor((cam.x + r) / CELL), z0 = Math.floor((cam.z - r) / CELL), z1 = Math.floor((cam.z + r) / CELL);
    // from high up the reach grows a little (the picture covers more ground, but things are smaller)
    for (let i = x0; i <= x1; i++)
      for (let j = z0; j <= z1; j++) {
        const l = this.cells.get(i * 65536 + j);
        if (!l) continue;
        for (const k of l) {
          if (this.items[k].hidden) continue;
          const it = this.items[k], dx = it.x - cam.x, dz = it.z - cam.z, dy = it.y - cam.y;
          if (dx * dx + dz * dz + dy * dy * 0.25 < r2) shown.push(k);
        }
      }
    const cap = this.mesh.instanceMatrix.count;
    if (shown.length > cap) {
      shown.sort((a, b) => ((this.items[a].x - cam.x) ** 2 + (this.items[a].z - cam.z) ** 2) - ((this.items[b].x - cam.x) ** 2 + (this.items[b].z - cam.z) ** 2));
      shown.length = cap;
    }
    const m = new THREE.Matrix4(), g = this.mesh.geometry, tint = g.attributes.aTint, phase = g.attributes.aPhase, uvo = g.attributes.aUvOff;
    shown.forEach((k, n) => {
      const it = this.items[k];
      this.mesh.setMatrixAt(n, this.matrixOf(it, m));
      tint.setXYZ(n, it.tint[0], it.tint[1], it.tint[2]);
      phase.setX(n, it.phase);
      uvo.setXY(n, it.uvOff[0], it.uvOff[1]);
    });
    this.mesh.count = shown.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    tint.needsUpdate = phase.needsUpdate = uvo.needsUpdate = true;
  }
  // signal phases change every frame: rewrite just those
  refreshPhases() {
    if (!this.mesh || !this.mesh.count) return;
    const phase = this.mesh.geometry.attributes.aPhase;
    this.shown.forEach((k, n) => phase.setX(n, this.items[k].phase));
    phase.needsUpdate = true;
  }
  // every instance, baked into one Shape (for the Blender export); phaseOf(item) gives a signal its lamps
  bake(phaseOf = null) {
    const out = new Shape(), m = new THREE.Matrix4();
    for (const it of this.items) {
      if (it.hidden) continue;
      const one = new Shape();
      const sh = this.shape;
      one.pos = sh.pos; one.nor = sh.nor; one.uv = sh.uv.slice(); one.glow = sh.glow.slice(); one.lamp = sh.lamp; one.idx = sh.idx; one.n = sh.n;
      one.col = sh.col.map((v, i) => (sh.lamp[Math.floor(i / 3)] < -0.5 ? v * it.tint[i % 3] : v));
      for (let i = 0; i < one.n; i++) if (one.uv[2 * i] >= 0) { one.uv[2 * i] += it.uvOff[0]; one.uv[2 * i + 1] += it.uvOff[1]; }
      const ph = phaseOf ? phaseOf(it) : it.phase;
      // a signal's lamps become plain light: lit ones glow their colour, the others are dark glass
      for (let i = 0; i < one.n; i++) {
        const lamp = sh.lamp[i];
        if (lamp < 0 || lamp > 4.5) continue;
        const on = lamp < 2.5 ? Math.abs(lamp - ph) < 0.5 : lamp < 3.5 ? ph > 1.5 : ph < 0.5;
        const c = [[0.15, 1, 0.75], [1, 0.62, 0.08], [1, 0.1, 0.06], [1, 0.16, 0.1], [0.2, 1, 0.7]][lamp];
        one.col[3 * i] = 0.05 + c[0] * 0.12; one.col[3 * i + 1] = 0.05 + c[1] * 0.12; one.col[3 * i + 2] = 0.05 + c[2] * 0.12;
        one.glow.splice(4 * i, 4, ...(on ? [c[0] * 2.6, c[1] * 2.6, c[2] * 2.6, 0.45] : [0, 0, 0, 0]));
      }
      out.merge(one, this.matrixOf(it, m));
    }
    return out;
  }
}

// Several kinds of thing (Placed) drawn as one instanced mesh, to save draw calls: the shapes are merged
// with the number of their kind per vertex (aVariant) and each instance draws only its own (aVar). Each
// kind keeps its own reach.
export class PlacedGroup {
  constructor(members, material, name = '') {
    this.members = members.filter((m) => m.count);
    this.material = material;
    this.name = name;
    this.mesh = null;
    this.shown = [];
    this.last = new THREE.Vector3(1e9, 0, 0);
  }
  build(scene, capacity = 6000) {
    if (!this.members.length) return null;
    const merged = new Shape(), variant = [];
    this.members.forEach((m, k) => {
      merged.merge(m.shape);
      for (let i = 0; i < m.shape.n; i++) variant.push(k);
    });
    const geo = merged.geometry();
    geo.setAttribute('aVariant', new THREE.Float32BufferAttribute(variant, 1));
    const cap = Math.min(capacity, this.members.reduce((s, m) => s + m.count, 0));
    geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3));
    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(new Float32Array(cap), 1));
    geo.setAttribute('aUvOff', new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2));
    geo.setAttribute('aVar', new THREE.InstancedBufferAttribute(new Float32Array(cap), 1));
    const mesh = new THREE.InstancedMesh(geo, this.material, cap);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.name = this.name;
    this.mesh = mesh;
    this.vertsPer = merged.n;
    scene.add(mesh);
    return mesh;
  }
  update(cam, force = false) {
    if (!this.mesh) return;
    if (!force && this.last.distanceToSquared(cam) < 15 * 15) return;
    this.last.copy(cam);
    const shown = this.shown;
    shown.length = 0;
    this.members.forEach((p, v) => {
      const r = p.reach, r2 = r * r;
      const x0 = Math.floor((cam.x - r) / CELL), x1 = Math.floor((cam.x + r) / CELL), z0 = Math.floor((cam.z - r) / CELL), z1 = Math.floor((cam.z + r) / CELL);
      for (let i = x0; i <= x1; i++)
        for (let j = z0; j <= z1; j++) {
          const l = p.cells.get(i * 65536 + j);
          if (!l) continue;
          for (const k of l) {
            const it = p.items[k];
            if (it.hidden) continue;
            const dx = it.x - cam.x, dz = it.z - cam.z, dy = it.y - cam.y;
            if (dx * dx + dz * dz + dy * dy * 0.25 < r2) shown.push(v, k, dx * dx + dz * dz);
          }
        }
    });
    const cap = this.mesh.instanceMatrix.count;
    let n = shown.length / 3;
    if (n > cap) {
      // the nearest first
      const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => shown[3 * a + 2] - shown[3 * b + 2]).slice(0, cap);
      const keep = [];
      for (const i of order) keep.push(shown[3 * i], shown[3 * i + 1], shown[3 * i + 2]);
      shown.length = 0;
      shown.push(...keep);
      n = cap;
    }
    this.fill(true);
  }
  // write the shown instances (all = matrices too; else only the signal phases)
  fill(all = false) {
    const g = this.mesh.geometry, m = new THREE.Matrix4(), shown = this.shown;
    const tint = g.attributes.aTint, phase = g.attributes.aPhase, uvo = g.attributes.aUvOff, aVar = g.attributes.aVar;
    for (let n = 0; n < shown.length / 3; n++) {
      const p = this.members[shown[3 * n]], it = p.items[shown[3 * n + 1]];
      phase.setX(n, it.phase);
      if (!all) continue;
      this.mesh.setMatrixAt(n, p.matrixOf(it, m));
      tint.setXYZ(n, it.tint[0], it.tint[1], it.tint[2]);
      uvo.setXY(n, it.uvOff[0], it.uvOff[1]);
      aVar.setX(n, shown[3 * n]);
    }
    this.mesh.count = shown.length / 3;
    phase.needsUpdate = true;
    if (all) this.mesh.instanceMatrix.needsUpdate = tint.needsUpdate = uvo.needsUpdate = aVar.needsUpdate = true;
  }
  refreshPhases() { if (this.mesh && this.mesh.count) this.fill(false); }
  // triangles drawn now (each instance runs through every merged shape's vertices, but only its own make pixels)
  get triangles() { return this.shown.length ? this.shown.reduce((s, v, i) => (i % 3 === 0 ? s + this.members[v].shape.triangles : s), 0) : 0; }
}
