// The mecha film's choreography: six shots, about 30 s, dusk into night. tools/mecha-film.mjs turns this into
// the game's shot files (shots/mecha/), checks and draws it, and bakes it for Blender.
//
// Per shot:
//   area      the district file it is recorded in (one district per shot: a recording streams no other)
//   film      [from, to] seconds of the film; duration is their difference; cuts fall on the score's beats
//   night     the recorder's `night` (src/recorder.js): 0..1 dusk held at that point of the blend, true night
//   mecha     the flyer's path (src/mecha-path.js): keys [t, x, y, z] of the eye (the mecha's centre is 1.15 m
//             lower), yaw [t, degrees] where it faces at a hover, unfold: when it appears and unfolds
//   camera    generators of shot time t and the mecha M (M.eye(t), M.centre(t), M.vel(t), M.heading(t)):
//             pos, look (a point it looks at), fov (vertical degrees), roll (radians); smooth: a Gaussian
//             of that many seconds over position and aim (smoothLook: over the aim alone)
//   events    the recorder's events (fireworks); music: what the score does under it (tools/mecha_score.py)
// Coordinates: metres, +x east, +y up, +z south, in the district's frame (public/cities/<area>.json).

import { spline } from '../src/mecha-path.js';

export const FILM = {
  fps: 30,
  size: [960, 540],
  length: 30,
  bpm: 192, // a bar of 4/4 is 1.25 s: every shot after the first is 4 bars, the first 3.2 (a free riser)
  title: {
    text: '東京機巧',
    // on black after the picture (assemble.mjs title.tail), on the last chord; the credits small at the foot
    tail: 1.8,
    fade: 0.5, // (the picture's fade into the card: 27.7-28.2 s)
    at: 28.375, // the words come up on the last chord, two beats after the bar at 27.75
    lines: [['東京機巧', 0.15, 0.33], ['TOKYO  MECHA', 0.04, 0.56], ['tokyo.liko.page', 0.03, 0.67], ['出典：国土交通省 Project PLATEAU　·　© OpenStreetMap contributors　·　manhattan-free-roam, MIT License', 0.024, 0.9]],
    glyphs: { '©': '/System/Library/Fonts/Helvetica.ttc' }, // (Hiragino draws © as a dot; assemble.mjs draws it in Helvetica)
  },
};

const D2R = Math.PI / 180;
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ss = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const add = (a, b) => a.map((v, i) => v + b[i]);
// a point `r` metres from c on compass bearing `deg`, at height y
const polar = (c, deg, r, y) => [c[0] + r * Math.sin(deg * D2R), y, c[2] - r * Math.cos(deg * D2R)];
// an offset in a heading's frame: right, up, forward (metres)
const rel = (p, h, [right, up, fwd]) => [p[0] + right * Math.cos(h) + fwd * Math.sin(h), p[1] + up, p[2] + right * Math.sin(h) - fwd * Math.cos(h)];
// a keyed curve for camera parameters: [[t, v], ...], a natural cubic spline through them (smooth in its
// first and second derivative), held at the end values outside the keys
const keyed = (keys) => {
  if (keys.length < 2) return () => keys[0][1];
  const f = spline(keys.map((k) => k[0]), keys.map((k) => k[1])).f, t0 = keys[0][0], t1 = keys[keys.length - 1][0];
  return (t) => f(clamp(t, t0, t1));
};
// a lagging follower: position chases target(t) with a time constant of tau seconds (a critically damped
// spring), integrated from t0 (sampled once into a table: the camera generators are pure functions of t).
// The spring's steady lag (2 tau times the target's velocity) is led out, so on a straight it sits where the
// target says; it only swings wide and catches up when the target turns or changes speed.
function lagged(target, tau, t0 = -2, t1 = 9) {
  const rate = 480, table = [];
  const goal = (t) => { const g = target(t), a = target(t - 0.01), b = target(t + 0.01); return g.map((v, c) => v + 2 * tau * (b[c] - a[c]) / 0.02); };
  let p = goal(t0), v = target(t0 + 0.01).map((b, c) => (b - target(t0 - 0.01)[c]) / 0.02);
  const w = 1 / tau;
  for (let i = 0; i <= (t1 - t0) * rate; i++) {
    const t = t0 + i / rate, g = goal(t), dt = 1 / rate;
    const a = g.map((gv, c) => w * w * (gv - p[c]) - 2 * w * v[c]);
    v = v.map((vv, c) => vv + a[c] * dt);
    p = p.map((pv, c) => pv + v[c] * dt);
    table.push(p);
  }
  return (t) => {
    const f = clamp((t - t0) * rate, 0, table.length - 1), i = Math.floor(f), u = f - i;
    return mix(table[i], table[Math.min(i + 1, table.length - 1)], u);
  };
}
// the point to aim at so that `subject` lands at screen position ndc [x, y] (-1..1, y up) for a camera at `cam`
// with vertical fov `fov` degrees (FILM.size's aspect)
function aimFor(cam, subject, [x, y], fov) {
  const d = subject.map((v, i) => v - cam[i]), D = Math.hypot(...d), f = d.map((v) => v / D);
  const r = [-f[2], 0, f[0]].map((v, _, a) => v / Math.hypot(a[0], a[2])); // right (horizontal)
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const tv = Math.tan((fov * D2R) / 2), th = tv * (FILM.size[0] / FILM.size[1]);
  return subject.map((v, i) => v - r[i] * x * D * th - u[i] * y * D * tv);
}
// A route of straights and circular arcs at an even speed, as path keys every `step` seconds:
// route([x, z], bearing, [['line', metres] | ['arc', radius, degrees (+ right, - left)], ...], seconds, y(t))
function route(start, bearing, parts, seconds, y, step = 0.25) {
  const pts = [[0, start[0], start[1]]];
  let x = start[0], z = start[1], h = bearing * D2R, s = 0;
  for (const [kind, a, b] of parts) {
    const n = Math.max(2, Math.ceil((kind === 'line' ? a : Math.abs(a * b * D2R)) / 2));
    for (let i = 0; i < n; i++) {
      if (kind === 'line') { x += Math.sin(h) * a / n; z -= Math.cos(h) * a / n; s += a / n; }
      else { const dh = (b * D2R) / n, len = Math.abs(a * dh); x += Math.sin(h + dh / 2) * len; z -= Math.cos(h + dh / 2) * len; h += dh; s += len; }
      pts.push([s, x, z]);
    }
  }
  const keys = [];
  for (let t = 0; t <= seconds + 1e-9; t += step) {
    const want = (t / seconds) * s;
    let i = 1;
    while (i < pts.length - 1 && pts[i][0] < want) i++;
    const u = (want - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0] || 1);
    keys.push([Math.round(t * 1000) / 1000, lerp(pts[i - 1][1], pts[i][1], u), y(t), lerp(pts[i - 1][2], pts[i][2], u)]);
  }
  return keys;
}
const memo = (make) => { let f = null; return (t, M) => (f ||= make(M))(t, M); };

// ---------------------------------------------------------------- 1. Shibuya, the Scramble: it unfolds
// Dusk, over the Scramble, 18 m up, the big screens of the square behind it (the 31 m screen on the west side
// of the square faces east, straight at the camera). The camera hangs level with its chest, east of it, clear
// of the poles and the trees; it unfolds in a ring of light at 0.35 s and the camera pushes in on its face
// and chest as the visor and the core come up (70 % of the frame), then it launches straight at the lens
// and over it, out of the top of the frame on the cut.
const S1_AT = [-52, 17.85, 748]; // where it hangs (its centre)
const S1_FROM = 97; // the camera's bearing from it (east, a little south)
const S1_D = keyed([[0, 15.5], [0.5, 15], [2.0, 11.5], [3.05, 9.2], [3.4, 8.9], [4.0, 10.2]]);
const S1_CAM = (t) => polar(S1_AT, lerp(S1_FROM + 26, S1_FROM, ss(0, 3.1, t)), S1_D(t), lerp(16.2, 16.9, ss(0, 3, t)) - 0.5 * ss(3.45, 4.1, t)); // (a slow arc round it while it pushes in)
const S1 = {
  name: 'mecha-01-unfold',
  area: 'shibuya',
  film: [0, 4],
  night: 0.68,
  intent: 'Unfolds in mid-air over the Scramble, the big screens behind; the camera pushes in on its face and chest; it launches over the lens.',
  music: 'riser: a filtered pulse that opens up, a rising sweep, the unfold chime at the flash; a hit and a whoosh into the drop at the cut',
  mecha: {
    keys: [[0, -52, 18.7, 748], [1.5, -52, 19.0, 748], [3.05, -51.8, 19.25, 748.1], [3.4, -50.4, 19.6, 748.2], [3.7, -46.4, 20.4, 748.4], [3.95, -41.0, 21.5, 748.6], [4.15, -35.5, 22.8, 748.8], [4.35, -29.5, 24.2, 749.0]],
    yaw: [[0, 97], [4, 97]],
    unfold: 0.35,
  },
  camera: {
    smooth: 0.08,
    smoothLook: 0.1,
    pos: (t) => S1_CAM(t),
    // on its chest, the face high in the frame; once it launches the aim stays put and it flies out of the top
    look: (t, M) => mix(add(M.centre(Math.min(t, 3.25)), [0, 0.35, 0]), add(S1_AT, [0, 1.2, 0]), ss(3.25, 3.85, t)),
    fov: keyed([[0, 46], [1.5, 42], [3.25, 36], [3.65, 40], [4, 48]]),
    roll: (t) => -0.05 * Math.sin(Math.PI * ss(0, 3.35, t)) + 0.08 * ss(3.55, 4.1, t),
    shake: (t) => 0.5 * Math.exp(-(((t - 0.45) / 0.18) ** 2)) + 1.4 * ss(3.55, 4.0, t),
  },
  fx: { rim: [0.5, 0.7, 1.0], key: [0.75, 0.62, 0.5], keyFrom: [-0.6, 0.55, -0.4], screens: 0.72 }, // (screens: the big screens a little down, under the mecha)
};

// ---------------------------------------------------------------- 2. Shibuya, Meiji-dori: the dash
// North up Meiji-dori from the end of the bend by the station (south of it the road runs under a building), 7 m up, low over the evening traffic, weaving between the
// lanes and banking through the bend; the camera 3 m up on a wide lens flies backwards ahead of it, the street
// trees, lamps and signals streaking past close; it closes and overtakes the camera close on its left at 2.5 s,
// the camera whips round after it and it pulls away up the straight (ending short of the Miyashita footbridge).
// Meiji-dori's middle (between its two one-way carriageways, the trees on its kerbs), x by z
const S2_MID = [[520, 115], [580, 117], [620, 119.5], [680, 124], [712, 128], [740, 136], [770, 147], [800, 159]];
const s2Mid = keyed(S2_MID);
const S2_Z = keyed([[0, 742], [1, 700], [2, 657], [2.5, 635], [3, 613], [4, 569], [5, 525]]);
const s2Weave = (t) => lerp(3.2, 2.2, ss(0, 2, t)) * Math.sin((2 * Math.PI * (t + 0.15)) / 1.7) * (1 - 0.6 * ss(3.2, 4.5, t));
const S2 = {
  name: 'mecha-02-dash',
  area: 'shibuya',
  film: [4, 9],
  night: 0.8,
  intent: 'A low dash up Meiji-dori over the traffic, banking through the bend; the low wide camera ahead is overtaken at 2.5 s and whips after it.',
  music: 'the drop: full kit, the bass line, a doppler whoosh as it passes the camera at 2.5 s',
  mecha: {
    keys: Array.from({ length: 21 }, (_, i) => { const t = i / 4, z = S2_Z(t); return [t, s2Mid(z) + s2Weave(t), 7.4 + 0.5 * Math.sin(t * 2.1) + 0.8 * ss(3.5, 5, t), z]; }),

    yawReverse: [[0, 5]], // (the weave: it banks left and right through the traffic on purpose)
  },
  camera: {
    smooth: 0.05,
    smoothLook: 0.06,
    pos: memo(() => {
      // how far ahead of the mecha along the road (negative: behind it)
      const gap = keyed([[0, 11], [1.0, 8.5], [2.5, 0], [3.3, -7], [5, -15]]);
      return (t, M) => {
        const z = M.eye(t)[2] - gap(t);
        return [s2Mid(z) - lerp(7.5, 3.6, ss(0, 2.2, t)) + 0.6 * ss(3, 5, t), 3.0 + 0.7 * ss(2.8, 4.5, t), z]; // (crabbing in from the left)
      };
    }),
    look: (t, M) => add(M.centre(t), [0, 0.2, 0]),
    fov: keyed([[0, 58], [1.8, 64], [2.5, 72], [3.3, 62], [5, 54]]),
    roll: memo((M) => (t) => 0.06 * Math.sin((2 * Math.PI * (t + 0.5)) / 1.7) + 0.1 * Math.sin(Math.PI * ss(2.2, 3.4, t))),
    shake: (t) => 0.35 + 1.6 * Math.exp(-(((t - 2.55) / 0.22) ** 2)),
  },
  fx: { rim: [0.5, 0.7, 1.0], key: [0.7, 0.6, 0.5], keyFrom: [-0.5, 0.6, -0.4], traffic: 3 },
};

// ---------------------------------------------------------------- 3. Shinjuku, the Tocho: the dive
// Night. High and wide over Shinjuku Central Park, west of the Metropolitan Government Building, looking
// down along the slot between its twin towers (east, at z 166; they part above 149 m): the whole building in
// the frame, its gap facing us, the lit skyscrapers beyond. The mecha drops in from above and behind, past
// the camera, and both dive down and in, faster and faster; the gap opens, it rolls onto its side, threads the
// slot (21.6 m at the narrowest), rolls out and bursts out east over lit Shinjuku, climbing away to the left.
// The camera chases 30-45 m back and below it, through the slot after it, and lets it go (Keio Plaza's crown,
// which the city colours green, is white for the film: fx.crowns).
const TOCHO_X = -865; // the west face, where the slot begins (it runs east, 63 m)
const s3 = (s, h, lat = 0) => [TOCHO_X + s, h, 166 + lat]; // s: metres east along the slot's line; lat: south
const S3_MS = keyed([[0, -284], [0.3, -268], [0.7, -235], [1.2, -185], [1.8, -120], [2.3, -62], [2.7, -15], [3.0, 22], [3.3, 63], [3.6, 100], [4.0, 140], [4.5, 180], [5, 215], [5.4, 240]]);
const S3_MH = keyed([[0, 300], [0.3, 296], [0.7, 283], [1.2, 262], [1.8, 236], [2.3, 214], [2.7, 199], [3.0, 195], [3.3, 194], [3.6, 189], [4.0, 184], [4.4, 182], [4.7, 187], [5, 198], [5.4, 216]]); // (low over the lit towers after the slot; it climbs only in the last 0.4 s)
const S3_ML = keyed([[0, 0], [3.3, 0], [3.6, -4], [4.0, -18], [4.5, -45], [5, -80], [5.4, -110]]);
// the camera: behind the mecha by OFF metres along the line (ahead of it at first: it drops in past the lens),
// HOFF above it
const S3_OFF = keyed([[0, -8], [0.22, 0], [1.0, 18], [1.6, 22], [3.3, 22], [4.2, 16], [5, 11]]);
const S3_HOFF = keyed([[0, -1], [0.3, 3], [0.8, 5.5], [1.0, 5], [2.2, 4.5], [2.8, 2], [3.4, 2], [4.0, 7], [4.6, 9], [5, 6]]); // (above it at the end: we look down on it over the lit roofs)
const S3_CS = (t) => S3_MS(t) - S3_OFF(t), S3_CH = (t) => S3_MH(t) + S3_HOFF(t);
const S3_CL = keyed([[0, 0], [3.4, 0], [4.0, -12], [4.5, -33], [5, -60]]); // (it follows the bank left)
const S3_CAM = (t) => s3(S3_CS(t), S3_CH(t), S3_CL(t));
const S3 = {
  name: 'mecha-03-dive',
  area: 'shinjuku',
  film: [9, 14],
  night: true,
  intent: 'A dive: high and wide on the whole Tocho, its gap facing us; the mecha drops in past the camera, both dive at the gap, knife edge through, roll, burst out over lit Shinjuku.',
  music: 'full groove; a fill into the slot',
  landmark: { id: 'tocho', x: TOCHO_X - 1, z: 166, h: 243 },
  mecha: {
    keys: Array.from({ length: 28 }, (_, i) => { const t = i * 0.2; return [Math.round(t * 100) / 100, ...s3(S3_MS(t), S3_MH(t), S3_ML(t))]; }),
    roll: [[0, 0], [2.25, 0], [2.65, 90], [3.3, 90], [3.85, 360], [5.4, 360]],
  },
  camera: {
    smooth: 0.05,
    smoothLook: 0.07,
    pos: S3_CAM,
    // the whole building first (its middle, a little low in the frame), then the mecha, led by where it goes
    look: (t, M) => mix(s3(31, 118), add(M.centre(t), [0, lerp(0.5, -6, ss(3.1, 3.9, t)), 0]).map((v, i) => v + lerp(6, 1.2, ss(3.3, 4.3, t)) * (M.centre(t + 0.15)[i] - M.centre(t)[i])), ss(0.15, 1.2, t)), // (the lead eases off as it climbs away: else the frame is sky)
    fov: keyed([[0, 54], [2.4, 55], [3.3, 60], [5, 58]]),
    roll: memo((M) => (t) => 0.1 * Math.sin(Math.PI * ss(2.25, 3.85, t)) + clamp(-0.3 * (M.heading(t + 0.05) - M.heading(t - 0.05)) / 0.1, -0.2, 0.2) * ss(3.5, 4, t)),
    shake: (t) => 0.25 + 0.6 * ss(1.0, 2.6, t) + 0.9 * Math.exp(-(((t - 3.0) / 0.3) ** 2)),
  },
  fx: { rim: [0.55, 0.75, 1.0], key: [1.2, 1.0, 0.8], keyFrom: [-0.4, 0.7, -0.3], windows: 0.6, crowns: 'white' }, // (the Tocho's faces lit up for the film; no coloured crowns, Keio Plaza's green one among them)
};

// ---------------------------------------------------------------- 4a. The Skytree: the rise (low angle)
// Night. Low in the streets south-south-east of the Skytree, 350 m off, 12 m up, looking up at the whole tower
// lit blue (its lowest 30 m behind the Solamachi block). The mecha shoots in over the camera from behind,
// low, pulls up 14 m ahead of the lens and climbs in front of the tower, right of its shaft; the camera cranes
// up with it (22 m, above the roofs round it, to 136 m), holding the whole tower for the first 1.5 s, then tilts up the tower after it.
const SKY = [696, 0, 104], SKY_H = 634;
const S4A_C0 = polar(SKY, 150, 352, 12), S4A_C1 = polar(SKY, 150, 340, 13); // (from 150°: at 160° a block of flats stands at the lens's left)
const S4A_CY = keyed([[-0.5, 4], [0, 10], [0.4, 17], [0.7, 23.5], [1.0, 31], [1.5, 50], [2.0, 74], [2.5, 106], [2.8, 124]]);
const S4A_CAM = (t) => add(mix(S4A_C0, S4A_C1, t / 2.5), [0, S4A_CY(t), 0]); // (creeping in, and a crane up with it as it climbs)
const S4A_TB = 330; // the camera's bearing to the tower
// the mecha: `ahead` metres from the camera towards the tower, `right` of that line, at height h
const s4a = (ahead, right, h) => { const c = S4A_C0, b = S4A_TB * D2R, r = (S4A_TB + 90) * D2R; return [c[0] + Math.sin(b) * ahead + Math.sin(r) * right, h, c[2] - Math.cos(b) * ahead - Math.cos(r) * right]; };
const S4A_KEYS = [[0, 9, -3, 21.5], [0.25, 10, -1.5, 27.5], [0.6, 11.5, 2.5, 37.5], [1.0, 14, 5, 50], [1.5, 15, 6, 70], [2.0, 17, 7, 98], [2.5, 19, 8, 136], [2.8, 20, 8, 158]].map(([t, a, r, h]) => [t, ...s4a(a, r, h)]);
const S4A_TOWER = (t) => { const c = S4A_CAM(t); return aimFor(c, [SKY[0], 300, SKY[2]], [-0.08, 0.04], 66); };
const S4A = {
  name: 'mecha-04a-skytree-rise',
  area: 'asakusa',
  film: [14, 16.5],
  night: true,
  intent: 'Low angle: the whole Skytree from the street; the mecha shoots in over the camera and climbs; the camera tilts up the tower after it.',
  music: 'the hush: bass and kick out, the hats and a pad; a whoosh over the lens',
  mecha: { keys: S4A_KEYS, face: true, yaw: [[-2, S4A_TB + 8], [0.6, S4A_TB + 8], [2.8, S4A_TB]] }, // (facing the tower as it climbs)
  camera: {
    smooth: 0.05,
    smoothLook: 0.08,
    pos: S4A_CAM,
    look: (t, M) => mix(S4A_TOWER(t), add(M.centre(t), [0, 10, 0]), ss(1.1, 2.4, t) * 0.95),
    fov: keyed([[0, 66], [1.1, 66], [2.5, 50]]), // (the whole tower first; then it follows the mecha up)
    roll: (t) => 0.03 * ss(1.2, 2.5, t),
    shake: (t) => 0.2 + 1.2 * Math.exp(-(((t - 0.28) / 0.15) ** 2)),
  },
  fx: { rim: [0.55, 0.75, 1.0], key: [0.9, 0.85, 0.75], keyFrom: [0.5, 0.6, -0.4], tower: { id: 'skytree', glow: 1.5, tint: [0.6, 0.78, 1.0] }, trails: { life: 0.35, width: 0.06, near: 20, points: 60 } },
};

// ---------------------------------------------------------------- 4b. The Skytree: top-down
// Night. Cut to above: the camera hangs 62 m off the axis on its west-north-west side, climbing from 432 m to
// 474 m, looking down the shaft. The mecha climbs towards it up the lit lattice, its face and chest turned out and up to us, the
// lattice streaming past on one side and the city far below; it swings out at the end and passes close by
// the lens (about 6 m) on the cut.
const S4B_MB = keyed([[0, 296], [2.5, 299]]), S4B_MR = keyed([[0, 40], [1.2, 40.5], [1.9, 43], [2.3, 49], [2.5, 55], [2.8, 64]]); // (40 m out: beside the shaft, the city deep below)
const S4B_MY = keyed([[0, 382], [1.0, 412], [1.8, 440], [2.2, 456], [2.5, 470], [2.8, 486]]);
const S4B_CY = keyed([[0, 391], [1.0, 419], [1.8, 445], [2.5, 471], [2.8, 480]]); // (it climbs at us: from 12 m below the lens to level with it)
const S4B_CAM = (t) => polar(SKY, lerp(289, 287, t / 2.5), 56, S4B_CY(t)); // (it climbs too: the lattice streams down past it)
const S4B = {
  name: 'mecha-04b-skytree-down',
  area: 'asakusa',
  film: [16.5, 19],
  night: true,
  intent: 'Top-down: looking down the Skytree from above, the mecha climbs at us up the lit lattice, face and chest to us, and passes the lens.',
  music: 'the hush lifts: the kick back on the second bar',
  mecha: {
    keys: Array.from({ length: 15 }, (_, i) => { const t = i * 0.2; return [Math.round(t * 100) / 100, ...polar(SKY, S4B_MB(t), S4B_MR(t), S4B_MY(t))]; }),
    face: true,
    yaw: [[-2, 296], [0, 296], [2.8, 299]], // (its chest turned out, away from the tower: to the camera's side)
  },
  camera: {
    smooth: 0.05,
    smoothLook: 0.07,
    pos: S4B_CAM,
    // a loose aim, a point on the shaft's near side below the camera: it climbs across the frame at the lens
    look: (t, M) => mix(polar(SKY, 300, 12, S4B_MY(Math.min(t, 2.3)) - 55), M.centre(Math.min(t, 2.3)), 0.62), // (down the shaft past it: the lattice and the Tembo deck's ring beside it, the city deep below)
    fov: () => 62,
    roll: () => 0,
    shake: (t) => 0.2 + 1.4 * Math.exp(-(((t - 2.45) / 0.15) ** 2)),
  },
  fx: { rim: [1.1, 1.3, 1.6], key: [1.2, 1.1, 0.95], keyFrom: [0.3, 0.8, -0.3], flame: 1.8, tower: { id: 'skytree', glow: 1.5, tint: [0.6, 0.78, 1.0] } },
};

// ---------------------------------------------------------------- 5. Tokyo Tower: the orbit
// Night. A wide arc south-east of the tower, from 360 m out to 230 m (bearing 118 to 152 from it), 150 m up
// coming down to 120: the whole tower on the RIGHT of the frame, with real parallax against the city. The mecha
// flies with the camera in the foreground, sweeping left to right across the frame; it peels off ahead and
// corkscrews out in front of the tower, a long glowing trail drawing the spiral; it comes back at us, its face
// to us, and passes the lens on the right on the last beat (5 s), so the cut carries its motion into the finale.
const TT = [445.9, 0, 212.3], TT_H = 332.9;
const S5_CB = (t) => lerp(118, 164, 0.35 * t / 5 + 0.65 * ss(1.2, 4.6, t)), // (the arc quickens while it corkscrews)
  S5_CD = (t) => lerp(360, 230, ss(0, 5, t) * 0.3 + ss(1.5, 4.5, t) * 0.4 + (t / 5) * 0.3), S5_CY = (t) => lerp(152, 85, ss(1.5, 4.8, t)); // (a crane down while the mecha corkscrews: the skyline moves)
const S5_CAM = (t) => polar(TT, S5_CB(t), S5_CD(t), S5_CY(t));
// the camera's frame (its view of the tower, on the right third): forward, right, up
const S5_LOOK = (t) => aimFor(S5_CAM(t), [TT[0], 160, TT[2]], [0.34, 0], 60);
function s5Frame(t) {
  const c = S5_CAM(t), L = S5_LOOK(t), f0 = L.map((v, i) => v - c[i]), n = Math.hypot(...f0), f = f0.map((v) => v / n);
  const r = [-f[2], 0, f[0]].map((v, _, a) => v / Math.hypot(a[0], a[2]));
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  return { c, f, r, u };
}
// the mecha in the camera's frame: d ahead, x right, y up (metres). 0-1.9 s: it sweeps fast from the left to the frame's middle, short of the tower,
// the frame 9.5-11 m out, a little above the lens (we see its chest and mask, not its back), stretched out (one
// arm forward, the legs trailing) and banked; 1.9-3.6 s: it peels off ahead and corkscrews (one turn, 6 m round)
// out to 34 m in front of the tower, its trail drawing the spiral; from 3.1 s: back at the lens, passing it on
// the right on the last beat
const S5_D = keyed([[0, 10], [1.0, 10], [1.6, 10.8], [2.0, 13.5], [2.4, 22], [2.8, 31], [3.0, 33.5], [3.2, 33], [3.6, 24.5], [4.0, 17], [4.4, 10.5], [4.75, 5.2], [5.0, 1.2], [5.3, -4]]);
const s5XY = (t) => {
  const sweep = [lerp(-8, 1, ss(0, 1.9, t) * 0.35 + (Math.min(t, 1.9) / 1.9) * 0.65), lerp(1.2, 3.4, ss(0, 1.6, t))] // (rising: it crosses the tower above its main deck, where it is thin);
  const th = 2 * Math.PI * ss(1.9, 3.6, t), R = 6 * Math.sin(Math.PI * ss(1.9, 3.6, t));
  const helix = [sweep[0] - 3 * ss(1.8, 2.8, t) + R * Math.sin(th), sweep[1] + 2 * ss(1.8, 2.8, t) + R * (1 - Math.cos(th)) - R];
  const home = [3, 1]; // (where it passes the lens)
  const back = ss(3.1, 4.8, t);
  return [lerp(helix[0], home[0], back), lerp(helix[1], home[1], back)];
};
// its facing: three-quarter to us, its head towards the frame's right (where it goes) while it sweeps; away into
// the corkscrew; then on round (the same way) to face us
const bearingOf = (v) => (Math.atan2(v[0], -v[2]) / D2R + 360) % 360;
const S5_YAW = (() => {
  const fw = (t) => bearingOf(s5Frame(t).f), wrap = (d) => ((d + 540) % 360) - 180;
  const a = (t) => fw(t) + 135; // (half way between at us and to the right)
  const a0 = a(0), a1 = a0 + wrap(a(1.0) - a0), a2 = a1 + wrap(a(1.8) - a1), b = a2 + wrap(fw(2.4) - a2), sgn = Math.sign(b - a2) || 1;
  return [[-2, a0], [0, a0], [1.0, a1], [1.8, a2], [2.4, b], [2.9, b + sgn * 10], [3.45, b + sgn * 180], [5.3, b + sgn * 180]];
})();
const s5Mecha = (t) => { const { c, f, r, u } = s5Frame(Math.min(t, 5)), d = S5_D(t), [x, y] = s5XY(t); return c.map((v, i) => v + f[i] * d + r[i] * x + u[i] * y); };
const S5_BANK = -30; // (degrees: the sweep's bank, its chest rolled towards the lens)
const S5 = {
  name: 'mecha-05-tower-orbit',
  area: 'tower',
  film: [19, 24],
  night: true,
  intent: 'An orbit: the whole of Tokyo Tower on the right, real parallax; the mecha sweeps across the foreground, corkscrews out in front of the tower drawing a glowing spiral, comes back at us, face to us, and passes the lens on the last beat.',
  music: 'the arpeggio over the groove; a riser from the break-out into the finale',
  mecha: { keys: Array.from({ length: 54 }, (_, i) => { const t = i * 0.1; return [Math.round(t * 100) / 100, ...s5Mecha(t)]; }), face: true, yaw: S5_YAW, reach: [[-2, 1], [1.6, 1], [2.1, 0], [5.3, 0]], roll: [[-2, S5_BANK], [1.5, S5_BANK], [2.0, 0], [5.3, 0]] },
  camera: {
    smooth: 0.05,
    smoothLook: 0.08,
    pos: S5_CAM,
    // the tower's middle on the right third; then towards the mecha as it comes at us
    look: S5_LOOK, // (locked to the tower on the right third: the mecha moves in the frame)
    fov: () => 60,
    roll: (t) => -0.04 * Math.sin(Math.PI * t / 5),
    shake: (t) => 0.2 + 1.5 * Math.exp(-(((t - 4.97) / 0.12) ** 2)),
  },
  fx: { rim: [1.0, 0.6, 0.35], key: [0.7, 0.75, 0.9], keyFrom: [0.5, 0.5, -0.5], trails: { from: 1.8, camera: true, life: 0.9, width: 0.16, bright: 2.6, points: 120, near: 25 } }, // (from 1.8 s; kept in the camera's frame, so the corkscrew draws a spiral in the picture, not streaks)
};

// ---------------------------------------------------------------- 6. Tokyo Tower, the finale: the hero
// Night. It shoots past the camera's right shoulder and brakes hard 15 m ahead, wings thrown open, its back to
// us and Tokyo Tower 290 m beyond it; on the beat at 1.25 s the first shells burst right behind it; it turns
// to face the camera and hangs there, centred and large (about half the frame's height), lit from the front
// and rimmed by the bursts behind and around it, while the camera eases in. The picture fades at 27-28 s and
// the title comes up on black (assemble.mjs, the film's title.tail).
const S6_C0 = polar([445.9, 0, 212.3], 10, 600, 172); // the camera's place, 600 m north of the tower at its middle height
const S6_TB = 190; // the camera's bearing to the tower
const S6_H = polar(S6_C0, S6_TB + 24, 12, 172.6); // where it hangs: 24 degrees right of the tower, 12 m off
const S6_B = (Math.atan2(S6_C0[0] - S6_H[0], -(S6_C0[2] - S6_H[2])) / D2R + 360) % 360; // the camera's bearing from it
// the hold is never still: a slow low arc (from 24 degrees round to 4, so three-quarter to near frontal) and a push in
const S6_ARC = (t) => lerp(-24, -4, ss(0.9, 4.2, t)), S6_DIST = (t) => lerp(15.5, 9.8, ss(0.9, 4.2, t));
const S6_CAM = (t) => polar(S6_H, S6_B + S6_ARC(t), S6_DIST(t), S6_H[1] - lerp(0.6, 2.4, ss(0.6, 2.0, t)));
const S6_FOV = keyed([[0, 44], [0.6, 42], [1.6, 40], [4, 39]]);
// the shells, solved from the camera at 2 s: a burst `deg` right and `up` degrees above the camera's line to the
// mecha, `R` m out along it, so they open behind and round it on the screen
function s6Shell(right, up, R, extra) {
  const c = S6_CAM(2), b = (S6_B + 180 + right) * D2R, e = up * D2R;
  const x = c[0] + Math.sin(b) * R * Math.cos(e), z = c[2] - Math.cos(b) * R * Math.cos(e);
  return { at: [Math.round(x), Math.round(z)], h: Math.round(c[1] + R * Math.sin(e)), ...extra };
}
const S6 = {
  name: 'mecha-06-finale',
  area: 'tower',
  film: [24, 28.2],
  night: true,
  intent: 'It shoots past the camera and brakes hard, wings flared; turns to face us, centred and large, fireworks bursting behind and around it, Tokyo Tower beyond; the title follows on black.',
  music: 'the cut hits as it passes; the final drop on the first big burst at 25.25 s; the last chord under the title on black',
  mecha: {
    keys: [
      [0, ...polar(S6_H, S6_B + 12, 26, S6_H[1] + 1.2)],
      [0.3, ...polar(S6_H, S6_B + 18, 9, S6_H[1] + 0.9)],
      [0.6, ...polar(S6_H, S6_B + 40, 2.2, S6_H[1] + 0.3)],
      [1.3, ...S6_H],
      [2.6, S6_H[0], S6_H[1] + 0.2, S6_H[2]],
      [4.2, S6_H[0], S6_H[1] + 0.5, S6_H[2]],
    ],
    // one turn to the left, from its line of flight (209) round to face the camera, begun while it still brakes
    // (face: the track is its facing throughout, not the velocity's heading)
    face: true,
    yaw: [[0, S6_B + 189], [0.3, S6_B + 189], [0.55, S6_B + 148], [0.8, S6_B + 65], [1.0, S6_B + 18], [1.15, S6_B + 10], [4.2, S6_B + 6]],
    // a slight bank, settling: not a straight, symmetrical pose
    roll: [[0, 0], [1.1, 0], [1.6, 10], [2.6, 6], [4.2, 4]],
  },
  camera: {
    smooth: 0.08,
    smoothLook: 0.1,
    pos: S6_CAM,
    look: (t, M) => aimFor(S6_CAM(t), mix(S6_H, M.centre(Math.max(t, 0)), ss(0.15, 0.8, t)), [lerp(lerp(0.2, 0.36, ss(0.6, 1.6, t)), 0.22, ss(2.0, 4.2, t)), lerp(-0.1, -0.04, ss(2.0, 4.2, t))], S6_FOV(t)),
    fov: (t) => S6_FOV(t),
    roll: (t) => 0.06 * Math.exp(-(((t - 0.25) / 0.25) ** 2)) - 0.02 * ss(1.5, 4, t),
    shake: (t) => 0.15 + 1.6 * Math.exp(-(((t - 0.22) / 0.15) ** 2)) + 0.9 * Math.exp(-(((t - 1.28) / 0.18) ** 2)),
  },
  // the bursts behind it light its rim, in time (shot time = the shells' burst - 4)
  fx: { rim: [0.8, 0.55, 0.38], key: [0.75, 0.8, 0.95], keyFrom: [0.3, 0.45, -0.9], flashGain: 1.4, flashes: [[1.25, [1.0, 0.85, 0.6]], [1.25, [0.6, 0.5, 0.35]], [1.6, [1.0, 0.75, 0.3]], [2.5, [1.0, 0.85, 0.6]], [2.9, [1.0, 0.75, 0.3]], [3.2, [1.0, 0.75, 0.3]], [3.6, [1.0, 0.75, 0.3]]] },
  events: [
    {
      t: -4,
      fireworks: {
        seed: 7,
        wind: [1.0, -0.3],
        // (the event's clock starts 4 s before the shot: 5.25 is the beat at 1.25 s, film 25.25)
        shells: [
          s6Shell(-4, 9, 760, { type: 'kiku', colours: ['champagne'], size: 140, burst: 5.25 }),
          s6Shell(14, 15, 850, { type: 'botan', colours: ['red', 'green'], size: 130, burst: 5.25 }),
          s6Shell(-18, 17, 810, { type: 'botan', colours: ['gold'], size: 120, burst: 5.6 }),
          s6Shell(3, 20, 890, { type: 'shin', cores: 2, colours: ['champagne', null, 'red', null, 'green'], size: 190, burst: 6.5 }),
          s6Shell(20, 6, 830, { type: 'kamuro', colours: ['gold'], size: 160, burst: 6.9 }),
          s6Shell(-12, 4, 800, { type: 'kamuro', colours: ['gold'], size: 160, burst: 7.2 }),
          s6Shell(0, 12, 850, { type: 'ring', colours: ['gold'], size: 150, burst: 7.6 }),
        ],
      },
    },
  ],
};

export const SHOTS = [S1, S2, S3, S4A, S4B, S5, S6].map((s) => ({ ...s, duration: s.film[1] - s.film[0] }));
