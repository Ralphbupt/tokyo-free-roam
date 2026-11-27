// Where the sun and the moon stand over Tokyo at a given moment, and how much of the moon is lit; at the end,
// the stars' frame (precession, sidereal time) and the planets Mercury to Saturn (src/stars.js draws them).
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

// ---- the stars' frame: J2000 equatorial directions to the local sky (for src/stars.js and the tests)
// Directions as unit vectors: equatorial (x to RA 0h, y to RA 6h, z to the north pole); local (x east, y up,
// z south), the game's frame. Matrices: 9 numbers, row by row (out = M v).
const mul3 = (a, b) => {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
};
// precession from the mean equator and equinox of J2000 to those of the date (IAU 1976: Lieske's zeta, z,
// theta; Meeus ch. 21). Proper motion is not here: tools/stars.mjs moves each star to 2026.0.
export function precessionMatrix(t) {
  const T = centuries(julian(t)), as = 1 / 3600;
  const zeta = (2306.2181 * T + 0.30188 * T * T + 0.017998 * T * T * T) * as;
  const z = (2306.2181 * T + 1.09468 * T * T + 0.018203 * T * T * T) * as;
  const th = (2004.3109 * T - 0.42665 * T * T - 0.041833 * T * T * T) * as;
  const Rz = (a) => [cos(a), -sin(a), 0, sin(a), cos(a), 0, 0, 0, 1];
  const Ry = (a) => [cos(a), 0, -sin(a), 0, 1, 0, sin(a), 0, cos(a)];
  return mul3(Rz(z), mul3(Ry(th), Rz(zeta)));
}
// the equator of date to the local sky at (lat, lon), by the mean sidereal time
export function horizonMatrix(t, lat, lon) {
  const lst = sidereal(julian(t)) + lon, cl = cos(lst), sl = sin(lst), cp = cos(lat), sp = sin(lat);
  return [-sl, cl, 0, cp * cl, cp * sl, sp, sp * cl, sp * sl, -cp];
}
// J2000 to the local sky (no refraction: src/stars.js adds it on the GPU)
export function starMatrix(t, lat, lon) {
  return mul3(horizonMatrix(t, lat, lon), precessionMatrix(t));
}
// a local direction to { alt, az } (degrees; azimuth from north, clockwise)
export function altAz(v) {
  return { alt: asin(v[1]), az: wrap(atan2(v[0], -v[2])) };
}
export const radec = (raDeg, decDeg) => [cos(decDeg) * cos(raDeg), cos(decDeg) * sin(raDeg), sin(decDeg)];
export const apply3 = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];

// ---- the planets, Mercury to Saturn: JPL's "Approximate Positions of the Planets" (E. M. Standish), table 1
// (Keplerian elements and rates on the J2000 ecliptic, fitted to 1800-2050): heliocentric errors of
// arcminutes at most (Saturn's the worst, 10'), well under a degree seen from the earth.
// https://ssd.jpl.nasa.gov/planets/approx_pos.html  [a au, e, I, L, long. perihelion, long. node] + rates / century
const ELEMENTS = {
  mercury: [[0.38709927, 0.20563593, 7.00497902, 252.2503235, 77.45779628, 48.33076593], [0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689, -0.12534081]],
  venus: [[0.72333566, 0.00677672, 3.39467605, 181.9790995, 131.60246718, 76.67984255], [0.0000039, -0.00004107, -0.0007889, 58517.81538729, 0.00268329, -0.27769418]],
  earth: [[1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0], [0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0]],
  mars: [[1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891], [0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343]],
  jupiter: [[5.202887, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909], [-0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106]],
  saturn: [[9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448], [-0.0012506, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794]],
};
// heliocentric position on the J2000 ecliptic, au
function heliocentric(name, T) {
  const [e0, r] = ELEMENTS[name];
  const [a, e, I, L, wbar, node] = e0.map((v, i) => v + r[i] * T);
  const w = wbar - node;
  let M = ((L - wbar) % 360 + 540) % 360 - 180;
  let E = M + (e / R) * sin(M);
  for (let k = 0; k < 8; k++) E -= (E - (e / R) * sin(E) - M) / (1 - e * cos(E));
  const xp = a * (cos(E) - e), yp = a * Math.sqrt(1 - e * e) * sin(E);
  const cw = cos(w), sw = sin(w), cn = cos(node), sn = sin(node), ci = cos(I), si = sin(I);
  return [
    (cw * cn - sw * sn * ci) * xp + (-sw * cn - cw * sn * ci) * yp,
    (cw * sn + sw * cn * ci) * xp + (-sw * sn + cw * cn * ci) * yp,
    sw * si * xp + cw * si * yp,
  ];
}
// apparent visual magnitude from the distances (au) and the phase angle i (degrees): the Astronomical Almanac's
// formulas before 2018 (Hilton 2005); Saturn's rings by their tilt to us (B, from the planet's pole)
const MAGNITUDE = {
  mercury: (i) => -0.42 + 0.038 * i - 0.000273 * i * i + 0.000002 * i * i * i,
  venus: (i) => -4.4 + 0.0009 * i + 0.000239 * i * i - 0.00000065 * i * i * i,
  mars: (i) => -1.52 + 0.016 * i,
  jupiter: (i) => -9.4 + 0.005 * i,
  saturn: (i) => -8.88 + 0.044 * i,
};
export const PLANETS = ['mercury', 'venus', 'mars', 'jupiter', 'saturn'];
// Geocentric directions (J2000 equatorial unit vectors, as the stars), magnitudes and distances at time t.
// (Light time, aberration and nutation left out: hundredths of a degree.)
export function planetPositions(t) {
  const T = centuries(julian(t)), eps = 23.43928;
  const earth = heliocentric('earth', T);
  return PLANETS.map((name) => {
    const p = heliocentric(name, T), g = [p[0] - earth[0], p[1] - earth[1], p[2] - earth[2]];
    const delta = Math.hypot(...g), rs = Math.hypot(...p), re = Math.hypot(...earth);
    const phase = Math.acos(Math.max(-1, Math.min(1, (rs * rs + delta * delta - re * re) / (2 * rs * delta)))) / R;
    const dir = [g[0] / delta, (g[1] * cos(eps) - g[2] * sin(eps)) / delta, (g[1] * sin(eps) + g[2] * cos(eps)) / delta];
    let mag = MAGNITUDE[name](phase) + 5 * Math.log10(rs * delta);
    if (name === 'saturn') {
      const pole = [cos(83.537) * cos(40.589), cos(83.537) * sin(40.589), sin(83.537)]; // (IAU, J2000)
      const sB = Math.abs(pole[0] * dir[0] + pole[1] * dir[1] + pole[2] * dir[2]);
      mag += -2.6 * sB + 1.25 * sB * sB;
    }
    return { name, dir, mag, distance: delta, phase };
  });
}
