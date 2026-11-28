// Writes the fireworks example shots (shots/fireworks/*.json) from beat-timed cue lists, and prints each
// shot's fireworks event, ready to paste into a shot's "events" (shots/tokyo/poses/<area>.json).
//
//   node tools/fireworks-show.mjs            -> shots/fireworks/finale.json (area tower), sumida.json (area asakusa)
//
// A cue: { beat, type, rel: degrees right of the camera's bearing, D: metres from the camera, h, size, colours, ... }:
// the mortar is placed D metres from the given camera position along that bearing; the shell bursts on the beat
// (fireworks.js onBeats(): it is launched flightTime(h) before). The camera is the shot's view at the time of the
// show's climax, so the composition is judged where it matters.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { onBeats, planFireworks, instanceCount } from '../src/fireworks.js';

const music = JSON.parse(readFileSync(new URL('../shots/tokyo/music.json', import.meta.url), 'utf8'));
const beatTime = (k) => music.beatZero + k * music.beat;

function place(cam, yaw, cues) {
  return cues.map(({ rel = 0, D = 2000, ...c }) => {
    const b = ((yaw + rel) * Math.PI) / 180;
    return { ...c, at: [Math.round(cam[0] + Math.sin(b) * D), Math.round(cam[2] - Math.cos(b) * D)] };
  });
}

// ---------------------------------------------------------------- the finale (tower), from beat 96
// After 東京 has formed (beat 120, the loudest bar) a climax behind and either side of Tokyo Tower, below the
// drones' word (which stands from about 5 to 22 degrees up from the camera at the end of the pull-back) and
// clear of the tower itself (bearing 36 +- 6 degrees). It builds to gold kamuro that hang over the skyline as
// the picture fades on beat 128.
const FINALE_START_BEAT = 96;
const endCam = [-290, 346, 1235], endYaw = 36; // where the finale camera is in its last seconds
const finaleCues = place(endCam, endYaw, [
  // (each burst's top stays under h + R <= 346 + 0.079 D, 4.5 degrees up, and its edge 5 degrees clear of the tower)
  // beat 120: 東京 is complete; a pair of triple-petal shells either side of the tower
  { beat: 120, type: 'shin', cores: 2, rel: -28, D: 1500, h: 250, size: 170, colours: ['champagne', null, 'red', null, 'green'] },
  { beat: 120, type: 'shin', cores: 2, rel: 22, D: 1500, h: 250, size: 170, colours: ['silver', null, 'green', null, 'gold'] },
  // a chrysanthemum each side, further out, changing colour at the end
  { beat: 121, type: 'kiku', rel: -34, D: 2000, h: 280, size: 190, colours: ['white', 'red'] },
  { beat: 121.5, type: 'kiku', rel: 33, D: 2000, h: 280, size: 190, colours: ['champagne', 'green'] },
  // lower and quicker: a ring, peonies, a senrin
  { beat: 122, type: 'ring', rel: -14, D: 1800, h: 220, size: 100, colours: ['gold', null, 'vermilion'] },
  { beat: 122, type: 'botan', rel: 14, D: 1400, h: 200, size: 110, colours: ['red', 'champagne'] },
  { beat: 123, type: 'senrin', rel: 25, D: 1700, h: 250, size: 160, colours: ['gold', 'red', 'green', 'champagne'] },
  { beat: 123, type: 'shin', cores: 1, petal: 'botan', rel: -26, D: 1300, h: 200, size: 110, colours: ['purple', null, 'champagne'] },
  // beat 124: the kamuro begin
  { beat: 124, type: 'kamuro', rel: -19, D: 1600, h: 270, size: 200, colours: ['gold'] },
  { beat: 124, type: 'kamuro', rel: 19, D: 1600, h: 270, size: 200, colours: ['gold'] },
  { beat: 124.5, type: 'kamuro', rel: -34, D: 2200, h: 300, size: 210, colours: ['champagne', 'gold'] },
  { beat: 125, type: 'kamuro', rel: 33, D: 2200, h: 300, size: 210, colours: ['champagne', 'gold'] },
  { beat: 125, type: 'botan', rel: -11, D: 1300, h: 160, size: 70, colours: ['gold', 'vermilion'] },
  { beat: 125, type: 'botan', rel: 11, D: 1300, h: 160, size: 70, colours: ['gold', 'vermilion'] },
  { beat: 126, type: 'kamuro', rel: 11, D: 3000, h: 320, size: 220, colours: ['gold'] },
  { beat: 126, type: 'kamuro', rel: -26, D: 1900, h: 280, size: 200, colours: ['gold'] },
  // beat 127, the last hit: the biggest gold kamuro, to hang through the fade
  { beat: 127, type: 'kamuro', rel: -14, D: 2400, h: 300, size: 230, colours: ['gold'] },
  { beat: 127, type: 'kamuro', rel: 15, D: 2300, h: 300, size: 220, colours: ['gold'] },
  { beat: 127, type: 'kamuro', rel: 27, D: 1600, h: 260, size: 190, colours: ['gold'] },
]);
const finaleEvent = { t: 0, fireworks: { seed: 120, wind: [2, -0.5], shells: onBeats(music, beatTime(FINALE_START_BEAT), finaleCues) } };

// ---------------------------------------------------------------- the Sumida river (asakusa), a candidate extra shot
// The real festival fires from barges on the river. Here: from two barges on the Sumida south-west of Skytree,
// seen from low over the river bank looking up-river, Skytree on the right, the bursts and their light on the
// water; 8 beats of the night groove (from beat 80, say), bursting on every beat or two.
const SUMIDA_START_BEAT = 80;
const sumidaCues = [
  { beat: 82, type: 'kiku', colours: ['champagne'], h: 230, size: 140 },
  { beat: 83, type: 'shin', cores: 2, colours: ['champagne', null, 'red', null, 'green'], h: 250, size: 150 },
  { beat: 84, type: 'botan', colours: ['red', 'green'], h: 200, size: 110 },
  { beat: 84.5, type: 'botan', colours: ['green', 'champagne'], h: 210, size: 110 },
  { beat: 85, type: 'ring', colours: ['gold', null, 'vermilion'], h: 200, size: 90 },
  { beat: 86, type: 'shin', cores: 1, colours: ['silver', null, 'blue'], h: 240, size: 140 },
  { beat: 87, type: 'senrin', colours: ['gold', 'red', 'green'], h: 220, size: 130 },
  { beat: 88, type: 'kamuro', colours: ['gold'], h: 270, size: 170 },
  { beat: 89, type: 'kamuro', colours: ['gold'], h: 280, size: 170 },
];

mkdirSync(new URL('../shots/fireworks/', import.meta.url), { recursive: true });
const tower = JSON.parse(readFileSync(new URL('../shots/tokyo/tower.json', import.meta.url), 'utf8'));
const finale = structuredClone(tower.shots.find((s) => s.name === 'finale'));
finale.name = 'finale-fireworks';
finale.intent += ' Fireworks after 東京 has formed (beat 120), building to a gold kamuro finale over the skyline (tools/fireworks-show.mjs).';
finale.events.push(finaleEvent);
writeFileSync(new URL('../shots/fireworks/finale.json', import.meta.url), JSON.stringify({ version: 1, area: 'tower', shots: [finale] }, null, 1));

const plan = planFireworks({ ...finaleEvent.fireworks });
console.log(`finale: ${finaleCues.length} shells, ${plan.count} stars, ${instanceCount(plan)} instances; first launch at shot ${Math.min(...plan.data.filter((_, i) => i % 32 === 3)).toFixed(2)} s`);
console.log('finale event (append to the finale shot\'s "events" in shots/tokyo/poses/tower.json):');
console.log(JSON.stringify(finaleEvent));

// the Sumida shot: a slow drift up the west bank, low over the river; the barges are mid-river south-west of
// Skytree (which stands right of the bursts), alternating between two of them
const barges = [[-100, -200], [110, -430]];
const sumidaShells = onBeats(music, beatTime(SUMIDA_START_BEAT) - 4, sumidaCues.map((c, i) => ({ ...c, at: barges[i % 2] })));
const sumidaEvent = { t: -4, fireworks: { seed: 80, wind: [1.5, 0.5], shells: sumidaShells } };
const sumida = {
 name: 'sumida-fireworks', duration: 9.144, ease: 'inout', night: true,
 intent: 'Candidate extra shot: the Sumida river fireworks from barges near Skytree, their light on the water (16 beats from beat 80).',
 keys: [{ pos: [-560, 60, 330], yaw: 57, pitch: 11, fov: 60 }, { pos: [-500, 72, 285], yaw: 59, pitch: 12, fov: 60 }],
 events: [sumidaEvent],
};
writeFileSync(new URL('../shots/fireworks/sumida.poses.json', import.meta.url), JSON.stringify({ area: 'asakusa', shots: [sumida] }, null, 1));
console.log('sumida event (shot seconds from beat 80; poses in shots/fireworks/sumida.poses.json -> make-shots):');
console.log(JSON.stringify(sumidaEvent));
