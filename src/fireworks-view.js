// Draws fireworks (fireworks.js) in the game. Every star, streak segment, spark, flash and puff of smoke of
// the shows under way is one instance of a small quad; where it is and how bright is worked out on the GPU
// from the star's record (kept in a float texture) and the clock, with the same closed forms as
// fireworks.js uses for the Blender bake, so a recording and the bake agree. The CPU only sets the clock
// and the bursts' lights each frame.
//
// Light: everything is added (additive blending) into the floating-point scene, brighter than white where
// a star is hot, so post.js's glow blooms around it. The pile-up where hundreds of stars overlap at a burst
// is held in check by brightness that falls with the number of stars in a shell, stars that light over a
// tenth of a second, and a soft cap on each sprite. Each burst also lights the city, the water and the
// smoke for a moment (env.uFwLight, used by streetLight() and the water in shaders.js).

import * as THREE from 'three';
import { env } from './shaders.js';
import { STAR_STRIDE, STAR_TEXELS, fireworkLights, segmentLags, sparkLag } from './fireworks.js';

const ROW = 256; // stars a texture row
export const MAX_LIGHTS = 8;

const VERTEX = /* glsl */ `
  precision highp float;
  precision highp int;
  uniform highp sampler2D uStars;
  uniform float uT, uFogDensity;
  uniform vec2 uView;
  uniform vec4 uFwLight[${MAX_LIGHTS * 2}];
  uniform int uFwCount;
  attribute float aStar;
  attribute vec4 aInfo; // role (0 head, 1 streak segment, 2 spark), lag a, lag b, spark number
  varying vec3 vCol;
  varying vec4 vShape; // along the quad from its tail end (px), across (px), segment length (px), radius (px)
  varying float vTail, vSmoke;
  const float G = 9.81;

  int base;
  vec4 rec(int k) { int i = base + k; return texelFetch(uStars, ivec2(i % ${ROW * STAR_TEXELS}, i / ${ROW * STAR_TEXELS}), 0); }
  uint hashu(uint x) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
  float hashf(uint x) { return float(hashu(x) >> 8) / 16777216.0; }
  float logcosh(float x) { return x + log(0.5 + 0.5 * exp(-2.0 * x)); }

  vec4 s0, s1, s2, s3, s4, s5, s6, s7;
  vec3 path(float t) {
    t = max(t, 0.0);
    if (s2.z > 0.5 && s2.z < 1.5) {
      float s = min(1.0, t / s2.y);
      return s0.xyz + s1.xyz * vec3(s, s * (2.0 - s), s);
    }
    float v0 = length(s1.xyz), c = s1.w, vt = s2.x;
    float R = v0 > 1e-4 ? (c > 0.0 ? log(1.0 + c * v0 * t) / c : v0 * t) / v0 : 0.0;
    float F = vt > 0.0 ? vt * vt / G * logcosh(G * t / vt) : 0.0;
    float W = t - (1.0 - exp(-t));
    return s0.xyz + s1.xyz * R + vec3(s7.x * W, -F, s7.y * W);
  }
  vec3 light(float t) {
    float life = s2.y;
    if (t < 0.0 || t > life) return vec3(0.0);
    if (s2.z > 1.5) return s3.rgb * s3.w * exp(-t / (life * 0.22));
    float f = t / life, ch = s4.w;
    float m = ch < 0.0 ? f : smoothstep(ch - 0.04, ch + 0.04, f);
    float hot = 0.45 * (1.0 - smoothstep(0.0, 0.3, t));
    float k = s3.w * smoothstep(0.0, 0.18, t) * (0.35 + 0.65 * smoothstep(0.1, 0.7, t)) * (1.0 - smoothstep(0.82, 1.0, f));
    if (s6.z > 0.0) {
      float tw = hashf(uint(int(floor(t * 24.0))) * 747796405u + uint(s7.z));
      k *= 1.0 + (0.25 + 1.5 * tw - 1.0) * s6.z * smoothstep(0.55, 0.9, f);
    }
    vec3 c = mix(s3.rgb, s4.rgb, m);
    return mix(c, vec3(1.0, 0.95, 0.85), hot) * k;
  }
  // the bursts' light arriving at p (for the smoke)
  vec3 lit(vec3 p) {
    vec3 s = vec3(0.0);
    for (int i = 0; i < ${MAX_LIGHTS}; i++) {
      if (i >= uFwCount) break;
      float q = distance(p, uFwLight[2 * i].xyz) / uFwLight[2 * i].w;
      s += uFwLight[2 * i + 1].rgb / (1.0 + 3.0 * q * q);
    }
    return s;
  }
  void cull() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vCol = vec3(0.0); }

  void main() {
    base = int(aStar + 0.5) * ${STAR_TEXELS};
    s0 = rec(0); s2 = rec(2);
    float t = uT - s0.w, life = s2.y, mode = s2.z;
    int role = int(aInfo.x + 0.5);
    if (t < 0.0) { cull(); return; }
    s1 = rec(1); s3 = rec(3); s4 = rec(4); s5 = rec(5); s6 = rec(6); s7 = rec(7);
    vec3 pa, pb, col;
    float size = s2.w, tail = 1.0;
    vSmoke = 0.0;
    if (role == 0) {
      if (t > life) { cull(); return; }
      pa = path(t);
      pb = pa;
      if (mode > 2.5) {
        // smoke: grows and thins as it drifts; lit by the bursts
        float age = t;
        size *= 0.55 + 0.45 * (1.0 - exp(-age / 5.0)) + age * 0.02;
        col = lit(pa) * s3.rgb * s3.w * smoothstep(0.0, 1.5, age) * (1.0 - smoothstep(life * 0.5, life, age));
        vSmoke = 1.0;
      } else {
        col = light(t);
        if (mode > 1.5) size *= 0.5 + 0.5 * smoothstep(0.0, life * 0.3, t);
      }
    } else if (role == 1) {
      // a streak segment: from lag a (the head end) to lag b behind the star along its own path
      float ta = t - aInfo.y, tb = t - aInfo.z;
      if (ta < 0.0) { cull(); return; }
      float ea = min(ta, life), eb = min(max(tb, 0.0), life);
      float age = t - ea, span = s6.x;
      if (age > span) { cull(); return; }
      pa = path(ea);
      pb = path(eb);
      float fade = exp(-age / (span * 0.5)) * (1.0 - smoothstep(0.8 * span, span, age));
      float fadeB = exp(-(t - eb) / (span * 0.5)) * (1.0 - smoothstep(0.8 * span, span, t - eb));
      // (the tail end fades as the head end does, and towards the burst's centre: see the emission ramp below)
      tail = fade > 1e-4 ? fadeB * smoothstep(0.0, 0.8, eb) / (fade * max(smoothstep(0.0, 0.8, ea), 1e-3)) : 0.0;
      if (s5.w < 0.0) col = light(ea) * (-s5.w * fade);
      else col = s5.rgb * s5.w * fade * (ta <= life ? 1.0 : 0.6) * smoothstep(0.0, 0.8, ea);
      size *= 0.55;
    } else {
      // a spark the star threw off aInfo.y seconds ago, from where it was then
      float L = aInfo.y, te = t - L;
      if (te < 0.0 || te > life) { cull(); return; }
      uint seed = uint(s7.z), j = uint(aInfo.w);
      pa = path(te);
      float h1 = hashf(seed * 9781u + j * 6151u), h2 = hashf(seed * 6271u + j * 7919u + 1u);
      float z = 2.0 * h1 - 1.0, r = sqrt(max(0.0, 1.0 - z * z)), a = 6.2831853 * h2;
      float kick = s7.w * (1.0 - exp(-4.0 * L)) / 4.0;
      pa += vec3(r * cos(a) * kick + s7.x * L * 0.5, z * kick - s6.w * L, r * sin(a) * kick + s7.y * L * 0.5);
      pb = pa;
      float span = s6.y;
      float tw = 0.35 + 1.5 * step(0.55, hashf(uint(int(floor(te * 22.0))) * 2246822519u + seed + j * 374761393u));
      float k = smoothstep(0.0, 0.8, te) * abs(s5.w) * 0.8 * exp(-L / (span * 0.5)) * (1.0 - smoothstep(0.75 * span, span, L)) * tw * (te < life * 0.9 ? 1.0 : 0.5);
      col = mix(s5.rgb, vec3(1.0, 0.32, 0.08), min(1.0, L / span)) * k;
      size *= 0.4;
    }
    if (col.r + col.g + col.b < 0.003) { cull(); return; }

    vec4 ca = projectionMatrix * viewMatrix * vec4(pa, 1.0);
    vec4 cb = projectionMatrix * viewMatrix * vec4(pb, 1.0);
    if (ca.w < 1.0 || cb.w < 1.0) { cull(); return; }
    // the size on screen: as a body of that size, but never less than a pixel (a star a kilometre and a half
    // off is far smaller than a pixel and still plainly seen: drawn at a pixel, dimmer for being smaller)
    float rp = size * uView.y * 0.5 * projectionMatrix[1][1] / ca.w;
    float least = vSmoke > 0.5 ? 2.0 : 1.1;
    if (rp < least) {
      col *= clamp(pow(rp / least, 1.1), 0.3, 1.0);
      rp = least;
    }
    // the air between: a little of the light is lost on the way, as the city's fog takes it
    float f = ca.w * uFogDensity;
    col *= exp(-f * f) * 0.9 + 0.1;
    vec2 sa = ca.xy / ca.w * 0.5 * uView, sb = cb.xy / cb.w * 0.5 * uView;
    vec2 ax = sa - sb;
    float len = length(ax);
    vec2 dir = len > 1e-3 ? ax / len : vec2(1.0, 0.0), nr = vec2(-dir.y, dir.x);
    float u = position.x * 0.5 + 0.5; // 0 the tail end, 1 the head end
    vec2 px = mix(sb - dir * rp, sa + dir * rp, u) + nr * rp * position.y;
    float zz = mix(cb.z / cb.w, ca.z / ca.w, u);
    gl_Position = vec4(px / (0.5 * uView) * ca.w, zz * ca.w, ca.w);
    vShape = vec4(mix(-rp, len + rp, u), rp * position.y, len, rp);
    vCol = col;
    vTail = tail;
  }`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec3 vCol;
  varying vec4 vShape;
  varying float vTail, vSmoke;
  void main() {
    float a = vShape.x, b = vShape.y, len = vShape.z, rp = vShape.w;
    float da = max(max(-a, a - len), 0.0);
    float d2 = (da * da + b * b) / (rp * rp);
    if (d2 >= 1.0) discard;
    float along = len > 0.0 ? clamp(a / len, 0.0, 1.0) : 1.0;
    float k = mix(vTail, 1.0, along);
    float w = 1.0 - d2;
    // a hot core and a soft rim (the glow beyond comes from post.js); smoke: a soft round puff
    float prof = vSmoke > 0.5 ? w * w * 0.6 : w * w * (0.35 + 0.65 * exp(-d2 * 6.0));
    vec3 c = vCol * prof * k;
    // no single sprite burns brighter than this: where many overlap the sum still rises, but softly
    c = c / (1.0 + max(c.r, max(c.g, c.b)) * 0.12);
    gl_FragColor = vec4(c, 1.0);
  }`;

// env's uniforms for the bursts' light on the city (shaders.js reads them in streetLight() and the water)
env.uFwLight = env.uFwLight || { value: Array.from({ length: MAX_LIGHTS * 2 }, () => new THREE.Vector4()) };
env.uFwCount = env.uFwCount || { value: 0 };

// A plan's instances, worked out once and kept with it: for each, its star (within the plan) and
// (role 0 head / 1 streak segment / 2 spark, lag a, lag b, number)
function instancesOf(plan) {
  if (plan.inst) return plan.inst;
  let n = 0;
  for (let s = 0; s < plan.count; s++) n += 1 + plan.parts[2 * s] + plan.parts[2 * s + 1];
  const star = new Float32Array(n), info = new Float32Array(n * 4), d = plan.data;
  let ii = 0;
  for (let s = 0; s < plan.count; s++) {
    const o = s * STAR_STRIDE, segs = plan.parts[2 * s], sparks = plan.parts[2 * s + 1];
    star[ii++] = s; // a head: (0, 0, 0, 0)
    for (let i = 0; i < segs; i++, ii++) {
      const [a, b] = segmentLags(d[o + 24], i, segs);
      star[ii] = s;
      info[ii * 4] = 1; info[ii * 4 + 1] = a; info[ii * 4 + 2] = b; info[ii * 4 + 3] = i;
    }
    for (let j = 0; j < sparks; j++, ii++) {
      star[ii] = s;
      info[ii * 4] = 2; info[ii * 4 + 1] = sparkLag(d[o + 25], j, sparks); info[ii * 4 + 3] = j;
    }
  }
  return (plan.inst = { star, info });
}

export class Fireworks {
  constructor(scene) {
    this.scene = scene;
    this.shows = []; // { plan, start (game time) }
    this.visible = true;
    this.lights = [];
    drawers.add(this);
    this.mesh = null;
    this.zero = 0; // the game time the texture's times count from
    this.lightData = new Float32Array(MAX_LIGHTS * 8);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uStars: { value: null },
        uT: { value: 0 },
        uView: { value: new THREE.Vector2(1280, 720) },
        uFogDensity: env.uFogDensity,
        uFwLight: env.uFwLight,
        uFwCount: env.uFwCount,
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
    });
    const vp = new THREE.Vector4();
    this.onBefore = (renderer) => {
      renderer.getCurrentViewport(vp);
      this.material.uniforms.uView.value.set(vp.z, vp.w);
    };
  }

  // Start a show (a plan from planFireworks) at game time `start` (default now).
  start(plan, start = env.uTime.value) {
    this.shows.push({ plan, start });
    this.rebuild();
  }

  reset() {
    this.shows.length = 0;
    this.rebuild();
    this.lights = [];
    publishLights();
  }

  get live() {
    return this.shows.length > 0;
  }

  // every star of every show under way, into one texture and one instanced quad
  rebuild() {
    if (!this.shows.length) {
      if (this.mesh) this.mesh.geometry.instanceCount = 0;
      this.instances = this.stars = 0;
      return;
    }
    this.zero = Math.min(...this.shows.map((s) => s.start));
    let stars = 0, instances = 0;
    for (const { plan } of this.shows) {
      stars += plan.count;
      instances += instancesOf(plan).star.length;
    }
    // the texture and the instance buffers are kept and refilled; they only grow (by half again) when too small
    const rows = Math.max(1, Math.ceil(stars / ROW));
    if (!this.texture || this.texture.image.height < rows) {
      this.texture?.dispose();
      const cap = Math.ceil(rows * 1.5);
      this.texture = new THREE.DataTexture(new Float32Array(ROW * STAR_TEXELS * cap * 4), ROW * STAR_TEXELS, cap, THREE.RGBAFormat, THREE.FloatType);
      this.texture.minFilter = this.texture.magFilter = THREE.NearestFilter;
      this.material.uniforms.uStars.value = this.texture;
    }
    if (!this.mesh || this.capacity < instances) {
      if (this.mesh) {
        this.scene.remove(this.mesh);
        this.mesh.geometry.dispose();
      }
      this.capacity = Math.ceil(instances * 1.5);
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
      geometry.setIndex([0, 1, 2, 0, 2, 3]);
      geometry.setAttribute('aStar', new THREE.InstancedBufferAttribute(new Float32Array(this.capacity), 1).setUsage(THREE.DynamicDrawUsage));
      geometry.setAttribute('aInfo', new THREE.InstancedBufferAttribute(new Float32Array(this.capacity * 4), 4).setUsage(THREE.DynamicDrawUsage));
      this.mesh = new THREE.Mesh(geometry, this.material);
      this.mesh.frustumCulled = false;
      this.mesh.renderOrder = 6;
      this.mesh.onBeforeRender = this.onBefore;
      this.scene.add(this.mesh);
    }
    const tex = this.texture.image.data, geometry = this.mesh.geometry;
    const aStar = geometry.attributes.aStar.array, aInfo = geometry.attributes.aInfo.array;
    let si = 0, ii = 0;
    for (const { plan, start } of this.shows) {
      const shift = start - this.zero, inst = instancesOf(plan);
      tex.set(plan.data, si * STAR_STRIDE);
      for (let s = 0; s < plan.count; s++) tex[(si + s) * STAR_STRIDE + 3] += shift;
      aInfo.set(inst.info, ii * 4);
      for (let k = 0; k < inst.star.length; k++) aStar[ii + k] = inst.star[k] + si;
      si += plan.count;
      ii += inst.star.length;
    }
    this.texture.needsUpdate = true;
    geometry.attributes.aStar.addUpdateRange(0, instances);
    geometry.attributes.aInfo.addUpdateRange(0, instances * 4);
    geometry.attributes.aStar.needsUpdate = true;
    geometry.attributes.aInfo.needsUpdate = true;
    geometry.instanceCount = instances;
    this.instances = instances;
    this.stars = stars;
  }


  // now: the game's clock
  // A show list managed from outside (festival.js): [{ plan, start }], rebuilt at once. Shows set this way
  // are not dropped when they end (the manager does that).
  setShows(list) {
    this.managed = true;
    this.shows = list;
    this.rebuild();
  }

  // now: the clock the shows' starts are on (the game's for K and the films; the world's for festivals)
  update(now) {
    // a show is over when its last light is out
    if (!this.managed) {
      const before = this.shows.length;
      this.shows = this.shows.filter((s) => now - s.start < s.plan.end + 30);
      if (this.shows.length !== before) this.rebuild();
    }
    this.lights = [];
    if (this.mesh) this.mesh.visible = this.visible;
    if (this.shows.length && this.visible) {
      this.material.uniforms.uT.value = now - this.zero;
      // the strongest lights of all the shows
      const tmp = new Float32Array(MAX_LIGHTS * 8);
      for (const { plan, start } of this.shows) {
        const n = fireworkLights(plan, now - start, tmp, MAX_LIGHTS);
        for (let i = 0; i < n; i++) this.lights.push(Array.from(tmp.subarray(i * 8, i * 8 + 8)));
      }
      if (this.lightScale) for (const l of this.lights) {
        const k = this.lightScale(l);
        l[4] *= k; l[5] *= k; l[6] *= k;
      }
    }
    publishLights();
  }
}

// Every fireworks drawer's lights together (the K / film shows and the festivals): the strongest
// MAX_LIGHTS into env.uFwLight, which the city, the water and the smoke read (shaders.js).
const drawers = new Set();
function publishLights() {
  const all = [];
  for (const f of drawers) if (f.lights) all.push(...f.lights);
  all.sort((a, b) => b[4] + b[5] + b[6] - (a[4] + a[5] + a[6]));
  const L = env.uFwLight.value, n = Math.min(MAX_LIGHTS, all.length);
  for (let i = 0; i < n; i++) {
    const l = all[i];
    L[2 * i].set(l[0], l[1], l[2], l[3]);
    L[2 * i + 1].set(l[4], l[5], l[6], 0);
  }
  env.uFwCount.value = n;
}
