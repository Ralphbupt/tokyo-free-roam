// The real stars and planets over Tokyo (src/sky.js drives this; the data comes from tools/stars.mjs).
//
// Every naked-eye star of the Yale Bright Star Catalogue to V 5 (public/stars.bin, 1,630 stars), at its place
// for the moment the sky shows (precession and sidereal time: src/astro.js starMatrix), plus Mercury to Saturn
// (astro.js planetPositions). One draw call of points, on the far plane after the sky dome: buildings hide
// them by the depth test, and each point is dimmed by the sky's own cloud layer where it is (skyClouds, the
// very function that paints the clouds on the dome).
//
// How many show: a city sky. LIMIT is the faintest magnitude seen overhead on a clear moonless night in
// central Tokyo (about the brightest 60 stars above the horizon); twilight, the moon, haze and the light
// dome near the horizon take it down, the camera high above the streets and the offices going dark after
// 22:00 lift it a little. Near the horizon the air also dims each star (extinction) and makes it twinkle.
// Nothing is drawn by day.
import * as THREE from 'three';
import { env, SKY_COMMON_GLSL, SKY_GLSL } from './shaders.js';
import { starMatrix, planetPositions, PLANETS } from './astro.js';

export const LIMIT = 3.5;       // faintest V overhead, clear moonless night, street level, central Tokyo
const EXTINCTION = 0.4;         // magnitudes per airmass: hazy city air (a clean country sky: about 0.2)
const DOME = 1.0;               // how much brighter the horizon glow makes the sky there (magnitudes off the limit)
// the limit through twilight, by the sun's altitude (degrees): Venus a few minutes after sunset, Jupiter and
// Sirius when the sun is 3-5 degrees down, first-magnitude stars at 6-7, the city's full count by 12-15
const TWILIGHT = [[0, -4.8], [-2, -3.4], [-4, -1.8], [-6, -0.3], [-8, 0.9], [-10, 1.8], [-12, 2.4], [-15, LIMIT]];
const PLANET_COLOUR = { mercury: [1, 0.93, 0.86], venus: [1, 0.98, 0.93], mars: [1, 0.66, 0.46], jupiter: [1, 0.95, 0.85], saturn: [1, 0.9, 0.7] };

const smooth = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
function limitBySun(alt) {
  if (alt >= TWILIGHT[0][0]) return -9;
  for (let i = 1; i < TWILIGHT.length; i++) {
    const [a1, m1] = TWILIGHT[i], [a0, m0] = TWILIGHT[i - 1];
    if (alt >= a1) return m0 + ((m1 - m0) * (a0 - alt)) / (a0 - a1);
  }
  return LIMIT;
}
// a star's colour from its B-V (Ballesteros 2012 for the temperature, a fit to the black body for the
// colour), mostly washed out: at night the eye sees only the strongest star colours
function colourOf(bv) {
  const T = 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62)), t = T / 100;
  const r = t <= 66 ? 1 : Math.min(1, 1.293 * Math.pow(t - 60, -0.1332));
  const g = t <= 66 ? Math.min(1, Math.max(0, 0.39 * Math.log(t) - 0.6318)) : Math.min(1, 1.1299 * Math.pow(t - 60, -0.0755));
  const b = t >= 66 ? 1 : t <= 19 ? 0 : Math.min(1, Math.max(0, 0.5432 * Math.log(t - 10) - 1.1963));
  const m = Math.max(r, g, b), l = 0.3 * r + 0.59 * g + 0.11 * b;
  return [r, g, b].map((c) => (l + (c - l) * 0.55) / m);
}

function material() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uEq: { value: new THREE.Matrix3() }, uLim: { value: LIMIT }, uPx: { value: new THREE.Vector2(1, 1) } },
    blending: THREE.AdditiveBlending,
    depthTest: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute float aMag, aKind;
      attribute vec3 aColor;
      uniform mat3 uEq;      // J2000 -> local sky (x east, y up, z south)
      uniform float uLim;    // faintest magnitude seen overhead now
      uniform vec2 uPx;      // x: render-target pixels per pixel of the picture; y: the picture's size factor
      uniform float uTime;
      varying vec3 vDir, vCol;
      void main() {
        vec3 d = uEq * position;
        float alt = degrees(asin(clamp(d.y, -1.0, 1.0)));
        // refraction (Saemundsson, as src/astro.js): half a degree at the horizon
        float h = max(alt, -1.0);
        float lifted = alt + (1.02 / tan(radians(h + 10.3 / (h + 5.11)))) / 60.0 - 0.0019279;
        vec2 across = normalize(d.xz + vec2(1e-6));
        d = vec3(across.x * cos(radians(lifted)), sin(radians(lifted)), across.y * cos(radians(lifted)));
        float up = max(d.y, 0.0);
        // extinction by the airmass (Kasten & Young 1989); the horizon's glow takes the faintest
        float airmass = 1.0 / (up + 0.50572 * pow(max(lifted, 0.0) + 6.07995, -1.6364));
        float mag = aMag + ${EXTINCTION.toFixed(2)} * (airmass - 1.0);
        float over = uLim - ${DOME.toFixed(2)} * (1.0 - smoothstep(0.0, 0.5, up)) - mag;
        if (over < -0.3 || lifted < -0.5) {
          gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // (outside the picture: nothing drawn)
          gl_PointSize = 0.0;
          return;
        }
        // brightness: a soft start at the limit, then the flux compressed (the eye, and a screen's range)
        float flux = pow(10.0, -0.4 * (mag - 1.0));
        float peak = smoothstep(-0.3, 0.8, over) * 1.0 * pow(flux, 0.5);
        // twinkling: low down only, where the air is thickest; planets hardly at all
        float seed = fract(dot(position, vec3(127.1, 311.7, 74.7)));
        float tw = (1.0 - smoothstep(0.12, 0.5, up)) * (aKind > 0.5 ? 0.12 : 0.45);
        peak *= 1.0 + tw * (0.55 * sin(uTime * 11.0 + seed * 60.0) + 0.3 * sin(uTime * 23.7 + seed * 91.0) + 0.15 * sin(uTime * 37.1 + seed * 17.0));
        // the spot: a soft disc the same size in the finished picture whatever the scene is drawn at (the
        // dynamic render scale); brighter ones a little wider. Too small to draw cleanly, it keeps its light
        // (wider and dimmer, not lost).
        float want = 0.8 * uPx.y * uPx.x * (1.0 + 0.12 * clamp(1.5 - mag, 0.0, 6.0));
        float sigma = max(want, 0.6);
        peak *= (want * want) / (sigma * sigma);
        // the brightest do not burn out or swell into discs: past 2.5 a little goes into the spot's size, the
        // rest is left to the glow (post.js)
        float spill = max(peak / 2.5, 1.0);
        sigma *= pow(spill, 0.3);
        peak = min(peak, 2.5);
        vDir = d;
        vCol = aColor * peak;
        gl_PointSize = ceil(sigma * 6.0);
        vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * d * 100.0, 1.0);
        gl_Position = vec4(p.xy, p.w, p.w); // on the far plane, as the sky dome
      }`,
    fragmentShader: /* glsl */ `
      ${SKY_COMMON_GLSL}
      ${SKY_GLSL}
      varying vec3 vDir, vCol;
      void main() {
        vec2 q = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(q, q);
        if (r2 > 1.0) discard;
        // a gaussian, 3 sigma to the edge of the point
        float spot = max(exp(-4.5 * r2) - 0.011, 0.0);
        // as much of it as comes through the sky's clouds there (skyClouds is linear in the colour under it)
        float through = skyClouds(vDir, vec3(1.0)).g - skyClouds(vDir, vec3(0.0)).g;
        gl_FragColor = vec4(vCol * spot * max(through, 0.0), 1.0);
      }`,
  });
}

// The stars: { mesh (add it to the scene), update(view) (every frame), ready (true once the catalogue is in) }
export function createStars({ url = '/stars.bin' } = {}) {
  const mat = material();
  const geometry = new THREE.BufferGeometry();
  const mesh = new THREE.Points(geometry, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1001; // straight after the sky dome (main.js renderOrder 1000), before anything see-through
  mesh.visible = false;
  const size = new THREE.Vector2();
  mesh.onBeforeRender = (renderer) => {
    // the scene's buffer against the picture (post.js draws the scene at `scale` of it); a picture over
    // 1080 lines gets slightly larger spots, never smaller than at 1080
    const out = renderer.getDrawingBufferSize(size).y, target = renderer.getRenderTarget();
    mat.uniforms.uPx.value.set((target ? target.height : out) / out, Math.min(2, Math.max(1, out / 1080)));
  };

  let count = 0, pos = null, mags = null, planetsAt = -1e15;
  const build = (stars) => {
    count = stars.length;
    const n = count + PLANETS.length;
    pos = new Float32Array(n * 3);
    mags = new Float32Array(n);
    const col = new Float32Array(n * 3), kind = new Float32Array(n);
    stars.forEach((s, i) => {
      pos.set(s.dir, i * 3);
      mags[i] = s.mag;
      col.set(colourOf(s.bv), i * 3);
    });
    PLANETS.forEach((name, k) => {
      const i = count + k;
      col.set(PLANET_COLOUR[name], i * 3);
      kind[i] = 1;
      mags[i] = 99;
      pos.set([1, 0, 0], i * 3);
    });
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('aMag', new THREE.BufferAttribute(mags, 1));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    geometry.setAttribute('aKind', new THREE.BufferAttribute(kind, 1));
    planetsAt = -1e15;
  };
  build([]);
  const api = { mesh, ready: false, limit: -9, planets: [] };
  fetch(url)
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${url}: HTTP ${r.status}`))))
    .then((buf) => {
      const v = new DataView(buf);
      if (buf.byteLength < 8 || String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)) !== 'STAR') throw new Error(`${url}: not a star file`);
      const n = Math.min(v.getUint32(4, true), (buf.byteLength - 8) / 8);
      const stars = [];
      for (let i = 0; i < n; i++) {
        const o = 8 + i * 8, dir = [v.getInt16(o, true), v.getInt16(o + 2, true), v.getInt16(o + 4, true)].map((x) => x / 32767);
        const l = Math.hypot(...dir) || 1;
        stars.push({ dir: dir.map((x) => x / l), mag: v.getUint8(o + 6) / 40 - 2, bv: v.getInt8(o + 7) / 60 });
      }
      build(stars);
      api.ready = true;
    })
    .catch((e) => console.warn('stars:', e.message));

  const eq = mat.uniforms.uEq.value;
  // view: { now (ms), lat, lon, sunAlt (degrees, or null in the fixed looks), night (the day-night value
  // on screen), camY (m) }. The moon, the weather and the hour come from the shared uniforms.
  api.update = ({ now, lat, lon, sunAlt, night, camY = 0 }) => {
    // (the legacy sky of film shots has its own stars)
    if (env.uSkyMode.value < 0.5) return (mesh.visible = false);
    // the fixed looks have no sun of their own: the sun as low as their day-night value says
    let alt = sunAlt;
    if (alt == null) alt = night >= 1 ? -18 : night > 0.96 ? -12 - 3 * (night - 0.96) / 0.04 : night > 0.8 ? -6 - 6 * (night - 0.8) / 0.16 : night > 0.6 ? -1 - 5 * (night - 0.6) / 0.2 : 5;
    let lim = limitBySun(alt);
    api.limit = lim;
    if (lim < -5) return (mesh.visible = false);
    // the moon: a full one high up takes 0.6 of a magnitude off (less of a difference in a city than outside)
    const moon = env.uMoon.value, moonUp = env.uMoonDir.value.y;
    lim -= 0.6 * moon.y * moon.z * smooth(-0.02, 0.5, moonUp);
    // late at night the offices go dark; from high up the haze and street glow are below
    lim += 0.3 * env.uLights.value.x + 0.35 * smooth(60, 600, camY);
    // haze and mist: the weather's visibility (the fog density sky.js derives from it)
    lim -= 2.5 * smooth(0.00022, 0.0015, env.uFogDensity.value);
    api.limit = lim;
    mat.uniforms.uLim.value = lim;
    // the stars' frame for this moment (cheap: a few sines); the planets every simulated minute
    const m = starMatrix(now, lat, lon);
    eq.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
    if (Math.abs(now - planetsAt) > 60000) {
      planetsAt = now;
      api.planets = planetPositions(now);
      api.planets.forEach((p, k) => {
        pos.set(p.dir, (count + k) * 3);
        mags[count + k] = p.mag;
      });
      geometry.attributes.position.needsUpdate = true;
      geometry.attributes.aMag.needsUpdate = true;
    }
    mesh.visible = true;
  };
  return api;
}
