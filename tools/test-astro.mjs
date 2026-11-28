// Checks src/astro.js against published figures.   node tools/test-astro.mjs
//
// References (all fetched or worked in the book, none computed with this code):
//  [M25]  Meeus, Astronomical Algorithms (2nd ed.), example 25.a: the sun on 1992 Oct 13, 0h TD.
//  [M47]  Meeus, example 47.a: the moon on 1992 Apr 12, 0h TD.
//  [NAOJ] National Astronomical Observatory of Japan, 暦計算室 "日の出入り" and "月の出入り" tables for Tokyo
//         (35.6581 N, 139.7414 E, 0 m), https://eco.mtk.nao.ac.jp/koyomi/dni/2026/s13MM.html and m1311.html,
//         read 2026-11-27. Times to the minute, azimuths and altitudes to 0.1 degree.
//  [ECL]  2026 eclipses (NASA eclipse catalogue, from memory: total lunar 2026-03-03 11:33 UT, total solar
//         2026-08-12 17:46 UT; gamma -0.376 and 0.898): at greatest eclipse the moon is opposite / in line
//         with the sun in longitude, and off the ecliptic by about gamma x the moon's parallax.
import { sunPosition, moonPosition, moonEcliptic, sunEcliptic, sunTimes, moonTimes } from '../src/astro.js';

const LAT = 35.6581, LON = 139.7414;
let failed = 0;
const jst = (s) => Date.parse(s + '+09:00');
const hm = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(11, 16);
const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
function check(name, got, want, tol, unit = '°') {
  const off = typeof want === 'number' ? Math.abs(got - want) : 0;
  const ok = off <= tol;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${typeof got === 'number' ? got.toFixed(3) : got} vs ${want} (off ${off.toFixed(3)}${unit}, allowed ${tol})`);
}
const minutes = (ms, hhmm, day) => (ms - jst(`${day}T${hhmm}:00`)) / 60000;

// ---- [M25]  (TD - UT was about 59 s in 1992: 0.0007 degrees of sun, ignored)
{
  const t = Date.UTC(1992, 9, 13) - 59000;
  const s = sunEcliptic(t);
  check('M25 sun apparent longitude', s.lambda, 199.90988, 0.01);
  const p = sunPosition(t, 0, 0);
  check('M25 sun declination', p.dec, -7.78507, 0.01);
  check('M25 sun right ascension', p.ra, 198.38083, 0.01);
}
// ---- [M47]
{
  const t = Date.UTC(1992, 3, 12) - 59000;
  const m = moonEcliptic(t);
  check('M47 moon longitude', m.lambda, 133.162655, 0.05);
  check('M47 moon latitude', m.beta, -3.229126, 0.05);
  check('M47 moon distance', m.distance, 368409.7, 300, ' km');
}
// ---- [NAOJ] the sun in Tokyo: rise, set (minutes), their azimuths, the noon altitude
const SUN = [
  ['2026-06-01', '04:27', 61.9, 76.4, '18:51', 298.3],
  ['2026-06-21', '04:25', 60.0, 77.8, '19:00', 300.0],
  ['2026-11-01', '06:02', 107.1, 40.0, '16:46', 252.7],
  ['2026-11-15', '06:16', 112.2, 35.9, '16:35', 247.7],
  ['2026-11-27', '06:28', 115.6, 33.3, '16:29', 244.3],
  ['2026-11-30', '06:31', 116.2, 32.7, '16:28', 243.7],
  ['2026-12-01', '06:32', 116.4, 32.6, '16:28', 243.5],
  ['2026-12-22', '06:47', 118.6, 30.9, '16:32', 241.4],
];
for (const [day, rise, riseAz, noonAlt, set, setAz] of SUN) {
  const times = sunTimes(jst(`${day}T12:00:00`), LAT, LON);
  check(`NAOJ ${day} sunrise ${hm(times.sunrise)}`, minutes(times.sunrise, rise, day), 0, 1.5, ' min');
  check(`NAOJ ${day} sunset ${hm(times.sunset)}`, minutes(times.sunset, set, day), 0, 1.5, ' min');
  check(`NAOJ ${day} sunrise azimuth`, sunPosition(times.sunrise, LAT, LON).az, riseAz, 0.3);
  check(`NAOJ ${day} sunset azimuth`, sunPosition(times.sunset, LAT, LON).az, setAz, 0.3);
  let top = -90;
  for (let k = 0; k < 24 * 60; k++) top = Math.max(top, sunPosition(jst(`${day}T00:00:00`) + k * 60000, LAT, LON).alt);
  check(`NAOJ ${day} noon altitude`, top, noonAlt, 0.15);
}
// the spring equinox noon (90 - 35.66 = 54.3, a little over since the equinox falls at 23:46 JST on the 20th)
{
  let top = -90;
  for (let k = 0; k < 24 * 60; k++) top = Math.max(top, sunPosition(jst('2026-03-20T00:00:00') + k * 60000, LAT, LON).alt);
  check('equinox 2026-03-20 noon altitude', top, 54.3, 0.3);
}
// ---- [NAOJ] the moon in Tokyo, November 2026: rise and set (minutes), azimuths; altitude at transit
const MOON = [
  ['2026-11-01', '22:30', 64.5, '12:15', 297.9],
  ['2026-11-09', '06:02', 115.1, '16:11', 242.8],
  ['2026-11-17', '12:15', 108.7, '23:10', 254.1],
  ['2026-11-24', '15:49', 59.8, '05:46', 298.2],
  ['2026-11-27', '19:01', 57.9, '09:17', 303.3],
  ['2026-11-30', '22:39', 76.6, '11:26', 286.8],
];
for (const [day, rise, riseAz, set, setAz] of MOON) {
  const times = moonTimes(jst(`${day}T12:00:00`), LAT, LON);
  check(`NAOJ ${day} moonrise ${hm(times.rise)}`, minutes(times.rise, rise, day), 0, 4, ' min');
  check(`NAOJ ${day} moonset ${hm(times.set)}`, minutes(times.set, set, day), 0, 4, ' min');
  check(`NAOJ ${day} moonrise azimuth`, moonPosition(times.rise, LAT, LON).az, riseAz, 0.8);
  check(`NAOJ ${day} moonset azimuth`, moonPosition(times.set, LAT, LON).az, setAz, 0.8);
}
check('NAOJ 2026-11-24 23:22 moon transit altitude', moonPosition(jst('2026-11-24T23:22:00'), LAT, LON).alt, 79.6, 0.6);
check('NAOJ 2026-11-17 17:39 moon transit altitude', moonPosition(jst('2026-11-17T17:39:00'), LAT, LON).alt, 39.9, 0.6);
check('NAOJ 2026-11-24 23:22 moon azimuth (due south)', angleDiff(moonPosition(jst('2026-11-24T23:22:00'), LAT, LON).az, 180), 0, 2);

// ---- phases: the full and new moons around now, found by the algorithm, and the eclipses
// (full and new moon are defined by longitude: the moon 180 / 0 degrees ahead of the sun)
function phaseAt(from, days, target) {
  let prev = null;
  for (let k = 0; k < days * 24 * 60; k++) {
    const t = from + k * 60000, d = ((moonPosition(t, LAT, LON).phase * 360 - target + 540) % 360) - 180;
    if (prev !== null && prev < 0 && d >= 0) return t;
    prev = d;
  }
  return NaN;
}
const full = phaseAt(jst('2026-11-20T00:00:00'), 10, 180), fresh = phaseAt(jst('2026-12-04T00:00:00'), 10, 0);
console.log(`     full moon by this code: ${new Date(full + 9 * 3600000).toISOString().slice(0, 16)} JST; new moon: ${new Date(fresh + 9 * 3600000).toISOString().slice(0, 16)} JST`);
check('full moon falls on 2026-11-24 JST', new Date(full + 9 * 3600000).getUTCDate(), 24, 0, ' d');
check('new moon falls on 2026-12-09 JST', new Date(fresh + 9 * 3600000).getUTCDate(), 9, 0, ' d');
check('NAOJ moon age 14.8 on 11-24: lit fraction', moonPosition(jst('2026-11-24T12:00:00'), LAT, LON).fraction, 0.99, 0.02, '');
check('NAOJ moon age 7.8 on 11-17 (first quarter): lit fraction', moonPosition(jst('2026-11-17T12:00:00'), LAT, LON).fraction, 0.5, 0.1, '');
check('11-17 waxing', moonPosition(jst('2026-11-17T12:00:00'), LAT, LON).waxing ? 1 : 0, 1, 0, '');
check('11-30 waning', moonPosition(jst('2026-11-30T12:00:00'), LAT, LON).waxing ? 1 : 0, 0, 0, '');
{
  const t = Date.UTC(2026, 2, 3, 11, 33), m = moonEcliptic(t), s = sunEcliptic(t);
  check('ECL total lunar eclipse 2026-03-03: moon opposite the sun', angleDiff(m.lambda, s.lambda + 180), 0, 0.3);
  // gamma -0.376 (moon's centre 0.376 earth radii from the shadow axis): latitude about 0.376 x 0.95 = 0.36
  check('ECL ... latitude from gamma', Math.abs(m.beta), 0.36, 0.1);
}
{
  const t = Date.UTC(2026, 7, 12, 17, 46), m = moonEcliptic(t), s = sunEcliptic(t);
  check('ECL total solar eclipse 2026-08-12: moon on the sun (longitude)', angleDiff(m.lambda, s.lambda), 0, 0.3);
  // gamma 0.898 (the shadow axis passes 0.898 earth radii from the centre: Greenland, Iceland, Spain): about 0.85
  check('ECL ... latitude from gamma', Math.abs(m.beta), 0.85, 0.12);
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
