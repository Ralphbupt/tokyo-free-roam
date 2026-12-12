// Fireworks festivals (花火大会) in the live world: every evening, at real places around Tokyo, on a schedule
// that is a pure function of the world's clock (Japan time). Every visitor, and every multiplayer client,
// works out the same shells at the same instants by itself: nothing is sent and nothing is remembered.
//
//   festivalAt(ms, area, { demo })         what is on at that instant (Unix ms) as seen from a district
//   nearestFestival(area, ms)              the festival to go and watch from a district: where, and when
//   festivalStatus(area, ms, opts)         that festival's HUD line, and whether it is worth going to now
//   new FestivalRunner({...})              draws them in the game (a window of shells around now), with sound
//
// The evening (JST): a main festival at 20:00 for 20 minutes at every site, each with its own programme, and
// five-minute "ゲリラ花火" on the hour from dusk (the first full hour at least 30 minutes after the real sunset,
// setDusk) to 23:00 at two rotating festivals. A
// programme is built from seeded chapters (opening salvo, starmines, single big shells 尺玉 with pauses,
// pattern shells, 千輪, a crescendo and a gold kamuro finale 金冠), a different one every day. Outside the
// evening the real city is quiet (only a countdown to the next evening), unless the visitor chose the 夜晚
// preset (not real time): then a continuous ten-minute demo programme runs, keyed to the clock. In rain or
// thunder the festivals are called off (因雨中止); fog and overcast skies do not stop them.
//
// (names: keys into STRINGS below.) Positions: lat/lon, put into a district's metres with its own projection (city.meta: x = (lon - lon0) mx,
// z = (lat0 - lat) mz), so a show is in the same real place seen from every district within REACH of it.

import { flightTime, hashu, planFireworks, instanceCount } from './fireworks.js';

export const REACH = 12000; // a show is drawn from districts whose centre is within this (m)
const HOUR = 3600, DAY_MS = 86400000, JST = 9 * 3600000;

// the districts' centres (tools/area.mjs), for working out what is near a district without loading it
export const CENTRES = {
  shibuya: [35.666, 139.701],
  shinjuku: [35.691, 139.701],
  tower: [35.6605, 139.7405],
  marunouchi: [35.6795, 139.764],
  asakusa: [35.711, 139.803],
};
const MX = 90389, MZ = 110574; // metres a degree of longitude / latitude here (as the city files have it)
const metres = (from, to) => [(to[1] - from[1]) * MX, (from[0] - to[0]) * MZ]; // east, south

// The festivals. Barges / mortars in lat/lon (each checked against the city data: on water or open ground,
// not inside a building); face: the way their ring shells face (east, south), towards the main audience.
// style: the programme's character.
export const FESTIVALS = [
  {
    key: 'sumida', en: 'Sumidagawa Fireworks', name: '隅田川花火大会', style: 'sumida', face: [-0.77, -0.64],
    // 第一会场 between Sakurabashi and Kototoi-bashi; 第二会场 between Komagata-bashi and Umaya-bashi
    sites: [{ name: 'site1', at: [35.7135, 139.803] }, { name: 'site2', at: [35.705, 139.7958] }],
    watch: { name: 'sumidaPark', at: [35.7125, 139.8005] },
  },
  {
    key: 'bay', en: 'Tokyo Bay Fireworks', name: '东京湾花火大会', style: 'bay', face: [-0.8, -0.6],
    // barges off Harumi and off the Odaiba seaside
    sites: [{ name: 'harumi', at: [35.64, 139.77] }, { name: 'odaiba', at: [35.6345, 139.77] }],
    watch: { name: 'takeshiba', at: [35.6535, 139.7625] },
  },
  {
    key: 'jingu', en: 'Jingu Gaien Fireworks', name: '神宫外苑花火大会', style: 'jingu', face: [-0.7, 0.7],
    // the Jingu Gaien softball grounds
    sites: [{ name: 'gaien', at: [35.6745, 139.7175] }],
    watch: { name: 'jinguGaien', at: [35.6765, 139.716] },
  },
  {
    key: 'arakawa', en: 'Adachi Fireworks', name: '足立花火大会', style: 'distant', face: [0, 1],
    sites: [{ name: 'arakawaBank', at: [35.7589, 139.799] }],
  },
  {
    key: 'edogawa', en: 'Edogawa Fireworks', name: '江户川区花火大会', style: 'distant', face: [-1, 0],
    sites: [{ name: 'edogawaBank', at: [35.705, 139.9155] }],
  },
  {
    key: 'tamagawa', en: 'Tamagawa Fireworks', name: '多摩川花火大会', style: 'distant', face: [0.7, -0.7],
    sites: [{ name: 'futako', at: [35.6083, 139.6273] }],
  },
];

// ---------------------------------------------------------------- the clock
// The world's clock: Unix milliseconds. The real clock by default; main.js plugs in the sky's clock
// (sky.js: worldTime() plus the time-lapse, scrubbing, ?time= and ?date=), so the festivals follow whatever
// time the sky shows, and a server's clock later.
let clock = () => Date.now();
export function setFestivalClock(fn) {
  clock = fn;
}
export const festivalNow = () => clock();
// Japan time: { day: days since 1970 (JST date), sec: seconds since JST midnight }
export function jst(ms) {
  const t = ms + JST;
  return { day: Math.floor(t / DAY_MS), sec: (t - Math.floor(t / DAY_MS) * DAY_MS) / 1000 };
}
const msOf = (day, sec) => day * DAY_MS - JST + sec * 1000;

// ---------------------------------------------------------------- the schedule
// When the evening's shows start (seconds after JST midnight). DUSK: the first, 19:00 for now (the time module
// can tie it to sunset with setDusk(fn(day) -> seconds)).
let dusk = () => 19 * HOUR;
export function setDusk(fn) {
  dusk = fn;
  daily.clear();
}
const MAIN = { at: 20 * HOUR, length: 1200 };
const GUERRILLA_LENGTH = 300;
const EVENING_END = 23 * HOUR + 40 * 60;
const DEMO_LENGTH = 600;

// The shows of one JST day: [{ id, fest (index into FESTIVALS), kind, start (ms), length (s), seed }]
const daily = new Map();
// the first hour on the hour at least 30 minutes after sunset: sunsetMs (ms UTC) -> seconds after JST midnight
export const duskAfterSunset = (sunsetMs) => {
  if (!sunsetMs) return 19 * HOUR;
  return Math.ceil((jst(sunsetMs).sec + 1800) / HOUR) * HOUR;
};
export function showsOfDay(day) {
  if (daily.has(day)) return daily.get(day);
  const shows = [];
  FESTIVALS.forEach((f, i) => shows.push({ id: `${day}:main:${f.key}`, fest: i, kind: 'main', start: msOf(day, MAIN.at), length: MAIN.length, seed: hashu(day * 131 + i * 7 + 1) }));
  const first = Math.ceil(dusk(day) / HOUR) * HOUR;
  for (let h = first; h <= 23 * HOUR; h += HOUR) {
    if (h === MAIN.at) continue;
    const hour = h / HOUR, n = FESTIVALS.length;
    // two festivals each hour, rotating with the day: one of the three near the city's middle, one other
    const near = [0, 1, 2][(day + hour) % 3], other = (near + 1 + ((day * 7 + hour) % (n - 1))) % n;
    for (const i of [near, other]) shows.push({ id: `${day}:g${hour}:${FESTIVALS[i].key}`, fest: i, kind: 'guerrilla', start: msOf(day, h), length: GUERRILLA_LENGTH, seed: hashu(day * 977 + hour * 31 + i) });
  }
  daily.set(day, shows);
  if (daily.size > 4) daily.delete(daily.keys().next().value);
  return shows;
}
// The demo programme's shows around ms: ten-minute cycles on the real clock, at every festival
function demoShows(ms) {
  const cycle = Math.floor(ms / (DEMO_LENGTH * 1000));
  const out = [];
  for (const c of [cycle - 1, cycle]) FESTIVALS.forEach((f, i) => out.push({ id: `demo:${c}:${f.key}`, fest: i, kind: 'demo', start: c * DEMO_LENGTH * 1000, length: DEMO_LENGTH - 20, seed: hashu(c * 53 + i * 11 + 5) }));
  return out;
}
export const inEvening = (ms) => {
  const { day, sec } = jst(ms);
  return sec >= dusk(day) - 30 * 60 && sec < EVENING_END;
};

// What is on at ms, from district `area`. demo: the visitor chose the 夜晚 preset (not real time): outside the
// evening the demo programme runs then. Returns { mode: 'evening' | 'demo' | 'quiet', shows: [show (with
// .festival, .distance (m from the district's centre))] alight now or within a minute, next: { show, festival,
// in (s) } or null (the next evening's first show) }.
export function festivalAt(ms, area, { demo = false } = {}) {
  const centre = CENTRES[area] || CENTRES.shibuya;
  const near = (s) => {
    const f = FESTIVALS[s.fest];
    const d = Math.min(...f.sites.map((site) => Math.hypot(...metres(centre, site.at))));
    return d <= REACH ? { ...s, festival: f, distance: d } : null;
  };
  const evening = inEvening(ms);
  const mode = evening ? 'evening' : demo ? 'demo' : 'quiet';
  const { day } = jst(ms);
  const pool = mode === 'demo' ? demoShows(ms) : [...showsOfDay(day), ...showsOfDay(day + 1)];
  const shows = [], upcoming = [];
  for (const s of pool) {
    const n = near(s);
    if (!n) continue;
    const t = (ms - s.start) / 1000;
    if (t > -60 && t < s.length + 15) shows.push(n);
    if (t < 0) upcoming.push(n);
  }
  upcoming.sort((a, b) => a.start - b.start || a.distance - b.distance);
  const next = upcoming[0] ? { show: upcoming[0], festival: upcoming[0].festival, in: (upcoming[0].start - ms) / 1000 } : null;
  return { mode, shows, next };
}

// The festival to go and see from `area` at ms: the nearest one on now, else the next to start (nearest of
// those starting first). { festival, show, live: bool, in: seconds to its start (0 when on), distance (m),
// watch: { name, at: [lat, lon] } a good place to see it from }. For the start screen / pause menu.
export function nearestFestival(area, ms = clock(), { demo = false } = {}) {
  const { shows, next } = festivalAt(ms, area, { demo });
  const live = shows.filter((s) => ms >= s.start && ms < s.start + s.length * 1000).sort((a, b) => a.distance - b.distance)[0];
  const pick = live || next?.show;
  if (!pick) return null;
  const f = pick.festival;
  return { festival: f, show: pick, live: !!live, in: live ? 0 : (pick.start - ms) / 1000, distance: pick.distance, watch: f.watch || { name: f.sites[0].name, at: f.sites[0].at } };
}

// The words, in one place (zh, ja, en) so they can move to a shared strings table (i18n.js) later
export const STRINGS = {
  zh: {
    sumida: '隅田川花火大会', bay: '东京湾花火大会', jingu: '神宫外苑花火大会', arakawa: '足立花火大会', edogawa: '江户川区花火大会', tamagawa: '多摩川花火大会',
    site1: '第一会场', site2: '第二会场', harumi: '晴海冲', odaiba: '台场冲', gaien: '外苑软式球场', arakawaBank: '荒川河川敷', edogawaBank: '江户川河川敷', futako: '二子玉川',
    sumidaPark: '隅田公园', takeshiba: '竹芝码头', jinguGaien: '神宫外苑', viewing: '观赏点',
    guerrilla: '（游击）', demo: '（演示）', live: '正在进行', starts: '{0} 开始', tomorrow: '明天 {0}', mins: '还有 {0} 分钟', hours: '还有 {0} 小时 {1} 分钟', rain: '因雨中止',
  },
  ja: {
    sumida: '隅田川花火大会', bay: '東京湾花火大会', jingu: '神宮外苑花火大会', arakawa: '足立の花火', edogawa: '江戸川区花火大会', tamagawa: '多摩川花火大会',
    site1: '第一会場', site2: '第二会場', harumi: '晴海沖', odaiba: '台場沖', gaien: '外苑軟式球場', arakawaBank: '荒川河川敷', edogawaBank: '江戸川河川敷', futako: '二子玉川',
    sumidaPark: '隅田公園', takeshiba: '竹芝桟橋', jinguGaien: '神宮外苑', viewing: '観覧スポット',
    guerrilla: '（ゲリラ）', demo: '（デモ）', live: '開催中', starts: '{0} 開始', tomorrow: '明日 {0}', mins: 'あと {0} 分', hours: 'あと {0} 時間 {1} 分', rain: '雨天中止',
  },
  en: {
    sumida: 'Sumidagawa Fireworks', bay: 'Tokyo Bay Fireworks', jingu: 'Jingu Gaien Fireworks', arakawa: 'Adachi Fireworks', edogawa: 'Edogawa Fireworks', tamagawa: 'Tamagawa Fireworks',
    site1: 'site 1', site2: 'site 2', harumi: 'off Harumi', odaiba: 'off Odaiba', gaien: 'Gaien grounds', arakawaBank: 'Arakawa bank', edogawaBank: 'Edogawa bank', futako: 'Futako-Tamagawa',
    sumidaPark: 'Sumida Park', takeshiba: 'Takeshiba Pier', jinguGaien: 'Jingu Gaien', viewing: 'viewing spot',
    guerrilla: ' (pop-up)', demo: ' (demo)', live: 'on now', starts: 'starts {0}', tomorrow: 'tomorrow {0}', mins: 'in {0} min', hours: 'in {0} h {1} min', rain: 'called off: rain',
  },
};
export const say = (lang, key, ...a) => (STRINGS[lang]?.[key] ?? STRINGS.zh[key] ?? key).replace(/\{(\d)\}/g, (_, i) => a[i]);

// The festival as seen from `area` at ms, from one nearestFestival(): { n (nearestFestival()'s, or null),
// line: the HUD's line 「隅田川花火大会 · 正在进行」 / 「隅田川花火大会 20:00 开始 · 还有 12 分钟」 /
// 「隅田川花火大会 · 因雨中止」 ('' for none), go: worth going to now (on, or starting within half an hour, and
// not called off by rain; the demo programme never is) }. opts: { demo, rain, lang }
export function festivalStatus(area, ms = clock(), { demo = false, rain = false, lang = 'zh' } = {}) {
  const n = nearestFestival(area, ms, { demo });
  if (!n) return { n: null, line: '', go: false };
  const go = (n.live || n.in < 1800) && !(rain && n.show.kind !== 'demo');
  const base = say(lang, n.festival.key);
  const name = n.show.kind === 'guerrilla' ? base + say(lang, 'guerrilla') : n.show.kind === 'demo' ? base + say(lang, 'demo') : base;
  const { sec, day } = jst(n.show.start);
  // (rain calls off what is on and what starts within the hour; tomorrow's is still announced)
  if (rain && n.show.kind !== 'demo' && (n.live || n.in < 3600)) return { n, line: `${name} · ${say(lang, 'rain')}`, go };
  if (n.live) return { n, line: `${name} · ${say(lang, 'live')}`, go };
  const hh = String(Math.floor(sec / 3600)).padStart(2, '0'), mm = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  const at = day > jst(ms).day ? say(lang, 'tomorrow', `${hh}:${mm}`) : `${hh}:${mm}`;
  const mins = Math.ceil(n.in / 60);
  return { n, line: `${name} ${say(lang, 'starts', at)} · ${mins < 60 ? say(lang, 'mins', mins) : say(lang, 'hours', Math.floor(mins / 60), mins % 60)}`, go };
}
// Just the HUD's line (festivalStatus)
export function festivalLine(area, ms = clock(), opts = {}) {
  return festivalStatus(area, ms, opts).line;
}

// ---------------------------------------------------------------- programmes
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let n = Math.imul(s ^ (s >>> 15), s | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}
// Each festival's character: how big and high its shells are, how dense, which chapters it likes, its colours
const STYLES = {
  // Sumida: dense starmines low over the river, mid-sized shells (the river is narrow and the city close)
  sumida: { size: 0.85, high: 0.85, pace: 1.25, chapters: { starmine: 5, shakudama: 1, pattern: 2, senrin: 2, kamuro: 1 }, accents: ['red', 'green', 'vermilion', 'purple', 'lemon', 'blue', 'red', 'green'], palette: ['champagne', 'gold', 'red', 'green', 'white', 'vermilion'] },
  // the bay: fewer, larger, higher shells and big kamuro
  bay: { size: 1.35, high: 1.2, pace: 0.6, chapters: { starmine: 1, shakudama: 4, pattern: 1, senrin: 1, kamuro: 3 }, accents: ['red', 'green', 'silver', 'vermilion'], palette: ['gold', 'champagne', 'silver', 'white', 'red'] },
  // Jingu: colourful and fast
  jingu: { size: 0.95, high: 0.95, pace: 1.15, chapters: { starmine: 3, shakudama: 1, pattern: 3, senrin: 2, kamuro: 1 }, accents: ['red', 'green', 'purple', 'blue', 'vermilion', 'lemon'], palette: ['red', 'green', 'purple', 'champagne', 'blue', 'gold', 'vermilion'] },
  // the far ones: on the horizon, steady
  distant: { size: 1.1, high: 1.05, pace: 0.7, chapters: { starmine: 2, shakudama: 3, pattern: 1, senrin: 1, kamuro: 2 }, accents: ['red', 'green', 'vermilion'], palette: ['gold', 'champagne', 'red', 'green'] },
};
const BEAT = 0.6; // the programme's pulse (s): volleys and pauses fall on it, music or not

// A show's shells: [{ t: burst (s from the show's start), site (index), off: [east, south] m from the barge,
// type, h, size, colours, ... }], the same every time for the same show. Cached.
const programmes = new Map();
export function programme(show) {
  if (programmes.has(show.id)) return programmes.get(show.id);
  const f = FESTIVALS[show.fest], st = STYLES[f.style], rnd = random(show.seed);
  const out = [], L = show.length;
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const colour = () => pick(st.palette);
  const sites = f.sites.length;
  // across the barge (at right angles to the audience): starmines fan out along it
  const across = [-f.face[1], f.face[0]];
  const shell = (t, o) => {
    const s = o.site ?? Math.floor(rnd() * sites), spread = o.spread ?? 30;
    const a = (rnd() - 0.5) * 2 * spread;
    out.push({ ...o, t: Math.round(t * 1000) / 1000, site: s, off: [Math.round(across[0] * a), Math.round(across[1] * a)], h: Math.round((o.h ?? 260) * st.high), size: Math.round((o.size ?? 140) * st.size) });
  };
  const beat = (t) => Math.round(t / BEAT) * BEAT;
  const CH = {
    opening(t) {
      // a salvo: chrysanthemums across every barge within two beats, then a pair of triple-petal shells
      for (let i = 0; i < 6; i++) shell(t + (i % 3) * BEAT * 0.5, { type: 'kiku', colours: ['champagne'], h: 240, size: 140, spread: 120, site: i % sites });
      shell(t + 4 * BEAT, { type: 'shin', cores: 2, colours: [colour(), null, 'red', null, 'green'], h: 280, size: 170 });
      shell(t + 4 * BEAT, { type: 'shin', cores: 2, colours: ['silver', null, 'green', null, 'gold'], h: 280, size: 170, site: (sites - 1) });
      return 10 * BEAT;
    },
    starmine(t) {
      // volleys fanned across the barge, faster and faster, ending in a wall
      const n = 4 + Math.floor(rnd() * 4);
      let k = t;
      for (let v = 0; v < n; v++) {
        // (gold volleys between coloured ones: gold leads, but it is not all gold)
        const c = v % 2 ? pick(st.accents) : pick(['gold', 'champagne', 'gold', 'white']), type = rnd() < 0.7 ? 'botan' : 'kiku', many = 3 + Math.floor(rnd() * 3), site = Math.floor(rnd() * sites);
        const tail = pick(['gold', 'gold', 'silver']);
        for (let i = 0; i < many; i++) shell(k + i * BEAT * 0.25, { type, colours: [c, rnd() < 0.5 ? pick(st.accents) : null, tail], h: 140 + rnd() * 70, size: 65 + rnd() * 30, spread: 90, site, lean: 0.25, bright: 0.6, smoke: i ? 0 : 1, glow: false, detail: 0.5 });
        k += BEAT * (v < n - 2 ? 2 : 1);
      }
      const wall = [colour(), colour()];
      for (let i = 0; i < 8; i++) shell(k + i * BEAT * 0.125, { type: i % 2 ? 'botan' : 'kiku', colours: [wall[i % 2], null, 'silver'], h: 170 + rnd() * 50, size: 85, spread: 140, lean: 0.3, bright: 0.55, smoke: i % 4 ? 0 : 1, glow: false, detail: 0.5 });
      return k - t + 6 * BEAT;
    },
    shakudama(t) {
      // single large shells, alone in the sky, with long pauses
      const n = 3 + Math.floor(rnd() * 3);
      let k = t;
      for (let i = 0; i < n; i++) {
        const r = rnd();
        if (r < 0.4) shell(k, { type: 'shin', cores: 2, colours: [colour(), null, colour(), null, colour()], h: 320, size: 250 });
        else if (r < 0.75) shell(k, { type: 'kiku', colours: [pick(['champagne', 'white', 'silver']), rnd() < 0.5 ? colour() : null], h: 320, size: 250 });
        else shell(k, { type: 'kamuro', colours: ['gold'], h: 320, size: 240 });
        k += beat(7 + rnd() * 5);
      }
      return k - t;
    },
    pattern(t) {
      const n = 4 + Math.floor(rnd() * 3);
      for (let i = 0; i < n; i++) {
        shell(t + i * 3 * BEAT, { type: 'ring', colours: [colour(), null, colour()], h: 230, size: 110, face: f.face.map((x) => x * 100) });
        if (rnd() < 0.5) shell(t + i * 3 * BEAT + BEAT, { type: 'botan', colours: [colour(), colour()], h: 200, size: 100 });
      }
      return n * 3 * BEAT + 4 * BEAT;
    },
    senrin(t) {
      const n = 3 + Math.floor(rnd() * 2);
      for (let i = 0; i < n; i++) shell(t + i * 4 * BEAT, { type: 'senrin', colours: [colour(), colour(), 'gold'], h: 250, size: 150 });
      return n * 4 * BEAT + 4 * BEAT;
    },
    kamuro(t) {
      for (let i = 0; i < 3; i++) shell(t + i * 3 * BEAT, { type: rnd() < 0.3 ? 'willow' : 'kamuro', colours: [pick(['gold', 'champagne'])], h: 290, size: 200 });
      return 13 * BEAT;
    },
    crescendo(t, length) {
      // denser and denser, then the gold finale (金冠)
      let k = t;
      while (k < t + length) {
        const x = (k - t) / length, gap = BEAT * (2 - 1.75 * x);
        shell(k, { type: pick(['kiku', 'botan', 'shin', 'botan']), cores: 1, colours: [colour(), colour(), colour()], h: 200 + rnd() * 80, size: 100 + rnd() * 60, spread: 120, bright: 0.75, smoke: 1 });
        k += gap;
      }
      // (spread along the barges and across the waves, and each a little dimmer than a lone one: a wall of gold,
      // not one burnt-out blob)
      for (let w = 0; w < 5; w++) for (let i = 0; i < 2 + w; i++) shell(k + w * 2.5 * BEAT + i * 0.18, { type: 'kamuro', colours: ['gold'], h: 270 + rnd() * 70, size: 190 + w * 12, spread: 320, site: (i + w) % sites, bright: 0.55, smoke: 1 });
      return k - t + 14 * BEAT;
    },
  };
  // the chapters, by the festival's liking
  const bag = Object.entries(st.chapters).flatMap(([k, w]) => Array(w).fill(k));
  const finale = Math.min(60, L * 0.25);
  let t = 2;
  t += CH.opening(t);
  while (t < L - finale - 20) {
    const k = pick(bag);
    t += CH[k](t) / st.pace ** 0.3;
    t += beat(3 + rnd() * 8 / st.pace); // a pause between chapters
  }
  CH.crescendo(Math.max(t, L - finale - 15), finale - 10);
  out.sort((a, b) => a.t - b.t);
  programmes.set(show.id, out);
  if (programmes.size > 60) programmes.delete(programmes.keys().next().value);
  return out;
}

// ---------------------------------------------------------------- drawing them in the game
// meta: the district's city.meta (its projection); view: a Fireworks drawer (fireworks-view.js) of its own;
// audio: the game's GameAudio (or null). Each frame: update(camera position, { active, night }).
const WINDOW = 7, REPLAN = 2.5; // shells launched up to WINDOW s ahead are planned; the window moves every REPLAN s
const LINGER = 9; // seconds a shell's stars and tails last after its burst, at most
export const MAX_INSTANCES = 160000;
const lodOf = (d) => (d < 2500 ? 1 : d < 5000 ? 0.5 : d < 9000 ? 0.25 : 0.14); // level of detail at d metres
export class FestivalRunner {
  constructor({ area, meta, view, audio = null }) {
    this.area = area;
    this.meta = meta;
    this.view = view;
    this.audio = audio;
    this.cache = new Map(); // shell id -> plan
    this.nextPlan = -Infinity;
    this.heard = -Infinity; // the world time (s) up to which bursts have been sent to the sound
    this.status = null;
    // the bursts' light on the water and the smoke: a far show's is fainter
    view.lightScale = (l) => (this.eye ? Math.min(1, 1500 / Math.max(1, Math.hypot(l[0] - this.eye.x, l[2] - this.eye.z))) : 1);
  }
  // a site's position in this district's metres
  place(at) {
    const m = this.meta;
    return [(at[1] - m.lon0) * m.mx, (m.lat0 - at[0]) * m.mz];
  }
  // active: free roam (not a shot); night: the picture's day-night value; demo: the 夜晚 preset; rain: called
  // off; speed: the sky's time-lapse (fast time draws none: a 60x programme is only flicker)
  update(eye, { active = true, night = 1, ms = clock(), demo = false, rain = false, speed = 1 } = {}) {
    // (for checking pictures: debug = { ms } holds the clock there and draws even under a still's camera)
    if (this.debug) {
      ms = this.debug.ms ?? ms;
      active = true;
    }
    const now = ms / 1000;
    this.eye = eye;
    this.demo = demo;
    const on = active && night > 0.5 && !rain && Math.abs(speed) <= 4;
    this.view.visible = on;
    if (!on) {
      this.view.update(now);
      return;
    }
    if (now >= this.nextPlan || now < this.nextPlan - 2 * REPLAN) this.plan(ms, eye);
    else this.prefetch(ms, eye);
    this.view.update(now);
    this.listen(now, eye);
  }
  // Between windows, plan the next window's new shells a few at a time (at most ~3 ms a frame), so that moving
  // the window is only a refill of the buffers, not a stall.
  prefetch(ms, eye) {
    this.clockMs = ms;
    if (!this.ahead || this.ahead.at !== this.nextPlan) this.ahead = { at: this.nextPlan, list: this.shellsAround(this.nextPlan * 1000), i: 0 };
    const t0 = performance.now(), a = this.ahead;
    while (a.i < a.list.length && performance.now() - t0 < 3) this.planOne(a.list[a.i++], eye, 1);
  }
  planOne(e, eye, squeeze) {
    const d = Math.hypot(e.x - eye.x, e.z - eye.z);
    // (small shells fired in volleys need fewer stars each: detail < 1)
    const lod = Math.round(lodOf(d) * squeeze * (e.s.detail ?? 1) * 20) / 20 || 0.05;
    const key = `${e.id}@${lod}`;
    let plan = this.cache.get(key);
    if (!plan) {
      const { t, site, off, detail, ...rest } = e.s;
      plan = planFireworks({ shells: [{ ...rest, at: [e.x, e.z], burst: flightTime(e.s.h) }], seed: e.seed, wind: [2, 0.5], lod });
      plan.instances = instanceCount(plan);
      plan.made = this.clockMs;
      this.cache.set(key, plan);
    }
    return { plan, key };
  }
  // the shells in the window: those launched before now + WINDOW and not yet burnt out
  shellsAround(ms) {
    const now = ms / 1000, out = [];
    this.at = festivalAt(ms, this.area, { demo: this.demo });
    for (const show of this.at.shows) {
      const f = show.festival;
      for (const [i, s] of programme(show).entries()) {
        const burst = show.start / 1000 + s.t, launch = burst - flightTime(s.h);
        if (launch > now + WINDOW || burst + LINGER < now) continue;
        const [bx, bz] = this.place(f.sites[s.site].at);
        out.push({ id: `${show.id}:${i}`, burst, x: bx + s.off[0], z: bz + s.off[1], s, seed: hashu(show.seed + i * 2654435761) });
      }
    }
    return out;
  }
  plan(ms, eye) {
    this.clockMs = ms;
    this.nextPlan = ms / 1000 + REPLAN;
    const list = this.shellsAround(ms);
    // level of detail by distance (lodOf); and if the window is still too much, less everywhere
    let squeeze = 1;
    const build = () => {
      const shows = [];
      let total = 0;
      for (const e of list) {
        const { plan, key } = this.planOne(e, eye, squeeze);
        total += plan.instances;
        shows.push({ plan, start: e.burst - flightTime(e.s.h), id: key });
      }
      return { shows, total };
    };
    let r = build();
    if (r.total > MAX_INSTANCES) {
      squeeze = Math.max(0.15, MAX_INSTANCES / r.total);
      r = build();
    }
    // keep only what is in use (and what was used last time); what was planned ahead stays too
    const keep = new Set(r.shows.map((s) => s.id));
    for (const [k, p] of this.cache) if (!keep.has(k) && !(this.used || new Set()).has(k) && p.made < ms - 20000) this.cache.delete(k);
    this.used = keep;
    const same = this.view.shows.length === r.shows.length && this.view.shows.every((s, i) => s === r.shows[i] || s.id === r.shows[i].id);
    if (!same) this.view.setShows(r.shows);
    this.instances = r.total;
  }
  // bursts within earshot, heard distance / 340 s later (audio.js schedules the delay)
  listen(now, eye) {
    if (!this.audio?.firework || now - this.heard > 5) {
      this.heard = now;
      return;
    }
    for (const { plan, start } of this.view.shows) {
      const L = plan.lights;
      for (let i = 0; i < L.length; i += 9) {
        const t = start + L[i + 6];
        if (t <= this.heard || t > now) continue;
        const d = Math.hypot(L[i] - eye.x, L[i + 1] - eye.y, L[i + 2] - eye.z);
        if (d < 9000) this.audio.firework(d, L[i + 7] / 1.5);
      }
    }
    this.heard = now;
  }
}

// ---------------------------------------------------------------- going to see them
// The places to search for (F) in a district: each festival's barges and its viewing spot that lie within
// the district (bounds: city.meta.bounds), as nav.js's places.
export function festivalPlaces(meta) {
  const out = [], b = meta.bounds, m = 150;
  const put = (zh, n, at) => {
    const x = (at[1] - meta.lon0) * meta.mx, z = (meta.lat0 - at[0]) * meta.mz;
    if (x > b.x0 - m && x < b.x1 + m && z > b.z0 - m && z < b.z1 + m) out.push({ n, zh, x: Math.round(x), z: Math.round(z), pin: true, fireworks: true });
  };
  for (const f of FESTIVALS) {
    const zh = (k) => say('zh', k), en = (k) => say('en', k);
    f.sites.forEach((s, i) => put(`${zh(f.key)} ${zh(s.name)}`, f.sites.length > 1 ? `${en(f.key)} (${i + 1})` : en(f.key), s.at));
    if (f.watch) put(`${zh(f.key)} ${zh('viewing')}（${zh(f.watch.name)}）`, `${en(f.key)}: ${en('viewing')}`, f.watch.at);
  }
  return out;
}
// A festival by its key, as nearestFestival() gives one (what watchPose needs): { festival, watch }, or null
export function festivalByKey(key) {
  const f = FESTIVALS.find((q) => q.key === key);
  return f ? { festival: f, watch: f.watch || { name: f.sites[0].name, at: f.sites[0].at } } : null;
}
// Where to put the camera to see the festival `n` (nearestFestival(), festivalByKey()) in `meta`'s metres
// (meta: { lat0, lon0, mx, mz, bounds }): flying, back from its first barge towards its viewing spot (or,
// with none, towards its audience: f.face) by 550-1000 m, 120 m up, looking a little up at the bursts
// (about 180 m up): a big shell whole in the picture, the city's lights below. Where that is outside
// meta.bounds (a district the player cannot leave), the nearest point 250 m inside them, higher, looking level.
// Returns { x, y, z, yaw (radians, 0 north, clockwise), pitch (radians), inside }.
export function watchPose(meta, n) {
  const b = meta.bounds, xy = (at) => [(at[1] - meta.lon0) * meta.mx, (meta.lat0 - at[0]) * meta.mz];
  const f = n.festival, [sx, sz] = xy(f.sites[0].at);
  let [ux, uz] = f.face, back = 700;
  if (f.watch) {
    const [wx, wz] = xy(f.watch.at), d = Math.hypot(wx - sx, wz - sz);
    if (d > 50) [ux, uz, back] = [(wx - sx) / d, (wz - sz) / d, Math.min(1000, Math.max(550, d))];
  }
  const u = Math.hypot(ux, uz) || 1;
  let x = sx + (ux / u) * back, z = sz + (uz / u) * back, y = 120;
  const inside = x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1;
  if (!inside) {
    x = Math.min(b.x1 - 250, Math.max(b.x0 + 250, x));
    z = Math.min(b.z1 - 250, Math.max(b.z0 + 250, z));
    y = 180;
  }
  const dx = sx - x, dz = sz - z, d = Math.hypot(dx, dz);
  return { x, y, z, yaw: Math.atan2(dx, -dz), pitch: Math.atan2(180 - y, Math.max(d, 300)), inside };
}
