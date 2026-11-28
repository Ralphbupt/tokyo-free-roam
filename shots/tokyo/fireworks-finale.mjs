// The finale's fireworks, for both cuts (film.json on music.json, film-citypop.json on music-citypop.json),
// written into the two finale shots of poses/tower.json:  node shots/tokyo/fireworks-finale.mjs && npm run shots
//
// Placed by how they look from the finale's last camera ([-290, 346, 1235], bearing 36, 55-degree lens, level):
// rel = degrees right of the bearing, D = metres away, el = degrees up to the burst's centre, r = its angular
// radius (degrees); h and size (radius, m) follow. Heights vary: small ones low over the skyline, mid ones,
// and big high ones either side of the drones' word (which stands 5-23 degrees up, 25 degrees either side of
// the bearing, 1300 m away); a few behind the word, further back; the last gold kamuro behind and above it,
// raining down through it. Every burst's top stays under 24 degrees (the frame's top is at 26.5) and every
// low one clear of Tokyo Tower (straight ahead, below the horizon from up here).
// Beats are the synthwave cut's (120: 東京 resolved .. 127: the last hit); the city-pop cut maps 120..127
// onto its 128..140 (TOKYO complete on 112, 東京 on 128 there).
import { readFileSync, writeFileSync } from 'node:fs';
import { onBeats } from '../../src/fireworks.js';

const cam = [-290, 346, 1235], yaw = 36, rad = Math.PI / 180;
const C = (beat, type, rel, D, el, r, colours, extra = {}) => {
  const b = (yaw + rel) * rad;
  return { beat, type, ...extra, colours, at: [Math.round(cam[0] + Math.sin(b) * D), Math.round(cam[2] - Math.cos(b) * D)],
    h: Math.round(cam[1] + D * Math.tan(el * rad)), size: Math.round(D * Math.tan(r * rad)) };
};
const cues = [
  // Nothing may cross the drones' word while it is up (17 degrees either side of the bearing, 5.5-22 up, from
  // this camera): every burst sits on a flank (its near edge, rel - r, at least 20 degrees out) or low under the
  // word (top, el + r, under 4 degrees), and so does its rising trail, which climbs straight up from its mortar.
  // 120: 東京 resolved: a pair of triple-petal shells high on either flank, small peonies low over the roofs
  C(120, 'shin', -30, 1600, 10, 5.5, ['champagne', null, 'red', null, 'gold'], { cores: 2 }),
  C(120, 'shin', 30, 1600, 10, 5.5, ['silver', null, 'gold', null, 'red'], { cores: 2 }),
  C(120, 'botan', -14, 1400, 1.5, 2.3, ['red', 'champagne']),
  C(120.5, 'botan', 15, 1400, 1.5, 2.3, ['gold', 'vermilion']),
  // 121: the big chrysanthemums, high on the flanks, changing colour
  C(121, 'kiku', -33, 1800, 15, 7, ['white', 'red']),
  C(121.5, 'kiku', 33, 1800, 15, 7, ['champagne', 'green']),
  // 122: lower and quicker on the flanks, then two gold chrysanthemums far out at the frame's edges
  C(122, 'ring', -29, 1700, 5, 3.5, ['gold', null, 'vermilion']),
  C(122, 'botan', 26, 1400, 4, 3, ['red', 'champagne']),
  C(122.5, 'kiku', -37, 2600, 8, 4, ['gold']),
  C(123, 'kiku', 37, 2600, 9, 4, ['champagne']),
  C(123, 'senrin', 29, 1700, 6, 4.5, ['gold', 'red', 'green', 'champagne']),
  C(123, 'shin', -25, 1500, 13, 4, ['vermilion', null, 'champagne'], { cores: 1, petal: 'botan' }),
  // 124: the kamuro begin, mid height, then high on the flanks
  C(124, 'kamuro', -27, 1700, 8, 6, ['gold']),
  C(124, 'kamuro', 27, 1700, 8, 6, ['gold']),
  C(124.5, 'kamuro', -34, 2000, 13, 7, ['champagne', 'gold']),
  C(125, 'kamuro', 34, 2000, 13, 7, ['champagne', 'gold']),
  C(125, 'botan', -11, 1300, 1.5, 2.2, ['gold', 'vermilion']),
  C(125, 'botan', 11, 1300, 1.5, 2.2, ['gold', 'vermilion']),
  C(126, 'kamuro', 30, 2600, 16, 5, ['gold']),
  C(126, 'kamuro', -29, 1900, 10, 6, ['gold']),
  // 127, the last hit: the biggest gold kamuro high on both flanks, framing the word as the picture fades,
  // and two small ones low under it, raining into the roofs
  C(127, 'kamuro', -31, 2400, 13, 8, ['gold']),
  C(127, 'kamuro', 31, 2400, 13, 8, ['gold']),
  C(127, 'kamuro', -8, 1500, 1.5, 2.2, ['gold']),
  C(127, 'kamuro', 8, 1500, 1.5, 2.2, ['gold']),
];

const P = new URL('./poses/tower.json', import.meta.url);
const d = JSON.parse(readFileSync(P, 'utf8'));
const read = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'));
// synthwave: the finale starts on beat 96; the light-show waves of beats 124 and 127 are left out (the fireworks own those bars)
const ms = read('./music.json');
const syn = d.shots.find((s) => s.name === 'finale');
syn.events = syn.events.filter((e) => !e.fireworks && !(e.burst && e.t > 15.9));
syn.events.push({ t: 0, fireworks: { seed: 120, wind: [2, -0.5], shells: onBeats(ms, ms.beatZero + 96 * ms.beat, cues) } });
// city pop: the finale starts on beat 106; TOKYO complete on 112, 東京 re-forms from 120 (resolved ~128)
const mc = read('./music-citypop.json'), tau = (k) => (k - 106) * mc.beat;
const cp = d.shots.find((s) => s.name === 'finale-citypop');
const drones = cp.events.find((e) => e.drones);
const take = Math.round((tau(112) - 5.8) * 1000) / 1000;
drones.t = take; drones.drones.then.at = Math.round((tau(120) - take) * 1000) / 1000;
const mapped = cues.map((c) => ({ ...c, beat: Math.round((128 + ((c.beat - 120) * 12) / 7) * 2) / 2 }));
cp.events = [{ t: -10, burst: [446, 212] }, ...[108, 112, 116, 124].map((k, i) => ({ t: Math.round(tau(k) * 1000) / 1000, burst: [[-600, -100], [800, -700], [-100, 900], [300, 600]][i] })), drones,
  { t: 0, fireworks: { seed: 140, wind: [2, -0.5], shells: onBeats(mc, mc.beatZero + 106 * mc.beat, mapped) } }];
writeFileSync(P, JSON.stringify(d, null, 1));
const top = Math.max(...cues.map((c) => Math.atan((c.h + c.size - cam[1]) / Math.hypot(c.at[0] - cam[0], c.at[1] - cam[2])) / rad));
console.log(`${cues.length} shells; highest burst ${Math.max(...cues.map((c) => c.h))} m, biggest radius ${Math.max(...cues.map((c) => c.size))} m, highest top ${top.toFixed(1)} deg; city-pop beats ${mapped.map((c) => c.beat).join(' ')}`);
