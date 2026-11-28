// Tokyo's weather: what it is (one small object, the same for every visitor), where it comes from, and the
// named looks a settings page or a URL can force.
//
// THE WEATHER OBJECT (what a server hands out, what tools/weather-fetch.mjs writes, what the scene reads):
//   { v: 1,
//     time: ms UTC the observation is for,   fetched: ms UTC it was fetched,   source: 'open-meteo' | 'override' | 'fallback'
//     code: WMO weather code (0 clear .. 99 thunderstorm with hail),   kind: 'clear'|'cloudy'|'overcast'|'rain'|'fog'|'snow'|'thunder'
//     cloud: 0..1 total cloud cover,  low, mid, high: 0..1 by layer
//     precip: mm/h,  rain: mm/h,  snow: cm/h,  wind: m/s at 10 m,  windDir: degrees it blows FROM,
//     temp: °C,  visibility: m,  isDay: 0|1,
//     grid: optional { n: 9, span: [south, west, north, east] degrees, low: [n*n, 0..100 north row first, west to east],
//                      mid: [...], high: [...] }  — cloud cover around Tokyo, shaping the cloud layer }
// Only `kind` and `cloud` are required; everything else falls back to the kind's defaults (LOOKS below).
//
// WHERE IT COMES FROM (createWeatherFeed): online, the room server hands it out (multiplayer). Otherwise the
// site's own copy — default '/weather.json', refreshed by the site's server every 30-60 minutes or shipped
// with a deploy (tools/weather-fetch.mjs) — read every 20 minutes, trusted for 3 hours. Only without a fresh
// copy does the browser ask Open-Meteo itself: one call (no grid), at most once an hour, remembered in
// localStorage; one retry, then fair weather until the next interval. It carries the district's fixed
// coordinates only.

export const WEATHER_ATTRIBUTION = { text: 'Weather data by Open-Meteo.com', href: 'https://open-meteo.com/', licence: 'CC BY 4.0' };
export const OPEN_METEO = 'https://api.open-meteo.com/v1/forecast';
const CURRENT = 'temperature_2m,weather_code,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,precipitation,rain,snowfall,wind_speed_10m,wind_direction_10m,visibility,is_day';
export const GRID_SPAN_DEG = [0.54, 0.665]; // half-size of the grid box: about 60 km north-south and east-west at 35.7 N

// What each named weather looks like when nothing more is known (and what ?weather= forces).
export const LOOKS = {
  clear: { code: 1, cloud: 0.28, low: 0.25, mid: 0.05, high: 0.15, precip: 0, visibility: 30000, wind: 3 },
  cloudy: { code: 2, cloud: 0.62, low: 0.55, mid: 0.3, high: 0.3, precip: 0, visibility: 20000, wind: 4 },
  overcast: { code: 3, cloud: 1, low: 1, mid: 0.6, high: 0.2, precip: 0, visibility: 12000, wind: 4 },
  rain: { code: 63, cloud: 1, low: 1, mid: 0.9, high: 0.3, precip: 3, rain: 3, visibility: 5000, wind: 5 },
  fog: { code: 45, cloud: 0.9, low: 0.9, mid: 0.2, high: 0.1, precip: 0, visibility: 600, wind: 1 },
  snow: { code: 73, cloud: 1, low: 1, mid: 0.8, high: 0.2, precip: 1.5, snow: 1.2, visibility: 2500, wind: 2 },
  thunder: { code: 95, cloud: 1, low: 1, mid: 1, high: 0.6, precip: 8, rain: 8, visibility: 4000, wind: 9 },
};
// Chinese for the HUD
export const KIND_ZH = { clear: '晴', cloudy: '多云', overcast: '阴', rain: '雨', fog: '雾', snow: '雪', thunder: '雷雨' };

// WMO code -> kind (Open-Meteo documents the codes: 0 clear, 1-3 partly cloudy to overcast, 45/48 fog,
// 51-67 drizzle and rain, 71-77 snow, 80-82 showers, 85-86 snow showers, 95-99 thunderstorm)
export function kindOf(code, cloud = 0) {
  if (code >= 95) return 'thunder';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if (code === 45 || code === 48) return 'fog';
  if (code === 3 || cloud > 0.85) return 'overcast';
  if (code === 2 || cloud > 0.5) return 'cloudy';
  return 'clear';
}
// a finer word for the HUD: 小雨 / 雨 / 大雨 and so on
export function labelOf(w) {
  if (w.kind === 'rain') return w.precip < 1 ? '小雨' : w.precip < 6 ? '雨' : '大雨';
  if (w.kind === 'snow') return w.precip < 1 ? '小雪' : '雪';
  if (w.kind === 'clear' && w.cloud < 0.15) return '晴';
  return KIND_ZH[w.kind] || '晴';
}

// Fill in an object (from a server, a file or an override) to the full form above.
export function normalise(input = {}) {
  const kind = LOOKS[input.kind] ? input.kind : kindOf(input.code ?? 1, input.cloud ?? 0.3);
  const base = LOOKS[kind];
  const num = (v, d) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : d);
  const w = {
    v: 1, kind, source: input.source || 'fallback',
    time: num(input.time, Date.now()), fetched: num(input.fetched, Date.now()),
    code: num(input.code, base.code), cloud: num(input.cloud, base.cloud),
    low: num(input.low, base.low), mid: num(input.mid, base.mid), high: num(input.high, base.high),
    precip: num(input.precip, base.precip), rain: num(input.rain, base.rain || 0), snow: num(input.snow, base.snow || 0),
    wind: num(input.wind, base.wind), windDir: num(input.windDir, 200), temp: input.temp == null ? null : num(input.temp, null),
    visibility: num(input.visibility, base.visibility), isDay: num(input.isDay, 1),
  };
  for (const k of ['cloud', 'low', 'mid', 'high']) w[k] = Math.max(0, Math.min(1, w[k]));
  if (input.grid && Array.isArray(input.grid.low) && input.grid.n > 1 && input.grid.low.length === input.grid.n ** 2) w.grid = input.grid;
  return w;
}
// The weather a URL or a settings page names: 'clear' | 'cloudy' | 'overcast' | 'rain' | 'fog' | 'snow' | 'thunder'
export function weatherOf(kind) {
  return LOOKS[kind] ? normalise({ kind, ...LOOKS[kind], source: 'override', temp: null }) : null;
}

// ---- Open-Meteo: its answer for one place -> the object above (and the cloud grid, if asked)
export function fromOpenMeteo(current, gridAnswers, gridMeta) {
  const c = current.current || current;
  const pct = (v) => (Number.isFinite(v) ? v / 100 : undefined);
  const w = normalise({
    source: 'open-meteo', time: Date.parse(c.time + '+09:00') || Date.now(), fetched: Date.now(),
    code: c.weather_code, cloud: pct(c.cloud_cover), low: pct(c.cloud_cover_low), mid: pct(c.cloud_cover_mid), high: pct(c.cloud_cover_high),
    precip: c.precipitation, rain: c.rain, snow: c.snowfall, wind: Number.isFinite(c.wind_speed_10m) ? c.wind_speed_10m / 3.6 : undefined,
    windDir: c.wind_direction_10m, temp: c.temperature_2m, visibility: c.visibility, isDay: c.is_day,
  });
  if (gridAnswers && gridMeta) {
    const list = Array.isArray(gridAnswers) ? gridAnswers : [gridAnswers];
    const take = (key) => list.map((a) => Math.round(a.current?.[key] ?? 0));
    w.grid = { ...gridMeta, low: take('cloud_cover_low'), mid: take('cloud_cover_mid'), high: take('cloud_cover_high') };
  }
  return w;
}
// The request URLs: the place itself (cost 1 call) and an n x n grid of cloud cover around it (n*n calls
// in Open-Meteo's accounting). Points north row first, west to east.
export function openMeteoUrls(lat, lon, n = 0) {
  const one = `${OPEN_METEO}?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&current=${CURRENT}&wind_speed_unit=kmh&timezone=Asia%2FTokyo`;
  if (n < 2) return { one };
  const lats = [], lons = [];
  const [dl, dg] = GRID_SPAN_DEG;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      lats.push((lat + dl - (2 * dl * i) / (n - 1)).toFixed(3));
      lons.push((lon - dg + (2 * dg * j) / (n - 1)).toFixed(3));
    }
  const grid = `${OPEN_METEO}?latitude=${lats.join(',')}&longitude=${lons.join(',')}&current=cloud_cover_low,cloud_cover_mid,cloud_cover_high&timezone=Asia%2FTokyo`;
  return { one, grid, gridMeta: { n, span: [lat - dl, lon - dg, lat + dl, lon + dg] } };
}

// ---- the browser side
export const WEATHER_SOURCE_DEFAULT = '/weather.json';
const SOURCE_EVERY_MS = 20 * 60000;  // how often the site's own copy is read again (it changes every 30-60 min)
export const STALE_MS = 3 * 3600000; // a site copy older than this is not trusted (a static file shipped with a deploy)
const MIN_DIRECT_MS = 60 * 60000;    // the upstream API, directly: never more often than this per browser
const CACHE_KEY = 'tokyo-weather-v2';
const store = {
  get() { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch { return null; } },
  set(v) { try { localStorage.setItem(CACHE_KEY, JSON.stringify(v)); } catch { /* private mode: keep it in memory only */ } },
};
let memo = null; // (when localStorage is unavailable)
const getJSON = async (url, ms = 8000) => {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
  try {
    // no cookies, no referrer: the request says nothing about the visitor beyond what any request does
    const res = await fetch(url, { signal: ctl.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
};

// Keeps the current weather up to date, rarely. onWeather(w) is called with each new object.
// options: { source: URL of the site's copy (null: none), lat, lon: the place (the district's fixed
//            coordinates), direct: false to never call the upstream API from the browser }
// Order: the site's copy if it is there and under STALE_MS old (it may carry the cloud-cover grid); else
// Open-Meteo directly, ONE call (current conditions only, no grid) at most once in MIN_DIRECT_MS per browser,
// remembered in localStorage; one retry, then fair weather until the next interval. Between those, nothing.
export function createWeatherFeed(onWeather, { source = WEATHER_SOURCE_DEFAULT, lat, lon, direct = true } = {}) {
  let timer = 0, stopped = false;
  async function fromSite() {
    if (!source) return null;
    try {
      const w = normalise({ ...(await getJSON(source)), source: 'site' });
      return Date.now() - Math.max(w.fetched || 0, w.time || 0) < STALE_MS ? w : null;
    } catch {
      return null; // no copy (or not JSON): single-player use
    }
  }
  async function fromUpstream() {
    const cached = store.get() || memo;
    if (cached && Date.now() - cached.at < MIN_DIRECT_MS) return cached.w ? normalise(cached.w) : null; // (null: the last try failed; wait)
    const { one } = openMeteoUrls(lat, lon, 0);
    let w = null;
    for (let attempt = 0; attempt < 2 && !w; attempt++) {
      try {
        w = fromOpenMeteo(await getJSON(one));
      } catch {
        if (attempt === 0) await new Promise((r) => setTimeout(r, 4000)); // one retry, then nothing until the next interval
      }
    }
    memo = { at: Date.now(), w };
    store.set(memo);
    return w;
  }
  async function tick() {
    let w = await fromSite();
    if (!w && direct && Number.isFinite(lat) && Number.isFinite(lon)) w = await fromUpstream();
    if (w && !stopped) onWeather(w);
    if (!stopped) timer = setTimeout(tick, SOURCE_EVERY_MS);
  }
  tick();
  return { stop() { stopped = true; clearTimeout(timer); }, refresh: tick };
}
