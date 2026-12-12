// Sun shadows: one depth map of the buildings and trees around the player, seen from the sun.
//
// Everything that casts is static, so the map is only redrawn when the player has moved far enough
// that its square of coverage needs re-centring (or when they climb and need a wider area).
// Objects on layer 1 cast; every material reads the map through sunShadow() in shaders.js.
//
// The contact map (ContactMap below) rides along: it is drawn with the same switch (graphics.shadows) and
// from the same call, so the lowest preset, which has no shadows, has none of it either.

import * as THREE from 'three';
import { env, contactState } from './shaders.js';

const SIZE = 4096; // must match the texel size used in sunShadow()

// ---- the contact map: the buildings (layer 2) seen from straight above, blurred, around the player.
// Drawn once and redrawn only when the player has moved a quarter of its width, climbs into or out of the
// wide view, or the districts drawn change (contactState). It is fixed to the world (its corner snapped to
// a whole number of texels), so the same spot always reads the same value: nothing in it moves with the
// camera, flickers or crawls, and a redraw changes nothing where the old and new maps overlap.
// What contactAO() in shaders.js reads: r how much building lies within a few metres, g within some 12 m,
// b their mean height (/ 128 m, x g).
const C_RES = 2048;
const C_NEAR = 3, C_WIDE = 12; // the blurs' sigma, m
const C_TOP = 128;             // m: the height that reads 1
export const CONTACT_LAYER = 2;
const QUAD_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;
class ContactMap {
  constructor(renderer, scene) {
    this.renderer = renderer;
    this.scene = scene;
    const opts = { type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false };
    this.final = new THREE.WebGLRenderTarget(C_RES, C_RES, { ...opts, depthBuffer: true });
    this.across = new THREE.WebGLRenderTarget(C_RES, C_RES, { ...opts, depthBuffer: false });
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 4000);
    this.camera.layers.set(CONTACT_LAYER);
    this.camera.up.set(0, 0, -1); // looking down with north up: +x right, -z up
    // the buildings themselves: r 1 where there is one (2.5 m or more tall), g its height
    this.footprint = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying float vY;
        void main() {
          vec3 p = position;
          #ifdef USE_INSTANCING
            p = (instanceMatrix * vec4(p, 1.0)).xyz;
          #endif
          vec4 wp = modelMatrix * vec4(p, 1.0);
          vY = wp.y;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */ `
        varying float vY;
        // (a roof under about 2.5 m is no wall to stand by: slabs over underground malls and stations, kiosks)
        void main() { gl_FragColor = vec4(smoothstep(1.5, 3.0, vY), clamp(vY / ${C_TOP.toFixed(1)}, 0.0, 1.0), 0.0, 1.0); }`,
    });
    // a gaussian along one axis, a narrow one for r and a wide one for g and b
    this.blur = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false,
      uniforms: { tMap: { value: null }, uStep: { value: new THREE.Vector2() }, uSig: { value: new THREE.Vector2(1, 1) }, uFirst: { value: 1 } },
      vertexShader: QUAD_VERTEX,
      fragmentShader: /* glsl */ `
        uniform sampler2D tMap;
        uniform vec2 uStep, uSig; // one texel along the axis; the two sigmas in texels
        uniform float uFirst;     // 1: reading the footprints (r coverage, g height), 0: the first pass's output
        varying vec2 vUv;
        void main() {
          float reach = ceil(uSig.y * 3.0);
          vec3 sum = vec3(0.0);
          vec2 w = vec2(0.0);
          for (float i = -reach; i <= reach; i += 1.0) {
            vec4 t = texture2D(tMap, vUv + uStep * i);
            vec3 v = uFirst > 0.5 ? vec3(t.r, t.r, t.r * t.g) : t.rgb;
            vec2 k = exp(-0.5 * i * i / (uSig * uSig));
            sum += v * vec3(k.x, k.y, k.y);
            w += k;
          }
          gl_FragColor = vec4(sum / vec3(w.x, w.y, w.y), 1.0);
        }`,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.blur);
    this.quad.frustumCulled = false;
    this.quadCam = new THREE.Camera();
    this.centre = new THREE.Vector2(1e9, 1e9);
    this.radius = 0;
    this.serial = -1;
    env.uContact.value = this.final.texture;
  }

  update(focus, altitude, enabled) {
    if (!enabled) {
      env.uContactBox.value.w = 0;
      return;
    }
    // close up 1 m a texel; from the air 2 m, over a square twice as wide
    const radius = altitude < 180 ? C_RES / 2 : C_RES;
    const texel = (2 * radius) / C_RES;
    const drift = Math.max(Math.abs(focus.x - this.centre.x), Math.abs(focus.z - this.centre.y));
    if (radius === this.radius && drift < radius * 0.25 && this.serial === contactState.serial) {
      env.uContactBox.value.w = 1;
      return;
    }
    this.radius = radius;
    this.serial = contactState.serial;
    // the corner on a grid of 32 texels: the same world spot always lands on the same texel centre
    const snap = texel * 32;
    this.centre.set(Math.round(focus.x / snap) * snap, Math.round(focus.z / snap) * snap);
    const cam = this.camera;
    cam.left = cam.bottom = -radius;
    cam.right = cam.top = radius;
    cam.position.set(this.centre.x, 2000, this.centre.y);
    cam.lookAt(this.centre.x, 0, this.centre.y);
    cam.near = 1;
    cam.far = 2100;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();

    const r = this.renderer, before = r.getRenderTarget(), clear = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha();
    const auto = r.autoClear;
    r.autoClear = true;
    r.setClearColor(0x000000, 0);
    // 1. the footprints and heights, into `final` (reused: the blur ends there)
    this.scene.overrideMaterial = this.footprint;
    r.setRenderTarget(this.final);
    r.clear();
    r.render(this.scene, cam);
    this.scene.overrideMaterial = null;
    // 2. blurred east-west into `across`, then north-south back into `final`
    const u = this.blur.uniforms;
    u.uSig.value.set(C_NEAR / texel, C_WIDE / texel);
    u.tMap.value = this.final.texture;
    u.uStep.value.set(1 / C_RES, 0);
    u.uFirst.value = 1;
    r.setRenderTarget(this.across);
    r.render(this.quad, this.quadCam);
    u.tMap.value = this.across.texture;
    u.uStep.value.set(0, 1 / C_RES);
    u.uFirst.value = 0;
    r.setRenderTarget(this.final);
    r.render(this.quad, this.quadCam);
    r.setRenderTarget(before);
    r.setClearColor(clear, alpha);
    r.autoClear = auto;
    env.uContactBox.value.set(this.centre.x - radius, this.centre.y + radius, 1 / (2 * radius), 1);
  }
}

export class SunShadow {
  constructor(renderer, scene) {
    this.renderer = renderer;
    this.scene = scene;
    const depth = new THREE.DepthTexture(SIZE, SIZE);
    // let the GPU do the depth comparison with bilinear filtering: soft edges for free
    depth.compareFunction = THREE.LessEqualCompare;
    depth.minFilter = depth.magFilter = THREE.LinearFilter;
    this.target = new THREE.WebGLRenderTarget(SIZE, SIZE, { depthTexture: depth, format: THREE.RedFormat, type: THREE.UnsignedByteType });
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2);
    this.camera.layers.set(1);
    this.material = new THREE.MeshBasicMaterial({ colorWrite: false });
    this.centre = new THREE.Vector3(1e9, 0, 1e9);
    this.radius = 0;
    this.toUv = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.enabled = true; // settings.js graphics.shadows (main.js): off, nothing is drawn or sampled
    this.stale = true; // the map needs drawing before it is next used
    env.uShadowMap.value = depth;
    this.contact = new ContactMap(renderer, scene);
  }

  // focus: the point to keep covered. altitude: how high the viewer is. night: 0 day .. 1 night.
  update(focus, altitude, night) {
    // (the contact map whatever the hour and the weather: it is the sky's light it takes away, and the lamps')
    this.contact.update(focus, altitude, this.enabled);
    const strength = this.enabled ? 0.92 * (1 - night) : 0;
    env.uShadowInfo.value.w = strength;
    // at night, under cloud or switched off nothing shows the map (sunShadow() in shaders.js does not even
    // read it): it is drawn again when something would
    // (but it is drawn once whatever the hour: a page opened at night would otherwise hand the city's
    // shaders a depth texture nothing was ever drawn into, and a real graphics card then draws no building)
    if (strength <= 0 && this.drawn) {
      this.stale = true;
      return;
    }
    const radius = altitude < 160 ? 700 : altitude < 520 ? 1300 : 2400;
    const drift = Math.max(Math.abs(focus.x - this.centre.x), Math.abs(focus.z - this.centre.z));
    // the sun moves at dusk (setNight in shaders.js): the map is redrawn from wherever it now stands
    const sun = env.uSunDir.value, turned = !this.sun || this.sun.distanceToSquared(sun) > 1e-6;
    if (!this.stale && radius === this.radius && drift < radius * 0.2 && !turned) return;
    this.stale = false;
    this.drawn = true;
    (this.sun ||= new THREE.Vector3()).copy(sun);

    this.radius = radius;
    this.centre.set(Math.round(focus.x / 20) * 20, 0, Math.round(focus.z / 20) * 20);
    const cam = this.camera, back = radius * 1.5 + 500;
    cam.left = cam.bottom = -radius;
    cam.right = cam.top = radius;
    // near and far just bracket the city inside the square (towers up to ~500 m), to keep depth precise
    cam.near = radius * 0.5 + 100;
    cam.far = radius * 2.5 + 550;
    cam.position.copy(this.centre).addScaledVector(sun, back);
    cam.lookAt(this.centre);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    env.uShadowMatrix.value.copy(this.toUv).multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
    env.uShadowInfo.value.set(this.centre.x, this.centre.z, radius, env.uShadowInfo.value.w);

    const r = this.renderer, before = r.getRenderTarget();
    this.scene.overrideMaterial = this.material;
    r.setRenderTarget(this.target);
    r.clear();
    r.render(this.scene, cam);
    r.setRenderTarget(before);
    this.scene.overrideMaterial = null;
  }
}
