// A sealed flight suit, built from bevelled armour plates and a dark inner frame.
// Animation is procedural, from the flyer's motion: upright and bobbing at a hover, leaning down to level
// flight with speed (wings swept, flames long), banking into turns, pitching with climbs and dives, the
// wings thrown open as air brakes when it stops hard. It unfolds round the avatar in about half a second
// when they take off (V) and folds away on landing.
//
//   const sys = mechaSystem(scene)          shared, made once; sys.begin(camera, night) ... sys.end()
//   const m = new MechaRig(colour)           one per flyer; m.update(dt, input), sys.draw(m)
//   rideOf(av), avatarOf(av), wireAv(i, r)   the wire's `av`: avatar index + 8 x mount (docs/PROTOCOL.md)
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { env } from './shaders.js';
import { cityMaterial, writeRows } from './avatars.js';
import { Builder, M, hex, mix, cyl } from './avatar-cast.js';

// ---------------------------------------------------------------- the mount on the wire
export const RIDES = ['sword', 'mecha'];
export const rideOf = (av) => (Number.isInteger(av) && av >= 8 && av < 16 ? 'mecha' : 'sword');
export const avatarOf = (av) => (Number.isInteger(av) ? av % 8 : av);
export const wireAv = (index, ride) => index + (ride === 'mecha' ? 8 : 0);

// ---------------------------------------------------------------- the model
// (the rounding's steps by size: thin trims are plain boxes, plates one step, the big pieces two)
const rbox = (w, h, d, r = 0.06, seg = Math.min(w, h, d) < 0.045 ? 0 : Math.min(w, h, d) < 0.14 ? 1 : 2) =>
  seg ? new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3)) : new THREE.BoxGeometry(w, h, d);
export const SEAT = [0, 2.3, -0.2]; // where the avatar's feet go, in the model (and the point it turns about)
const P = { body: 0, head: 1, wl0: 2, wl1: 3, wl2: 4, wr0: 5, wr1: 6, wr2: 7, al: 8, ar: 9, ll: 10, lr: 11, sl: 12, sr: 13, core: 14, thr: 15 }; // (sl, sr: the shins, below the knees; thr: both thruster bells, on one gimbal)
export const PARTS = 16;
const HINGE = (s) => [s * 0.5, 3.12, 0.86];
const NOZZLE = (s) => [s * 0.34, 2.42, 0.98]; // where the bell is fixed; it points down and a little back
const NOZZLE_AXIS = new THREE.Vector3(0, -0.94, 0.34).normalize();
const NOZZLE_LEN = 0.5;
const BOOT = (s) => [s * 0.36, -0.4, 0.42]; // the calf thrusters (on the shins), pointing down and back
const BOOT_AXIS = new THREE.Vector3(0, -0.85, 0.53).normalize();
const WING_ANG = [16, 44, 72]; // the fins' angles as built (degrees up from level), per part
// The same silhouette and pivots at both distances. Coordinates are metres,
// forward is -Z. Cut plates are extruded in the XY plane with a hard bevel.
const shell = hex(0xdce5ed), steel = hex(0x647991), navy = hex(0x253951);
const frame = hex(0x142033), rubber = hex(0x090f19), copper = hex(0xff8034);
const enamel = hex(0x447088), ice = hex(0x8afaff);
const core = [0.12, 2.4, 3.2], strip = [0.04, 1.05, 1.48];
const CORE = [0, 2.84, -0.842], EYE = [0, 3.81, -0.353];
const FIN_LENGTH = [1.35, 1.85, 1.62];

function mechaModel(type) {
  const b = new Builder(type), near = type === 0;
  let part = P.body;
  b.finish = [];
  const add = (geometry, color, matrix, glow) => {
    b.add(geometry, {
      part, color, m: matrix, glow, accent: color === enamel ? 0.84 : 0,
      accentGlow: color === enamel ? 0.14 : 0,
    });
    // Builder indexes extrusions, so use the final vertex count here.
    const finish = glow || color === rubber ? 0 : color === steel || color === copper ? 235 : color === frame ? 65 : 125;
    while (b.finish.length < b.pos.length / 3) b.finish.push(finish);
  };
  const block = (at, size, color, rot, glow) => {
    const bevel = near && Math.min(...size) > 0.09;
    add(rbox(...size, 0.04, bevel ? 1 : 0), color, M(at, rot), glow);
  };
  // Mirror the outline before triangulation so the normals stay outward.
  const plate = (side, outline, z, depth, color, bevel = 0.018, glow) => {
    const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(side * x, y)));
    const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: near && bevel > 0,
      bevelSegments: 1, bevelSize: bevel, bevelThickness: bevel });
    add(geo.translate(0, 0, -depth / 2), color, M([0, 0, z]), glow);
  };
  const disc = (at, radius, depth, color, glow, sides = 12) =>
    add(cyl(radius, radius, depth, sides), color, M(at, [Math.PI / 2, 0, 0]), glow);
  const ring = (at, radius, width, color, glow) =>
    add(new THREE.TorusGeometry(radius, width, 5, 24), color, M(at), glow);

  // Load-bearing centre frame, floating collar and sealed power core.
  block([0, 2.39, 0.04], [1.06, 1.5, 0.82], frame);
  block([0, 2.93, 0.06], [1.78, 0.78, 1.02], navy);
  block([0, 3.33, 0.12], [1.06, 0.19, 0.84], steel);
  block([0, 1.73, 0], [1.21, 0.4, 0.8], navy);
  disc([0, 2.84, -0.57], 0.38, 0.33, rubber);
  disc(CORE, 0.187, 0.025, ice, core, 8);
  if (near) {
    disc([0, 2.84, -0.86], 0.141, 0.018, navy, undefined, 8);
    disc([0, 2.84, -0.875], 0.094, 0.02, ice, core, 8);
    for (let i = 0; i < 3; i++) {
      block([0, 2.04 + i * 0.17, -0.39 - i * 0.04], [0.68 + i * 0.09, 0.126, 0.22], steel, [-0.18, 0, 0]);
    }
    block([0, 1.74, -0.45], [0.47, 0.28, 0.16], frame);
    block([0, 1.76, -0.54], [0.29, 0.095, 0.04], enamel);
    ring([0, 2.84, -0.747], 0.318, 0.041, steel);
    part = P.core;
    disc([0, 2.84, -0.777], 0.282, 0.1, navy, undefined, 8);
    ring([0, 2.84, -0.841], 0.226, 0.014, ice, strip);
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4;
      block([0.322 * Math.sin(a), 2.84 + 0.322 * Math.cos(a), -0.793], [0.09, 0.038, 0.033], i % 2 ? copper : shell, [0, 0, -a]);
    }
  }
  part = P.body;
  // Spine and dorsal heat exchanger, visible from the chase camera.
  block([0, 2.76, 0.76], [1.26, 1.22, 0.52], frame);
  block([0, 2.95, 1.03], [0.62, 0.94, 0.18], navy);
  if (near) {
    for (let j = 0; j < 5; j++) {
      block([0, 2.66 + j * 0.14, 1.14], [0.48, 0.064, 0.07], steel, [-0.28, 0, 0]);
      block([0, 2.61 + j * 0.14, 1.13], [0.36, 0.028, 0.03], ice, undefined, strip);
    }
  }
  part = P.head;
  block([0, 3.51, 0.05], [0.38, 0.36, 0.42], rubber);
  block([0, 3.83, 0.024], [0.65, 0.56, 0.6], navy);
  block([0, 3.83, -0.29], [0.65, 0.2, 0.115], rubber);
  block(EYE, [0.51, 0.062, 0.05], ice, undefined, core);
  if (near) {
    plate(1, [[-0.26,4.02],[-0.13,4.18],[0.13,4.18],[0.26,4.02],[0.31,3.94],[0,3.88],[-0.31,3.94]], -0.04, 0.64, shell);
    block([0, 4.1, -0.082], [0.125, 0.22, 0.62], navy);
    block([0, 4.06, -0.402], [0.067, 0.08, 0.03], ice, undefined, strip);
    plate(1, [[-0.17,3.73],[0.17,3.73],[0.094,3.52],[-0.094,3.52]], -0.322, 0.13, steel);
    for (const y of [3.59, 3.65, 3.71]) block([0, y, -0.403], [0.14, 0.024, 0.02], rubber);
  }
  for (const s of [-1, 1]) {
    part = P.head;
    if (near) {
      plate(s, [[0.32,3.85],[0.34,3.56],[0.16,3.49],[0.19,3.72]], -0.12, 0.48, shell);
      block([s * 0.37, 3.88, 0.06], [0.115, 0.44, 0.34], steel);
      plate(s, [[0.34,3.94],[0.48,4.35],[0.51,4.34],[0.45,3.89]], 0.12, 0.115, frame, 0.009);
      block([s * 0.36, 3.91, -0.133], [0.061, 0.17, 0.04], enamel);
    }
    part = P.body;
    plate(s, [[0.06,3.28],[0.68,3.47],[1.01,3.27],[0.87,2.93],[0.41,2.77],[0.32,3.07]], -0.486, 0.42, shell, 0.036);
    plate(s, [[0.4,2.71],[0.89,2.87],[0.65,2.42],[0.27,2.35]], -0.445, 0.29, navy);
    if (near) {
      plate(s, [[0.26,3.21],[0.85,3.38],[0.95,3.27],[0.34,3.09]], -0.726, 0.035, enamel, 0.006);
      plate(s, [[0.44,3.03],[0.85,3.16],[0.8,2.98],[0.46,2.86]], -0.732, 0.04, rubber, 0.006);
      for (let j = 0; j < 4; j++) block([s * (0.49 + j * 0.09), 2.963 + j * 0.029, -0.758], [0.039, 0.113, 0.04], steel, [0, 0, -s * 0.2]);
      for (let j = 0; j < 3; j++) block([s * 0.55, 2.51 + j * 0.073, -0.616], [0.26, 0.034, 0.032], j === 2 ? ice : steel, [0, 0, s * 0.31], j === 2 ? strip : undefined);
      // Shoulder-to-engine fairings, with the hinge pins recessed in the side rails.
      plate(s, [[0.3,3.32],[0.52,3.48],[0.73,3.29],[0.62,2.51],[0.4,2.41],[0.31,2.6]], 1.04, 0.19, shell);
      plate(s, [[0.34,2.94],[0.66,2.88],[0.63,2.73],[0.37,2.79]], 1.166, 0.024, enamel, 0.004);
      disc([s * 0.5, 3.14, 1.17], 0.177, 0.065, frame);
      disc([s * 0.5, 3.14, 1.212], 0.126, 0.044, steel, undefined, 8);
      disc([s * 0.5, 3.14, 1.244], 0.058, 0.03, ice, strip, 6);
      plate(s, [[0.05,2.07],[0.56,2.16],[0.67,1.67],[0.29,1.39],[0.06,1.54]], 0.45, 0.15, navy);
      block([s * 0.34, 1.76, 0.545], [0.43, 0.089, 0.04], steel, [0, 0, s * 0.19]);
      plate(s, [[0.17,1.86],[0.57,1.89],[0.66,1.37],[0.3,1.29]], -0.462, 0.14, steel);
    }

    // Independent shoulder shells, elbow hubs and layered gauntlets.
    part = s < 0 ? P.al : P.ar;
    block([s * 1.08, 2.51, 0.07], [0.43, 1.08, 0.53], frame);
    plate(s, [[0.79,3.04],[0.92,3.5],[1.39,3.55],[1.8,3.03],[1.69,2.79],[1.01,2.84]], 0.08, 0.99, navy, 0.04);
    plate(s, [[0.87,3.29],[1.03,3.55],[1.39,3.58],[1.78,3.15],[1.5,3.08],[1.14,3.21]], 0.04, 1.09, shell);
    plate(s, [[0.91,2.16],[1.36,2.31],[1.5,1.99],[1.37,1.47],[0.92,1.52]], 0.015, 0.65, navy, 0.04);
    block([s * 1.15, 1.3, -0.02], [0.48, 0.39, 0.51], rubber);
    if (near) {
      plate(s, [[1.23,3.51],[1.37,3.52],[1.46,3.25],[1.32,3.26]], 0.04, 1.145, enamel, 0.004);
      for (const face of [-1, 1]) {
        const z = 0.08 + face * 0.515;
        block([s * 1.38, 2.981, z], [0.48, 0.162, 0.047], rubber);
        for (let i = 0; i < 3; i++) block([s * (1.24 + i * 0.135), 2.98, z + face * 0.03], [0.076, 0.104, 0.02], copper, [0, 0, -s * 0.27]);
      }
      // Inset gauntlet spines and two offset service stripes on the left shoulder.
      plate(s, [[1.0,2.11],[1.31,2.23],[1.42,2.02],[1.3,1.68],[1.06,1.64]], 0.37, 0.12, steel);
      block([s * 1.22, 1.94, 0.45], [0.16, 0.41, 0.043], frame, [0, 0, -s * 0.18]);
      block([s * 1.22, 1.94, 0.478], [0.052, 0.27, 0.018], ice, [0, 0, -s * 0.18], strip);
      if (s < 0) for (const offset of [0, 0.075]) {
        block([s * (1.13 + offset), 3.391, 0.04], [0.043, 0.211, 1.152], navy, [0, 0, 0.19]);
      }
      disc([s * 1.11, 2.39, -0.21], 0.184, 0.12, steel);
      disc([s * 1.11, 2.39, -0.285], 0.102, 0.035, rubber);
      plate(s, [[0.99,2.08],[1.34,2.24],[1.45,2.01],[1.33,1.72],[1.05,1.65]], -0.33, 0.14, shell);
      block([s * 1.24, 1.94, -0.413], [0.067, 0.305, 0.026], enamel, [0, 0, -s * 0.24]);
      block([s * 1.14, 1.52, 0.01], [0.55, 0.132, 0.67], steel);
      for (let i = 0; i < 4; i++) block([s * (0.98 + i * 0.115), 1.29, -0.265], [0.103, 0.262, 0.155], steel, [0.23, 0, 0]);
      block([s * 0.924, 1.35, -0.146], [0.17, 0.19, 0.21], frame);
    }

    part = s < 0 ? P.ll : P.lr;
    block([s * 0.36, 1.16, 0.04], [0.54, 0.94, 0.61], frame);
    block([s * 0.42, 1.15, -0.19], [0.46, 0.73, 0.35], shell);
    part = s < 0 ? P.sl : P.sr;
    block([s * 0.36, 0.1, 0.09], [0.56, 1.24, 0.67], navy);
    plate(s, [[0.08,0.54],[0.62,0.64],[0.69,0.36],[0.53,-0.4],[0.19,-0.44]], -0.19, 0.4, shell);
    plate(s, [[0.1,0.81],[0.34,0.98],[0.62,0.8],[0.53,0.54],[0.28,0.46]], -0.36, 0.24, steel);
    block([s * 0.36, -0.536, -0.12], [0.65, 0.3, 1.04], frame);
    if (near) {
      add(cyl(0.177, 0.177, 0.095, 10), steel, M([s * 0.645, 0.73, 0.02], [0, 0, Math.PI / 2]));
      add(cyl(0.104, 0.104, 0.11, 8), frame, M([s * 0.65, 0.73, 0.02], [0, 0, Math.PI / 2]));
      block([s * 0.36, 0.731, -0.502], [0.29, 0.082, 0.035], enamel);
      block([s * 0.36, 0.09, -0.405], [0.12, 0.64, 0.044], frame);
      block([s * 0.36, 0.14, -0.434], [0.043, 0.43, 0.02], ice, undefined, strip);
      block([s * 0.36, -0.47, -0.54], [0.59, 0.19, 0.43], steel, [0.25, 0, 0]);
      block([s * 0.36, -0.623, -0.2], [0.66, 0.115, 1.16], rubber);
      block([s * 0.36, 0.02, 0.4], [0.45, 0.83, 0.26], steel);
      for (let j = 0; j < 4; j++) block([s * 0.36, -0.16 + j * 0.12, 0.544], [0.34, 0.056, 0.035], rubber);
      block([s * 0.36, 0.34, 0.54], [0.32, 0.043, 0.028], ice, undefined, strip);
    }

    // Segmented stabilisers. Each tip shares its pivot with the flight trail.
    for (let i = 0; i < 3; i++) {
      part = (s < 0 ? P.wl0 : P.wr0) + i;
      const length = FIN_LENGTH[i], angle = s * WING_ANG[i] * Math.PI / 180;
      const hinge = M(HINGE(s), [0, 0, angle]);
      const fin = (outline, z, depth, color, glow) => {
        const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(s * x * length, y)));
        const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
        add(geo, color, hinge.clone().multiply(M([0, 0, z - depth / 2])), glow);
      };
      fin([[0,-0.13],[0.67,-0.19],[1,0.04],[0.97,0.18],[0.23,0.2],[0,0.1]], 0, 0.21, navy);
      if (near) {
        fin([[0.31,0.05],[0.69,-0.09],[0.94,0.07],[0.96,0.18],[0.29,0.2]], 0, 0.238, i === 1 ? shell : steel);
        fin([[0.38,-0.035],[0.69,-0.133],[0.76,-0.095],[0.36,0.03]], 0, 0.25, ice, strip);
        fin([[0.8,0.15],[0.96,0.02],[1,0.04],[0.97,0.18]], 0, 0.255, enamel);
      }
    }
    part = P.thr;
    const mount = M(NOZZLE(s), [-0.35, 0, 0]);
    add(cyl(0.156, 0.254, 0.5, 12), steel, mount.clone().multiply(M([0,-0.25,0])));
    add(cyl(0.191, 0.191, 0.04, 12), ice, mount.clone().multiply(M([0,-0.5,0])), core);
    if (near) {
      add(cyl(0.19, 0.2, 0.125, 12), frame, mount.clone().multiply(M([0,-0.11,0])));
      add(cyl(0.206, 0.211, 0.046, 12), ice, mount.clone().multiply(M([0,-0.212,0])), strip);
      add(cyl(0.244, 0.263, 0.1, 12), frame, mount.clone().multiply(M([0,-0.407,0])));
      for (let j = 0; j < 8; j++) {
        const a = j * Math.PI / 4;
        const rib = mount.clone().multiply(M([0, 0, 0], [0, a, 0])).multiply(M([0, -0.352, 0.231], [-0.19, 0, 0]));
        add(rbox(0.09, 0.202, 0.036), steel, rib);
      }
    }
  }
  return b;
}

function buildGeometry() {
  const pos = [], nor = [], col = [], glw = [], av = [], idx = [], finish = [];
  for (const b of [mechaModel(0), mechaModel(1)]) {
    const base = pos.length / 3;
    for (const [to, from] of [[pos, b.pos], [nor, b.nor], [col, b.col], [glw, b.glw], [av, b.av], [finish, b.finish]]) for (const v of from) to.push(v); // (too many for push(...))
    for (const i of b.idx) idx.push(base + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aGlow', new THREE.Float32BufferAttribute(glw, 3));
  g.setAttribute('aFinish', new THREE.Uint8BufferAttribute(finish, 1, true));
  g.setAttribute('aAv', new THREE.Float32BufferAttribute(av, 4));
  g.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  return g;
}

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
        float along = pow(max(0.0, 1.0 - vT), 1.45);
        float body = pow(vFace, 1.3);
        float plume = 0.5 + 0.5 * cos(vT * 28.0 - vB * 0.6);
        vec3 gas = mix(vCol, vec3(0.13, 0.29, 1.0), smoothstep(0.12, 0.88, vT));
        vec3 c = gas * body * along * vB * (0.83 + 0.47 * plume * plume);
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
// soft round glows that face the camera (the core's halo, the nozzles, the eyes, the unfolding flash)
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
      // the mantle: cool, tinted with the player's colour; the core: white-blue, shorter
      this.flame(at, dir, f.len, 0.21 * rig.scale, f.bright * 0.9, mix([0.14, 0.69, 1.0], [col.r, col.g, col.b], 0.18), k * 1.7 + rig.seed);
      this.flame(at, dir, f.len * 0.55, 0.11 * rig.scale, f.bright * 1.6, [0.72, 0.98, 1.0], k * 2.3 + rig.seed + 5);
      // the glow round the nozzle
      const g = (0.5 + 0.5 * night) * f.bright;
      this.glow(at.x + dir.x * 0.35, at.y + dir.y * 0.35, at.z + dir.z * 0.35, (0.4 + 0.12 * f.len) * rig.scale, 0.07 * g, 0.28 * g, 0.48 * g, 0);
    }
    // the calf thrusters: small, steady at a hover, a little longer at speed
    if (!far && rig.flame.len > 0.05) for (const k of [0, 1]) {
      const at = rig.bootAt[k], dir = rig.bootDir[k], bl = (0.3 + 0.25 * rig.fast) * rig.scale * Math.min(1, rig.flame.len * 2);
      this.flame(at, dir, bl, 0.1 * rig.scale, rig.flame.bright * 0.8, mix([0.14, 0.69, 1.0], [col.r, col.g, col.b], 0.18), k * 3.1 + rig.seed + 2);
    }
    // the fire's light on its own back and legs, and the core's on the chest (soft washes, at night)
    if (!far && night > 0.05) {
      const g = night * rig.flame.bright * 0.24, S = rig.spillAt;
      this.glow(S.x, S.y, S.z, 1.9 * rig.scale, g * 0.16, g * 0.68, g, 0);
      const L = rig.coreAt, gl = night * 0.1;
      this.glow(L.x, L.y + 0.15, L.z, 1.5 * rig.scale, gl * 0.14, gl * 0.81, gl, 0);
    }
    if (!far || night > 0.2) {
      // the core's halo and the eyes, mostly at night
      const L = rig.coreAt, k = 0.08 + 0.42 * night;
      this.glow(L.x, L.y, L.z, 0.9 * rig.scale, 0.08 * k, 0.78 * k, k, 0);
      const E = rig.eyeAt, ke = 0.05 + 0.3 * night;
      this.glow(E.x, E.y, E.z, 0.75 * rig.scale, 0.1 * ke, 0.81 * ke, ke, 0);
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
// wing poses: each part's fin angle (degrees up from level, as built: WING_ANG) and the sweep back (rad)
const WINGS = {
  hover: { th: [-39, 24, 62], sweep: 0.12 },
  fast: { th: [-66, -38, -11], sweep: 0.5 },
  brake: { th: [-25, 19, 76], sweep: -0.35 },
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
    this.coreAt = new THREE.Vector3();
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
    // (the floor is far below a frame: a recording's motion blur steps it in fractions of a millisecond)
    const decel = (was - this.speed) / Math.max(dt, 1e-5);
    const braking = flying && this.speed > 5 && decel > 18 ? 1 : 0;
    this.brake += (braking - this.brake) * damp(braking ? 9 : 2.2, dt);
    // the heading: where it goes, or (at rest) where the player looks; s.facing (a film's choreography, never set
    // by the game) overrides both
    if (this.yaw === null) this.yaw = s.yaw ?? 0;
    const want = s.facing ?? (flying ? (hs > 1.5 ? Math.atan2(vx, -vz) : s.yaw ?? this.yaw) : s.heading ?? this.yaw);
    const step = wrap(want - this.yaw) * damp(flying ? 4 + 5 * fast : 8, dt);
    this.yaw = wrap(this.yaw + step);
    const turn = step / Math.max(dt, 1e-5);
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
    _v.set(0, (-SEAT[1] - 0.71) * this.scale, 0).applyQuaternion(_q); // (the soles, roughly)
    const low = sy + _v.y;
    this.lift += (Math.max(0, 0.15 - low) - this.lift) * damp(10, dt);
    this.seatMatrix.makeRotationFromQuaternion(_q).setPosition(sx, sy + this.lift, sz);
    this.seatAt.set(sx, sy + this.lift, sz);
    this.body.copy(this.seatMatrix).multiply(_m.makeScale(this.scale, this.scale, this.scale)).multiply(_n.makeTranslation(-SEAT[0], -SEAT[1], -SEAT[2]));
    this.centre.set(0, 2.4, 0.2).applyMatrix4(this.body);
    this.reach = s.reach || 0; // (a film's pose only: the game never sets it)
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
    // Differential wing sweep follows banking, fading out as the air brakes open.
    const bank = this.roll * (1 - b) * kWing;
    for (const [s, parts] of [[-1, [P.wl0, P.wl1, P.wl2]], [1, [P.wr0, P.wr1, P.wr2]]]) {
      parts.forEach((idx, j) => {
        let th = lerp(WINGS.hover.th[j], WINGS.fast.th[j], f) + (Math.sin(t * 1.25 - j * 0.45) * 1.7 + Math.sin(t * 2.9 + j) * 1.5) * still; // (a slow beat at a hover)
        th = lerp(th, WINGS.brake.th[j], b);
        th = lerp(WINGS.folded.th[j], th, kWing);
        let sw = lerp(lerp(WINGS.hover.sweep + 0.06 * Math.sin(t * 1.25 + 0.8) * still, WINGS.fast.sweep, f), WINGS.brake.sweep, b);
        sw = lerp(WINGS.folded.sweep, sw, kWing);
        sw += s * bank * (0.14 + j * 0.042);
        const spread = (th - WING_ANG[j]) * D2R - s * bank * 0.12;
        part(idx, HINGE(s), [0, -s * sw, s * spread]); // (spread in the hinge plane, then swept back about the hinge)
      });
    }
    // arms: out a little at a hover, back along the body when fast, forward to brace when braking; tucked folded
    for (const [idx, s] of [[P.al, -1], [P.ar, 1]]) {
      const rx = lerp(0.3 + (s > 0 ? 0.12 : -0.04) + 0.07 * Math.sin(t * 1.3 + s), -0.45, f) + b * 0.6; // (a little forward, not the same)
      const rz = s * lerp(0.23 + 0.035 * Math.sin(t * 1.1 + s), 0.04, f) + s * b * 0.25; // (held out from the body)
      // (a film's reach: the right arm stretched on along the line of flight, the left swept further back)
      const re = this.reach || 0, rxR = lerp(rx, s > 0 ? 2.75 : -0.75, re), rzR = lerp(rz, s > 0 ? 0.12 : -0.18, re);
      part(idx, [s * 0.86, 2.96, 0.08], [lerp(0.9, rxR, kArm), 0, lerp(-s * 0.1, rzR, kArm)]);
    }
    // legs: dangling at a hover (one a little ahead), straight back when fast, forward under braking; tucked up folded
    for (const [idx, shin, s] of [[P.ll, P.sl, -1], [P.lr, P.sr, 1]]) {
      const sw = Math.sin(t * 1.4 + (s > 0 ? 1.4 : 0)) * still;
      const rx = lerp((s > 0 ? 0.55 : -0.02) + 0.08 * sw, -0.12, f) + b * 0.6; // (the right leg up and bent, the left trailing)
      const knee = lerp((s > 0 ? -1.0 : -0.22) - 0.1 * sw, -0.06, f) - b * 0.35;
      const rz = s * lerp(s > 0 ? 0.13 : 0.21, 0.02, f);
      const re = this.reach || 0; // (reaching: the legs trail, the left a little bent, slightly apart)
      part(idx, [s * 0.3, 1.5, 0.04], [lerp(1.3, rx - re * (s > 0 ? 0.12 : -0.18), kLeg), 0, rz + s * re * 0.05], [0, lerp(0.4, 0, kLeg), 0]);
      // the shin hangs from the knee (in the thigh's frame)
      _e.set(lerp(-1.6, knee - re * (s > 0 ? 0 : 0.55), kLeg), 0, 0, 'YXZ');
      _q.setFromEuler(_e);
      const kp = [s * 0.36, 0.73, 0.04];
      out[shin].copy(out[idx]).multiply(_m.makeTranslation(kp[0], kp[1], kp[2])).multiply(_n.makeRotationFromQuaternion(_q)).multiply(_m.makeTranslation(-kp[0], -kp[1], -kp[2]));
    }
    // the head looks where it flies (up from the body when level), and pops up as it unfolds
    part(P.head, [0, 3.35, 0.24], [lerp(-0.5, 0.95 * f - 0.25 * b + 0.04 * Math.sin(t * 0.9), kHead), 0.05 * Math.sin(t * 0.6) * still + bank * 0.28, -bank * 0.27], [0, lerp(-0.35, 0, kHead), 0]);
    // Tilt the engines with the flight path.
    part(P.core, CORE, [0, 0, t * 0.35 + 1.2 * f]);
    part(P.thr, NOZZLE(1), [0.56 * f * (1 - b) - 0.2 * b, 0, 0]);
  }

  effects(dt, k) {
    const f = this.fast, b = this.brake, M_ = this.mats;
    this.coreAt.set(...CORE).applyMatrix4(M_[P.body]);
    this.eyeAt.set(...EYE).applyMatrix4(M_[P.head]);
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
      const h = HINGE(s), th = WING_ANG[2] * D2R, len = FIN_LENGTH[2];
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
