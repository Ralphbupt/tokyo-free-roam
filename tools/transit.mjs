// The district's railway and subway network, for station search and the line maps: every station in the
// district (Tokyo Metro, Toei, JR and the private lines) with its names and the lines that stop there, and
// each line's track as polylines with its colour, split into what runs underground and what does not.
//
// Usage: AREA=<district> node tools/transit.mjs
// Needs: data/raw/<area>/transit.json (AREA=<district> node tools/fetch-osm.mjs --only transit) and the
//        district's city file public/cities/<area>.json (for buildings and streets: where to stand).
// Output: public/cities/<area>.transit.json, which the game loads after the city is up (src/transit.js):
//   lines:    [{ id, ref, c: colour, ja, en, zh, op: [ja, en, zh] operator, s: [{ u: 1 underground | 0, p: [x, z, ...] }] }]
//   stations: [{ ja, en, zh, x, z: where to stand (a street entrance, or the street nearest the station),
//                sx, sz: the station itself (the dot on the maps), l: [line indices], u: 1 when only underground }]
// Line colours are OSM's colour tags on the route relations (the lines' own colours, a fact about them).
// © OpenStreetMap contributors, ODbL.

import { readFile, writeFile } from 'node:fs/promises';
import { AREA } from './area.mjs';
import { simplify } from '../src/kanji.js';

const { south, west, north, east } = AREA.bbox;
const { lat0, lon0, mx: MX, mz: MZ } = AREA.frame; // a district's own frame, or the world's for a REGION (tools/world.mjs)
const X = (lon) => (lon - lon0) * MX;
const Z = (lat) => -(lat - lat0) * MZ;
const r1 = (v) => Math.round(v * 10) / 10;
const BOUNDS = { x0: X(west), x1: X(east), z0: Z(north), z1: Z(south) };
const MARGIN = 520; // m of line drawn past the district's edge (the maps show 400 m around it)

// ---------------------------------------------------------------- the lines
// Each line is the passenger routes whose OSM name matches `re` (one per direction and stopping pattern).
// Limited expresses and through services are left out: they run on these same tracks (and so is the Joban
// Line's rapid service, which reaches these districts only by running through onto the Tokaido tracks).
const OP = {
  metro: ['東京メトロ', 'Tokyo Metro', '东京地铁'],
  toei: ['都営', 'Toei', '都营'],
  jr: ['JR', 'JR', 'JR'],
  keio: ['京王', 'Keio', '京王'],
  odakyu: ['小田急', 'Odakyu', '小田急'],
  tokyu: ['東急', 'Tokyu', '东急'],
  seibu: ['西武', 'Seibu', '西武'],
  tobu: ['東武', 'Tobu', '东武'],
  keisei: ['京成', 'Keisei', '京成'],
  none: ['', '', ''],
};
const LINES = [
  ['G', 'metro', /^東京メトロ銀座線/, '銀座線', 'Ginza Line', '银座线'],
  ['M', 'metro', /^東京メトロ丸ノ内線/, '丸ノ内線', 'Marunouchi Line', '丸之内线'],
  ['H', 'metro', /^東京メトロ日比谷線 :/, '日比谷線', 'Hibiya Line', '日比谷线'],
  ['T', 'metro', /^東京メトロ東西線/, '東西線', 'Tozai Line', '东西线'],
  ['C', 'metro', /^東京メトロ千代田線/, '千代田線', 'Chiyoda Line', '千代田线'],
  ['Y', 'metro', /^東京メトロ有楽町線/, '有楽町線', 'Yurakucho Line', '有乐町线'],
  ['Z', 'metro', /^東京メトロ半蔵門線 :/, '半蔵門線', 'Hanzomon Line', '半藏门线'],
  ['N', 'metro', /^東京メトロ南北線/, '南北線', 'Namboku Line', '南北线'],
  ['F', 'metro', /^東京メトロ副都心線/, '副都心線', 'Fukutoshin Line', '副都心线'],
  ['A', 'toei', /^都営浅草線/, '浅草線', 'Asakusa Line', '浅草线'],
  ['I', 'toei', /^都営三田線/, '三田線', 'Mita Line', '三田线'],
  ['S', 'toei', /^都営新宿線/, '新宿線', 'Shinjuku Line', '新宿线'],
  ['E', 'toei', /^都営大江戸線/, '大江戸線', 'Oedo Line', '大江户线'],
  ['JY', 'jr', /^JR山手線/, '山手線', 'Yamanote Line', '山手线'],
  ['JC', 'jr', /^JR中央線/, '中央線快速', 'Chuo Line (Rapid)', '中央线快速'],
  ['JB', 'jr', /^(JR)?中央・総武緩行線/, '中央・総武線各駅停車', 'Chuo-Sobu Line (Local)', '中央・总武线各站停车'],
  ['JK', 'jr', /^JR京浜東北線/, '京浜東北線', 'Keihin-Tohoku Line', '京滨东北线'],
  ['JA', 'jr', /^JR埼京線/, '埼京線', 'Saikyo Line', '埼京线'],
  ['JS', 'jr', /^湘南新宿ライン/, '湘南新宿ライン', 'Shonan-Shinjuku Line', '湘南新宿线'],
  ['JT', 'jr', /^JR東海道本線/, '東海道線', 'Tokaido Line', '东海道线'],
  ['JO', 'jr', /^(JR横須賀線|JR総武快速線|横須賀・総武快速線)/, '横須賀・総武快速線', 'Yokosuka-Sobu Rapid Line', '横须贺・总武快速线'],
  ['JE', 'jr', /^JR京葉線/, '京葉線', 'Keiyo Line', '京叶线'],
  ['JM', 'jr', /^JR武蔵野線/, '武蔵野線', 'Musashino Line', '武藏野线'],
  ['JU', 'jr', /^上野東京ライン/, '上野東京ライン', 'Ueno-Tokyo Line', '上野东京线'],
  ['SH', 'jr', /^東北新幹線/, '東北・上越・北陸新幹線', 'Tohoku, Joetsu and Hokuriku Shinkansen', '东北・上越・北陆新干线'],
  ['TK', 'jr', /^(のぞみ|こだま)/, '東海道新幹線', 'Tokaido Shinkansen', '东海道新干线'],
  ['KO', 'keio', /^京王電鉄京王線/, '京王線', 'Keio Line', '京王线'],
  ['KN', 'keio', /^京王電鉄京王新線/, '京王新線', 'Keio New Line', '京王新线'],
  ['IN', 'keio', /^京王電鉄井の頭線/, '井の頭線', 'Inokashira Line', '井之头线'],
  ['OH', 'odakyu', /^小田急電鉄小田原線$/, '小田原線', 'Odawara Line', '小田原线'],
  ['TY', 'tokyu', /^東急東横線/, '東横線', 'Toyoko Line', '东横线'],
  ['DT', 'tokyu', /^東急田園都市線/, '田園都市線', 'Den-en-toshi Line', '田园都市线'],
  ['SS', 'seibu', /^西武新宿線/, '新宿線', 'Shinjuku Line', '新宿线'],
  ['TS', 'tobu', /^東武スカイツリーライン/, 'スカイツリーライン', 'Skytree Line', '晴空塔线'],
  ['TI', 'tobu', /^東武鉄道亀戸線/, '亀戸線', 'Kameido Line', '龟户线'],
  ['KS', 'keisei', /^京成電鉄 押上線/, '押上線', 'Oshiage Line', '押上线'],
  ['TX', 'none', /^つくばエクスプレス/, 'つくばエクスプレス', 'Tsukuba Express', '筑波快线'],
  ['U', 'none', /^ゆりかもめ/, 'ゆりかもめ', 'Yurikamome', '百合海鸥线'],
  ['MO', 'none', /^東京モノレール羽田空港線 普通/, '東京モノレール', 'Tokyo Monorail', '东京单轨电车'],
];
const NEUTRAL = '#b4bac2'; // a line OSM gives no colour (the Shinkansen)

// ---------------------------------------------------------------- read
let raw;
try {
  raw = JSON.parse(await readFile(`${AREA.raw}/transit.json`, 'utf8')).elements;
} catch {
  // (optional, like the railways: without the download the district simply has no station search or line maps)
  console.log(`${AREA.key}: no ${AREA.raw}/transit.json (AREA=${AREA.key} node tools/fetch-osm.mjs --only transit), no transit file written`);
  process.exit(0);
}
const city = JSON.parse(await readFile(AREA.cityFile, 'utf8'));
const wayTags = new Map(raw.filter((e) => e.type === 'way').map((e) => [e.id, e.tags || {}]));
const routes = raw.filter((e) => e.type === 'relation' && e.tags?.type === 'route');

const num = (v) => {
  const m = v == null ? null : String(v).match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : NaN;
};
// below ground: a tunnel, a negative layer, or a subway track not said to be raised
const underground = (t) => {
  if (t.tunnel === 'yes' || t.location === 'underground' || num(t.layer) < 0 || num(t.level) < 0) return true;
  if (t.railway === 'subway' && !t.bridge && !(num(t.layer) >= 0)) return true;
  return false;
};

// ---------------------------------------------------------------- geometry helpers
const inBox = (x, z, m) => x > BOUNDS.x0 - m && x < BOUNDS.x1 + m && z > BOUNDS.z0 - m && z < BOUNDS.z1 + m;
function segDist2(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l = dx * dx + dz * dz;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l)) : 0;
  return (px - ax - t * dx) ** 2 + (pz - az - t * dz) ** 2;
}
function nearestOnPolyline(px, pz, p) {
  let best = Infinity, bx = 0, bz = 0;
  for (let i = 0; i + 3 < p.length; i += 2) {
    const ax = p[i], az = p[i + 1], dx = p[i + 2] - ax, dz = p[i + 3] - az, l = dx * dx + dz * dz;
    const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l)) : 0;
    const x = ax + t * dx, z = az + t * dz, d = (px - x) ** 2 + (pz - z) ** 2;
    if (d < best) { best = d; bx = x; bz = z; }
  }
  return { d: best, x: bx, z: bz };
}
// Douglas-Peucker on a flat [x, z, ...] list
function simplifyLine(p, tol) {
  const n = p.length / 2;
  if (n < 3) return p;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segDist2(p[2 * i], p[2 * i + 1], p[2 * a], p[2 * a + 1], p[2 * b], p[2 * b + 1]);
      if (d > worst) { worst = d; at = i; }
    }
    if (at >= 0 && worst > tol * tol) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(r1(p[2 * i]), r1(p[2 * i + 1]));
  return out;
}
const lengthOf = (p) => {
  let s = 0;
  for (let i = 2; i < p.length; i += 2) s += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
  return s;
};

// buildings, for "is this spot inside one" (a grid of their bounding boxes)
const CELL = 50;
const grid = new Map();
for (const b of city.buildings) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < b.p.length; i += 2) {
    x0 = Math.min(x0, b.p[i]); x1 = Math.max(x1, b.p[i]);
    z0 = Math.min(z0, b.p[i + 1]); z1 = Math.max(z1, b.p[i + 1]);
  }
  for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++)
    for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) {
      const k = i + ',' + j;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(b);
    }
}
function inRing(x, z, p) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
// inside a building, or closer than `clear` metres to its wall
function blocked(x, z, clear = 2) {
  for (const b of grid.get(Math.floor(x / CELL) + ',' + Math.floor(z / CELL)) || []) {
    if (inRing(x, z, b.p) && !(b.o || []).some((h) => inRing(x, z, h))) return true;
    if (nearestOnPolyline(x, z, b.p.concat(b.p.slice(0, 2))).d < clear * clear) return true;
  }
  return false;
}

// ---------------------------------------------------------------- lines: routes -> tracks
const lines = [];
for (const [ref, op, re, ja, en, zh] of LINES) {
  const mine = routes.filter((r) => re.test(r.tags.name || ''));
  if (!mine.length) continue;
  // colour: the most common among the routes
  const votes = new Map();
  for (const r of mine) if (r.tags.colour) votes.set(r.tags.colour, (votes.get(r.tags.colour) || 0) + 1);
  const colour = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] || NEUTRAL;
  // the member tracks, each way once, cut at the box (Overpass leaves nulls where a way leaves it)
  const seen = new Set(), runs = [], stops = [];
  for (const r of mine)
    for (const m of r.members) {
      if (m.type === 'node' && /^stop/.test(m.role) && m.lat != null) stops.push([X(m.lon), Z(m.lat)]);
      if (m.type === 'way' && /^platform/.test(m.role) && m.geometry) {
        const g = m.geometry.filter(Boolean);
        if (g.length) stops.push([X(g.reduce((s, q) => s + q.lon, 0) / g.length), Z(g.reduce((s, q) => s + q.lat, 0) / g.length)]);
      }
      if (m.type !== 'way' || !(m.role === '' || m.role === 'forward' || m.role === 'backward') || !m.geometry || seen.has(m.ref)) continue;
      const t = wayTags.get(m.ref) || {};
      if (/platform/.test(t.railway || '') || t.public_transport === 'platform') continue;
      seen.add(m.ref);
      let run = [];
      const flush = () => {
        if (run.length >= 4) runs.push({ u: underground(t) ? 1 : 0, p: run });
        run = [];
      };
      for (const q of m.geometry) {
        if (!q) { flush(); continue; }
        const x = X(q.lon), z = Z(q.lat);
        if (!inBox(x, z, MARGIN)) { flush(); continue; }
        run.push(x, z);
      }
      flush();
    }
  // a double track is two ways side by side: keep the longest runs, drop a run that lies along one kept
  runs.sort((a, b) => lengthOf(b.p) - lengthOf(a.p));
  const kept = [];
  for (const run of runs) {
    let along = 0, total = 0;
    for (let i = 0; i < run.p.length; i += 2) {
      total++;
      if (kept.some((k) => nearestOnPolyline(run.p[i], run.p[i + 1], k.p).d < 16 * 16)) along++;
    }
    if (along / total < 0.8) kept.push(run);
  }
  // join runs end to end where they meet (same depth), then thin the points out
  const joined = [];
  const key = (x, z) => `${Math.round(x)},${Math.round(z)}`;
  const pool = kept.map((r) => ({ u: r.u, p: r.p.slice() }));
  while (pool.length) {
    const cur = pool.shift();
    for (let grew = true; grew; ) {
      grew = false;
      for (let i = 0; i < pool.length; i++) {
        const o = pool[i];
        if (o.u !== cur.u) continue;
        const ce = key(cur.p[cur.p.length - 2], cur.p[cur.p.length - 1]), cs = key(cur.p[0], cur.p[1]);
        const os = key(o.p[0], o.p[1]), oe = key(o.p[o.p.length - 2], o.p[o.p.length - 1]);
        const rev = (p) => { const r = []; for (let j = p.length - 2; j >= 0; j -= 2) r.push(p[j], p[j + 1]); return r; };
        if (ce === os) cur.p.push(...o.p.slice(2));
        else if (ce === oe) cur.p.push(...rev(o.p).slice(2));
        else if (cs === oe) cur.p = o.p.concat(cur.p.slice(2));
        else if (cs === os) cur.p = rev(o.p).concat(cur.p.slice(2));
        else continue;
        pool.splice(i, 1);
        grew = true;
        break;
      }
    }
    joined.push(cur);
  }
  const s = joined.map((r) => ({ u: r.u, p: simplifyLine(r.p, 1.5) })).filter((r) => lengthOf(r.p) > 30);
  if (!s.length) continue;
  lines.push({ id: ref, ref, c: colour, ja, en, zh, op: OP[op], s, stops, opKey: op });
}

// ---------------------------------------------------------------- stations
const stationEls = raw.filter((e) => e.tags?.railway === 'station' && e.tags.name);
const pos = (e) => (e.type === 'node' ? [X(e.lon), Z(e.lat)] : e.center ? [X(e.center.lon), Z(e.center.lat)] : null);
const entrances = raw.filter((e) => e.type === 'node' && /entrance$/.test(e.tags?.railway || '')).map((e) => [X(e.lon), Z(e.lat)]);
// one station per wikidata item, else per name within 600 m (the operators map their own nodes)
const groups = [];
for (const e of stationEls) {
  const p = pos(e);
  if (!p || !inBox(p[0], p[1], 0)) continue;
  const t = e.tags;
  let g = groups.find((g) => (t.wikidata && g.wikidata === t.wikidata) || (g.name === t.name && Math.hypot(g.pts[0][0] - p[0], g.pts[0][1] - p[1]) < 600));
  if (!g) groups.push((g = { name: t.name, wikidata: t.wikidata, tags: [], pts: [] }));
  g.tags.push(t);
  g.pts.push(p);
}
const first = (g, ...keys) => {
  for (const k of keys) for (const t of g.tags) if (t[k]) return t[k];
  return null;
};
const stripStation = (s) => s && s.replace(/\s*(站|駅|车站|車站)$/, '');
// Which station a line stops at: each of its stops (stop positions and platforms) goes to a station within
// 300 m. Big interchanges are several stations close together (新宿 and 新線新宿), so a station whose own
// tags claim the line (its operator runs the line, or its ref names it: G01, JY17) wins over a nearer one
// that does not; with no claim among them, the nearest takes it.
const OPERATOR = {
  metro: /東京地下鉄|東京メトロ|Tokyo Metro/, toei: /東京都交通局|都営/, jr: /旅客鉄道|JR/, keio: /京王/, odakyu: /小田急/,
  tokyu: /東急|東京急行/, seibu: /西武/, tobu: /東武/, keisei: /京成/,
};
const OWN = { TX: /首都圏新都市鉄道|つくばエクスプレス/, U: /ゆりかもめ/, MO: /東京モノレール/ };
for (const g of groups) {
  g.ops = g.tags.map((t) => [t.operator, t.network, t['operator:en']].filter(Boolean).join(';')).join(';');
  g.refs = new Set(g.tags.flatMap((t) => String(t.ref || '').split(/[;,\s]+/)).map((r) => (r.match(/^([A-Z]+)\d/) || [])[1]).filter(Boolean));
}
for (const [li, line] of lines.entries()) {
  const opRe = OPERATOR[line.opKey] || OWN[line.ref];
  const claims = (g) => g.refs.has(line.ref) || (!!opRe && opRe.test(g.ops));
  for (const [x, z] of line.stops) {
    const near = [];
    for (const g of groups) {
      const d = Math.min(...g.pts.map((p) => Math.hypot(p[0] - x, p[1] - z)));
      if (d < 300) near.push({ g, d });
    }
    if (!near.length) continue;
    near.sort((a, b) => a.d - b.d);
    const best = near.find((n) => claims(n.g)) || near[0];
    (best.g.lines ||= new Set()).add(li);
  }
}
const stations = [];
for (const g of groups) {
  const sx = g.pts.reduce((s, p) => s + p[0], 0) / g.pts.length, sz = g.pts.reduce((s, p) => s + p[1], 0) / g.pts.length;
  // the Japanese name, without an alternative in brackets (明治神宮前〈原宿〉 keeps it: it is the station's name)
  const ja = first(g, 'name:ja', 'name');
  const en = first(g, 'name:en', 'name:ja-Latn', 'name:ja_rm') || ja;
  const zh = simplify(stripStation(first(g, 'name:zh-Hans', 'name:zh-CN', 'name:zh')) || ja);
  // where to stand: a street entrance of the station's within 150 m of it, clear of buildings (the nearest
  // such); else the nearest point of a street (a road for cars, or a footpath) that is clear of buildings
  let spot = null;
  const near = entrances
    .map((p) => ({ p, d: Math.hypot(p[0] - sx, p[1] - sz) }))
    .filter((e) => e.d < 150)
    .sort((a, b) => a.d - b.d);
  for (const e of near) if (inBox(e.p[0], e.p[1], -5) && !blocked(e.p[0], e.p[1])) { spot = e.p; break; }
  if (!spot) {
    let best = Infinity;
    for (const r of city.roads) {
      if (r.k === 2) continue;
      const q = nearestOnPolyline(sx, sz, r.p);
      if (q.d < best && !blocked(q.x, q.z, 1.5)) { best = q.d; spot = [q.x, q.z]; }
    }
  }
  if (!spot) spot = [sx, sz];
  const l = [...(g.lines || [])].sort((a, b) => a - b);
  const u = g.tags.every((t) => t.station === 'subway' || t.subway === 'yes' || num(t.layer) < 0) ? 1 : 0;
  stations.push({ ja, en, zh, x: r1(spot[0]), z: r1(spot[1]), sx: r1(sx), sz: r1(sz), l, ...(u ? { u } : {}) });
}
stations.sort((a, b) => b.l.length - a.l.length || a.ja.localeCompare(b.ja));
for (const line of lines) { delete line.stops; delete line.opKey; }

const out = { lines, stations, attribution: '© OpenStreetMap contributors' };
const file = AREA.cityFile.replace(/\.json$/, '.transit.json');
await writeFile(file, JSON.stringify(out));
const text = JSON.stringify(out);
console.log(`${AREA.key}: ${lines.length} lines (${lines.map((l) => l.ref).join(' ')}), ${stations.length} stations -> ${file} (${(text.length / 1024).toFixed(0)} KB)`);
for (const s of stations) console.log(`  ${s.ja} / ${s.en} / ${s.zh}: ${s.l.map((i) => lines[i].ref).join(' ') || '(no line)'}  at ${s.x}, ${s.z}`);
