// Tokyo's street signs (city.signs, placed by tools/signage.mjs): the vertical signboards on the
// facades, window signs, rooftop billboards and the big screens. Every sign is a box, drawn instanced
// (one draw call per square of the city) with its picture from one of two texture atlases
// (public/signs/, drawn by tools/make_signs.py).
//
// city.signs.d: 10 numbers per sign: kind, tile, x, y, z (its centre, m), yaw (radians; the box's +z,
// its front, turned to face (sin yaw, cos yaw)), w, h, d (size along the wall, up, out of it), glow.
// kind: 0 a vertical signboard (its two broad sides, +x and -x, carry the picture), 1 a window sign,
// 2 a billboard (the front carries the picture), 3 a big screen (it plays), 4 a bare frame (brackets, legs),
// 5 a lit flagship facade (Ginza; a pattern of light over a wall, with the house's name plates: tile 200 + the
// house, 0..7, make_signs.py BRAND; its plate in signs-s.png at y 1896, the first four also a vertical strip at x 1536).
// city.signs.l: what the signs throw on the street at night, in bakeStreetLight's terms.
//
// By day a sign is a printed panel lit by the sun like anything else; at night it is the light: its
// colours glow, so a lit acrylic box glows all over and a neon sign (dark ground) only in its letters.

import * as THREE from 'three';
import { atlasUrl } from './perf.js';
import { env, SHADER_COMMON } from './shaders.js';

export const SIGN_ATLASES = ['signs/signs-v.png', 'signs/signs-h.png'];
const ATLAS = 2048;
// where tile i lies in its atlas, in pixels from the top left (see tools/make_signs.py)
export function tileRect(i) {
  if (i < 64) return { atlas: 0, x: (i % 16) * 128, y: Math.floor(i / 16) * 512, w: 128, h: 512 };
  if (i < 96) return { atlas: 1, x: ((i - 64) % 4) * 512, y: Math.floor((i - 64) / 4) * 128, w: 512, h: 128 };
  return { atlas: 1, x: ((i - 96) % 4) * 512, y: 1024 + Math.floor((i - 96) / 4) * 256, w: 512, h: 256 };
}
// the same as texture coordinates (v up, as the image is loaded flipped), one pixel in from the edge
export function tileUv(i) {
  const r = tileRect(i), e = 1;
  return { atlas: r.atlas, u0: (r.x + e) / ATLAS, v0: 1 - (r.y + r.h - e) / ATLAS, du: (r.w - 2 * e) / ATLAS, dv: (r.h - 2 * e) / ATLAS };
}

// A unit box, centred, each face with its own 0..1 coordinates that read the right way round seen from
// outside (u to the viewer's right, v up). face: 0 front +z, 1 back -z, 2 +x, 3 -x, 4 top, 5 bottom.
const FACES = [
  { n: [0, 0, 1], c: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]] },
  { n: [0, 0, -1], c: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]] },
  { n: [1, 0, 0], c: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]] },
  { n: [-1, 0, 0], c: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]] },
  { n: [0, 1, 0], c: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]] },
  { n: [0, -1, 0], c: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]] },
];
const CORNER_UV = [[0, 0], [1, 0], [1, 1], [0, 1]];
// which faces carry the picture, by kind
// kind 5, a lit facade (Ginza), is drawn by the shader alone: in the export it is a plain frame
export const PICTURE_FACES = [[2, 3], [0], [0], [0], [], []];

function unitBox() {
  const pos = [], nor = [], uv = [], face = [], idx = [];
  FACES.forEach((f, k) => {
    const v = pos.length / 3;
    f.c.forEach((c, j) => {
      pos.push(c[0] / 2, c[1] / 2, c[2] / 2);
      nor.push(...f.n);
      uv.push(...CORNER_UV[j]);
      face.push(k);
    });
    idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aFace', new THREE.Float32BufferAttribute(face, 1));
  g.setIndex(idx);
  return g;
}

// the box's placement: centre, turn, size
function signMatrix(d, i, m) {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), d[i + 5]);
  return m.compose(new THREE.Vector3(d[i + 2], d[i + 3], d[i + 4]), q, new THREE.Vector3(d[i + 6], d[i + 7], d[i + 8]));
}

let atlasTextures = null;
function atlases() {
  if (!atlasTextures) {
    const loader = new THREE.TextureLoader();
    atlasTextures = SIGN_ATLASES.map((f) => {
      const t = loader.load(atlasUrl(f));
      t.userData.shared = true; // (one copy for every district: src/district.js never frees it)
      t.anisotropy = 8;
      t.generateMipmaps = true;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      return t;
    });
  }
  return atlasTextures;
}

// what the big screens play, and Ginza's brand strips (not exported to Blender: the screens there show
// their first billboard advert)
export const SCREEN_ATLAS = 'signs/signs-s.png';
let screenTexture = null;
function screenAtlas() {
  if (!screenTexture) {
    screenTexture = new THREE.TextureLoader().load(atlasUrl(SCREEN_ATLAS));
    screenTexture.userData.shared = true;
    screenTexture.anisotropy = 8;
    screenTexture.minFilter = THREE.LinearMipmapLinearFilter;
  }
  return screenTexture;
}

export function signMaterial() {
  const [tv, th] = atlases();
  return new THREE.ShaderMaterial({
    uniforms: { ...env, uAtlasV: { value: tv }, uAtlasH: { value: th }, uAtlasS: { value: screenAtlas() } },
    vertexShader: /* glsl */ `
      attribute float aFace;
      attribute vec4 aSign;  // kind, tile, glow, seed
      attribute vec4 aRect;  // the tile in its atlas: u0, v0, du, dv
      varying vec3 vWorld, vNormal;
      varying vec2 vUv, vSize;
      varying vec4 vSign, vRect;
      varying float vFace;
      void main() {
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        vUv = uv; vSign = aSign; vRect = aRect; vFace = aFace;
        vSize = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz)); // the front's width and height (m)
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${SHADER_COMMON}
      uniform sampler2D uAtlasV, uAtlasH, uAtlasS;
      varying vec3 vWorld, vNormal;
      varying vec2 vUv, vSize;
      varying vec4 vSign, vRect;
      varying float vFace;
      vec3 hue(float h) {
        return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
      }
      vec3 tileAt(vec2 uv, float tile, vec4 rect) {
        vec2 at = rect.xy + uv * rect.zw;
        return tile < 63.5 ? texture2D(uAtlasV, at).rgb : texture2D(uAtlasH, at).rgb;
      }
      // What a big screen plays: made-up adverts (public/signs/signs-s.png, tools/make_signs.py) one after
      // another, 4 to 8 seconds each, with a short transition between them (a wipe, a push, a dip, LED
      // blocks). Picture n of a programme, fitted whole into the screen.
      vec3 advert(float n, vec2 q, float shape) {
        vec4 r;
        float a;
        if (shape < 0.85) {
          float i = mod(n, 6.0);
          r = vec4(i * 256.0, 1440.0, 256.0, 456.0);
          a = 256.0 / 456.0;
        } else {
          float i = mod(n, shape < 1.7 ? 20.0 : 28.0); // (the 2:1 posters only where they fit)
          if (i < 20.0) {
            r = vec4(mod(i, 4.0) * 512.0, floor(i / 4.0) * 288.0, 512.0, 288.0);
            a = 512.0 / 288.0;
          } else {
            // a few of the billboard posters too (atlas 1)
            float b = mod((i - 20.0) * 2.0 + 1.0, 16.0);
            r = vec4(mod(b, 4.0) * 512.0, 1024.0 + floor(b / 4.0) * 256.0, 512.0, 256.0);
            a = 2.0;
          }
        }
        if (shape > a * 1.45) {
          // a long band: the picture side by side as many times as fit, each a little stretched
          float k = floor(shape / a + 0.5);
          q.x = fract(q.x * k);
        } else if (shape > a) q.x = (q.x - 0.5) * shape / a + 0.5;
        else q.y = (q.y - 0.5) * a / shape + 0.5;
        // (a screen of another shape shows the whole picture; the margins carry its edge colour on)
        q = clamp(q, 0.002, 0.998);
        vec2 at = vec2(r.x + 1.0 + q.x * (r.z - 2.0), 2048.0 - (r.y + r.w - 1.0) + q.y * (r.w - 2.0)) / 2048.0;
        if (shape >= 1.7 && mod(n, 28.0) >= 20.0) return texture2D(uAtlasH, at).rgb;
        return texture2D(uAtlasS, at).rgb;
      }
      vec3 programme(vec2 q, float seed) {
        float shape = vSize.x / max(vSize.y, 0.1);
        float dur = 4.0 + 4.0 * fract(seed * 7.13);
        float t = uTime / dur + seed * 17.0, cut = floor(t), age = fract(t) * dur;
        float n = cut * 7.0 + floor(seed * 97.0); // (7 steps round all 28 pictures before one comes back)
        // a slow push in over each picture
        float z = 1.0 + 0.05 * age / dur;
        vec2 qz = (q - 0.5) / z + 0.5;
        vec3 now = advert(n, qz, shape);
        float k = clamp(age / 0.55, 0.0, 1.0), ke = k * k * (3.0 - 2.0 * k);
        if (k < 1.0) {
          float kind = mod(cut + floor(seed * 5.0), 4.0);
          vec2 qp = (q - 0.5) / (1.05) + 0.5;
          if (kind < 0.5) {
            // a wipe across, a bright edge leading it
            vec3 before = advert(n - 7.0, qp, shape);
            float edge = ke * 1.1 - 0.05;
            now = mix(before, now, step(q.x, edge)) + vec3(1.0) * (1.0 - smoothstep(0.0, 0.025, abs(q.x - edge))) * 0.8;
          } else if (kind < 1.5) {
            // the new picture pushes the old one up and away
            now = q.y < ke ? advert(n, vec2(qz.x, q.y + 1.0 - ke), shape) : advert(n - 7.0, vec2(qp.x, q.y - ke), shape);
          } else if (kind < 2.5) {
            // a dip through black
            now = ke < 0.5 ? advert(n - 7.0, qp, shape) * (1.0 - 2.0 * ke) : now * (2.0 * ke - 1.0);
          } else {
            // LED blocks switching over
            float b = hash21(floor(q * vec2(14.0 * shape, 14.0)) + seed);
            now = b < ke ? now : advert(n - 7.0, qp, shape);
          }
        }
        // a glint of light sweeps across once, a second into the picture
        float g = q.x + q.y * 0.5 - (age - 1.0) * 1.4;
        now += vec3(1.0) * exp(-g * g * 60.0) * 0.18;
        return now;
      }
      // Ginza's lit flagship facades. Each one its own: a pattern (slender vertical fins, a perforated screen
      // of dots, a woven diagonal lattice, frosted horizontal bands, tall frosted columns), a colour of light (warm
      // white, champagne, cool white, now and then rose gold or pale aqua), brightest low in the middle and
      // fading up the wall; a quiet house name: a plate near the top, and over the door a vertical strip
      // (the first four houses) or a small plate. The patterns give way to their average once a pixel
      // covers them, so from the air the facades are soft panels of light, not a crawling grid.
      vec3 facade(vec2 uv, float tile, float glow, float seed, vec3 light) {
        vec2 m = uv * vSize;
        float brand = tile - 200.0;
        float pat = mod(brand * 2.0 + floor(fract(seed * 3.1) * 2.0), 5.0); // (neighbours, three houses apart, never share one)
        float ct = fract(seed * 3.77 + brand * 0.21);
        vec3 tint = ct < 0.34 ? vec3(1.0, 0.8, 0.58) : ct < 0.6 ? vec3(1.0, 0.9, 0.72) : ct < 0.84 ? vec3(0.86, 0.93, 1.0) : ct < 0.92 ? vec3(1.0, 0.74, 0.64) : vec3(0.74, 0.96, 0.92);
        float px = max(fwidth(m.x), fwidth(m.y)) + 1e-4;
        float p, avg;
        if (pat < 0.5) {
          float f = abs(fract(m.x / 0.9) - 0.5) * 2.0;
          p = 0.4 + 0.9 * smoothstep(0.72, 0.95, f); avg = 0.55;
        } else if (pat < 1.5) {
          vec2 q = fract(m / 0.36) - 0.5;
          float r = 0.12 + 0.26 * vnoise(m * vec2(0.09, 0.05) + seed * 9.0);
          p = 0.15 + 1.0 * (1.0 - smoothstep(r - 0.05, r + 0.03, length(q))); avg = 0.48;
        } else if (pat < 2.5) {
          vec2 a = m * vec2(1.0, 0.62) / 1.2;
          float w = max(smoothstep(0.36, 0.47, abs(fract(a.x + a.y) - 0.5)), smoothstep(0.36, 0.47, abs(fract(a.x - a.y) - 0.5)));
          p = 0.3 + 0.85 * w; avg = 0.58;
        } else if (pat < 3.5) {
          float bnd = fract(m.y / 1.5);
          float mull = smoothstep(0.0, 0.06, abs(fract(m.x / 2.4) - 0.5) * 2.4 - 0.04);
          p = mix(0.35, 1.05, smoothstep(0.05, 0.35, bnd) * smoothstep(0.98, 0.7, bnd)) * mix(0.25, 1.0, mull); avg = 0.6;
        } else {
          // tall frosted columns, each lit a little differently, softly darker at their joints
          float col = floor(m.x / 2.2), f = abs(fract(m.x / 2.2) - 0.5) * 2.0;
          p = (0.55 + 0.6 * hash21(vec2(col, seed * 17.0))) * (1.0 - 0.55 * smoothstep(0.82, 0.98, f)) * (0.85 + 0.3 * smoothstep(0.0, 1.0, fract(m.y / 9.0 + hash21(vec2(col, 3.0))))); avg = 0.72;
        }
        p = mix(avg, p, clamp(1.6 - px * 5.0, 0.0, 1.0));
        float v = m.y / max(vSize.y, 1.0);
        float core = exp(-pow((uv.x - 0.5) * 2.0, 2.0) - pow((v - 0.22) * 2.4, 2.0));
        float grad = mix(1.0, 0.3, smoothstep(0.0, 1.0, v));
        float edge = smoothstep(0.0, 0.7, m.x) * smoothstep(0.0, 0.7, vSize.x - m.x) * smoothstep(0.0, 0.5, vSize.y - m.y);
        vec3 night = tint * glow * p * (0.5 * grad + 0.75 * core) * mix(0.35, 1.0, edge);
        vec3 day = mix(vec3(0.56, 0.56, 0.54), vec3(0.8, 0.79, 0.76), p * 0.75) * light;
        vec3 col = mix(day, night, uNight);
        // the house's name: a plate near the top, centred (all eight houses: signs-s.png y 1896, 384 x 76 each)
        float pw = clamp(vSize.x * 0.42, 3.5, 9.0), ph = pw * 76.0 / 384.0;
        vec2 s = (m - vec2((vSize.x - pw) * 0.5, vSize.y - ph - 1.4)) / vec2(pw, ph);
        if (s.x > 0.0 && s.x < 1.0 && s.y > 0.0 && s.y < 1.0) {
          vec2 at = vec2(mod(brand, 4.0) * 384.0 + 1.0 + s.x * 382.0, 2048.0 - (1896.0 + floor(brand / 4.0) * 76.0 + 75.0) + s.y * 74.0) / 2048.0;
          vec3 logo = texture2D(uAtlasS, at).rgb;
          col = mix(logo * light * 0.95, logo * 1.05, uNight);
        }
        // over the door: the first four houses a vertical strip near one end, the others a small plate
        float x0 = fract(seed * 5.1) < 0.5 ? 0.12 : 0.88;
        if (brand < 3.5) {
          float sw = clamp(vSize.x * 0.06, 0.9, 1.4), sh = sw * 4.75;
          vec2 t = (m - vec2(vSize.x * x0 - sw * 0.5, 0.5)) / vec2(sw, sh);
          if (t.x > 0.0 && t.x < 1.0 && t.y > 0.0 && t.y < 1.0) {
            vec2 at = vec2(1536.0 + brand * 128.0 + 1.0 + t.x * 126.0, 2048.0 - (1440.0 + 607.0) + t.y * 606.0) / 2048.0;
            vec3 logo = texture2D(uAtlasS, at).rgb;
            col = mix(logo * light * 0.95, logo * 1.05, uNight);
          }
        } else {
          float qw = 3.2, qh = qw * 76.0 / 384.0;
          vec2 t = (m - vec2(vSize.x * x0 - qw * 0.5, 0.6)) / vec2(qw, qh);
          if (t.x > 0.0 && t.x < 1.0 && t.y > 0.0 && t.y < 1.0) {
            vec2 at = vec2(mod(brand, 4.0) * 384.0 + 1.0 + t.x * 382.0, 2048.0 - (1896.0 + floor(brand / 4.0) * 76.0 + 75.0) + t.y * 74.0) / 2048.0;
            vec3 logo = texture2D(uAtlasS, at).rgb;
            col = mix(logo * light * 0.95, logo * 1.05, uNight);
          }
        }
        return col;
      }
      void main() {
        vec3 n = normalize(vNormal);
        vec3 toCam = cameraPosition - vWorld;
        float dist = length(toCam);
        float kind = floor(vSign.x + 0.5), tile = vSign.y, glow = vSign.z, seed = vSign.w;
        float face = floor(vFace + 0.5);
        bool picture = kind < 0.5 ? (face > 1.5 && face < 3.5) : (kind < 3.5 && face < 0.5);
        vec3 light = mix(uGndCol, uSkyCol, n.y * 0.5 + 0.5) + uSunCol * max(dot(n, uSunDir), 0.0) * (dot(n, uSunDir) > 0.0 ? sunShadow(vWorld, n) : 1.0) + streetLight(vWorld, n);
        vec3 col;
        if (kind > 2.5 && kind < 3.5 && face < 0.5) {
          // a big screen: a black bezel, then the picture made of points of light
          vec2 pf = vUv;
          vec2 bez = 0.25 / vSize;
          float on = step(bez.x, pf.x) * step(pf.x, 1.0 - bez.x) * step(bez.y, pf.y) * step(pf.y, 1.0 - bez.y);
          vec2 q = (pf - bez) / (1.0 - 2.0 * bez);
          vec3 ad = programme(q, seed);
          vec2 led = fract(q * vSize * 12.0);
          float fw = fwidth(q.y * vSize.y * 12.0);
          ad *= mix(1.0, 0.7 + 0.45 * step(0.2, led.x) * step(0.2, led.y), clamp(1.0 - fw * 2.5, 0.0, 1.0));
          // by day the screen is on but no lamp: a little under its night brightness, the sky's sheen on it
          vec3 lit = mix(ad * 0.74 + light * 0.03, ad * 1.0, uNight);
          col = mix(vec3(0.02) * light, lit, on);
        } else if (kind > 4.5 && face < 0.5) {
          col = facade(vUv, tile, glow, seed, light);
        } else if (picture) {
          vec2 uv = vUv;
          vec3 a = tileAt(uv, tile, vRect);
          float lum = dot(a, vec3(0.2126, 0.7152, 0.0722));
          vec3 day = a * light * 0.95;
          // at night the panel is the light: coloured panels a little stronger than white ones, so that a
          // street of them does not burn out
          vec3 night = a * glow * (1.25 - 0.5 * lum) + day * 0.25;
          col = mix(day, night, uNight);
        } else {
          // the box's metal sides and back, the brackets and legs
          float edge = kind < 0.5 && face < 0.5 ? 0.34 : 0.22;
          col = vec3(edge) * light;
          // a signboard's edge is lit too at night, faintly
          if (kind < 0.5 && face < 0.5) col += vec3(0.5, 0.48, 0.45) * uNight * 0.15;
        }
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
      }`,
  });
}

const CHUNK = 600;
// Adds the signs to the scene: one instanced mesh per square of the city.
export function addSigns(scene, city) {
  const s = city.signs;
  if (!s || !s.d.length) return { meshes: [], count: 0 };
  const d = s.d, groups = new Map();
  for (let i = 0; i < d.length; i += 10) {
    const k = Math.floor(d[i + 2] / CHUNK) * 4096 + Math.floor(d[i + 4] / CHUNK);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(i);
  }
  const material = signMaterial(), base = unitBox(), m = new THREE.Matrix4(), meshes = [];
  for (const list of groups.values()) {
    const geo = base.clone();
    const sign = new Float32Array(list.length * 4), rect = new Float32Array(list.length * 4);
    list.forEach((i, j) => {
      const t = d[i] >= 4 ? null : tileUv(d[i + 1]);
      sign.set([d[i], d[i + 1], d[i + 9], ((d[i + 2] * 0.0137 + d[i + 4] * 0.0291) % 1 + 1) % 1], j * 4);
      if (t) rect.set([t.u0, t.v0, t.du, t.dv], j * 4);
    });
    geo.setAttribute('aSign', new THREE.InstancedBufferAttribute(sign, 4));
    geo.setAttribute('aRect', new THREE.InstancedBufferAttribute(rect, 4));
    const mesh = new THREE.InstancedMesh(geo, material, list.length);
    list.forEach((i, j) => mesh.setMatrixAt(j, signMatrix(d, i, m)));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.name = 'Signs';
    mesh.layers.enable(1); // casts sun shadows
    scene.add(mesh);
    meshes.push(mesh);
  }
  return { meshes, count: d.length / 10 };
}

// For tools/export-blender.mjs: every sign as plain triangles, sorted into
//   vertical (atlas 0), horizontal (atlas 1: window signs, billboards), screens, frames
// with uv the atlas coordinates (screens: their first advert, in atlas 1) and uv1 (glow, kind); and the lit
// flagship facades' fronts (kind 5) as 'facades', uv1 as noted below.
export function signTriangles(city) {
  const out = {};
  const s = city.signs;
  if (!s) return out;
  const d = s.d, m = new THREE.Matrix4(), v = new THREE.Vector3(), nm = new THREE.Matrix3();
  const bin = (name) => (out[name] ||= { pos: [], nor: [], uv: [], uv1: [], idx: [] });
  for (let i = 0; i < d.length; i += 10) {
    signMatrix(d, i, m);
    nm.getNormalMatrix(m);
    const kind = d[i], t = kind >= 4 ? null : tileUv(d[i + 1]);
    const seed = ((d[i + 2] * 0.0137 + d[i + 4] * 0.0291) % 1 + 1) % 1; // (as addSigns gives the shader)
    FACES.forEach((f, k) => {
      const pic = PICTURE_FACES[kind].includes(k) && t;
      // a lit flagship facade's front: its own mesh, uv (0..1 across, up), uv1 = (house + seed, width and
      // height packed: round(w * 10) * 10000 + round(h * 10)), for Blender to draw the pattern as facade() does
      const lit = kind === 5 && k === 0;
      const b = bin(lit ? 'facades' : !pic ? 'frames' : kind === 3 ? 'screens' : t.atlas === 0 ? 'vertical' : 'horizontal');
      const at = b.pos.length / 3;
      f.c.forEach((c, j) => {
        v.set(c[0] / 2, c[1] / 2, c[2] / 2).applyMatrix4(m);
        b.pos.push(v.x, v.y, v.z);
        v.set(...f.n).applyMatrix3(nm).normalize();
        b.nor.push(v.x, v.y, v.z);
        const [u, w] = CORNER_UV[j];
        if (pic) b.uv.push(t.u0 + u * t.du, t.v0 + w * t.dv);
        else b.uv.push(u, w);
        if (lit) b.uv1.push(d[i + 1] - 200 + Math.min(seed, 0.999), Math.round(d[i + 6] * 10) * 10000 + Math.round(d[i + 7] * 10));
        else b.uv1.push(d[i + 9], kind);
      });
      b.idx.push(at, at + 1, at + 2, at, at + 2, at + 3);
    });
  }
  return out;
}
