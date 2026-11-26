// Bakes everything the trees need from the one generator in src/tree-geometry.js:
//   public/models/trees/tree-sprays.png     the browser's leaf-spray atlas (per species a row of drawings)
//   public/models/trees/tree-impostors.png  the browser's far-tree atlas (per species, views from all round)
//   public/models/trees/<species>_<n>.glb   Blender's models (finer than the browser's near trees) + manifest.json
// Usage: node tools/tree-bake.mjs [--preview <file.png>]   (--preview: also a sheet of every model, side on)
import sharp from 'sharp';
import { mkdir, writeFile, readdir, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as THREE from 'three';
import { Document, NodeIO } from '@gltf-transform/core';
import {
  treeGeometry, treeFilmGeometry, treeRandom, TREE_SPECIES, TREE_MODELS, VARIANTS, AZIMUTHS, ELEVATIONS, TILE,
  SPRAY_TILE, SPRAY_COLUMNS, IMPOSTOR_HEIGHT, IMPOSTOR_RADIUS,
} from '../src/tree-geometry.js';

const { values: args } = parseArgs({ options: { preview: { type: 'string' } } });
const output = new URL('../public/models/trees/', import.meta.url);
const F = (n) => Number(n.toFixed(2));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------------------------------------------------------------- leaf drawings
// Leaf outlines are made from a half-width profile (base t=0 → tip t=1, length 100, petiole at the origin,
// tip at y = -100), with optional teeth along the edge.
function outline({ width = 0.35, base = 0.6, tip = 1.2, teeth = 0, tooth = 0 }) {
  const left = [], right = [];
  const steps = Math.max(24, teeth * 2);
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    let w = 100 * width * Math.pow(Math.sin(Math.PI * Math.pow(t, base)), tip);
    if (teeth && t > 0.12 && t < 0.97) w += 100 * tooth * (((t * teeth) % 1) < 0.6 ? ((t * teeth) % 1) / 0.6 : 0) * Math.sin(Math.PI * t);
    left.push([-w, -100 * t]);
    right.push([w, -100 * t]);
  }
  const pts = [[0, 0], ...left.slice(1), ...right.reverse().slice(0, -1)];
  return 'M' + pts.map(([x, y]) => `${F(x)} ${F(y)}`).join('L') + 'Z';
}
const SHAPES = {
  zelkova: outline({ width: 0.22, base: 0.75, tip: 1.0, teeth: 11, tooth: 0.045 }),
  cherry: outline({ width: 0.3, base: 0.7, tip: 1.1, teeth: 16, tooth: 0.03 }),
  camphor: outline({ width: 0.27, base: 0.72, tip: 1.25 }),
  shii: outline({ width: 0.22, base: 0.8, tip: 1.4 }),
  oval: outline({ width: 0.3, base: 0.65, tip: 0.9 }),
  // plane: palmate, five lobes; ginkgo: a notched fan on a long stalk; oak: lobed (the park's konara)
  plane: 'M0 0 Q-13 -2 -14 -16 L-38 -16 -31 -27 -44 -52 -24 -48 -14 -55 -10 -81 -5 -75 0 -100 9 -76 16 -79 18 -56 35 -55 45 -57 35 -35 39 -21 19 -20 Q16 -5 0 0Z',
  ginkgo: 'M0 0 L-2 -38 Q-30 -45 -46 -74 Q-30 -96 -6 -97 L0 -84 L6 -97 Q30 -96 46 -74 Q30 -45 2 -38 Z',
  oak: 'M0 0 Q-15 -4 -16 -17 Q-39 -15 -40 -30 Q-45 -42 -29 -47 Q-56 -60 -33 -69 Q-28 -72 -20 -69 Q-31 -83 -17 -88 L-10 -90 Q-9 -101 2 -100 Q13 -99 14 -88 Q37 -85 25 -68 Q49 -71 40 -53 L30 -47 Q48 -43 34 -30 L17 -25 Q24 -12 0 0Z',
};
// what each species' sprays carry: leaf shapes, leaf length in px (for a spray card), leaves per shoot
const LEAF = {
  zelkova: { shapes: ['zelkova'], length: [24, 34], shoots: 7, perShoot: 13, spread: 62 },
  ginkgo: { shapes: ['ginkgo'], length: [24, 32], shoots: 6, spur: true, spread: 70 },
  cherry: { shapes: ['cherry'], length: [32, 44], shoots: 6, perShoot: 10, spread: 55, droop: true },
  pine: { needles: true },
  camphor: { shapes: ['camphor', 'shii'], length: [28, 38], shoots: 7, perShoot: 12, spread: 58 },
  plane: { shapes: ['plane'], length: [46, 60], shoots: 5, perShoot: 6, spread: 60 },
  park: { shapes: ['oak', 'oval', 'zelkova'], length: [26, 36], shoots: 7, perShoot: 11, spread: 60 },
};

// One drawing: R = leaf brightness, G = a random number per leaf (hue spread in the shaders), A = coverage.
// sprig: a small twig of a few leaves (Blender's finer cards), drawn larger so the leaves keep their size.
function spraySvg(species, tile, sprig = false) {
  const id = TREE_SPECIES[species].id, spec = LEAF[id];
  const rnd = treeRandom(889 + species * 562 + tile * 903 + (sprig ? 7777 : 0));
  const S = SPRAY_TILE, parts = [], back = [];
  const col = (v, h) => `rgb(${Math.round(clamp(v, 0, 255))},${Math.round(h)},128)`;
  const scale = sprig ? 2.0 : 1;
  function leaf(x, y, len, angle, squish, shape, layer = parts) {
    const value = 128 + rnd() * 100, hue = rnd() * 255;
    const s = len * scale / 100;
    layer.push(`<g transform="translate(${F(x)} ${F(y)}) rotate(${F(angle)}) scale(${F(s * squish)} ${F(s)})">` +
      `<path d="${SHAPES[shape]}" fill="${col(value, hue)}"/>` +
      `<path d="M0 0L0 -92" stroke="${col(value * 1.18, hue)}" stroke-width="${F(2.2 / s / 1.5)}" fill="none" opacity=".7"/>` +
      `<path d="M0 -8Q${F(-30 * squish)} -40 ${F(-6 * squish)} -90" stroke="${col(value * 0.86, hue)}" stroke-width="${F(1.2 / s)}" fill="none" opacity=".45"/></g>`);
  }
  if (spec.needles) {
    // pine: tufts of needle pairs radiating from shoot tips; seen from any side they read as a brush
    const shoots = sprig ? 3 : 10;
    for (let k = 0; k < shoots; k++) {
      const cx = S * (0.22 + 0.56 * rnd()), cy = S * (sprig ? 0.35 + 0.3 * rnd() : 0.2 + 0.55 * rnd());
      parts.push(`<path d="M${S / 2} ${S}Q${F((cx + S / 2) / 2)} ${F((cy + S) / 2 + 10)} ${F(cx)} ${F(cy)}" stroke="${col(100, 128)}" stroke-width="${3 * scale}" fill="none"/>`);
      const n = sprig ? 80 : 75;
      for (let j = 0; j < n; j++) {
        const a = rnd() * Math.PI * 2, len = (16 + rnd() * 22) * scale * (sprig ? 1.0 : 1);
        const v = 110 + rnd() * 110, h = rnd() * 255;
        const x1 = cx + Math.cos(a) * len, y1 = cy + Math.sin(a) * len * 0.85 - len * 0.25;
        (j % 3 ? parts : back).push(`<path d="M${F(cx + Math.cos(a) * 3)} ${F(cy + Math.sin(a) * 3)}Q${F((cx + x1) / 2 + 2)} ${F((cy + y1) / 2 - 2)} ${F(x1)} ${F(y1)}" stroke="${col(v, h)}" stroke-width="${F(2.0 * scale * 0.8)}" stroke-linecap="round" fill="none"/>`);
      }
    }
  } else {
    // a stem from the bottom centre, shoots off it, leaves in two ranks along each shoot
    const x0 = S / 2 + (rnd() - 0.5) * 20, y0 = S - 2;
    const shoots = sprig ? 1 + Math.floor(rnd() * 2) : spec.shoots;
    const tipX = S / 2 + (rnd() - 0.5) * 40, tipY = sprig ? S * 0.3 : S * 0.2;
    parts.push(`<path d="M${F(x0)} ${F(y0)}Q${F((x0 + tipX) / 2 + 12)} ${F((y0 + tipY) / 2)} ${F(tipX)} ${F(tipY)}" stroke="${col(95, 128)}" stroke-width="${2.4 * (sprig ? 1.6 : 1)}" fill="none"/>`);
    for (let k = 0; k < shoots; k++) {
      const t = (k + 0.5 + (rnd() - 0.5) * 0.4) / shoots;
      const sx = x0 + (tipX - x0) * t, sy = y0 + (tipY - y0) * t;
      const side = k % 2 ? 1 : -1;
      const ang = (side * (spec.spread * (0.6 + 0.5 * rnd()))) * Math.PI / 180;
      const len = (sprig ? 0.5 : 1) * S * (0.36 - 0.18 * t) * (0.8 + 0.4 * rnd());
      const ex = sx + Math.sin(ang) * len, ey = sy - Math.cos(ang) * len;
      parts.push(`<path d="M${F(sx)} ${F(sy)}L${F(ex)} ${F(ey)}" stroke="${col(100, 128)}" stroke-width="${1.5 * (sprig ? 1.6 : 1)}" fill="none"/>`);
      const shootAngle = Math.atan2(ex - sx, sy - ey) * 180 / Math.PI;
      if (spec.spur) {
        // ginkgo: short spurs, each with a bunch of fans
        for (let q = 0; q < (sprig ? 2 : 3); q++) {
          const f = 0.35 + 0.3 * q;
          const px = sx + (ex - sx) * f, py = sy + (ey - sy) * f;
          const n = 4 + Math.floor(rnd() * 3);
          for (let j = 0; j < n; j++) leaf(px, py, spec.length[0] + rnd() * (spec.length[1] - spec.length[0]), shootAngle + (j - (n - 1) / 2) * 34 + (rnd() - 0.5) * 20, 0.85 + 0.25 * rnd(), 'ginkgo', j % 2 ? parts : back);
        }
        continue;
      }
      const per = sprig ? 4 + Math.floor(rnd() * 3) : spec.perShoot;
      for (let j = 0; j < per; j++) {
        const f = 0.12 + 0.88 * (j + 0.5) / per;
        const px = sx + (ex - sx) * f, py = sy + (ey - sy) * f;
        const s = (j % 2 ? 1 : -1);
        const shape = spec.shapes[Math.floor(rnd() * spec.shapes.length)];
        const l = (spec.length[0] + rnd() * (spec.length[1] - spec.length[0])) * (1.05 - 0.25 * f);
        const droop = spec.droop ? 25 : 0;
        leaf(px, py, l, shootAngle + s * (25 + rnd() * 55) + droop * s + (rnd() - 0.5) * 30, 0.75 + 0.45 * rnd(), shape, rnd() < 0.35 ? back : parts);
      }
      leaf(ex, ey, spec.length[1] * (0.85 + 0.2 * rnd()), shootAngle + (rnd() - 0.5) * 20, 0.8, spec.shapes[0]);
    }
    // a few leaves straight off the main stem near its tip
    for (let j = 0; j < (sprig ? 2 : 4); j++) leaf(tipX + (rnd() - 0.5) * 10, tipY + j * 12, spec.length[1] * (0.8 + 0.3 * rnd()), (rnd() - 0.5) * 90, 0.8, spec.shapes[0]);
  }
  // back leaves drawn first, darker (they sit under the others)
  const backGroup = `<g opacity="1" filter="url(#dim)">${back.join('')}</g>`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">` +
    `<defs><filter id="dim"><feColorMatrix type="matrix" values="0.72 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0"/></filter></defs>` +
    `${backGroup}${parts.join('')}</svg>`);
}

// Copy the nearest colour and normal into transparent texels so filtering doesn't pull black
// (or an invalid normal) into silhouettes. Do this per tile to keep adjacent views independent.
function bleed(data, size, radius, defaults) {
  const near = new Int32Array(size * size).fill(-1);
  for (let i = 0; i < near.length; i++) if (data[i * 4 + 3] > 0) near[i] = i;
  for (let pass = 0; pass < radius; pass++) {
    const prev = near.slice();
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (prev[i] >= 0) continue;
      near[i] = Math.max(x ? prev[i - 1] : -1, y ? prev[i - size] : -1,
        x < size - 1 ? prev[i + 1] : -1, y < size - 1 ? prev[i + size] : -1);
    }
  }
  for (let i = 0; i < near.length; i++) if (!data[i * 4 + 3]) {
    const k = near[i] * 4;
    data.set(k < 0 ? defaults : data.subarray(k, k + 3), i * 4);
  }
}

const file = (name) => fileURLToPath(new URL(name, output));
const png = (data, width, height, name) => sharp(data, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 9 }).toFile(file(name));

function paste(atlas, width, tile, size, col, row) {
  for (let y = 0; y < size; y++)
    atlas.set(tile.subarray(y * size * 4, (y + 1) * size * 4), 4 * ((row * size + y) * width + col * size));
}

await mkdir(output, { recursive: true });
const sprayWidth = SPRAY_TILE * SPRAY_COLUMNS;
const sprays = Buffer.alloc(sprayWidth * SPRAY_TILE * TREE_SPECIES.length * 4);
const sprayImages = [], sprigImages = [];
for (let s = 0; s < TREE_SPECIES.length; s++) {
  const row = [], sprigRow = [];
  for (let t = 0; t < SPRAY_COLUMNS; t++) {
    const tile = await sharp(spraySvg(s, t)).ensureAlpha().raw().toBuffer();
    bleed(tile, SPRAY_TILE, 8, [168, 128, 128]);
    paste(sprays, sprayWidth, tile, SPRAY_TILE, t, s);
    row.push(tile);
    const sprig = await sharp(spraySvg(s, t, true)).ensureAlpha().raw().toBuffer();
    bleed(sprig, SPRAY_TILE, 8, [168, 128, 128]);
    sprigRow.push(sprig);
  }
  sprayImages.push(row);
  sprigImages.push(sprigRow);
}

// ---------------------------------------------------------------- impostors
// A software rasteriser: luminance (bark < 70, leaves 81-240), octahedral normal, coverage.
function rasterise(geo, height, az, elev, size, extentScale = IMPOSTOR_RADIUS, species) {
  const extent = height * extentScale;
  const p = geo.attributes.position.array, uv = geo.attributes.uv.array;
  const n = geo.attributes.normal.array, surface = geo.attributes.aSurface.array, ix = geo.index.array;
  const rgb = new Uint8Array(size * size * 4), depth = new Float32Array(size * size).fill(-Infinity);
  const right = new THREE.Vector3(Math.cos(az), 0, -Math.sin(az));
  const eye = new THREE.Vector3(Math.sin(az) * Math.cos(elev), Math.sin(elev), Math.cos(az) * Math.cos(elev));
  const up = new THREE.Vector3().crossVectors(eye, right);
  const verts = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < p.length; i += 3) {
    v.set(p[i], p[i + 1] - height * IMPOSTOR_HEIGHT, p[i + 2]);
    verts.push([(v.dot(right) / extent + 1) * size / 2, (1 - v.dot(up) / extent) * size / 2, v.dot(eye)]);
  }
  for (let i = 0; i < ix.length; i += 3) {
    const ia = ix[i], ib = ix[i + 1], ic = ix[i + 2];
    const a = verts[ia], b = verts[ib], c = verts[ic];
    const den = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(den) < 1e-6) continue;
    const bark = surface[ia * 3] < 0, map = bark ? null : sprayImages[species][Math.floor(surface[ia * 3])];
    const loX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), hiX = Math.min(size - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
    const loY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), hiY = Math.min(size - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
    for (let y = loY; y <= hiY; y++) for (let x = loX; x <= hiX; x++) {
      const dx = x + 0.5 - c[0], dy = y + 0.5 - c[1];
      const u = ((b[1] - c[1]) * dx + (c[0] - b[0]) * dy) / den;
      const w2 = ((c[1] - a[1]) * dx + (a[0] - c[0]) * dy) / den;
      const w = 1 - u - w2;
      if (u < 0 || w2 < 0 || w < 0) continue;
      const at = y * size + x, z = a[2] * u + b[2] * w2 + c[2] * w;
      if (z <= depth[at]) continue;
      let luminance = 43 * surface[ia * 3 + 1];
      if (map) {
        const sx = clamp(Math.floor(SPRAY_TILE * (u * uv[ia * 2] + w2 * uv[ib * 2] + w * uv[ic * 2])), 0, SPRAY_TILE - 1);
        const sy = clamp(Math.floor(SPRAY_TILE * (1 - (u * uv[ia * 2 + 1] + w2 * uv[ib * 2 + 1] + w * uv[ic * 2 + 1]))), 0, SPRAY_TILE - 1);
        const m = (sy * SPRAY_TILE + sx) * 4;
        if (map[m + 3] < 112) continue;
        luminance = clamp((0.62 + 0.57 * map[m] / 255) * surface[ia * 3 + 1] * 143, 81, 240);
      }
      let nx = u * n[ia * 3] + w2 * n[ib * 3] + w * n[ic * 3];
      let ny = u * n[ia * 3 + 1] + w2 * n[ib * 3 + 1] + w * n[ic * 3 + 1];
      const nz = u * n[ia * 3 + 2] + w2 * n[ib * 3 + 2] + w * n[ic * 3 + 2];
      const len = Math.abs(nx) + Math.abs(ny) + Math.abs(nz) || 1;
      nx /= len;
      ny /= len;
      const ex = nz < 0 ? (1 - Math.abs(ny)) * Math.sign(nx || 1) : nx;
      const ey = nz < 0 ? (1 - Math.abs(nx)) * Math.sign(ny || 1) : ny;
      rgb.set([luminance, 127.5 + 127.5 * ex, 127.5 + 127.5 * ey, 255], at * 4);
      depth[at] = z;
    }
  }
  return { rgb, depth };
}

function bakeView(geo, species, az, elev) {
  const size = TILE * 2;
  const { rgb, depth } = rasterise(geo, TREE_SPECIES[species].height, az, elev, size, IMPOSTOR_RADIUS, species);
  const tile = new Uint8Array(TILE * TILE * 4);
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
    const start = (y * 2 * size + x * 2) * 4, at = (y * TILE + x) * 4;
    const samples = [start, start + 4, start + size * 4, start + size * 4 + 4].filter((i) => rgb[i + 3]);
    const cover = samples.length;
    if (!cover) continue;
    // Pick the normal of a covered sample. Averaging octahedral coordinates across a fold is invalid.
    const near = samples.reduce((best, i) => depth[i / 4] > depth[best / 4] ? i : best);
    tile.set([rgb[near], rgb[near + 1], rgb[near + 2], cover * 63 + 3], at);
  }
  bleed(tile, TILE, 8, [135, 128, 128]);
  return tile;
}

const width = TILE * AZIMUTHS, height = TILE * ELEVATIONS * TREE_SPECIES.length;
const impostors = Buffer.alloc(width * height * 4);
for (let s = 0; s < TREE_SPECIES.length; s++) {
  const { core } = treeGeometry(s * VARIANTS);
  for (let e = 0; e < ELEVATIONS; e++) for (let a = 0; a < AZIMUTHS; a++) {
    const tile = bakeView(core, s, a * 2 * Math.PI / AZIMUTHS, e * Math.PI / (2 * (ELEVATIONS - 1)));
    paste(impostors, width, tile, TILE, a, s * ELEVATIONS + e);
  }
}
await Promise.all([
  png(sprays, sprayWidth, SPRAY_TILE * TREE_SPECIES.length, 'tree-sprays.png'),
  png(impostors, width, height, 'tree-impostors.png'),
]);
for (let m = 0; m < TREE_MODELS.length; m++) {
  const { core, detail } = treeGeometry(m);
  console.log(`${TREE_MODELS[m].id}: ${core.index.count / 3} core + ${detail.index.count / 3} detail triangles`);
}

// ---------------------------------------------------------------- Blender models
// Colour textures for Cycles. Leaves are calibrated to the old models' level (median linear leaf colour
// about 0.03 / 0.055 / 0.013), which tools/blender_scene.py's --leaf-gain (4.5) was tuned for.
const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const srgb = (v) => Math.round(255 * clamp(v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055, 0, 1));
async function leafTexture(s) {
  const S = SPRAY_TILE, W8 = S * 8, data = Buffer.alloc(W8 * S * 4);
  const c = TREE_SPECIES[s].colour, g = 0.058 * (c[1] / 0.47);
  const base = [g * (c[0] / c[1]) ** 2.2, g, g * (c[2] / c[1]) ** 2.2];
  const tiles = [...sprayImages[s], ...sprigImages[s]];
  tiles.forEach((tile, t) => {
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4, o = (y * W8 + t * S + x) * 4;
      const L = tile[i] / 255, h = tile[i + 1] / 255 - 0.5;
      const k = (0.45 + 0.75 * L) / 0.95;
      const rgb = [base[0] * k * (1 + h * 0.5), base[1] * k * (1 + h * 0.12), base[2] * k * (1 - h * 0.6)];
      if (tile[i + 3] < 8) {
        // empty texels: a neutral grey of the same brightness (tools/blender_scene.py tells leaves from bark by
        // greenness, and would otherwise put its translucent leaf shader on the cards' empty parts)
        const y = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
        rgb[0] = rgb[1] = rgb[2] = y;
      }
      data[o] = srgb(rgb[0]); data[o + 1] = srgb(rgb[1]); data[o + 2] = srgb(rgb[2]); data[o + 3] = tile[i + 3];
    }
  });
  return sharp(data, { raw: { width: W8, height: S, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
}
// tileable value noise (period p in cells)
function noise2(seed) {
  const rnd = treeRandom(seed), table = new Float32Array(64 * 64).map(() => rnd());
  return (x, y, p) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const at = (i, j) => table[(((i % p) + p) % p) * 64 + (((j % p) + p) % p)];
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return (at(xi, yi) * (1 - sx) + at(xi + 1, yi) * sx) * (1 - sy) + (at(xi, yi + 1) * (1 - sx) + at(xi + 1, yi + 1) * sx) * sy;
  };
}
async function barkTexture(s) {
  const S = 512, data = Buffer.alloc(S * S * 3), sp = TREE_SPECIES[s];
  const n = noise2(1000 + s), m = noise2(2000 + s);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S;
    const fbm = (fx, fy, p) => 0.5 * n(fx * p, fy * p, p) + 0.25 * n(fx * p * 2, fy * p * 2, p * 2) + 0.125 * n(fx * p * 4, fy * p * 4, p * 4);
    let k = 1, tint = [1, 1, 1];
    switch (sp.id) {
      case 'zelkova': { // smooth grey, flaking to orange-brown patches, small lenticels
        const patch = fbm(u, v, 4);
        if (patch > 0.55) tint = [1.15, 0.95, 0.75];
        k = 0.9 + 0.2 * fbm(u * 2, v, 8) - (n(u * 64, v * 16, 64) > 0.85 ? 0.25 : 0);
        break;
      }
      case 'plane': { // camouflage: cream, olive and grey plates
        const a = fbm(u, v, 4), b = fbm(u + 0.3, v + 0.7, 4);
        tint = a > 0.58 ? [1.12, 1.1, 0.9] : b > 0.55 ? [0.78, 0.8, 0.62] : [0.92, 0.9, 0.85];
        k = 0.92 + 0.12 * fbm(u * 3, v * 3, 16);
        break;
      }
      case 'cherry': { // dark, glossy, horizontal lenticel bands
        const band = n(u * 6, v * 48, 48);
        k = 0.85 + 0.25 * fbm(u, v * 2, 8) + (band > 0.78 && n(u * 32, v * 48, 32) > 0.4 ? 0.45 : 0);
        break;
      }
      case 'pine': { // plates split by deep cracks
        const cell = fbm(u * 1.0, v * 0.6, 8);
        const crack = Math.abs(n(u * 12, v * 5, 12) - 0.5) < 0.06 || Math.abs(n(u * 7 + 3, v * 9, 7) - 0.5) < 0.04;
        k = crack ? 0.35 : 0.8 + 0.4 * cell;
        if (!crack && cell > 0.55) tint = [1.15, 0.92, 0.78];
        break;
      }
      default: { // furrowed (ginkgo, camphor, park)
        const furrow = Math.abs(((u * 18 + 0.6 * fbm(u, v, 4)) % 1) - 0.5) * 2;
        k = 0.55 + 0.55 * Math.pow(furrow, 0.6) + 0.15 * (fbm(u, v * 2, 8) - 0.5);
      }
    }
    const o = (y * S + x) * 3;
    for (let ch = 0; ch < 3; ch++) data[o + ch] = srgb(lin(sp.bark[ch]) * 0.9 * k * tint[ch] * (ch === 0 ? 1.0 : 1));
    // keep r >= g >= b so tools/blender_scene.py never mistakes bark for leaves
    data[o + 1] = Math.min(data[o + 1], data[o]);
    data[o + 2] = Math.min(data[o + 2], data[o + 1]);
  }
  return sharp(data, { raw: { width: S, height: S, channels: 3 } }).jpeg({ quality: 88 }).toBuffer();
}

const io = new NodeIO();
const manifest = {};
for (const f of await readdir(output)) if (/\.glb$/.test(f)) await unlink(file(f));
const report = [];
for (let s = 0; s < TREE_SPECIES.length; s++) {
  const leafPng = await leafTexture(s), barkJpg = await barkTexture(s);
  for (let v = 0; v < VARIANTS; v++) {
    const model = s * VARIANTS + v, id = TREE_MODELS[model].id;
    const film = treeFilmGeometry(model);
    const doc = new Document(), buffer = doc.createBuffer();
    const scene = doc.createScene(id), mesh = doc.createMesh(id);
    const part = (arrays, material, leaf) => {
      const count = arrays.position.length / 3;
      const prim = doc.createPrimitive()
        .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(arrays.position)).setBuffer(buffer))
        .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(arrays.normal).map((x, i, a) => x)).setBuffer(buffer))
        .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(arrays.uv.map((x, i) => (i % 2 ? 1 - x : x)))).setBuffer(buffer))
        // _LEAF: 1 on leaves, 0 on bark (a mask the Blender material can read instead of guessing from colour)
        .setAttribute('_LEAF', doc.createAccessor().setType('SCALAR').setArray(new Float32Array(count).fill(leaf ? 1 : 0)).setBuffer(buffer))
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(arrays.index)).setBuffer(buffer))
        .setMaterial(material);
      mesh.addPrimitive(prim);
    };
    // normals must be unit length in glTF
    for (const arrays of [film.bark, film.leaves]) for (let i = 0; i < arrays.normal.length; i += 3) {
      const l = Math.hypot(arrays.normal[i], arrays.normal[i + 1], arrays.normal[i + 2]) || 1;
      arrays.normal[i] /= l; arrays.normal[i + 1] /= l; arrays.normal[i + 2] /= l;
    }
    const barkTex = doc.createTexture('bark').setImage(new Uint8Array(barkJpg)).setMimeType('image/jpeg');
    const leafTex = doc.createTexture('leaves').setImage(new Uint8Array(leafPng)).setMimeType('image/png');
    const bark = doc.createMaterial('bark').setBaseColorTexture(barkTex).setRoughnessFactor(0.9).setMetallicFactor(0);
    const leaves = doc.createMaterial('leaves').setBaseColorTexture(leafTex).setAlphaMode('MASK').setAlphaCutoff(0.45)
      .setDoubleSided(true).setRoughnessFactor(TREE_SPECIES[s].id === 'camphor' ? 0.45 : 0.6).setMetallicFactor(0);
    // bark texture repeats round the branch and along it
    barkTex.getImage();
    part(film.bark, bark, false);
    part(film.leaves, leaves, true);
    scene.addChild(doc.createNode(id).setMesh(mesh));
    const glb = await io.writeBinary(doc);
    await writeFile(file(`${id}.glb`), glb);
    manifest[id] = { file: `${id}.glb`, species: TREE_SPECIES[s].id, variant: v, height: TREE_SPECIES[s].height };
    report.push(`${id}.glb: ${((film.bark.index.length + film.leaves.index.length) / 3).toLocaleString()} triangles (${(film.leaves.index.length / 3).toLocaleString()} leaf), ${(glb.length / 1e6).toFixed(2)} MB`);
  }
}
await writeFile(file('manifest.json'), JSON.stringify(manifest, null, 2));
console.log(report.join('\n'));

// ---------------------------------------------------------------- preview sheet (for checking shapes)
if (args.preview) {
  const P = 320, sheet = Buffer.alloc(P * VARIANTS * P * TREE_SPECIES.length * 3).fill(235);
  for (let m = 0; m < TREE_MODELS.length; m++) {
    const s = TREE_MODELS[m].species, v = TREE_MODELS[m].variant, { core, detail } = treeGeometry(m);
    const merged = core; // core only: what the mid distance shows
    const { rgb } = rasterise(merged, TREE_SPECIES[s].height, 0.3, 0.12, P, 0.78, s);
    const c = TREE_SPECIES[s].colour;
    for (let y = 0; y < P; y++) for (let x = 0; x < P; x++) {
      const i = (y * P + x) * 4;
      if (!rgb[i + 3]) continue;
      const l = rgb[i] / 255, ny = rgb[i + 2] / 255;
      const light = 0.55 + 0.7 * ny;
      const col = l < 0.275 ? [0.45 * l * 6, 0.38 * l * 6, 0.3 * l * 6] : c.map((k) => k * l * 1.8 * light);
      const o = ((y + Math.floor(m / VARIANTS) * P) * P * VARIANTS + x + v * P) * 3;
      for (let k = 0; k < 3; k++) sheet[o + k] = clamp(Math.round(col[k] * 255), 0, 255);
    }
  }
  await sharp(sheet, { raw: { width: P * VARIANTS, height: P * TREE_SPECIES.length, channels: 3 } }).png().toFile(args.preview);
  // Blender's models, read back from the GLBs written above (variant 0 of each species), with their own textures
  const F2 = 640, film = Buffer.alloc(F2 * TREE_SPECIES.length * F2 * 3).fill(235);
  for (let s = 0; s < TREE_SPECIES.length; s++) {
    const doc = await io.read(file(`${TREE_SPECIES[s].id}_0.glb`));
    const zbuf = new Float32Array(F2 * F2).fill(-Infinity), H = TREE_SPECIES[s].height, ext = H * 0.78;
    for (const prim of doc.getRoot().listMeshes()[0].listPrimitives()) {
      const tex = prim.getMaterial().getBaseColorTexture();
      const { data: img, info } = await sharp(Buffer.from(tex.getImage())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const pos = prim.getAttribute('POSITION').getArray(), uvs = prim.getAttribute('TEXCOORD_0').getArray(), ix = prim.getIndices().getArray();
      const nrm = prim.getAttribute('NORMAL').getArray();
      const az = 0.3, ca = Math.cos(az), sa = Math.sin(az);
      const X = (i) => ((pos[i * 3] * ca - pos[i * 3 + 2] * sa) / ext + 1) * F2 / 2, Y = (i) => (1 - (pos[i * 3 + 1] - H * 0.52) / ext) * F2 / 2;
      const Z = (i) => pos[i * 3] * sa + pos[i * 3 + 2] * ca;
      for (let t = 0; t < ix.length; t += 3) {
        const [a, b, c] = [ix[t], ix[t + 1], ix[t + 2]];
        const ax = X(a), ay = Y(a), bx = X(b), by = Y(b), cx = X(c), cy = Y(c);
        const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
        if (Math.abs(den) < 1e-9) continue;
        for (let y = Math.max(0, Math.floor(Math.min(ay, by, cy))); y <= Math.min(F2 - 1, Math.ceil(Math.max(ay, by, cy))); y++)
          for (let x = Math.max(0, Math.floor(Math.min(ax, bx, cx))); x <= Math.min(F2 - 1, Math.ceil(Math.max(ax, bx, cx))); x++) {
            const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
            const u = ((by - cy) * dx + (cx - bx) * dy) / den, v = ((cy - ay) * dx + (ax - cx) * dy) / den, w = 1 - u - v;
            if (u < 0 || v < 0 || w < 0) continue;
            const z = u * Z(a) + v * Z(b) + w * Z(c), at = y * F2 + x;
            if (z <= zbuf[at]) continue;
            const tu = u * uvs[a * 2] + v * uvs[b * 2] + w * uvs[c * 2], tv = u * uvs[a * 2 + 1] + v * uvs[b * 2 + 1] + w * uvs[c * 2 + 1];
            const px = clamp(Math.floor((tu - Math.floor(tu)) * info.width), 0, info.width - 1), py = clamp(Math.floor((tv - Math.floor(tv)) * info.height), 0, info.height - 1);
            const k = (py * info.width + px) * 4;
            if (img[k + 3] < 115) continue;
            zbuf[at] = z;
            const light = 0.6 + 0.6 * Math.max(0, u * nrm[a * 3 + 1] + v * nrm[b * 3 + 1] + w * nrm[c * 3 + 1]);
            // the leaves at Blender's default --leaf-gain 4.5 (the bark as it is)
            const gain = prim.getMaterial().getName() === 'leaves' ? 4.5 : 1;
            const o = (y * F2 * TREE_SPECIES.length + s * F2 + x) * 3;
            for (let ch = 0; ch < 3; ch++) film[o + ch] = srgb(Math.min(1, lin(img[k + ch] / 255) * gain * light));
          }
      }
    }
  }
  await sharp(film, { raw: { width: F2 * TREE_SPECIES.length, height: F2, channels: 3 } }).png().toFile(args.preview.replace(/\.png$/, '-film.png'));
  await sharp(sprays, { raw: { width: sprayWidth, height: SPRAY_TILE * TREE_SPECIES.length, channels: 4 } })
    .extractChannel(0).png().toFile(args.preview.replace(/\.png$/, '-sprays.png'));
}
