// Drawing and animating the players' avatars (the cast is built in avatar-cast.js): the local player in
// third person, everyone else online, and whoever rides a sword.
//
// One draw call for every avatar: all models are merged into one geometry and drawn instanced; each
// instance reads its own row of a float texture (its model, its colour, and one 3x4 matrix per part) and
// the vertices of the other models collapse off screen. A second call draws every contact shadow, night
// ground glow and lantern halo (premultiplied quads). Beyond FAR metres an avatar is a plain blob.
//
// Animation is procedural: every part is a rigid piece turned about its pivot; legs reach for their feet
// (planted on the ground while they carry weight, so they do not slide), and the gait's cadence follows the
// ground speed. Idle breathing, blinking, looking round, the cat's beckoning paw, the tail; walk, run, hop
// and roll; jumping and falling; sitting down after a while; four emotes (keys 1-4); a hop aside when a
// car comes too close; riding the sword.
//
//   const sys = avatarSystem(scene)               shared, made once
//   const rig = new AvatarRig(key, '#ff8a3d')     one per player; rig.setLook(key, colour)
//   sys.begin(camera); rig.update(dt, input); sys.draw(rig); ...; sys.end()
//   rig.emote(0..3), rig.bump(dx, dz)
//   avatarPicker(current, onPick, lang)           a row of thumbnails for the start screen / settings
import * as THREE from 'three';
import { flatMaterial } from './shaders.js';
import { buildCast, CAST, PICKABLE, BLOB } from './avatar-cast.js';

export { PICKABLE };
export const DEFAULT_AVATAR = 'shiba';
// names in the three languages (the i18n work elsewhere can take these as they are)
export const AVATAR_NAMES = {
  shiba: { zh: '柴犬', ja: '柴犬', en: 'Shiba' },
  cat: { zh: '招财猫', ja: '招き猫', en: 'Lucky cat' },
  daruma: { zh: '达摩', ja: 'だるま', en: 'Daruma' },
  fox: { zh: '狐面童子', ja: '狐面の子', en: 'Fox mask' },
  lantern: { zh: '提灯', ja: '提灯', en: 'Lantern' },
};
export const AVATAR_STRINGS = {
  zh: { avatar: '形象', avatarHint: '别人看到的你（步行和飞行时）。' },
  ja: { avatar: 'アバター', avatarHint: 'ほかの人から見えるあなたの姿（歩くとき・飛ぶとき）。' },
  en: { avatar: 'Avatar', avatarHint: 'How others see you on foot and when flying.' },
};
// the wire carries the avatar as an index into PICKABLE (docs/PROTOCOL.md `av`); unknown -> the default
export const avatarIndex = (key) => Math.max(0, PICKABLE.indexOf(key));
export const avatarKey = (v) => (typeof v === 'number' ? PICKABLE[v] : PICKABLE.includes(v) ? v : null) || DEFAULT_AVATAR;
export const avatarInfo = (key) => CAST.find((c) => c.key === avatarKey(key));

const MAX = 64; // avatars drawn at once
const PARTS = 10;
const W = 2 + PARTS * 3; // texels per instance row
const FAR = 120; // metres: beyond, a blob
const REACH = 700; // metres: beyond, nothing
const FX = 3; // quads per avatar: shadow, glow, halo
const wrap = (a) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (x) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };
const damp = (k, dt) => 1 - Math.exp(-k * dt);

// ---------------------------------------------------------------- materials
// The skinning: each vertex is moved by its part's matrix from the instance's row of uAvData.
const SKIN_HEAD = /* glsl */ `
  uniform highp sampler2D uAvData;
  #ifdef MECHA_ARMOUR
    attribute float aFinish;
    varying float vFinish;
  #endif
  attribute vec4 aAv;
  attribute vec3 aGlow;
  varying vec3 vGlow;
  float avHidden;
  void avSkin(out vec3 p, out vec3 n, out vec3 c) {
    #ifdef MECHA_ARMOUR
      vFinish = aFinish;
    #endif
    int inst = gl_InstanceID;
    vec4 head = texelFetch(uAvData, ivec2(0, inst), 0); // model, -, glow level, -
    vec4 acc = texelFetch(uAvData, ivec2(1, inst), 0);  // the player's colour
    avHidden = abs(head.x - aAv.z) > 0.5 ? 1.0 : 0.0;
    int b = 2 + int(aAv.x + 0.5) * 3;
    vec4 r0 = texelFetch(uAvData, ivec2(b, inst), 0), r1 = texelFetch(uAvData, ivec2(b + 1, inst), 0), r2 = texelFetch(uAvData, ivec2(b + 2, inst), 0);
    p = vec3(dot(r0.xyz, position) + r0.w, dot(r1.xyz, position) + r1.w, dot(r2.xyz, position) + r2.w);
    n = vec3(dot(r0.xyz, normal), dot(r1.xyz, normal), dot(r2.xyz, normal));
    c = mix(aColor, acc.rgb, aAv.y);
    vGlow = (aGlow + acc.rgb * aAv.w) * head.z;
  }`;

export function cityMaterial(tex) {
  const m = flatMaterial();
  m.uniforms.uAvData = { value: tex };
  m.onBeforeCompile = (shader) => {
    const vs0 = shader.vertexShader, fs0 = shader.fragmentShader;
    shader.vertexShader = vs0
      .replace('attribute vec3 aColor;', 'attribute vec3 aColor;\n' + SKIN_HEAD)
      .replace('vec3 p = position, n = normal, c = aColor;', 'vec3 p, n, c; avSkin(p, n, c);')
      .replace('gl_Position = projectionMatrix * viewMatrix * wp;', 'gl_Position = projectionMatrix * viewMatrix * wp; if (avHidden > 0.5) gl_Position = vec4(0.0, 0.0, -2.0, 1.0);');
    // the city's light, plus: a soft rim (a cartoon's outline of light, stronger at night so the shape
    // reads against dark streets), a little fill at night, and the glow of lanterns, bells and accents
    shader.fragmentShader = `varying vec3 vGlow;
      #ifdef MECHA_ARMOUR
        varying float vFinish;
      #endif
    ` + fs0.replace(
      'vec3 col = base * lambert(n, vWorld) + uEmissive * uNight;',
      `vec3 avV = normalize(cameraPosition - vWorld);
        float avRim = pow(1.0 - clamp(dot(n, avV), 0.0, 1.0), 2.5);
        vec3 col = base * (lambert(n, vWorld) + vec3(0.55, 0.6, 0.75) * uNight * 0.22 + avRim * mix(vec3(0.15, 0.14, 0.13), vec3(0.32, 0.36, 0.5), uNight)) + vGlow * (0.12 + 0.88 * uNight);
        #ifdef MECHA_ARMOUR
          // A broad camera-side fill keeps the helmet legible against the sun.
          float facing = max(dot(avV, n), 0.0);
          float shade = 1.0 - smoothstep(0.0, 0.65, dot(n, uSunDir));
          col += base * (0.12 + 0.22 * shade) * facing * (1.0 - 0.55 * uNight);
          // Clear coat on painted panels, broader sky reflections on exposed metal.
          vec3 reflected = reflect(-avV, n);
          float horizon = 1.0 - smoothstep(0.0, 0.32, abs(reflected.y - 0.16));
          vec3 sky = mix(uFogCol, uZenith, smoothstep(0.15, 0.85, reflected.y));
          vec3 studio = mix(vec3(0.055, 0.064, 0.09), sky, smoothstep(-0.2, 0.25, reflected.y));
          studio += vec3(0.24, 0.33, 0.41) * horizon;
          float glint = pow(clamp(dot(reflected, uSunDir), 0.0, 1.0), mix(112.0, 36.0, vFinish));
          col = mix(col, studio, vFinish * (0.22 + 0.38 * avRim));
          col += uSunCol * glint * vFinish * 0.85;
          col += vec3(0.09, 0.16, 0.22) * avRim + vGlow * 0.24 * (1.0 - uNight);
        #endif
        `,
    );
    if (shader.vertexShader === vs0 || !shader.vertexShader.includes('avSkin(p, n, c);') || !shader.vertexShader.includes('avHidden > 0.5') || !shader.fragmentShader.includes('avRim'))
      console.warn('avatars: flatMaterial changed; the avatars may not draw');
  };
  m.customProgramCacheKey = () => 'avatars';
  return m;
}
// for the thumbnails (no city around them): a key light, a fill and the rim
function plainMaterial(tex) {
  return new THREE.ShaderMaterial({
    uniforms: { uAvData: { value: tex } },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      ${SKIN_HEAD}
      varying vec3 vN, vC, vW;
      void main() {
        vec3 p, n, c; avSkin(p, n, c);
        vN = n; vC = c; vW = p;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        if (avHidden > 0.5) gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vN, vC, vW, vGlow;
      void main() {
        vec3 n = normalize(vN), v = normalize(cameraPosition - vW);
        float key = max(dot(n, normalize(vec3(-0.5, 0.9, -0.6))), 0.0);
        float rim = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 2.5);
        vec3 col = vC * (0.42 + 0.5 * n.y * 0.5 + 0.72 * key + 0.35 * rim) + vGlow * 0.15;
        gl_FragColor = vec4(pow(col, vec3(0.95)), 1.0);
      }`,
  });
}
// shadows (dark, alpha only), ground glow and halos (light, added): premultiplied, one call
function fxMaterial(glowTex) {
  return new THREE.ShaderMaterial({
    uniforms: { uGlow: { value: glowTex } },
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    vertexShader: /* glsl */ `
      attribute vec4 iAt;   // x y z, size
      attribute vec4 iCol;  // premultiplied rgb added, a darkening
      attribute float iKind; // 0 on the ground, 1 facing the camera
      varying vec2 vUv;
      varying vec4 vCol;
      void main() {
        vUv = position.xy;
        vCol = iCol;
        vec3 p = iAt.xyz;
        if (iKind < 0.5) p += vec3(position.x, 0.0, position.y) * iAt.w;
        else {
          vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          p += (right * position.x + up * position.y) * iAt.w;
        }
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uGlow;
      varying vec2 vUv;
      varying vec4 vCol;
      void main() {
        float r = length(vUv);
        // light: a soft glow from the middle; shadow: dark under the avatar, a soft edge just beyond it
        float glow = pow(1.0 - smoothstep(0.0, 1.0, r), 1.5);
        float shade = 1.0 - smoothstep(0.4, 1.0, r);
        gl_FragColor = vec4(vCol.rgb * glow, vCol.a * shade);
      }`,
  });
}

// ---------------------------------------------------------------- the system (shared)
let shared = null;
export function avatarSystem(scene) {
  if (!shared) shared = new AvatarSystem(scene);
  else if (scene && shared.mesh.parent !== scene) scene.add(shared.mesh, shared.fx);
  return shared;
}

export class AvatarSystem {
  constructor(scene, { plain = false, max = MAX } = {}) {
    const { geometry, models } = buildCast();
    this.models = models;
    this.max = max;
    this.data = new Float32Array(W * 4 * max);
    this.tex = new THREE.DataTexture(this.data, W, max, THREE.RGBAFormat, THREE.FloatType);
    this.tex.minFilter = this.tex.magFilter = THREE.NearestFilter;
    this.tex.needsUpdate = true;
    const g = new THREE.InstancedBufferGeometry();
    g.index = geometry.index;
    for (const [k, a] of Object.entries(geometry.attributes)) g.setAttribute(k, a);
    g.instanceCount = 0;
    this.mesh = new THREE.Mesh(g, plain ? plainMaterial(this.tex) : cityMaterial(this.tex));
    this.mesh.frustumCulled = false;
    this.mesh.name = 'avatars';
    // the effect quads
    const q = new THREE.InstancedBufferGeometry();
    q.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    q.setIndex([0, 2, 1, 0, 3, 2]);
    const n = max * FX;
    this.fxAt = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.fxCol = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.fxKind = new THREE.InstancedBufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage);
    q.setAttribute('iAt', this.fxAt);
    q.setAttribute('iCol', this.fxCol);
    q.setAttribute('iKind', this.fxKind);
    q.instanceCount = 0;
    this.fx = new THREE.Mesh(q, fxMaterial());
    this.fx.frustumCulled = false;
    this.fx.renderOrder = 2;
    this.fx.name = 'avatar shadows';
    if (scene) scene.add(this.mesh, this.fx);
    this.n = 0;
    this.nfx = 0;
    this.extra = [];
    this.cam = new THREE.Vector3();
    this.night = 0;
    this.frustum = new THREE.Frustum();
    this.m = new THREE.Matrix4();
    this.tmp = { M: new THREE.Matrix4(), A: new THREE.Matrix4(), B: new THREE.Matrix4(), q: new THREE.Quaternion(), e: new THREE.Euler(), v: new THREE.Vector3(), u: new THREE.Vector3(), s: new THREE.Vector3() };
  }
  model(key) {
    return this.models.find((m) => m.key === key) || this.models[0];
  }
  begin(camera, night = 0) {
    this.n = this.nfx = 0;
    this.night = night;
    if (camera) {
      this.cam.copy(camera.position);
      camera.updateMatrixWorld();
      this.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.m);
      this.hasCam = true;
    } else this.hasCam = false;
  }
  // draw one rig (after its update); returns false if it was not drawn (too far, off screen, no room)
  draw(rig) {
    if (!rig.visible || this.n >= this.max) return false;
    const g = rig.ground;
    const d = this.hasCam ? this.cam.distanceTo(g) : 0;
    if (d > REACH) return false;
    if (this.hasCam && !this.frustum.intersectsSphere(sph.set(g, 3))) return false;
    const far = d > FAR && rig.model.key !== 'lantern';
    const i = this.n++, o = i * W * 4, D = this.data;
    D[o] = far ? BLOB : rig.model.type;
    D[o + 1] = 0;
    D[o + 2] = rig.model.glow === 0 ? 1 : 0.6 + 0.4 * this.night;
    D[o + 4] = rig.colour.r;
    D[o + 5] = rig.colour.g;
    D[o + 6] = rig.colour.b;
    // others grow a little with distance (up to 1.7x by 90 m), so a small mascot still reads down the street
    const grow = rig.local ? 1 : 1 + 0.7 * clamp((d - 15) / 75, 0, 1);
    const S = grow === 1 ? null : _grow.makeTranslation(g.x, g.y, g.z).multiply(_m2.makeScale(grow, grow, grow)).multiply(_m3.makeTranslation(-g.x, -g.y, -g.z));
    const row = (m) => (S ? _m4.multiplyMatrices(S, m) : m);
    if (far) writeRows(D, o + 8, row(rig.rootMatrix));
    else for (let p = 0; p < PARTS; p++) writeRows(D, o + 8 + p * 12, row(rig.mats[p] || rig.rootMatrix));
    rig.drawScale = grow;
    // shadow and ground glow (on foot, near enough to see), the lantern's halo
    if (!far) this.effects(rig, d);
    return true;
  }
  effects(rig, d) {
    const night = this.night, info = rig.model, g = rig.ground, h = rig.height;
    const fade = clamp((80 - d) / 30, 0, 1);
    if (info.shadow && rig.onFloor && fade > 0) {
      // a soft contact shadow, smaller and fainter the higher the avatar is off the ground
      const lift = clamp(1 - h / 1.6, 0.25, 1);
      this.quad(g.x, g.y + 0.03, g.z, info.shadow * (1.9 - 0.4 * lift) * (rig.drawScale || 1), 0, 0, 0, (0.6 - 0.2 * night) * lift * fade, 0);
      if (night > 0.05) {
        const c = rig.colour, k = 0.16 * night * fade;
        this.quad(g.x, g.y + 0.035, g.z, 1.3 * (rig.drawScale || 1), c.r * k, c.g * k, c.b * k, 0, 0);
      }
    }
    if (info.key === 'lantern') {
      const c = rig.paper, k = 0.35 + 0.65 * night;
      if (rig.onFloor) this.quad(g.x, g.y + 0.04, g.z, 2, c.r * (0.12 + 0.3 * night), c.g * (0.12 + 0.3 * night), c.b * (0.12 + 0.3 * night), 0, 0);
      const t = rig.lanternAt;
      this.quad(t.x, t.y, t.z, 1.2, c.r * 0.5 * k, c.g * 0.5 * k, c.b * 0.5 * k, 0, 1);
    }
  }
  quad(x, y, z, size, r, g, b, a, kind) {
    if (this.nfx >= this.max * FX) return;
    const i = this.nfx++;
    this.fxAt.array.set([x, y, z, size], i * 4);
    this.fxCol.array.set([r, g, b, a], i * 4);
    this.fxKind.array[i] = kind;
  }
  end() {
    for (const r of this.extra) this.draw(r); // (rigs shown by hand: tests and stills)
    this.mesh.geometry.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n) {
      this.tex.needsUpdate = true;
    }
    this.fx.geometry.instanceCount = this.nfx;
    this.fx.visible = this.nfx > 0;
    if (this.nfx) {
      for (const a of [this.fxAt, this.fxCol, this.fxKind]) {
        a.needsUpdate = true;
        a.addUpdateRange(0, this.nfx * a.itemSize);
      }
    }
  }
}
const sph = new THREE.Sphere(new THREE.Vector3(), 3);
const _grow = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _m3 = new THREE.Matrix4(), _m4 = new THREE.Matrix4();
export function writeRows(D, o, m) {
  const e = m.elements; // column-major
  D[o] = e[0]; D[o + 1] = e[4]; D[o + 2] = e[8]; D[o + 3] = e[12];
  D[o + 4] = e[1]; D[o + 5] = e[5]; D[o + 6] = e[9]; D[o + 7] = e[13];
  D[o + 8] = e[2]; D[o + 9] = e[6]; D[o + 10] = e[10]; D[o + 11] = e[14];
}

// ---------------------------------------------------------------- one avatar's animation
const DOWN = new THREE.Vector3(0, -1, 0);
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _s = new THREE.Vector3(), _m = new THREE.Matrix4(), _n = new THREE.Matrix4(), _inv = new THREE.Matrix4();
const EMOTE_TIME = [2.0, 1.3, 2.2, 2.6]; // ♪ dance, ！ surprise, ？ tilt, ♥ wave

export class AvatarRig {
  constructor(key = DEFAULT_AVATAR, colour = '#ff8a3d', sys = null) {
    this.sys = sys;
    this.mats = Array.from({ length: PARTS }, () => new THREE.Matrix4());
    this.rootMatrix = new THREE.Matrix4();
    this.bodyMatrix = new THREE.Matrix4();
    this.ground = new THREE.Vector3();
    this.lanternAt = new THREE.Vector3();
    this.colour = new THREE.Color();
    this.paper = new THREE.Color();
    this.visible = false;
    this.onFloor = true;
    this.height = 0;
    this.setLook(key, colour);
    this.reset();
  }
  setLook(key, colour) {
    this.key = avatarKey(key);
    this.model = (this.sys || avatarSystem(null)).model(this.key);
    this.colour.set(colour);
    this.paper.setRGB(1, 0.93, 0.8).lerp(this.colour, 0.45);
  }
  reset() {
    this.t = Math.random() * 100;
    this.h = null; // heading
    this.v = 0; // ground speed (smoothed)
    this.vx = this.vz = 0;
    this.phase = 0;
    this.run = 0;
    this.lean = 0;
    this.idle = 0;
    this.sit = 0;
    this.air = 0;
    this.vy = 0;
    this.emoteK = -1;
    this.emoteT = 0;
    this.blinkT = 2 + Math.random() * 3;
    this.blink = 0;
    this.lookYaw = 0;
    this.glance = 0;
    this.glanceT = 3;
    this.bumpT = 9;
    this.bumpDir = [0, 0];
    this.wob = [0, 0, 0, 0]; // pitch, roll and their rates (the daruma's wobble, everyone's lean)
    this.lastV = [0, 0];
    this.rideRoll = 0;
  }
  emote(k) {
    if (k < 0 || k > 3) return;
    this.emoteK = k;
    this.emoteT = 0;
    this.idle = 0;
  }
  // a car came at us from (dx, dz) (unit, the way it pushes): hop aside
  bump(dx, dz) {
    if (this.bumpT < 1.2) return;
    this.bumpT = 0;
    this.bumpDir = [dx, dz];
    this.idle = 0;
  }
  get busy() {
    return this.emoteK >= 0;
  }

  // in: { x, y (feet), z, vx, vy, vz, look (where the player looks, yaw), ground (on the ground),
  //       ride: Matrix4 of the sword (null on foot), turn (the sword's roll), seat: [x, y, z, scale] in the ride's
  //       frame instead of the sword's standing place }
  update(dt, s) {
    dt = Math.min(dt, 0.1);
    this.t += dt;
    const sp = Math.hypot(s.vx, s.vz);
    const riding = !!s.ride;
    this.riding = riding;
    // speed, heading (toward where it goes), the turn and the lean into it
    this.v += ((riding ? 0 : sp) - this.v) * damp(10, dt);
    if (this.h === null) this.h = s.look ?? 0;
    let turn = 0;
    if (!riding && sp > 0.35) {
      const want = Math.atan2(s.vx, -s.vz), d = wrap(want - this.h), step = d * damp(9, dt);
      this.h = wrap(this.h + step);
      turn = step / Math.max(dt, 1e-3);
    }
    if (riding) this.h = 0;
    this.lean += (clamp(-turn * this.v * 0.035, -0.35, 0.35) - this.lean) * damp(8, dt);
    // acceleration in the body's frame drives the wobble (pitch forward when speeding up)
    const ax = (s.vx - this.lastV[0]) / Math.max(dt, 1e-3), az = (s.vz - this.lastV[1]) / Math.max(dt, 1e-3);
    this.lastV[0] = s.vx;
    this.lastV[1] = s.vz;
    const fwd = clamp(ax * Math.sin(this.h) - az * Math.cos(this.h), -30, 30);
    const daruma = this.key === 'daruma';
    const K = daruma ? 55 : 160, C = daruma ? 2.6 : 16, G = daruma ? 0.012 : 0.004;
    const w = this.wob;
    w[2] += (-K * w[0] - C * w[2] + (riding ? 0 : fwd * G * K)) * dt;
    w[3] += (-K * w[1] - C * w[3] - (riding ? (s.turn || 0) * 0.4 * K : turn * this.v * G * 0.5 * K)) * dt;
    w[0] = clamp(w[0] + w[2] * dt, -0.5, 0.5);
    w[1] = clamp(w[1] + w[3] * dt, -0.5, 0.5);
    // the gait
    const cad = this.cadence(this.v);
    this.phase += cad * dt;
    this.run += ((this.v > 3.8 ? 1 : 0) - this.run) * damp(5, dt);
    // off the ground (a jump, a fall): not while riding
    this.vy = s.vy || 0;
    this.air = !riding && !s.ground ? this.air + dt : 0;
    // idle: sitting down after 20 s still
    const still = !riding && this.v < 0.15 && this.air === 0 && this.emoteK < 0;
    this.idle = still ? this.idle + dt : 0;
    this.sit += ((this.idle > 20 ? 1 : 0) - this.sit) * damp(this.idle > 20 ? 2.5 : 8, dt);
    // emotes
    if (this.emoteK >= 0) {
      this.emoteT += dt;
      if (this.emoteT > EMOTE_TIME[this.emoteK]) this.emoteK = -1;
    }
    this.bumpT += dt;
    // blinking and looking round
    this.blinkT -= dt;
    if (this.blinkT < 0) {
      this.blinkT = 2 + Math.random() * 3.5;
      this.blink = 0.16;
    }
    this.blink = Math.max(0, this.blink - dt);
    this.glanceT -= dt;
    if (this.glanceT < 0) {
      this.glanceT = 2.5 + Math.random() * 4;
      this.glance = Math.random() < 0.4 ? 0 : (Math.random() - 0.5) * 1.3;
    }
    const lookRel = s.look === undefined || riding ? 0 : clamp(wrap(s.look - this.h), -0.9, 0.9) * 0.75;
    const target = this.v > 1 ? 0 : (still ? lookRel * 0.6 + this.glance * 0.5 : lookRel * 0.5);
    this.lookYaw += (target - this.lookYaw) * damp(4, dt);
    this.rideRoll += ((s.turn || 0) - this.rideRoll) * damp(5, dt);
    this.compose(s);
  }
  // gait cycles per second at ground speed v (m/s), from the stride each model can take
  cadence(v) {
    if (v < 0.05) return 0;
    switch (this.key) {
      case 'shiba': {
        const run = v > 3.8, duty = run ? 0.32 : 0.55, sweep = run ? 0.32 : Math.min(0.27, 0.08 + 0.09 * v);
        return v / (sweep / duty);
      }
      case 'fox': {
        const run = v > 3.8, duty = run ? 0.3 : 0.6, sweep = run ? 0.3 : Math.min(0.22, 0.07 + 0.07 * v);
        return v / (sweep / duty);
      }
      case 'cat': return 1.6 + 0.28 * v; // hops
      case 'daruma': return v / (0.45 + 0.06 * v); // rocks
      default: return 0.6 + 0.2 * v;
    }
  }

  // the matrices: root, then each part about its pivot
  compose(s) {
    const info = this.model, piv = info.pivots, P = info.parts;
    const pose = POSES[this.key] ? POSES[this.key](this) : { root: {}, parts: {} };
    const r = pose.root;
    // where it stands: the ground frame (position and heading), or on the sword
    const G = _m;
    const bumpK = this.bumpT < 0.7 ? this.bumpT / 0.7 : 1;
    const hop = this.bumpT < 0.7 ? Math.sin(Math.PI * bumpK) * 0.45 : 0;
    const off = s.remote && this.bumpT < 0.7 ? ease(bumpK) * 0.9 : 0; // others' avatars: the hop is drawn here; ours really moves
    this.scale = 1;
    if (s.ride) {
      const r = s.seat || RIDE[this.key] || [0, 0.03, -0.45, 1]; // (s.seat: where it sits instead, e.g. a mecha's cockpit: src/mecha.js)
      this.scale = r[3];
      G.copy(s.ride).multiply(_n.makeTranslation(r[0], r[1], r[2])).multiply(_n.makeScale(r[3], r[3], r[3]));
    } else {
      G.makeRotationY(-this.h).setPosition(s.x + this.bumpDir[0] * off, s.y, s.z + this.bumpDir[1] * off);
    }
    this.ground.setFromMatrixPosition(G);
    // the shadow stays on the floor it left from (a jump), for a couple of metres
    if (s.ride) this.onFloor = false;
    else {
      if (this.air < 0.05 || this.floorY === undefined || s.y < this.floorY) this.floorY = s.y;
      this.onFloor = s.y - this.floorY < 2.5;
      this.ground.y = this.floorY;
    }
    // the body frame: lifted, pitched and rolled about the root pivot, squashed
    const rp = piv.body;
    const y = (r.y || 0) + hop;
    this.height = y + (s.ride ? 0 : s.y - this.floorY);
    _e.set((r.pitch || 0) + this.wob[0] * (this.key === 'daruma' ? 1 : 0.4), r.yaw || 0, (r.roll || 0) + this.lean + this.wob[1] * (this.key === 'daruma' ? 1 : 0.4) + (this.bumpT < 0.7 ? -Math.sin(Math.PI * bumpK) * 0.5 * Math.sign(this.bumpDir[0] * Math.cos(this.h) + this.bumpDir[1] * Math.sin(this.h)) : 0), 'YXZ');
    _q.setFromEuler(_e);
    const sq = r.squash || 1;
    // B0: the body's frame; B: the same, squashed (breathing, landing). Legs hang from B0, so they reach their feet.
    const B0 = this.bodyMatrix.copy(G)
      .multiply(_n.makeTranslation(rp[0], rp[1] + y, rp[2]))
      .multiply(_inv.makeRotationFromQuaternion(_q));
    const B = this.rootMatrix.copy(B0)
      .multiply(_n.makeScale(1 / Math.sqrt(sq), sq, 1 / Math.sqrt(sq)))
      .multiply(_n.makeTranslation(-rp[0], -rp[1], -rp[2]));
    B0.multiply(_n.makeTranslation(-rp[0], -rp[1], -rp[2]));
    for (const m of this.mats) m.copy(B);
    // the parts
    for (const [name, idx] of Object.entries(P)) {
      const p = pose.parts[name];
      if (!p || idx === P.body) continue;
      const pv = piv[name];
      const parent = p.parent !== undefined ? this.mats[P[p.parent]] : B;
      const out = this.mats[idx];
      if (p.foot) {
        // a leg reaching for its foot: p.foot is in the ground frame (G); the leg's rest length is p.len
        const hip = _v.set(pv[0], pv[1], pv[2]).applyMatrix4(B0); // world
        const d = _w.set(p.foot[0], p.foot[1], p.foot[2]).applyMatrix4(G).sub(hip);
        const len = d.length() / (this.scale || 1) || 1e-4;
        d.transformDirection(_inv.copy(B0).invert()); // into the body's frame (unit length)
        _q.setFromUnitVectors(DOWN, d);
        const k = clamp(len / p.len, 0.5, 1.6);
        out.copy(B0).multiply(_n.makeTranslation(pv[0], pv[1], pv[2])).multiply(_inv.makeRotationFromQuaternion(_q)).multiply(_n.makeScale(1, k, 1)).multiply(_n.makeTranslation(-pv[0], -pv[1], -pv[2]));
        continue;
      }
      const t = p.t || [0, 0, 0], rr = p.r || [0, 0, 0], sc = p.s || [1, 1, 1];
      _e.set(rr[0], rr[1], rr[2], 'YXZ');
      _q.setFromEuler(_e);
      out.copy(parent).multiply(_n.makeTranslation(pv[0] + t[0], pv[1] + t[1], pv[2] + t[2])).multiply(_inv.makeRotationFromQuaternion(_q)).multiply(_n.makeScale(sc[0], sc[1], sc[2])).multiply(_n.makeTranslation(-pv[0], -pv[1], -pv[2]));
    }
    if (this.key === 'lantern') this.lanternAt.set(0, 1.9, 0).applyMatrix4(B);
    this.visible = true;
  }
}

// where each stands on the sword (in the sword's frame: the blade along -z from the guard at 0; scaled 1.25)
const RIDE = { shiba: [0, 0.025, -0.55, 1], cat: [0, 0.025, -0.5, 1], daruma: [0, 0.025, -0.55, 1], fox: [0, 0.025, -0.45, 1], lantern: [0, 0.32 - 1.9 * 0.7, 0.2, 0.7] };

// ---------------------------------------------------------------- the poses
// Each returns { root: { y, pitch, roll, yaw, squash }, parts: { name: { r: [x, y, z] euler, t, s, parent } or
// { foot: [x, y, z] in the ground frame, len } } } from the rig's state.

// where a foot is in its cycle: planted (moving back at the ground's speed, relative to the hip) for `duty`
// of the cycle, then lifted and swung forward. Returns [z offset, lift]
function footCycle(ph, duty, sweep, lift) {
  const f = ph - Math.floor(ph);
  if (f < duty) return [-sweep / 2 + sweep * (f / duty), 0];
  const s = (f - duty) / (1 - duty);
  return [sweep / 2 - sweep * ease(s), lift * Math.sin(Math.PI * s)];
}
// emote envelope: 0 -> 1 -> 0 over the emote, with in/out of `edge` seconds
function env(a, k, edge = 0.25) {
  if (a.emoteK !== k) return 0;
  const T = EMOTE_TIME[k], t = a.emoteT;
  return ease(Math.min(t / edge, (T - t) / edge, 1));
}
const breathe = (a, rate = 1.6, k = 0.015) => 1 + Math.sin(a.t * rate * 2 * Math.PI / 3) * k;

const POSES = {
  shiba(a) {
    const v = a.v, run = a.run, moving = Math.min(1, v / 0.4);
    const duty = 0.55 + (0.32 - 0.55) * run;
    const sweep = run > 0.5 ? 0.32 : Math.min(0.27, 0.08 + 0.09 * v);
    const off = { fl: 0 + 0.0 * run, br: 0 + 0.62 * run, fr: 0.5 - 0.42 * run, bl: 0.5 + 0.05 * run }; // trot -> gallop
    const ph = a.phase;
    const sit = Math.max(a.sit, env(a, 3) * 0.85), air = a.air > 0.06 ? 1 : 0;
    const surprise = env(a, 1), dance = env(a, 0), tilt = env(a, 2), wave = env(a, 3);
    // body: trot bob, gallop rock, sit pitched up and lowered at the back
    let y = moving * (run > 0.5 ? 0.035 * Math.max(0, Math.sin(2 * Math.PI * ph)) : -0.012 * Math.cos(4 * Math.PI * ph));
    let pitch = run * 0.1 * Math.sin(2 * Math.PI * ph + 0.6) * moving - sit * 0.42;
    y += -sit * 0.07 + surprise * 0.22 * Math.sin(Math.min(1, a.emoteT / 0.55) * Math.PI) + dance * 0.12 * Math.abs(Math.sin(a.emoteT * 2 * Math.PI));
    if (air) pitch += clamp(-a.vy * 0.03, -0.25, 0.25);
    if (a.riding) pitch += -0.08;
    const roll = dance * 0.2 * Math.sin(a.emoteT * 4 * Math.PI);
    const yaw = dance * a.emoteT / EMOTE_TIME[0] * Math.PI * 2;
    const parts = {};
    const legs = { fl: [-0.09, -0.15], fr: [0.09, -0.15], bl: [-0.09, 0.17], br: [0.09, 0.17] };
    for (const [n, [x, z]] of Object.entries(legs)) {
      const back = z > 0;
      let [dz, lift] = moving > 0.01 ? footCycle(ph + off[n], duty, sweep, run > 0.5 ? 0.09 : 0.06) : [0, 0];
      dz *= moving;
      lift *= moving;
      let foot = [x, lift, z + dz];
      if (back && sit > 0.01) foot = [x * 1.25, 0, z - 0.12 * sit + dz * (1 - sit)];
      if (!back && sit > 0.01) foot = [x, 0, z - 0.06 * sit + dz * (1 - sit)];
      if (air) foot = [x, 0.14 + (a.vy > 0 ? 0.05 : -0.04), z + (back ? 0.09 : -0.09) * (a.vy > 0 ? 1 : -0.6)];
      if (a.riding) foot = [x * 1.4, 0, z * 1.25];
      parts[n] = { foot, len: 0.3 };
    }
    // the greeting: sitting, the right front paw up and waving
    if (wave > 0.01) parts.fr = { r: [-1.9 * wave + 0.35 * wave * Math.sin(a.emoteT * 9), 0, 0.2 * wave] };
    const wag = a.riding ? 0.5 * Math.sin(a.t * 16) : (0.25 + 0.5 * moving + 0.6 * (dance + wave)) * Math.sin(a.t * (6 + 10 * Math.max(moving, dance, wave)));
    parts.tail = { r: [a.riding ? 0.5 : 0, 0, wag * 0.6] };
    const blink = a.blink > 0 ? 0.12 : 1;
    parts.head = { r: [sit * 0.38 - 0.08 * moving * run + (air ? 0.15 : 0) + Math.sin(a.t * 1.1) * 0.03 * (1 - moving), a.lookYaw + dance * 0.2 * Math.sin(a.emoteT * 6), tilt * 0.45 * Math.sin(Math.min(1, a.emoteT / 0.4) * Math.PI / 2)] };
    parts.eyes = { parent: 'head', s: [1 + surprise * 0.35, blink * (1 + surprise * 0.45), 1] };
    parts.ears = { parent: 'head', r: [a.riding || run > 0.5 ? 0.45 : surprise * -0.25, 0, 0], s: [1, 1 + surprise * 0.15, 1] };
    parts.scarf = { r: [a.riding ? 0.12 + 0.05 * Math.sin(a.t * 20) : 0, 0, 0] };
    return { root: { y, pitch, roll, yaw, squash: breathe(a) }, parts };
  },

  cat(a) {
    const v = a.v, moving = Math.min(1, v / 0.4), ph = a.phase;
    const surprise = env(a, 1), dance = env(a, 0), tilt = env(a, 2), wave = env(a, 3);
    const sit = a.sit;
    // hops: both feet together; on the ground for `duty` of each hop, flying (an arc) the rest
    const duty = 0.3, f = ph - Math.floor(ph);
    const hopH = Math.min(0.22, 0.06 + 0.035 * v);
    let y = moving > 0.01 && f >= duty ? hopH * Math.sin(Math.PI * (f - duty) / (1 - duty)) * moving : 0;
    const land = moving > 0.01 && f < duty ? Math.sin(Math.PI * f / duty) : 0; // squash while pushing off
    const stride = v / Math.max(a.cadence(v), 0.1); // m per hop
    // on the ground the feet stay put: they move back under the body at its speed
    let dz = 0;
    if (moving > 0.01) dz = f < duty ? (-stride * duty / 2 + stride * duty * (f / duty)) : stride * duty / 2 - stride * duty * ease((f - duty) / (1 - duty));
    y += surprise * 0.25 * Math.sin(Math.min(1, a.emoteT / 0.5) * Math.PI) + dance * 0.1 * Math.abs(Math.sin(a.emoteT * 2 * Math.PI));
    const waddle = (1 - moving) * 0 + dance * 0.18 * Math.sin(a.emoteT * 4 * Math.PI);
    let pitch = moving * (f >= duty ? -0.12 : 0.08) - sit * 0.05;
    if (a.air > 0.06) pitch = clamp(-a.vy * 0.03, -0.3, 0.3);
    const parts = {};
    for (const [n, x] of [['fl', -0.1], ['fr', 0.1]]) {
      let foot = [x, 0, -0.02 + dz * moving];
      if (moving > 0.01 && f >= duty) foot[1] = 0.04 * Math.sin(Math.PI * (f - duty) / (1 - duty)) * moving + y * 0.5; // tucked in the air
      if (a.air > 0.06) foot = [x, 0.1, a.vy > 0 ? 0.04 : -0.06];
      if (sit > 0.01) foot = [x * 1.1, 0, -0.02 - 0.12 * sit];
      if (a.riding) foot = [x * 1.3, 0, -0.02];
      parts[n] = { foot, len: 0.16 };
    }
    // the beckoning paw: a slow beckon at rest, quick for the greeting; held up while moving
    const beckon = (1 - moving) * (0.5 + 0.5 * Math.sin(a.t * 3.2)) * 0.7 + wave * (0.5 + 0.5 * Math.sin(a.emoteT * 12)) * 0.9;
    parts.paw = { r: [beckon * 0.9 - 0.1 + (a.riding ? -0.4 : 0), 0, 0.1 * moving + (a.riding ? -0.6 : 0)] };
    parts.arm = { r: [0.05 * Math.sin(a.t * 1.6) + (a.riding ? 0.2 : 0), 0, a.riding ? 0.6 : 0] };
    const blink = 1;
    parts.head = { r: [Math.sin(a.t * 1.3) * 0.04 * (1 - moving) + (surprise ? -0.15 * surprise : 0), a.lookYaw, tilt * 0.4 + dance * 0.2 * Math.sin(a.emoteT * 6) + Math.sin(a.t * 0.7) * 0.05 * (1 - moving)] };
    parts.eyes = { parent: 'head', s: [1 + 0.3 * surprise, blink * (1 + 0.4 * surprise), 1] };
    parts.ears = { parent: 'head', r: [surprise * -0.2 + (a.riding ? 0.35 : 0), 0, 0] };
    parts.tail = { r: [a.riding ? 0.6 : 0.1 * Math.sin(a.t * 2), 0, Math.sin(a.t * (2.2 + 3 * moving)) * 0.3] };
    const squash = (breathe(a, 1.4, 0.02)) * (1 - 0.12 * land * moving) * (1 + 0.06 * (f >= duty ? moving : 0));
    return { root: { y: y - sit * 0.02, pitch, roll: waddle, yaw: dance * a.emoteT / EMOTE_TIME[0] * Math.PI * 2, squash }, parts };
  },

  daruma(a) {
    const v = a.v, moving = Math.min(1, v / 0.4), ph = a.phase;
    const surprise = env(a, 1), dance = env(a, 0), tilt = env(a, 2), wave = env(a, 3);
    // rocks forward and back as it goes, with a little hop at each rock, leaning in at speed
    const rock = Math.sin(2 * Math.PI * ph) * (0.16 + 0.04 * a.run) * moving;
    let y = moving * Math.abs(Math.sin(2 * Math.PI * ph)) * (0.025 + 0.05 * a.run);
    y += surprise * 0.3 * Math.sin(Math.min(1, a.emoteT / 0.55) * Math.PI) + dance * 0.08 * Math.abs(Math.sin(a.emoteT * 2 * Math.PI));
    // the bow (greeting): two nods forward; the dance: a roly-poly sway
    const bow = wave * 0.45 * Math.max(0, Math.sin(a.emoteT * Math.PI * 2 / 1.1));
    const pitch = -rock * 0.6 + 0.12 * moving * (0.5 + a.run) + bow + (a.air > 0.06 ? clamp(-a.vy * 0.02, -0.2, 0.2) : 0) + Math.sin(a.t * 0.9) * 0.03 * (1 - moving);
    const roll = rock * 0.5 + dance * 0.35 * Math.sin(a.emoteT * 2 * Math.PI) + tilt * 0.3 + Math.sin(a.t * 1.3) * 0.03 * (1 - moving) + (a.riding ? 0.12 * Math.sin(a.t * 2.5) : 0);
    // dozing when it has sat still a long time: eyes shut, a slow sway
    const doze = a.sit;
    const blink = a.blink > 0 || doze > 0.5 ? 0.1 : 1;
    const parts = { eyes: { s: [1 + surprise * 0.3, blink * (1 + surprise * 0.3), 1] } };
    return { root: { y, pitch: pitch + doze * 0.08 * Math.sin(a.t * 0.8), roll, yaw: dance * a.emoteT / EMOTE_TIME[0] * Math.PI * 2, squash: breathe(a, 1.2, 0.01) * (1 - 0.06 * surprise) }, parts };
  },

  fox(a) {
    const v = a.v, run = a.run, moving = Math.min(1, v / 0.4), ph = a.phase;
    const surprise = env(a, 1), dance = env(a, 0), tilt = env(a, 2), wave = env(a, 3);
    const duty = 0.6 + (0.3 - 0.6) * run, sweep = run > 0.5 ? 0.3 : Math.min(0.22, 0.07 + 0.07 * v);
    const sit = a.sit;
    let y = moving * (run > 0.5 ? 0.05 * Math.max(0, Math.sin(4 * Math.PI * ph)) : 0.018 * Math.abs(Math.sin(2 * Math.PI * ph)));
    y += surprise * 0.25 * Math.sin(Math.min(1, a.emoteT / 0.55) * Math.PI) + dance * 0.1 * Math.abs(Math.sin(a.emoteT * 2 * Math.PI));
    y -= sit * 0.15;
    let pitch = moving * (0.05 + 0.12 * run);
    if (a.air > 0.06) pitch += clamp(-a.vy * 0.02, -0.2, 0.2);
    const roll = moving * 0.05 * Math.sin(2 * Math.PI * ph) + dance * 0.2 * Math.sin(a.emoteT * 4 * Math.PI);
    const parts = {};
    for (const [n, x, o] of [['ll', -0.09, 0], ['rl', 0.09, 0.5]]) {
      let [dz, lift] = moving > 0.01 ? footCycle(ph + o, duty, sweep, run > 0.5 ? 0.1 : 0.06) : [0, 0];
      let foot = [x, lift * moving, dz * moving];
      if (sit > 0.01) foot = [x * 1.5, 0.0, -0.2 * sit];
      if (a.air > 0.06) foot = [x, 0.08, a.vy > 0 ? -0.06 : 0.04];
      if (a.riding) foot = [x * 2.2, 0, x * 0.6];
      parts[n] = { foot, len: 0.22 };
    }
    // arms swing against the legs; out for balance on the sword; one waves overhead for the greeting
    const swing = moving * Math.sin(2 * Math.PI * ph) * (0.5 + 0.4 * run);
    const up = a.air > 0.06 && a.vy < 0 ? 1 : 0;
    parts.la = { r: [swing, 0, -0.1 - (a.riding ? 1.1 : 0) - up * 0.9 - surprise * 1.2 - dance * (0.8 + 0.4 * Math.sin(a.emoteT * 8))] };
    parts.ra = { r: [-swing, 0, 0.1 + (a.riding ? 1.1 : 0) + up * 0.9 + surprise * 1.2 + wave * (2.5 + 0.35 * Math.sin(a.emoteT * 10)) + dance * (0.8 + 0.4 * Math.sin(a.emoteT * 8 + 1))] };
    parts.head = { r: [-0.06 * moving * run + Math.sin(a.t * 1.2) * 0.03 * (1 - moving) + (surprise ? -0.15 * surprise : 0) + wave * 0.1, a.lookYaw, tilt * 0.42 + Math.sin(2 * Math.PI * ph) * 0.05 * moving] };
    parts.eyes = { parent: 'head', s: [1, a.blink > 0 ? 0.15 : 1 + surprise * 0.5, 1] };
    parts.tail = { r: [(a.riding ? 0.5 : 0) + 0.15 * run * moving, 0, Math.sin(a.t * (2.5 + 6 * moving)) * (0.25 + 0.15 * moving)] };
    return { root: { y, pitch, roll, yaw: dance * a.emoteT / EMOTE_TIME[0] * Math.PI * 2, squash: breathe(a, 1.5, 0.012) }, parts };
  },

  lantern(a) {
    const v = a.v, moving = Math.min(1, v / 0.4);
    const surprise = env(a, 1), dance = env(a, 0), tilt = env(a, 2), wave = env(a, 3);
    const bob = Math.sin(a.t * (2 + v * 1.6)) * (0.04 + 0.015 * v);
    return {
      root: {
        y: bob + surprise * 0.3 * Math.sin(Math.min(1, a.emoteT / 0.5) * Math.PI) - a.sit * 0.25 + wave * 0.12 * Math.sin(a.emoteT * 6),
        pitch: Math.min(0.25, v * 0.03) * moving + wave * 0.2 * Math.sin(a.emoteT * 5),
        roll: Math.sin(a.t * 1.3) * 0.05 + tilt * 0.3,
        yaw: dance * a.emoteT / EMOTE_TIME[0] * Math.PI * 4,
      },
      parts: {},
    };
  },
};

// ---------------------------------------------------------------- thumbnails and the picker
let thumbs = null;
// one picture per pickable avatar (data URLs), drawn once with a small renderer of its own
export function avatarThumbnails(size = 96, colour = '#ff8a3d') {
  if (thumbs && thumbs.colour === colour) return thumbs.urls;
  const urls = {};
  try {
    const canvas = document.createElement('canvas');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(size, size, false);
    renderer.setClearColor(0x000000, 0);
    const sys = new AvatarSystem(null, { plain: true, max: 1 });
    const scene = new THREE.Scene();
    scene.add(sys.mesh);
    const cam = new THREE.PerspectiveCamera(28, 1, 0.05, 50);
    for (const key of PICKABLE) {
      const rig = new AvatarRig(key, colour, sys);
      rig.reset();
      rig.t = 0.6;
      rig.blinkT = 9;
      rig.h = -0.6; // three quarters, facing the camera (which looks from the north, -z)
      rig.update(0, { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ground: true });
      sys.begin(null);
      sys.draw(rig);
      sys.end();
      const info = sys.model(key), h = key === 'lantern' ? 0.85 : info.height;
      const cy = key === 'lantern' ? 1.9 : h * 0.5;
      cam.position.set(0, cy + h * 0.3, -h * 2.5);
      cam.lookAt(0, cy, 0);
      renderer.render(scene, cam);
      urls[key] = canvas.toDataURL('image/png');
    }
    sys.mesh.geometry.dispose();
    sys.mesh.material.dispose();
    sys.tex.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  } catch (e) {
    console.warn('avatars: no thumbnails', e);
  }
  thumbs = { colour, urls };
  return urls;
}

// A row of avatar buttons. current: the chosen key; onPick(key); lang: 'zh' | 'ja' | 'en'.
export function avatarPicker(current, onPick, lang = 'zh', colour) {
  const row = document.createElement('span');
  row.className = 'av-pick';
  styleOnce();
  const urls = avatarThumbnails(64, colour);
  for (const key of PICKABLE) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.key = key;
    b.title = AVATAR_NAMES[key][lang] || AVATAR_NAMES[key].zh;
    if (urls[key]) {
      const img = document.createElement('img');
      img.src = urls[key];
      img.alt = b.title;
      b.append(img);
    } else b.textContent = b.title;
    b.classList.toggle('on', key === avatarKey(current));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      for (const o of row.children) o.classList.toggle('on', o === b);
      onPick(key);
    });
    row.append(b);
  }
  return row;
}
function styleOnce() {
  if (document.getElementById('av-pick-style')) return;
  const s = document.createElement('style');
  s.id = 'av-pick-style';
  s.textContent = `.av-pick { display: inline-flex; gap: 4px; vertical-align: middle; }
.av-pick button { width: 40px; height: 40px; padding: 0; border-radius: 10px; border: 2px solid transparent; background: rgba(255,255,255,0.1); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; color: #fff; font-size: 11px; }
.av-pick button:hover { background: rgba(255,255,255,0.2); }
.av-pick button.on { border-color: #fff; background: rgba(255,255,255,0.22); }
.av-pick img { width: 36px; height: 36px; display: block; }`;
  document.head.append(s);
}

// ---------------------------------------------------------------- cars
// Is a moving car about to run into someone standing at (x, y, z)? Returns the way to hop ([dx, dz], unit:
// out of the car's path, to the nearer side) or null. cars: the traffic's ({ x, z, h, v, half }) and loose
// cars ({ x, z, h, vx, vz, len }).
export function carBump(x, y, z, cars) {
  for (const c of cars) {
    const dx = x - c.x - (c.ox || 0), dz = z - c.z - (c.oz || 0); // (ox, oz: a streamed district's traffic, main.js)
    if (dx * dx + dz * dz > 100 || Math.abs((c.y || 0) - y) > 2) continue;
    let vx = c.vx, vz = c.vz;
    if (vx === undefined) {
      vx = Math.sin(c.h) * (c.v || 0);
      vz = -Math.cos(c.h) * (c.v || 0);
    }
    const sp = Math.hypot(vx, vz);
    if (sp < 1.2) continue;
    const fx = vx / sp, fz = vz / sp, a = dx * fx + dz * fz, b = dx * -fz + dz * fx;
    const half = c.half || (c.len || 4.6) / 2;
    if (Math.abs(b) < 1.25 && a > -half && a < half + 0.6 + sp * 0.12) {
      const side = b >= 0 ? 1 : -1;
      return [-fz * side, fx * side];
    }
  }
  return null;
}
