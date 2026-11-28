// Fetches Tokyo's current weather once and writes the weather object (src/weather.js) as JSON, for the site
// to serve so that browsers never call the upstream API themselves. Run it on a timer on the server,
// every 30-60 minutes (the upstream model data change hourly at most):
//
//   node tools/weather-fetch.mjs [--out public/weather.json] [--lat 35.681] [--lon 139.767] [--grid 9]
//
// Upstream: Open-Meteo (https://open-meteo.com/, no key; data CC BY 4.0, "Weather data by Open-Meteo.com"
// must be shown with a link; the free API is for non-commercial use: < 10,000 calls a day, 5,000 an hour,
// 600 a minute). One run costs 1 call for the conditions + grid*grid for the cloud-cover map (9: 81).
// Every 30 min with --grid 9: 48 x 82 = 3,936 calls a day. --grid 0: no map, 48 a day.
// Exit code 1 (and the old file kept) if the fetch fails.
// Stop-gap without a server: run it right before each deploy so the build ships public/weather.json; browsers
// trust a copy for 3 hours (weather.js STALE_MS), then fall back to one direct call an hour each.
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { openMeteoUrls, fromOpenMeteo, labelOf } from '../src/weather.js';

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: 'public/weather.json' },
    lat: { type: 'string', default: '35.681' },   // Tokyo Station: the middle of the five districts
    lon: { type: 'string', default: '139.767' },
    grid: { type: 'string', default: '9' },
  },
});
const lat = Number(values.lat), lon = Number(values.lon), n = Number(values.grid);
const urls = openMeteoUrls(lat, lon, n);
const get = async (url) => {
  const res = await fetch(url, { headers: { 'user-agent': 'tokyo-roam-weather/1' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${res.status} ${await res.text().catch(() => '')}`.slice(0, 300));
  return res.json();
};
try {
  const one = await get(urls.one);
  const grid = urls.grid ? await get(urls.grid) : null;
  const w = fromOpenMeteo(one, grid, urls.gridMeta);
  await mkdir(dirname(values.out), { recursive: true });
  const tmp = `${values.out}.tmp`;
  await writeFile(tmp, JSON.stringify(w));
  await rename(tmp, values.out); // (readers never see half a file)
  console.log(`${values.out}: ${labelOf(w)} ${w.temp}°C, cloud ${(w.cloud * 100).toFixed(0)}% (low ${(w.low * 100).toFixed(0)} mid ${(w.mid * 100).toFixed(0)} high ${(w.high * 100).toFixed(0)}), ${w.precip} mm/h, wind ${w.wind.toFixed(1)} m/s from ${w.windDir}°, visibility ${w.visibility} m${w.grid ? `, ${n}x${n} cloud map` : ''}`);
} catch (err) {
  console.error('weather fetch failed:', err.message);
  process.exit(1);
}
