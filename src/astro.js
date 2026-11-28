// Where the sun and the moon stand over Tokyo at a given moment, and how much of the moon is lit.
// Pure functions, no three.js: used by the browser (src/sky.js), by node tests (tools/test-astro.mjs) and by
// the bake (tools/bake-shots.mjs).
//
// Sun: the NOAA solar calculator's formulas (Meeus, Astronomical Algorithms, ch. 25 low precision): good to
// about 0.01 degrees in position, a minute in rise and set. Moon: Meeus ch. 47 with the largest terms of
// its series (19 in longitude, 13 in latitude, 18 in distance): about 0.05 degrees geocentric; corrected for
// parallax (up to a degree near the horizon) to where it stands seen from Tokyo. Phase: from the angle sun -
// moon - earth. Refraction: Saemundsson's formula, added to apparent altitudes.
//
// Angles in degrees. Azimuth: from north, clockwise (90 east). Times: JS Date or ms since 1970 (UTC).

const R = Math.PI / 180;
const sin = (d) => Math.sin(d * R), cos = (d) => Math.cos(d * R), tan = (d) => Math.tan(d * R);
const asin = (x) => Math.asin(Math.max(-1, Math.min(1, x))) / R, atan2 = (y, x) => Math.atan2(y, x) / R;
const wrap = (d) => ((d % 360) + 360) % 360;

// Julian day (UT) and Julian centuries since J2000. (TT - UT, about 69 s, is left out: 0.0004 degrees of sun.)
export const julian = (t) => +t / 86400000 + 2440587.5;
const centuries = (jd) => (jd - 2451545) / 36525;

// mean obliquity of the ecliptic, with nutation's main term
function obliquity(T) {
  const e0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  return e0 + 0.00256 * cos(125.04 - 1934.136 * T);
}
// ecliptic (longitude, latitude) to equatorial (right ascension, declination)
function equatorial(lambda, beta, eps) {
  const ra = wrap(atan2(sin(lambda) * cos(eps) - tan(beta) * sin(eps), cos(lambda)));
  const dec = asin(sin(beta) * cos(eps) + cos(beta) * sin(eps) * sin(lambda));
  return { ra, dec };
}
// Greenwich mean sidereal time, degrees
export function sidereal(jd) {
  const T = centuries(jd);
  return wrap(280.46061837 + 360.98564736629 * (jd - 2451545) + T * T * (0.000387933 - T / 38710000));
}
// equatorial to the local sky: altitude above the horizon and azimuth from north, clockwise
function horizontal(ra, dec, jd, lat, lon) {
  const H = sidereal(jd) + lon - ra;
  const alt = asin(sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(H));
  const az = wrap(atan2(sin(H), cos(H) * sin(lat) - tan(dec) * cos(lat)) + 180);
  return { alt, az };
}
// how much the air lifts something seen at true altitude h (degrees; Saemundsson, with the usual
// correction so that it is 0 at the zenith; held flat below -1 degree)
export function refraction(h) {
  const x = Math.max(h, -1);
  return (1.02 / Math.tan((x + 10.3 / (x + 5.11)) * R)) / 60 - 0.0019279;
}

// ---- the sun
export function sunEcliptic(t) {
  const T = centuries(julian(t));
  const L0 = wrap(280.46646 + T * (36000.76983 + T * 0.0003032));
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T)) + sin(2 * M) * (0.019993 - 0.000101 * T) + sin(3 * M) * 0.000289;
  const v = M + C, Rau = (1.000001018 * (1 - e * e)) / (1 + e * cos(v));
  const lambda = L0 + C - 0.00569 - 0.00478 * sin(125.04 - 1934.136 * T); // apparent longitude
  return { lambda: wrap(lambda), beta: 0, distance: Rau * 149597870.7, T };
}
// The sun seen from (lat, lon) at time t: { alt (refracted), altTrue, az, ra, dec, distance (km) }
export function sunPosition(t, lat, lon) {
  const jd = julian(t), s = sunEcliptic(t), eps = obliquity(s.T);
  const { ra, dec } = equatorial(s.lambda, 0, eps);
  const { alt, az } = horizontal(ra, dec, jd, lat, lon);
  return { alt: alt + refraction(alt), altTrue: alt, az, ra, dec, lambda: s.lambda, distance: s.distance };
}

// ---- the moon (Meeus ch. 47, largest terms). [D, M, M', F, coefficient]
const LON = [
  [0, 0, 1, 0, 6288774], [2, 0, -1, 0, 1274027], [2, 0, 0, 0, 658314], [0, 0, 2, 0, 213618], [0, 1, 0, 0, -185116],
  [0, 0, 0, 2, -114332], [2, 0, -2, 0, 58793], [2, -1, -1, 0, 57066], [2, 0, 1, 0, 53322], [2, -1, 0, 0, 45758],
  [0, 1, -1, 0, -40923], [1, 0, 0, 0, -34720], [0, 1, 1, 0, -30383], [2, 0, 0, -2, 15327], [0, 0, 1, 2, -12528],
  [0, 0, 1, -2, 10980], [4, 0, -1, 0, 10675], [0, 0, 3, 0, 10034], [4, 0, -2, 0, 8548],
];
const DIST = [
  [0, 0, 1, 0, -20905355], [2, 0, -1, 0, -3699111], [2, 0, 0, 0, -2955968], [0, 0, 2, 0, -569925], [0, 1, 0, 0, 48888],
  [0, 0, 0, 2, -3149], [2, 0, -2, 0, 246158], [2, -1, -1, 0, -152138], [2, 0, 1, 0, -170733], [2, -1, 0, 0, -204586],
  [0, 1, -1, 0, -129620], [1, 0, 0, 0, 108743], [0, 1, 1, 0, 104755], [2, 0, 0, -2, 10321], [0, 0, 1, -2, 79661],
  [4, 0, -1, 0, -34782], [0, 0, 3, 0, -23210], [4, 0, -2, 0, -21636],
];
const LAT = [
  [0, 0, 0, 1, 5128122], [0, 0, 1, 1, 280602], [0, 0, 1, -1, 277693], [2, 0, 0, -1, 173237], [2, 0, -1, 1, 55413],
  [2, 0, -1, -1, 46271], [2, 0, 0, 1, 32573], [0, 0, 2, 1, 17198], [2, 0, 1, -1, 9266], [0, 0, 2, -1, 8822],
  [2, -1, 0, -1, 8216], [2, 0, -2, -1, 4324], [2, 0, 1, 1, 4200],
];
export function moonEcliptic(t) {
  const T = centuries(julian(t));
  const Lp = 218.3164477 + 481267.88123421 * T - 0.0015786 * T * T;
  const D = 297.8501921 + 445267.1114034 * T - 0.0018819 * T * T;
  const M = 357.5291092 + 35999.0502909 * T - 0.0001536 * T * T;
  const Mp = 134.9633964 + 477198.8675055 * T + 0.0087414 * T * T;
  const F = 93.272095 + 483202.0175233 * T - 0.0036539 * T * T;
  const E = 1 - 0.002516 * T - 0.0000074 * T * T;
  const A1 = 119.75 + 131.849 * T, A2 = 53.09 + 479264.29 * T, A3 = 313.45 + 481266.484 * T;
  const arg = ([d, m, mp, f]) => d * D + m * M + mp * Mp + f * F;
  const ecc = (m) => (m === 0 ? 1 : Math.abs(m) === 1 ? E : E * E);
  let l = 0, r = 0, b = 0;
  for (const term of LON) l += term[4] * ecc(term[1]) * sin(arg(term));
  for (const term of DIST) r += term[4] * ecc(term[1]) * cos(arg(term));
  for (const term of LAT) b += term[4] * ecc(term[1]) * sin(arg(term));
  l += 3958 * sin(A1) + 1962 * sin(Lp - F) + 318 * sin(A2);
  b += -2235 * sin(Lp) + 382 * sin(A3) + 175 * sin(A1 - F) + 175 * sin(A1 + F) + 127 * sin(Lp - Mp) - 115 * sin(Lp + Mp);
  const nutation = -0.00478 * sin(125.04 - 1934.136 * T); // (main term, in longitude)
  return { lambda: wrap(Lp + l / 1e6 + nutation), beta: b / 1e6, distance: 385000.56 + r / 1000, T };
}
// The moon seen from (lat, lon) at time t: { alt (topocentric, refracted), altTrue (topocentric, unrefracted),
// az, distance (km), fraction (0 new .. 1 full), phase (0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter),
// waxing, elongation (degrees from the sun), radius (apparent angular radius, degrees) }
export function moonPosition(t, lat, lon) {
  const jd = julian(t), m = moonEcliptic(t), s = sunEcliptic(t), eps = obliquity(m.T);
  const { ra, dec } = equatorial(m.lambda, m.beta, eps);
  const geo = horizontal(ra, dec, jd, lat, lon);
  // parallax: the moon is 60 earth radii away; seen from the surface it stands lower than from the centre
  const hp = asin(6378.14 / m.distance);
  const altTrue = geo.alt - asin(sin(hp) * cos(geo.alt));
  // phase: the angle at the moon between the sun and the earth
  const elong = Math.acos(cos(m.beta) * cos(m.lambda - s.lambda)) / R;
  const i = wrap(atan2(s.distance * sin(elong), m.distance - s.distance * cos(elong)));
  const fraction = (1 + cos(i)) / 2;
  const ahead = wrap(m.lambda - s.lambda); // 0 new, 90 first quarter, 180 full, 270 last quarter
  return {
    alt: altTrue + refraction(altTrue), altTrue, az: geo.az, ra, dec, distance: m.distance,
    fraction, phase: ahead / 360, waxing: ahead < 180, elongation: elong, radius: asin(1737.4 / m.distance),
  };
}

// When a body crosses `h` degrees of altitude going up (rise) or down (set) on the local calendar day that
// contains t (offsetHours: the zone, +9 for Japan). altOf(t) gives the altitude. Returns ms or null.
export function crossings(altOf, t, h, offsetHours = 9) {
  const day = 86400000, zone = offsetHours * 3600000;
  const start = Math.floor((+t + zone) / day) * day - zone, step = 600000;
  const out = { rise: null, set: null };
  let t0 = start, a0 = altOf(t0) - h;
  for (let t1 = start + step; t1 <= start + day; t1 += step) {
    const a1 = altOf(t1) - h;
    if ((a0 < 0) !== (a1 < 0)) {
      // refine by bisection to a few seconds
      let lo = t1 - step, hi = t1, alo = a0;
      for (let k = 0; k < 12; k++) {
        const mid = (lo + hi) / 2, am = altOf(mid) - h;
        if ((alo < 0) === (am < 0)) { lo = mid; alo = am; } else hi = mid;
      }
      const at = (lo + hi) / 2;
      if (a0 < 0 && out.rise === null) out.rise = at;
      if (a0 >= 0 && out.set === null) out.set = at;
    }
    t0 = t1;
    a0 = a1;
  }
  return out;
}
// Sunrise and sunset (upper limb on the horizon: true altitude -0.833 with standard refraction), and the
// ends of civil (-6) and nautical (-12) twilight, for the local day containing t.
export function sunTimes(t, lat, lon, offsetHours = 9) {
  const alt = (x) => sunPosition(x, lat, lon).altTrue;
  const rs = crossings(alt, t, -0.833, offsetHours), civ = crossings(alt, t, -6, offsetHours), nau = crossings(alt, t, -12, offsetHours);
  return { sunrise: rs.rise, sunset: rs.set, civilDawn: civ.rise, civilDusk: civ.set, nauticalDawn: nau.rise, nauticalDusk: nau.set };
}
// Moonrise and moonset (upper limb, topocentric): topocentric altitude of the centre -(0.5667 + radius).
export function moonTimes(t, lat, lon, offsetHours = 9) {
  return crossings((x) => { const m = moonPosition(x, lat, lon); return m.altTrue + m.radius; }, t, -0.5667, offsetHours);
}

// ---- the sun's altitude to the game's day-night blend (setNight: 0 day, 0.6 the dusk key, 1 night)
// full day above +12; golden light down to the horizon; sunset at 0 near the dusk key; civil twilight to -6;
// nautical to -12; night below -15.
const KNOTS = [[12, 0], [3, 0.42], [-1, 0.6], [-6, 0.8], [-12, 0.96], [-15, 1]];
export function nightFromAltitude(alt) {
  if (alt >= KNOTS[0][0]) return 0;
  for (let i = 1; i < KNOTS.length; i++) {
    const [a1, t1] = KNOTS[i], [a0, t0] = KNOTS[i - 1];
    if (alt >= a1) { const k = (a0 - alt) / (a0 - a1); return t0 + (t1 - t0) * k; }
  }
  return 1;
}

// Everything about the sky at one moment in Japan, for the bake (tools/bake-shots.mjs) and anyone else who
// wants plain numbers: directions in the game's frame (+x east, +y up, +z south), angles in degrees.
// date 'YYYY-MM-DD', time 'HH:MM' (Japan, UTC+9).
export function skyAtMoment(date, time, lat, lon) {
  const [y, mo, d] = date.split('-').map(Number), [h, mi] = time.split(':').map(Number);
  const t = Date.UTC(y, mo - 1, d, h, mi) - 9 * 3600000;
  const dir = (az, alt) => {
    const a = az * R, e = alt * R;
    return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)].map((v) => Math.round(v * 1e5) / 1e5);
  };
  const s = sunPosition(t, lat, lon), m = moonPosition(t, lat, lon), r2 = (v) => Math.round(v * 100) / 100;
  const hours = h + mi / 60;
  return {
    date, time, utc: new Date(t).toISOString(),
    sun: { az: r2(s.az), alt: r2(s.alt), dir: dir(s.az, s.alt) },
    moon: { az: r2(m.az), alt: r2(m.alt), dir: dir(m.az, m.alt), fraction: r2(m.fraction), phase: r2(m.phase), waxing: m.waxing, radius: Math.round(m.radius * 1e4) / 1e4 },
    night: Math.round(nightFromAltitude(s.alt) * 1000) / 1000,
    lights: {
      late: r2(hours >= 22 ? (hours - 22) / 4 : hours < 2 ? (hours + 2) / 4 : hours < 5 ? 1 : hours < 7 ? 1 - (hours - 5) / 2 : 0),
      towers: s.alt < 1 && hours >= 12 ? 1 : s.alt < 1 ? 0.12 : 0,
    },
  };
}
