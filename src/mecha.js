// The flying mount the players can pick instead of the sword: a small karakuri mecha (about 4.5 m), built
// from code like the cast (avatar-cast.js). The player's own avatar sits in its open chest; on landing it
// folds away and the avatar walks on as before. A machine, never a person: the head is a fox mask.
//
// Look: a stout lacquered frame (dark grey, a little gold), armour in the player's colour layered like the
// plates of a Japanese armour (large shoulder plates, a skirt of tassets, side flaps on the helmet), a pair
// of folding-fan wings whose blades spread and sweep, two thrusters on the back, a paper lantern on the
// chest for a navigation light. At night the eyes, the lantern, the thrusters and the wing edges glow.
//
// Animation is procedural, from the flyer's motion: upright and bobbing at a hover, leaning down to level
// flight with speed (wings swept, flames long), banking into turns, pitching with climbs and dives, the
// wings thrown open as air brakes when it stops hard. It unfolds round the avatar in about half a second
// when they take off (V) and folds away on landing.
//
//   const sys = mechaSystem(scene)          shared, made once; sys.begin(camera, night) ... sys.end()
//   const m = new MechaRig(colour)           one per flyer; m.update(dt, input), sys.draw(m)
//   m.seatMatrix, SEATS[avatar]              where the avatar sits (avatars.js: input.ride, input.seat)
//   rideOf(av), avatarOf(av), wireAv(i, r)   the wire's `av`: avatar index + 8 x mount (docs/PROTOCOL.md)
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { env } from './shaders.js';
import { cityMaterial, writeRows } from './avatars.js';
import { Builder, M, hex, mix, sstep, sphere, cone, torus, lathe, cyl, patch, onEllipsoid } from './avatar-cast.js';

// ---------------------------------------------------------------- the mount on the wire
export const RIDES = ['sword', 'mecha'];
export const rideOf = (av) => (Number.isInteger(av) && av >= 8 && av < 16 ? 'mecha' : 'sword');
export const avatarOf = (av) => (Number.isInteger(av) ? av % 8 : av);
export const wireAv = (index, ride) => index + (ride === 'mecha' ? 8 : 0);

// ---------------------------------------------------------------- the model
const FRAME = hex(0x41454e), JOINT = hex(0x24272d), GOLD = hex(0xd9aa4c), DARKGOLD = hex(0x8c6a2a), MASK = hex(0xf8f2e6);
const RED = hex(0xc8322a), INK = hex(0x1f1b1a), PAINT = hex(0xd23a2a), CORD = hex(0x7a2420);
// (the rounding's steps by size: thin trims are plain boxes, plates one step, the big pieces two)
const rbox = (w, h, d, r = 0.06, seg = Math.min(w, h, d) < 0.045 ? 0 : Math.min(w, h, d) < 0.14 ? 1 : 2) =>
  seg ? new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3)) : new THREE.BoxGeometry(w, h, d);
export const SEAT = [0, 2.3, -0.2]; // where the avatar's feet go, in the model (and the point it turns about)
const P = { body: 0, head: 1, wl0: 2, wl1: 3, wl2: 4, wr0: 5, wr1: 6, wr2: 7, al: 8, ar: 9, ll: 10, lr: 11, sl: 12, sr: 13, lamp: 14, thr: 15 }; // (sl, sr: the shins, below the knees; thr: both thruster bells, on one gimbal)
export const PARTS = 16;
const HINGE = (s) => [s * 0.5, 3.12, 0.86];
const NOZZLE = (s) => [s * 0.34, 2.42, 0.98]; // where the bell is fixed; it points down and a little back
const NOZZLE_AXIS = new THREE.Vector3(0, -0.94, 0.34).normalize();
const NOZZLE_LEN = 0.5;
const BOOT = (s) => [s * 0.31, 0.12, 0.42]; // the calf thrusters (on the shins), pointing down and back
const BOOT_AXIS = new THREE.Vector3(0, -0.85, 0.53).normalize();
const LAMP = [0.5, 2.5, -0.62]; // the lantern's hook
const LAMP_C = [0.5, 2.2, -0.66];
const HEAD_C = [0, 3.86, 0.16];
const WING_ANG = [16, 44, 72]; // the blades' angles as built (degrees up from level), per part
const BLADE_LEN = 1.95;

// a blade of the fan: along +x from the hinge, its leading edge up (+y), 4 cm thick
function bladeGeometry(len, w0, w1) {
  const s = new THREE.Shape();
  s.moveTo(0, -w0 * 0.5);
  s.lineTo(len * 0.88, -w1 * 0.45);
  s.quadraticCurveTo(len * 1.02, -w1 * 0.1, len * 1.06, w1 * 0.55);
  s.lineTo(len * 0.86, w1 * 0.6);
  s.lineTo(0, w0 * 0.5);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.035, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 1, curveSegments: 6 });
  g.translate(0, 0, -0.0175);
  g.computeVertexNormals();
  return g;
}
// one plate of a stacked armour piece: w across, h down, a gold rim along its lower edge and the lacing
function plate(b, part, at, rot, w, h, t, { accent = 1, lace = true } = {}) {
  const m = M(at, rot);
  b.add(rbox(w, h, t, 0.03), { part, color: PAINT, accent, accentGlow: 0.04, m });
  b.add(rbox(w + 0.01, 0.035, t + 0.012, 0.012), { part, color: GOLD, m: m.clone().multiply(M([0, -h / 2 + 0.02, 0])) });
  if (lace) for (const k of [-1, 1]) b.add(sphere(0.022, 5, 3), { part, color: CORD, m: m.clone().multiply(M([k * w * 0.3, 0.02, -t / 2 - 0.004], [0, 0, 0], [1, 1.6, 0.6])) });
}

function mechaModel(type) {
  const b = new Builder(type);
  // ---- body: pelvis, waist, the chest tub with the cockpit, the back, the backpack
  b.add(rbox(1.18, 0.46, 0.8, 0.18), { part: P.body, color: JOINT, m: M([0, 1.62, 0.04]) });
  b.add(cyl(0.56, 0.6, 0.36, 18), { part: P.body, color: JOINT, m: M([0, 1.9, 0.06]) });
  b.add(torus(0.6, 0.035, 6, 24), { part: P.body, color: GOLD, m: M([0, 2.0, 0.06], [Math.PI / 2, 0, 0]) }); // the belt's gold cord
  b.add(rbox(1.56, 0.5, 1.12, 0.22), { part: P.body, color: FRAME, m: M([0, 2.2, 0.06]) }); // the tub's floor and belly
  b.add(rbox(1.2, 0.07, 0.6, 0.03), { part: P.body, color: JOINT, m: M([0, 2.3, -0.14]) }); // the cockpit floor
  // the front plate (the player's colour), a gold rim along its top, a dark crest in the middle
  // the chest (胴): three curved lames in the player's colour, each gold-edged, the top one rimmed in gold
  for (let j = 0; j < 3; j++) {
    const R = 0.92, front = -0.63 + j * 0.03, y = 2.56 - j * 0.17, arc = 1.62;
    b.add(new THREE.CylinderGeometry(R, R - 0.02, 0.165, 28, 1, false, Math.PI - arc / 2, arc), { part: P.body, color: PAINT, accent: 1, accentGlow: 0.09, m: M([0, y, front + R]) });
    b.add(new THREE.CylinderGeometry(R + 0.008, R + 0.008, 0.03, 28, 1, false, Math.PI - arc / 2, arc), { part: P.body, color: GOLD, m: M([0, y - 0.07, front + R]) });
  }
  b.add(new THREE.CylinderGeometry(0.935, 0.935, 0.045, 28, 1, false, Math.PI - 0.81, 1.62), { part: P.body, color: GOLD, glow: [0.05, 0.035, 0.01], m: M([0, 2.655, -0.63 + 0.92]) });
  // the cockpit's walls: two shoulder towers and the back, gold-capped
  for (const s of [-1, 1]) {
    b.add(rbox(0.38, 0.76, 0.9, 0.14), { part: P.body, color: FRAME, m: M([s * 0.64, 2.62, 0.12]) });
    b.add(rbox(0.4, 0.05, 0.88, 0.02), { part: P.body, color: GOLD, m: M([s * 0.64, 3.0, 0.12]) });
    b.add(rbox(0.3, 0.3, 0.05, 0.03), { part: P.body, color: PAINT, accent: 1, m: M([s * 0.64, 2.8, -0.33]) }); // a breast plate (胸板) on the tower's front
    b.add(rbox(0.32, 0.03, 0.06, 0.01), { part: P.body, color: GOLD, m: M([s * 0.64, 2.64, -0.34]) });
    // running lights on the towers' fronts (the player's colour, glowing at night)
    b.add(rbox(0.16, 0.05, 0.04, 0.015), { part: P.body, color: [1, 1, 1], accent: 0.7, glow: [0.25, 0.25, 0.25], accentGlow: 1.6, m: M([s * 0.64, 2.98, -0.3]) });
  }
  b.add(rbox(0.96, 0.9, 0.34, 0.14), { part: P.body, color: FRAME, m: M([0, 2.75, 0.46]) });
  b.add(cyl(0.2, 0.24, 0.3, 14), { part: P.body, color: JOINT, m: M([0, 3.32, 0.26]) }); // the neck
  // the backpack: a lacquered box with a gold band, the wing hinges on its top corners
  b.add(rbox(1.08, 0.98, 0.46, 0.16), { part: P.body, color: FRAME, m: M([0, 2.75, 0.78]) });
  b.add(rbox(1.1, 0.06, 0.48, 0.02), { part: P.body, color: GOLD, m: M([0, 2.55, 0.78]) });
  b.add(rbox(0.5, 0.5, 0.06, 0.06), { part: P.body, color: JOINT, m: M([0, 2.85, 1.02]) });
  for (const s of [-1, 1]) {
    const h = HINGE(s);
    b.add(cyl(0.13, 0.13, 0.2, 14), { part: P.body, color: JOINT, m: M(h, [Math.PI / 2, 0, 0]) });
    b.add(cyl(0.145, 0.145, 0.05, 14), { part: P.body, color: GOLD, m: M([h[0], h[1], h[2] + 0.1], [Math.PI / 2, 0, 0]) });
    // the thruster housings (the bells move: parts tl / tr)
    const n = NOZZLE(s);
    b.add(rbox(0.3, 0.42, 0.3, 0.1), { part: P.body, color: JOINT, m: M([n[0], n[1] + 0.2, n[2] - 0.05]) });
    // shoulder balls
    b.add(sphere(0.26, 14, 10), { part: P.body, color: JOINT, m: M([s * 0.86, 2.96, 0.08]) });
  }

  // Rear crest: a recessed enamel sun and concentric gold bezel.
  b.add(cyl(0.235, 0.235, 0.075, 16), { part: P.body, color: INK, m: M([0, 2.85, 1.07], [Math.PI / 2, 0, 0]) });
  b.add(new THREE.TorusGeometry(0.205, 0.025, 5, 20), { part: P.body, color: GOLD, m: M([0, 2.85, 1.115]) });
  b.add(new THREE.CircleGeometry(0.133, 16), { part: P.body, color: MASK, accent: 0.8, accentGlow: 1.45, glow: [0.25, 0.16, 0.06], m: M([0, 2.85, 1.12]) });
  for (const s of [-1, 1]) {
    for (let j = 0; j < 3; j++) {
      b.add(rbox(0.18, 0.032, 0.045), { part: P.body, color: GOLD, m: M([s * 0.388, 2.91 - j * 0.095, 1.018], [0, 0, s * 0.32]) });
    }
  }
  // ---- skirt: tassets of three stacked plates round the hips (front, sides, back; open between the legs)
  for (const a of [-0.62, 0.62, -1.57, 1.57, -2.5, 2.5, 3.14]) {
    const ox = Math.sin(a), oz = -Math.cos(a), r = 0.5;
    for (let j = 0; j < 3; j++) {
      const out = r + 0.05 + j * 0.045, y = 1.6 - j * 0.15;
      plate(b, P.body, [ox * out, y, oz * out * 0.92 + 0.04], [-0.22, -a + Math.PI, 0], Math.abs(a) > 3 ? 0.56 : 0.42, 0.19, 0.05, { lace: j === 0 });
    }
  }

  // ---- head: a lacquered helmet bowl with a gold brim, a neck guard of three lames (錣) turned back at the
  // front into flaps (吹返し), fox ears, and under the brim the fox mask with lit slit eyes
  const hc = HEAD_C;
  b.add(sphere(0.44, 20, 14), { part: P.head, color: JOINT, m: M(hc, [0, 0, 0], [1.02, 0.95, 1.0]) });
  b.add(new THREE.SphereGeometry(0.48, 24, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), { part: P.head, color: FRAME, m: M([hc[0], hc[1] + 0.13, hc[2] + 0.08], [0, 0, 0], [1.06, 0.82, 1.06]) });
  b.add(sphere(0.07, 10, 8), { part: P.head, color: GOLD, m: M([hc[0], hc[1] + 0.52, hc[2] + 0.08], [0, 0, 0], [1, 0.6, 1]) }); // the bowl's top knob
  b.add(new THREE.TorusGeometry(0.51, 0.03, 6, 32), { part: P.head, color: GOLD, m: M([hc[0], hc[1] + 0.13, hc[2] + 0.08], [Math.PI / 2, 0, 0], [1.0, 1.0, 1]) });
  for (let j = 0; j < 3; j++) {
    const r = 0.52 + j * 0.065, y = hc[1] - 0.02 - j * 0.12, arc = 3.9;
    b.add(new THREE.CylinderGeometry(r, r + 0.06, 0.12, 26, 1, false, -arc / 2, arc), { part: P.head, color: PAINT, accent: 1, accentGlow: 0.08, m: M([hc[0], y, hc[2] + 0.07]) });
    b.add(new THREE.CylinderGeometry(r + 0.065, r + 0.065, 0.025, 26, 1, false, -arc / 2, arc), { part: P.head, color: GOLD, m: M([hc[0], y - 0.055, hc[2] + 0.07]) });
  }
  for (const s of [-1, 1]) {
    b.add(rbox(0.06, 0.3, 0.3, 0.03), { part: P.head, color: PAINT, accent: 1, m: M([s * 0.56, hc[1] - 0.06, hc[2] - 0.32], [0, s * 0.75, -s * 0.12]) });
    b.add(rbox(0.065, 0.32, 0.035, 0.012), { part: P.head, color: GOLD, m: M([s * 0.46, hc[1] - 0.06, hc[2] - 0.43], [0, s * 0.75, -s * 0.12]) });
  }
  // Swept gilt crest on the helmet, flanking the brow jewel.
  for (const s of [-1, 1]) {
    b.add(cyl(0.018, 0.088, 0.66, 6), { part: P.head, color: GOLD, m: M([s * 0.32, hc[1] + 0.405, hc[2] - 0.435], [0.16, 0, -s * 0.96], [1, 1, 0.55]) });
  }
  // the mask
  const mc = [hc[0], hc[1] - 0.04, hc[2] - 0.1], MS = [1.06, 0.94, 1.0], MR = [0.43 * MS[0] + 0.005, 0.43 * MS[1] + 0.005, 0.43 * MS[2] + 0.005];
  b.add(new THREE.SphereGeometry(0.43, 24, 14, Math.PI + 0.28, Math.PI - 0.56, 0.42, 1.9), { part: P.head, color: MASK, m: M(mc, [0, 0, 0], MS) });
  const mk = (lift) => onEllipsoid(mc, MR, lift);
  for (const s of [-1, 1]) {
    b.add(patch(mk(0.004), { cx: s * 0.3, cy: 0.4, rx: 0.15, ry: 0.035, rot: -s * 0.5 }), { part: P.head, color: RED });
    for (const k of [0, 1]) b.add(patch(mk(0.004), { cx: s * 0.6, cy: -0.16 - k * 0.12, rx: 0.15, ry: 0.022, rot: s * (0.14 + k * 0.1) }), { part: P.head, color: RED });
    // the eyes: slanted slits, lit from inside (amber by day, bright at night), lined in red
    b.add(patch(mk(0.006), { cx: s * 0.31, cy: 0.1, rx: 0.22, ry: 0.07, rot: s * 0.42 }), { part: P.head, color: RED });
    b.add(patch(mk(0.008), { cx: s * 0.31, cy: 0.1, rx: 0.19, ry: 0.05, rot: s * 0.42 }), { part: P.head, color: INK });
    b.add(patch(mk(0.01), { cx: s * 0.31, cy: 0.1, rx: 0.155, ry: 0.024, rot: s * 0.42 }), { part: P.head, color: hex(0xffd27a), glow: [2.6, 1.7, 0.6] });
  }
  b.add(patch(mk(0.004), { cx: 0, cy: 0.5, rx: 0.05, ry: 0.08 }), { part: P.head, color: RED });
  b.add(sphere(0.06, 10, 8), { part: P.head, color: GOLD, glow: [0.4, 0.25, 0.06], m: M([0, hc[1] + 0.24, hc[2] - 0.47], [0, 0, 0], [1, 1.25, 0.6]) }); // the brow jewel
  b.add(cone(0.13, 0.36, 14), { part: P.head, color: MASK, m: M([0, mc[1] - 0.06, mc[2] - 0.5], [-Math.PI / 2 + 0.12, 0, 0], [1, 1, 0.72]) }); // the muzzle
  b.add(sphere(0.04, 8, 6), { part: P.head, color: INK, m: M([0, mc[1] - 0.085, mc[2] - 0.67], [0, 0, 0], [1.2, 0.8, 1]) });
  b.add(rbox(0.16, 0.02, 0.02, 0.008), { part: P.head, color: RED, m: M([0, mc[1] - 0.17, mc[2] - 0.47], [0.3, 0, 0]) }); // the mouth
  for (const s of [-1, 1]) {
    b.add(cone(0.13, 0.36, 10), { part: P.head, color: MASK, m: M([s * 0.26, hc[1] + 0.55, hc[2] + 0.02], [-0.08, 0, -s * 0.3], [1, 1, 0.58]) });
    b.add(cone(0.075, 0.22, 8), { part: P.head, color: RED, m: M([s * 0.256, hc[1] + 0.525, hc[2] - 0.035], [-0.08, 0, -s * 0.3], [1, 1, 0.3]) });
  }

  // ---- arms: the big layered shoulder plates (大袖), a jointed upper arm, a braced forearm and articulated gauntlet
  for (const [part, s] of [[P.al, -1], [P.ar, 1]]) {
    b.add(cyl(0.18, 0.17, 0.5, 12), { part, color: JOINT, m: M([s * 1.0, 2.62, 0.08]) });
    b.add(sphere(0.2, 12, 8), { part, color: JOINT, m: M([s * 1.0, 2.34, 0.08]) });
    b.add(rbox(0.46, 0.58, 0.48, 0.14), { part, color: PAINT, accent: 1, accentGlow: 0.08, m: M([s * 1.02, 2.0, 0.06]) });
    b.add(rbox(0.48, 0.06, 0.5, 0.025), { part, color: GOLD, m: M([s * 1.02, 1.73, 0.06]) });
    b.add(rbox(0.4, 0.36, 0.39, 0.09, 1), { part, color: JOINT, m: M([s * 1.02, 1.51, 0.06]) });
    for (let i = -1; i <= 1; i++) {
      b.add(rbox(0.122, 0.24, 0.16, 0.035, 1), { part, color: FRAME, m: M([s * 1.02 + i * 0.133, 1.49, -0.116], [0.16, 0, 0]) });
    }
    b.add(rbox(0.15, 0.22, 0.19, 0.04, 1), { part, color: FRAME, m: M([s * 0.84, 1.57, -0.04], [0.4, 0, -s * 0.32]) });
    for (const k of [-1, 1]) {
      b.add(rbox(0.22, 0.035, 0.03), { part, color: GOLD, m: M([s * 1.02 + k * 0.093, 2.03, -0.18], [0, 0, k * 0.52]) });
    }
    plate(b, part, [s * 1.08, 3.07, -0.27], [0, -s * 0.3, -s * 0.22], 0.64, 0.31, 0.1);
    b.add(rbox(0.62, 0.14, 0.76, 0.06), { part, color: FRAME, m: M([s * 1.06, 3.22, 0.08], [0, 0, -s * 0.3]) }); // the shoulder's cap
    for (let j = 0; j < 4; j++) plate(b, part, [s * (1.25 + j * 0.06), 3.07 - j * 0.2, 0.08], [0, s * Math.PI / 2, -s * 0.36], 0.74, 0.25, 0.065);
  }
  // ---- legs: a stout thigh with an armoured apron (佩楯), a big knee, and the shin as an armoured boot with a
  // small thruster at the calf (its fire: BOOT below) and a heavy round-toed sole, down to a little below the ground line
  for (let [part, shin, s] of [[P.ll, P.sl, -1], [P.lr, P.sr, 1]]) {
    b.add(cyl(0.26, 0.23, 0.62, 14), { part, color: JOINT, m: M([s * 0.3, 1.22, 0.04]) });
    b.add(rbox(0.46, 0.4, 0.09, 0.04), { part, color: PAINT, accent: 1, accentGlow: 0.08, m: M([s * 0.33, 1.2, -0.22], [-0.1, 0, s * 0.05]) });
    b.add(rbox(0.47, 0.035, 0.1), { part, color: GOLD, m: M([s * 0.33, 1.0, -0.24], [-0.1, 0, s * 0.05]) });
    b.add(sphere(0.25, 14, 10), { part, color: JOINT, m: M([s * 0.3, 0.95, 0.04]) });
    part = shin;
    b.add(rbox(0.26, 0.26, 0.1, 0.05), { part, color: FRAME, m: M([s * 0.3, 0.97, -0.22], [-0.2, 0, 0]) }); // the knee guard
    b.add(rbox(0.12, 0.12, 0.04, 0.02), { part, color: GOLD, m: M([s * 0.3, 0.99, -0.28], [-0.2, 0, Math.PI / 4]) });
    b.add(rbox(0.56, 0.74, 0.6, 0.18), { part, color: PAINT, accent: 1, accentGlow: 0.08, m: M([s * 0.31, 0.47, 0.04]) });
    b.add(rbox(0.145, 0.45, 0.04), { part, color: FRAME, m: M([s * 0.31, 0.49, -0.26]) });
    b.add(rbox(0.044, 0.32, 0.028), { part, color: MASK, glow: [0.52, 0.33, 0.09], m: M([s * 0.31, 0.49, -0.29]) });
    b.add(rbox(0.58, 0.04, 0.62), { part, color: GOLD, m: M([s * 0.31, 0.83, 0.04]) });
    b.add(rbox(0.64, 0.34, 0.74, 0.15), { part, color: FRAME, m: M([s * 0.31, 0.0, 0.0]) }); // the boot's cuff
    b.add(rbox(0.66, 0.04, 0.76), { part, color: GOLD, m: M([s * 0.31, 0.17, 0.0]) });
    b.add(rbox(0.58, 0.22, 0.44, 0.1), { part, color: FRAME, m: M([s * 0.31, -0.08, -0.4]) }); // the toe
    b.add(rbox(0.6, 0.1, 0.12, 0.04), { part, color: GOLD, m: M([s * 0.31, -0.08, -0.6]) });
    // the calf thruster: a small bell at the back of the boot, pointing down and back
    const n = BOOT(s), tilt = M(n, [0.56, 0, 0]);
    b.add(rbox(0.3, 0.3, 0.2, 0.07), { part, color: JOINT, m: M([n[0], n[1] + 0.18, n[2] - 0.12]) });
    b.add(lathe([[0.09, 0], [0.11, -0.08], [0.14, -0.2], [0.12, -0.21], [0.09, -0.1], [0.07, -0.01]], 12), { part, color: (x, y, z) => mix(JOINT, DARKGOLD, 0.5), m: tilt });
    b.add(new THREE.CircleGeometry(0.1, 12), { part, color: hex(0xffb55a), glow: [2.4, 1.3, 0.4], m: tilt.clone().multiply(M([0, -0.14, 0], [Math.PI / 2, 0, 0])) });
  }
  // ---- wings: three parts a side, two blades each, folding-fan blades from the hinge
  const blade = (len, w0, w1) => bladeGeometry(len, w0, w1);
  for (const [s, parts] of [[-1, [P.wl0, P.wl1, P.wl2]], [1, [P.wr0, P.wr1, P.wr2]]]) {
    const h = HINGE(s);
    parts.forEach((part, k) => {
      for (const dk of [-7, 7]) {
        const th = THREE.MathUtils.degToRad(WING_ANG[k] + dk), len = BLADE_LEN * (0.82 + 0.12 * k + (dk > 0 ? 0.04 : 0));
        // (the left side's blades turned over, so their leading edge still faces up and out: no mirroring)
        const base = M(h, s > 0 ? [0, 0, th] : [Math.PI, 0, Math.PI + th]);
        const z = new THREE.Matrix4().makeTranslation(0, 0, 0.06 * (k - 1) + (dk > 0 ? 0.02 : -0.02));
        const at = new THREE.Matrix4().multiplyMatrices(z, base);
        b.add(blade(len, 0.2, 0.3), { part, color: (x, y, zz) => mix(PAINT, FRAME, sstep(0.55, 0.25, Math.hypot(x - h[0], y - h[1]))), accent: (x, y) => sstep(0.25, 0.55, Math.hypot(x - h[0], y - h[1])), accentGlow: 0.05, m: at });
        // Lacquer inlays on both faces, with a brass rib and diamond at the tip.
        const detail = (x, y, angle) => at.clone().multiply(M([x, y, 0], [0, 0, angle]));
        b.add(rbox(len * 0.64, 0.078, 0.064), { part, color: FRAME, m: detail(len * 0.51, -0.026, -0.022) });
        b.add(rbox(len * 0.65, 0.022, 0.07), { part, color: GOLD, m: detail(len * 0.51, -0.025, -0.022) });
        b.add(rbox(0.105, 0.105, 0.067), { part, color: GOLD, m: detail(len * 0.91, 0.04, Math.PI / 4) });
        // the glowing edge along the blade's leading edge, out toward the tip
        const edge = new THREE.Matrix4().multiplyMatrices(at, M([len * 0.6, 0.155, 0], [0, 0, 0.055]));
        b.add(rbox(len * 0.62, 0.035, 0.06, 0.015), { part, color: [1, 1, 1], accent: 0.6, glow: [0.35, 0.35, 0.35], accentGlow: 1.8, m: edge });
        b.add(cyl(0.05, 0.05, 0.08, 10), { part, color: GOLD, m: new THREE.Matrix4().multiplyMatrices(at, M([0.12, 0, 0], [Math.PI / 2, 0, 0])) });
      }
    });
  }
  // ---- thrusters: a bell, a gold lip, the fire inside
  for (const s of [-1, 1]) {
    const n = NOZZLE(s), part = P.thr;
    const tilt = M(n, [-0.35, 0, 0]);
    const bell = lathe([[0.13, 0], [0.15, -0.12], [0.19, -0.3], [0.235, -0.48], [0.2, -0.5], [0.16, -0.34], [0.12, -0.12], [0.1, -0.02]], 16);
    b.add(bell, { part, color: (x, y, z, nx, ny, nz) => mix(JOINT, DARKGOLD, sstep(-0.3, -0.5, y - n[1])), m: tilt });
    b.add(new THREE.TorusGeometry(0.22, 0.025, 6, 18), { part, color: GOLD, m: tilt.clone().multiply(M([0, -0.49, 0], [Math.PI / 2, 0, 0])) });
    b.add(new THREE.CircleGeometry(0.16, 16), { part, color: hex(0xffb55a), glow: [3, 1.6, 0.5], m: tilt.clone().multiply(M([0, -0.34, 0], [Math.PI / 2, 0, 0])) });
  }
  // ---- the lantern: on a bracket at the chest's right, red-capped washi lit from inside
  b.add(cyl(0.025, 0.025, 0.2, 6), { part: P.body, color: JOINT, m: M([LAMP[0], LAMP[1], LAMP[2] + 0.07], [Math.PI / 2, 0, 0]) });
  const lp = [];
  for (let i = 0; i <= 14; i++) { const v = i / 14; lp.push([0.07 + 0.055 * Math.sin(v * Math.PI), v * 0.3 - 0.15]); }
  const paper = (x, y) => { const v = (y - LAMP_C[1]) / 0.3 + 0.5, rib = 0.5 + 0.5 * Math.cos(v * Math.PI * 2 * 7); return 0.75 + 0.25 * Math.sin(v * Math.PI) - 0.18 * rib ** 6; };
  b.add(lathe(lp, 16), { part: P.lamp, color: (x, y) => [1, 0.93 * paper(x, y), 0.78 * paper(x, y)], accent: 0.3, glow: (x, y) => [1.7 * paper(x, y), 1.05 * paper(x, y), 0.45 * paper(x, y)], accentGlow: 0.5, m: M(LAMP_C) });
  for (const d of [1, -1]) b.add(cyl(0.065, 0.075, 0.04, 14), { part: P.lamp, color: hex(0x2a1d1a), m: M([LAMP_C[0], LAMP_C[1] + d * 0.16, LAMP_C[2]], [d > 0 ? 0 : Math.PI, 0, 0]) });
  b.add(cyl(0.006, 0.006, 0.16, 4), { part: P.lamp, color: INK, m: M([LAMP_C[0], LAMP_C[1] + 0.24, LAMP_C[2]]) });
  litTrims(b);
  growHead(b);
  return b;
}
// the gold trims: a faint glow of their own at night (the outline reads against the dark; never the whole machine)
function litTrims(b) {
  for (let i = 0; i < b.col.length / 3; i++) {
    if (b.glw[3 * i] + b.glw[3 * i + 1] + b.glw[3 * i + 2] > 0) continue;
    const r = b.col[3 * i], g = b.col[3 * i + 1], bl = b.col[3 * i + 2];
    if (Math.abs(r - GOLD[0]) + Math.abs(g - GOLD[1]) + Math.abs(bl - GOLD[2]) < 0.02) { b.glw[3 * i] = 0.3; b.glw[3 * i + 1] = 0.2; b.glw[3 * i + 2] = 0.07; }
  }
}
// the head a size larger than built (a mascot's proportions), about the neck
function growHead(b, k = 1.16) {
  const c = [0, 3.4, 0.22];
  for (let i = 0; i < b.av.length / 4; i++) {
    if (b.av[4 * i] !== P.head) continue;
    for (let a = 0; a < 3; a++) b.pos[3 * i + a] = c[a] + (b.pos[3 * i + a] - c[a]) * k;
  }
}

// far away: the same parts as plain blocks (a few hundred triangles)
function farModel(type) {
  const b = new Builder(type);
  b.add(rbox(1.5, 1.6, 1.1, 0.3, 1), { part: P.body, color: FRAME, m: M([0, 2.45, 0.15]) });
  b.add(rbox(1.36, 0.5, 0.2, 0.08, 1), { part: P.body, color: PAINT, accent: 1, m: M([0, 2.36, -0.47]) });
  b.add(rbox(0.9, 0.8, 0.45, 0.2, 1), { part: P.body, color: FRAME, m: M([0, 2.75, 0.8]) });
  b.add(sphere(0.48, 10, 7), { part: P.head, color: MASK, m: M(HEAD_C, [0, 0, 0], [1.04, 0.9, 1]) });
  b.add(sphere(0.12, 6, 4), { part: P.head, color: hex(0xffd27a), glow: [2.6, 1.7, 0.6], m: M([0, HEAD_C[1], HEAD_C[2] - 0.45], [0, 0, 0], [2.2, 0.5, 0.5]) });
  for (const [s, parts] of [[-1, [P.wl0, P.wl1, P.wl2]], [1, [P.wr0, P.wr1, P.wr2]]]) {
    const h = HINGE(s);
    parts.forEach((part, k) => {
      const th = THREE.MathUtils.degToRad(WING_ANG[k]);
      b.add(rbox(BLADE_LEN, 0.4, 0.06, 0.03, 1), { part, color: PAINT, accent: 1, accentGlow: 0.6, m: M(h, s > 0 ? [0, 0, th] : [Math.PI, 0, Math.PI + th]).multiply(M([BLADE_LEN / 2, 0, 0])) });
    });
  }
  for (const [part, s] of [[P.al, -1], [P.ar, 1]]) b.add(rbox(0.5, 1.4, 0.6, 0.18, 1), { part, color: PAINT, accent: 1, m: M([s * 1.05, 2.4, 0.08]) });
  for (const [part, shin, s] of [[P.ll, P.sl, -1], [P.lr, P.sr, 1]]) {
    b.add(rbox(0.5, 0.6, 0.52, 0.16, 1), { part, color: JOINT, m: M([s * 0.31, 1.2, 0.0]) });
    b.add(rbox(0.56, 1.1, 0.66, 0.16, 1), { part: shin, color: PAINT, accent: 1, m: M([s * 0.31, 0.38, -0.02]) });
  }
  for (const s of [-1, 1]) b.add(cyl(0.2, 0.2, 0.4, 8), { part: P.thr, color: hex(0xffb55a), glow: [3, 1.6, 0.5], m: M([NOZZLE(s)[0], NOZZLE(s)[1] - 0.25, NOZZLE(s)[2] + 0.08], [-0.35, 0, 0]) });
  growHead(b);
  return b;
}

function buildGeometry() {
  const pos = [], nor = [], col = [], glw = [], av = [], idx = [];
  for (const b of [mechaModel(0), farModel(1)]) {
    const base = pos.length / 3;
    for (const [to, from] of [[pos, b.pos], [nor, b.nor], [col, b.col], [glw, b.glw], [av, b.av]]) for (const v of from) to.push(v); // (too many for push(...))
    for (const i of b.idx) idx.push(base + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aGlow', new THREE.Float32BufferAttribute(glw, 3));
  g.setAttribute('aAv', new THREE.Float32BufferAttribute(av, 4));
  g.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  return g;
}

// where each avatar sits in the cockpit: [x, y, z, scale] from SEAT (its head and shoulders above the rim)
export const SEATS = { shiba: [0, 0.02, 0.02, 1.25], cat: [0, -0.1, 0.0, 1.15], daruma: [0, -0.06, 0.02, 1.15], fox: [0, -0.1, 0.04, 1.0], lantern: [0, -0.3, 0.02, 0.5] }; // (the lantern: its lower half down in the cockpit, the upper half and its cap above the rim)

// ---------------------------------------------------------------- materials for the fire and the glows
// the thrusters' flames: a lathe along +y (0 at the nozzle, 1 at the tip), one instance per flame layer
function flameMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: env.uTime },
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    vertexShader: /* glsl */ `
      attribute vec4 iA, iB, iC; // rows of the flame's frame (its +y along the jet)
      attribute vec4 iP;         // length, radius, brightness, flicker seed
      attribute vec3 iCol;
      varying float vT, vFace, vB;
      varying vec3 vCol;
      uniform float uTime;
      void main() {
        float wob = 1.0 + 0.08 * sin(uTime * 53.0 + iP.w * 7.0) + 0.05 * sin(uTime * 31.0 + iP.w * 3.0);
        vec3 p = vec3(position.x * iP.y, position.y * iP.x * wob, position.z * iP.y);
        vec3 w = vec3(dot(iA.xyz, p) + iA.w, dot(iB.xyz, p) + iB.w, dot(iC.xyz, p) + iC.w);
        vec3 n = vec3(dot(iA.xyz, normal), dot(iB.xyz, normal), dot(iC.xyz, normal));
        float nl = length(n);
        vFace = nl > 1e-4 ? abs(dot(n / nl, normalize(cameraPosition - w))) : 0.0; // (the tip's normal can be nothing: no NaN into the glow)
        vT = position.y; vB = iP.z; vCol = iCol;
        gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying float vT, vFace, vB;
      varying vec3 vCol;
      void main() {
        float along = pow(1.0 - vT, 1.6);
        float body = pow(vFace, 1.3);
        vec3 c = vCol * body * along * vB * (0.9 + 0.1 * sin(vT * 23.0 - vB * 7.0));
        gl_FragColor = vec4(clamp(c, 0.0, 8.0), 0.0);
      }`,
  });
}
function flameGeometry() {
  const pts = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    pts.push(new THREE.Vector2(Math.max(0.001, Math.sin(Math.min(1, t * 3.2 + 0.25) * Math.PI / 2) * (1 - t) ** 0.8), t));
  }
  const g = new THREE.LatheGeometry(pts, 14);
  const q = new THREE.InstancedBufferGeometry();
  q.index = g.index;
  q.setAttribute('position', g.attributes.position);
  q.setAttribute('normal', g.attributes.normal);
  return q;
}
// soft round glows that face the camera (the lantern's halo, the nozzles, the eyes, the unfolding flash)
function glowMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    vertexShader: /* glsl */ `
      attribute vec4 iAt;  // x y z, size
      attribute vec4 iCol; // rgb, ring (0 a soft disc, 1 a ring)
      varying vec2 vUv;
      varying vec4 vCol;
      void main() {
        vUv = position.xy; vCol = iCol;
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 p = iAt.xyz + (right * position.x + up * position.y) * iAt.w;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying vec4 vCol;
      void main() {
        float r = length(vUv);
        float disc = pow(1.0 - smoothstep(0.0, 1.0, r), 2.2);
        float ring = exp(-pow((r - 0.72) / 0.09, 2.0)) * (1.0 - smoothstep(0.9, 1.0, r));
        gl_FragColor = vec4(vCol.rgb * mix(disc, ring + disc * 0.25, vCol.a), 0.0);
      }`,
  });
}

// ---------------------------------------------------------------- the system (shared)
const MAX = 32;
const W = 2 + PARTS * 3;
const FAR = 160, REACH = 900;
let shared = null;
export function mechaSystem(scene) {
  if (!shared) shared = new MechaSystem(scene);
  else if (scene && shared.mesh.parent !== scene) scene.add(shared.mesh, shared.flames, shared.glows);
  return shared;
}
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _u = new THREE.Vector3(), _m = new THREE.Matrix4(), _n = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const sph = new THREE.Sphere(new THREE.Vector3(), 5);

export class MechaSystem {
  constructor(scene) {
    this.data = new Float32Array(W * 4 * MAX);
    this.tex = new THREE.DataTexture(this.data, W, MAX, THREE.RGBAFormat, THREE.FloatType);
    this.tex.minFilter = this.tex.magFilter = THREE.NearestFilter;
    this.tex.needsUpdate = true;
    const geo = buildGeometry(), g = new THREE.InstancedBufferGeometry();
    g.index = geo.index;
    for (const [k, a] of Object.entries(geo.attributes)) g.setAttribute(k, a);
    g.instanceCount = 0;
    this.triangles = geo.index.count / 3;
    this.mesh = new THREE.Mesh(g, cityMaterial(this.tex));
    this.mesh.material.defines.MECHA_ARMOUR = 1;
    this.mesh.frustumCulled = false;
    this.mesh.name = 'mechas';
    // flames: six per mecha (a core and a mantle on each back thruster, one at each calf)
    const fg = flameGeometry(), nf = MAX * 6;
    this.fA = new THREE.InstancedBufferAttribute(new Float32Array(nf * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.fB = new THREE.InstancedBufferAttribute(new Float32Array(nf * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.fC = new THREE.InstancedBufferAttribute(new Float32Array(nf * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.fP = new THREE.InstancedBufferAttribute(new Float32Array(nf * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.fCol = new THREE.InstancedBufferAttribute(new Float32Array(nf * 3), 3).setUsage(THREE.DynamicDrawUsage);
    fg.setAttribute('iA', this.fA); fg.setAttribute('iB', this.fB); fg.setAttribute('iC', this.fC); fg.setAttribute('iP', this.fP); fg.setAttribute('iCol', this.fCol);
    fg.instanceCount = 0;
    this.flames = new THREE.Mesh(fg, flameMaterial());
    this.flames.frustumCulled = false;
    this.flames.renderOrder = 3;
    this.flames.name = 'mecha flames';
    // glows: up to ten per mecha
    const q = new THREE.InstancedBufferGeometry(), ng = MAX * 10;
    q.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    q.setIndex([0, 2, 1, 0, 3, 2]);
    this.gAt = new THREE.InstancedBufferAttribute(new Float32Array(ng * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.gCol = new THREE.InstancedBufferAttribute(new Float32Array(ng * 4), 4).setUsage(THREE.DynamicDrawUsage);
    q.setAttribute('iAt', this.gAt);
    q.setAttribute('iCol', this.gCol);
    q.instanceCount = 0;
    this.glows = new THREE.Mesh(q, glowMaterial());
    this.glows.frustumCulled = false;
    this.glows.renderOrder = 3;
    this.glows.name = 'mecha glows';
    if (scene) scene.add(this.mesh, this.flames, this.glows);
    this.n = this.nf = this.ng = 0;
    this.cam = new THREE.Vector3();
    this.frustum = new THREE.Frustum();
    this.night = 0;
    this.extra = []; // rigs drawn by hand (stills and tests)
  }
  begin(camera, night = 0) {
    this.n = this.nf = this.ng = 0;
    this.night = night;
    this.hasCam = !!camera;
    if (camera) {
      this.cam.copy(camera.position);
      camera.updateMatrixWorld();
      _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(_m);
    }
  }
  draw(rig) {
    if (!rig.visible || this.n >= MAX) return false;
    const c = rig.centre, d = this.hasCam ? this.cam.distanceTo(c) : 0;
    if (d > REACH) return false;
    if (this.hasCam && !this.frustum.intersectsSphere(sph.set(c, 6))) return false;
    const far = d > FAR, i = this.n++, o = i * W * 4, D = this.data, night = this.night;
    D[o] = far ? 1 : 0;
    D[o + 2] = 0.6 + 0.4 * night;
    D[o + 4] = rig.colour.r; D[o + 5] = rig.colour.g; D[o + 6] = rig.colour.b;
    for (let p = 0; p < PARTS; p++) writeRows(D, o + 8 + p * 12, rig.mats[p]);
    // the flames
    const col = rig.colour;
    for (const k of [0, 1]) {
      const f = rig.flame;
      if (f.len < 0.05) continue;
      const at = rig.nozzleAt[k], dir = rig.nozzleDir[k];
      // the mantle: warm, tinted with the player's colour; the core: white-gold, shorter
      this.flame(at, dir, f.len, 0.21 * rig.scale, f.bright * 0.9, mix([1.0, 0.55, 0.22], [col.r, col.g, col.b], 0.45), k * 1.7 + rig.seed);
      this.flame(at, dir, f.len * 0.55, 0.11 * rig.scale, f.bright * 1.6, [1.0, 0.86, 0.58], k * 2.3 + rig.seed + 5);
      // the glow round the nozzle
      const g = (0.5 + 0.5 * night) * f.bright;
      this.glow(at.x + dir.x * 0.35, at.y + dir.y * 0.35, at.z + dir.z * 0.35, (0.4 + 0.12 * f.len) * rig.scale, 0.42 * g, 0.2 * g, 0.07 * g, 0);
    }
    // the calf thrusters: small, steady at a hover, a little longer at speed
    if (!far && rig.flame.len > 0.05) for (const k of [0, 1]) {
      const at = rig.bootAt[k], dir = rig.bootDir[k], bl = (0.3 + 0.25 * rig.fast) * rig.scale * Math.min(1, rig.flame.len * 2);
      this.flame(at, dir, bl, 0.1 * rig.scale, rig.flame.bright * 0.8, mix([1.0, 0.55, 0.22], [col.r, col.g, col.b], 0.45), k * 3.1 + rig.seed + 2);
    }
    // the fire's light on its own back and legs, and the lantern's on the chest (soft washes, at night)
    if (!far && night > 0.05) {
      const g = night * rig.flame.bright * 0.24, S = rig.spillAt;
      this.glow(S.x, S.y, S.z, 1.9 * rig.scale, g * 1.0, g * 0.52, g * 0.2, 0);
      const L = rig.lampAt, gl = night * 0.1;
      this.glow(L.x, L.y + 0.15, L.z, 1.5 * rig.scale, gl, gl * 0.66, gl * 0.32, 0);
    }
    if (!far || night > 0.2) {
      // the lantern's halo and the eyes, mostly at night
      const L = rig.lampAt, k = 0.08 + 0.42 * night;
      this.glow(L.x, L.y, L.z, 0.9 * rig.scale, 0.95 * k, 0.62 * k, 0.3 * k, 0);
      const E = rig.eyeAt, ke = 0.05 + 0.3 * night;
      this.glow(E.x, E.y, E.z, 0.75 * rig.scale, ke, 0.7 * ke, 0.35 * ke, 0);
    }
    // the unfolding flash: a ring in the player's colour round the avatar
    if (rig.flash > 0.01) {
      const S = rig.seatAt, f = rig.flash;
      this.glow(S.x, S.y + 0.5, S.z, 1.2 + 2.8 * (1 - f), col.r * f * 1.4, col.g * f * 1.4, col.b * f * 1.4, 1);
      this.glow(S.x, S.y + 0.5, S.z, 1.6, col.r * f * 0.5 + 0.3 * f, col.g * f * 0.5 + 0.3 * f, col.b * f * 0.5 + 0.3 * f, 0);
    }
    if (rig.trail.parent) rig.updateTrail(rig.trailF || 0, this.hasCam ? this.cam : rig.centre);
    rig.drawnFar = far;
    return true;
  }
  flame(at, dir, len, rad, bright, col, seed) {
    if (this.nf >= MAX * 6) return;
    const i = this.nf++;
    // a frame with +y along the jet
    _u.copy(Math.abs(dir.y) < 0.9 ? Y : X);
    _v.crossVectors(_u, dir).normalize(); // x
    _w.crossVectors(dir, _v); // z
    this.fA.array.set([_v.x, dir.x, _w.x, at.x], i * 4);
    this.fB.array.set([_v.y, dir.y, _w.y, at.y], i * 4);
    this.fC.array.set([_v.z, dir.z, _w.z, at.z], i * 4);
    this.fP.array.set([len, rad, bright, seed], i * 4);
    this.fCol.array.set(col, i * 3);
  }
  glow(x, y, z, size, r, g, b, ring) {
    if (this.ng >= MAX * 10) return;
    const i = this.ng++;
    this.gAt.array.set([x, y, z, size], i * 4);
    this.gCol.array.set([r, g, b, ring], i * 4);
  }
  end() {
    for (const r of this.extra) this.draw(r);
    this.mesh.geometry.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n) this.tex.needsUpdate = true;
    this.flames.geometry.instanceCount = this.nf;
    this.flames.visible = this.nf > 0;
    if (this.nf) for (const a of [this.fA, this.fB, this.fC, this.fP, this.fCol]) { a.needsUpdate = true; a.addUpdateRange(0, this.nf * a.itemSize); }
    this.glows.geometry.instanceCount = this.ng;
    this.glows.visible = this.ng > 0;
    if (this.ng) for (const a of [this.gAt, this.gCol]) { a.needsUpdate = true; a.addUpdateRange(0, this.ng * a.itemSize); }
  }
}
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0);

// ---------------------------------------------------------------- one mecha's motion
const wrap = (a) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const ease = (x) => smooth(0, 1, x);
const damp = (k, dt) => 1 - Math.exp(-k * dt);
const lerp = (a, b, t) => a + (b - a) * t;
const backOut = (x) => { const c = 1.6; x = clamp(x, 0, 1) - 1; return 1 + (c + 1) * x * x * x + c * x * x; };
const D2R = Math.PI / 180;
const TRAIL = 26, TRAIL_LEN = 6.5; // points (0.5 m apart or more), and the streak's length off each wing tip (m)
const UNFOLD = 0.55, FOLD = 0.45; // seconds
// wing poses: each part's blade angle (degrees up from level, as built: WING_ANG) and the sweep back (rad)
const WINGS = {
  hover: { th: [8, 40, 74], sweep: 0.12 },
  fast: { th: [-58, -44, -30], sweep: 0.5 },
  brake: { th: [-16, 44, 104], sweep: -0.35 },
  folded: { th: [-84, -86, -88], sweep: 0.95 },
};

export class MechaRig {
  constructor(colour = '#ff8a3d') {
    this.colour = new THREE.Color(colour);
    this.mats = Array.from({ length: PARTS }, () => new THREE.Matrix4());
    this.body = new THREE.Matrix4();
    this.seatMatrix = new THREE.Matrix4();
    this.centre = new THREE.Vector3();
    this.seatAt = new THREE.Vector3();
    this.lampAt = new THREE.Vector3();
    this.eyeAt = new THREE.Vector3();
    this.nozzleAt = [new THREE.Vector3(), new THREE.Vector3()];
    this.nozzleDir = [new THREE.Vector3(), new THREE.Vector3()];
    this.bootAt = [new THREE.Vector3(), new THREE.Vector3()];
    this.bootDir = [new THREE.Vector3(), new THREE.Vector3()];
    this.spillAt = new THREE.Vector3(); // (where the fire lights the back and the legs)
    this.tipAt = [new THREE.Vector3(), new THREE.Vector3()];
    this.flame = { len: 0, bright: 0 };
    this.seed = Math.random() * 10;
    this.t = Math.random() * 10;
    this.deploy = 0;
    this.flying = false;
    this.visible = false;
    this.yaw = null;
    this.pitch = 0;
    this.roll = 0;
    this.speed = 0;
    this.brake = 0;
    this.fast = 0;
    this.lamp = [0, 0]; // swing angle, rate
    this.lift = 0;
    this.flash = 0;
    this.scale = 1;
    // the wing-tip light trails: two ribbons, newest point first
    this.trailPts = [[], []];
    const g = new THREE.BufferGeometry();
    this.trailPos = new Float32Array(2 * TRAIL * 2 * 3);
    this.trailCol = new Float32Array(2 * TRAIL * 2 * 3);
    g.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.trailCol, 3));
    const idx = [];
    for (let r = 0; r < 2; r++) for (let i = 0; i < TRAIL - 1; i++) { const o = r * TRAIL * 2; idx.push(o + 2 * i, o + 2 * i + 1, o + 2 * i + 2, o + 2 * i + 1, o + 2 * i + 3, o + 2 * i + 2); }
    g.setIndex(idx);
    this.trail = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    this.trail.frustumCulled = false;
    this.trail.visible = false;
    this.trail.name = 'mecha trail';
  }
  setColour(c) {
    this.colour.set(c);
  }
  // in: { x, y, z: the flyer's eye (flying) or the avatar's feet (on foot), vx, vy, vz, yaw (the view's,
  //       for the heading at rest), heading (on foot: the avatar's), flying }
  update(dt, s) {
    dt = Math.min(dt, 0.1);
    this.t += dt;
    const flying = !!s.flying;
    if (flying && !this.flying) {
      if (this.deploy <= 0) this.yaw = s.yaw ?? 0;
      this.flash = Math.max(this.flash, this.deploy < 0.5 ? 1 : 0);
    }
    this.flying = flying;
    this.deploy = clamp(this.deploy + (flying ? dt / UNFOLD : -dt / FOLD), 0, 1);
    this.flash = Math.max(0, this.flash - dt / 0.5);
    this.visible = this.deploy > 0.001;
    if (!this.visible) {
      this.trail.visible = false;
      this.trailPts[0].length = this.trailPts[1].length = 0;
      this.speed = this.brake = this.fast = this.roll = 0;
      this.pitch = 0;
      return;
    }
    const vx = s.vx || 0, vy = s.vy || 0, vz = s.vz || 0, hs = Math.hypot(vx, vz), sp = Math.hypot(hs, vy);
    const was = this.speed;
    this.speed += ((flying ? sp : 0) - this.speed) * damp(6, dt);
    const fast = flying ? smooth(3, 45, this.speed) * 0.88 + smooth(70, 200, this.speed) * 0.12 : 0;
    this.fast = fast;
    // a hard stop: the wings open as air brakes and the body flares up
    const decel = (was - this.speed) / Math.max(dt, 1e-3);
    const braking = flying && this.speed > 5 && decel > 18 ? 1 : 0;
    this.brake += (braking - this.brake) * damp(braking ? 9 : 2.2, dt);
    // the heading: where it goes, or (at rest) where the player looks
    if (this.yaw === null) this.yaw = s.yaw ?? 0;
    const want = flying ? (hs > 1.5 ? Math.atan2(vx, -vz) : s.yaw ?? this.yaw) : s.heading ?? this.yaw;
    const step = wrap(want - this.yaw) * damp(flying ? 4 + 5 * fast : 8, dt);
    this.yaw = wrap(this.yaw + step);
    const turn = step / Math.max(dt, 1e-3);
    // pitch: level with the path when fast (it climbs and dives with it), upright at a hover
    const e = Math.atan2(vy, Math.max(hs, 0.5));
    const lean = -0.28 * smooth(0.5, 9, hs) + clamp(-vy * 0.02, -0.15, 0.15);
    let pitchT = -(Math.PI / 2 - e) * fast * 0.8 + (lean - 0.13) * (1 - fast); // (at most 0.8 of the way: it flies leaning, head up, not lying flat)
    pitchT *= 1 - 0.75 * this.brake;
    if (!flying) pitchT = 0;
    this.pitch += (pitchT - this.pitch) * damp(5, dt);
    const rollT = flying ? clamp(-turn * (0.3 + 0.55 * fast), -1.05, 1.05) : 0;
    this.roll += (rollT - this.roll) * damp(4, dt);
    const bob = flying ? Math.sin(this.t * 1.7) * 0.1 * (1 - fast) : 0;
    // the frame: about the seat, at the flyer's eye less the seat's drop (or round the avatar on foot)
    const sx = s.x, sy = flying ? s.y - 1.25 + bob : s.y, sz = s.z;
    const k = ease(this.deploy);
    this.scale = 0.12 + 0.88 * backOut(this.deploy);
    _q.setFromAxisAngle(Y, -this.yaw);
    _q2.setFromAxisAngle(X, this.pitch * k);
    _q.multiply(_q2);
    const f = this.fast;
    _u.set(0, -f, 1 - f).normalize();
    _q2.setFromAxisAngle(_u, this.roll * k);
    _q.multiply(_q2);
    // keep the feet off the street (the eye can fly down to 1.2 m)
    _v.set(0, (-SEAT[1] - 0.18) * this.scale, 0).applyQuaternion(_q); // (the soles, roughly)
    const low = sy + _v.y;
    this.lift += (Math.max(0, 0.15 - low) - this.lift) * damp(10, dt);
    this.seatMatrix.makeRotationFromQuaternion(_q).setPosition(sx, sy + this.lift, sz);
    this.seatAt.set(sx, sy + this.lift, sz);
    this.body.copy(this.seatMatrix).multiply(_m.makeScale(this.scale, this.scale, this.scale)).multiply(_n.makeTranslation(-SEAT[0], -SEAT[1], -SEAT[2]));
    this.centre.set(0, 2.4, 0.2).applyMatrix4(this.body);
    this.pose(k);
    this.effects(dt, k);
  }

  // the parts about their pivots
  pose(k) {
    const f = this.fast, b = this.brake, t = this.t, still = 1 - f;
    const B = this.body, out = this.mats;
    out[P.body].copy(B);
    const part = (idx, pv, r, tr = [0, 0, 0]) => {
      _e.set(r[0], r[1], r[2], 'YXZ');
      _q.setFromEuler(_e);
      out[idx].copy(B).multiply(_m.makeTranslation(pv[0] + tr[0], pv[1] + tr[1], pv[2] + tr[2])).multiply(_n.makeRotationFromQuaternion(_q)).multiply(_m.makeTranslation(-pv[0], -pv[1], -pv[2]));
    };
    // unfolding: the legs, then the arms and head, then the wings (staggered)
    const kLeg = ease((k - 0.05) / 0.6), kArm = ease((k - 0.15) / 0.6), kHead = ease((k - 0.3) / 0.6), kWing = ease((k - 0.35) / 0.65);
    // wings
    for (const [s, parts] of [[-1, [P.wl0, P.wl1, P.wl2]], [1, [P.wr0, P.wr1, P.wr2]]]) {
      parts.forEach((idx, j) => {
        let th = lerp(WINGS.hover.th[j], WINGS.fast.th[j], f) + (Math.sin(t * 1.25 - j * 0.45) * 7 + Math.sin(t * 2.9 + j) * 1.5) * still; // (a slow beat at a hover)
        th = lerp(th, WINGS.brake.th[j], b);
        th = lerp(WINGS.folded.th[j], th, kWing);
        let sw = lerp(lerp(WINGS.hover.sweep + 0.06 * Math.sin(t * 1.25 + 0.8) * still, WINGS.fast.sweep, f), WINGS.brake.sweep, b);
        sw = lerp(WINGS.folded.sweep, sw, kWing);
        const spread = (th - WING_ANG[j]) * D2R;
        part(idx, HINGE(s), [0, -s * sw, s * spread]); // (spread in the fan's plane, then swept back about the hinge)
      });
    }
    // arms: out a little at a hover, back along the body when fast, forward to brace when braking; tucked folded
    for (const [idx, s] of [[P.al, -1], [P.ar, 1]]) {
      const rx = lerp(0.3 + (s > 0 ? 0.12 : -0.04) + 0.07 * Math.sin(t * 1.3 + s), -0.45, f) + b * 0.6; // (a little forward, not the same)
      const rz = s * lerp(0.46 + 0.06 * Math.sin(t * 1.1 + s), 0.04, f) + s * b * 0.25; // (held out from the body)
      part(idx, [s * 0.86, 2.96, 0.08], [lerp(0.9, rx, kArm), 0, lerp(-s * 0.1, rz, kArm)]);
    }
    // legs: dangling at a hover (one a little ahead), straight back when fast, forward under braking; tucked up folded
    for (const [idx, shin, s] of [[P.ll, P.sl, -1], [P.lr, P.sr, 1]]) {
      const sw = Math.sin(t * 1.4 + (s > 0 ? 1.4 : 0)) * still;
      const rx = lerp((s > 0 ? 0.55 : -0.02) + 0.08 * sw, -0.12, f) + b * 0.6; // (the right leg up and bent, the left trailing)
      const knee = lerp((s > 0 ? -1.0 : -0.22) - 0.1 * sw, -0.06, f) - b * 0.35;
      const rz = s * lerp(s > 0 ? 0.06 : 0.14, 0.02, f);
      part(idx, [s * 0.3, 1.5, 0.04], [lerp(1.3, rx, kLeg), 0, rz], [0, lerp(0.4, 0, kLeg), 0]);
      // the shin hangs from the knee (in the thigh's frame)
      _e.set(lerp(-1.6, knee, kLeg), 0, 0, 'YXZ');
      _q.setFromEuler(_e);
      const kp = [s * 0.3, 0.95, 0.04];
      out[shin].copy(out[idx]).multiply(_m.makeTranslation(kp[0], kp[1], kp[2])).multiply(_n.makeRotationFromQuaternion(_q)).multiply(_m.makeTranslation(-kp[0], -kp[1], -kp[2]));
    }
    // the head looks where it flies (up from the body when level), and pops up as it unfolds
    part(P.head, [0, 3.35, 0.24], [lerp(-0.5, 0.95 * f - 0.25 * b + 0.04 * Math.sin(t * 0.9), kHead), 0.05 * Math.sin(t * 0.6) * still, 0], [0, lerp(-0.35, 0, kHead), 0]);
    // the lantern hangs (it swings with the body's motion); the thrusters tilt so that when it flies level
    // the fire streams back and a little down (seen from the chase camera: a streak, not a disc)
    part(P.lamp, LAMP, [this.lamp[0], 0, 0]);
    part(P.thr, NOZZLE(1), [0.56 * f * (1 - b) - 0.2 * b, 0, 0]);
  }

  effects(dt, k) {
    const f = this.fast, b = this.brake, M_ = this.mats;
    // the lantern: a pendulum hanging toward the ground whatever the body's pitch
    const L = this.lamp, target = clamp(-this.pitch, -1.2, 1.2);
    L[1] += (-(L[0] - target) * 40 - L[1] * 3.5) * dt;
    L[0] += L[1] * dt;
    this.lampAt.set(...LAMP_C).applyMatrix4(M_[P.lamp]);
    this.eyeAt.set(HEAD_C[0], HEAD_C[1] + 0.17, HEAD_C[2] - 0.48).applyMatrix4(M_[P.head]);
    // the nozzles: where the fire comes out, and which way
    for (const [i, idx, s] of [[0, P.thr, -1], [1, P.thr, 1]]) {
      const n = NOZZLE(s);
      _v.copy(NOZZLE_AXIS).multiplyScalar(NOZZLE_LEN);
      this.nozzleAt[i].set(n[0] + _v.x, n[1] + _v.y, n[2] + _v.z).applyMatrix4(M_[idx]);
      this.nozzleDir[i].copy(NOZZLE_AXIS).transformDirection(M_[idx]);
    }
    for (const [i, idx, s] of [[0, P.sl, -1], [1, P.sr, 1]]) {
      const n = BOOT(s);
      _v.copy(BOOT_AXIS).multiplyScalar(0.2);
      this.bootAt[i].set(n[0] + _v.x, n[1] + _v.y, n[2] + _v.z).applyMatrix4(M_[idx]);
      this.bootDir[i].copy(BOOT_AXIS).transformDirection(M_[idx]);
    }
    this.spillAt.set(0, 1.55, 1.05).applyMatrix4(M_[P.body]);
    const on = smooth(0.55, 0.9, k);
    const flick = 0.9 + 0.1 * Math.sin(this.t * 37 + this.seed);
    this.flame.len = on * (0.55 + 0.25 * flick + 3.4 * f + 2.4 * smooth(80, 220, this.speed)) * (1 - 0.65 * b) * this.scale;
    this.flame.bright = on * (0.75 + 1.1 * f) * flick;
    // the wing tips' light trails
    for (const [i, idx, s] of [[0, P.wl2, -1], [1, P.wr2, 1]]) {
      const h = HINGE(s), th = (WING_ANG[2] + 7) * D2R, len = BLADE_LEN * (0.82 + 0.24 + 0.04) * 1.04;
      this.tipAt[i].set(h[0] + s * Math.cos(th) * len, h[1] + Math.sin(th) * len, h[2] + 0.02).applyMatrix4(M_[idx]);
    }
    this.trail.visible = false; // (until drawn)
    this.trailF = smooth(0.55, 1, f) * k; // (the ribbons are laid out when drawn: they face the camera)
    this.layTrail(this.trailF);
  }

  // the wing tips' points (each frame, after posing)
  layTrail(f) {
    for (let r = 0; r < 2; r++) {
      const pts = this.trailPts[r], tip = this.tipAt[r];
      if (f <= 0.05) pts.length = 0;
      else {
        if (!pts.length || pts[0].distanceToSquared(tip) > 0.25) pts.unshift(tip.clone());
        else pts[0].copy(tip);
        if (pts.length > TRAIL) pts.length = TRAIL;
        // a streak of at most TRAIL_LEN metres (at speed the points are far apart)
        let run = 0;
        for (let i = 1; i < pts.length; i++) {
          run += pts[i].distanceTo(pts[i - 1]);
          if (run > TRAIL_LEN) { pts.length = i + 1; break; }
        }
      }
    }
  }
  // the ribbons, as seen from eye: each a strip across the line of sight, widest and brightest at the tip
  updateTrail(f, eye) {
    const c = this.colour, show = f > 0.05;
    for (let r = 0; r < 2; r++) {
      const pts = this.trailPts[r], tip = this.tipAt[r];
      const n = pts.length;
      for (let i = 0; i < TRAIL; i++) {
        const q = pts[Math.min(i, Math.max(0, n - 1))] || tip, a = i < n ? 1 - i / n : 0;
        // the ribbon's width: across both its run and the line of sight (it faces the camera)
        const nx = pts[Math.min(i + 1, n - 1)], pv = pts[Math.min(Math.max(i - 1, 0), n - 1)];
        _w.set(0, 1, 0);
        if (n > 1) {
          _u.subVectors(pv, nx);
          _v.subVectors(eye, q);
          _w.crossVectors(_u, _v);
          if (_w.lengthSq() > 1e-8) _w.normalize();
          else _w.set(0, 1, 0);
        }
        const wdt = 0.13 * a * f, kk = 0.6 * f * a ** 3;
        for (let e = 0; e < 2; e++) {
          const o = (r * TRAIL * 2 + 2 * i + e) * 3, sg = e ? 1 : -1;
          this.trailPos[o] = q.x + _w.x * wdt * sg;
          this.trailPos[o + 1] = q.y + _w.y * wdt * sg;
          this.trailPos[o + 2] = q.z + _w.z * wdt * sg;
          this.trailCol[o] = (c.r * 0.8 + 0.2) * kk;
          this.trailCol[o + 1] = (c.g * 0.8 + 0.2) * kk;
          this.trailCol[o + 2] = (c.b * 0.8 + 0.2) * kk;
        }
      }
    }
    this.trail.geometry.attributes.position.needsUpdate = true;
    this.trail.geometry.attributes.color.needsUpdate = true;
    this.trail.visible = show && (this.trailPts[0].length > 1 || this.trailPts[1].length > 1);
  }
  dispose() {
    this.trail.parent?.remove(this.trail);
    this.trail.geometry.dispose();
    this.trail.material.dispose();
  }
}

// ---------------------------------------------------------------- picking the mount
// A pair of buttons: 剑 / 机甲. current: 'sword' | 'mecha'; onPick(ride); label(ride) -> its words.
export function ridePicker(current, onPick, label) {
  const row = document.createElement('span');
  row.className = 'ride-pick';
  styleOnce();
  for (const ride of RIDES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.ride = ride;
    b.textContent = label(ride);
    b.classList.toggle('on', ride === current);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      for (const o of row.children) o.classList.toggle('on', o === b);
      onPick(ride);
    });
    row.append(b);
  }
  row.relabel = () => { for (const b of row.children) b.textContent = label(b.dataset.ride); };
  return row;
}
function styleOnce() {
  if (document.getElementById('ride-pick-style')) return;
  const s = document.createElement('style');
  s.id = 'ride-pick-style';
  s.textContent = `.ride-pick { display: inline-flex; gap: 2px; padding: 2px; border-radius: 10px; background: rgba(255,255,255,0.08); vertical-align: middle; }
.ride-pick button { min-width: 44px; height: 36px; padding: 0 10px; border-radius: 8px; border: 2px solid transparent; background: none; color: #fff; font-size: 13px; cursor: pointer; opacity: 0.75; }
.ride-pick button:hover { opacity: 1; background: rgba(255,255,255,0.12); }
.ride-pick button.on { border-color: #fff; background: rgba(255,255,255,0.22); opacity: 1; }`;
  document.head.append(s);
}
