// The real Tokyo sky for free roam: the time in Japan, the sun and the moon where they really stand (astro.js),
// the lights coming on and going out at their real hours, and the real weather (weather.js), drawn through
// the shared uniforms in shaders.js (env). Film shots do not use any of this unless they ask (see film()).
//
// ---- MULTIPLAYER / SETTINGS HOOKS: everything here derives from two values a server can hand out:
//   1. worldTime(): ms UTC. Feed it with setWorldTimeOffset(serverNow - Date.now()) and every client's sun,
//      moon, lights and stars agree. (Time-lapse and scrubbing are local: sky.setSpeed / sky.shift.)
//   2. the weather object (weather.js, top): sky.setWeather(obj) blends to it over WEATHER_BLEND_S seconds.
//      sky.setWeather(null) goes back to the feed (the site's /weather.json, or Open-Meteo directly).
// Settings-page functions (all on the object createSky returns, and on window.__game.sky):
//   setMode('real'|'day'|'dusk'|'night'), cycle(), setTime('real'|'HH:MM'|'day'|'dusk'|'night'),
//   setDate('YYYY-MM-DD'|null), setSpeed(n) (1 real time, 60: an hour a minute, 0 stopped), shift(hours),
//   resetClock(), setWeather('clear'|'cloudy'|'overcast'|'rain'|'fog'|'snow'|'thunder'|object|null), state().
//   showNight(seconds) (G / K in daylight), applyWorld({ serverTime, timeMode, weather }, now) (multiplayer).
// URL: ?time=real|HH:MM|day|dusk|night  ?date=YYYY-MM-DD  ?speed=N  ?weather=<kind>  ?weatherSource=<url>|none
import * as THREE from 'three';
import { env, setNight, shopsByHour } from './shaders.js';
import { sunPosition, moonPosition, nightFromAltitude } from './astro.js';
export { nightFromAltitude };
import { normalise, weatherOf, labelOf, LOOKS } from './weather.js';
import { t as tr, weatherWord } from './i18n.js'; // the HUD line in the chosen language
import { createStars } from './stars.js';

// ---- the world's clock
let clockOffset = 0;
export function worldTime() {
  return Date.now() + clockOffset;
}
export function setWorldTimeOffset(ms) {
  clockOffset = Number(ms) || 0;
}
const HOUR = 3600000, JST = 9 * HOUR; // Japan: UTC+9 all year (no summer time)
// 'YYYY-MM-DD' and 'HH:MM' in Japan to ms UTC
export function jstTime(date, hm = '12:00') {
  const [y, mo, d] = date.split('-').map(Number), [h, mi] = hm.split(':').map(Number);
  return Date.UTC(y, mo - 1, d, h || 0, mi || 0) - JST;
}
const jstParts = (ms) => {
  const t = new Date(ms + JST);
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes(), hours: t.getUTCHours() + t.getUTCMinutes() / 60 + t.getUTCSeconds() / 3600 };
};
const pad = (n) => String(n).padStart(2, '0');
// About how much of the shops' light is on at hour h (JST), from the opening hours in the building shader: late
// at night the convenience stores, some izakaya and the lobbies; everything from late morning to the evening.
const SHOPS_LIT = [[0, 0.42], [2, 0.36], [5, 0.33], [7, 0.4], [9, 0.62], [11, 0.9], [12, 1], [20, 1], [22, 0.72], [24, 0.42]];
function shopsLit(h) {
  for (let i = 1; i < SHOPS_LIT.length; i++) {
    const [h1, v1] = SHOPS_LIT[i], [h0, v0] = SHOPS_LIT[i - 1];
    if (h <= h1) return v0 + ((v1 - v0) * (h - h0)) / (h1 - h0);
  }
  return SHOPS_LIT[SHOPS_LIT.length - 1][1];
}
const dateOf = (ms) => { const p = jstParts(ms); return `${p.y}-${pad(p.mo)}-${pad(p.d)}`; };

const dirOf = (az, alt, out = new THREE.Vector3()) => {
  const a = THREE.MathUtils.degToRad(az), e = THREE.MathUtils.degToRad(alt);
  return out.set(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)); // (+x east, +z south)
};
const smooth = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
const lerp = (a, b, k) => a + (b - a) * k;

export const WEATHER_BLEND_S = 90; // a new weather report fades in over this long: an update never pops
const PRESET_T = { day: 0, dusk: 0.6, night: 1 };
const NIGHT_KEY = new THREE.Vector3(0.42, 0.55, -0.72).normalize(); // (shaders.js NIGHT.sunDir: the legacy moon)
const MODE_ZH = { real: '实时', day: '白天', dusk: '黄昏', night: '夜晚' };

// ---- rain and snow: streaks (or flakes) in a box around the camera, fixed to the world, lit by the sky and
// at night by the street-light map. One draw call; the count follows the intensity.
const MAX_DROPS = 14000;
function makePrecip() {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const seeds = new Float32Array(MAX_DROPS * 4);
  for (let i = 0; i < seeds.length; i++) seeds[i] = Math.abs(Math.sin(i * 12.9898 + 4.1) * 43758.5453) % 1;
  geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  geometry.instanceCount = 0;
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { ...env, uCam: { value: new THREE.Vector3() }, uKind: { value: 0 }, uAmount: { value: 0 }, uWind: { value: new THREE.Vector2() } },
    vertexShader: /* glsl */ `
      attribute vec4 aSeed;
      uniform vec3 uCam;
      uniform float uKind, uTime, uNight;
      uniform vec2 uWind;
      uniform sampler2D uStreet;
      uniform vec4 uStreetBox;
      uniform vec3 uSkyCol, uFogCol;
      varying vec2 vAt;
      varying float vFade;
      varying vec3 vLight;
      void main() {
        const vec3 BOX = vec3(44.0, 34.0, 44.0);
        bool snow = uKind > 0.5;
        float fall = snow ? 1.1 + 0.5 * aSeed.w : 8.0 + 2.5 * aSeed.w;
        vec3 vel = vec3(uWind.x, -fall, uWind.y) * (snow ? vec3(0.6, 1.0, 0.6) : vec3(1.0));
        vec3 p = aSeed.xyz * BOX + vel * uTime;
        if (snow) p.xz += vec2(sin(uTime * 0.9 + aSeed.x * 40.0), cos(uTime * 0.7 + aSeed.z * 30.0)) * 0.6;
        p = uCam + mod(p - uCam + BOX * 0.5, BOX) - BOX * 0.5;
        vec3 toCam = uCam - p;
        float dist = length(toCam);
        vec3 dir = normalize(vel), side = normalize(cross(dir, toCam / dist));
        vec3 wp;
        if (snow) {
          vec3 up = normalize(cross(toCam / dist, side));
          float r = 0.025 + 0.02 * aSeed.w;
          wp = p + side * position.x * r + up * (position.y * 2.0 - 1.0) * r;
        } else {
          // a streak as long as the drop falls in a film frame or so, never thinner than about a pixel
          float w = max(0.006, dist * 0.0011);
          wp = p + dir * (position.y - 0.5) * (0.55 + 0.4 * aSeed.w) + side * position.x * w;
        }
        vAt = position.xy;
        // none right at the lens, thinning out to the box's edge
        vFade = smoothstep(0.8, 2.5, dist) * (1.0 - smoothstep(14.0, 21.0, dist));
        vec3 street = texture2D(uStreet, (p.xz - uStreetBox.xy) * uStreetBox.zw).rgb * exp(-max(p.y - cameraPosition.y * 0.0 - 4.0, 0.0) / 12.0);
        vLight = uSkyCol * 0.9 + uFogCol * 0.35 + street * uNight * 0.9;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uKind, uAmount;
      varying vec2 vAt;
      varying float vFade;
      varying vec3 vLight;
      void main() {
        float a;
        if (uKind > 0.5) a = smoothstep(1.0, 0.3, length(vAt * vec2(1.0, 2.0) - vec2(0.0, 1.0))) * 0.85;
        else a = (1.0 - abs(vAt.x)) * smoothstep(0.0, 0.3, vAt.y) * smoothstep(1.0, 0.6, vAt.y) * 0.28;
        gl_FragColor = vec4(vLight * (uKind > 0.5 ? 1.15 : 1.0), a * vFade * min(uAmount * 1.6, 1.0));
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  mesh.visible = false;
  return mesh;
}

// city: the loaded city (meta.lat0/lon0/mx/mz say where it is). scene: to add the rain to.
export function createSky({ city, scene }) {
  const m = city.meta, lat = m.lat0, lon = m.lon0;
  const toXZ = (la, lo) => [(lo - lon) * m.mx, -(la - lat) * m.mz];
  const precip = makePrecip();
  scene.add(precip);
  const stars = createStars(); // the real stars and planets (stars.js)
  scene.add(stars.mesh);

  const s = {
    mode: 'real',
    clock: { base: worldTime(), anchor: worldTime(), speed: 1, live: true }, // live: follows worldTime() (+ shift)
    shown: null, // the day-night value on screen (moves towards its target)
    feedWeather: normalise({ kind: 'clear', source: 'fallback' }), // what the feed last said
    override: null, // a forced weather (?weather=, settings, a server)
    from: null, to: null, blend: 1, // weather blending
    w: normalise({ kind: 'clear', source: 'fallback' }), // the weather on screen now
    filming: false, filmSpec: null,
    flash: 0, nextFlash: 8, fed: false, born: performance.now(),
    sun: null, moon: null, now: worldTime(), lastAstro: -1e15,
  };

  // ---- the clock
  const simNow = () => s.clock.base + (worldTime() - s.clock.anchor) * s.clock.speed;
  function setClock(base, speed, live) {
    s.clock = { base, anchor: worldTime(), speed, live };
  }
  const api = {
    worldTime,
    setWorldTimeOffset,
    now: () => (s.filming && s.filmSpec?.at != null ? s.filmSpec.at : simNow()),
    // 'real' (the real sky, real or shifted time) or a fixed look: 'day' | 'dusk' | 'night'
    setMode(mode) {
      if (MODE_ZH[mode]) s.mode = mode;
    },
    cycle() {
      const order = ['real', 'day', 'dusk', 'night'];
      s.mode = order[(order.indexOf(s.mode) + 1) % order.length];
      return s.mode;
    },
    // 'real': now, running; 'HH:MM': that time (of the date set, or today in Japan), held still unless a speed
    // is set; 'day' | 'dusk' | 'night': the fixed looks
    setTime(v) {
      if (PRESET_T[v] !== undefined) return api.setMode(v);
      s.mode = 'real';
      if (!v || v === 'real') return setClock(worldTime(), 1, true);
      if (/^\d{1,2}:\d{2}$/.test(v)) setClock(jstTime(dateOf(simNow()), v), 0, false);
    },
    // a date in Japan, keeping the time of day
    setDate(date) {
      if (!date) return setClock(simNow() - (jstTime(dateOf(simNow())) - jstTime(dateOf(worldTime()))), s.clock.speed, s.clock.live);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
      const p = jstParts(simNow());
      setClock(jstTime(date, `${pad(p.h)}:${pad(p.mi)}`), s.clock.speed, false);
    },
    setSpeed(n) {
      const v = Math.max(-10000, Math.min(10000, Number(n) || 0));
      setClock(simNow(), v, v === 1 && s.clock.live);
    },
    shift(hours) {
      s.clock.base += hours * HOUR;
      s.clock.live = false;
      s.mode = 'real';
    },
    resetClock() {
      setClock(worldTime(), 1, true);
      s.mode = 'real';
    },
    // a kind name, a weather object, or null (back to the feed)
    setWeather(v) {
      s.override = v == null ? null : typeof v === 'string' ? weatherOf(v) : normalise({ ...v, source: v.source || 'override' });
      startBlend();
    },
    // what the feed (weather.js createWeatherFeed, or a server) says
    feed(w) {
      const first = !s.fed;
      s.fed = true;
      s.feedWeather = normalise(w);
      if (!s.override) startBlend(first && performance.now() - s.born < 20000); // (the first report, right after loading: at once)
    },
    // A recording or still: spec null: the sky exactly as it always was (legacy; the shot's own `night`);
    // { date, time, weather }: that moment's real sun and moon (date 'YYYY-MM-DD', time 'HH:MM' in Japan),
    // and/or that weather (a kind or an object), at once, no blending. undefined: filming over.
    film(spec) {
      if (spec === undefined) {
        s.filming = false;
        s.filmSpec = null;
        startBlend(true);
        return;
      }
      s.filming = true;
      s.filmSpec = spec ? { ...spec, at: spec.date || spec.time ? jstTime(spec.date || dateOf(worldTime()), spec.time || '12:00') : null } : null;
      s.shown = null;
      if (spec) {
        // (a shot without a weather gets fair weather, never whatever the live feed says: a shot renders the same every time)
        const w = !spec.weather ? weatherOf('clear') : typeof spec.weather === 'string' ? weatherOf(spec.weather) : normalise(spec.weather);
        s.from = s.to = s.w = w;
        s.blend = 1;
      }
      if (!spec) legacy();
    },
    // true while a recording uses a sky of its own (film(spec) with a spec); false for the legacy sky
    get filming() {
      return s.filming && !!s.filmSpec;
    },
    // The light show and fireworks only read in the dark: in the real sky by day (or at dusk) night falls for
    // `seconds`, then the real sky comes back. Fixed looks are left alone (night already, or the player's choice).
    showNight(seconds = 60) {
      if (s.mode !== 'real') return false;
      const sun = s.sun || sunPosition(api.now(), lat, lon);
      if (nightFromAltitude(sun.alt) >= 0.95 && !(s.showUntil > performance.now())) return false;
      s.showUntil = Math.max(s.showUntil || 0, performance.now() + seconds * 1000);
      return true;
    },
    // What a multiplayer room shares (multiplayer.js world: { serverTime, timeMode, weather }): its clock,
    // its time of day and its weather. now: true on joining (no fade).
    applyWorld(world, now = false) {
      if (!world) return;
      if (Number.isFinite(world.serverTime)) setWorldTimeOffset(world.serverTime - Date.now());
      if (MODE_ZH[world.timeMode]) {
        if (world.timeMode === 'real' && (s.mode !== 'real' || !s.clock.live)) setClock(worldTime(), 1, true);
        s.mode = world.timeMode;
        if (now) s.shown = null;
      }
      if (world.weather && typeof world.weather === 'object') {
        s.fed = true;
        s.feedWeather = normalise(world.weather);
        if (!s.override) startBlend(now);
      }
    },
    state() {
      return { mode: s.mode, now: api.now(), speed: s.clock.speed, live: s.clock.live, weather: s.w, feed: s.feedWeather, override: s.override, sun: s.sun, moon: s.moon, night: s.shown };
    },
    update,
    legacy,
    hud,
    precip,
    stars,
  };

  function startBlend(now = false) {
    const target = s.override || s.feedWeather;
    s.from = s.w;
    s.to = target;
    s.blend = now ? 1 : 0;
    if (now) s.w = target;
  }
  // between two weathers: numbers blend, the kind switches half-way, the map fades
  function mixWeather(a, b, k) {
    if (k >= 1 || !a) return b;
    const out = { ...(k < 0.5 ? a : b) };
    for (const key of ['cloud', 'low', 'mid', 'high', 'precip', 'rain', 'snow', 'wind', 'visibility']) out[key] = lerp(a[key], b[key], k);
    // wind direction: the short way round
    const d = ((b.windDir - a.windDir + 540) % 360) - 180;
    out.windDir = a.windDir + d * k;
    out.rainy = lerp(a.kind === 'rain' || a.kind === 'thunder' ? 1 : 0, b.kind === 'rain' || b.kind === 'thunder' ? 1 : 0, k);
    out.snowy = lerp(a.kind === 'snow' ? 1 : 0, b.kind === 'snow' ? 1 : 0, k);
    out.foggy = lerp(a.kind === 'fog' ? 1 : 0, b.kind === 'fog' ? 1 : 0, k);
    out.gridFrom = a.grid || null;
    out.gridTo = b.grid || null;
    out.gridK = k;
    return out;
  }

  // ---- the cloud map: low, mid, high cover from the weather's grid, as a small texture over the city
  let mapData = null, mapTex = null, mapN = 0, mapStamp = -1;
  function updateCloudMap(w) {
    const a = w.gridFrom === undefined ? w.grid : w.gridFrom, b = w.gridTo === undefined ? w.grid : w.gridTo, k = w.gridK ?? 1;
    const g = b || a;
    if (!g) {
      env.uCloudLayers.value.w = 0;
      return;
    }
    const stamp = Math.round(k * 50);
    if (g.n !== mapN) {
      mapN = g.n;
      mapData = new Uint8Array(g.n * g.n * 4);
      mapTex?.dispose();
      mapTex = new THREE.DataTexture(mapData, g.n, g.n);
      mapTex.magFilter = mapTex.minFilter = THREE.LinearFilter;
      mapTex.wrapS = mapTex.wrapT = THREE.ClampToEdgeWrapping;
      mapStamp = -1;
    }
    if (stamp !== mapStamp || mapTex !== env.uCloudMap.value) {
      mapStamp = stamp;
      for (let i = 0; i < g.n * g.n; i++) {
        // fading between two maps; fading in from (or out to) the uniform cover when one has none
        const v = (grid, key, fallback) => (grid && grid.n === g.n ? grid[key][i] / 100 : fallback);
        for (const [c, key] of [[0, 'low'], [1, 'mid'], [2, 'high']]) {
          const x = lerp(v(a, key, w[key]), v(b, key, w[key]), a && b ? k : 1);
          mapData[i * 4 + c] = Math.round(Math.max(0, Math.min(1, x)) * 255);
        }
        mapData[i * 4 + 3] = 255;
      }
      mapTex.needsUpdate = true;
      env.uCloudMap.value = mapTex;
      // where the grid lies: its corner points are the outermost samples, so the texture spans half a step more
      const [south, west, north, east] = g.span;
      const [x0, z0] = toXZ(north, west), [x1, z1] = toXZ(south, east);
      const sx = ((x1 - x0) * g.n) / (g.n - 1), sz = ((z1 - z0) * g.n) / (g.n - 1);
      env.uCloudBox.value.set((x0 + x1) / 2, (z0 + z1) / 2, 1 / sx, 1 / sz);
    }
    env.uCloudLayers.value.w = 1;
  }

  // ---- the uniforms back to the sky as it always was (film shots)
  function legacy() {
    env.uSkyMode.value = 0;
    env.uWeather.value.set(0, 0, 0, 0);
    env.uCloudShift.value.set(0, 0);
    env.uCloudLayers.value.set(0, 0, 0, 0);
    env.uCityGlow.value.set(0, 0, 0);
    env.uLights.value.set(0, 1, -1, 1);
    shopsByHour();
    env.uStarRot.value.identity();
    env.uMoon.value.set(0.009, 0, 1, 0);
    precip.visible = false;
    stars.mesh.visible = false;
  }

  const sunV = new THREE.Vector3(), moonV = new THREE.Vector3(), key = new THREE.Vector3(), tmp = new THREE.Vector3();
  const M = new THREE.Vector3(), E = new THREE.Vector3(1, 0, 0), P = new THREE.Vector3();
  // dt: seconds since the last frame; camera: for the rain. Returns the day-night value it set.
  function update(dt, camera) {
    // the weather fades towards its target
    if (s.blend < 1) {
      s.blend = s.filming ? 1 : Math.min(1, s.blend + dt / WEATHER_BLEND_S);
      s.w = mixWeather(s.from, s.to, s.blend);
    }
    const spec = s.filming ? s.filmSpec : null;
    // (a light show or fireworks in daylight: night for a while, then the real sky again; showNight)
    const showing = !s.filming && s.mode === 'real' && s.showUntil > performance.now();
    const realSky = s.filming ? spec && spec.at != null : s.mode === 'real' && !showing;
    const now = api.now();
    s.now = now;
    // ---- where the sun and moon are (recomputed when the sky clock has moved 5 s or more)
    if (Math.abs(now - s.lastAstro) > 5000 || !s.sun) {
      s.lastAstro = now;
      s.sun = sunPosition(now, lat, lon);
      s.moon = moonPosition(now, lat, lon);
    }
    const sun = s.sun, moon = s.moon;
    // ---- the day-night value
    let target;
    if (realSky) target = nightFromAltitude(sun.alt);
    else if (s.filming) target = env.uNight.value; // (a shot with weather only: its own night value, as set)
    else target = showing ? 1 : PRESET_T[s.mode];
    if (s.shown === null || s.filming) s.shown = target;
    else s.shown += Math.sign(target - s.shown) * Math.min(Math.abs(target - s.shown), dt / 1.6);
    const t = s.shown;
    setNight(t);
    env.uSkyMode.value = 1;

    // ---- sun, key light, moon
    if (realSky) {
      dirOf(sun.az, sun.alt, sunV);
      dirOf(moon.az, moon.alt, moonV);
      // the key light: the sun (held a few degrees up through sunset so the last light still rakes the
      // streets), then towards the moon if it is up, or the old night key
      dirOf(sun.az, Math.max(sun.alt, 4), key);
      const nightKey = moon.alt > 3 ? moonV : NIGHT_KEY;
      key.lerp(nightKey, smooth(0.8, 1, t)).normalize();
      env.uSunDir.value.copy(key);
      env.uSunTrue.value.copy(sunV);
      env.uMoonDir.value.copy(moonV);
      // the moon: drawn 1.8x its true size (0.26 degrees in radius) so it reads on screen; fades in from
      // below the horizon; a thin crescent is hard to see by day
      const up = smooth(-1, 1.5, moon.alt) * (1 - 0.75 * smooth(0.2, 0, t) * (1 - smooth(0.25, 0.6, moon.fraction)));
      env.uMoon.value.set(THREE.MathUtils.degToRad(moon.radius * 1.8), up, moon.fraction, 0);
      // moonlight: the night's key light, brighter for a full, high moon, weaker with no moon at all
      const moonlight = moon.alt > 0 ? 0.4 + 1.6 * moon.fraction * smooth(0, 30, moon.alt) : 0.4;
      env.uSunCol.value.multiplyScalar(lerp(1, moonlight, smooth(0.8, 1, t)));
      env.uZenith.value.add(tmp.set(0.024, 0.042, 0.085).multiplyScalar(moon.fraction * smooth(0, 25, moon.alt) * smooth(0.75, 1, t)));
      // a cooler sunrise than sunset
      if (sun.az < 180 && t > 0.02) {
        const k = smooth(0, 0.6, t) * (1 - smooth(0.85, 1, t));
        env.uSunCol.value.multiply(tmp.set(lerp(1, 0.9, k), lerp(1, 0.97, k), lerp(1, 1.1, k)));
        env.uFogCol.value.multiply(tmp.set(lerp(1, 0.88, k), lerp(1, 0.96, k), lerp(1, 1.08, k)));
      }
      // stars: the local sky turned to the stars' frame by sidereal time and latitude
      const lst = THREE.MathUtils.degToRad(((280.46061837 + 360.98564736629 * (now / 86400000 + 2440587.5 - 2451545) + lon) % 360 + 360) % 360);
      const phi = THREE.MathUtils.degToRad(lat), cl = Math.cos(lst), sl = Math.sin(lst);
      M.set(0, Math.cos(phi), Math.sin(phi)); // the equator on the meridian, to the south: -sin(phi) north + cos(phi) up
      P.set(0, Math.sin(phi), -Math.cos(phi)); // the celestial pole
      env.uStarRot.value.set(
        cl * M.x - sl * E.x, cl * M.y - sl * E.y, cl * M.z - sl * E.z,
        sl * M.x + cl * E.x, sl * M.y + cl * E.y, sl * M.z + cl * E.z,
        P.x, P.y, P.z,
      );
    } else {
      // the fixed looks: the sun where setNight puts it; at night a full moon where the night's key light is
      const below = smooth(0.8, 1, t);
      sunV.copy(env.uSunDir.value);
      tmp.copy(NIGHT_KEY).negate();
      sunV.lerp(tmp, below).normalize();
      env.uSunTrue.value.copy(sunV);
      env.uMoonDir.value.copy(NIGHT_KEY);
      env.uMoon.value.set(THREE.MathUtils.degToRad(0.47), below, 1, 0);
      env.uStarRot.value.identity();
    }

    // ---- lights by the clock in Japan (the fixed looks: everything on, as always)
    const h = jstParts(now).hours;
    if (realSky) {
      // offices empty from 22:00, mostly dark by 02:00, people up again from 05:00
      const late = h >= 22 ? (h - 22) / 4 : h < 2 ? (h + 2) / 4 : h < 5 ? 1 : h < 7 ? 1 - (h - 5) / 2 : 0;
      // Tokyo Tower and Skytree: lit from sunset to midnight; after that only a dim glow (aviation lights)
      const evening = h >= 12;
      const towers = evening ? smooth(1, -1.5, sun.alt) : 0.12 * smooth(1, -1.5, sun.alt);
      // the shops: the hour in Japan (each shop opens and shuts by it, shaders.js shopState; their pools of light
      // on the pavement are baked again as they do), and about how many are lit (for the far-off average)
      env.uLights.value.set(late, towers, h, shopsLit(h));
    } else env.uLights.value.set(0, 1, -1, 1); // (z -1: every shop open, as always)
    shopsByHour();

    // ---- weather
    const w = s.w;
    const c = w.cloud, rainy = w.rainy ?? (w.kind === 'rain' || w.kind === 'thunder' ? 1 : 0);
    const snowy = w.snowy ?? (w.kind === 'snow' ? 1 : 0), foggy = w.foggy ?? (w.kind === 'fog' ? 1 : 0);
    const o = Math.max(smooth(0.6, 1, c), rainy, snowy * 0.9, foggy * 0.7); // overcast: flat light
    const sunColBefore = tmp.copy(env.uSunCol.value);
    env.uSunCol.value.multiplyScalar(1 - 0.9 * o - 0.2 * smooth(0.3, 0.6, c) * (1 - o));
    {
      // the sky's light, greyed and lifted (the cloud scatters the sun's light everywhere)
      const sky = env.uSkyCol.value, lum = sky.x * 0.3 + sky.y * 0.59 + sky.z * 0.11;
      const lift = (sunColBefore.x + sunColBefore.y + sunColBefore.z) / 3;
      sky.lerp(new THREE.Vector3(lum * 1.02 + lift * 0.2, lum * 1.04 + lift * 0.2, lum * 1.08 + lift * 0.19), o * 0.85);
      env.uGndCol.value.lerp(new THREE.Vector3(lum * 0.72, lum * 0.72, lum * 0.73), o * 0.5);
    }
    // the sky's colour: grey by day, the city's orange-grey glow on the cloud at night
    const day = 1 - smooth(0.5, 0.95, t);
    const glow = new THREE.Vector3(0.2, 0.15, 0.125).multiplyScalar(0.45 + 0.55 * Math.max(c, foggy));
    env.uCityGlow.value.copy(glow);
    const greyZ = new THREE.Vector3(0.55, 0.58, 0.62).multiplyScalar(lerp(0.25, 1, day) * (1 - 0.25 * rainy));
    const greyF = new THREE.Vector3(0.66, 0.68, 0.7).multiplyScalar(lerp(0.25, 1, day) * (1 - 0.2 * rainy));
    greyZ.lerp(glow.clone().multiplyScalar(0.75), 1 - day);
    greyF.lerp(glow.clone().multiplyScalar(1.05), 1 - day);
    env.uZenith.value.lerp(greyZ, o);
    env.uFogCol.value.lerp(greyF, Math.max(o, foggy));
    // haze from the visibility (the fog formula in applyFog: about 90% at 1.6 / density)
    const fogDensity = Math.min(0.0035, 1.55 / Math.max(300, w.visibility));
    env.uFogDensity.value = Math.max(env.uFogDensity.value, fogDensity, rainy * 0.00042, snowy * 0.0006);
    env.uWeather.value.set(c, rainy, o, snowy * 0.85);
    env.uCloudLayers.value.set(w.low, w.mid, w.high, 0);
    updateCloudMap(w);
    // clouds drift with the wind (the wind aloft about 2.5x the reported 10 m wind; 700 m a sky unit)
    const toward = THREE.MathUtils.degToRad(w.windDir + 180), speed = Math.max(1, w.wind) * 2.5 / 700;
    const sh = env.uCloudShift.value;
    if (spec) sh.set(0, 0).addScaledVector(new THREE.Vector2(Math.sin(toward), -Math.cos(toward)), speed * env.uTime.value);
    else sh.x = (sh.x + Math.sin(toward) * speed * dt) % 1600, sh.y = (sh.y - Math.cos(toward) * speed * dt) % 1600;

    // lightning, in a thunderstorm: two or three quick flashes now and then
    if (w.kind === 'thunder') {
      const clock = env.uTime.value;
      if (clock > s.nextFlash || clock < s.nextFlash - 40) {
        s.flashAt = clock;
        s.nextFlash = clock + 6 + 14 * (Math.abs(Math.sin(clock * 91.7)) % 1);
      }
      const a = clock - (s.flashAt ?? -99);
      const f = a < 0 ? 0 : a < 0.08 ? 1 : a < 0.16 ? 0.15 : a < 0.26 ? 0.8 : a < 0.6 ? 0.8 * Math.exp(-(a - 0.26) * 12) : 0;
      if (f > 0) {
        tmp.set(0.55, 0.58, 0.75).multiplyScalar(f);
        env.uSkyCol.value.add(tmp);
        env.uZenith.value.addScaledVector(tmp, 0.8);
        env.uFogCol.value.addScaledVector(tmp, 0.6);
        env.uCityGlow.value.addScaledVector(tmp, 1.2);
      }
    }

    // rain and snow near the camera
    const amount = Math.max(rainy * Math.min(1, 0.25 + w.precip / 5), snowy * Math.min(1, 0.35 + w.precip / 3));
    precip.visible = amount > 0.01;
    if (precip.visible && camera) {
      const u = precip.material.uniforms;
      u.uCam.value.copy(camera.position);
      u.uKind.value = snowy > rainy ? 1 : 0;
      u.uAmount.value = amount;
      u.uWind.value.set(Math.sin(toward), -Math.cos(toward)).multiplyScalar(Math.min(w.wind, 12) * 0.8);
      precip.geometry.instanceCount = Math.round(MAX_DROPS * (u.uKind.value ? 0.6 : 1) * Math.min(1, amount));
    }
    // the stars and planets for this moment (the fixed looks: those of the clock's time, by their own darkness)
    stars.update({ now, lat, lon, sunAlt: realSky ? sun.alt : null, night: t, camY: camera ? camera.position.y : 0 });
    return t;
  }

  // the HUD line: 東京 21:34 · 小雨 12°C
  function hud() {
    const now = api.now(), p = jstParts(now);
    const today = dateOf(worldTime()) === dateOf(now);
    let text = `${tr('tokyo')} ${today ? '' : `${p.mo}/${p.d} `}${pad(p.h)}:${pad(p.mi)}`;
    if (s.mode !== 'real') text = `${tr('tokyo')} · ${tr(`time.${s.mode}`)}${tr('time.fixed')}`;
    else if (s.showUntil > performance.now()) text += ` · ${tr('sky.show')}`;
    else if (s.clock.speed !== 1) text += s.clock.speed === 0 ? ` · ${tr('sky.stopped')}` : ` · ×${s.clock.speed}`;
    else if (!s.clock.live) text += ` · ${tr('sky.adjusted')}`;
    const w = s.to || s.w; // (what the weather is becoming: the HUD does not wait for the fade)
    text += ` · ${weatherWord(labelOf(w))}`;
    if (w.temp != null && !s.override) text += ` ${Math.round(w.temp)}°C`;
    return text;
  }

  legacy();
  startBlend(true);
  return api;
}

// URL parameters -> the settings above
export function applyUrl(sky, search = location.search) {
  const q = new URLSearchParams(search);
  const time = q.get('time'), date = q.get('date'), speed = q.get('speed'), weather = q.get('weather');
  if (date) sky.setDate(date);
  if (time) sky.setTime(time);
  if (date && (!time || time === 'real')) sky.setSpeed(1); // a date alone: that day, running
  if (speed != null && speed !== '') sky.setSpeed(Number(speed));
  if (weather && (LOOKS[weather] || weather === 'real')) sky.setWeather(weather === 'real' ? null : weather);
  return { weatherSource: q.get('weatherSource'), forced: !!(weather && LOOKS[weather]), time: !!(time || date), speed: speed != null && speed !== '' };
}
