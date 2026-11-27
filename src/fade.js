// A district or tile that streams in (or out) dissolves over about a second instead of popping, and what it
// replaces (the far city's buildings under it) dissolves the other way at the same moment, pixel for pixel:
// every pixel shows either the new picture or the old one, never both and never neither, so there is no
// flash of empty ground and no doubled building in between.
//
// How: while a fade runs, the materials it touches get a variant of their shader with one line at the top of
// main(), a screen-door test against a fixed per-pixel noise (interleaved gradient noise). The new side is
// drawn where noise < v, the old side where noise >= v, v going 0 -> 1 (or 1 -> 0 for a leaving group).
// When the fade ends each material goes back to its own program. three.js keeps every program a material has
// used, so after the first fade of each kind of material switching back and forth costs nothing; that first
// time the variant is compiled off the main thread (compileAsync) before the fade starts.
//
// Only materials used by nothing outside the fading group are touched (a material shared with what is already
// showing would make that dissolve too); those few pop as before. The old side's buildings share one
// material with every other far building, so they are drawn with a material of their own while they fade
// (made by the caller: the same shader, so the same program). Shadows are not dissolved.

import * as THREE from 'three';

const LINE = /void\s+main\s*\(\s*\)\s*\{/;
const HEAD = /* glsl */ `uniform vec2 uFade; // x: how far the fade is (0..1); y: +1 the side coming in, -1 the side going
float fadeNoise() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); }
`;
const TEST = /* glsl */ `
  if ((uFade.y > 0.0) != (fadeNoise() < uFade.x)) discard;
`;

// Give a material the dissolving variant (sign +1: the side coming in; -1: the side going). Returns its uniform.
export function fadeMaterial(material, sign = 1) {
  if (material.userData.fade) {
    material.userData.fade.u.value.y = sign;
    return material.userData.fade.u;
  }
  const u = { value: new THREE.Vector2(0, sign) };
  const own = material.onBeforeCompile, key = material.customProgramCacheKey();
  material.userData.fade = { u, own, ownKey: material.customProgramCacheKey };
  material.onBeforeCompile = function (shader, renderer) {
    own.call(this, shader, renderer);
    if (!LINE.test(shader.fragmentShader)) return;
    shader.uniforms.uFade = u;
    shader.fragmentShader = HEAD + shader.fragmentShader.replace(LINE, (m) => m + TEST);
  };
  material.customProgramCacheKey = () => key + '|fade';
  material.needsUpdate = true;
  return u;
}
// Back to the material's own program.
export function unfadeMaterial(material) {
  const f = material.userData.fade;
  if (!f) return;
  material.onBeforeCompile = f.own;
  material.customProgramCacheKey = f.ownKey;
  delete material.userData.fade;
  material.needsUpdate = true;
}

const materialsOf = (o) => [].concat(o.material || []);

export class Fader {
  // renderer, scene, camera: for compiling the variants ahead of a fade
  constructor(renderer, scene, camera, seconds = 1) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.seconds = seconds;
    this.jobs = [];
    this.log = [];
  }
  // the materials of root that nothing outside it uses
  own(root) {
    const inside = new Set(), outside = new Set();
    root.traverse((o) => { for (const m of materialsOf(o)) inside.add(m); });
    const walk = (o) => {
      if (o === root) return;
      for (const m of materialsOf(o)) outside.add(m);
      for (const c of o.children) walk(c);
    };
    walk(this.scene);
    return [...inside].filter((m) => !outside.has(m) && !m.userData.noFade);
  }
  // Before root is shown (or before it leaves): give its own materials the variant, at v (0: not drawn yet,
  // 1: drawn whole), and compile what is new without stopping the game. root need not be in the scene yet.
  async prepare(root, v = 0) {
    const t0 = performance.now();
    const mats = this.own(root);
    const us = mats.map((m) => fadeMaterial(m, 1));
    for (const u of us) u.value.x = v;
    const was = root.visible;
    root.visible = true;
    try {
      // (compiled for drawing into a render target, as the game draws (post.js): a program for the screen
      // differs in its output colour space and tone mapping, and would be compiled again, at once, on first use)
      const before = this.renderer.getRenderTarget();
      this.target ||= new THREE.WebGLRenderTarget(4, 4);
      this.renderer.setRenderTarget(this.target);
      const done = this.renderer.compileAsync ? this.renderer.compileAsync(root, this.camera, this.scene) : null;
      this.renderer.setRenderTarget(before);
      if (done) await done;
    } catch (err) {
      console.warn('fade compile', err);
    }
    root.visible = was;
    this.log.push([Math.round(t0), `prepared ${root.name}: ${mats.length} materials in ${Math.round(performance.now() - t0)} ms`]);
    return { root, mats, us };
  }
  // Run a fade. prepared: what prepare() gave; dir: +1 coming in (v 0 -> 1), -1 going (v 1 -> 0);
  // olds: [{ mesh, material }] the other side (meshes that dissolve the opposite way, each drawn with the
  // given material while it does); done(): when it is over (the materials are back to their own by then).
  start(prepared, { dir = 1, olds = [], done = () => {} } = {}) {
    const job = { ...prepared, dir, v: dir > 0 ? 0 : 1, olds: [], done };
    for (const { mesh, material } of olds) {
      job.olds.push({ mesh, own: mesh.material, visible: mesh.visible });
      const u = fadeMaterial(material, -1);
      job.oldU = u;
      mesh.material = material;
      mesh.visible = true;
    }
    this.jobs.push(job);
    this._set(job);
    return job;
  }
  _set(job) {
    const s = job.v * job.v * (3 - 2 * job.v); // eased
    for (const u of job.us) u.value.x = s;
    if (job.oldU) job.oldU.value.x = s;
  }
  get busy() {
    return this.jobs.length > 0;
  }
  // meshes on the old side stay drawn while their fade runs, whatever else changed what shows (main.js refreshShown)
  reassert() {
    for (const job of this.jobs) for (const o of job.olds) o.mesh.visible = true;
  }
  update(dt) {
    if (!this.jobs.length) return;
    for (const job of [...this.jobs]) {
      job.v = Math.min(1, Math.max(0, job.v + (job.dir * Math.min(dt, 0.05)) / this.seconds));
      this._set(job);
      if ((job.dir > 0 && job.v >= 1) || (job.dir < 0 && job.v <= 0)) this.finish(job);
    }
  }
  finish(job) {
    const i = this.jobs.indexOf(job);
    if (i < 0) return;
    this.jobs.splice(i, 1);
    for (const m of job.mats) unfadeMaterial(m);
    for (const o of job.olds) {
      o.mesh.material = o.own;
      o.mesh.visible = o.visible;
    }
    job.done();
  }
  // end every fade at once (a shot, a still)
  finishAll() {
    for (const job of [...this.jobs]) {
      job.v = job.dir > 0 ? 1 : 0;
      this.finish(job);
    }
  }
}
