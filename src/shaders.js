// All materials share one small lighting model (hemisphere ambient + one sun/moon + distance haze)
// so that day and night can be blended with a single number, env.uNight.
// Colours are authored and lit directly in display space; nothing here uses three's colour management.

import * as THREE from 'three';
import { DRIVE_SIDE } from './handedness.js';
import { atlasUrl } from './perf.js';
import { pauses, whole } from './steps.js';

const V = (r, g, b) => new THREE.Vector3(r, g, b);

// A clear day: a stronger sun against a cooler, dimmer sky light, so sunlit and shaded walls part. The sky
// as a clear winter day over Tokyo photographs: a pale, whitish blue-grey haze at the horizon (fog), a
// moderate blue overhead (zenith; hue about 215 degrees, neither cyan nor violet). daySky() shapes between them.
const DAY = {
  sunDir: V(-0.38, 0.7, 0.6).normalize(),
  sun: V(1.0, 0.9, 0.74),
  sky: V(0.38, 0.46, 0.62),
  gnd: V(0.3, 0.29, 0.28),
  fog: V(0.74, 0.795, 0.855),
  zenith: V(0.36, 0.52, 0.74),
};
const NIGHT = {
  sunDir: V(0.42, 0.55, -0.72).normalize(),
  sun: V(0.07, 0.09, 0.15),
  sky: V(0.075, 0.099, 0.16),
  gnd: V(0.11, 0.085, 0.06),
  fog: V(0.135, 0.145, 0.225),
  zenith: V(0.018, 0.032, 0.082),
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
  uShopDetail: { value: 1 },
  uLights: { value: new THREE.Vector4(0, 1, -1, 1) }, // x late night: offices going dark 0..1, y the towers' illumination 0..1, z the hour in Japan for the shops (-1: all open), w how much shop light is on (sky.js)
  // the last frame (post.js: a half-size copy, only while roads are wet) and the camera that saw it: wet roads mirror it
  uGlowPrev: { value: null },
  uGlowMat: { value: new THREE.Matrix4() },
};
env.uCloudMap = { value: new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1) };
env.uCloudMap.value.needsUpdate = true;
// the contact map (shadows.js ContactMap): how near and how hemmed in by buildings each spot of ground is;
// uContactBox: its west edge (x), its south edge (z), 1 / its size (m), and its strength (0: off, nothing is read)
env.uContact = { value: new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1) };
env.uContact.value.needsUpdate = true;
env.uContactBox = { value: new THREE.Vector4(0, 0, 1, 0) };
// bumped whenever the districts and tiles drawn change (bakeStreetLight): the contact map is drawn again
export const contactState = { serial: 0 };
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
  sky: V(0.33, 0.29, 0.43),
  gnd: V(0.2, 0.15, 0.14),
  fog: V(0.65, 0.45, 0.54),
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
uniform sampler2D uStreet, uSpill;
uniform vec4 uStreetBox;
uniform vec2 uDusk; // dusk: how much of it, how bright (setNight)
uniform vec4 uFwLight[16];
uniform int uFwCount;
uniform float uShopDetail; // 1: shops' rooms and reflections close to; 0: their averages only (the lowest settings)
uniform vec4 uWeather, uLights; // (the real sky, sky.js: weather; lights going out late at night)
uniform sampler2D uGlowPrev; // the last frame (post.js: a half-size copy, only while the ground is wet)
uniform mat4 uGlowMat;       // ... and the camera that saw it
uniform sampler2D uContact;  // the contact map (shadows.js ContactMap)
uniform vec4 uContactBox;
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
// ---- the clear sky by day, and the haze that matches it
// uFogCol is the colour at the horizon and uZenith the one overhead. By day (skyDayK) the horizon is warmer
// and brighter on the sun's side and cooler away from it (the more so the lower the sun), the brightening
// towards it is packed into the lowest few degrees (SKY_BAND), and the haze glows round the sun (aureole:
// forward scattering, a Henyey-Greenstein lobe, soft, no edge). Haze on distant things takes the colour of
// the horizon in the same direction (hazeAt), so far buildings melt into the sky with no seam. Cloud cover
// (uWeather.z) flattens all of it to the plain colours; dusk and night keep the old sky (skyBase).
uniform vec3 uZenith, uSunTrue;
uniform float uSkyMode;
#define SKY_BAND_LOW 0.06   // in sin(elevation): the bright band hugging the horizon (about 3.5 degrees)
#define SKY_BAND_HIGH 0.35  // ... and the gentle lightening below the zenith (about 20 degrees)
#define SKY_AUREOLE_G 0.76  // how tightly the haze's glow hugs the sun (0 none .. 1 a point)
#define SKY_AUREOLE 0.012   // its strength (0.37 at the sun, 0.22 at 10 degrees, 0.04 at 30)
vec3 skySunDir() { return uSkyMode > 0.5 ? uSunTrue : uSunDir; }
float skyDayK() { return 1.0 - smoothstep(0.0, 0.6, uNight); }
float skyBand(float h) { return 0.55 * exp(-h / SKY_BAND_LOW) + 0.45 * exp(-h / SKY_BAND_HIGH); }
// the horizon's colour by day, looking along d (only its heading counts)
vec3 dayHorizon(vec3 d, vec3 s, float clear) {
  vec2 a = normalize(d.xz + vec2(1e-5)), b = normalize(s.xz + vec2(1e-5));
  float toward = dot(a, b) * 0.5 + 0.5;
  float k = clear * mix(0.55, 1.0, 1.0 - smoothstep(0.15, 0.8, s.y));
  vec3 tint = mix(vec3(0.93, 0.97, 1.04), vec3(1.07, 1.03, 0.95), toward * toward * (3.0 - 2.0 * toward));
  return uFogCol * mix(vec3(1.0), tint, k);
}
vec3 aureole(vec3 d, vec3 s, float clear) {
  const float g = SKY_AUREOLE_G;
  float hg = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * dot(d, s), 1.5);
  return mix(vec3(1.0, 0.95, 0.86), uSunCol, 0.3) * (SKY_AUREOLE * hg * clear * smoothstep(-0.05, 0.02, s.y));
}
// the sky by day in direction d, no cloud
vec3 daySky(vec3 d) {
  vec3 s = skySunDir();
  float clear = 1.0 - uWeather.z, band = skyBand(max(d.y, 0.0));
  return mix(uZenith, dayHorizon(d, s, clear), band) + aureole(d, s, clear) * (0.6 + 0.6 * band);
}
// the haze's colour looking along d: the horizon in that direction (as daySky has it at elevation 0)
vec3 hazeAt(vec3 d) {
  float k = skyDayK();
  if (k <= 0.0) return uFogCol;
  vec3 s = skySunDir(), h = normalize(vec3(d.x, 0.0, d.z) + vec3(0.0, 1e-4, 0.0));
  float clear = 1.0 - uWeather.z;
  return mix(uFogCol, dayHorizon(h, s, clear) + aureole(h, s, clear) * 1.2, k);
}
// Thin urban haze between city blocks. Fade it out in dense weather and
// retain the original extinction at the far horizon.
float cityHaze(float f) {
  float clearAir = 1.0 - smoothstep(0.00022, 0.00055, uFogDensity);
  float air = f * (1.0 - smoothstep(0.35, 1.45, f));
  return 1.0 - exp(-f * f - air * clearAir * mix(0.39, 0.65, uNight));
}
vec3 applyFog(vec3 col, vec3 wp) {
  vec3 to = wp - cameraPosition;
  float dist = length(to), f = dist * uFogDensity;
  return mix(col, hazeAt(to / max(dist, 1e-3)), cityHaze(f));
}
// (for shaders that know the distance only: the haze of the direction the camera looks)
vec3 applyFog(vec3 col, float dist) {
  float f = dist * uFogDensity;
  return mix(col, hazeAt(-vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2])), cityHaze(f));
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
// uSpill is the light spilling out of the shop fronts (shopSpill), white to warm by the shop, on the ground and up
// the lowest storeys only (a low roof right beside the shop that lights it stays dark).
#define SPILL_COOL vec3(0.9, 0.97, 1.05)
#define SPILL_WARM vec3(1.0, 0.74, 0.46)
vec3 streetLight(vec3 wp, vec3 n) {
  if (uNight <= 0.001) return vec3(0.0);
  vec2 at = (wp.xz - uStreetBox.xy) * uStreetBox.zw;
  vec4 lamps = texture2D(uStreet, at);
  vec2 m = texture2D(uSpill, at).rg;
  float up = max(n.y, 0.0);
  // in the narrow streets lined with shops (alpha) the lamps of the main roads behind them hardly reach the
  // ground: the light there is the shops' own, and it falls off away from them
  vec3 l = lamps.rgb * (1.0 - 0.5 * clamp(lamps.a, 0.0, 1.0) * exp(-max(wp.y - 3.0, 0.0) / 6.0));
  float spill = m.r * mix(exp(-max(wp.y - 3.0, 0.0) / 4.0), exp(-max(wp.y - 0.3, 0.0) / 1.2), up);
  l += mix(SPILL_COOL, SPILL_WARM, clamp(m.g / max(m.r, 1e-4), 0.0, 1.0)) * spill;
  l /= 1.0 + 0.55 * max(l.r, max(l.g, l.b)); // where many lamps overlap (junctions, Times Square) the eye has adapted: no burnt-out patches
  return l * (uNight * exp(-max(wp.y - 5.0, 0.0) / 7.0) * (0.5 + 0.5 * n.y)) + (uFwCount > 0 ? fireworkLight(wp, n) : vec3(0.0));
}
// CONTACT (shadows.js ContactMap): the sky's light and the bounce reach less of the ground at the foot of a
// wall, less of the lowest few metres of the wall, and less of a narrow lane or a courtyard than of an open
// street: buildings stand on the ground instead of on top of it. A map of the buildings seen from above,
// blurred at two sizes, gives r: how much building lies within a few metres, g: within some 12 m, b: their
// mean height (x g). Points are read a little out from the face they lie on. Level faces above the ground
// (roofs, decks) are left alone; so is the sun's own light; lamplight a little only (the street at night).
#define CONTACT_NEAR 0.55  // at the foot of a wall (r is about 0.5 there)
#define CONTACT_ENCL 0.4   // in a lane or a courtyard (g up to about 0.8), fading out up the walls round it
#define CONTACT_MAX 0.42   // never more than this much of the ambient light taken away
float contactAO(vec3 wp, vec3 n) {
  if (uContactBox.w <= 0.0 || wp.y > 90.0) return 1.0; // (high up nothing reaches: no need to read the map)
  vec2 at = wp.xz + n.xz * 1.2;
  vec2 uv = vec2(at.x - uContactBox.x, uContactBox.y - at.y) * uContactBox.z; // (the map is drawn looking down, north up)
  vec2 c = abs(uv - 0.5);
  float edge = 1.0 - smoothstep(0.36, 0.47, max(c.x, c.y));
  if (edge <= 0.0) return 1.0;
  vec3 m = texture2D(uContact, uv).rgb;
  float y = max(wp.y, 0.0);
  float hMean = m.b / max(m.g, 0.02) * 128.0;
  float under = 1.0 - smoothstep(0.0, 1.0, y / max(hMean, 4.0));
  float occ = CONTACT_NEAR * m.r * exp(-y / 2.5) + CONTACT_ENCL * m.g * under;
  occ *= 1.0 - step(0.5, n.y) * smoothstep(0.6, 2.0, y);
  return 1.0 - min(occ, CONTACT_MAX) * uContactBox.w * edge;
}
vec3 lambert(vec3 n, vec3 wp) {
  float sun = max(dot(n, uSunDir), 0.0);
  if (sun > 0.0) sun *= sunShadow(wp, n);
  float ao = contactAO(wp, n);
  return (skyFill(n) + streetBounce(wp, n)) * ao + uSunCol * sun + streetLight(wp, n) * mix(1.0, ao, 0.35);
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
// The shops' light on the pavement, on the same map's ground: red how strong, green how much of it is warm.
// Baked again whenever the shops open or shut (shopsByHour).
const spillTarget = new THREE.WebGLRenderTarget(2048, 2048, { type: THREE.HalfFloatType, format: THREE.RGFormat, depthBuffer: false });
env.uSpill = { value: spillTarget.texture };
const quad = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);
const sums = { // plain sums, the alpha too (AdditiveBlending would weight the colour by alpha and square the alpha)
  depthTest: false, depthWrite: false, transparent: true,
  blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
};
// draws parts ([geometry, material], ...) into target, from black (the geometries and materials are kept: the
// materials live for good, so that their programs are never dropped and compiled again)
const drawMesh = new THREE.Mesh(), drawCamera = new THREE.Camera();
drawMesh.frustumCulled = false;
function drawInto(renderer, target, parts) {
  const before = renderer.getRenderTarget(), colour = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha(), auto = renderer.autoClear;
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.autoClear = false;
  for (const [geometry, material] of parts) {
    if (!geometry.instanceCount) continue;
    drawMesh.geometry = geometry;
    drawMesh.material = material;
    renderer.render(drawMesh, drawCamera);
  }
  drawMesh.geometry = drawMesh.material = null;
  renderer.autoClear = auto;
  renderer.setClearColor(colour, alpha);
  renderer.setRenderTarget(before);
}
// instanced quads, `stride` floats per instance, attributes: [[name, size, offset], ...]
function quads(values, stride, attributes) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(quad, 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const data = new THREE.InstancedInterleavedBuffer(new Float32Array(values.length ? values : new Array(stride).fill(0)), stride);
  for (const [name, size, offset] of attributes) geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(data, size, offset));
  geometry.instanceCount = values.length / stride;
  return geometry;
}
// Quads on the ground in front of shop fronts, pools: [x, z (the middle of the front), nx, nz (its outward
// normal), half its width (m), how strong, how warm, ...]. With shopMaterial(true) the light from the shop
// (red: how strong, green: how much of it warm), with shopMaterial(false) how much shop front there is about
// (alpha: the narrow streets lined with shops, where the lamps of the main roads behind them hardly reach,
// streetLight()).
const shopQuads = (pools) => quads(pools, 7, [['aFront', 4, 0], ['aPool', 3, 4]]);
function shopMaterial(light) {
  return new THREE.ShaderMaterial({
    ...sums,
    side: THREE.DoubleSide, // (the pools turn every way: some quads land back to front)
    uniforms: { uBox: env.uStreetBox, uReach: { value: light ? new THREE.Vector3(3, -0.6, 9) : new THREE.Vector3(7, -1, 22) } },
    vertexShader: /* glsl */ `
      attribute vec4 aFront; // the middle of the shop's front (x, z), its outward normal
      attribute vec3 aPool;  // half its width (m), how strong, how warm
      uniform vec4 uBox;
      uniform vec3 uReach;   // how far past its ends, from how far inside to how far out (m)
      varying vec2 vAt;
      varying vec3 vPool;
      void main() {
        vAt = vec2(position.x * (aPool.x + uReach.x), mix(uReach.y, uReach.z, position.y * 0.5 + 0.5)); // (along, out, m)
        vPool = aPool;
        vec2 t = vec2(-aFront.w, aFront.z);
        vec2 xz = aFront.xy + t * vAt.x + aFront.zw * vAt.y;
        gl_Position = vec4((xz - uBox.xy) * uBox.zw * 2.0 - 1.0, 0.0, 1.0);
      }`,
    fragmentShader: light ? /* glsl */ `
      varying vec2 vAt;
      varying vec3 vPool;
      void main() {
        // full across the front, softening past its ends; strongest at the glass, fading out across the pavement
        float along = 1.0 - smoothstep(vPool.x - 1.2, vPool.x + 2.8, abs(vAt.x));
        float out_ = exp(-max(vAt.y, 0.0) / 1.7) * (1.0 - smoothstep(6.0, 9.0, vAt.y));
        float k = vPool.y * along * out_;
        gl_FragColor = vec4(k, k * vPool.z, 0.0, 0.0);
      }` : /* glsl */ `
      varying vec2 vAt;
      varying vec3 vPool;
      void main() {
        float along = 1.0 - smoothstep(vPool.x, vPool.x + 7.0, abs(vAt.x));
        float out_ = exp(-max(vAt.y, 0.0) / 9.0) * (1.0 - smoothstep(16.0, 22.0, vAt.y));
        gl_FragColor = vec4(0.0, 0.0, 0.0, 0.5 * along * out_);
      }`,
  });
}
// a lamp: the ground under it lit at its colour and less further out, as a bare lamp at that height would
const lampMaterial = new THREE.ShaderMaterial({
  ...sums,
  uniforms: { uBox: env.uStreetBox },
  vertexShader: /* glsl */ `
    attribute vec3 aPlace, aColour;
    uniform vec4 uBox;
    varying vec2 vAt;
    varying vec3 vColour;
    void main() {
      vAt = position.xy * 6.0;                       // in lamp heights from the foot of the lamp
      vColour = aColour;
      vec2 xz = aPlace.xy + vAt * aPlace.z;
      gl_Position = vec4((xz - uBox.xy) * uBox.zw * 2.0 - 1.0, 0.0, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    varying vec2 vAt;
    varying vec3 vColour;
    void main() {
      float d2 = dot(vAt, vAt);
      float edge = max(1.0 - d2 / 36.0, 0.0);
      gl_FragColor = vec4(vColour * pow(1.0 + d2, -1.5) * edge * edge, 0.0);
    }`,
});
const frontMaterial = shopMaterial(false), poolMaterial = shopMaterial(true);
export const streetLightMaterials = [lampMaterial, frontMaterial, poolMaterial]; // (main.js draws them once at boot)
const hourNow = () => { const hr = env.uLights.value.z; return hr < 0 ? -1 : Math.floor(hr * 12); };

// One place's share of the street light (a district or a tile), built once when it loads and drawn into the map
// by every bake while it is shown: streetLightPlace(lights, offset, box).
// lights: [x, z, height above the ground (m), red, green, blue, ...] in the place's metres; offset: where those
// are in world metres ({ x, z }); box: the place's world box. A negative height is a shop front (shopSpill()
// below): its pool goes into the shops' own map (spillTarget), which streetLight() keeps to the ground and the
// lowest storeys, so that it never lights the roofs of the low buildings it comes from. The colour of the main
// map stays the lamps' and signs' alone (cars, rain and the sky's glow read it as before).
// Returns { reach (world box the map must cover: the box and every lamp's pool), dispose() }.
export function streetLightPlace(lights, offset = { x: 0, z: 0 }, box = null) {
  return whole(streetLightPlaceSteps(lights, offset, box));
}
// The same in steps (a generator: a pause every few ms), for a district built between frames (district.js).
export function* streetLightPlaceSteps(lights, offset = { x: 0, z: 0 }, box = null, due = pauses()) {
  const ox = offset.x, oz = offset.z, lamps = [], shops = [];
  const reach = box ? { ...box } : { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
  for (let i = 0; i < lights.length; i += 6) {
    if (i % 3072 === 0 && due()) yield 'light map';
    const x = lights[i] + ox, z = lights[i + 1] + oz, r = lights[i + 2] * 6; // how far a lamp's light spreads
    (lights[i + 2] < 0 ? shops : lamps).push(x, z, lights[i + 2], lights[i + 3], lights[i + 4], lights[i + 5]);
    reach.x0 = Math.min(reach.x0, x - r); reach.x1 = Math.max(reach.x1, x + r);
    reach.z0 = Math.min(reach.z0, z - r); reach.z1 = Math.max(reach.z1, z + r);
  }
  // (how much shop front there is about, from every shop, open or not)
  const fronts = [];
  for (let i = 0; i < shops.length; i += 6) {
    if (i % 3072 === 0 && due()) yield 'light map';
    const ang = (Math.round(shops[i + 3]) % 1024) / 1023 * 2 * Math.PI - Math.PI;
    fronts.push(shops[i], shops[i + 1], Math.cos(ang), Math.sin(ang), -1 - shops[i + 2], 1, 0);
  }
  const at = hourNow(), hr = env.uLights.value.z;
  const pools = yield* spillPoolsSteps(shops, hr, due);
  const place = {
    reach,
    shops,
    lamps: quads(lamps, 6, [['aPlace', 3, 0], ['aColour', 3, 3]]),
    fronts: shopQuads(fronts),
    pools: shopQuads(pools),
    at, // the hour (5-minute step) its pools are for
    dispose() {
      spill.places = spill.places.filter((p) => p !== place); // (not drawn again before the next bake)
      place.lamps.dispose();
      place.fronts.dispose();
      place.pools.dispose();
      place.shops = [];
    },
  };
  return place;
}
// The street light map of every place shown (streetLightPlace's), in world metres: a margin past their reach.
const spill = { renderer: null, places: [], drawn: null, own: null, job: null };
export function bakeStreetPlaces(renderer, places) {
  if (!places.length) return;
  const margin = 80, b = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
  for (const { reach: r } of places) { b.x0 = Math.min(b.x0, r.x0); b.x1 = Math.max(b.x1, r.x1); b.z0 = Math.min(b.z0, r.z0); b.z1 = Math.max(b.z1, r.z1); }
  const x0 = b.x0 - margin, z0 = b.z0 - margin, w = b.x1 - b.x0 + 2 * margin, d = b.z1 - b.z0 + 2 * margin;
  env.uStreetBox.value.set(x0, z0, 1 / w, 1 / d);
  contactState.serial++;
  const parts = [];
  for (const p of places) parts.push([p.lamps, lampMaterial]);
  for (const p of places) parts.push([p.fronts, frontMaterial]);
  drawInto(renderer, streetTarget, parts);
  spill.renderer = renderer;
  spill.places = places.slice();
  drawSpill();
}
function drawSpill() {
  drawInto(spill.renderer, spillTarget, spill.places.map((p) => [p.pools, poolMaterial]));
  spill.drawn = spill.places.every((p) => p.at === spill.places[0].at) ? spill.places[0]?.at : null;
}
// bounds: { x0, x1, z0, z1 } in metres; lights: as streetLightPlace's, in world metres. (One map from one list
// of lights, built and let go at each call: main.js keeps a place per district and bakes them.)
export function bakeStreetLight(renderer, bounds, lights) {
  const place = streetLightPlace(lights);
  place.reach = { ...bounds };
  bakeStreetPlaces(renderer, [place]);
  spill.own?.dispose();
  spill.own = place;
}
// The shops' pools of light for the hour in Japan now (env.uLights z, sky.js; -1: every shop open): baked
// again when that has moved on five minutes, so that a shop's pool goes out as it shuts. Called every frame:
// the places' pools are worked out again a few ms a frame, one place after another, and the map is drawn
// again once they all are.
export function shopsByHour() {
  if (!spill.renderer) return;
  const at = hourNow();
  let job = spill.job;
  if (job && (job.at !== at || !spill.places.includes(job.place))) job = spill.job = null; // (moved on again, or gone)
  if (!job) {
    const place = spill.places.find((p) => p.at !== at);
    if (place) job = spill.job = { place, at, gen: spillPoolsSteps(place.shops, env.uLights.value.z, pauses()) };
  }
  if (job) {
    const r = job.gen.next();
    if (!r.done) return;
    spill.job = null;
    job.place.pools.dispose();
    job.place.pools = shopQuads(r.value);
    job.place.at = at;
    if (spill.places.some((p) => p.at !== at)) return;
  } else if (spill.drawn === at) return;
  drawSpill();
}

// ---------- shop fronts: which shop stands where on a wall (buildingMaterial draws them; shopSpill lights the
// pavement in front of them). The same numbers in JavaScript and in the shader (an integer hash, exact in both).
// A wall is cut into modules of about SHOP_MODULE[flavour] m, each boundary moved a little, and now and then a
// boundary left out (one shop over two modules); a wall under 7.5 m is one shop. Every shop then gets a kind
// from SHOP_KINDS[flavour] (TOWER_KINDS under towers), drawn again once when it would repeat its left-hand
// neighbour's. flavour (city.js shopFlavours): 0 calm streets, 1 shopping, 2 nightlife, 3 elegant, 4 old town.
// Kinds: 0 convenience store, 1 izakaya, 2 cafe or bakery, 3 drugstore, 4 shop or eatery (shopSub), 5 lobby,
// 6 shutter down (an empty shop), 7 a house's or flats' front door.
export const SHOP_MODULE = [6.0, 5.2, 4.4, 7.5, 4.6];
export const SHOP_KINDS = [
  [0.06, 0.05, 0.07, 0.03, 0.24, 0.17, 0.12, 0.26],
  [0.10, 0.14, 0.13, 0.10, 0.42, 0.07, 0.02, 0.02],
  [0.08, 0.34, 0.06, 0.07, 0.37, 0.05, 0.02, 0.01],
  [0.02, 0.02, 0.14, 0.02, 0.55, 0.20, 0.03, 0.02],
  [0.04, 0.20, 0.08, 0.03, 0.47, 0.02, 0.13, 0.03],
];
// under towers (over 60 m, or glass): lobbies mostly, a few convenience stores, cafes and shops; no izakaya, no shutters
export const TOWER_KINDS = [0.12, 0, 0.13, 0.03, 0.07, 0.65, 0, 0];
const SHOP_GAP = 0.2;
const ihash = (x) => {
  x = (x ^ (x >>> 16)) >>> 0;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x = (x ^ (x >>> 15)) >>> 0;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
};
const hk = (key, i, salt) => (ihash((Math.imul(key, 0x9e3779b1) + Math.imul(i, 0x85ebca77) + Math.imul(salt, 0xc2b2ae3d)) >>> 0) >>> 8) / 16777216;
// a wall's own number (city.js passes it to the shader): from where it starts and which side it is of the outline
export const wallKey = (x0, z0, i) => ihash((Math.imul(Math.round(x0 * 8) | 0, 73856093) ^ Math.imul(Math.round(z0 * 8) | 0, 19349663) ^ Math.imul(i, 83492791)) >>> 0) & 0xffff;
// how tall a building is, for its ground floor: 0 low, 1 over 28 m (no front doors), 2 a tower (TOWER_KINDS)
export const shopTall = (b) => (b.g || (b.t || b.h) > 60 ? 2 : (b.t || b.h) > 28 ? 1 : 0);
// the shops along a wall of length len: [{ a, b, kind, sub, j }], a and b in m from its start
export function shopsOnWall(len, key, flavour, tall) {
  const M = SHOP_MODULE[flavour] || 6, N = len < 7.5 ? 1 : Math.max(1, Math.floor(len / M + 0.5)), m = len / N;
  const edge = (k) => (k <= 0 ? 0 : k >= N ? len : (k + (hk(key, k, 1) - 0.5) * 0.56) * m);
  const gap = (k) => k > 0 && k < N && hk(key, k, 2) < SHOP_GAP && !(k > 1 && hk(key, k - 1, 2) < SHOP_GAP);
  const out = [];
  for (let j = 0; j < N; j++) {
    if (gap(j)) continue;
    const k2 = gap(j + 1) ? j + 2 : j + 1, a = edge(j), b = edge(k2), jl = j === 0 ? -1 : gap(j - 1) ? j - 2 : j - 1;
    const kind = shopKind(key, j, jl, flavour, tall, b - a), sub = shopSub(key, j, flavour);
    // its name: which of the names for its kind (as the shader; another than its left-hand neighbour's)
    const kl = jl < 0 ? -1 : baseKind(key, jl, flavour, tall, 3), R = SHOP_NAMES(kind, sub);
    const twin = kind === kl && (kind !== 4 || sub === shopSub(key, jl, flavour));
    const ti = twin ? (Math.min(Math.floor(hk(key, jl, 6) * R), R - 1) + 1 + Math.min(Math.floor(hk(key, j, 6) * (R - 1)), R - 2)) % R : Math.min(Math.floor(hk(key, j, 6) * R), R - 1);
    out.push({ a, b, kind, sub, j, ti, R });
  }
  return out;
}
// how many names there are for a kind of shop (tools/make_signs.py FASCIA)
const SHOP_NAMES = (kind, sub) => (kind === 0 ? 3 : kind === 1 ? 5 : kind === 2 ? 4 : kind === 3 ? 3 : sub === 0 ? 6 : sub === 1 ? 4 : sub === 2 ? 4 : 3);
function baseKind(key, j, flavour, tall, salt) {
  const t = tall === 2 ? TOWER_KINDS : SHOP_KINDS[flavour] || SHOP_KINDS[0], h = hk(key, j, salt);
  let acc = 0;
  for (let q = 0; q < 8; q++) { acc += t[q]; if (h < acc) return q; }
  return 7;
}
function shopKind(key, j, jl, flavour, tall, w) {
  let kind = baseKind(key, j, flavour, tall, 3);
  if (jl >= 0 && kind < 5 && kind === baseKind(key, jl, flavour, tall, 3)) kind = baseKind(key, j, flavour, tall, 19);
  if (tall && kind === 7) kind = 5;
  if ((kind === 0 || kind === 3) && w < 4.5) kind = 4;
  return kind;
}
// a shop or eatery (kind 4): 0 an eatery, 1 a boutique, 2 an old shop, 3 a service (hairdresser, estate agent, laundry)
export function shopSub(key, j, flav) {
  const h = hk(key, j, 5);
  return flav === 3 ? (h < 0.8 ? 1 : 0) : flav === 4 ? (h < 0.65 ? 2 : 0) : flav === 2 ? (h < 0.85 ? 0 : 3)
    : flav === 1 ? (h < 0.5 ? 0 : h < 0.85 ? 1 : 3) : h < 0.5 ? 0 : h < 0.6 ? 2 : 3;
}
// Opening hours, by the clock in Japan (hr; -1: open, as always), each shop a little apart. Returns 0 open,
// 1 getting ready (an izakaya before it opens: 準備中, its curtain taken in), 2 shut with the lights off,
// 3 shutter down. Convenience stores and lobbies never shut. On shopping and nightlife streets nothing pulls its
// shutter down between late morning and 22:30, and the services there only ever turn their lights off.
// (as shopState() in the building shader)
export function shopState(key, j, kind, sub, flav, hr) {
  if (kind === 6) return 3;
  if (hr < 0 || kind === 0 || kind >= 5) return 0;
  const busy = flav === 1 || flav === 2, ho = hk(key, j, 15), hc = hk(key, j, 16), hl = hk(key, j, 17);
  let o, cl, o2 = -1, c2 = -1; // (o2..c2: an izakaya's lunch sitting)
  if (kind === 1) {
    cl = hc < 0.3 ? 26 + hc * 9 : 23 + 1.5 * (hc - 0.3);
    if (hl < (busy ? 0.78 : 0.3)) o = 10.75 + 0.25 * ho; // open from lunch on
    else { o = 16.5 + ho; if (hl > 0.85) { o2 = 11.5; c2 = 14; } } // dinner only, a few with a lunch sitting
  } else if (kind === 2) { o = 7 + 2.5 * ho; cl = busy ? 22 + 1.5 * hc : 19 + 3 * hc; }
  else if (kind === 3) { o = 9 + ho; cl = busy ? 22 + 2 * hc : 21 + 2 * hc; }
  else if (sub === 0) { o = busy ? 10.5 + 0.5 * ho : 11 + 0.5 * ho; cl = hc < 0.2 ? 26 + 12.5 * hc : busy ? 22 + 2 * hc : 21.5 + 2.5 * hc; }
  else if (sub === 1) { o = busy ? 10.5 + 0.5 * ho : 11; cl = busy ? 22 + hc : 20 + hc; }
  else if (sub === 2) { o = 9 + ho; cl = 18 + hc; }
  else { o = 10; cl = busy ? 20 + hc : 19 + hc; }
  const hh = hr < o && hr + 24 < cl ? hr + 24 : hr;
  if ((hh >= o && hh < cl) || (hr >= o2 && hr < c2)) return 0;
  if (kind === 1 && hr >= 8 && hr < o) return 1;
  if (busy && ((kind === 4 && sub === 3) || (hr >= 10.5 && hr < 22.5))) return 2;
  return hk(key, j, 18) < 0.7 ? 3 : 2;
}
// how much light each kind of shop throws onto the pavement at night, and how warm it is (0 the white of a
// convenience store .. 1 an izakaya's lamps); a shop or eatery by shopSub
const SPILL_OF = [3.0, 1.9, 2.1, 3.2, 2.1, 1.3, 0, 0.3];
const SPILL_SUB = [1, 1.05, 0.8, 0.7];
const WARM_OF = [0.05, 1, 0.8, 0.1, 0.75, 0.6, 0, 0.9];
const WARM_SUB = [0.75, 0.5, 0.9, 0.25];

// Shop light spilling onto the pavement (buildingMaterial draws the shops): a pool in front of each shop, as
// wide as it is and fading out from its front, strongest where the shop is brightest; a shop that is shut throws
// none (shopState, by the hour: bakeStreetLight bakes the pools again as shops open and shut). The walls and their
// numbers are city.js addBuilding's (the outline turned the same way, the same keys); b.sf is the building's
// flavour (city.js shopFlavours).
// buildings: city.json's ({ p: outline [x, z, ...], h, m, sf }); returns entries in bakeStreetLight's terms:
// [x, z (the middle of the shop's front), -1 - half its width, its normal's angle + 1024 x (kind + 8 sub + 32
// flavour + 256 small), its wall's number + 65536 x its index on the wall, 0, ...]
export function shopSpill(buildings) {
  return whole(shopSpillSteps(buildings));
}
// The same in steps (a generator: a pause every few ms), for a district built between frames (district.js).
export function* shopSpillSteps(buildings, due = pauses()) {
  const out = [];
  for (const b of buildings) {
    if (due()) yield 'shop light';
    let p = b.p;
    const n = p.length / 2;
    if (n < 3 || !(b.h > 2.5) || (b.m || 0) >= 0.5) continue;
    let area = 0;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; area += p[2 * i] * p[2 * j + 1] - p[2 * j] * p[2 * i + 1]; }
    area /= 2;
    if (area < 0) { // (as addBuilding turns it)
      const r = new Array(p.length);
      for (let i = 0; i < n; i++) { r[2 * i] = p[2 * (n - 1 - i)]; r[2 * i + 1] = p[2 * (n - 1 - i) + 1]; }
      p = r;
    }
    const small = Math.abs(area) < 160 && b.h < 10 ? 1 : 0, tall = shopTall(b), flav = Math.min(b.sf || 0, 4);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, x0 = p[2 * i], z0 = p[2 * i + 1], dx = p[2 * j] - x0, dz = p[2 * j + 1] - z0;
      const len = Math.hypot(dx, dz);
      if (len < 3) continue;
      const nx = dz / len, nz = -dx / len; // (the wall's outward normal, as addBuilding's)
      const ang = Math.round(((Math.atan2(nz, nx) + Math.PI) / (2 * Math.PI)) * 1023);
      const key = wallKey(x0, z0, i);
      for (const s of shopsOnWall(len, key, flav, tall)) {
        if (!SPILL_OF[s.kind]) continue;
        const t = (s.a + s.b) / 2 / len;
        out.push(x0 + dx * t, z0 + dz * t, -1 - (s.b - s.a) / 2, ang + 1024 * (s.kind + 8 * s.sub + 32 * flav + 256 * small), key + 65536 * Math.min(s.j, 255), 0);
      }
    }
  }
  return out;
}
// the pools of shop light for the hour hr, from shopSpill's entries: [x, z, nx, nz, half width, strength, warmth, ...]
// (a generator: a pause every few ms; steps.js)
function* spillPoolsSteps(shops, hr, due) {
  const out = [];
  for (let i = 0; i < shops.length; i += 6) {
    if (i % 3072 === 0 && due()) yield 'shop light';
    const c = Math.round(shops[i + 3]), ang = (c % 1024) / 1023 * 2 * Math.PI - Math.PI, q = Math.floor(c / 1024);
    const kind = q & 7, sub = (q >> 3) & 3, flav = (q >> 5) & 7, small = (q >> 8) & 1;
    const id = Math.round(shops[i + 4]), key = id & 0xffff, j = Math.floor(id / 65536);
    if (shopState(key, j, kind, sub, flav, hr) !== 0) continue;
    let k = SPILL_OF[kind] * (kind === 4 ? SPILL_SUB[sub] : 1) * (small ? 0.5 : 1);
    if (kind === 5 && hr >= 0 && (hr > 23 || hr < 6)) k *= 0.55;
    out.push(shops[i], shops[i + 1], Math.cos(ang), Math.sin(ang), -1 - shops[i + 2], k, kind === 4 ? WARM_SUB[sub] : WARM_OF[kind]);
  }
  return out;
}

// ---------- the sky, as a function: the dome draws it and glass mirrors it ----------
const SKY = /* glsl */ `
uniform sampler2D uClouds; // the cloud layer, drawn once (bakeClouds)
// The sky in direction d: the gradient, the glow round the sun or moon, and a drifting layer of
// fair-weather cloud that thins and flattens towards the horizon. (The discs and the stars are
// added by the dome itself.)
// The real sky (uSkyMode 1, src/sky.js) adds: the sun's glow where the sun really is (uSunTrue) and the
// moon's (uMoonDir); cloud cover from the weather, or from a map of it (uCloudMap); grey flat cloud when
// overcast; the city's light on the cloud base at night (uCityGlow); high thin cloud. With uSkyMode 0
// every line computes what it always did.
uniform vec3 uMoonDir, uCityGlow; // (uSkyMode, uSunTrue, uZenith: COMMON)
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
  // by day the clear-sky model above (daySky); the old gradient fades out as the day does
  float dayK = skyDayK();
  if (dayK > 0.0) col = mix(col, daySky(d), dayK);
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
let fasciaTex = null;
function fasciaTexture() {
  if (!fasciaTex) {
    // (the tools build cities without a page: a blank texture there)
    fasciaTex = typeof document === 'undefined' ? new THREE.Texture() : new THREE.TextureLoader().load(atlasUrl('signs/signs-f.png'));
    fasciaTex.userData.shared = true; // (one copy for every district)
    fasciaTex.anisotropy = 8;
    fasciaTex.minFilter = THREE.LinearMipmapLinearFilter;
  }
  return fasciaTex;
}
export function buildingMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uFascia: { value: fasciaTexture() } },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute vec4 aUv;    // x: bays along the wall, y: height above ground (m), z, w: this tier's base and top (m)
      attribute vec4 aInfo;  // x: per-building seed, y: 1 = roof, z: 1 = glass facade, w: style (+8 plant-floor screen, +16 Times Square screens), over 255
      attribute vec4 aB;     // x: the whole building's top (m), y: width of one bay (m), z: the wall's length (m), w: its shop fronts (city.js)
      varying vec3 vWorld, vNormal, vColor;
      varying vec4 vUv4, vInfo;
      varying vec2 vB;
      flat varying vec2 vShop;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz; vNormal = normal; vColor = aColor; vUv4 = aUv; vInfo = aInfo; vB = aB.xy; vShop = aB.zw;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${COMMON}
      ${SKY}
      varying vec3 vWorld, vNormal, vColor;
      varying vec4 vUv4, vInfo;
      varying vec2 vB;
      flat varying vec2 vShop; // the wall's length (m), and its number + 65536 x the street's flavour (shopsOnWall)
      uniform sampler2D uFascia; // the shops' name boards (public/signs/signs-f.png)
      #define SHOP_FLIP -1.0 // (u runs to the left seen from the street)
      #define SHOP_NIGHT 1.3 // how bright the shops are inside at night (over 1: they glow, post.js)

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

      // What a pane mirrors: the sky above; near and below the horizon, other buildings. The skyline lies at
      // infinity, so it slides across a wall as the viewer moves (as it should); but nothing in it may make
      // a hard vertical line: from far off a flat wall mirrors nearly one direction from top to bottom, and
      // any sharp change with the azimuth becomes a straight stripe the wall's full height. So neighbouring
      // blocks meet in soft, uneven blends, as wide as the pixel's footprint and as the panes' own scatter
      // (soft, in blocks: what the per-pane wobble does up close, done here on average far off), and below
      // the reflected horizon there is never sky.
      #define MIRROR_BLOCKS 44.0 // blocks round the horizon (a whole number, so they meet again due west)
      // one block of the mirrored skyline: x its height (as elevation), y how sunlit its face, z 1 if it is glass, w how far off
      vec4 skyBlock(float id, float seed) {
        float h = hash21(vec2(mod(id, MIRROR_BLOCKS), 3.0 + floor(seed * 9.0)));
        return vec4(0.03 + 0.55 * pow(h, 2.4), fract(h * 113.7), step(0.68, fract(h * 271.3)), fract(h * 57.9));
      }
      vec3 mirrored(vec3 r, float seed, float soft, float glint) {
        float level = max(length(r.xz), 1e-3), elev = r.y / level;
        vec3 sky = skyAt(normalize(vec3(r.x, max(r.y, 0.03 * level), r.z)));
        float az = atan(r.z, r.x) * (MIRROR_BLOCKS / 6.2831853) + seed * 40.0;
        // (the footprint: atan jumps once round the circle, where it is ignored)
        float fa = fwidth(az);
        fa = fa > 4.0 ? 0.0 : fa;
        float w = clamp(0.05 + soft + 1.5 * fa, 0.05, 0.5);
        // block i fills az i..i+1; the seam to block i+1 sits a little off the whole number, by a different amount each time
        float s0 = az - 0.5, i = floor(s0), f = fract(s0);
        float c = 0.5 + 0.4 * (hash21(vec2(mod(i, MIRROR_BLOCKS), 17.0 + seed)) - 0.5);
        float k = smoothstep(c - w, c + w, f);
        vec4 blk = mix(skyBlock(i, seed), skyBlock(i + 1.0, seed), k);
        float id = k < 0.5 ? i : i + 1.0;
        float fe = 0.012 + fwidth(elev);
        float there = 1.0 - smoothstep(blk.x - fe, blk.x + fe, elev);
        float shadeSide = blk.y;
        vec3 wall = mix(vec3(0.34, 0.33, 0.33), vec3(0.62, 0.58, 0.52), shadeSide) * (uSkyCol * 1.05 + uSunCol * 0.55 * shadeSide);
        // some of them are glass towers themselves, giving back the sky (so a pane that catches one goes blue)
        wall = mix(wall, mix(uSkyCol, uZenith, 0.4) * (0.5 + 0.3 * shadeSide), blk.z * (1.0 - uNight));
        // their windows: a faint grid by day, scattered lights at night (averaged where they are too fine to draw)
        vec2 g = vec2(az * 9.0, elev * 60.0);
        float fine = 1.0 - smoothstep(0.35, 0.8, max(fwidth(g.y), fa * 9.0));
        float pane = step(0.35, fract(g.x)) * step(0.4, fract(g.y));
        const float paneAvg = 0.65 * 0.6;
        wall *= 1.0 - 0.28 * mix(paneAvg, pane, fine) * (1.0 - uNight);
        // Reflected offices share a floor's colour temperature.
        float idw = mod(id, MIRROR_BLOCKS);
        float cool = smoothstep(0.45, 0.85, hash21(vec2(idw, floor(g.y))));
        float on = step(0.72, hash21(vec2(mod(floor(g.x), MIRROR_BLOCKS * 9.0), floor(g.y)) + idw));
        wall += mix(vec3(1.0, 0.74, 0.46), vec3(0.52, 0.81, 1.0), cool) * mix(paneAvg * 0.28, pane * on, fine) * uNight * 0.55;
        // and here and there a sheet of their glass catching the sky: a pane that mirrors one lights up. Only
        // where the panes are drawn one by one (glint): each tilts a little its own way, so they pick different
        // sheets and the glints scatter pane by pane instead of lining up down the wall
        if (glint > 0.0) {
          vec2 gc = floor(vec2(az * 2.5, elev * 14.0));
          float sheet = step(0.88, hash21(vec2(mod(gc.x, MIRROR_BLOCKS * 2.5), gc.y) + seed * 3.7));
          wall = mix(wall, mix(uFogCol, uSkyCol, 0.5) * 1.2, sheet * glint * (1.0 - uNight));
        }
        wall *= smoothstep(-1.2, 0.05, elev) * 0.5 + 0.5; // darker towards the street
        // the far city near the horizon fades into the haze, as the real one does; and some blocks stand further off
        float far = 0.15 * blk.w * blk.w + 0.15 * exp(-abs(elev) * 9.0);
        wall = mix(wall, uFogCol * mix(1.0, 0.6, uNight), far * (1.0 - uNight * 0.6));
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


      // ---- shop fronts (the ground floor): which shop stands where on a wall, as shopsOnWall() in JavaScript
      uint ihash(uint x) {
        x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
        return x;
      }
      float hk(uint key, int i, uint salt) {
        return float(ihash(key * 0x9E3779B1u + uint(i) * 0x85EBCA77u + salt * 0xC2B2AE3Du) >> 8) / 16777216.0;
      }
      float shopEdge(uint key, int k, int N, float m, float len) {
        if (k <= 0) return 0.0;
        if (k >= N) return len;
        return (float(k) + (hk(key, k, 1u) - 0.5) * 0.56) * m;
      }
      bool shopGap(uint key, int k, int N) {
        if (k <= 0 || k >= N) return false;
        return hk(key, k, 2u) < 0.2 && !(k > 1 && hk(key, k - 1, 2u) < 0.2);
      }
      // (as SHOP_MODULE and SHOP_KINDS in JavaScript; no arrays indexed at run time: ANGLE copies them per pixel)
      float shopModule(int f) { return f == 0 ? 6.0 : f == 1 ? 5.2 : f == 2 ? 4.4 : f == 3 ? 7.5 : 4.6; }
      void shopTable(int f, bool tower, out vec4 a, out vec4 b) {
        if (tower) { a = vec4(0.12, 0.0, 0.13, 0.03); b = vec4(0.07, 0.65, 0.0, 0.0); }
        else if (f == 0) { a = vec4(0.06, 0.05, 0.07, 0.03); b = vec4(0.24, 0.17, 0.12, 0.26); }
        else if (f == 1) { a = vec4(0.10, 0.14, 0.13, 0.10); b = vec4(0.42, 0.07, 0.02, 0.02); }
        else if (f == 2) { a = vec4(0.08, 0.34, 0.06, 0.07); b = vec4(0.37, 0.05, 0.02, 0.01); }
        else if (f == 3) { a = vec4(0.02, 0.02, 0.14, 0.02); b = vec4(0.55, 0.20, 0.03, 0.02); }
        else { a = vec4(0.04, 0.20, 0.08, 0.03); b = vec4(0.47, 0.02, 0.13, 0.03); }
      }
      int shopKind(int f, float h, bool tower) {
        vec4 a, b;
        shopTable(f, tower, a, b);
        // running sums: how many of them h is past
        vec4 ca = vec4(a.x, a.x + a.y, a.x + a.y + a.z, a.x + a.y + a.z + a.w);
        vec4 cb = ca.w + vec4(b.x, b.x + b.y, b.x + b.y + b.z, b.x + b.y + b.z + b.w);
        return min(int(dot(step(ca, vec4(h)), vec4(1.0)) + dot(step(cb, vec4(h)), vec4(1.0))), 7);
      }
      // (as shopSub() and shopState() in JavaScript)
      int shopSub(uint key, int j, int f) {
        float h = hk(key, j, 5u);
        return f == 3 ? (h < 0.8 ? 1 : 0) : f == 4 ? (h < 0.65 ? 2 : 0) : f == 2 ? (h < 0.85 ? 0 : 3)
          : f == 1 ? (h < 0.5 ? 0 : h < 0.85 ? 1 : 3) : h < 0.5 ? 0 : h < 0.6 ? 2 : 3;
      }
      // 0 open, 1 getting ready (準備中), 2 shut with the lights off, 3 shutter down
      int shopState(uint key, int j, int kind, int sub, int f, float hr) {
        if (kind == 6) return 3;
        if (hr < 0.0 || kind == 0 || kind >= 5) return 0;
        bool busy = f == 1 || f == 2;
        float ho = hk(key, j, 15u), hc = hk(key, j, 16u), hl = hk(key, j, 17u), o, cl, o2 = -1.0, c2 = -1.0;
        if (kind == 1) {
          cl = hc < 0.3 ? 26.0 + hc * 9.0 : 23.0 + 1.5 * (hc - 0.3);
          if (hl < (busy ? 0.78 : 0.3)) o = 10.75 + 0.25 * ho;
          else { o = 16.5 + ho; if (hl > 0.85) { o2 = 11.5; c2 = 14.0; } }
        } else if (kind == 2) { o = 7.0 + 2.5 * ho; cl = busy ? 22.0 + 1.5 * hc : 19.0 + 3.0 * hc; }
        else if (kind == 3) { o = 9.0 + ho; cl = busy ? 22.0 + 2.0 * hc : 21.0 + 2.0 * hc; }
        else if (sub == 0) { o = busy ? 10.5 + 0.5 * ho : 11.0 + 0.5 * ho; cl = hc < 0.2 ? 26.0 + 12.5 * hc : busy ? 22.0 + 2.0 * hc : 21.5 + 2.5 * hc; }
        else if (sub == 1) { o = busy ? 10.5 + 0.5 * ho : 11.0; cl = busy ? 22.0 + hc : 20.0 + hc; }
        else if (sub == 2) { o = 9.0 + ho; cl = 18.0 + hc; }
        else { o = 10.0; cl = busy ? 20.0 + hc : 19.0 + hc; }
        float hh = hr < o && hr + 24.0 < cl ? hr + 24.0 : hr;
        if ((hh >= o && hh < cl) || (hr >= o2 && hr < c2)) return 0;
        if (kind == 1 && hr >= 8.0 && hr < o) return 1;
        if (busy && ((kind == 4 && sub == 3) || (hr >= 10.5 && hr < 22.5))) return 2;
        return hk(key, j, 18u) < 0.7 ? 3 : 2;
      }

      // A ground floor too far off to tell one shop from the next: what its shops average to (the far path below,
      // weighted by how often each kind stands on this flavour of street)
      vec3 shopsAverage(int f, bool tower, float y, float gf, vec3 wallCol, vec3 stoneC, float ao, vec3 light) {
        vec4 a, b;
        shopTable(f, tower, a, b);
        float lv = mix(0.62, SHOP_NIGHT * 1.7, uNight), shut = uLights.z < 0.0 ? 0.0 : 1.0 - uLights.w;
        lv *= 1.0 - 0.8 * shut;
        b.z += (1.0 - b.z) * shut * 0.5; // (some of the shut ones behind shutters)
        vec3 refl = (uSkyCol * 0.32 + uGndCol * 0.5) * (1.0 - 0.8 * uNight);
        float R = mix(0.14, 0.04, uNight);
        vec3 shopG = mix(vec3(0.6) * vec3(1.0, 0.9, 0.75) * 0.86 * lv * vec3(0.9, 0.95, 0.94), refl, R);
        vec3 konG = mix(vec3(0.66) * vec3(0.93, 1.0, 1.08) * lv * vec3(0.9, 0.95, 0.94), refl, R);
        vec3 izG = mix(vec3(0.27, 0.17, 0.1) * 0.95 * light, mix(vec3(0.4, 0.37, 0.35) * vec3(1.0, 0.68, 0.4) * 0.85 * lv, refl, R), 0.28);
        vec3 lobG = mix(vec3(0.7) * vec3(1.0, 0.88, 0.72) * 0.8 * lv, refl, R);
        vec3 shutG = vec3(0.53) * light * ao * 0.85, doorG = vec3(0.59, 0.56, 0.51) * light * ao * 0.9;
        vec3 low = konG * (a.x + a.w) + izG * a.y + shopG * (a.z + b.x) + lobG * b.y + shutG * b.z + doorG * b.w;
        // the name boards: a middling colour, lit at night (none over lobbies and front doors)
        vec3 board = vec3(0.42, 0.36, 0.32) * light + vec3(0.36, 0.3, 0.26) * uNight * 0.6;
        float boards = 1.0 - b.y - b.w - b.z * 0.6;
        float gt = min(3.0, gf - 1.2) - 0.1, ft1 = min(gt + 0.9, gf - 0.25);
        vec3 c = y < gt ? low : y < ft1 ? mix(mix(stoneC * ao * light, low, 0.5), board, boards) : wallCol * ao * light;
        // (the piers between the shops: some 8% of the front)
        return mix(c, stoneC * ao * light, y < ft1 ? 0.08 : 0.0);
      }

      // goods on shelves, seen from the front: p along and up (m)
      float gBlur; // how far off the goods are seen (0 close .. 1 just a colour): set by the ground floor
      vec3 goods(vec2 p, float pitch, float gs, float vivid) {
        if (gBlur > 0.99) return mix(vec3(0.72), vec3(0.6, 0.55, 0.5), vivid) * 0.62;
        float row = floor(p.y / pitch), fy = fract(p.y / pitch);
        float w = 0.12 + 0.18 * hash21(vec2(row, gs));
        float cx = floor(p.x / w + hash21(vec2(row, gs + 3.0)));
        float h = hash21(vec2(cx, row + gs * 13.0));
        float hw2 = hash21(vec2(cx + 7.0, row + gs));
        // packaging: much of it white or pale, the rest in colours, some dark
        vec3 tint = mix(vec3(0.62), hue(h), 0.5) * 0.85 + 0.1; // (printed packaging: coloured, not pure hues)
        vec3 c = mix(vec3(0.86, 0.85, 0.82), tint, step(1.0 - vivid, fract(h * 7.3))) * (0.45 + 0.55 * hw2);
        c *= 0.72 + 0.28 * step(0.1, fract(p.x / w));                  // the gaps between packets
        c = mix(c, c * 0.3, smoothstep(0.62, 0.92, fy) * step(0.5, hash21(vec2(cx, row + 1.0)))); // short packets
        c = mix(c, c * 0.4, smoothstep(0.8, 0.98, fy));                // the shelf above's shadow
        c = mix(c, vec3(0.82), step(fy, 0.08));                         // the shelf's front edge
        return mix(c, mix(vec3(0.72), vec3(0.6, 0.55, 0.5), vivid) * 0.62, gBlur);
      }

      // What is seen through a shop's glass: a room with depth, its back wall, ceiling lights, and rows of
      // shelves, a counter or tables standing in it. g: where the view ray crosses the glass (x from the middle
      // of the opening, y above the pavement, m); rd: the ray in the wall's frame (x along, y up, z out of it).
      // kind, sub: the kind of shop; ow: the opening's width; ch: the ceiling; hs: the shop's own number.
      vec3 shopInside(int kind, int sub, vec2 g, vec3 rd, float ow, float ch, float hs) {
        float hw = ow * 0.5 + 0.35;
        float D = kind == 0 ? 8.0 : kind == 3 ? 9.0 : kind == 5 ? 7.5 : kind == 1 ? 5.0 : 6.0;
        float tb = D / -rd.z;
        float ts = (sign(rd.x) * hw - g.x) / (abs(rd.x) > 1e-4 ? rd.x : 1e-4);
        float tc = rd.y > 0.0 ? (ch - g.y) / max(rd.y, 1e-4) : -g.y / min(rd.y, -1e-4);
        float t = min(tb, min(ts, tc));
        vec3 q = vec3(g, 0.0) + rd * t;
        int surf = t == tb ? 0 : t == ts ? 1 : rd.y > 0.0 ? 2 : 3; // back wall, side wall, ceiling, floor
        // the rows standing in the room, front to back: shelves (convenience store, drugstore), a counter
        bool tables = kind == 2 || (kind == 4 && sub == 0);
        int rows = kind == 0 ? 3 : kind == 3 ? 5 : tables ? 2 : (kind == 1 || kind == 4 || kind == 5) ? 1 : 0;
        float hr = 0.0;
        for (int r = 0; r < 5; r++) {
          if (r >= rows) break;
          float zr = kind == 0 ? 1.8 + 1.9 * float(r) : kind == 3 ? 0.8 + 1.65 * float(r) : kind == 1 ? 1.9 : kind == 5 ? 3.4 : tables ? (r == 0 ? 1.3 : D - 1.8) : 2.4 + 1.5 * hs;
          float h = kind == 0 ? 1.45 : kind == 3 ? (r == 0 ? 1.1 : 1.7) : (kind == 4 && sub == 1) ? 0.9 : (tables && r == 0) ? 0.74 : 1.05;
          float tr = zr / -rd.z;
          if (tr >= t) break;
          vec3 pr = vec3(g, 0.0) + rd * tr;
          float gap = (kind == 0 || kind == 3) ? step(0.8, fract(pr.x / 3.2 + hs * 3.0 + float(r) * 0.37))
            : (kind == 4 && sub == 1) ? step(0.45, fract(pr.x / 2.2 + hs)) : (tables && r == 0) ? step(0.42, fract(pr.x / 1.5 + hs)) * step(0.05, pr.y) * step(pr.y, 0.66)
            : kind == 5 ? step(1.3, abs(pr.x - (hs - 0.5) * ow * 0.4)) : 0.0; // (a lobby's reception desk)
          if (pr.y < h && abs(pr.x) < hw && gap < 0.5) { t = tr; q = pr; surf = 4 + r; hr = h; break; }
        }
        vec3 c;
        float emit = 0.0;
        if (kind == 2 || (kind == 4 && sub == 0)) {
          // chairs just inside the glass, backs to the street: seat, back and legs against the light
          float tcz = 0.85 / -rd.z;
          if (tcz < t) {
            vec3 pc = vec3(g, 0.0) + rd * tcz;
            float cx = fract(pc.x / 0.95 + hs * 3.0) * 0.95 - 0.475;
            float chair = step(abs(cx), 0.2) * (step(0.42, pc.y) * step(pc.y, 0.47) + step(0.47, pc.y) * step(pc.y, 0.9) * step(0.15, abs(cx)) + step(0.66, pc.y) * step(pc.y, 0.86))
              + step(abs(abs(cx) - 0.18), 0.018) * step(pc.y, 0.45);
            if (chair > 0.5 && abs(pc.x) < hw) return mix(vec3(0.2, 0.14, 0.1), vec3(0.08), step(0.5, hs));
          }
          // pendant lamps over the tables: a cord and a shade, glowing under it
          float tpz = 1.6 / -rd.z;
          if (tpz < t) {
            vec3 pp = vec3(g, 0.0) + rd * tpz;
            float px = fract(pp.x / 1.5 + hs * 5.0) * 1.5 - 0.75, py = pp.y - (ch - 0.85);
            float shade = step(abs(px), 0.17 - 0.12 * clamp(py / 0.2, 0.0, 1.0)) * step(0.0, py) * step(py, 0.2);
            float cord = step(abs(px), 0.008) * step(0.2, py);
            if ((shade > 0.5 || cord > 0.5) && abs(pp.x) < hw) return shade > 0.5 ? vec3(0.12, 0.1, 0.08) + vec3(2.4, 1.9, 1.2) * step(py, 0.035) : vec3(0.1);
          }
        }
        if (surf >= 4) {
          if (kind == 0 || kind == 3) c = goods(q.xy, kind == 3 ? 0.3 : 0.36, float(surf) + hs * 17.0, kind == 3 ? 0.4 : 0.45);
          else if (kind == 1) c = vec3(0.56, 0.38, 0.22) * (0.9 + 0.15 * step(0.5, fract(q.x * 1.6)));   // a timber counter
          else if (kind == 4 && sub == 1) c = vec3(0.86, 0.84, 0.8);                                    // plinths
          else if (kind == 5) c = mix(vec3(0.3, 0.24, 0.18), vec3(0.85, 0.83, 0.8), step(0.98, q.y));   // a reception desk
          else c = mix(vec3(0.6, 0.44, 0.28), vec3(0.8, 0.78, 0.74), step(0.5, hs));                  // a counter
          c = mix(c, vec3(0.9), step(hr - 0.05, q.y) * 0.6);                                           // its top edge
        } else if (surf == 2) {
          c = vec3(0.82);
          if (kind == 0 || kind == 3) emit = 2.4 * step(abs(fract(-q.z / 1.9) - 0.5), 0.07);          // rows of light strips
          else emit = 2.6 * step(length(fract(vec2(q.x, -q.z) / 1.5) - 0.5), 0.1);                   // down lights
        } else if (surf == 3) {
          vec2 tg = fract(vec2(q.x, q.z) / 0.6);
          c = (kind == 1 || kind == 2 || (kind == 4 && sub != 3)) ? vec3(0.36, 0.25, 0.16) : vec3(0.7, 0.69, 0.66);
          c *= 0.9 + 0.1 * step(0.04, min(tg.x, tg.y));
        } else {
          // the walls
          if (kind == 0) {
            // drinks in glass-fronted coolers along the back, a band of the store's colour over them
            float inCool = step(0.15, q.y) * step(q.y, 2.0) * float(surf == 0);
            c = mix(vec3(0.86), goods(q.xy, 0.32, 5.0 + hs * 7.0, 0.55) * 1.2, inCool);
            c = mix(c, vec3(0.7), inCool * (1.0 - step(0.05, fract(q.x / 0.62))));
            emit = 0.25 * inCool;
            c = mix(c, hue(hs) * 0.8 + 0.1, step(2.25, q.y) * step(q.y, 2.5));
          } else if (kind == 3) {
            c = goods(q.xy, 0.3, 9.0 + hs * 5.0, 0.4);
          } else if (kind == 1) {
            // bottles on a shelf, paper menus along the wall above
            c = mix(vec3(0.78, 0.7, 0.56), vec3(0.42, 0.27, 0.15), step(q.y, 1.05));   // plaster over timber
            float bottle = step(1.15, q.y) * step(q.y, 1.95) * step(0.35, fract(q.x / 0.09)) * step(q.y - 1.15, 0.55 + 0.2 * hash21(vec2(floor(q.x / 0.09), 1.0)));
            c = mix(c, mix(vec3(0.2, 0.32, 0.12), vec3(0.55, 0.32, 0.12), hash21(vec2(floor(q.x / 0.09), 4.0))), bottle);
            float menu = step(2.05, q.y) * step(q.y, 2.65) * step(0.12, fract(q.x / 0.2));
            c = mix(c, vec3(0.92, 0.88, 0.76) * (0.85 + 0.15 * step(0.5, fract(q.y * 18.0))), menu);
          } else if (kind == 5) {
            // a stone lobby: lift doors at the back
            c = vec3(0.82, 0.78, 0.71) * (0.94 + 0.06 * step(0.02, fract(q.y / 0.9)));
            float lift = float(surf == 0) * step(q.y, 2.2) * step(abs(abs(q.x) - 0.9), 0.5);
            c = mix(c, vec3(0.5, 0.52, 0.55) * (0.9 + 0.1 * step(0.02, abs(abs(q.x) - 0.9))), lift);
          } else if (kind == 2 || (kind == 4 && sub != 1 && sub != 3)) {
            // timber panelling; boards with the menu over the counter
            c = mix(vec3(0.62, 0.46, 0.3), vec3(0.84, 0.8, 0.72), step(0.3, fract(hs * 7.0)));
            c = mix(c, vec3(0.08, 0.09, 0.08), float(surf == 0) * step(1.8, q.y) * step(q.y, 2.4) * step(abs(fract(q.x / 1.3) - 0.5), 0.4));
          } else {
            // pale walls with things set out on shelves (boutiques) or posters (services)
            c = vec3(0.86, 0.85, 0.82);
            float shelf = float(surf == 0) * step(0.6, q.y) * step(q.y, 2.2) * step(0.3, fract(q.x / 1.1));
            float item = shelf * step(0.55, fract(q.y / 0.55)) * step(0.4, hash21(floor(vec2(q.x / 0.36, q.y / 0.55)) + hs));
            c = mix(c, mix(vec3(0.5), hue(hash21(floor(vec2(q.x / 0.36, q.y / 0.55)))), 0.55) * 0.6 + 0.2, item * float(sub == 1));
            // a service: files and binders on the shelves along the back, a notice board
            if (sub == 3) c = mix(c, goods(q.xy, 0.38, 3.0 + hs * 11.0, 0.15) * 0.9, float(surf == 0) * step(0.85, q.y) * step(q.y, 1.95));
          }
        }
        // the light falls off towards the back
        c *= mix(1.0, 0.7, clamp(-q.z / D, 0.0, 1.0)) * mix(0.85, 1.05, clamp(q.y / ch, 0.0, 1.0));
        return c + emit;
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
        float contact = roof > 0.5 ? 1.0 : contactAO(vWorld, n);
        vec3 ambient = (skyFill(n) + streetBounce(vWorld, n)) * contact;
        vec3 light = ambient + uSunCol * sunFace * lit0 + streetLight(vWorld, n) * mix(1.0, contact, 0.35);
        vec3 col;
        float win = 0.0; // how much of this pixel is window: the light show plays on it
        if (roof > 0.5) {
          // roofing felt and gravel, in a few greys, a little stained; the grain shows up close only
          float tone = 0.86 + 0.24 * hash21(vec2(seed * 61.0, 4.0));
          float stain = vnoise(vWorld.xz * 0.11 + seed * 20.0);
          float grain = hash21(floor(vWorld.xz * 2.0)) - 0.5;
          col = vColor * tone * (0.9 + 0.16 * stain + 0.07 * grain * clamp(1.0 - dist / 200.0, 0.0, 1.0)) * light;
          // Membrane seams on low-slope roofs, filtered to disappear at altitude.
          vec2 sheet = (vWorld.xz + seed * 32.0) / vec2(1.2, 4.8);
          vec2 footprint = fwidth(sheet);
          vec2 seam = 1.0 - smoothstep(vec2(0.002), footprint + 0.012, abs(fract(sheet + 0.5) - 0.5));
          col *= 1.0 - 0.16 * max(seam.x, seam.y) * (1.0 - smoothstep(0.05, 0.32, max(footprint.x, footprint.y)));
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
          // Recessed joints and sun-facing sill caps between masonry floors.
          float sill = line(f.y, 0.105, 0.028, aa.y);
          float recessShade = line(f.y, 0.052, 0.045, aa.y);
          wallCol *= 1.0 + masonry * near * smoothstep(gf, gf + 0.4, y)
            * (sill * (0.09 + 0.16 * sunFace * lit0) - 0.19 * recessShade);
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
          // and the curtain wall as a whole is not quite flat either: a slow warp over a few bays and floors
          // bends what it mirrors into uneven patches, also far off (faded out where it would be under a pixel)
          vec2 wq = cell * vec2(0.22, 0.2);
          float warp = (vnoise(wq + seed * 17.0) - 0.5) * (1.0 - smoothstep(0.25, 0.6, max(fw.x * 0.22, fw.y * 0.2)));
          vec3 gn = normalize(n + T * warp * 0.04 + (T * (r1 - 0.5) * 1.4 + vec3(0.0, r3 - 0.5, 0.0)) * (0.02 + 0.03 * glass) * near);
          vec3 refl = mirrored(reflect(-view, gn), seed, 0.35 * lod, near * near);
          float fres = pow(1.0 - max(dot(gn, view), 0.0), 5.0);
          float mirror = clamp(mix(0.15, 0.49, glass) + 0.9 * fres, 0.0, 1.0);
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
          // Curtain wall panels get a consistent tint across each building.
          tint *= mix(vec3(1.0), mix(vec3(0.81, 0.98, 1.09), vec3(1.09, 0.96, 0.84), seed), glass);
          vec3 glassCol = mix(behind * tint, refl * mix(vec3(1.0), tint, 0.5), mirror * mix(1.0, 0.75, uNight));
          // Silvery sky along the top edge of the recessed glazing.
          float edgeLight = line(inPane.y, 0.962, 0.016, aa.y * 1.6) * near;
          glassCol += edgeLight * (uSkyCol * 0.28 + uSunCol * sunFace * lit0 * 0.14);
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

          // Selected high-rise rooflines have a continuous architectural light strip.
          float parapet = line(y, top - 0.64, 0.16, max(fwidth(y), 0.025));
          if (top > 52.0 && seed > 0.62 && plant < 0.5) {
            vec3 trim = mix(vec3(1.0, 0.65, 0.32), vec3(0.29, 0.78, 1.0), step(0.82, seed));
            col += trim * parapet * (0.15 + 1.32 * uNight) * (1.0 - smoothstep(450.0, 1800.0, dist));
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

          // ---- the ground floor: shop fronts, lobbies, shutters and front doors (shopsOnWall: which goes where)
          vec2 fwm = vec2(fwidth(u * bayM), fwidth(y)) + 1e-4;
          float wideW = smoothstep(0.25, 0.45, max(fwm.x, fwm.y)); // very far: the wall's average, not shop by shop
          if (y < gf && base < 0.5 && wideW >= 1.0) {
            col = shopsAverage(int(min(float((uint(vShop.y + 0.5) >> 16) & 7u), 4.0)), crownY > 60.0 || glass > 0.5, y, gf, wallCol, mix(wallCol, vec3(0.3, 0.29, 0.28), 0.35 * masonry + 0.5 * (1.0 - masonry)), ao, light);
            win = 0.0;
          } else if (y < gf && base < 0.5) {
            float sLen = vShop.x;
            uint pk = uint(vShop.y + 0.5), key = pk & 65535u;
            int flav = int(min(float((pk >> 16) & 7u), 4.0)), shift = int(pk >> 19); // (shift: city.js shopNames)
            bool tower = crownY > 60.0 || glass > 0.5;
            float s = u * bayM;
            bool lod2 = sLen < 0.5; // (LOD2 walls carry no length: one lobby along the whole wall)
            if (lod2) { sLen = 1e4; key = (uint(seed * 255.0 + 0.5) * 2654435761u) >> 16; flav = 1; }
            int N = sLen < 7.5 ? 1 : max(1, int(floor(sLen / shopModule(flav) + 0.5)));
            float m = sLen / float(N);
            int i = clamp(int(floor(s / m)), 0, N - 1);
            if (s < shopEdge(key, i, N, m, sLen)) i -= 1;
            else if (s >= shopEdge(key, i + 1, N, m, sLen)) i += 1;
            i = clamp(i, 0, N - 1);
            int j = shopGap(key, i, N) ? i - 1 : i;
            int k2 = shopGap(key, i + 1, N) ? i + 2 : i + 1;
            float left = shopEdge(key, j, N, m, sLen), W = shopEdge(key, k2, N, m, sLen) - left;
            // what kind of shop (as shopKind() in JavaScript): drawn again if it would repeat its left-hand neighbour
            int jl = j == 0 ? -1 : shopGap(key, j - 1, N) ? j - 2 : j - 1;
            int kind = shopKind(flav, hk(key, j, 3u), tower);
            int kl = jl < 0 ? -1 : shopKind(flav, hk(key, jl, 3u), tower);
            if (kind < 5 && kind == kl) kind = shopKind(flav, hk(key, j, 19u), tower);
            if (kind == 7 && (crownY > 28.0 || glass > 0.5)) kind = 5;
            if ((kind == 0 || kind == 3) && W < 4.5) kind = 4;
            if (lod2) { kind = 5; left = floor(s / 14.0) * 14.0; W = 14.0; j = 1; k2 = 2; N = 3; }
            float hs = hk(key, j, 7u), h5 = hk(key, j, 5u), h6 = hk(key, j, 6u);
            int sub = shopSub(key, j, flav);
            // the same kind as the shop to its left: another name and another look than that one's
            bool twin = kind == kl && (kind != 4 || sub == shopSub(key, jl, flav));
            // its name board: the tile in signs-f.png (tools/make_signs.py FASCIA, by ranges)
            int R = kind == 0 ? 3 : kind == 1 ? 5 : kind == 2 ? 4 : kind == 3 ? 3 : sub == 0 ? 6 : sub == 1 ? 4 : sub == 2 ? 4 : 3;
            int t0 = kind == 0 ? 0 : kind == 1 ? 3 : kind == 2 ? 8 : kind == 3 ? 12 : sub == 0 ? 15 : sub == 1 ? 21 : sub == 2 ? 25 : 29;
            int ti = min(int(h6 * float(R)), R - 1);
            if (twin) ti = (min(int(hk(key, jl, 6u) * float(R)), R - 1) + 1 + min(int(h6 * float(R - 1)), R - 2)) % R;
            if (j == 0 && shift > 0) { ti = (ti + shift) % R; twin = true; } // (the shop next door, in the next building, has its name)
            int tile = t0 + ti;
            // the light inside: its colour and how bright, by kind
            vec3 tone = kind == 0 ? vec3(0.93, 1.0, 1.08) : kind == 1 ? vec3(1.0, 0.68, 0.4) : kind == 2 ? vec3(1.0, 0.82, 0.6) : kind == 3 ? vec3(0.96, 1.0, 1.05)
              : kind == 5 ? vec3(1.0, 0.88, 0.72) : sub == 0 ? vec3(1.0, 0.88, 0.7) : sub == 1 ? vec3(1.0, 0.93, 0.82) : sub == 2 ? vec3(1.0, 0.78, 0.52) : vec3(0.95, 0.98, 1.02);
            float level = kind == 0 ? 1.0 : kind == 1 ? 0.85 : kind == 2 ? 0.9 : kind == 3 ? 1.1 : kind == 5 ? 0.8 : sub == 1 ? 0.95 : sub == 2 ? 0.8 : 0.85;
            // at night the room is the light source (over 1 for the brightest: post.js's glow takes them)
            float nightK = kind == 0 || kind == 3 ? 1.2 : kind == 1 ? 1.65 : kind == 5 ? 1.25 : kind == 2 ? 1.45 : sub == 3 ? 1.0 : sub == 2 ? 1.4 : sub == 1 ? 1.1 : 1.45;
            level *= mix(0.62, nightK, uNight);
            // ---- opening hours, by the clock in Japan (uLights.z; -1: open, as always; shopState). Convenience
            // stores never shut, lobbies stay lit (dimmer late at night). An izakaya not yet open is getting ready
            // (準備中: its curtain in, its lights off); a shop that is shut has its lights off or its shutter down.
            float hr = uLights.z;
            int state = shopState(key, j, kind, sub, flav, hr);
            float openNow = state == 0 ? 1.0 : 0.0;
            bool prep = state == 1;
            if (state == 3) kind = 6;
            else if (state != 0) level *= 0.05;
            bool hasBoard = kind <= 4 || (kind == 6 && hs > 0.4);
            if (hr >= 0.0 && kind == 5 && (hr > 23.0 || hr < 6.0)) level *= 0.55;

            // ---- the shop's front, in metres: x from the middle of its opening, y up
            float x = s - left;
            float pl = j == 0 ? 0.3 : 0.2, pr = k2 >= N ? 0.3 : 0.2;
            float ow = max(W - pl - pr, 0.6), ox = x - pl, xc = ox - ow * 0.5;
            vec2 P = vec2(xc, y);
            vec2 ga = fwm * 0.75;
            // close to: the room behind the glass, the reflections; further off their averages (uShopDetail 0: always)
            float detail = (1.0 - smoothstep(0.025, 0.06, max(fwm.x, fwm.y))) * uShopDetail;
            float gt = kind == 5 ? gf - 0.55 : min(3.0, gf - 1.2) - 0.25 * step(0.6, hs);
            float ft0 = gt + (kind == 6 ? 0.45 : 0.12), ft1 = min(ft0 + 0.62 + 0.3 * hk(key, j, 8u), gf - 0.25);
            float kick = kind == 1 ? 0.0 : kind == 5 ? 0.12 : 0.1 + 0.32 * hk(key, j, 9u);
            float dw = min(kind == 0 || kind == 5 ? 1.8 : kind == 3 ? 2.6 : kind == 1 ? 1.5 : 0.95, ow * 0.6);
            float hd = hk(key, j, 10u), dc = kind == 5 || kind == 3 ? 0.0 : (hd < 0.34 ? -1.0 : hd < 0.67 ? 0.0 : 1.0) * max(ow * 0.5 - dw * 0.5 - 0.45, 0.0);
            float dTop = kind == 5 ? gt - 0.35 : min(2.2, gt - 0.15);
            float inOpen = box(vec2(ox, 0.5), vec2(0.0), vec2(ow, 1.0), ga);
            float inDoor = box(P, vec2(dc - dw * 0.5, 0.0), vec2(dc + dw * 0.5, dTop), ga);

            // the piers between the shops, and the wall over them: the building's own, a little darker low down
            vec3 stoneC = mix(wallCol, vec3(0.3, 0.29, 0.28), 0.35 * masonry + 0.5 * (1.0 - masonry));
            vec3 pierCol = (kind == 5 ? vec3(0.66, 0.63, 0.58) : stoneC) * ao * light;
            vec3 upperCol = wallCol * ao * light;
            vec3 c = mix(pierCol, upperCol, step(ft1, y));
            // far off (a pixel over some 10 cm): each part of the front in its average colour, nothing worked out
            float farW = smoothstep(0.08, 0.13, max(fwm.x, fwm.y));
            vec3 farC = c;
            if (farW > 0.0) {
              float fo = inOpen;
              vec3 avgF = (kind == 0 ? vec3(0.66) : kind == 3 ? vec3(0.5) : kind == 1 ? vec3(0.4, 0.37, 0.35) : kind == 5 ? vec3(0.7) : kind == 2 ? vec3(0.52) : sub == 3 ? vec3(0.67) : vec3(0.6)) * tone * level * vec3(0.9, 0.95, 0.94);
              vec3 glassF = mix(avgF, (uSkyCol * 0.32 + uGndCol * 0.5) * (1.0 - 0.8 * uNight), mix(0.14, 0.04, uNight));
              vec3 lowF = kind == 6 ? vec3(0.53, 0.53, 0.53) * light * ao * 0.85
                : kind == 7 ? mix(vec3(0.66, 0.63, 0.58), vec3(0.52, 0.48, 0.44), hs) * light * ao * 0.9
                : (kind == 1 || (kind == 4 && sub == 2)) ? mix(vec3(0.27, 0.17, 0.1) * 0.95 * light, glassF, 0.28)
                : mix(glassF, vec3(0.4) * light, 0.08);
              farC = mix(farC, lowF, fo * step(y, ft0));
              if (hasBoard) {
                float tc = mod(float(tile), 2.0), tr = floor(float(tile) / 2.0);
                vec3 nameF = textureLod(uFascia, vec2((tc + 0.5) * 0.5, 1.0 - (tr * 128.0 + 64.0) / 2048.0), 7.0).rgb;
                float glowF = (kind == 0 || kind == 3 || (kind == 4 && sub == 0) || kind == 2) && tile != 3 && tile != 4 && tile != 6 ? 0.75 : 0.28;
                farC = mix(farC, nameF * (light + glowF * uNight * (kind == 6 ? 0.0 : openNow)), fo * step(ft0, y) * step(y, ft1));
              }
            }
            if (farW < 1.0) {

            // the materials of this shop's front
            vec3 frameC = kind == 0 ? vec3(0.66, 0.68, 0.7) : kind == 1 || sub == 2 ? vec3(0.22, 0.13, 0.07) : kind == 2 ? vec3(0.07, 0.07, 0.07)
              : hs < 0.4 ? vec3(0.62, 0.63, 0.64) : hs < 0.75 ? vec3(0.09, 0.09, 0.1) : vec3(0.3, 0.22, 0.14);
            frameC *= light;
            float hk9 = hk(key, j, 11u);
            vec3 kickC = (hk9 < 0.35 ? vec3(0.24, 0.23, 0.22) : hk9 < 0.7 ? vec3(0.62, 0.6, 0.56) : vec3(0.48, 0.49, 0.5)) * light * ao;
            vec3 wood = vec3(0.27, 0.17, 0.1) * (0.85 + 0.2 * step(0.06, fract(xc / 0.16 + 0.5))) * light;

            // ---- the glass, and what is behind it
            float glassM = 0.0, lattice = 0.0, latSide = 0.0, shoji = 0.0, open = kind == 3 ? 1.0 : 0.0;
            if (kind <= 5) {
              glassM = max(box(P, vec2(-ow * 0.5, kick), vec2(ow * 0.5, gt), ga), inDoor);
              if (kind == 1 || (kind == 4 && sub == 2)) {
                // timber fronts: a lattice door and a lattice window, the rest boarded
                float side = dc > 0.0 ? -1.0 : 1.0;
                float wx = dc + side * (dw * 0.5 + 0.3 + 0.7);
                float win2 = box(P, vec2(wx - 0.7, 0.85), vec2(wx + 0.7, 2.0), ga) * step(abs(wx), ow * 0.5 - 0.6);
                glassM = max(inDoor, win2);
                if (sub == 2 && kind == 4) glassM = max(glassM, box(P, vec2(-ow * 0.5 + 0.15, 0.0), vec2(ow * 0.5 - 0.15, dTop), ga) * step(0.5, hs)); // open to the street
                // the lattice (格子): bars 2 cm deep in front of paper (the window) or of the glass (the door). Seen at a
                // slant more of each bar's side shows, and less of the gap between.
                float lp = 0.045, sl = min(0.02 * abs(vt.x) / vt.z, 0.02), lx = fract(xc / lp) * lp - 0.5 * lp;
                float bar = 1.0 - smoothstep(0.009 - ga.x, 0.009 + ga.x, abs(lx));
                float sideB = (1.0 - smoothstep(0.009 + sl - ga.x, 0.009 + sl + ga.x, abs(lx))) * (1.0 - bar) * step(0.0, lx * vt.x * SHOP_FLIP);
                float fine = 1.0 - smoothstep(0.02, 0.05, fwm.x);
                lattice = mix(0.4 + sl / lp, bar + sideB, fine);
                latSide = mix(sl / lp / (0.4 + sl / lp), sideB, fine);
                shoji = win2 * (1.0 - inDoor);
                c = mix(c, wood, inOpen * step(y, ft0));
              }
            }
            glassM *= inOpen;
            vec3 glassCol = vec3(0.0);
            if (glassM > 0.0) {
              // the room's average (far off), or the room itself
              vec3 avgIn = kind == 0 ? vec3(0.66) : kind == 3 ? vec3(0.5) : kind == 1 ? vec3(0.4, 0.37, 0.35) : kind == 5 ? vec3(0.7)
                : kind == 2 ? vec3(0.52) : sub == 3 ? vec3(0.67) : vec3(0.6); // (measured against the rooms themselves)
              vec3 inside = avgIn;
              if (detail > 0.0) {
                gBlur = smoothstep(0.008, 0.035, max(fwm.x, fwm.y));
                vec3 rd = -normalize(vec3(vt.x, vt.y, vt.z));
                inside = mix(avgIn, shopInside(kind, sub, P, rd, ow, (kind == 5 ? gf - 0.3 : gt + 0.25), hs), detail);
              }
              inside *= tone * level;
              // paper behind a lattice window: pale by day, glowing warm with the lights on inside
              inside = mix(inside, vec3(0.86, 0.8, 0.68) * (light * 0.35 + tone * level * 0.62), shoji);
              float fres = pow(1.0 - max(dot(n, view), 0.0), 5.0);
              float R = clamp(mix(0.12, 0.03, uNight) + mix(0.85, 0.5, uNight) * fres, 0.0, 1.0);
              vec3 refl = (uSkyCol * 0.32 + uGndCol * 0.5) * (1.0 - 0.8 * uNight);
              if (detail > 0.0) refl = mix(refl, mirrored(reflect(-view, n), seed, 0.0, 0.0), detail);
              glassCol = mix(inside * vec3(0.9, 0.95, 0.94), refl, R * (1.0 - open) * (1.0 - shoji));
              // frames: round the glass, mullions, a transom, the door's own
              float pitch = ow / max(1.0, floor(ow / (1.3 + 1.3 * hs) + 0.5));
              float mw = kind == 2 ? 0.035 : 0.028;
              float mull = (1.0 - smoothstep(mw - ga.x, mw + ga.x, abs(fract(ox / pitch + 0.5) - 0.5) * pitch)) * (1.0 - inDoor);
              mull = max(mull, (1.0 - smoothstep(0.03 - ga.y, 0.03 + ga.y, abs(y - dTop - 0.03))) * step(0.45, hs) * (1.0 - open));
              float dframe = inDoor * (1.0 - box(P, vec2(dc - dw * 0.5 + 0.06, 0.06), vec2(dc + dw * 0.5 - 0.06, dTop - 0.06), ga));
              dframe = max(dframe, inDoor * step(1.2, dw) * (1.0 - smoothstep(0.025 - ga.x, 0.025 + ga.x, abs(xc - dc))));
              float frm = max(max(mull * (1.0 - open), dframe * (1.0 - open)), lattice);
              glassCol = mix(glassCol, (kind == 1 || sub == 2) ? wood * (1.0 - 0.55 * latSide) : frameC, frm * (1.0 - smoothstep(0.04, 0.12, fwm.x)) + frm * 0.25 * smoothstep(0.04, 0.12, fwm.x));
              // a few posters and price cards stuck on the glass
              if (kind == 0 || kind == 3 || (kind == 4 && sub == 3)) {
                vec2 pc = vec2(xc / 0.55, (y - gt + 0.55) / 0.42);
                if (kind == 4) pc = vec2(xc / 0.36, (y - gt + 1.25) / 0.5); // (an agent's listings: two rows of small sheets)
                float poster = box(fract(pc), vec2(0.1, 0.12), vec2(0.9, 0.88), ga / vec2(0.55, 0.42)) * step(0.0, pc.y) * step(pc.y, kind == 4 ? 2.0 : 1.0) * step(kind == 4 ? 0.15 : 0.45, hash21(vec2(floor(pc.x), hs * 9.0 + floor(pc.y)))) * (1.0 - inDoor);
                vec3 pcol = kind == 3 ? mix(vec3(0.92, 0.8, 0.2), vec3(0.82, 0.2, 0.14), step(0.5, hash21(vec2(floor(pc.x), 2.0))))
                  : kind == 4 ? vec3(0.9, 0.9, 0.88) * (0.82 + 0.18 * step(0.45, fract(fract(pc.y) * 7.0))) // listings: white sheets, lines of type
                  : mix(vec3(0.8), hue(hash21(vec2(floor(pc.x), hs))), 0.45) * 0.85 + 0.1;
                if (kind == 4) pcol = mix(pcol, hue(hs) * 0.5 + 0.3, step(0.78, fract(pc.y)));                // (a coloured band at the top)
                glassCol = mix(glassCol, pcol * (light * 0.6 + tone * level * 0.6), poster * 0.92);
              }
              c = mix(c, glassCol, glassM);
            }
            // the kick plate under the glass, and the frame over it
            if (kind != 1 && kind != 7 && kind != 6 && !(kind == 4 && sub == 2)) {
              c = mix(c, kickC, box(P, vec2(-ow * 0.5, -1.0), vec2(ow * 0.5, kick), ga) * (1.0 - inDoor) * inOpen * (1.0 - open));
              c = mix(c, kind == 5 ? pierCol : frameC * 0.6, box(P, vec2(-ow * 0.5, gt), vec2(ow * 0.5, ft0), ga) * inOpen);
            }
            // ---- a shutter pulled down
            if (kind == 6) {
              float shut = box(P, vec2(-ow * 0.5, -1.0), vec2(ow * 0.5, gt + 0.12), ga) * inOpen;
              float rib = 0.82 + 0.18 * mix(smoothstep(0.2, 0.5, fract(y / 0.075)) * (1.0 - smoothstep(0.75, 0.95, fract(y / 0.075))), 0.6, smoothstep(0.01, 0.04, fwm.y));
              vec3 sc = mix(vec3(0.5, 0.51, 0.52), vec3(0.62, 0.6, 0.55), hs) * rib * (0.82 + 0.18 * smoothstep(0.0, 1.2, y)) * (0.92 + 0.08 * vnoise(vec2(xc * 0.8, y * 0.3) + hs * 30.0));
              sc = mix(sc, vec3(0.2), step(y, 0.06));
              c = mix(c, sc * light * ao, shut);
              c = mix(c, vec3(0.42, 0.43, 0.44) * light * (0.9 + 0.1 * step(0.5, fract(y * 8.0))), box(P, vec2(-ow * 0.5, gt + 0.12), vec2(ow * 0.5, ft0), ga) * inOpen);
            }
            // ---- a front door (houses, flats): a tiled wall, a metal door, a frosted window and a lamp
            if (kind == 7) {
              vec2 tq = fract(vec2(xc / 0.1, y / 0.2));
              vec3 tileC = mix(vec3(0.7, 0.68, 0.63), vec3(0.55, 0.5, 0.46), hs) * (0.93 + 0.07 * mix(step(0.08, min(tq.x, tq.y)), 0.6, smoothstep(0.005, 0.02, fwm.x)));
              c = mix(c, tileC * light * ao, inOpen * step(y, ft1));
              float dx0 = dc;
              float door = box(P, vec2(dx0 - 0.45, 0.0), vec2(dx0 + 0.45, 2.1), ga);
              vec3 doorC = (hs < 0.5 ? vec3(0.32, 0.34, 0.37) : vec3(0.36, 0.24, 0.15)) * light;
              doorC = mix(doorC, vec3(0.7) * light, box(P, vec2(dx0 + 0.28, 0.95), vec2(dx0 + 0.36, 1.05), ga));
              c = mix(c, doorC * 0.85, box(P, vec2(dx0 - 0.52, 0.0), vec2(dx0 + 0.52, 2.17), ga) * inOpen);
              c = mix(c, doorC, door * inOpen);
              float wx = dx0 + (dx0 > 0.0 ? -1.4 : 1.4);
              for (int w2 = 0; w2 < 2; w2++) {
                float wxx = w2 == 0 ? wx : wx + (dx0 > 0.0 ? -1.3 : 1.3);
                float fw = box(P, vec2(wxx - 0.4, 1.15), vec2(wxx + 0.4, 2.0), ga) * step(abs(wxx), ow * 0.5 - 0.45);
                float bars = (1.0 - smoothstep(0.012 - ga.x, 0.012 + ga.x, abs(fract((xc - wxx) / 0.12) - 0.5) * 0.12)) * (1.0 - smoothstep(0.02, 0.05, fwm.x));
                vec3 wc = mix(vec3(0.6, 0.62, 0.63) * light, vec3(1.0, 0.82, 0.55) * 0.6, uNight * step(0.4, fract(hs * (3.0 + float(w2)))));
                c = mix(c, mix(wc, vec3(0.55) * light, bars), fw * inOpen);
              }
              float lamp = box(P, vec2(dx0 - 0.08, 2.3), vec2(dx0 + 0.08, 2.48), ga);
              c = mix(c, mix(vec3(0.8) * light, vec3(1.3, 1.1, 0.8), uNight), lamp * inOpen);
            }

            // ---- getting ready (準備中): a small board hung on the door, its few characters in black
            if (prep) {
              vec2 pq = (P - vec2(dc, 1.5)) / vec2(0.1, 0.22);
              float plaque = box(pq, vec2(-1.0), vec2(1.0), ga / vec2(0.1, 0.22));
              vec3 pc = vec3(0.82, 0.76, 0.6) * light;
              float chars = step(abs(pq.x), 0.42) * step(abs(pq.y), 0.8) * step(0.3, fract(pq.y * 1.66 + 0.5)) * step(0.35, hash21(floor(vec2(pq.x * 2.4, pq.y * 6.0)) + hs * 7.0));
              pc = mix(pc, vec3(0.08) * light, chars * (1.0 - smoothstep(0.006, 0.015, fwm.x)));
              c = mix(c, pc, plaque * inOpen);
              c = mix(c, vec3(0.08) * light, box(P, vec2(dc - 0.06, 1.72), vec2(dc + 0.06, 1.85), ga) * (1.0 - step(0.01, abs(abs(xc - dc) - 0.05))) * inOpen);
            }
            // ---- an awning over a cafe's glass, a short curtain (noren) over an eatery's door, a red lantern
            float hA = hk(key, j, 12u);
            if ((kind == 2 && hA < 0.7) || (kind == 4 && sub == 1 && hA < 0.25)) {
              float a0 = gt - 0.55;
              float sc2 = fract(xc / 0.32 + 0.5) * 2.0 - 1.0;
              float scallop = a0 + 0.07 * (1.0 - sc2 * sc2);
              float aw = box(P, vec2(-ow * 0.5 - 0.05, scallop), vec2(ow * 0.5 + 0.05, ft0 + 0.02), ga);
              float pick = hk(key, j, 13u);
              vec3 fab = pick < 0.25 ? vec3(0.1, 0.3, 0.18) : pick < 0.5 ? vec3(0.1, 0.13, 0.3) : pick < 0.75 ? vec3(0.45, 0.1, 0.1) : vec3(0.62, 0.32, 0.16);
              float stripe = step(0.5, hs) * step(0.5, fract(xc / 0.5));
              fab = mix(fab, vec3(0.86, 0.84, 0.78), stripe * mix(1.0, 0.5, smoothstep(0.05, 0.15, fwm.x)));
              fab *= 0.8 + 0.35 * (ft0 - y) / (ft0 - a0);
              c = mix(c, fab * (light * 1.1 + tone * level * 0.25 * uNight), aw * inOpen);
            }
            if (openNow > 0.5 && (kind == 1 || (kind == 4 && (sub == 2 || (sub == 0 && hA < 0.35))))) {
              float nx0 = dc - dw * 0.5 - 0.08, nw = dw + 0.16, np = dw > 1.2 ? 4.0 : 3.0;
              float n0 = gt - (0.6 + 0.3 * step(0.6, hA));
              float nf = (xc - nx0) / nw * np;
              float panel = step(0.035, fract(nf)) * step(fract(nf), 0.965);
              float nor = box(P, vec2(nx0, n0), vec2(nx0 + nw, ft0), ga) * mix(panel, 0.93, smoothstep(0.02, 0.06, fwm.x));
              float pick = twin ? fract(hk(key, max(jl, j), 14u) + 0.5) : hk(key, j, 14u);
              vec3 cloth = pick < 0.4 ? vec3(0.06, 0.09, 0.24) : pick < 0.65 ? vec3(0.5, 0.07, 0.05) : pick < 0.85 ? vec3(0.04, 0.04, 0.05) : vec3(0.84, 0.82, 0.76);
              vec3 markC = pick < 0.85 ? vec3(0.9, 0.88, 0.82) : vec3(0.1, 0.1, 0.12);
              float mark = 1.0 - smoothstep(0.12 - ga.x, 0.12 + ga.x, length(P - vec2(dc, n0 + (ft0 - n0) * 0.55)));
              mark -= 1.0 - smoothstep(0.075 - ga.x, 0.075 + ga.x, length(P - vec2(dc, n0 + (ft0 - n0) * 0.55)));
              cloth = mix(cloth, markC, max(mark, 0.0));
              cloth *= 0.92 + 0.1 * sin(fract(nf) * 6.283);
              c = mix(c, cloth * (light + tone * level * 0.35 * uNight), nor * inOpen);
            }
            if ((kind == 1 && hA > 0.15) || (kind == 4 && sub == 2 && hA > 0.6)) {
              // a red paper lantern (赤提灯): ribbed, round, black rings top and bottom, a character on it; lit from
              // within while the shop is open, with a glow round it on the wall
              float side = dc - dw * 0.5 - 0.45 > -ow * 0.5 ? -1.0 : 1.0;
              vec2 lc = vec2(dc + side * (dw * 0.5 + 0.32), gt - 0.62);
              vec2 lq = (P - lc) / vec2(0.17, 0.27);
              float ell = 1.0 - smoothstep(1.0 - 2.0 * ga.x / 0.17, 1.0, length(vec2(lq.x, lq.y * 0.82)));
              float cap = step(0.86, abs(lq.y)) * step(abs(lq.x), 0.62);
              ell = max(ell, cap * step(abs(lq.y), 1.0));
              float round_ = sqrt(max(1.0 - lq.x * lq.x, 0.0));
              float rib = 0.86 + 0.14 * smoothstep(0.2, 0.5, abs(fract(lq.y * 6.0) - 0.5)) * (1.0 - smoothstep(0.004, 0.012, fwm.y));
              float on = uNight * openNow;
              vec3 paper = vec3(0.78, 0.1, 0.05) * (0.5 + 0.5 * round_) * rib;
              vec3 lan = paper * light + vec3(2.2, 0.3, 0.1) * on * (0.4 + 0.6 * round_) * rib;
              // the character: a few black strokes down the middle, close up only
              vec2 gq = vec2(lq.x / 0.36, (lq.y + 0.5) / 1.0);
              float ink = step(0.0, gq.x + 1.0) * step(gq.x, 1.0) * step(0.0, gq.y) * step(gq.y, 1.0);
              ink *= max(step(abs(fract(gq.y * 2.0) - 0.5), 0.09) * step(0.25, fract(hs * 5.0 + floor(gq.y * 2.0) * 0.37)), step(abs(gq.x - 0.2 * sign(fract(hs * 3.0) - 0.5)), 0.16));
              lan = mix(lan, vec3(0.03, 0.01, 0.01) * (light + on * 0.4), ink * 0.92 * (1.0 - smoothstep(0.006, 0.015, fwm.x)));
              lan = mix(lan, vec3(0.025) * light, cap);
              // its hook and wire
              float wire = box(P, vec2(lc.x - 0.008, lc.y + 0.27), vec2(lc.x + 0.008, lc.y + 0.4), ga);
              c = mix(c, vec3(0.05) * light, wire * inOpen);
              float halo = length((P - lc) / vec2(0.5, 0.6));
              c += vec3(1.0, 0.25, 0.08) * 0.32 * exp(-halo * halo * 2.0) * on * inOpen * (1.0 - ell);
              c = mix(c, lan, ell * inOpen);
            }

            // ---- the name board (門頭): the shop's name from signs-f.png, run out to the width of the shop
            if (hasBoard) {
              float bh = ft1 - ft0, tw = bh * (1024.0 / 112.0);
              float fb = box(P, vec2(-ow * 0.5, ft0), vec2(ow * 0.5, ft1), ga) * inOpen;
              if (fb > 0.0) {
                float fu = clamp(0.5 + (SHOP_FLIP * xc) / tw, 0.003, 0.997), fv = clamp((y - ft0) / bh, 0.0, 1.0);
                float tc = mod(float(tile), 2.0), tr = floor(float(tile) / 2.0);
                vec3 nameC = texture2D(uFascia, vec2((tc + fu) * 0.5, 1.0 - (tr * 128.0 + 8.0 + (1.0 - fv) * 112.0) / 2048.0)).rgb;
                // printed boards glow from within at night (over 1: post.js's glow takes them); timber and fine ones
                // are lit by small lamps on arms over them, brighter near the top and under each lamp
                bool printed = (kind == 0 || kind == 3 || (kind == 4 && sub == 0) || kind == 2) && tile != 3 && tile != 4 && tile != 6;
                float on = uNight * (kind == 6 ? 0.0 : openNow);
                float lampX = fract(xc / 1.6 + 0.5) - 0.5;
                float wash = (0.25 + 0.75 * fv) * (0.45 + 0.75 * exp(-lampX * lampX * 14.0));
                // (a pale board less, so that its lettering still reads against it)
                float pale = dot(textureLod(uFascia, vec2((tc + 0.5) * 0.5, 1.0 - (tr * 128.0 + 64.0) / 2048.0), 7.0).rgb, vec3(0.3, 0.59, 0.11));
                vec3 boardC = nameC * (light + (printed ? mix(1.15, 0.6, smoothstep(0.35, 0.8, pale)) : 1.1 * wash) * on);
                c = mix(c, boardC, fb);
              }
              if (!(kind == 0 || kind == 3 || (kind == 4 && sub == 0) || kind == 2) || tile == 3 || tile == 4 || tile == 6) {
                // (the lamps over a board lit from outside: an arm out from the wall, a small shade, lit at night)
                float lx2 = (fract(xc / 1.6 + 0.5) - 0.5) * 1.6;
                float arm = box(vec2(lx2, y), vec2(-0.012, ft1), vec2(0.012, ft1 + 0.16), ga);
                float shade = box(vec2(lx2, y), vec2(-0.06, ft1 + 0.1), vec2(0.06, ft1 + 0.17), ga);
                float lit2 = uNight * (kind == 6 ? 0.0 : openNow);
                vec3 shadeC = mix(vec3(0.06) * light, vec3(1.6, 1.3, 0.9), lit2 * step(y, ft1 + 0.125));
                c = mix(c, vec3(0.06) * light, arm * inOpen * step(abs(xc), ow * 0.5 - 0.3));
                c = mix(c, shadeC, shade * inOpen * step(abs(xc), ow * 0.5 - 0.3));
              }
            } else if (kind == 5) {
              // a lobby: pale stone round the glass, and over it
              c = mix(c, pierCol * 1.08, box(P, vec2(-ow * 0.5, gt), vec2(ow * 0.5, gf), ga) * inOpen);
            }
            }
            c = mix(c, farC, farW);
            if (wideW > 0.0) c = mix(c, shopsAverage(flav, tower, y, gf, wallCol, stoneC, ao, light), wideW);
            // a line of shadow under the first floor
            c *= 1.0 - 0.28 * smoothstep(gf - 0.22, gf - 0.04, y);
            col = c;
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
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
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
            // Exposed aggregate, expansion joints and small differences between slabs.
            float stone = hash21(floor(c));
            float aggregate = (hash21(floor(g * 48.0)) - 0.5) * (1.0 - smoothstep(3.0, 15.0, eye));
            base *= 1.0 - level * sharp * (0.24 * joint - 0.115 * (stone - 0.5) - 0.12 * aggregate);
            base *= mix(vec3(0.91, 0.945, 0.985), vec3(1.02, 1.0, 0.97), stone * sharp);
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
          // Paired tyre paths and dust near the kerb, fading into a single tone at altitude.
          float trackDist = abs(abs(fract(u) - 0.5) * lw - 0.73);
          float track = 1.0 - smoothstep(0.07, 0.37 + pc, trackDist);
          float dust = smoothstep(edgeAt - 0.38, edgeAt + 0.2, abs(across));
          base *= 1.0 + (0.12 * dust - 0.095 * track) * (1.0 - smoothstep(0.08, 0.65, pc));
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
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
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
        vec3 mirror = uDusk.x > 0.001 ? mix(uFogCol, skyAt(normalize(vec3(r.x, max(r.y, 0.02), r.z))), uDusk.x) : hazeAt(r);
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
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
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
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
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
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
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
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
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
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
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
