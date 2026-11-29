// All materials share one small lighting model (hemisphere ambient + one sun/moon + distance haze)
// so that day and night can be blended with a single number, env.uNight.
// Colours are authored and lit directly in display space; nothing here uses three's colour management.

import * as THREE from 'three';
import { DRIVE_SIDE } from './handedness.js';

const V = (r, g, b) => new THREE.Vector3(r, g, b);

// A clear day: a stronger sun against a cooler, dimmer sky light, so sunlit and shaded walls part; the
// haze at the horizon a pale blue rather than white, and a deeper blue overhead.
const DAY = {
  sunDir: V(-0.38, 0.7, 0.6).normalize(),
  sun: V(1.0, 0.9, 0.74),
  sky: V(0.38, 0.46, 0.62),
  gnd: V(0.3, 0.29, 0.28),
  fog: V(0.6, 0.73, 0.9),
  zenith: V(0.15, 0.37, 0.78),
};
const NIGHT = {
  sunDir: V(0.42, 0.55, -0.72).normalize(),
  sun: V(0.07, 0.09, 0.15),
  sky: V(0.05, 0.06, 0.1),
  gnd: V(0.11, 0.085, 0.06),
  fog: V(0.082, 0.07, 0.088),
  zenith: V(0.012, 0.018, 0.05),
};

export const env = {
  uSunDir: { value: DAY.sunDir.clone() },
  uSunCol: { value: DAY.sun.clone() },
  uSkyCol: { value: DAY.sky.clone() },
  uGndCol: { value: DAY.gnd.clone() },
  uFogCol: { value: DAY.fog.clone() },
  uZenith: { value: DAY.zenith.clone() },
  uFogDensity: { value: 0.000165 }, // by day; setNight() takes it to the night's 0.00019
  uNight: { value: 0 },
  // dusk: x how much of the dusk sky there is (0 by day and by night), y its brightness (setNight)
  uDusk: { value: new THREE.Vector2(0, 1) },
  uTime: { value: 0 },
  uShadowMap: { value: null },
  uShadowMatrix: { value: new THREE.Matrix4() },
  uShadowInfo: { value: new THREE.Vector4(0, 0, 700, 0) },
  // light-show shock waves: x, z of the impact and the time it happened (see lightshow.js)
  uWaves: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, -1000, 0)) },
  // the show's colours: 1 = one palette for the whole city (cyan through violet to pink, a few towers in gold),
  // 0 = every tower its own colour of the rainbow
  uShowPalette: { value: 1 },
  // fireworks: the bursts lighting the city for a moment, two vec4 a burst: (x, y, z, reach in m), (r, g, b, 0)
  // (src/fireworks-view.js sets them; uFwCount 0: none, and nothing is added)
  uFwLight: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) },
  uFwCount: { value: 0 },
  // ---- the real sky (src/sky.js). uSkyMode 0: the sky exactly as it always was (setNight alone; what the film
  // shots use); 1: the sun and the moon where they really stand, stars turning, the weather. Every other value
  // below is a no-op at its default, so with uSkyMode 0 nothing in any picture changes.
  uSkyMode: { value: 0 },
  uSunTrue: { value: DAY.sunDir.clone() },  // the sun's real direction, under the horizon too (uSunDir is the key light)
  uMoonDir: { value: NIGHT.sunDir.clone() },
  uMoon: { value: new THREE.Vector4(0.009, 0, 1, 0) }, // x angular radius drawn (radians), y how much of it shows (0 set .. 1), z lit fraction
  uStarRot: { value: new THREE.Matrix3() },   // the local sky to the stars' frame (sidereal time and latitude)
  uWeather: { value: new THREE.Vector4(0, 0, 0, 0) }, // x cloud cover, y wet ground, z overcast (flat light), w snow lying; 0..1
  uCloudShift: { value: new THREE.Vector2() }, // how far the wind has carried the cloud layer (sky units)
  uCloudLayers: { value: new THREE.Vector4(0, 0, 0, 0) }, // low, mid, high cover 0..1; w 1 when uCloudMap holds a real map
  uCloudBox: { value: new THREE.Vector4(0, 0, 1 / 120000, 1 / 120000) }, // the map's centre (x, z, m) and 1 / its size
  uCityGlow: { value: new THREE.Vector3() },   // the city's light on the cloud base at night
  uLights: { value: new THREE.Vector4(0, 1, 1, 1) }, // x late night: offices going dark 0..1, y the towers' illumination 0..1
  // the last frame (post.js: a half-size copy, only while roads are wet) and the camera that saw it: wet roads mirror it
  uGlowPrev: { value: null },
  uGlowMat: { value: new THREE.Matrix4() },
};
env.uCloudMap = { value: new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1) };
env.uCloudMap.value.needsUpdate = true;
export const SUN_DIR = DAY.sunDir; // where the daytime sun is, for the shadow pass

// The cloud layer is slow to work out and the same wherever it is seen (the sky dome, every pane of glass
// that mirrors it), so it is drawn once into a texture that repeats: red = how much cloud there is, before
// its edge is cut; green = how dense its body. CLOUD_PERIOD: the size of one repeat, in the sky's own units.
const CLOUD_PERIOD = 16;
const cloudTarget = new THREE.WebGLRenderTarget(2048, 2048, {
  depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
  wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
});
env.uClouds = { value: cloudTarget.texture };
// Call once, before anything is drawn.
export function bakeClouds(renderer) {
  const material = new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      // smooth noise that repeats every 'period' units, so the texture tiles without a seam
      float vnoise(vec2 p, float period) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(mod(i, period)), b = hash21(mod(i + vec2(1.0, 0.0), period));
        float c = hash21(mod(i + vec2(0.0, 1.0), period)), d = hash21(mod(i + vec2(1.0, 1.0), period));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }
      float fbm(vec2 p, float period) {
        float a = 0.5, s = 0.0;
        for (int i = 0; i < 4; i++) {
          s += a * vnoise(p, period);
          p = p * 2.0 + 17.0;
          period *= 2.0;
          a *= 0.5;
        }
        return s;
      }
      void main() {
        const float P = ${CLOUD_PERIOD.toFixed(1)};
        vec2 p = vUv * P;
        float amount = fbm(p, P) * 0.8 + 0.2 * fbm(p * 3.0 + 9.0, P * 3.0);
        float body = fbm(p * 2.0 + 5.0, P * 2.0);
        gl_FragColor = vec4(amount, body, 0.0, 1.0);
      }`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(cloudTarget);
  renderer.render(quad, new THREE.Camera());
  renderer.setRenderTarget(before);
  material.dispose();
  quad.geometry.dispose();
}

// Between day and night lies dusk, not a blend of the two: at DUSK_AT the sun stands low in the west-south-
// west (the real late-November sunset bearing, 242 degrees; tools/render/sun.json uses the same for the
// Blender dusk shots) and throws warm light and long shadows; the sky goes from deep blue overhead through
// violet and pink to orange where the sun is (skyAt); the lights come up with uNight as before. Past dusk
// the warmth drains away into the night. setNight(0) and setNight(1) give exactly the day and the night.
const DUSK_AT = 0.6;
const sunAt = (bearing, elevation) => {
  const b = (bearing * Math.PI) / 180, e = (elevation * Math.PI) / 180;
  return V(Math.sin(b) * Math.cos(e), Math.sin(e), -Math.cos(b) * Math.cos(e)); // (+x east, +z south)
};
export const DUSK_SUN = { bearing: 242, elevation: 6 };
const DUSK = {
  sunDir: sunAt(DUSK_SUN.bearing, DUSK_SUN.elevation),
  sun: V(0.78, 0.46, 0.28),
  sky: V(0.3, 0.27, 0.38),
  gnd: V(0.2, 0.15, 0.14),
  fog: V(0.56, 0.44, 0.54),
  zenith: V(0.09, 0.14, 0.36),
};
const ease = (x) => x * x * (3 - 2 * x);
const lerp3 = (out, a, b, k) => out.lerpVectors(a, b, k);
export function setNight(t) {
  env.uNight.value = t;
  const e = env;
  if (t <= DUSK_AT) {
    // day into dusk
    const k = ease(t / DUSK_AT);
    lerp3(e.uSunDir.value, DAY.sunDir, DUSK.sunDir, k).normalize();
    for (const [u, key] of [['uSunCol', 'sun'], ['uSkyCol', 'sky'], ['uGndCol', 'gnd'], ['uFogCol', 'fog'], ['uZenith', 'zenith']]) lerp3(e[u].value, DAY[key], DUSK[key], k);
    e.uDusk.value.set(ease(Math.min(1, Math.max(0, (t - 0.15) / (DUSK_AT - 0.15)))), 1);
  } else {
    // dusk into night: the colours go first, the sun's direction (and its shadows) only at the very end
    const k = ease((t - DUSK_AT) / (1 - DUSK_AT));
    lerp3(e.uSunDir.value, DUSK.sunDir, NIGHT.sunDir, ease(Math.min(1, Math.max(0, (t - 0.85) / 0.15)))).normalize();
    for (const [u, key] of [['uSunCol', 'sun'], ['uSkyCol', 'sky'], ['uGndCol', 'gnd'], ['uFogCol', 'fog'], ['uZenith', 'zenith']]) lerp3(e[u].value, DUSK[key], NIGHT[key], k);
    e.uDusk.value.set(1 - k, 1 - 0.6 * k);
  }
  e.uFogDensity.value = 0.000165 + (0.00019 - 0.000165) * t; // (a clearer day; the night's haze as it was)
  if (t <= 0) e.uDusk.value.set(0, 1);
  if (t >= 1) e.uDusk.value.set(0, 0);
}

const COMMON = /* glsl */ `
uniform vec3 uSunDir, uSunCol, uSkyCol, uGndCol, uFogCol;
uniform float uFogDensity, uNight, uTime;
uniform highp sampler2DShadow uShadowMap; // compared and filtered by the GPU
uniform mat4 uShadowMatrix;
uniform vec4 uShadowInfo; // centre x, centre z, radius covered (m), strength 0..1
uniform vec4 uWaves[4];
uniform float uShowPalette;
uniform sampler2D uStreet;
uniform vec4 uStreetBox;
uniform vec2 uDusk; // dusk: how much of it, how bright (setNight)
uniform vec4 uFwLight[16];
uniform int uFwCount;
uniform vec4 uWeather, uLights; // (the real sky, sky.js: weather; lights going out late at night)
uniform sampler2D uGlowPrev; // the last frame (post.js: a half-size copy, only while the ground is wet)
uniform mat4 uGlowMat;       // ... and the camera that saw it
// Fireworks overhead (fireworks-view.js): each burst lights what faces it, softly, for a moment.
vec3 fireworkLight(vec3 wp, vec3 n) {
  vec3 s = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    if (i >= uFwCount) break;
    vec3 L = uFwLight[2 * i].xyz - wp;
    float d = length(L), q = d / (uFwLight[2 * i].w * 4.0);
    s += uFwLight[2 * i + 1].rgb * (0.25 + 0.75 * max(dot(n, L / d), 0.0)) / (1.0 + q * q);
  }
  return s * 0.12;
}
// The sky's light on a wall by day is stronger from the sun's side of the sky than from the far side: walls
// in shade still differ by which way they face (none of this at night, so the night is as it was).
vec3 skyFill(vec3 n) {
  vec2 h = n.xz, s = uSunDir.xz;
  float side = dot(h, s) / max(length(s), 1e-3);
  return mix(uGndCol, uSkyCol, n.y * 0.5 + 0.5) * (1.0 + 0.42 * side * (1.0 - uNight));
}
// STREET BOUNCE (street-fix): by day the street canyons are lit by the sun bouncing off sunlit pavement and
// walls, not only by the sky. Strongest at the foot of the walls, gone by ~60 m up; a little less on faces
// that look up; none at dusk or night. STREET_BOUNCE is its strength (x the sun's colour) seen from street
// level; from the air (camera above ~150 m) it falls to STREET_BOUNCE_AIR of that, so aerial frames keep
// their contrast (the eye adapts to the bright city seen from above).
#define STREET_BOUNCE 0.45
#define STREET_BOUNCE_AIR 0.4
vec3 streetBounce(vec3 wp, vec3 n) {
  float day = (1.0 - uNight) * (1.0 - uDusk.x);
  float eye = mix(1.0, STREET_BOUNCE_AIR, smoothstep(30.0, 150.0, cameraPosition.y));
  return uSunCol * (STREET_BOUNCE * eye * day * exp(-max(wp.y, 0.0) / 22.0) * (1.0 - 0.45 * max(n.y, 0.0)));
}
vec3 applyFog(vec3 col, float dist) {
  float f = dist * uFogDensity;
  return mix(col, uFogCol, 1.0 - exp(-f * f));
}
// 1 where the sun reaches this point, 0 where a building or tree is in the way (see shadows.js)
float sunShadow(vec3 wp, vec3 n) {
  if (uShadowInfo.w <= 0.0) return 1.0;
  float r = uShadowInfo.z;
  vec3 sc = (uShadowMatrix * vec4(wp + n * (0.6 * r / 700.0), 1.0)).xyz;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
  float depth = sc.z - 0.7 / (2.0 * r + 450.0);
  float lit = 0.0;
  for (int i = -1; i <= 1; i++)
    for (int j = -1; j <= 1; j++)
      lit += texture(uShadowMap, vec3(sc.xy + vec2(float(i), float(j)) * (1.0 / 4096.0), depth));
  lit /= 9.0;
  float edge = smoothstep(0.8, 1.0, distance(wp.xz, uShadowInfo.xy) / r);
  return mix(1.0, mix(lit, 1.0, edge), uShadowInfo.w);
}
// Light show: x = how strongly a shock front is passing this spot, y = how switched-on the spot is behind it.
vec2 showAt(vec2 xz) {
  float front = 0.0, on = 0.0;
  for (int i = 0; i < 4; i++) {
    float age = uTime - uWaves[i].z;
    if (age < 0.0 || age > 42.0) continue;
    float d = distance(xz, uWaves[i].xy), r = age * 230.0;
    front = max(front, (1.0 - smoothstep(0.0, 34.0, abs(d - r))) * exp(-age * 0.1));
    on = max(on, step(d, r) * (1.0 - smoothstep(28.0, 42.0, age)));
  }
  return vec2(front, on);
}
// The light show's looks, two colours each, for the building wash: ice (azure, cold white), sakura (pink,
// blush white), gold (amber, warm white), dusk (violet, azure).
void showLook(float i, out vec3 a, out vec3 b) {
  float k = mod(i, 4.0);
  if (k < 0.5) { a = vec3(1.0, 0.78, 0.3); b = vec3(1.0, 0.92, 0.7); }
  else if (k < 1.5) { a = vec3(1.0, 0.42, 0.24); b = vec3(1.0, 0.86, 0.68); }
  else if (k < 2.5) { a = vec3(1.0, 0.62, 0.22); b = vec3(1.0, 0.88, 0.7); }
  else { a = vec3(1.0, 0.9, 0.72); b = vec3(1.0, 0.97, 0.9); }
}
// Light from street lamps, signs and screens at night (bakeStreetLight). It comes from lamp height: full on
// the ground, fading up the walls, weaker on faces that do not look up.
// The map's alpha is the light spilling out of the shop fronts (shopSpill): warm white, on the ground and up
// the lowest storeys only (a low roof right beside the shop that lights it stays dark).
#define SPILL_COL vec3(1.0, 0.88, 0.72)
vec3 streetLight(vec3 wp, vec3 n) {
  if (uNight <= 0.001) return vec3(0.0);
  vec4 m = texture2D(uStreet, (wp.xz - uStreetBox.xy) * uStreetBox.zw);
  vec3 l = m.rgb;
  float up = max(n.y, 0.0);
  float spill = m.a * mix(exp(-max(wp.y - 3.0, 0.0) / 4.0), exp(-max(wp.y - 0.3, 0.0) / 1.2), up);
  l += SPILL_COL * spill;
  l /= 1.0 + 0.55 * max(l.r, max(l.g, l.b)); // where many lamps overlap (junctions, Times Square) the eye has adapted: no burnt-out patches
  return l * (uNight * exp(-max(wp.y - 5.0, 0.0) / 7.0) * (0.5 + 0.5 * n.y)) + (uFwCount > 0 ? fireworkLight(wp, n) : vec3(0.0));
}
vec3 lambert(vec3 n, vec3 wp) {
  float sun = max(dot(n, uSunDir), 0.0);
  if (sun > 0.0) sun *= sunShadow(wp, n);
  return skyFill(n) + streetBounce(wp, n) + uSunCol * sun + streetLight(wp, n);
}
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + 17.1;
    a *= 0.5;
  }
  return s;
}
// the last frame, seen at world point p (alpha: 1 if it was on screen)
vec4 lastFrameAt(vec3 p) {
  vec4 c = uGlowMat * vec4(p, 1.0);
  if (c.w <= 0.0) return vec4(0.0);
  vec2 uv = c.xy / c.w * 0.5 + 0.5;
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 0.98);
  return vec4(texture2D(uGlowPrev, uv).rgb, 1.0) * inside;
}
// Wet ground (sky.js: uWeather.y; 0 dry: returns col untouched). Darker, and a rough mirror of the sky, of
// the street's lamps and signs, and of what stands beside it: the mirrored view ray is followed up to a few
// heights and read off the last frame (a screen-space mirror, no depth: what stands in front of those points
// can bleed in, so the mirror favours bright things, fades with distance, and is blurred) and off the
// street-light map. rough: 0 asphalt (puddles, a strong mirror) .. 1 paving (darker, a faint sheen).
vec3 wetGround(vec3 col, vec3 n, vec3 wp, float rough) {
  if (uWeather.y <= 0.001) return col;
  vec3 toCam = cameraPosition - wp;
  float dist = length(toCam);
  vec3 v = toCam / dist;
  float wet = uWeather.y * step(0.9, n.y);
  float puddle = smoothstep(0.5, 0.76, vnoise(wp.xz * 0.13) * 0.75 + vnoise(wp.xz * 0.9 + 4.0) * 0.25) * (1.0 - rough);
  float gloss = wet * mix(0.7, 1.0, puddle) * mix(1.0, 0.35, rough);
  col *= 1.0 - mix(0.5, 0.3, rough) * wet;
  vec3 r = vec3(-v.x, v.y, -v.z);
  float fres = 0.04 + 0.96 * pow(1.0 - max(v.y, 0.0), 5.0);
  vec3 sky = uFogCol * (0.9 + 0.2 * sqrt(clamp(r.y, 0.0, 1.0)));
  vec2 ray = r.xz / max(r.y, 0.035);
  float wob = 1.0 + (vnoise(wp.xz * vec2(2.3, 0.35)) - 0.5) * 0.5 * (1.0 - puddle);
  // what stands beside it, mirrored: from 2.5 m up (below that it is mostly cars, which ghost), each sample
  // weighted by its brightness so lights and signs win over dark walls and car bodies
  vec3 seen = vec3(0.0);
  float wsum = 0.0, onScreen = 0.0;
  for (int i = 0; i < 4; i++) {
    float h = (2.5 + 4.0 * float(i)) * wob;
    vec2 at = wp.xz + ray * h;
    vec4 c = lastFrameAt(vec3(at.x, wp.y + h, at.y));
    float w = c.a * (0.25 + dot(c.rgb, vec3(0.3, 0.59, 0.11)));
    seen += c.rgb * w;
    wsum += w;
    onScreen += c.a * 0.25;
  }
  vec3 mirrored = seen / max(wsum, 1e-3);
  float trust = onScreen * (1.0 - smoothstep(60.0, 260.0, dist)); // far off the ground is too small to mirror much
  sky = mix(sky, mirrored, trust);
  // (a rough wet road mirrors a good deal even looking steeply down: more than Fresnel alone gives)
  col = mix(col, sky, gloss * (0.6 + 0.4 * fres));
  if (uNight > 0.001) {
    vec3 lamps = vec3(0.0);
    for (int i = 0; i < 4; i++) {
      vec2 at = wp.xz + ray * (2.5 + 4.5 * float(i)) * wob;
      vec3 l = texture2D(uStreet, (at - uStreetBox.xy) * uStreetBox.zw).rgb;
      lamps += l * l; // (squared: the bright cores under each lamp and sign, not the wash between them)
    }
    lamps /= 1.0 + 0.3 * max(lamps.r, max(lamps.g, lamps.b));
    col += lamps * 0.15 * uNight * gloss * mix(0.25, 1.0, fres);
  }
  return col;
}
`;
// (the lighting, fog and noise above, for materials kept in their own files: src/signs.js)
export const SHADER_COMMON = COMMON;

// ---------- light from street lamps, signs and screens at night ----------
// It is drawn once into a map of the city seen from above (red, green, blue: the light arriving on the
// ground at that spot); everything that stands in the streets is lit from it (streetLight() below).
const streetTarget = new THREE.WebGLRenderTarget(2048, 2048, { type: THREE.HalfFloatType, depthBuffer: false });
env.uStreet = { value: streetTarget.texture };
env.uStreetBox = { value: new THREE.Vector4(0, 0, 1, 1) }; // the map's corner (x, z) and 1 / its size
// bounds: { x0, x1, z0, z1 } in metres. lights: [x, z, height above the ground (m), red, green, blue, ...]:
// a lamp lights the ground under it at its colour and less further out, as a bare lamp at that height would.
// A negative height is shop light spilling out of a ground floor (shopSpill() below): its strength (red)
// goes into the map's alpha, which streetLight() keeps to the ground and the lowest storeys, so that it
// never lights the roofs of the low buildings it comes from. The colour of the map stays the lamps' and
// signs' alone (cars, rain and the sky's glow read it as before).
export function bakeStreetLight(renderer, bounds, lights) {
  const count = lights.length / 6, margin = 80;
  const x0 = bounds.x0 - margin, z0 = bounds.z0 - margin, w = bounds.x1 - bounds.x0 + 2 * margin, d = bounds.z1 - bounds.z0 + 2 * margin;
  env.uStreetBox.value.set(x0, z0, 1 / w, 1 / d);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const data = new THREE.InstancedInterleavedBuffer(new Float32Array(lights), 6);
  geometry.setAttribute('aPlace', new THREE.InterleavedBufferAttribute(data, 3, 0));
  geometry.setAttribute('aColour', new THREE.InterleavedBufferAttribute(data, 3, 3));
  geometry.instanceCount = count;
  const material = new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false, transparent: true,
    // plain sums, the alpha too (AdditiveBlending would weight the colour by alpha and square the alpha)
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
    uniforms: { uBox: { value: new THREE.Vector4(x0, z0, 1 / w, 1 / d) } },
    vertexShader: /* glsl */ `
      attribute vec3 aPlace, aColour;
      uniform vec4 uBox;
      varying vec2 vAt;
      varying vec4 vColour;
      void main() {
        vAt = position.xy * 6.0;                       // in lamp heights from the foot of the lamp
        float spill = step(aPlace.z, 0.0);
        vColour = mix(vec4(aColour, 0.0), vec4(0.0, 0.0, 0.0, aColour.r), spill);
        vec2 xz = aPlace.xy + vAt * abs(aPlace.z);
        gl_Position = vec4((xz - uBox.xy) * uBox.zw * 2.0 - 1.0, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vAt;
      varying vec4 vColour;
      void main() {
        float d2 = dot(vAt, vAt);
        float edge = max(1.0 - d2 / 36.0, 0.0);
        gl_FragColor = vColour * pow(1.0 + d2, -1.5) * edge * edge;
      }`,
  });
  const quads = new THREE.Mesh(geometry, material);
  quads.frustumCulled = false;
  const before = renderer.getRenderTarget(), colour = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
  renderer.setRenderTarget(streetTarget);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(quads, new THREE.Camera());
  renderer.setClearColor(colour, alpha);
  renderer.setRenderTarget(before);
  geometry.dispose();
  material.dispose();
}

// Shop light spilling onto the pavement: every ground floor is a lit shop front, lobby or doorway at night
// (buildingMaterial), so each wall of a building throws a soft pool along its foot. Sources every SPILL_STEP m,
// SPILL_OUT m out from the wall, in bakeStreetLight's terms (negative height: spill). A wall in four stays
// dark (shuttered, a blank side), the rest vary; small low buildings (houses) give less.
// buildings: city.json's ({ p: outline [x, z, ...], h }); returns [x, z, -height, strength, 0, 0, ...].
const SPILL_STEP = 6, SPILL_OUT = 1.2, SPILL_H = 5, SPILL_K = 0.5;
export function shopSpill(buildings) {
  const out = [];
  const rnd = (a, b) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };
  for (const b of buildings) {
    const p = b.p, n = p.length / 2;
    if (n < 3 || !(b.h > 2.5)) continue;
    let area = 0;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; area += p[2 * i] * p[2 * j + 1] - p[2 * j] * p[2 * i + 1]; }
    area /= 2;
    const turn = area > 0 ? 1 : -1; // (+x east, +z south: a positive area runs so that (dz, -dx) points out)
    const small = Math.abs(area) < 160 && b.h < 10 ? 0.45 : 1;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, x0 = p[2 * i], z0 = p[2 * i + 1], dx = p[2 * j] - x0, dz = p[2 * j + 1] - z0;
      const len = Math.hypot(dx, dz);
      if (len < 3) continue;
      const h = rnd(x0 + 0.37 * z0, dx - dz);
      if (h < 0.25) continue;
      const k = SPILL_K * small * (0.55 + 0.6 * (h - 0.25) / 0.75);
      const nx = (dz / len) * turn, nz = (-dx / len) * turn, count = Math.max(1, Math.round(len / SPILL_STEP));
      for (let c = 0; c < count; c++) {
        const t = (c + 0.5) / count;
        out.push(x0 + dx * t + nx * SPILL_OUT, z0 + dz * t + nz * SPILL_OUT, -SPILL_H, k * (len / count / SPILL_STEP), 0, 0);
      }
    }
  }
  return out;
}

// ---------- the sky, as a function: the dome draws it and glass mirrors it ----------
const SKY = /* glsl */ `
uniform vec3 uZenith;
uniform sampler2D uClouds; // the cloud layer, drawn once (bakeClouds)
// The sky in direction d: the gradient, the glow round the sun or moon, and a drifting layer of
// fair-weather cloud that thins and flattens towards the horizon. (The discs and the stars are
// added by the dome itself.)
// The real sky (uSkyMode 1, src/sky.js) adds: the sun's glow where the sun really is (uSunTrue) and the
// moon's (uMoonDir); cloud cover from the weather, or from a map of it (uCloudMap); grey flat cloud when
// overcast; the city's light on the cloud base at night (uCityGlow); high thin cloud. With uSkyMode 0
// every line computes what it always did.
uniform float uSkyMode;
uniform vec3 uSunTrue, uMoonDir, uCityGlow;
uniform vec4 uMoon, uCloudLayers, uCloudBox;
uniform vec2 uCloudShift;
uniform sampler2D uCloudMap;
uniform mat3 uStarRot;
// the gradient and the glow round the sun or moon (no cloud)
vec3 skyBase(vec3 d) {
  vec3 col = mix(uFogCol, uZenith, pow(clamp(d.y, 0.0, 1.0), 0.5));
  vec3 toSun = uSkyMode > 0.5 ? uSunTrue : uSunDir;
  float sd = max(dot(d, toSun), 0.0);
  if (uSkyMode > 0.5) {
    float md = max(dot(d, uMoonDir), 0.0), clear = 1.0 - uWeather.z;
    col += vec3(1.0, 0.93, 0.78) * pow(sd, 12.0) * 0.16 * (1.0 - uNight) * clear;
    col += vec3(0.85, 0.9, 1.0) * (pow(md, 80.0) * 0.07 + pow(md, 1500.0) * 0.1) * uMoon.y * uMoon.z * uNight * clear;
  } else
  col += mix(vec3(1.0, 0.93, 0.78) * pow(sd, 12.0) * 0.16, vec3(0.85, 0.9, 1.0) * pow(sd, 80.0) * 0.07, uNight);
  if (uDusk.x > 0.001) {
    // dusk: orange low where the sun is, pink above it, violet round the rest of the horizon, deep blue
    // overhead; a warm glow round the sun itself
    vec2 across = normalize(d.xz + vec2(1e-5)), sunFlat = normalize(toSun.xz + vec2(1e-5));
    float toward = clamp(dot(across, sunFlat) * 0.5 + 0.5, 0.0, 1.0), h = clamp(d.y, 0.0, 1.0);
    vec3 horizon = mix(vec3(0.6, 0.44, 0.66), vec3(1.0, 0.55, 0.3), pow(toward, 2.5));
    vec3 pink = mix(vec3(0.7, 0.5, 0.72), vec3(0.98, 0.58, 0.6), pow(toward, 1.5));
    vec3 dusk = mix(horizon, pink, smoothstep(0.0, 0.1, h));
    dusk = mix(dusk, mix(vec3(0.5, 0.46, 0.7), uZenith, smoothstep(0.3, 0.85, h)), smoothstep(0.08, 0.45, h));
    dusk += vec3(1.0, 0.62, 0.32) * (pow(sd, 6.0) * 0.45 + pow(sd, 60.0) * 0.6);
    col = mix(col, dusk * uDusk.y, uDusk.x * (1.0 - 0.85 * uWeather.z)); // (an overcast dusk is a grey one)
  }
  return col;
}
// the cloud layer over a sky colour
vec3 skyClouds(vec3 d, vec3 col) {
  vec3 toSun = uSkyMode > 0.5 ? uSunTrue : uSunDir;
  float sd = max(dot(d, toSun), 0.0);
  vec2 p = d.xz / (d.y + 0.14) * 2.1 + vec2(uTime * 0.0035, uTime * 0.0012) * (1.0 - uSkyMode) - uCloudShift;
  vec2 cloud = texture2D(uClouds, p / ${CLOUD_PERIOD.toFixed(1)}).rg;
  float lo = 0.5, solid = 0.0, high = 0.0, o = uWeather.z;
  if (uSkyMode > 0.5) {
    float c = uWeather.x;
    high = uCloudLayers.z;
    if (uCloudLayers.w > 0.5) {
      // the cloud map: low cloud at about 1.5 km, mid at 4 km, where this ray meets them; it shapes where the
      // cloud is thick or thin, the noise above still draws the clouds themselves
      vec2 ray = d.xz / max(d.y, 0.02);
      vec3 mLow = texture2D(uCloudMap, (cameraPosition.xz + ray * 1500.0 - uCloudBox.xy) * uCloudBox.zw + 0.5).rgb;
      vec3 mMid = texture2D(uCloudMap, (cameraPosition.xz + ray * 4000.0 - uCloudBox.xy) * uCloudBox.zw + 0.5).rgb;
      c = max(mLow.r, mMid.g * 0.85);
      high = mMid.b;
    }
    lo = mix(0.8, 0.22, c);
    solid = smoothstep(0.84, 1.0, c);
  }
  float cover = max(smoothstep(lo, lo + 0.2, cloud.r), solid) * smoothstep(0.015, 0.2, d.y);
  float body = cloud.g;
  vec3 lit = mix(vec3(1.0, 0.98, 0.94) * (0.86 + 0.24 * pow(sd, 3.0)), vec3(0.17, 0.145, 0.15), uNight);
  vec3 shade = mix(vec3(0.66, 0.71, 0.8), vec3(0.06, 0.06, 0.085), uNight);
  if (uSkyMode > 0.5) {
    // overcast: a flat grey deck, brightest where the sun is behind it; at night the city lights it from below
    float day = clamp(dot(uSkyCol, vec3(0.3, 0.59, 0.11)) / 0.46, 0.0, 1.2);
    lit = mix(lit, vec3(0.8, 0.82, 0.86) * (0.8 + 0.25 * pow(sd, 4.0)) * day, o * (1.0 - uNight));
    shade = mix(shade, vec3(0.56, 0.58, 0.62) * day, o * (1.0 - uNight));
    lit += uCityGlow * uNight;
    shade += uCityGlow * 0.72 * uNight;
    // high thin cloud: long streaks, faint
    if (high > 0.02) {
      vec2 q = d.xz / (d.y + 0.3) * 0.8;
      float streak = texture2D(uClouds, vec2(q.x * 0.35 + q.y * 0.9, q.y * 0.12 - q.x * 0.3) / ${CLOUD_PERIOD.toFixed(1)} - uCloudShift * 0.03).r;
      float thin = smoothstep(0.75 - 0.3 * high, 0.95, streak) * smoothstep(0.03, 0.3, d.y) * (1.0 - cover);
      col = mix(col, lit * 1.05, thin * 0.45);
    }
  }
  // (at dusk the undersides catch the sunset)
  lit = mix(lit, mix(vec3(0.85, 0.55, 0.62), vec3(1.0, 0.62, 0.38), pow(sd, 2.0)) * uDusk.y, uDusk.x * (1.0 - 0.7 * o));
  shade = mix(shade, vec3(0.36, 0.3, 0.46) * uDusk.y, uDusk.x * (1.0 - 0.7 * o));
  return mix(col, mix(lit, shade, body * 0.75 * (1.0 - 0.5 * o)), cover * mix(0.94, 1.0, o));
}
vec3 skyAt(vec3 d) {
  return skyClouds(d, skyBase(d));
}
`;

// ---------- buildings: facades drawn in the shader ----------
// Every wall is a flat quad; all its detail is drawn here from a few numbers per vertex. Six styles
// (tools/build-city.mjs chooses one per building): 0 pre-war masonry, 1 brick walk-up, 2 art deco
// tower, 3 glass curtain wall, 4 ribbon windows, 5 dark metal grid; plus a shop-front ground floor,
// cornices, and the louvred plant floors at the top of modern towers. Windows are set back into the
// wall (the reveal slides with the viewpoint), glass mirrors the sky and a rough skyline, and behind
// it are rooms with depth, lit at night.
export function buildingMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute vec4 aUv;    // x: bays along the wall, y: height above ground (m), z, w: this tier's base and top (m)
      attribute vec4 aInfo;  // x: per-building seed, y: 1 = roof, z: 1 = glass facade, w: style (+8 plant-floor screen, +16 Times Square screens), over 255
      attribute vec2 aB;     // x: the whole building's top (m), y: width of one bay (m)
      varying vec3 vWorld, vNormal, vColor;
      varying vec4 vUv4, vInfo;
      varying vec2 vB;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz; vNormal = normal; vColor = aColor; vUv4 = aUv; vInfo = aInfo; vB = aB;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      ${SKY}
      varying vec3 vWorld, vNormal, vColor;
      varying vec4 vUv4, vInfo;
      varying vec2 vB;

      // 1 inside the rectangle lo..hi, with edges softened by aa
      float box(vec2 p, vec2 lo, vec2 hi, vec2 aa) {
        vec2 m = smoothstep(lo - aa, lo + aa, p) * (1.0 - smoothstep(hi - aa, hi + aa, p));
        return m.x * m.y;
      }
      // a line of half-width w at x = at
      float line(float x, float at, float w, float aa) {
        return 1.0 - smoothstep(w - aa, w + aa, abs(x - at));
      }
      vec3 hue(float h) {
        return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
      }

      // What a pane mirrors: the sky above; near and below the horizon, other buildings.
      vec3 mirrored(vec3 r, float seed) {
        float level = max(length(r.xz), 1e-3), elev = r.y / level;
        vec3 sky = skyAt(normalize(vec3(r.x, max(r.y, 0.03 * level), r.z)));
        float az = atan(r.z, r.x) * 7.0 + seed * 40.0;
        float blockId = floor(az), inBlock = fract(az);
        float tall = 0.03 + 0.55 * pow(hash21(vec2(blockId, 3.0 + floor(seed * 9.0))), 2.4);
        float there = (1.0 - smoothstep(tall - 0.012, tall + 0.012, elev)) * step(0.06, inBlock);
        float shadeSide = hash21(vec2(blockId, 11.0));
        vec3 wall = mix(vec3(0.34, 0.33, 0.33), vec3(0.62, 0.58, 0.52), shadeSide) * (uSkyCol * 1.05 + uSunCol * 0.55 * shadeSide);
        // their windows: a faint grid by day, scattered lights at night
        vec2 g = vec2(az * 9.0, elev * 60.0);
        float pane = step(0.35, fract(g.x)) * step(0.4, fract(g.y));
        wall *= 1.0 - 0.28 * pane * (1.0 - uNight);
        wall += vec3(1.0, 0.8, 0.5) * pane * step(0.72, hash21(floor(g) + blockId)) * uNight * 0.55;
        wall *= smoothstep(-1.2, 0.05, elev) * 0.5 + 0.5; // darker towards the street
        return mix(sky, wall, there);
      }

      // A room behind a window. p: where the view ray crosses the glass, 0..1 across the pane.
      // vt: direction to the eye in the wall's own frame (x along the wall, y up, z out of it).
      // Returns the room's colour: x, y, z, and in w how lit it is (for the glow at night).
      vec4 room(vec2 p, vec3 vt, vec2 id, float seed, float lit, vec3 tone, float office) {
        vec3 rd = -vt;
        rd.z = min(rd.z, -0.12);
        vec3 ro = vec3(p * 2.0 - 1.0, 0.0);
        const float deep = 2.4, wide = 1.5;
        vec3 inv = 1.0 / (rd + vec3(1e-4, 1e-4, 0.0));
        float tx = (sign(rd.x) * wide - ro.x) * inv.x;
        float ty = (sign(rd.y) - ro.y) * inv.y;
        float tz = -deep * inv.z;
        float t = min(tz, min(tx, ty));
        vec3 q = ro + rd * t;
        float pick = hash21(id + seed * 7.0 + 0.7);
        vec3 wallCol = mix(vec3(0.78, 0.74, 0.68), vec3(0.6, 0.66, 0.72), pick);
        vec3 c;
        float glow = 0.55;
        if (t == tz) {
          // the far wall, with something dark standing against it: shelves, a doorway, a desk
          c = wallCol * 0.82;
          float thing = step(0.45, hash21(floor(vec2(q.x * 1.5 + 9.0, 0.0)) + id * 3.1));
          c *= 1.0 - 0.45 * thing * step(q.y, -0.1 + 0.5 * hash21(id + floor(q.x * 1.5)));
        } else if (t == ty) {
          if (rd.y > 0.0) {
            // the ceiling: bright, with rows of fittings in offices
            c = wallCol;
            glow = 1.0;
            float fit = step(0.72, fract(q.z * 1.6)) * step(0.3, fract(q.x * 1.1));
            c += vec3(0.5) * fit * office;
          } else {
            c = vec3(0.3, 0.26, 0.22);
            glow = 0.3;
          }
        } else {
          c = wallCol * 0.7;
          glow = 0.45;
        }
        float fall = 1.0 - 0.3 * clamp(-q.z / deep, 0.0, 1.0);
        vec3 dayCol = c * 0.2 * fall;                       // by day a room is a dim place behind the glass
        vec3 nightCol = c * tone * glow * fall * lit * 2.3; // at night it is the light source
        return vec4(mix(dayCol, nightCol, uNight), lit * glow);
      }

      void main() {
        vec3 n = normalize(vNormal);
        vec3 toCam = cameraPosition - vWorld;
        float dist = length(toCam);
        vec3 view = toCam / dist;
        float seed = vInfo.x, roof = vInfo.y, glass = vInfo.z;
        float code = floor(vInfo.w * 255.0 + 0.5);
        float screens = step(15.5, code);
        code -= 16.0 * screens;
        float plant = step(7.5, code), style = code - 8.0 * plant;
        float sunFace = max(dot(n, uSunDir), 0.0);
        float lit0 = sunFace > 0.0 ? sunShadow(vWorld, n) : 0.0;
        vec3 ambient = skyFill(n) + streetBounce(vWorld, n);
        vec3 light = ambient + uSunCol * sunFace * lit0 + streetLight(vWorld, n);
        vec3 col;
        float win = 0.0; // how much of this pixel is window: the light show plays on it
        if (roof > 0.5) {
          // roofing felt and gravel, in a few greys, a little stained; the grain shows up close only
          float tone = 0.86 + 0.24 * hash21(vec2(seed * 61.0, 4.0));
          float stain = vnoise(vWorld.xz * 0.11 + seed * 20.0);
          float grain = hash21(floor(vWorld.xz * 2.0)) - 0.5;
          col = vColor * tone * (0.9 + 0.16 * stain + 0.07 * grain * clamp(1.0 - dist / 200.0, 0.0, 1.0)) * light;
          col += vec3(0.45, 0.8, 1.0) * showAt(vWorld.xz).x * 0.45;
        } else {
          float u = vUv4.x, y = vUv4.y, base = vUv4.z, top = vUv4.w, crownY = vB.x, bayM = max(vB.y, 0.5);
          vec3 T = vec3(-n.z, 0.0, n.x);
          vec3 vt = vec3(dot(view, T), view.y, max(dot(view, n), 0.05));
          // the building's own numbers
          float fh = style < 0.5 ? 3.3 : style < 1.5 ? 3.0 : style < 2.5 ? 3.5 : style < 3.5 ? 4.0 : style < 4.5 ? 3.6 : 3.8;
          float gf = style < 1.5 ? 4.3 : 5.8;
          float recess = style < 0.5 ? 0.26 : style < 1.5 ? 0.2 : style < 2.5 ? 0.3 : style < 3.5 ? 0.04 : style < 4.5 ? 0.12 : 0.14;
          float masonry = 1.0 - step(2.5, style);
          vec2 cell = vec2(u, (y - gf) / fh);
          vec2 id = floor(cell), f = fract(cell);
          vec2 fw = fwidth(cell), aa = fw * 0.75 + 0.0015;
          float lod = clamp((max(fw.x, fw.y) - 0.3) * 2.5, 0.0, 1.0);
          float near = 1.0 - lod;
          float r1 = hash21(id + seed * 91.7), r2 = hash21(vec2(id.y, seed * 173.3) + 3.1), r3 = hash21(id * 1.7 + seed * 37.1 + 11.0);

          // ---- the wall's own material
          float ao = mix(0.62, 1.0, smoothstep(0.0, 30.0, y));
          float blotch = vnoise(vec2(u * bayM * 0.11, y * 0.07) + seed * 23.0);
          vec3 wallCol = vColor * (0.93 + 0.14 * blotch);
          // brick courses or stone joints, close up
          float fine = clamp(1.0 - dist / 70.0, 0.0, 1.0);
          if (fine > 0.0 && masonry > 0.5) {
            float brick = step(1.5, style) < 0.5 && vColor.r > vColor.g * 1.2 ? 1.0 : 0.0;
            vec2 bs = brick > 0.5 ? vec2(0.215, 0.075) : vec2(0.9, 0.45);
            vec2 bc = vec2(u * bayM, y) / bs;
            bc.x += 0.5 * mod(floor(bc.y), 2.0);
            vec2 bf = fract(bc), bw = fwidth(bc) + 0.02;
            float joint = max(1.0 - smoothstep(0.0, bw.x * 1.5, min(bf.x, 1.0 - bf.x)), 1.0 - smoothstep(0.0, bw.y * 1.5, min(bf.y, 1.0 - bf.y)));
            joint *= clamp(1.0 - max(fwidth(bc.x), fwidth(bc.y)) * 1.6, 0.0, 1.0);
            wallCol *= 1.0 - fine * (0.16 * joint - 0.07 * (hash21(floor(bc) + seed * 3.0) - 0.5));
          }
          // rain streaks under the top of masonry walls
          wallCol *= 1.0 - 0.1 * masonry * vnoise(vec2(u * bayM * 1.3, y * 0.05) + seed * 5.0) * smoothstep(top - 14.0, top, y);

          // ---- where the openings are, by style
          vec2 lo = vec2(0.27, 0.2), hi = vec2(0.73, 0.8);
          float pierX = 0.0;
          if (style > 0.5 && style < 1.5) { lo = vec2(0.3, 0.22); hi = vec2(0.7, 0.78); }
          else if (style > 1.5 && style < 2.5) { lo = vec2(0.24, 0.3); hi = vec2(0.76, 1.02); pierX = 1.0; }
          else if (style > 2.5 && style < 3.5) { lo = vec2(0.035, 0.03); hi = vec2(0.965, 0.985); }
          else if (style > 3.5 && style < 4.5) { lo = vec2(0.03, 0.36); hi = vec2(0.97, 0.86); }
          else if (style > 4.5) { lo = vec2(0.1, 0.22); hi = vec2(0.9, 0.96); }
          // the glass sits back from the face of the wall: seen from the side the reveal slides into view
          vec2 slide = vt.xy / vt.z * recess / vec2(bayM, fh) * near;
          vec2 fr = f - slide;
          // (far off, lod 1, near 0: the openings are not drawn one by one, so neither they nor anything below
          // that is weighted by near is worked out; the result is the same)
          float opening = 0.0, pane = 0.0;
          if (lod < 1.0) {
            opening = box(f, lo, hi, aa);
            pane = box(fr, lo, hi, aa);
          }
          float body = step(y, top - 0.9) * step(gf, y) * (1.0 - plant);  // parapets, the ground floor and plant floors have none
          float cover = (hi.x - lo.x) * (min(hi.y, 1.0) - lo.y);
          win = mix(opening * pane, cover, lod) * body;
          float reveal = opening * (1.0 - pane) * body * near;

          // ---- the wall face around the openings
          vec3 face = wallCol;
          if (style < 1.5) {
            if (near > 0.0) {
            // sills and lintels of lighter stone
            float trim = box(f, vec2(lo.x - 0.05, lo.y - 0.075), vec2(hi.x + 0.05, lo.y), aa) + box(f, vec2(lo.x - 0.04, hi.y), vec2(hi.x + 0.04, hi.y + 0.07), aa);
            face = mix(face, mix(vColor, vec3(0.8, 0.77, 0.7), 0.6), min(trim, 1.0) * near * 0.85);
            // a band of stone between the storeys every few floors
            float course = line(f.y, 0.0, 0.035, aa.y) * step(mod(id.y, 4.0), 0.5);
            face = mix(face, face * 1.16, course * near);
            }
          } else if (pierX > 0.5) {
            // piers running the full height, fluted; dark metal spandrels between the windows
            float flute = 0.94 + 0.1 * smoothstep(0.0, 0.5, abs(fract(f.x * 4.0 + 0.5) - 0.5) * 2.0);
            face *= mix(1.0, flute, near);
            float strip = box(vec2(f.x, 0.5), vec2(lo.x, 0.0), vec2(hi.x, 1.0), aa);
            float span = strip * (1.0 - step(lo.y, f.y));
            vec3 metal = mix(vec3(0.2, 0.2, 0.2), vColor * 0.45, 0.4) * (0.85 + 0.3 * line(f.y, 0.15, 0.03, aa.y));
            face = mix(face, metal, mix(span, strip * lo.y, lod));
          } else if (style > 3.5 && style < 4.5) {
            // panels with a joint at every bay
            face *= 1.0 - 0.14 * line(f.x, 0.0, 0.012, aa.x) * near - 0.05 * (hash21(vec2(id.x, seed * 5.0)) - 0.5);
          } else if (style > 4.5) {
            // the frame itself: mullions proud of the glass
            if (near > 0.0) face = mix(face, face * 1.5 + 0.03, line(f.x, 0.0, 0.035, aa.x) * near);
          } else if (style > 2.5) {
            // aluminium mullions and transoms
            face = mix(vec3(0.5, 0.52, 0.55), vColor, 0.35);
          }
          face *= ao * light;
          // the cornice: a pale band catching the light, a line of shadow under it
          if (masonry > 0.5) {
            float edge = smoothstep(top - 1.25, top - 1.1, y);
            float under = smoothstep(top - 2.1, top - 1.9, y) * (1.0 - edge);
            face = mix(face, wallCol * 1.18 * light, edge);
            face *= 1.0 - 0.38 * under;
          }
          // the reveal: the side or underside of the opening, usually in shade
          vec3 revealCol = vec3(0.0);
          if (reveal > 0.0) {
            vec3 rn = fr.y > hi.y ? vec3(0.0, -1.0, 0.0) : fr.y < lo.y ? vec3(0.0, 1.0, 0.0) : fr.x < lo.x ? T : -T;
            revealCol = wallCol * 0.8 * (mix(uGndCol, uSkyCol, rn.y * 0.5 + 0.5) * 0.75 + uSunCol * max(dot(rn, uSunDir), 0.0) * lit0 * step(0.01, sunFace));
          }

          // ---- the glass and what is behind it
          vec2 inPane = clamp((fr - lo) / (hi - lo), 0.0, 1.0);
          // no two panes are quite in one plane: each mirrors a slightly different piece of sky
          vec3 gn = normalize(n + (T * (r1 - 0.5) + vec3(0.0, r3 - 0.5, 0.0)) * (0.02 + 0.03 * glass) * near);
          vec3 refl = mirrored(reflect(-view, gn), seed);
          float fres = pow(1.0 - max(dot(gn, view), 0.0), 5.0);
          float mirror = clamp(mix(0.13, 0.4, glass) + 0.9 * fres, 0.0, 1.0);
          // rooms: some lit at night, the odd whole floor burning late
          float frac = 0.16 + 0.4 * fract(seed * 13.7);
          float lit = max(step(1.0 - frac, r1), step(0.9, r2));
          // late at night (sky.js) offices go dark first, homes later (uLights.x 0: as always)
          float late = uLights.x * (style > 2.5 ? 0.85 : 0.5);
          lit *= step(late, hash21(id * 0.73 + seed * 5.9 + 2.1));
          frac *= 1.0 - late;
          vec3 tone = mix(vec3(1.0, 0.77, 0.45), vec3(0.82, 0.9, 1.0), step(0.62, fract(seed * 5.1 + r2 * 0.37))) * (0.6 + 0.5 * hash21(id + 7.7));
          vec3 flatRoom = mix(vec3(0.045, 0.05, 0.055), tone * 1.25 * min(frac + 0.1, 1.0), uNight);
          vec3 point = mix(vec3(0.045, 0.05, 0.055), tone * lit * 1.5, uNight);
          float far = clamp((max(fw.x, fw.y) - 0.08) * 6.0, 0.0, 1.0); // rooms too small to see into
          vec3 inside = point;
          if (far < 1.0) inside = room(inPane, vt, id, seed, lit, tone, step(1.5, style)).rgb;
          vec3 behind = mix(mix(inside, point, far), flatRoom, lod);
          // blinds drawn to different heights (by day they are what you see of most offices)
          float blind = step(0.42, r3) * step(1.0 - (0.15 + 0.6 * fract(r3 * 7.0)), inPane.y) * near;
          if (blind > 0.0) {
            vec3 blindCol = vec3(0.62, 0.6, 0.55) * (ambient * 0.9 + uSunCol * sunFace * lit0 * 0.6) * (0.9 + 0.1 * step(0.5, fract(inPane.y * 22.0)));
            blindCol = mix(blindCol, blindCol * 0.25 + tone * 0.55 * lit, uNight);
            behind = mix(behind, blindCol, blind * (1.0 - glass * 0.6));
          }
          vec3 tint = mix(vec3(1.0), mix(vec3(0.62, 0.74, 0.8), vColor * 1.25, 0.5), glass);
          vec3 glassCol = mix(behind * tint, refl * mix(vec3(1.0), tint, 0.5), mirror * mix(1.0, 0.75, uNight));
          // spandrel glass on curtain walls: the opaque band at each floor
          if (style > 2.5 && style < 3.5) {
            float band = 1.0 - smoothstep(0.24, 0.27, fr.y);
            glassCol = mix(glassCol, refl * tint * 0.55 + vColor * 0.16 * light, band * 0.75);
            // a louvred plant floor every twenty storeys or so
            float mech = step(mod(id.y + floor(seed * 20.0), 23.0), 0.5) * step(9.5, id.y);
            glassCol = mix(glassCol, vec3(0.12, 0.13, 0.14) * (0.7 + 0.6 * step(0.5, fract(y * 3.0))) * light, mech);
          }
          // glazing bars: a sash in old windows, thin mullions in ribbon windows
          float bars = 0.0;
          if (near <= 0.0) {}
          else if (style < 1.5) bars = max(line(inPane.y, 0.5, 0.03, aa.y / max(hi.y - lo.y, 0.1)), line(inPane.x, 0.5, 0.02, aa.x / max(hi.x - lo.x, 0.1)) * step(0.5, r3));
          else if (style > 1.5 && style < 2.5) bars = line(inPane.x, 0.5, 0.03, aa.x * 2.0);
          glassCol = mix(glassCol, face * 0.55 + 0.02, bars * near * 0.9);
          // sunlight flashing off the glass
          float spec = pow(max(dot(reflect(-uSunDir, gn), view), 0.0), 90.0);
          glassCol += uSunCol * spec * (0.5 + 1.6 * glass) * lit0 * (1.0 - uNight);

          col = mix(face, revealCol, reveal);
          col = mix(col, glassCol, win);

          // ---- plant floors at the top of modern towers: louvres, and a wash of light at night
          if (plant > 0.5) {
            float slat = step(0.45, fract(y * 2.6));
            col = mix(vec3(0.32, 0.34, 0.36), vColor * 0.5, 0.4) * (0.62 + 0.38 * mix(slat, 0.55, clamp(fwidth(y * 2.6), 0.0, 1.0))) * light;
          }

          // ---- Times Square: the lower floors are covered in giant screens, each playing its own loop
          if (screens > 0.5 && y > gf && y < gf + 20.0 + 34.0 * hash21(vec2(seed * 13.0, 6.0)) && plant < 0.5) {
            float pw = 3.0 + floor(hash21(vec2(seed * 11.0, 1.0)) * 4.0), ph = 8.0 + 10.0 * hash21(vec2(seed * 17.0, 2.0));
            vec2 pc = vec2(u / pw, (y - gf) / ph), pid = floor(pc), pf = fract(pc), pa = fwidth(pc) + 0.002;
            // which wall this is (where it starts and which line it stands on), so that no two walls show the same programme
            pid += floor(vec2(dot(vWorld.xz, T.xz) - u * bayM, dot(vWorld.xz, n.xz)) / 2.0 + 0.5) * vec2(3.0, 7.0);
            float on = step(0.2, hash21(pid + seed * 3.3));
            float lit2 = box(pf, vec2(0.025, 0.04), vec2(0.975, 0.96), pa) * on;
            float kind = hash21(pid * 1.3 + 5.0 + seed);
            // each screen cuts to its next picture every few seconds
            float cut = floor(uTime * (0.1 + 0.16 * hash21(pid + 9.0)) + hash21(pid + 4.0) * 7.0);
            float h0 = hash21(pid + cut * 0.37 + 1.0), h1 = hash21(pid + cut * 0.61 + 2.0);
            vec3 ca = mix(vec3(1.0), hue(h0), 0.84), cb = mix(vec3(1.0), hue(h0 + 0.07 + 0.35 * step(0.6, h1)), 0.72), ad;
            float shape = pw * bayM / ph;                    // how much wider than tall the screen is
            vec2 q = (pf - 0.5) * vec2(shape, 1.0);
            if (kind < 0.42) {
              // moving pictures, too far off to make out: slow fields of related colour, something bright passing through
              float n1 = vnoise(pf * vec2(2.0 * shape, 2.6) + vec2(uTime * 0.12, cut * 3.1) + pid);
              float n2 = vnoise(pf * vec2(3.4 * shape, 4.2) - vec2(uTime * 0.08, cut * 1.7) + pid * 2.3);
              ad = mix(ca * 0.22, cb * 0.9, smoothstep(0.25, 0.8, n1));
              ad = mix(ad, vec3(1.0, 0.95, 0.88), smoothstep(0.6, 0.88, n2) * 0.85);
              ad *= 1.0 - 0.55 * dot(pf - 0.5, pf - 0.5) * 2.0;
            } else if (kind < 0.72) {
              // a brand's card: a white mark on a deep colour, a line of type under it
              vec3 ground = ca * (0.3 + 0.35 * h1);
              float r = length(q - vec2(0.0, 0.07)), which = hash21(pid + cut * 1.3 + 6.0), soft = pa.y * 1.5 + 0.004;
              float mark = which < 0.4 ? smoothstep(0.2 + soft, 0.2 - soft, r) * smoothstep(0.11 - soft, 0.11 + soft, r)
                : which < 0.7 ? smoothstep(0.17 + soft, 0.17 - soft, r)
                : box(q, vec2(-0.26, 0.0), vec2(0.26, 0.15), vec2(soft));
              float type = box(pf, vec2(0.22, 0.17), vec2(0.78, 0.25), pa) * step(0.35, hash21(vec2(floor(pf.x * 26.0), pid.x + cut)));
              ad = mix(ground, vec3(1.0), max(mark, type * 0.9));
            } else if (kind < 0.9) {
              // rows of type crawling across a dark ground
              float rowAt = pf.y * 4.0, row = floor(rowAt);
              float x = pf.x * shape * 3.0 + uTime * (0.2 + 0.25 * hash21(vec2(row, pid.x))) * (mod(row, 2.0) * 2.0 - 1.0);
              float letter = step(0.3, hash21(vec2(floor(x * 5.0), row + pid.y * 7.0))) * step(0.12, fract(x * 5.0)) * step(0.22, fract(rowAt)) * step(fract(rowAt), 0.76);
              ad = mix(vec3(0.02, 0.02, 0.04), mix(vec3(1.0), ca, step(1.5, row) * 0.9), letter);
            } else {
              // bold diagonal bands, white and one colour, sliding
              ad = mix(ca * 0.8, vec3(0.97), step(0.5, fract((q.x + pf.y) * 1.6 - uTime * 0.2)));
            }
            // from far away a screen is its average colour; up close it is made of points of light
            ad = mix(ad, mix(ca, cb, 0.5) * 0.55 + 0.1, clamp((max(pa.x * shape, pa.y) - 0.03) * 12.0, 0.0, 1.0) * 0.8);
            vec2 led = fract(vec2(u * bayM, y) * 14.0);
            ad *= mix(1.0, 0.72 + 0.5 * step(0.22, led.x) * step(0.22, led.y), clamp(1.0 - fwidth(y * 14.0) * 2.5, 0.0, 1.0));
            vec3 screenCol = (ad * 0.92 + 0.04) * mix(0.85, 1.5, uNight);
            col = mix(col, mix(vec3(0.03), screenCol, box(pf, vec2(0.04, 0.06), vec2(0.96, 0.94), pa)), lit2);
            win *= 1.0 - lit2;
          }

          // ---- the ground floor: shop fronts, signs, doors, lobbies
          if (y < gf && base < 0.5) {
            float yy = y / gf;
            float unit = u * 0.5, sid = floor(unit), sf = fract(unit);
            vec2 sa = vec2(fwidth(unit), fwidth(yy)) * 0.75 + 0.0015;
            vec3 stone = mix(wallCol, vec3(0.3, 0.29, 0.28), 0.35 * masonry + 0.5 * (1.0 - masonry)) * ao * light;
            float lodG = clamp((max(sa.x, sa.y) - 0.12) * 6.0, 0.0, 1.0);
            vec3 flatGround = mix(stone, mix(vec3(0.1), vec3(1.0, 0.86, 0.62) * 0.9, uNight), 0.5);
            col = flatGround;
            // (too far off to make out a shop: its average, without working out the shop)
            if (lodG < 1.0) {
            float h1 = hash21(vec2(sid, seed * 71.0)), h2 = hash21(vec2(sid + 13.0, seed * 29.0));
            float lobby = step(0.78, h1);
            float shopGlass = box(vec2(sf, yy), vec2(0.07, 0.09), vec2(0.93, mix(0.66, 0.8, lobby)), sa);
            float door = box(vec2(sf, yy), vec2(0.4, 0.02), vec2(0.6, 0.58), sa);
            // a sign board or an awning over each shop, in the shop's own colour
            float board = box(vec2(sf, yy), vec2(0.07, 0.7), vec2(0.93, 0.9), sa) * (1.0 - lobby);
            float pickC = hash21(vec2(sid, 5.0));
            vec3 brand = pickC < 0.2 ? vec3(0.09, 0.1, 0.11) : pickC < 0.36 ? vec3(0.1, 0.24, 0.16) : pickC < 0.5 ? vec3(0.4, 0.09, 0.1) : pickC < 0.62 ? vec3(0.1, 0.15, 0.32) : pickC < 0.76 ? vec3(0.78, 0.76, 0.7) : pickC < 0.88 ? vec3(0.55, 0.36, 0.12) : mix(vec3(0.3), hue(h2), 0.55);
            float stripes = step(0.5, h2) * step(0.5, fract(sf * 14.0)) * 0.25;
            vec3 boardCol = brand * (1.0 - stripes) * (ambient + uSunCol * sunFace * lit0);
            boardCol += (brand * 0.9 + 0.12) * uNight * 1.3 * step(0.3, h2);     // lit signs
            // inside the shop: bright at night, a dim interior with goods by day
            vec3 shopRefl = mirrored(reflect(-view, n), seed);
            vec4 shop = room(vec2(sf, yy / 0.7), vt, vec2(sid, -1.0), seed, 1.0, mix(vec3(1.0, 0.9, 0.72), vec3(0.9, 0.95, 1.0), step(0.5, h2)), 0.0);
            float goods = step(0.5, hash21(floor(vec2(sf * 9.0, yy * 5.0)) + sid)) * step(yy, 0.4);
            vec3 inShop = shop.rgb * (1.0 + 0.9 * uNight) + mix(vec3(0.04), mix(vec3(0.3, 0.27, 0.22), hue(h2 + 0.3), 0.3) * 0.5, goods) * (0.35 + 0.65 * uNight);
            float shopFres = pow(1.0 - max(dot(n, view), 0.0), 5.0);
            vec3 shopCol = mix(inShop, shopRefl, clamp(0.1 + shopFres, 0.0, 1.0) * mix(1.0, 0.4, uNight));
            shopCol = mix(shopCol, shopCol * 0.6, door * (1.0 - box(vec2(sf, yy), vec2(0.42, 0.04), vec2(0.58, 0.56), sa)));
            float frame = max(line(sf, 0.5, 0.012, sa.x) * step(0.6, h2), line(yy, 0.52, 0.012, sa.y) * lobby);
            shopCol = mix(shopCol, vec3(0.08), frame * 0.8);
            vec3 ground = mix(stone, shopCol, shopGlass);
            ground = mix(ground, boardCol, board);
            // a line of shadow under the first-floor band
            ground *= 1.0 - 0.3 * smoothstep(0.9, 0.97, yy);
            col = mix(ground, flatGround, lodG);
            }
            win = 0.0;
          }

          // ---- the glow at the crown of tall towers at night
          float crown = smoothstep(crownY - max(crownY * 0.07, 6.0), crownY, y) * step(110.0, crownY) * step(0.45, fract(seed * 3.3));
          vec3 crownCol = mix(vec3(1.0, 0.92, 0.75), hue(fract(seed * 11.0)) * 0.7 + 0.3, step(0.7, fract(seed * 17.0)));
          col += crownCol * crown * uNight * (0.35 + 0.5 * plant) * (1.0 - win * 0.6);

          // light show: behind the shock front the windows take up the show's colours. Two hues at a time
          // (the show moves through four looks, nine seconds each), carried across the skyline in broad
          // bands that travel, a little turned with every look; the windows' own pattern stays readable.
          vec2 show = showAt(vWorld.xz);
          if (show.x + show.y > 0.001) {
            float look = uTime / 9.0, li = floor(look), lf = smoothstep(0.78, 1.0, fract(look));
            vec3 a0, b0, a1, b1;
            showLook(li, a0, b0);
            showLook(li + 1.0, a1, b1);
            vec3 ca = mix(a0, a1, lf), cb = mix(b0, b1, lf);
            float turn = li * 2.4;
            float ph = dot(vWorld.xz, vec2(cos(turn), sin(turn))) / 420.0 - uTime * 0.32 + fract(seed * 5.3) * 0.15;
            float band = 0.5 + 0.5 * sin(ph * 6.2832);
            vec3 rgb = mix(cb, ca, smoothstep(0.35, 0.75, band)); // (the crest in the look's colour, the pale one between)
            float bright = 0.12 + 0.88 * smoothstep(0.5, 0.95, band); // brightest on the crest of each band, dim between
            // one tower in four runs its light up the floors instead
            float fl = (y - gf) / fh;
            if (fract(seed * 3.7) < 0.25) bright *= 0.35 + 0.65 * smoothstep(0.2, 0.8, fract(fl / 12.0 - uTime * 0.5 + seed));
            float screen = max(win, plant * 0.8);
            col += (rgb * bright * show.y * 0.95 + vec3(0.8, 0.95, 1.0) * show.x * 1.3) * screen + rgb * show.x * 0.12;
          }
        }
        gl_FragColor = vec4(applyFog(col, dist), 1.0);
      }`,
  });
}

// ---------- flat-coloured geometry: ground, parks, roads, trees ----------
// marks: the geometry is a road with aMarkA/aMarkB attributes, and gets lane lines painted on it.
// surface: what the ground is made of, for close-up detail: 1 paving flags, 2 grass, 3 asphalt, 4 large pavers, 5 a path
export function flatMaterial({ emissive = [0, 0, 0], decal = false, doubleSide = false, offset = false, marks = false, surface = 0 } = {}) {
  return new THREE.ShaderMaterial({
    defines: { ...(marks ? { MARKS: 1 } : {}), SURFACE: surface },
    uniforms: { ...env, uEmissive: { value: V(...emissive) } },
    side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    depthTest: !decal,
    depthWrite: !decal,
    polygonOffset: offset,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      varying vec3 vWorld, vNormal, vColor;
      #ifdef MARKS
        attribute vec4 aMarkA, aMarkB;
        varying vec4 vMarkA, vMarkB;
      #endif
      void main() {
        vec3 p = position, n = normal, c = aColor;
        #ifdef MARKS
          vMarkA = aMarkA; vMarkB = aMarkB;
        #endif
        #ifdef USE_INSTANCING
          p = (instanceMatrix * vec4(p, 1.0)).xyz;
          n = mat3(instanceMatrix) * n;
        #endif
        #ifdef USE_INSTANCING_COLOR
          c *= instanceColor;
        #endif
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz; vNormal = n; vColor = c;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      uniform vec3 uEmissive;
      varying vec3 vWorld, vNormal, vColor;
      #ifdef MARKS
        varying vec4 vMarkA; // across (m from the centre line, + = right of the drawing direction), along (m), stretch length (m), lane width (m)
        varying vec4 vMarkB; // lanes per direction, flags (1 one-way, 2 junction at start, 4 junction at end, 8 x centre line kind), edge line offset (m), kind (2 = crossing)
        // how much of a px-wide pixel footprint centred d from a line's middle the line (half-width hw) covers
        float band(float d, float hw, float px) {
          return clamp(min(d + 0.5 * px, hw) - max(d - 0.5 * px, -hw), 0.0, px) / px;
        }
        // the same for dashes: 'on' metres painted in every 'period', starting at x = 0
        float dashRun(float x, float period, float on) { return floor(x / period) * on + min(mod(x, period), on); }
        float dashes(float x, float period, float on, float px) {
          return (dashRun(x + 0.5 * px, period, on) - dashRun(x - 0.5 * px, period, on)) / px;
        }
      #endif
      void main() {
        vec3 n = normalize(vNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 base = vColor;
        #if SURFACE > 0
        {
          // what the ground is made of shows only on level ground and near enough to matter
          float eye = length(cameraPosition - vWorld);
          float level = step(0.9, abs(n.y));
          // across and along the street grid, which lies 29 degrees off north
          vec2 g = vec2(vWorld.x * 0.8746 + vWorld.z * 0.4848, vWorld.x * 0.4848 - vWorld.z * 0.8746);
          #if SURFACE == 1 || SURFACE == 4
            // flags of concrete (or larger stone pavers): a grid of joints, each flag its own shade
            float cellSize = SURFACE == 1 ? 1.5 : 3.0;
            vec2 c = g / cellSize, cf = fract(c), cw = fwidth(c);
            float joint = max(1.0 - smoothstep(0.0, cw.x * 1.5 + 0.012, min(cf.x, 1.0 - cf.x)), 1.0 - smoothstep(0.0, cw.y * 1.5 + 0.012, min(cf.y, 1.0 - cf.y)));
            float sharp = clamp(1.0 - max(cw.x, cw.y) * 2.2, 0.0, 1.0);
            base *= 1.0 - level * sharp * (0.15 * joint - 0.07 * (hash21(floor(c)) - 0.5));
            base *= 0.95 + 0.1 * vnoise(vWorld.xz * 0.08);                    // stains and wear, at any distance
            #if SURFACE == 1
            {
              // The open ground between buildings is not all paving: plots of asphalt (private parking,
              // yards), gravel and packed earth, cells of 9-17 m along the street grid. Low contrast, straight
              // edges, box-filtered: from the air it reads as a patchwork of lots instead of one grey slab.
              vec2 pc = vec2(13.0, 17.0), q = g / pc, cid = floor(q), f = fract(q);
              float h = hash21(cid + 41.7), h2 = hash21(cid + 9.3);
              vec2 fw = fwidth(q) + 1e-4;
              float edge = clamp(min(min(f.x, 1.0 - f.x) / fw.x, min(f.y, 1.0 - f.y) / fw.y) * 0.6, 0.0, 1.0);
              vec3 plot = h < 0.3 ? vec3(0.8, 0.81, 0.83) : h < 0.42 ? vec3(1.02, 0.98, 0.92) : h < 0.5 ? vec3(0.96, 0.92, 0.85) : vec3(1.0);
              plot *= 0.97 + 0.06 * h2;
              // only from some way off: up close the paving stays one piece (a straight-cut patch in a plaza reads as a fault)
              base *= mix(vec3(1.0), plot, edge * level * smoothstep(45.0, 130.0, eye));
            }
            #endif
          #elif SURFACE == 2
            // grass: mottled, faintly striped by the mower, coarse blades up close
            float mottle = fbm(vWorld.xz * 0.035);
            float stripe = step(0.5, fract(g.x / 5.0)) * clamp(1.0 - fwidth(g.x / 5.0) * 2.0, 0.0, 1.0);
            float blades = (vnoise(vWorld.xz * 23.0) - 0.5) * clamp(1.0 - eye / 14.0, 0.0, 1.0);
            base *= 0.84 + 0.34 * mottle + 0.03 * stripe + 0.22 * blades;
            base = mix(base, base * vec3(1.12, 1.06, 0.78), smoothstep(0.55, 0.8, fbm(vWorld.xz * 0.012 + 7.0)) * 0.5); // drier patches
          #elif SURFACE == 3
            // asphalt: grain, darker and lighter patches, a few sealed cracks
            float grain = (vnoise(vWorld.xz * 31.0) - 0.5) * clamp(1.0 - eye / 22.0, 0.0, 1.0);
            float patches = vnoise(g * vec2(0.5, 0.07)) * 0.6 + vnoise(vWorld.xz * 0.045) * 0.4;
            base *= 0.9 + 0.2 * patches + 0.14 * grain;
            // long cracks, sealed with tar, running with the grain of the grid
            float crack = 1.0 - smoothstep(0.0, 0.008, abs(vnoise(g * vec2(0.55, 0.035) + 3.0) - 0.5));
            base *= 1.0 - 0.1 * crack * clamp(1.0 - eye / 40.0, 0.0, 1.0) * level;
          #elif SURFACE == 5
            // a made path: fine gravel in the surface
            float grit = (vnoise(vWorld.xz * 27.0) - 0.5) * clamp(1.0 - eye / 22.0, 0.0, 1.0);
            base *= 0.93 + 0.12 * vnoise(vWorld.xz * 0.12) + 0.13 * grit;
          #elif SURFACE == 6
            // tree crowns seen from afar (far-city.js): round crowns some 7 m across, each its own shade, dark
            // gaps between them; evened out to their average once a crown is only a pixel or two
            vec2 q = vWorld.xz / 6.5, cell = floor(q), mine = cell;
            float best = 9.0;
            for (int i = -1; i <= 1; i++)
              for (int j = -1; j <= 1; j++) {
                vec2 c = cell + vec2(float(i), float(j));
                float d = length(q - c - vec2(hash21(c), hash21(c + 17.3)));
                if (d < best) { best = d; mine = c; }
              }
            float crown = (1.0 - smoothstep(0.3, 0.78, best)) * (0.85 + 0.3 * hash21(mine + 5.1));
            float detail = clamp(1.5 - max(fwidth(q.x), fwidth(q.y)) * 2.0, 0.0, 1.0);
            base *= mix(0.84, 0.56 + 0.52 * crown, detail);
          #endif
        }
        #endif
        #ifdef MARKS
        if (vMarkB.w < 1.5 && vMarkB.x > 0.5) {
          // The road surface's own life (street-ground.js has the pavements): repaired patches of asphalt a
          // lane wide, iron utility covers, drain gratings by the kerb. Seeded by the stretch (its length) and
          // the place along it; box-filtered, so from the air they are faint even tones.
          float across = vMarkA.x, along = vMarkA.y, lw = max(vMarkA.w, 2.0), edgeAt = vMarkB.z, seed = fract(vMarkA.z * 0.6180339);
          float pa = fwidth(along) + 1e-3, pc = fwidth(across) + 1e-3;
          float cellR = floor(along / 23.0), u = across / lw;
          float hR = hash21(vec2(cellR, floor(u + 8.0)) + seed * 91.0), hL = hash21(vec2(cellR + 0.5, seed * 37.0));
          float r0 = cellR * 23.0 + hL * 9.0, r1 = r0 + 3.0 + hL * 7.0;
          float inR = clamp((min(along - r0, r1 - along)) / pa + 0.5, 0.0, 1.0) * clamp((0.5 - abs(fract(u) - 0.5)) * lw / pc, 0.0, 1.0);
          base *= 1.0 + step(0.62, hR) * inR * (hR > 0.82 ? 0.1 : -0.14) * (0.85 + 0.3 * vnoise(vWorld.xz * 1.3));
          float cellM = floor(along / 31.0), hM = hash21(vec2(cellM, seed * 53.0 + 3.0));
          vec2 mc = vec2((hash21(vec2(cellM, seed + 7.0)) * 2.0 - 1.0) * max(edgeAt - 1.2, 0.3), cellM * 31.0 + 6.0 + hM * 19.0);
          float md = length(vec2(across, along) - mc), mpx = max(pa, pc);
          float cover = step(0.4, hM) * clamp((0.32 - md) / mpx + 0.5, 0.0, 1.0);
          float ring = clamp((0.03 - abs(md - 0.29)) / mpx + 0.5, 0.0, 1.0), detail = clamp(1.0 - mpx * 30.0, 0.0, 1.0);
          float grid = (0.5 + 0.5 * sin((along - mc.y) * 70.0) * sin((across - mc.x) * 70.0)) * detail;
          base = mix(base, vec3(0.26, 0.25, 0.24) * (0.85 + 0.25 * grid) + 0.12 * ring * detail, cover);
          // drain gratings at the kerb, every 15 m on each side
          float cellD = floor(along / 15.0), dside = hash21(vec2(cellD, seed * 11.0)) < 0.5 ? -1.0 : 1.0;
          vec2 dd = abs(vec2(across - dside * (edgeAt + 0.35), along - cellD * 15.0 - 7.5)) - vec2(0.2, 0.45);
          float drain = clamp(-max(dd.x, dd.y) / mpx + 0.5, 0.0, 1.0) * step(0.45, edgeAt);
          float bars = 0.5 + 0.5 * sin(along * 6.2832 / 0.06) * detail;
          base = mix(base, vec3(0.2, 0.2, 0.19) * (0.7 + 0.5 * bars), drain);
        }
        #endif
        #ifdef MARKS
        {
          // Japanese road paint (layout in road-layout.js): white centre line (dashed with one lane each way,
          // solid with more, orange solid where overtaking is banned on main roads, none on narrow streets),
          // white dashed lane lines, white edge lines, thick white stop lines on the keep-left half, and
          // crossings of white bars without side rails. Every line is box-filtered over the pixel's footprint,
          // so far away it fades to its average instead of shimmering.
          float across = vMarkA.x, along = vMarkA.y, len = vMarkA.z, lw = vMarkA.w;
          float lanes = vMarkB.x, flags = vMarkB.y, edgeAt = vMarkB.z;
          float ax = fwidth(across) + 0.002, ay = fwidth(along) + 0.002;
          float paint = 0.0;
          vec3 white = vec3(0.80, 0.80, 0.76), paintCol = white;
          if (vMarkB.w > 1.5) {
            // crossing: bars 45 cm wide with 45 cm gaps, lying the way the cars drive
            paint = dashes(along, 0.9, 0.45, ay);
          } else if (lanes > 0.5) {
            float oneWay = mod(flags, 2.0);
            float j0 = mod(floor(flags / 2.0), 2.0), j1 = mod(floor(flags / 4.0), 2.0);
            float centreKind = mod(floor(flags / 8.0), 4.0);
            // nothing is painted inside a junction
            float open = smoothstep(8.5, 9.5, min(mix(1000.0, along, j0), mix(1000.0, len - along, j1)));
            float dash = dashes(along - 9.5, 10.0, 5.0, ay); // 5 m of line, 5 m of gap
            // lane lines between lanes going the same way
            float u = oneWay > 0.5 ? across / lw + lanes * 0.5 : abs(across) / lw;
            float k = floor(u + 0.5);
            float divider = band((u - k) * lw, 0.075, ax) * step(0.5, k) * step(k, lanes - 0.5) * dash;
            // edge lines, a shoulder's width in from the kerb (or the parking strip)
            float edge = band(abs(across) - edgeAt, 0.075, ax);
            paint = max(divider, edge) * open;
            // the centre line
            float centre = (1.0 - oneWay) * step(0.5, centreKind) * open * band(across, 0.075, ax);
            centre *= centreKind < 1.5 ? dash : 1.0;
            if (centre > paint) { paint = centre; paintCol = centreKind > 2.5 ? vec3(0.90, 0.62, 0.12) : white; }
            // stop lines (45 cm) just short of a junction, on the half of the road driving towards it. Traffic
            // heading for the end of the stretch drives along the drawing direction, so its half is on
            // DRIVE_SIDE of the centre (handedness.js); traffic heading for the start has the other half. A
            // one-way street, or a narrow one with no centre line, has its stop lines right across.
            float ours = across * ${DRIVE_SIDE.toFixed(1)};
            float whole = band(across, edgeAt, ax), across1 = max(oneWay, step(centreKind, 0.5));
            float endHalf = across1 > 0.5 ? whole : band(ours - edgeAt * 0.5, edgeAt * 0.5, ax);
            float startHalf = (1.0 - oneWay) * (across1 > 0.5 ? whole : band(ours + edgeAt * 0.5, edgeAt * 0.5, ax));
            float stop = max(j1 * band(len - along - 9.3, 0.225, ay) * endHalf, j0 * band(along - 9.3, 0.225, ay) * startHalf);
            if (stop > paint) { paint = stop; paintCol = white; }
          }
          // worn paint: patchy up close, an even dulled white from afar
          float eyeM = length(cameraPosition - vWorld);
          float wear = mix(0.86, 0.7 + 0.3 * vnoise(vWorld.xz * vec2(1.7, 2.3)), clamp(1.0 - eyeM / 70.0, 0.0, 1.0));
          base = mix(base, paintCol, clamp(paint, 0.0, 1.0) * wear);
        }
        #endif
        // snow lying on level ground (sky.js: uWeather.w; 0 none)
        base = mix(base, vec3(0.86, 0.88, 0.92), uWeather.w * 0.75 * step(0.9, abs(n.y)));
        vec3 col = base * lambert(n, vWorld) + uEmissive * uNight;
        #if SURFACE == 3
          col = wetGround(col, n, vWorld, 0.0);
        #endif
        col += vec3(0.35, 0.7, 1.0) * showAt(vWorld.xz).x * 0.55;
        gl_FragColor = vec4(applyFog(col, length(cameraPosition - vWorld)), 1.0);
      }`,
  });
}

// ---------- water ----------
export function waterMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env },
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      ${SKY}
      varying vec3 vWorld;
      void main() {
        vec3 toCam = cameraPosition - vWorld;
        float dist = length(toCam);
        vec3 view = toCam / dist;
        vec2 p = vWorld.xz;
        float near = clamp(1.0 - dist / 2200.0, 0.0, 1.0);
        float w = sin(p.x * 0.09 + uTime * 0.9) * sin(p.y * 0.12 - uTime * 0.7)
                + 0.5 * sin((p.x + p.y) * 0.33 + uTime * 1.6);
        vec3 deep = vec3(0.13, 0.27, 0.36), shallow = vec3(0.2, 0.37, 0.46);
        vec3 col = mix(deep, shallow, 0.5 + 0.22 * w * near) * (uSkyCol * 1.5 + uSunCol * 0.35);
        float fres = pow(1.0 - max(view.y, 0.0), 4.0);
        vec3 nrm = normalize(vec3(0.05 * w * near, 1.0, 0.05 * w * near));
        // the water mirrors the horizon; at dusk, the dusk sky itself
        vec3 r = reflect(-view, nrm);
        vec3 mirror = uDusk.x > 0.001 ? mix(uFogCol, skyAt(normalize(vec3(r.x, max(r.y, 0.02), r.z))), uDusk.x) : uFogCol;
        col = mix(col, mirror, fres * mix(0.55, 0.8, uDusk.x));
        // fireworks overhead, mirrored: a shimmering column of each burst's light on the water
        vec3 fw = vec3(0.0);
        for (int i = 0; i < 8; i++) {
          if (i >= uFwCount) break;
          float a = max(dot(r, normalize(uFwLight[2 * i].xyz - vWorld)), 0.0);
          fw += uFwLight[2 * i + 1].rgb * (pow(a, 250.0) * 2.0 + pow(a, 30.0) * 0.4) * (0.4 + fres);
        }
        col += fw / (1.0 + 1.6 * max(fw.r, max(fw.g, fw.b))); // (many bursts at once: the water does not burn white)
        float glint = pow(max(dot(reflect(-uSunDir, nrm), view), 0.0), 180.0);
        col += uSunCol * glint * 0.9;
        gl_FragColor = vec4(applyFog(col, dist), 1.0);
      }`,
  });
}

// ---------- street lights (night only) ----------
export function lightsMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uScale: { value: 600 }, uSize: { value: 7 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uScale, uSize, uFogDensity;
      varying float vFade;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        float d = max(-mv.z, 0.1);
        gl_PointSize = clamp(uSize * uScale / d, 2.4, 30.0);
        float f = d * uFogDensity;
        vFade = exp(-f * f);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uNight;
      varying float vFade;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        float a = smoothstep(1.0, 0.0, r);
        gl_FragColor = vec4(vec3(1.0, 0.72, 0.4) * a * (0.35 + a) * uNight * vFade, 1.0);
      }`,
  });
}

// ---------- textured car models (instanced; the texture is multiplied by the car's paint) ----------
// Works instanced (cars, trees) or as a plain mesh (landmarks). glow: how brightly it is floodlit at night.
export function carMaterial(map, gloss = 0.25, glow = 0) {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uMap: { value: map }, uGloss: { value: gloss }, uGlow: { value: glow } },
    vertexShader: /* glsl */ `
      varying vec3 vWorld, vNormal, vColor;
      varying vec2 vUv;
      void main() {
        vec3 p = position;
        vNormal = normal;
        #ifdef USE_INSTANCING
          p = (instanceMatrix * vec4(p, 1.0)).xyz;
          vNormal = mat3(instanceMatrix) * normal;
        #endif
        vColor = vec3(1.0);
        #ifdef USE_INSTANCING_COLOR
          vColor = instanceColor;
        #endif
        vUv = uv;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      uniform sampler2D uMap;
      uniform float uGloss, uGlow;
      varying vec3 vWorld, vNormal, vColor;
      varying vec2 vUv;
      void main() {
        vec3 n = normalize(vNormal);
        vec3 toCam = cameraPosition - vWorld;
        float dist = length(toCam);
        vec3 albedo = texture2D(uMap, vUv).rgb * vColor;
        vec3 col = albedo * lambert(n, vWorld) + albedo * vec3(1.0, 0.9, 0.72) * (uGlow * uNight);
        // a touch of paint gloss from the sun (none for trees)
        float spec = pow(max(dot(reflect(-uSunDir, n), toCam / dist), 0.0), 40.0);
        col += uSunCol * spec * uGloss * (1.0 - uNight);
        gl_FragColor = vec4(applyFog(col, dist), 1.0);
      }`,
  });
}

// ---------- landmark models ----------
// By day like any textured model. At night: floodlights wash the building, strongest at its crown (in the
// accent colour at the very top), and some of its windows (the dark openings in its texture) are lit.
// ground, height: where the building stands and how tall it is (m); accent: the colour of the light at the top.
// windows: how brightly lit windows show (0 for buildings whose texture has dark ornament rather than plain openings).
export function landmarkMaterial(map, { ground = 0, height = 100, accent = [1, 0.9, 0.72], seed = 0, windows = 0 } = {}) {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uMap: { value: map }, uSpan: { value: new THREE.Vector3(ground, height, seed) }, uAccent: { value: V(...accent) }, uWindows: { value: windows } },
    vertexShader: /* glsl */ `
      varying vec3 vWorld, vNormal;
      varying vec2 vUv;
      void main() {
        vNormal = normal;
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      uniform sampler2D uMap;
      uniform vec3 uSpan, uAccent;
      uniform float uWindows;
      varying vec3 vWorld, vNormal;
      varying vec2 vUv;
      void main() {
        vec3 n = normalize(vNormal);
        vec3 toCam = cameraPosition - vWorld;
        float dist = length(toCam);
        vec3 albedo = texture2D(uMap, vUv).rgb;
        vec3 col = albedo * lambert(n, vWorld);
        float spec = pow(max(dot(reflect(-uSunDir, n), toCam / dist), 0.0), 40.0);
        col += uSunCol * spec * 0.08 * (1.0 - uNight);
        if (uNight > 0.001) {
          float h = clamp((vWorld.y - uSpan.x) / uSpan.y, 0.0, 1.0);
          // floodlights stand on the setbacks and shine up: the shaft is dim, the crown bright
          float wash = 0.2 + 1.05 * smoothstep(0.42, 0.9, h);
          vec3 washCol = mix(vec3(1.0, 0.9, 0.72), uAccent, smoothstep(0.78, 0.9, h));
          col += albedo * washCol * wash * uNight;
          // windows: one in three or so still lit, floor by floor
          float lum = dot(albedo, vec3(0.3, 0.59, 0.11));
          float opening = smoothstep(0.3, 0.17, lum);
          vec3 cell = floor(vec3(vWorld.x / 3.4, vWorld.y / 3.7, vWorld.z / 3.4));
          float lit = step(0.66, hash21(cell.xz * 1.3 + cell.y * 17.7 + uSpan.z));
          vec3 lamp = mix(vec3(1.0, 0.78, 0.46), vec3(0.85, 0.92, 1.0), step(0.75, hash21(cell.xz + cell.y * 3.1 + 5.0)));
          col += lamp * opening * lit * uNight * uWindows * (1.0 - 0.6 * smoothstep(0.8, 0.95, h));
        }
        gl_FragColor = vec4(applyFog(col, dist), 1.0);
      }`,
  });
}

// ---------- stand-in people: a blocky figure whose arms and legs swing in the vertex shader ----------
export function figureMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute vec3 aPart; // x: 0 body, 1 left leg, 2 right leg, 3 left arm, 4 right arm; y: height of the joint it swings from; z: 1 if the clothing tint applies
      attribute vec3 aAnim; // per person: walk phase (radians), swing amount 0..1, unused
      varying vec3 vWorld, vNormal, vColor;
      void main() {
        float swing = sin(aAnim.x) * aAnim.y * 0.62;
        float id = aPart.x;
        // left leg and right arm go forward together, and the other pair opposite
        float ang = (id > 0.5 && id < 1.5) || id > 3.5 ? swing : (id > 1.5 && id < 3.5 ? -swing : 0.0);
        float c = cos(ang), s = sin(ang);
        vec3 p = position, n = normal;
        p.y -= aPart.y;
        p.yz = vec2(c * p.y - s * p.z, s * p.y + c * p.z);
        n.yz = vec2(c * n.y - s * n.z, s * n.y + c * n.z);
        p.y += aPart.y + abs(sin(aAnim.x)) * 0.03 * aAnim.y;
        vec3 tint = vec3(1.0);
        #ifdef USE_INSTANCING_COLOR
          tint = instanceColor;
        #endif
        vColor = aColor * mix(vec3(1.0), tint, aPart.z);
        vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        vNormal = mat3(instanceMatrix) * n;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      varying vec3 vWorld, vNormal, vColor;
      void main() {
        vec3 n = normalize(vNormal);
        vec3 col = vColor * lambert(n, vWorld);
        gl_FragColor = vec4(applyFog(col, length(cameraPosition - vWorld)), 1.0);
      }`,
  });
}

// ---------- real character models: animation read from a texture (one texel per vertex per frame) ----------
// See people.js for how the textures are baked. Instanced, so a whole crowd is one draw call per character.
export function vatMaterial(map, posTex, norTex, verts, width) {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uMap: { value: map }, uPosTex: { value: posTex }, uNorTex: { value: norTex }, uVerts: { value: verts }, uWidth: { value: width } },
    vertexShader: /* glsl */ `
      uniform highp sampler2D uPosTex;
      uniform highp sampler2D uNorTex;
      uniform int uVerts, uWidth;
      attribute vec3 aAnim; // first frame of the clip, number of frames in it, position within it 0..1
      varying vec3 vWorld, vNormal, vColor;
      varying vec2 vUv;
      ivec2 cell(int frame) {
        int i = frame * uVerts + gl_VertexID;
        return ivec2(i % uWidth, i / uWidth);
      }
      void main() {
        int count = max(int(aAnim.y), 1), first = int(aAnim.x);
        float f = fract(aAnim.z) * float(count);
        int f0 = min(int(f), count - 1), f1 = (f0 + 1) % count;
        float k = fract(f);
        vec3 p = mix(texelFetch(uPosTex, cell(first + f0), 0).xyz, texelFetch(uPosTex, cell(first + f1), 0).xyz, k);
        vec3 n = mix(texelFetch(uNorTex, cell(first + f0), 0).xyz, texelFetch(uNorTex, cell(first + f1), 0).xyz, k) * 2.0 - 1.0;
        vColor = vec3(1.0);
        #ifdef USE_INSTANCING_COLOR
          vColor = instanceColor;
        #endif
        vUv = uv;
        vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        vNormal = mat3(instanceMatrix) * n;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      uniform sampler2D uMap;
      varying vec3 vWorld, vNormal, vColor;
      varying vec2 vUv;
      void main() {
        vec3 n = normalize(vNormal);
        vec3 col = texture2D(uMap, vUv).rgb * vColor * lambert(n, vWorld);
        gl_FragColor = vec4(applyFog(col, length(cameraPosition - vWorld)), 1.0);
      }`,
  });
}

// ---------- car head- and tail-lights (night only, unlit) ----------
export function glowMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env },
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      varying vec3 vColor;
      varying float vDist;
      void main() {
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        vColor = aColor;
        vDist = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      varying vec3 vColor;
      varying float vDist;
      void main() {
        float f = vDist * uFogDensity;
        gl_FragColor = vec4(vColor * (exp(-f * f) * uNight), 1.0);
      }`,
  });
}

// ---------- sky dome ----------
export function skyMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env },
    side: THREE.BackSide,
    // drawn after everything opaque (main.js renderOrder), on the far plane: only where nothing else is
    // does the sky's shader run (drawn first it was shaded under every building and street as well)
    depthTest: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
        gl_Position.z = gl_Position.w;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      ${SKY}
      varying vec3 vDir;
      // The moon as a lit ball: each point of the disc is a point on a sphere facing us, lit where it faces the
      // sun, so the phase and the tilt of its bright limb come out right by themselves.
      vec3 moonDisc(vec3 d, vec3 col) {
        float along = dot(d, uMoonDir);
        vec3 q = (d - uMoonDir * along) / uMoon.x;
        float rr = length(q);
        if (along < 0.0 || rr > 1.3 || uMoon.y <= 0.0) return col;
        float aa = fwidth(rr) * 1.2 + 0.01;
        float disc = 1.0 - smoothstep(1.0 - aa, 1.0, rr);
        vec3 n = q - uMoonDir * sqrt(max(1.0 - rr * rr, 0.0));
        float lit = smoothstep(-0.04, 0.06, dot(n, uSunTrue));
        // the seas: darker patches, fixed to the disc
        vec3 e1 = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)) + vec3(1e-4)), e2 = cross(e1, uMoonDir);
        vec2 uv = vec2(dot(q, e1), dot(q, e2));
        float mare = smoothstep(0.45, 0.72, vnoise(uv * 2.4 + 3.7) * 0.7 + vnoise(uv * 6.0 + 1.3) * 0.3);
        vec3 albedo = vec3(1.0, 0.97, 0.9) * (1.0 - 0.3 * mare);
        vec3 byDay = col + albedo * lit * 0.42;             // by day: pale, the blue showing through its dark part
        vec3 byNight = col + albedo * (lit * 1.4 + 0.012);   // at night: bright, and a trace of earthshine on the dark part
        return mix(col, mix(byDay, byNight, uNight), disc * uMoon.y);
      }
      void main() {
        vec3 d = normalize(vDir);
        if (uSkyMode > 0.5) {
          vec3 col = skyBase(d);
          // (the stars and planets of the real sky are points of their own, drawn after the dome: src/stars.js)
          float sd = max(dot(d, uSunTrue), 0.0);
          col += vec3(1.0, 0.93, 0.78) * pow(sd, 900.0) * 3.0 * (1.0 - uWeather.z) * smoothstep(-0.02, 0.01, uSunTrue.y);
          col = moonDisc(d, col);
          gl_FragColor = vec4(skyClouds(d, col), 1.0);
          return;
        }
        vec3 col = skyAt(d);
        float sd = max(dot(d, uSunDir), 0.0);
        col += mix(vec3(1.0, 0.93, 0.78) * pow(sd, 900.0) * 3.0, vec3(0.9, 0.93, 1.0) * (smoothstep(0.99982, 0.9999, sd) * (0.95 + 0.5 * vnoise(d.xz * 70.0 + d.y * 31.0)) + pow(sd, 700.0) * 0.1), uNight);
        vec3 g = floor(d * 420.0);
        float s = fract(sin(dot(g, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        col += vec3(0.9, 0.95, 1.0) * step(0.9985, s) * smoothstep(0.06, 0.35, d.y) * uNight * (0.4 + 0.6 * fract(s * 91.0));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

// the sky's uniforms and functions, for the real stars (src/stars.js: dimmed by skyClouds where each one is)
export { COMMON as SKY_COMMON_GLSL, SKY as SKY_GLSL };
