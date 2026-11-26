// Sun shadows: one depth map of the buildings and trees around the player, seen from the sun.
//
// Everything that casts is static, so the map is only redrawn when the player has moved far enough
// that its square of coverage needs re-centring (or when they climb and need a wider area).
// Objects on layer 1 cast; every material reads the map through sunShadow() in shaders.js.

import * as THREE from 'three';
import { env } from './shaders.js';

const SIZE = 4096; // must match the texel size used in sunShadow()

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
  }

  // focus: the point to keep covered. altitude: how high the viewer is. night: 0 day .. 1 night.
  update(focus, altitude, night) {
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
