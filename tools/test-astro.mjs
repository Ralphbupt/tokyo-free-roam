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
//  [M21]  Meeus, example 21.b: theta Persei, J2000 to 2028 Nov 13.19 TD, with its proper motion.
//  [M13]  Meeus, example 13.b: Venus seen from the USNO, Washington, 1987 Apr 10 19:21 UT.
//  [JPL]  JPL Horizons (DE441 and the satellite solutions), observer table, site 139.7414 E 35.6581 N 0 m,
//         QUANTITIES 4,9 (apparent azimuth and elevation, airless; visual magnitude), queried 2026-11-28 via
//         https://ssd.jpl.nasa.gov/api/horizons.api.
//  [HIP]  Hipparcos (new reduction, van Leeuwen 2007) J2000 positions and proper motions, as SIMBAD lists them,
//         for Sirius, Vega, Polaris, Betelgeuse; turned into the local sky by REF below, an independent
//         rigorous calculation (Meeus 21.4 precession in RA/Dec, nutation's main terms, annual aberration,
//         apparent sidereal time, ch. 13 spherical trigonometry), written for this test and sharing no code with
//         src/astro.js's matrices. (The USNO's celestial navigation service, which tabulates stars for a place
//         and time, could not be reached from here.)
import { sunPosition, moonPosition, moonEcliptic, sunEcliptic, sunTimes, moonTimes, precessionMatrix, horizonMatrix, starMatrix, apply3, altAz, radec, planetPositions } from '../src/astro.js';
import { readFileSync } from 'node:fs';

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

// ---- the stars' frame and the planets (src/stars.js draws with starMatrix and planetPositions)
const jdMs = (jd) => (jd - 2440587.5) * 86400000;
const sep = (a1, d1, a2, d2) => {
  const r = Math.PI / 180;
  const c = Math.sin(d1 * r) * Math.sin(d2 * r) + Math.cos(d1 * r) * Math.cos(d2 * r) * Math.cos((a1 - a2) * r);
  return (Math.acos(Math.min(1, c)) * 180) / Math.PI;
};
const toRaDec = (v) => ({ ra: ((Math.atan2(v[1], v[0]) * 180) / Math.PI + 360) % 360, dec: (Math.asin(v[2]) * 180) / Math.PI });
{
  // [M21] theta Persei: proper motion +0.03425 s and -0.0895" a year
  const jd = 2462088.69, years = (jd - 2451545) / 365.25;
  const ra0 = (2 + 44 / 60 + 11.986 / 3600) * 15 + (0.03425 * 15 * years) / 3600, dec0 = 49 + 13 / 60 + 42.48 / 3600 - (0.0895 * years) / 3600;
  const p = toRaDec(apply3(precessionMatrix(jdMs(jd - 69.2 / 86400)), radec(ra0, dec0)));
  check('M21 theta Persei 2028 precessed (separation from the book)', sep(p.ra, p.dec, (2 + 46 / 60 + 11.331 / 3600) * 15, 49 + 20 / 60 + 54.54 / 3600), 0, 0.001);
}
{
  // [M13] the horizon transform. The book uses the apparent sidereal time (nutation in RA, -0.2317 s here);
  // horizonMatrix the mean one, so the instant is shifted by that much for the comparison.
  const t = Date.UTC(1987, 3, 10, 19, 21, 0) + 231.7 / 1.0027379;
  const v = apply3(horizonMatrix(t, 38 + 55 / 60 + 17 / 3600, -(77 + 3 / 60 + 56 / 3600)), radec((23 + 9 / 60 + 16.641 / 3600) * 15, -(6 + 43 / 60 + 11.61 / 3600)));
  const a = altAz(v);
  check('M13 Venus altitude', a.alt, 15.1249, 0.003);
  check('M13 Venus azimuth (book: 68.0337 from the south)', a.az, 248.0337, 0.003);
}
// [JPL] planets: [JST, [az, alt, mag] for Mercury, Venus, Mars, Jupiter, Saturn]
const HORIZONS = [
  ['2026-11-28T17:30', [[267.357282, -23.571578, -0.665], [287.108994, -37.092416, -4.884], [0.915842, -41.10071, 0.528], [6.842892, -40.717224, -2.172], [130.214826, 43.025273, 0.596]]],
  ['2026-11-28T21:00', [[314.225031, -63.484366, -0.667], [4.414964, -63.544669, -4.883], [56.072859, -19.842594, 0.52], [59.352674, -16.534955, -2.173], [210.682142, 51.059578, 0.596]]],
  ['2026-12-10T05:00', [[109.679394, -8.142689, -0.689], [121.316874, 21.2498, -4.803], [181.351341, 66.407578, 0.322], [201.724592, 66.275184, -2.254], [315.944744, -44.075205, 0.648]]],
  ['2027-07-15T22:00', [[354.869738, -33.491944, 0.352], [340.304645, -28.730772, -3.9], [268.834187, 2.139905, 1.144], [297.3214, -13.538018, -1.758], [65.864807, -17.389517, 0.55]]],
];
let worstPlanet = 0;
for (const [when, rows] of HORIZONS) {
  const t = jst(`${when}:00`), M = starMatrix(t, LAT, LON), ps = planetPositions(t);
  ps.forEach((p, k) => {
    const a = altAz(apply3(M, p.dir)), [az, alt, mag] = rows[k];
    const off = sep(a.az, a.alt, az, alt);
    worstPlanet = Math.max(worstPlanet, off);
    check(`JPL ${when} ${p.name} position (az ${a.az.toFixed(2)} alt ${a.alt.toFixed(2)})`, off, 0, 0.25);
    check(`JPL ${when} ${p.name} magnitude`, p.mag, mag, 0.3, ' mag');
  });
}
console.log(`     planets: worst position error ${worstPlanet.toFixed(3)} degrees against Horizons`);
// the order of brightness that matters on screen: Venus, then Jupiter, brighter than everything else
{
  const ps = planetPositions(jst('2026-12-10T05:00:00')), m = Object.fromEntries(ps.map((p) => [p.name, p.mag]));
  check('Venus brightest, Jupiter next', m.venus < m.jupiter && m.jupiter < Math.min(m.mars, m.saturn, m.mercury) ? 1 : 0, 1, 0, '');
}
// [HIP] stars, through the game's own data (public/stars.bin) and matrices, against REF
{
  const R = Math.PI / 180, S = (x) => Math.sin(x * R), C = (x) => Math.cos(x * R);
  // REF: J2000 (ra, dec, mas/yr pmRA*cos dec, pmDec) to apparent altitude and azimuth at t
  const REF = (ra0, dec0, pmra, pmdec, t, lat, lon) => {
    const jd = t / 86400000 + 2440587.5, T = (jd - 2451545) / 36525, years = (jd - 2451545) / 365.25;
    let a = ra0 + (pmra * years) / 3600000 / C(dec0), d = dec0 + (pmdec * years) / 3600000;
    // precession (Meeus 21.4)
    const z1 = (2306.2181 * T + 0.30188 * T * T + 0.017998 * T ** 3) / 3600, z2 = (2306.2181 * T + 1.09468 * T * T + 0.018203 * T ** 3) / 3600;
    const th = (2004.3109 * T - 0.42665 * T * T - 0.041833 * T ** 3) / 3600;
    const A = C(d) * S(a + z1), B = C(th) * C(d) * C(a + z1) - S(th) * S(d), Cc = S(th) * C(d) * C(a + z1) + C(th) * S(d);
    a = (Math.atan2(A, B) / R + z2 + 360) % 360;
    d = Math.asin(Cc) / R;
    // nutation, main terms (Meeus 22), and annual aberration (Meeus 23.3, circular-orbit form)
    const om = 125.04452 - 1934.136261 * T, Ls = 280.4665 + 36000.7698 * T, Lm = 218.3165 + 481267.8813 * T;
    const dpsi = (-17.2 * S(om) - 1.32 * S(2 * Ls) - 0.23 * S(2 * Lm) + 0.21 * S(2 * om)) / 3600;
    const deps = (9.2 * C(om) + 0.57 * C(2 * Ls) + 0.1 * C(2 * Lm) - 0.09 * C(2 * om)) / 3600;
    const eps = 23.43929 - (46.815 * T) / 3600 + deps;
    let da = (C(eps) + S(eps) * S(a) * Math.tan(d * R)) * dpsi - C(a) * Math.tan(d * R) * deps;
    let dd = S(eps) * C(a) * dpsi + S(a) * deps;
    const sun = sunEcliptic(t).lambda, k = 20.49552 / 3600;
    da += (-k * (C(a) * C(sun) * C(eps) + S(a) * S(sun))) / C(d);
    dd += -k * (C(sun) * C(eps) * (Math.tan(eps * R) * C(d) - S(a) * S(d)) + C(a) * S(d) * S(sun));
    a += da;
    d += dd;
    // apparent sidereal time (Meeus 12.4 + the equation of the equinoxes), hour angle, horizon
    const gmst = 280.46061837 + 360.98564736629 * (jd - 2451545) + 0.000387933 * T * T - (T * T * T) / 38710000;
    const H = gmst + dpsi * C(eps) + lon - a;
    const alt = Math.asin(S(lat) * S(d) + C(lat) * C(d) * C(H)) / R;
    const az = (Math.atan2(S(H), C(H) * S(lat) - Math.tan(d * R) * C(lat)) / R + 180 + 360) % 360;
    return { alt, az };
  };
  const STARS = {
    Sirius: [101.28715533, -16.71611586, -546.01, -1223.07],
    Vega: [279.23473479, 38.78368896, 200.94, 286.23],
    Polaris: [37.95456067, 89.26410897, 44.48, -11.85],
    Betelgeuse: [88.79293899, 7.40706399, 27.54, 11.3],
  };
  const buf = readFileSync(new URL('../public/stars.bin', import.meta.url)), n = buf.readUInt32LE(4);
  const cat = [];
  for (let i = 0; i < n; i++) {
    const o = 8 + i * 8, v = [buf.readInt16LE(o), buf.readInt16LE(o + 2), buf.readInt16LE(o + 4)].map((x) => x / 32767), l = Math.hypot(...v);
    cat.push({ v: v.map((x) => x / l), mag: buf.readUInt8(o + 6) / 40 - 2 });
  }
  check('stars.bin: naked-eye catalogue (stars)', n > 1500 && n < 9200 ? 1 : 0, 1, 0, '');
  let worst = 0;
  for (const when of ['2026-11-28T21:00', '2026-11-28T23:00', '2027-08-03T22:00', '2026-12-10T05:00']) {
    const t = jst(`${when}:00`), M = starMatrix(t, LAT, LON);
    for (const [name, [ra, dec, pmra, pmdec]] of Object.entries(STARS)) {
      const ref = REF(ra, dec, pmra, pmdec, t, LAT, LON);
      // the catalogue entry: the bright star nearest the J2000 position
      const want = radec(ra, dec);
      const star = cat.filter((c) => c.mag < 2.2).reduce((b, c) => (c.v[0] * want[0] + c.v[1] * want[1] + c.v[2] * want[2] > b.v[0] * want[0] + b.v[1] * want[1] + b.v[2] * want[2] ? c : b));
      const got = altAz(apply3(M, star.v));
      const off = sep(got.az, got.alt, ref.az, ref.alt);
      worst = Math.max(worst, off);
      if (ref.alt > -5) check(`HIP ${when} ${name} (alt ${got.alt.toFixed(2)} az ${got.az.toFixed(2)})`, off, 0, 0.02);
    }
  }
  console.log(`     stars: worst position error ${worst.toFixed(4)} degrees against REF (before refraction, which the GPU adds)`);
  // published facts: Polaris stands within 0.75 degrees of the pole, so at Tokyo's latitude and due north
  const pol = altAz(apply3(starMatrix(jst('2026-11-28T21:00:00'), LAT, LON), radec(...STARS.Polaris.slice(0, 2))));
  check('Polaris altitude about the latitude', pol.alt, LAT, 0.75);
  check('Polaris due north', angleDiff(pol.az, 0), 0, 0.95);
  // Sirius at its highest: 90 - 35.66 - 16.75 = 37.6 degrees (dec of date about -16.75)
  let top = -90;
  for (let k = 0; k < 24 * 60; k++) top = Math.max(top, altAz(apply3(starMatrix(jst('2026-11-28T12:00:00') + k * 60000, LAT, LON), radec(...STARS.Sirius.slice(0, 2)))).alt);
  check('Sirius culmination altitude', top, 90 - LAT - 16.75, 0.05);
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
