// Procedural Tokyo trees: one deterministic generator for the browser (near/mid geometry and the
// impostor atlas, tools/tree-bake.mjs) and for Blender (the GLBs in public/models/trees/, also from
// tree-bake.mjs), so both draw the same trees.
//
// A tree is grown as trunk → scaffold limbs → branches → twigs inside a species crown envelope, then dressed
// with small folded leaf-spray cards at the twigs. Each species comes in VARIANTS individuals (seeded).
// Model space: metres, y up, trunk foot at the origin, the crown top near the species' height.
import * as THREE from 'three';

const tau = Math.PI * 2;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const sinPow = (x, p) => Math.pow(Math.max(0, Math.sin(Math.PI * clamp01(x))), p);

// env(t): crown radius (fraction of width·height) at t = 0 crown base … 1 crown top.
// leader: the trunk runs through the crown (limbs along it); otherwise it forks into limbs at the crown base.
// limbs [min, max]; limbAngle [low limbs, high limbs] degrees from vertical; rise: how limbs curve up (+) or
// droop (−); branches per metre of limb, branch angle, twig spacing (m), twig length (m), leaf card size (m),
// cards per twig; leaf: which spray drawing (tools/tree-bake.mjs); bark: colour; barkKind: pattern (tree-material.js).
export const TREE_SPECIES = [
  { id: 'zelkova', height: 13, width: 0.5, clear: 0.27, trunk: 0.021, leader: false, limbs: [5, 7], limbAngle: [24, 38], rise: 0.10, centre: 1,
    env: (t) => (t < 0.68 ? 0.36 + 0.64 * Math.sin((t / 0.68) * Math.PI / 2) : Math.sqrt(Math.max(0, 1 - ((t - 0.68) / 0.32) ** 2))),
    branchDensity: 1.05, branchAngle: 38, twigSpacing: 0.55, twigLength: 0.75, card: 0.78, cards: 3, droop: 0.02,
    colour: [0.29, 0.41, 0.18], bark: [0.4, 0.38, 0.35] },
  { id: 'ginkgo', height: 11, width: 0.28, clear: 0.2, trunk: 0.02, leader: true, limbs: [13, 17], limbAngle: [58, 36], rise: 0.06,
    env: (t) => Math.pow(1 - t, 0.85) * Math.min(1, 0.45 + t * 3.2),
    branchDensity: 1.8, branchAngle: 42, twigSpacing: 0.3, twigLength: 0.5, card: 0.66, cards: 4, droop: 0.0,
    colour: [0.37, 0.48, 0.19], bark: [0.4, 0.36, 0.31] },
  { id: 'cherry', height: 8, width: 0.66, clear: 0.24, trunk: 0.03, leader: false, limbs: [5, 6], limbAngle: [42, 70], rise: 0.03, centre: 1,
    env: (t) => sinPow(0.16 + 0.84 * t, 0.5),
    branchDensity: 1.9, branchAngle: 46, twigSpacing: 0.4, twigLength: 0.65, card: 0.7, cards: 3, droop: 0.08, flatten: 0.15,
    colour: [0.28, 0.4, 0.18], bark: [0.27, 0.2, 0.18] },
  { id: 'pine', height: 8.5, width: 0.46, clear: 0.3, trunk: 0.028, leader: true, limbs: [7, 10], limbAngle: [88, 70], rise: 0.0,
    env: (t) => 1 - 0.55 * t,
    branchDensity: 2.6, branchAngle: 62, twigSpacing: 0.2, twigLength: 0.35, card: 0.8, cards: 4, droop: 0.0, pads: true,
    colour: [0.2, 0.3, 0.17], bark: [0.33, 0.27, 0.22] },
  { id: 'camphor', height: 13, width: 0.5, clear: 0.22, trunk: 0.028, leader: false, limbs: [5, 7], limbAngle: [34, 58], rise: 0.04, centre: 2,
    env: (t) => sinPow(0.1 + 0.95 * t, 0.55),
    branchDensity: 1.1, branchAngle: 44, twigSpacing: 0.55, twigLength: 0.75, card: 0.95, cards: 3, droop: 0.03,
    colour: [0.24, 0.36, 0.16], bark: [0.36, 0.3, 0.24] },
  { id: 'plane', height: 12, width: 0.46, clear: 0.3, trunk: 0.024, leader: true, limbs: [8, 10], limbAngle: [64, 40], rise: 0.07,
    env: (t) => sinPow(0.08 + 0.92 * t, 0.62),
    branchDensity: 1.0, branchAngle: 42, twigSpacing: 0.6, twigLength: 0.8, card: 0.95, cards: 3, droop: 0.04,
    colour: [0.31, 0.42, 0.19], bark: [0.55, 0.52, 0.42] },
  { id: 'park', height: 11, width: 0.45, clear: 0.3, trunk: 0.022, leader: true, limbs: [7, 9], limbAngle: [62, 38], rise: 0.06,
    env: (t) => sinPow(0.1 + 0.9 * t, 0.7),
    branchDensity: 1.15, branchAngle: 40, twigSpacing: 0.5, twigLength: 0.7, card: 0.8, cards: 3, droop: 0.03,
    colour: [0.3, 0.41, 0.19], bark: [0.38, 0.33, 0.27] },
];
export const SPECIES_INDEX = Object.fromEntries(TREE_SPECIES.map((s, i) => [s.id, i]));
export const VARIANTS = 3;
// What is drawn and instanced: each species' individuals, model = species * VARIANTS + variant.
export const TREE_MODELS = TREE_SPECIES.flatMap((s, species) =>
  Array.from({ length: VARIANTS }, (_, variant) => ({ id: `${s.id}_${variant}`, species, variant, height: s.height })));

// impostor atlas: per species (from variant 0), AZIMUTHS × ELEVATIONS views of TILE px
export const AZIMUTHS = 8, ELEVATIONS = 4, TILE = 192;
// leaf spray atlas: per species a row of SPRAY_COLUMNS drawings of SPRAY_TILE px
export const SPRAY_TILE = 256, SPRAY_COLUMNS = 4;
export const IMPOSTOR_HEIGHT = 0.52, IMPOSTOR_RADIUS = 0.75;

export function treeRandom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let v = Math.imul(seed ^ (seed >>> 15), seed | 1);
    v ^= v + Math.imul(v ^ (v >>> 7), v | 61);
    return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
  };
}

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);

// ---------------------------------------------------------------- growing the structure
// Returns { species, H, branches: [{ level, pts, radii, shade }], leaves: [{ p, along, normal, size, tile, shade, hue, detail }] }
export function treeStructure(model) {
  const m = TREE_MODELS[model], sp = TREE_SPECIES[m.species];
  const rnd = treeRandom(40503 + model * 7919 + m.species * 131);
  const r = (a, b) => a + (b - a) * rnd();
  const H = sp.height, W = sp.width * H * r(0.92, 1.08);
  const y0 = sp.clear * H * r(0.9, 1.1);
  // the trunk's line: a lean (pines strongly, toward one side) and a gentle wander
  const leanAz = rnd() * tau, leanAmt = (sp.pads ? r(0.07, 0.13) : r(0.0, 0.025)) * H;
  const wA = r(0, tau), wB = r(0, tau);
  const axis = (y) => {
    const u = y / H;
    const lean = leanAmt * u * u * (sp.pads ? 1.6 - 0.6 * u : 1);
    const wander = 0.012 * H * Math.sin(u * 5.1 + wA) * u;
    return V(Math.cos(leanAz) * lean + wander * Math.cos(wB), y, Math.sin(leanAz) * lean + wander * Math.sin(wB));
  };
  const crownTop = H * r(0.97, 1.0);
  const R = (y) => W * sp.env(clamp01((y - y0) / (crownTop - y0)));
  // how far out a point is: 0 on the axis, 1 on the crown's skin
  const skin = (p) => {
    if (p.y > crownTop + 0.3) return 9;
    const a = axis(Math.max(0, p.y));
    const rad = Math.max(R(p.y), 0.05);
    const below = p.y < y0 ? (y0 - p.y) / (0.18 * H) : 0;
    return Math.hypot(p.x - a.x, p.z - a.z) / rad + below * below;
  };
  const toSkin = (p, dir, limit) => {
    const q = p.clone();
    const step = 0.2;
    for (let d = step; d < limit; d += step) {
      q.addScaledVector(dir, step);
      if (skin(q) > 1) return d;
    }
    return limit;
  };
  // the crown as an ellipsoid, for leaf normals and interior shading
  const cy = (y0 + crownTop) / 2, rv = Math.max(1, (crownTop - y0) / 2);
  const ellipsoid = (p) => {
    const a = axis(cy);
    const d = V((p.x - a.x) / W, (p.y - cy) / rv, (p.z - a.z) / W);
    return { depth: d.length(), out: V(d.x / W, d.y / rv, d.z / W).normalize() };
  };

  const branches = [], leaves = [];
  const noise = () => V(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5);

  // a curved limb from p along dir: tropism bends it up (+) or down (−) as it goes; stops at the crown skin
  function grow(level, p, dir, length, r0, r1, rise, wobble, steps) {
    const pts = [p.clone()], radii = [r0];
    let d = dir.clone().normalize(), q = p.clone();
    const step = length / steps;
    for (let k = 1; k <= steps; k++) {
      d.addScaledVector(UP, rise).addScaledVector(noise(), wobble).normalize();
      q = q.clone().addScaledVector(d, step);
      pts.push(q);
      radii.push(r0 + (r1 - r0) * Math.pow(k / steps, 0.85));
      if (level > 0 && k >= 2 && skin(q) > 1.04) break;
    }
    const b = { level, pts, radii, shade: r(0.86, 1.06) };
    branches.push(b);
    return b;
  }
  // point, direction and radius a fraction s along a branch
  function along(b, s) {
    const n = b.pts.length - 1, f = clamp01(s) * n, k = Math.min(n - 1, Math.floor(f)), t = f - k;
    const p = b.pts[k].clone().lerp(b.pts[k + 1], t);
    const d = b.pts[k + 1].clone().sub(b.pts[k]).normalize();
    return { p, d, radius: b.radii[k] + (b.radii[k + 1] - b.radii[k]) * t };
  }
  const length = (b) => b.pts.reduce((sum, p, k) => sum + (k ? p.distanceTo(b.pts[k - 1]) : 0), 0);
  // a direction at `angle` from d, turned `roll` about it, nudged away from the trunk and (planar) flattened
  function offshoot(d, angle, roll, from, outward = 0.35, flatten = 0) {
    const side = Math.abs(d.y) > 0.95 ? V(1, 0, 0) : UP.clone();
    const a = side.clone().cross(d).normalize(), b = d.clone().cross(a);
    const dir = d.clone().multiplyScalar(Math.cos(angle))
      .addScaledVector(a, Math.sin(angle) * Math.cos(roll)).addScaledVector(b, Math.sin(angle) * Math.sin(roll));
    const ax = axis(from.y), out = V(from.x - ax.x, 0, from.z - ax.z);
    if (out.lengthSq() > 1e-4) dir.addScaledVector(out.normalize(), outward);
    dir.y *= 1 - flatten;
    return dir.normalize();
  }

  // trunk
  const trunkR = sp.trunk * H * r(0.9, 1.1);
  const fork = sp.leader ? crownTop * 0.9 : y0 + r(0.2, 0.6);
  const trunkPts = [], trunkRadii = [];
  const trunkSteps = sp.leader ? 12 : 7;
  for (let k = 0; k <= trunkSteps; k++) {
    const y = fork * k / trunkSteps;
    trunkPts.push(axis(y));
    const u = y / fork;
    trunkRadii.push(sp.leader ? trunkR * Math.max(0.06, 1 - 0.94 * Math.pow(u, 0.9)) : trunkR * (1 - 0.18 * u));
  }
  const trunk = { level: 0, pts: trunkPts, radii: trunkRadii, shade: 1, trunk: true };
  branches.push(trunk);

  // scaffold limbs
  const limbs = [];
  const nLimbs = Math.round(r(sp.limbs[0], sp.limbs[1] + 0.99) - 0.49);
  const turn = rnd() * tau;
  for (let k = 0; k < nLimbs; k++) {
    let base, h, az, r0;
    if (sp.leader) {
      h = (k + r(0.1, 0.9)) / nLimbs;
      const y = y0 + (crownTop * 0.86 - y0) * Math.pow(h, sp.pads ? 0.9 : 1.1);
      base = axis(y);
      az = turn + k * 2.39996 + r(-0.35, 0.35);
      r0 = trunkR * Math.max(0.12, 1 - 0.94 * (y / fork)) * r(0.55, 0.75);
    } else {
      h = k / Math.max(1, nLimbs - 1);
      if (sp.id === 'cherry') h = rnd();
      base = axis(fork - r(0, 0.7));
      az = turn + k * tau / nLimbs + r(-0.3, 0.3);
      r0 = trunkR * 0.98 * Math.sqrt(1.6 / nLimbs) * r(0.85, 1.1);
    }
    const tilt = THREE.MathUtils.degToRad(sp.limbAngle[0] + (sp.limbAngle[1] - sp.limbAngle[0]) * h + r(-7, 7));
    const dir = V(Math.cos(az) * Math.sin(tilt), Math.cos(tilt), Math.sin(az) * Math.sin(tilt));
    let len = toSkin(base, dir, 2 * H) * r(0.78, 0.95);
    if (sp.pads) len = Math.min(len, W * (1.05 - 0.55 * h) * r(0.7, 1.05));
    len = Math.max(len, 0.8);
    limbs.push(grow(1, base, dir, len, r0, r0 * 0.22, sp.rise / 3, sp.pads ? 0.18 : 0.12, sp.pads ? 6 : 7));
  }
  // decurrent crowns: one or two limbs carry on almost straight up, so the crown has no hole in the middle
  for (let k = 0; k < (sp.leader ? 0 : sp.centre || 0); k++) {
    const base = axis(fork), tilt = r(6, 16) * Math.PI / 180, az = rnd() * tau;
    const dir = V(Math.cos(az) * Math.sin(tilt), Math.cos(tilt), Math.sin(az) * Math.sin(tilt));
    const r0 = trunkR * 0.5 * r(0.85, 1.1);
    limbs.push(grow(1, base, dir, Math.max(0.8, toSkin(base, dir, 2 * H) * r(0.75, 0.9)), r0, r0 * 0.2, 0.02, 0.1, 6));
  }
  // the leader's top: a short whorl so the crown closes
  if (sp.leader) {
    const top = axis(fork);
    for (let k = 0; k < 3; k++) {
      const d = V(Math.cos(turn + k * 2.1) * 0.45, 1, Math.sin(turn + k * 2.1) * 0.45).normalize();
      limbs.push(grow(1, top, d, Math.max(0.6, toSkin(top, d, H) * 0.85), trunkR * 0.1, trunkR * 0.03, 0.02, 0.15, 4));
    }
  }

  // branches on the limbs, twigs on the branches, leaves on the twigs
  const twigs = [];
  const angleB = THREE.MathUtils.degToRad(sp.branchAngle);
  for (const limb of limbs) {
    const L = length(limb);
    const n = Math.max(2, Math.round(L * sp.branchDensity * r(0.85, 1.15)));
    let roll = rnd() * tau;
    for (let j = 0; j < n; j++) {
      const s = (sp.pads ? 0.35 : 0.22) + (0.97 - (sp.pads ? 0.35 : 0.22)) * (j + r(0.2, 0.8)) / n;
      const at = along(limb, s);
      roll += 2.39996 + r(-0.4, 0.4);
      const dir = offshoot(at.d, angleB * r(0.75, 1.2), roll, at.p, 0.3, sp.pads ? 0.75 : sp.flatten || 0);
      let len = toSkin(at.p, dir, H) * r(0.65, 0.95);
      len = Math.min(len, (sp.pads ? 0.18 : 0.32) * H * (1.15 - 0.5 * s));
      if (len < 0.35) continue;
      const rb = Math.min(at.radius * 0.7, Math.max(0.025, at.radius * r(0.38, 0.55)));
      const b = grow(2, at.p, dir, len, rb, 0.012, sp.rise / 2 - sp.droop, 0.16, 3);
      // twigs
      const BL = length(b);
      // the branch's foliage is one clump: leaves bend their normals out of it and darken toward its heart
      const clump = { c: along(b, 0.62).p, r: Math.max(0.5, BL * 0.42 + sp.twigLength * 0.5) };
      const nt = Math.max(1, Math.round(BL / sp.twigSpacing));
      let troll = rnd() * tau;
      for (let t = 0; t < nt; t++) {
        const st = 0.18 + 0.82 * (t + r(0.2, 0.8)) / nt;
        const ta = along(b, st);
        troll += 2.39996 + r(-0.5, 0.5);
        const td = offshoot(ta.d, THREE.MathUtils.degToRad(r(30, 58)), troll, ta.p, 0.2, sp.pads ? 0.8 : 0);
        td.addScaledVector(UP, -sp.droop * 2).normalize();
        twigs.push({ p: ta.p, d: td, len: sp.twigLength * r(0.7, 1.3), r0: Math.max(0.008, ta.radius * 0.7), clump });
      }
      // the branch's own tip carries a twig too
      const tip = along(b, 1);
      twigs.push({ p: tip.p, d: tip.d, len: sp.twigLength * r(0.6, 1.0), r0: 0.01, clump });
    }
  }
  for (const tw of twigs) {
    const b = grow(3, tw.p, tw.d, tw.len, Math.min(tw.r0, 0.02), 0.004, 0.05 - sp.droop, 0.25, 2);
    // cards along the twig's outer part
    for (let c = 0; c < sp.cards; c++) {
      const s = 0.3 + 0.7 * (c + r(0.15, 0.85)) / sp.cards;
      const at = along(b, s);
      leaves.push(card(at.p, at.d, sp.card * r(0.8, 1.15), false, tw.clump));
    }
    // one more, smaller, toward the branch: seen only from close by
    const at = along(b, r(0.0, 0.3));
    leaves.push(card(at.p, at.d, sp.card * r(0.6, 0.8), true, tw.clump));
  }

  function card(p, twigDir, size, detail, clump) {
    const e = ellipsoid(p);
    const toClump = p.clone().sub(clump.c), inClump = clamp01(toClump.length() / clump.r);
    const out = e.out.clone().multiplyScalar(0.5).addScaledVector(toClump.normalize(), 0.5 * Math.min(1, inClump * 1.5)).normalize();
    // stem along the twig, tilted a little out of the crown and randomly
    const alongDir = twigDir.clone().addScaledVector(e.out, 0.25).addScaledVector(noise(), 0.8);
    if (sp.pads) alongDir.y *= 0.3;
    alongDir.normalize();
    // the face: pine pads face mostly up; broad leaves face out of the crown, rolled at random
    let facing = sp.pads ? UP.clone().addScaledVector(e.out, 0.6).addScaledVector(noise(), 0.9) : e.out.clone().addScaledVector(noise(), 1.4);
    facing.addScaledVector(alongDir, -facing.dot(alongDir));
    if (facing.lengthSq() < 1e-4) facing = alongDir.clone().cross(V(1, 0, 0));
    facing.normalize();
    const depth = e.depth;
    // interior darker, the lower crown a little darker, some leaf-to-leaf spread
    const shade = (0.5 + 0.55 * Math.pow(clamp01(depth), 1.6)) * (0.86 + 0.2 * clamp01((p.y - y0) / (crownTop - y0)))
      * (0.7 + 0.36 * inClump) * r(0.88, 1.1) * 1.08;
    return { p, along: alongDir, normal: facing, out, size, tile: Math.floor(rnd() * SPRAY_COLUMNS) % SPRAY_COLUMNS,
      shade: Math.min(1.12, shade), hue: rnd(), detail };
  }

  return { model, species: m.species, H, W, y0, crownTop, branches, leaves };
}

// ---------------------------------------------------------------- meshes
function geometryWriter() {
  const p = [], n = [], uv = [], payload = [], anchor = [], index = [];
  return {
    get count() { return p.length / 3; },
    vertex(pos, normal, u, v, tile, shade, flex, root) {
      p.push(pos.x, pos.y, pos.z);
      n.push(normal.x, normal.y, normal.z);
      uv.push(u, v);
      payload.push(tile, shade, flex);
      anchor.push(root.x, root.y, root.z);
    },
    index,
    arrays: () => ({ position: p, normal: n, uv, surface: payload, anchor, index }),
    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setAttribute('aSurface', new THREE.Float32BufferAttribute(payload, 3));
      g.setAttribute('aAnchor', new THREE.Float32BufferAttribute(anchor, 3));
      g.setIndex(index);
      return g;
    },
  };
}

// A tube along the branch's points (rotation-minimising frames, so the bark grain does not twist).
// Trunks get a root flare with buttress lobes at the foot.
function tube(out, b, sides, H, flare = 0) {
  const first = out.count, pts = b.pts;
  let normal = null, len = 0;
  const level = b.level;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k];
    const tangent = pts[Math.min(k + 1, pts.length - 1)].clone().sub(pts[Math.max(0, k - 1)]).normalize();
    if (!normal) {
      normal = Math.abs(tangent.y) > 0.9 ? V(1, 0, 0) : UP.clone();
      normal.addScaledVector(tangent, -normal.dot(tangent)).normalize();
    } else {
      normal.addScaledVector(tangent, -normal.dot(tangent)).normalize();
    }
    const binormal = tangent.clone().cross(normal);
    if (k) len += p.distanceTo(pts[k - 1]);
    const ringFlare = flare && p.y < 0.1 * H ? flare * Math.pow(1 - p.y / (0.1 * H), 2.5) : 0;
    for (let j = 0; j <= sides; j++) {
      const phase = j / sides * tau;
      const nrm = normal.clone().multiplyScalar(Math.cos(phase)).addScaledVector(binormal, Math.sin(phase));
      const lobes = ringFlare ? 1 + ringFlare * (0.55 + 0.45 * Math.cos(phase * 5 + 0.7)) : 1;
      const r = b.radii[k] * lobes * (1 + 0.04 * Math.sin(phase * 3 + k * 0.9));
      const flex = level === 0 ? 0.08 * (p.y / H) ** 2 : (0.2 + 0.08 * level) * (p.y / H) ** 2;
      // bark: tile −1 − level (so the shader can tell trunk from twig)
      out.vertex(p.clone().addScaledVector(nrm, r), nrm, j / sides, len / Math.max(0.15, 2 * Math.PI * b.radii[0]) * 0.5, -1 - level, b.shade, flex, p);
      if (k && j) {
        const c = first + k * (sides + 1) + j, a = c - sides - 1;
        out.index.push(a - 1, a, c - 1, a, c, c - 1);
      }
    }
  }
}

// A leaf-spray card folded along its stem (a shallow V that opens out of the crown), so it never shows as a
// flat plane edge-on. Normals bend toward the crown's surface for soft, rounded shading.
function leafCard(out, leaf, H, uvWindow = null, sizeScale = 1) {
  const half = leaf.size * 0.5 * sizeScale;
  const a = leaf.along, f = leaf.normal;
  const side = a.clone().cross(f).normalize();
  const fold = 0.32;
  const base = leaf.p, top = base.clone().addScaledVector(a, 2 * half);
  const bent = (wing) => f.clone().multiplyScalar(0.35).addScaledVector(side, wing * 0.18).addScaledVector(leaf.out, 0.75).normalize();
  const flexAt = (y) => (0.42 + 0.18 * y) * (leaf.p.y / H) ** 2;
  const [u0, v0, u1, v1] = uvWindow || [0, 0, 1, 1];
  const tile = leaf.tile + 0.25 + 0.5 * leaf.hue;
  const at = out.count;
  const corner = (wing, end) => {
    const p = (end ? top : base).clone().addScaledVector(side, wing * half);
    if (wing) p.addScaledVector(f, fold * half);
    out.vertex(p, bent(wing), u0 + (u1 - u0) * (wing + 1) / 2, v0 + (v1 - v0) * end, tile, leaf.shade, flexAt(end), leaf.p);
  };
  // left bottom, stem bottom, right bottom, left top, stem top, right top
  corner(-1, 0); corner(0, 0); corner(1, 0); corner(-1, 1); corner(0, 1); corner(1, 1);
  out.index.push(at, at + 1, at + 4, at, at + 4, at + 3, at + 1, at + 2, at + 5, at + 1, at + 5, at + 4);
}

const cache = new Map();
// The browser's tiers. core: trunk, limbs, branches and the leaf cards (near and mid distance);
// detail: twigs and the inner cards (close by only).
export function treeGeometry(model) {
  if (cache.has(model)) return cache.get(model);
  const s = treeStructure(model), core = geometryWriter(), detail = geometryWriter();
  for (const b of s.branches) {
    if (b.level === 0) tube(core, b, 14, s.H, TREE_SPECIES[s.species].pads ? 0.35 : 0.6);
    else if (b.level === 1) tube(core, b, 7, s.H);
    else if (b.level === 2) tube(core, b, 4, s.H);
    else tube(detail, b, 3, s.H);
  }
  for (const leaf of s.leaves) leafCard(leaf.detail ? detail : core, leaf, s.H);
  const result = { core: core.geometry(), detail: detail.geometry() };
  cache.set(model, result);
  return result;
}

// Blender's model: everything finer. Smoother tubes, every twig, and each spray card replaced by several
// small sprigs (the second half of the species' texture, tools/tree-bake.mjs) at their own angles.
// Returns plain arrays for bark and leaves (positions in metres, y up), and the species' index.
export function treeFilmGeometry(model) {
  const s = treeStructure(model), bark = geometryWriter(), leaves = geometryWriter();
  const rnd = treeRandom(77011 + model * 313);
  for (const b of s.branches)
    tube(bark, b, [24, 12, 7, 4][b.level], s.H, b.level === 0 ? (TREE_SPECIES[s.species].pads ? 0.35 : 0.6) : 0);
  for (const leaf of s.leaves) {
    // the card itself, on the sprays' half of the texture
    leafCard(leaves, leaf, s.H, [leaf.tile / 8, 0, (leaf.tile + 1) / 8, 1]);
    // and sprigs around it
    for (let k = 0; k < 3; k++) {
      const jitter = V(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(leaf.size * 0.8);
      const p = leaf.p.clone().addScaledVector(leaf.along, leaf.size * (0.2 + 0.6 * rnd())).add(jitter);
      const alongDir = leaf.along.clone().add(V(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(1.2)).normalize();
      let normal = leaf.normal.clone().add(V(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(1.0));
      normal.addScaledVector(alongDir, -normal.dot(alongDir));
      if (normal.lengthSq() < 1e-4) normal = leaf.normal.clone();
      normal.normalize();
      const tile = 4 + Math.floor(rnd() * 4);
      leafCard(leaves, { ...leaf, p, along: alongDir, normal, tile: tile - 4 }, s.H, [tile / 8, 0, (tile + 1) / 8, 1], 0.45);
    }
  }
  return { species: s.species, H: s.H, bark: bark.arrays(), leaves: leaves.arrays() };
}
