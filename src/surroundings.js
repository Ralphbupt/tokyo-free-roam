// The map and the Blender export use metres, with +x east and +z south.
// In street coordinates u runs across Manhattan and v runs uptown.
import * as THREE from 'three';
import { Earcut } from 'three/src/extras/Earcut.js';
import { buildingsMesh } from './city.js';
import { buildingMaterial, flatMaterial, waterMaterial } from './shaders.js';
import { bridges, districts, industry, parks, peaks, skylines } from './surroundings-data.js';

const ANGLE = 29 * Math.PI / 180;
const C = Math.cos(ANGLE), S = Math.sin(ANGLE);
const REACH = 14800;
const CELL = 10;
const SEAM = 78;
const OUTER_GROUND = [150, 149, 145];
const PARK = { west: -451, east: 389, south: 1216, north: 5270 };
const AVENUES = [-1600, -1286, -1010, -739, -465, -193, 81, 392, 548,
  701, 859, 1012, 1228, 1458, 1675, 1905, 2120];

const PALETTES = {
  brick: [0x987164, 0x946b61, 0xa47a68, 0x886660, 0x996f5b, 0xb58d76, 0xa18980, 0x796b67],
  stone: [0xc5b8a1, 0xb7ab98, 0xd1c6b1, 0xa3998e, 0xb6aea1, 0x9b9486, 0xc7c4bd],
  glass: [0x667980, 0x8d9a9d, 0x526671, 0x6c7d87, 0x738983, 0xa2a8a5, 0x797d7f],
  shed: [0x8c8a84, 0xb6afa1, 0xa29a94, 0x937368, 0xa6acaa, 0xbfb8a7],
  roof: [0x6e6e6b, 0x85827b, 0xa59f91, 0x747875, 0x96958f, 0xb6b2a7, 0x89817a, 0x615c59],
};

const street = (x, z) => [x * C + z * S, x * S - z * C];
const world = (u, v) => [u * C + v * S, u * S - v * C];
const rect = (u0, v0, u1, v1) => [
  ...world(u0, v0), ...world(u0, v1), ...world(u1, v1), ...world(u1, v0),
];
const mix = (a, b, t) => a + (b - a) * t;
function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
function randomSource(seed) {
  let state = seed >>> 0;
  return () => {
    let t = (state = (state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The first cross-section of each extension is inside the original water.
// The next section matches the cut in the OSM export.
const RIVER_BANKS = [
  [ // Hudson, from the map's northern water cap toward the Palisades
    [[-821, -4225], [163, -3748]], [[-801.7, -4258.2], [188.1, -3784.7]],
    [[-280, -5210], [811, -4770]], [[550, -6820], [1820, -6275]],
    [[1860, -9510], [3210, -8950]], [[3910, -13500], [5220, -12900]],
    [[5500, -16100], [6850, -15500]],
  ],
  [ // Lower Hudson
    [[-4120, 4520], [-2805, 4520]], [[-4128.1, 4545.6], [-2808.6, 4545.6]],
    [[-4300, 5060], [-2640, 5060]], [[-4490, 5600], [-2630, 5600]],
    [[-4700, 6150], [-2760, 6150]],
  ],
  [ // East River and the Sound
    [[3505, -1853], [4165, -1615]], [[3530.2, -1896], [4190, -1650]],
    [[3940, -2380], [4600, -2150]], [[4800, -2870], [5410, -2260]],
    [[6220, -3340], [6530, -2570]], [[8670, -3930], [9040, -2910]],
    [[12100, -4760], [12580, -3470]], [[15800, -6330], [16400, -4710]],
  ],
  [ // Harlem River from Hell Gate to Spuyten Duyvil
    [[3870, -2090], [4085, -2180]], [[3990, -3000], [4200, -3060]],
    [[4160, -3910], [4510, -4080]], [[4490, -4870], [4830, -4900]],
    [[4370, -5735], [4590, -5800]], [[4230, -6330], [4440, -6370]],
    [[4080, -7010], [4305, -7060]], [[3970, -7880], [4250, -8010]],
    [[4240, -8700], [4510, -8760]], [[4630, -9490], [4880, -9560]],
    [[5140, -10250], [5370, -10310]], [[5660, -11100], [5900, -11120]],
    [[5880, -11930], [6150, -11950]], [[6000, -12920], [6260, -12980]],
    [[5730, -13350], [5850, -13540]], [[5170, -13370], [5210, -13630]],
  ],
  [ // East River around the Battery
    [[785, 4520], [1369, 4520]], [[777.5, 4545.6], [1361.6, 4545.6]],
    [[390, 5050], [1030, 5010]], [[-290, 5410], [455, 5230]],
    [[-945, 5480], [-420, 5640]], [[-1590, 5690], [-1040, 5890]],
    [[-2110, 5960], [-1480, 6100]], [[-2760, 6150], [-1475, 6150]],
  ],
  [ // Upper Bay
    [[-4700, 6150], [-1475, 6150]], [[-5410, 6580], [-1440, 6580]],
    [[-5830, 7440], [-1860, 7440]], [[-6370, 8550], [-2410, 8550]],
    [[-6780, 9260], [-2820, 9260]], [[-7670, 10800], [-2770, 10800]],
    [[-8740, 13200], [-3420, 13200]], [[-9580, 16400], [-4660, 16400]],
  ],
  [ // Newtown Creek
    [[4915, 3520], [4915, 4260]], [[4945.4, 3502.5], [4945.4, 4279.8]],
    [[5170, 3650], [5160, 4220]], [[5440, 3970], [5420, 4110]],
    [[5850, 4210], [5810, 4270]],
  ],
];

function riverRing(sections) {
  return [...sections.flatMap(([a]) => a), ...sections.slice().reverse().flatMap(([, b]) => b)];
}

// Scanline fill in street coordinates. Boundary samples make a lot query
// conservative even at narrow inlets; even/odd filling preserves OSM islands.
class FootprintMask {
  constructor(bounds, reach = REACH) {
    const corners = [street(bounds.x0, bounds.z0), street(bounds.x0, bounds.z1),
      street(bounds.x1, bounds.z0), street(bounds.x1, bounds.z1)];
    const us = corners.map(p => p[0]), vs = corners.map(p => p[1]);
    this.u0 = Math.floor(Math.min(...us) - reach - 300);
    this.v0 = Math.floor(Math.min(...vs) - reach - 300);
    this.width = Math.ceil((Math.max(...us) + reach + 300 - this.u0) / CELL);
    this.height = Math.ceil((Math.max(...vs) + reach + 300 - this.v0) / CELL);
    this.cells = new Uint8Array(this.width * this.height);
  }

  fill(p, holes = []) {
    const segments = [];
    let low = Infinity, high = -Infinity;
    for (const ring of [p, ...holes]) {
      const points = [];
      for (let i = 0; i < ring.length; i += 2) {
        const [u, v] = street(ring[i], ring[i + 1]);
        points.push([(u - this.u0) / CELL, (v - this.v0) / CELL]);
      }
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [ax, ay] = points[j], [bx, by] = points[i];
        const dx = bx - ax, dy = by - ay;
        low = Math.min(low, ay);
        high = Math.max(high, ay);
        if (dy) segments.push([ax, ay, Math.min(ay, by), Math.max(ay, by), dx / dy]);
        const steps = Math.ceil(2 * Math.max(Math.abs(dx), Math.abs(dy))) || 1;
        for (let k = 0; k <= steps; ++k) {
          const x = Math.floor(ax + dx * k / steps), y = Math.floor(ay + dy * k / steps);
          if (x >= 0 && x < this.width && y >= 0 && y < this.height) this.cells[y * this.width + x] = 1;
        }
      }
    }
    const hits = [];
    for (let y = Math.max(0, Math.floor(low)); y < Math.min(this.height, Math.ceil(high)); y++) {
      const row = y + 0.5;
      hits.length = 0;
      for (const [ax, ay, lo, hi, slope] of segments) {
        if (lo <= row && row < hi) hits.push(ax + (row - ay) * slope);
      }
      hits.sort((a, b) => a - b);
      const base = y * this.width;
      for (let k = 0; k + 1 < hits.length; k += 2) {
        const from = Math.max(0, Math.floor(hits[k])), to = Math.min(this.width, Math.ceil(hits[k + 1]));
        if (to > from) this.cells.fill(1, base + from, base + to);
      }
    }
  }

  clearPatch(u, v, radius) {
    const x0 = Math.floor((u - radius - this.u0) / CELL), x1 = Math.floor((u + radius - this.u0) / CELL);
    const y0 = Math.floor((v - radius - this.v0) / CELL), y1 = Math.floor((v + radius - this.v0) / CELL);
    return this.clearCells(x0, y0, x1 + 1, y1 + 1);
  }

  clearCells(x0, y0, x1, y1) {
    if (x0 < 0 || y0 < 0 || x1 > this.width || y1 > this.height) return false;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) if (this.cells[y * this.width + x]) return false;
    }
    return true;
  }

  index() {
    const w = this.width, stride = w + 1, h = this.height;
    this.sum = new Uint32Array(stride * (h + 1));
    for (let y = 0; y < h; y++) {
      const row = y * w, above = y * stride, here = above + stride;
      let run = 0;
      for (let x = 0; x < w; x++) {
        run += this.cells[row + x];
        this.sum[here + x + 1] = run + this.sum[above + x + 1];
      }
    }
    this.cells = null;
  }

  free(u0, v0, u1, v1, clearance = 1) {
    const x0 = Math.floor((u0 - clearance - this.u0) / CELL), x1 = 1 + Math.floor((u1 + clearance - this.u0) / CELL);
    const y0 = Math.floor((v0 - clearance - this.v0) / CELL), y1 = 1 + Math.floor((v1 + clearance - this.v0) / CELL);
    if (x0 < 0 || y0 < 0 || x1 > this.width || y1 > this.height) return false;
    if (!this.sum) return this.clearCells(x0, y0, x1, y1);
    const stride = this.width + 1, a = y0 * stride, b = y1 * stride, t = this.sum;
    return t[b + x1] - t[b + x0] === t[a + x1] - t[a + x0];
  }
}

const batch = () => ({ pos: [], rgb: [], index: [] });
function polygon(batch, ring, colour, elevation, holes = []) {
  if (ring.length < 6) return;
  const starts = [];
  let points = ring;
  if (holes.length) {
    points = ring.slice();
    for (const hole of holes) {
      starts.push(points.length / 2);
      points.push(...hole);
    }
  }
  const start = batch.pos.length / 3;
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i], z = points[i + 1];
    batch.pos.push(x, elevation ? elevation(x, z) : 0, z);
    if (colour) batch.rgb.push(...colour);
  }
  const triangles = Earcut.triangulate(points, starts, 2);
  for (let i = 0; i < triangles.length; i += 3) {
    const a = triangles[i], b = triangles[i + 1], c = triangles[i + 2];
    const area = (points[2 * b] - points[2 * a]) * (points[2 * c + 1] - points[2 * a + 1])
      - (points[2 * b + 1] - points[2 * a + 1]) * (points[2 * c] - points[2 * a]);
    if (area > 0) batch.index.push(start + a, start + c, start + b);
    else if (area < 0) batch.index.push(start + a, start + b, start + c);
  }
}

function halfPlane(ring, axis, limit, sign) {
  const out = [];
  if (ring.length < 6) return out;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const a = (ring[j + axis] - limit) * sign, b = (ring[i + axis] - limit) * sign;
    if ((a > 0) !== (b > 0)) {
      const t = a / (a - b);
      out.push(mix(ring[j], ring[i], t), mix(ring[j + 1], ring[i + 1], t));
    }
    if (b >= 0) out.push(ring[i], ring[i + 1]);
  }
  return out;
}

function outsidePolygon(out, ring, colour, b, elevation) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]);
    z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]);
  }
  if (x1 <= b.x0 || x0 >= b.x1 || z1 <= b.z0 || z0 >= b.z1) {
    polygon(out, ring, colour, elevation);
    return;
  }
  // Clip into four disjoint regions, so the game's ground retains its map colours.
  polygon(out, halfPlane(ring, 0, b.x0, -1), colour, elevation);
  polygon(out, halfPlane(ring, 0, b.x1, 1), colour, elevation);
  const middle = halfPlane(halfPlane(ring, 0, b.x0, 1), 0, b.x1, -1);
  polygon(out, halfPlane(middle, 1, b.z0, -1), colour, elevation);
  polygon(out, halfPlane(middle, 1, b.z1, 1), colour, elevation);
}

function ellipse(u, v, ru, rv, angle, phase, n = 26, roughness = 0.12) {
  const out = [], c = Math.cos(angle), s = Math.sin(angle);
  for (let i = 0; i < n; i++) {
    const t = i * 2 * Math.PI / n;
    const r = 1 + roughness * (Math.sin(3 * t + phase) + 0.42 * Math.sin(7 * t - phase));
    const a = Math.cos(t) * ru * r, b = Math.sin(t) * rv * r;
    out.push(...world(u + a * c - b * s, v + a * s + b * c));
  }
  return out;
}

function path(out, points, width, colour) {
  // Catmull–Rom paths are sampled once and painted with the rest of the park.
  const curve = new THREE.SplineCurve(points.map(([u, v]) => new THREE.Vector2(u, v)));
  const steps = 12 * (points.length - 1);
  const start = out.pos.length / 3;
  for (let i = 0; i <= steps; i++) {
    const p = curve.getPoint(i / steps), t = curve.getTangent(i / steps);
    const [ax, az] = world(p.x - t.y * width, p.y + t.x * width);
    const [bx, bz] = world(p.x + t.y * width, p.y - t.x * width);
    out.pos.push(ax, 0, az, bx, 0, bz);
    out.rgb.push(...colour, ...colour);
    const a = start + i * 2;
    if (i < steps) out.index.push(a, a + 1, a + 3, a, a + 3, a + 2);
  }
}

const LEAVES = [[57, 83, 46], [70, 101, 52], [87, 114, 61], [58, 94, 60], [104, 122, 68]];
function tree(out, u, v, height, radius, rand, near, ground = 0) {
  const [x, z] = world(u, v), i = out.pos.length / 3;
  const r = rand() * 6.283;
  const colour = LEAVES[Math.floor(rand() * LEAVES.length)];
  const sides = near ? 6 : 5;
  out.pos.push(x, ground + height * 0.075, z, x + radius * 0.22, ground + height, z - radius * 0.17);
  out.rgb.push(...colour, ...colour);
  for (let j = 0; j < sides; j++) {
    const angle = r + j * 2 * Math.PI / sides, size = radius * mix(0.78, 1.16, rand());
    const dx = size * Math.cos(angle), dz = size * Math.sin(angle);
    out.pos.push(x + dx, ground + height * mix(0.41, 0.61, rand()), z + dz);
    const shade = Math.round(mix(-8, 8, rand()));
    out.rgb.push(colour[0] + shade, colour[1] + shade, colour[2] + shade);
    const stride = near ? 2 : 1;
    const a = i + 2 + j * stride, b = i + 2 + ((j + 1) % sides) * stride;
    out.index.push(i, a, b);
    if (near) {
      out.pos.push(x + dx * 0.65, ground + height * mix(0.74, 0.94, rand()), z + dz * 0.65);
      out.rgb.push(...colour);
      out.index.push(a, a + 1, b, b, a + 1, b + 1, i + 1, b + 1, a + 1);
    } else out.index.push(i + 1, b, a);
  }
}

function centralPark(city, mask, water, green, canopy, rand) {
  const b = city.meta.bounds;
  // The park polygon extends 300 m past the tree cutoff. The Lake and
  // Conservatory Water are retained from OSM; the reservoir is farther north.
  const cut = b.z0 - 300;
  const outline = rect(PARK.west, PARK.south, PARK.east, PARK.north);
  polygon(green, halfPlane(outline, 1, cut + 2, -1), [108, 143, 84]);
  const reservoir = [
    [-242, 3385], [-140, 3344], [-16, 3379], [75, 3415], [190, 3430],
    [257, 3485], [255, 3570], [292, 3650], [318, 3758], [303, 3888],
    [247, 3980], [128, 4058], [30, 4147], [-76, 4182], [-163, 4135],
    [-213, 4020], [-281, 3933], [-304, 3818], [-295, 3751], [-236, 3679],
    [-227, 3598], [-278, 3533], [-280, 3463],
  ];
  const shoreline = new THREE.SplineCurve(reservoir.concat([reservoir[0]]).map(([u, v]) => new THREE.Vector2(u, v)))
    .getPoints(100).slice(0, -1).flatMap(({ x, y }) => world(x, y));
  const lakes = [
    shoreline,
    ellipse(-330, 4590, 71, 43, -0.38, 1.2),
    ellipse(202, 5050, 139, 111, -0.31, 0.8),
  ];
  for (const lake of lakes) {
    polygon(water, lake);
    mask.fill(lake);
  }

  // The west side is more wooded, with larger clearings east of the park drives.
  const woods = [
    [-339, 2670, 111, 330], [-290, 3030, 149, 291], [311, 3100, 77, 291],
    [-355, 3880, 59, 306], [323, 4120, 63, 300], [-333, 4600, 111, 370],
    [-110, 4900, 250, 290], [104, 4390, 162, 215], [-118, 3580, 102, 141],
  ];
  const lawns = [[24, 3110, 126, 185], [-32, 4405, 143, 166], [211, 4338, 92, 110], [-5, 5120, 166, 78]];
  for (const [u, v, ru, rv] of woods) {
    const shape = ellipse(u, v, ru, rv, 0, rand() * 6, 32, 0.16);
    const parkEdge = halfPlane(shape, 1, cut, -1);
    // Clip at the park sides too so the woodland stops at its perimeter road.
    const uv = [];
    for (let i = 0; i < parkEdge.length; i += 2) uv.push(...street(parkEdge[i], parkEdge[i + 1]));
    const clipped = halfPlane(halfPlane(halfPlane(uv, 0, PARK.west, 1), 0, PARK.east, -1), 1, PARK.north, -1);
    const ground = [];
    for (let i = 0; i < clipped.length; i += 2) ground.push(...world(clipped[i], clipped[i + 1]));
    polygon(green, ground, [91, 126, 75]);
  }
  for (const [u, v, ru, rv] of lawns) {
    polygon(green, halfPlane(ellipse(u, v, ru, rv, 0.12, 2), 1, cut, -1), [125, 153, 91]);
  }
  const drives = [
    [[-332, 2520], [-319, 2960], [-330, 3340], [-321, 3640], [-347, 3880], [-266, 4140], [-187, 4510], [-108, 4810], [-25, 5100], [49, 5210]],
    [[318, 2780], [289, 3070], [308, 3340], [317, 3570], [356, 3810], [311, 4090], [271, 4300], [287, 4540], [317, 4720], [210, 4860], [24, 4975], [49, 5210]],
    [[-445, 3350], [-329, 3330], [-145, 3310], [38, 3334], [241, 3358], [376, 3354]],
    [[-438, 4184], [-286, 4153], [-168, 4197], [-12, 4214], [169, 4168], [375, 4182]],
    [[-438, 4590], [-344, 4670], [-251, 4715], [-145, 4590], [17, 4570], [205, 4598], [375, 4640]],
    [[-312, 2960], [-184, 2945], [-99, 2890], [32, 2901], [111, 2990], [145, 3110], [143, 3250], [66, 3305]],
    [[-145, 4590], [-190, 4440], [-163, 4320], [-38, 4267], [75, 4288], [141, 4420], [80, 4500], [17, 4570]],
  ];
  for (const line of drives) path(green, line, 2.7, [145, 142, 117]);
  const track = reservoir.map(([u, v]) => [u * 1.032, 3760 + (v - 3760) * 1.027]);
  path(green, [...track, track[0]], 2.9, [172, 159, 126]);

  let count = 0;
  for (let v = 2370; v < PARK.north - 11; v += 15) {
    for (let u = PARK.west + 10; u < PARK.east - 9; u += 14) {
      const a = u + rand() * 14, d = v + rand() * 15;
      if (a > PARK.east - 5 || d > PARK.north - 5 || world(a, d)[1] >= b.z0 - 2) continue;
      if (!mask.clearPatch(a, d, 4)) continue;
      const inside = (patch, scale) => patch.some(([x, y, ru, rv]) => ((a - x) / ru) ** 2 + ((d - y) / rv) ** 2 < scale);
      const forest = inside(woods, 0.95 + rand() * 0.22);
      const lawn = inside(lawns, 1.05);
      const perimeter = a < PARK.west + 34 || a > PARK.east - 33;
      const grove = Math.sin(a / 36 + Math.cos(d / 72)) + Math.sin(d / 65 - a / 63);
      if (rand() > (lawn ? 0.018 : forest ? 0.89 : perimeter ? 0.78 : smooth(-0.8, 1.8, grove) * 0.52)) continue;
      tree(canopy, a, d, mix(8, 19, rand()), mix(5.5, 10.6, rand()), rand, world(a, d)[1] > cut - 180);
      count++;
    }
  }
  mask.fill(outline);
  return count;
}

function protectMap(city, mask) {
  const { x0, x1, z0, z1 } = city.meta.bounds;
  const inside = (x, z, margin = 0) => x > x0 + margin && x < x1 - margin && z > z0 + margin && z < z1 - margin;
  for (const a of [...city.buildings, ...city.areas]) {
    if (a.k === 'water') continue;
    for (let i = 0; i < a.p.length; i += 2) {
      if (inside(a.p[i], a.p[i + 1], SEAM + 5)) continue;
      mask.fill(a.p, a.o);
      break;
    }
  }
  for (const road of city.roads) {
    const p = road.p, w = road.w / 2 + 2;
    for (let i = 2; i < p.length; i += 2) {
      const ax = p[i - 2], az = p[i - 1], bx = p[i], bz = p[i + 1];
      if (inside(ax, az, w + SEAM) && inside(bx, bz, w + SEAM)) continue;
      const length = Math.hypot(bx - ax, bz - az);
      if (length < 0.1) continue;
      const dx = -(bz - az) * w / length, dz = (bx - ax) * w / length;
      mask.fill([ax + dx, az + dz, bx + dx, bz + dz, bx - dx, bz - dz, ax - dx, az - dz]);
    }
  }
  mask.fill([x0 + SEAM, z0 + SEAM, x1 - SEAM, z0 + SEAM, x1 - SEAM, z1 - SEAM, x0 + SEAM, z1 - SEAM]);
}

const gaussian = (x, z, a, b, rx, rz) => Math.exp(-0.5 * (((x - a) / rx) ** 2 + ((z - b) / rz) ** 2));
const project = ({ lat0, lon0, mx, mz }, lat, lon) => [(lon - lon0) * mx, (lat0 - lat) * mz];
const pick = (rand, list) => list[Math.floor(rand() * list.length)];

const JERSEY_BANK = [
  [-16600, 5670], [-13500, 3910], [-9510, 1860], [-6820, 550], [-4258, -810],
  [-2045, -2200], [0, -3000], [1800, -3570], [4545, -4128], [5600, -4490],
  [6150, -4700], [7190, -5610], [11000, -7750], [16200, -9550],
];

function bankAt(z) {
  for (let i = 1; i < JERSEY_BANK.length; i++) {
    const [b, y] = JERSEY_BANK[i];
    if (z >= b) continue;
    const [a, x] = JERSEY_BANK[i - 1];
    return mix(x, y, Math.max(0, (z - a) / (b - a)));
  }
  return JERSEY_BANK.at(-1)[1];
}

function jerseyHeight(x, z) {
  const inland = bankAt(z) - x;
  return smooth(320, 950, inland) * (21 + 51 * gaussian(x, z, -3300, -4000, 1580, 5150)
    + 16 * (0.5 + 0.5 * Math.sin(x / 850 + z / 1780)));
}

function addHills(land, bounds) {
  const step = 340;
  for (let z = -16800; z < 14500; z += step) {
    const coast = Math.floor(Math.max(bankAt(z), bankAt(z + step)) / step) * step;
    for (let x = -17400; x < coast; x += step) {
      const shade = Math.round(104 + 7 * Math.sin(x / 910 + z / 570));
      outsidePolygon(land, [x, z, x + step, z, x + step, z + step, x, z + step],
        [shade + 18, shade + 21, shade - 4], bounds, jerseyHeight);
    }
  }
}

// Boundaries between grids follow the rivers, or a corridor where two local
// street patterns meet. Broadway and the park axes stay in Manhattan's frame.
function districtAt(x, z, u, v) {
  if (x < bankAt(z) + 465) {
    if (x < bankAt(z) - 1150 + 220 * Math.sin(z / 1120) || z < -1450) return 'palisades';
    return z < 3100 ? 'hoboken' : 'jerseyCity';
  }
  const channel = z < 900 ? 2380 - 0.62 * z : 2150 - 0.27 * (z - 900);
  if (z < -3650 && x > 4350 + Math.max(0, -z - 8000) * 0.34 && x < 5450 - (z + 3650) * 1.55) return 'bronx';
  if (x > channel || (z > 5270 && x > -500 - 0.33 * (z - 5270))) {
    if (z < -520) return x < 5300 + 0.46 * z ? 'astoria' : 'queens';
    if (z < 2010 + 0.24 * (x - 2800)) return 'queens';
    if (z < 4670 + 0.12 * (x - 2200) && x < 7200) return 'greenpoint';
    return z < 8940 + 410 * Math.sin(x / 1410) ? 'brooklyn' : 'southBrooklyn';
  }
  if (v < -4970 + 320 * Math.sin(u / 330)) return 'financial';
  if (v < -2580 + 0.22 * (u + 180) + 90 * Math.sin(u / 310)) return 'village';
  return v > 0 ? 'uptown' : 'downtown';
}

function frame(bearing) {
  const c = Math.cos(bearing * Math.PI / 180), s = Math.sin(bearing * Math.PI / 180);
  return {
    local: (x, z) => [x * c + z * s, x * s - z * c],
    place: (a, b) => [a * c + b * s, a * s - b * c],
  };
}

function addParks(city, mask, green, canopy, rand) {
  const b = city.meta.bounds;
  let count = 0;
  for (const [lat, lon, rx, rz, bearing, cover] of parks) {
    const [x, z] = project(city.meta, lat, lon);
    const { place } = frame(bearing);
    const [u, v] = street(x, z);
    const outer = ellipse(u, v, rx, rz, (29 - bearing) * Math.PI / 180, rand() * 6, 34, 0.10);
    const raised = x < bankAt(z) - 320;
    outsidePolygon(green, outer, cover > 0.55 ? [92, 121, 77] : [112, 136, 85], b, raised ? jerseyHeight : null);
    const spacing = Math.max(28, Math.sqrt(rx * rz) / 13);
    for (let a = -rx; a < rx; a += spacing) {
      for (let d = -rz; d < rz; d += spacing) {
        const aa = a + rand() * spacing, dd = d + rand() * spacing;
        const radial = (aa / rx) ** 2 + (dd / rz) ** 2;
        const grove = Math.sin(aa / 54 + dd / 83) + Math.sin(dd / 48 - aa / 112);
        if (radial > 0.82 || rand() > cover * (0.39 + 0.78 * smooth(-1.1, 1.3, grove))) continue;
        const [dx, dz] = place(aa, dd);
        const [tu, tv] = street(x + dx, z + dz);
        if (!mask.clearPatch(tu, tv, 7)) continue;
        tree(canopy, tu, tv, mix(8, 18, rand()), mix(5, 10, rand()), rand, false,
          raised ? jerseyHeight(x + dx, z + dz) : 0);
        count++;
      }
    }
    mask.fill(outer);
  }
  return count;
}

const BROADWAY = [
  [-420, 2470], [-564, 2780], [-720, 3180], [-797, 3590], [-860, 4050], [-914, 4650],
  [-922, 5180], [-893, 5660], [-800, 6100], [-680, 6650], [-540, 7290], [-366, 8110],
];

function addBroadway(mask, arterial, b) {
  for (let i = 1; i < BROADWAY.length; i++) {
    const [a, d] = BROADWAY[i - 1], [u, v] = BROADWAY[i];
    const from = world(a, d), to = world(u, v), width = 10;
    mask.fill([...world(a - width, d), ...world(u - width, v), ...world(u + width, v), ...world(a + width, d)]);
    streetRibbon(arterial, from, to, width, 0.86, 0.27, b);
  }
}

function axis(start, end, step, rand, variable) {
  const values = [start];
  while (values.at(-1) < end) {
    const a = values.at(-1);
    const expansion = 1 + 0.70 * smooth(4600, 9200, Math.abs(a)) + 0.85 * smooth(8700, 15200, Math.abs(a));
    values.push(a + step * expansion * mix(1 - variable, 1 + variable, rand()));
  }
  return values;
}

const CROSS_STREETS = [
  -2699, -2624, -2545, -2464, -2377, -2289, -2209, -2134, -2060, -1986, -1912,
  -1836, -1760, -1674, -1591, -1513, -1433, -1357, -1279, -1199, -1122, -1043,
  -965, -887, -803, -719, -640, -563, -486, -406, -328, -250, -166, -80, -2,
  78, 157, 236, 315, 395, 474, 553, 633, 711, 791, 871, 949, 1034, 1121, 1198,
  1277, 1357, 1436, 1515, 1594, 1673, 1754, 1834, 1913, 1992, 2071, 2152,
  2238, 2324, 2404, 2485, 2565, 2646, 2725, 2812, 2898,
];

const GRID_EXTENTS = {
  village: [-3600, 2650, 1250, 6300], financial: [-4650, 2250, 3400, 16900],
  hoboken: [-5000, -1500, -1560, 3150], jerseyCity: [-10100, -2700, 3000, 16900],
  palisades: [-17700, 6500, -17000, 16900], queens: [2100, 17700, -15000, 8600],
  astoria: [2300, 5700, -4900, -470], greenpoint: [1420, 7260, 1750, 5330],
  brooklyn: [-2550, 17700, 4100, 9410], southBrooklyn: [-2800, 17700, 8380, 16900],
  bronx: [1880, 17700, -17000, -2350],
};

function blockGrid(name, profile, b, rand) {
  const { local, place } = frame(profile.bearing);
  const manhattan = name === 'uptown' || name === 'downtown';
  const as = manhattan ? AVENUES : axis(-19000, 19000, profile.block[0], rand, 0.26);
  const ds = manhattan ? [...CROSS_STREETS] : axis(-19000, 19000, profile.block[1], rand, 0.24);
  if (name === 'uptown') {
    for (let d = 2984; d < 15400; d += d > 5200 ? mix(69, 104, rand()) : mix(78, 87, rand())) ds.push(d);
  }
  const bend = (a, d) => {
    const strength = manhattan ? profile.warp * smooth(2900, 6700, Math.abs(d)) : profile.warp;
    return place(a + strength * (Math.sin(d / 287 + a / 510) + 0.60 * Math.sin(d / 594 - a / 1130)),
      d + strength * (Math.sin(a / 374 - d / 670) + 0.58 * Math.sin(a / 785 + d / 1480)));
  };
  const blocks = [];
  const extents = GRID_EXTENTS[name];
  const corners = extents && [local(extents[0], extents[2]), local(extents[0], extents[3]),
    local(extents[1], extents[2]), local(extents[1], extents[3])];
  const aMin = corners ? Math.min(...corners.map(point => point[0])) : -Infinity;
  const aMax = corners ? Math.max(...corners.map(point => point[0])) : Infinity;
  const dMin = corners ? Math.min(...corners.map(point => point[1])) : -Infinity;
  const dMax = corners ? Math.max(...corners.map(point => point[1])) : Infinity;
  for (const stride of [1, 2, 3]) {
    for (let j = stride; j < ds.length; j += stride) {
      const d0 = ds[j - stride], d1 = ds[j], d = (d0 + d1) / 2;
      if (d < dMin || d > dMax) continue;
      for (let i = stride; i < as.length; i += stride) {
        const a0 = as[i - stride], a1 = as[i], a = (a0 + a1) / 2;
        if (a < aMin || a > aMax) continue;
        const [x, z] = place(a, d);
        if (extents && (x < extents[0] || x > extents[1] || z < extents[2] || z > extents[3])) continue;
        const dx = Math.max(b.x0 - x, x - b.x1), dz = Math.max(b.z0 - z, z - b.z1);
        if (Math.max(dx, dz) < -140) continue;
        const distance = Math.hypot(Math.max(0, dx), Math.max(0, dz));
        if (distance > REACH) continue;
        const detailArea = (x + 80) ** 2 + (z - 7280) ** 2 < 1180 ** 2
          || (x + 2240) ** 2 + (z - 5110) ** 2 < 1170 ** 2
          || (x + 4540) ** 2 + (z - 4440) ** 2 < 1250 ** 2;
        const lod = detailArea || distance < 2950 ? 1 : distance < 7550 ? 2 : 3;
        if (stride !== lod) continue;
        const [u, v] = manhattan ? [a, d] : street(x, z);
        if (districtAt(x, z, u, v) !== name) continue;
        blocks.push({ name, profile, place, bend, a0, a1, d0, d1, x, z, u, v, distance, stride });
      }
    }
  }
  return blocks;
}

// Reserve rotated lots in unwarped street coordinates. Using their enclosing
// rectangle in the mask leaves clearance from piers, roads and partial blocks.
function fittingLot(mask, x, z, hu, hv, bearing, clearance = 0) {
  const [u, v] = street(x, z);
  const theta = (bearing - 29) * Math.PI / 180;
  const c = Math.abs(Math.cos(theta)), s = Math.abs(Math.sin(theta));
  const w = hu * c + hv * s, l = hu * s + hv * c;
  for (const scale of [1, 0.76, 0.56, 0.42]) {
    if (mask.free(u - w * scale, v - l * scale, u + w * scale, v + l * scale, clearance)) return scale;
  }
  return 0;
}

function footprint(place, a, d, hu, hv, chamfer = 0, wing = 0) {
  if (chamfer) return [
    ...place(a - hu + chamfer, d - hv), ...place(a + hu - chamfer, d - hv),
    ...place(a + hu, d - hv + chamfer), ...place(a + hu, d + hv - chamfer),
    ...place(a + hu - chamfer, d + hv), ...place(a - hu + chamfer, d + hv),
    ...place(a - hu, d + hv - chamfer), ...place(a - hu, d - hv + chamfer),
  ];
  if (wing) return [
    ...place(a - hu, d - hv), ...place(a + hu, d - hv), ...place(a + hu, d + hv - wing),
    ...place(a + hu * 0.12, d + hv - wing), ...place(a + hu * 0.12, d + hv), ...place(a - hu, d + hv),
  ];
  return [...place(a - hu, d - hv), ...place(a - hu, d + hv), ...place(a + hu, d + hv), ...place(a + hu, d - hv)];
}

function colourFor(rand, h, shed, core, stoneBias) {
  const glass = !shed && h > 39 && rand() < smooth(33, 125, h) * (0.36 + 0.49 * smooth(26, 125, core));
  const palette = glass ? 'glass' : shed ? 'shed' : rand() < stoneBias ? 'stone' : 'brick';
  const c = pick(rand, PALETTES[palette]);
  const st = glass ? pick(rand, [3, 3, 5]) : shed ? 4 : h > 64 ? pick(rand, [0, 2, 4]) : palette === 'brick' ? 1 : 0;
  return { c, st, rc: pick(rand, PALETTES.roof), g: Number(glass), s: Math.floor(rand() * 1000) };
}

function districtHeight(block, core, industrial, rand) {
  const { x, z, u, v, profile, name, distance } = block;
  const texture = smooth(-1.3, 1.4, Math.sin(x / 440 + z / 940) + Math.sin(z / 380 - x / 1250));
  const avenue = name === 'uptown' && v > 1950 && (u < PARK.west || u > PARK.east);
  const tallAvenue = avenue && (u < -725 || u < -460 && v < 4050 || u > 535);
  const local = mix(profile.low, profile.high, texture) + core * 0.17;
  const base = mix(local, mix(6, 14, texture), industrial * 0.89);
  const towerChance = Math.min(0.38, (core / 221) ** 1.64 + (tallAvenue ? 0.12 : 0)) * (1 - industrial * 0.82);
  const typical = base * mix(0.60, 1.38, rand());
  const crown = rand() < towerChance ? mix(0.35, 1.17, rand()) * (core + (tallAvenue ? 30 : 10)) : 0;
  return Math.max(4.5, Math.min(226, typical + crown) * (1 - 0.32 * smooth(6500, REACH, distance)));
}

function addLot(records, at, h, core, shed, distance, terrain, rand) {
  const { place, a, d, w, l, x, z } = at;
  const facade = colourFor(rand, h, shed, core, shed ? 0 : 0.41 + 0.31 * smooth(26, 82, core));
  const ground = terrain ? terrain(x, z) : 0;
  const base = Math.max(0, ground - 5);
  const total = ground + h;
  const chamfer = h > 64 && Math.min(w, l) > 8 && distance < 7000 && rand() < 0.19 ? Math.min(w, l) * 0.25 : 0;
  const wing = !chamfer && Math.min(w, l) > 13 && distance < 3000 && rand() < 0.21 ? l * 0.65 : 0;
  const podium = h > 42 && w > 7 && l > 7 && rand() < (facade.g ? 0.70 : 0.54);
  const top = podium ? ground + h * (facade.g ? mix(0.20, 0.46, rand()) : mix(0.55, 0.78, rand())) : total;
  const pitched = !podium && (shed ? rand() < 0.38 : h < 17 && rand() < 0.30);
  records.push({ ...facade, p: footprint(place, a, d, w, l, chamfer, wing), h: top, m: base,
    ...(pitched ? { r: Math.min(h * 0.28, Math.min(w, l) * 0.25) } : {}), t: total });
  const n = chamfer ? 8 : wing ? 6 : 4;
  let triangles = n * 2 + (pitched ? n : n - 2) + (base > 0.5 ? n - 2 : 0);
  if (podium) {
    records.push({ ...facade, p: footprint(place, a + w * mix(-0.17, 0.17, rand()), d + l * mix(-0.14, 0.14, rand()),
      w * mix(0.55, 0.83, rand()), l * mix(0.56, 0.84, rand()), chamfer * 0.65),
      h: total, m: top - 0.18, t: total });
    triangles += chamfer ? 28 : 12;
  }
  if (!pitched && !podium && distance < 1650 && h > 13 && w > 6 && l > 6 && rand() < 0.28) {
    const roof = pick(rand, PALETTES.roof);
    records.push({ ...facade, c: roof, rc: roof, g: 0, cr: 1, st: 0, p: footprint(place, a + w * 0.16, d - l * 0.16,
      Math.min(w * 0.34, 4.6), Math.min(l * 0.30, 5.5)), h: total + mix(1.5, 4.1, rand()), m: total - 0.13 });
    triangles += 12;
  }
  return triangles;
}

// Clip a segment to the exterior of the playable rectangle, keeping street
// coordinates continuous through the cut. The mapped roads draw over the join.
function streetRibbon(out, [ax, az], [bx, bz], halfWidth, power, phase, b, terrain) {
  const dx = bx - ax, dz = bz - az, length = Math.hypot(dx, dz);
  const nx = -dz * halfWidth / length, nz = dx * halfWidth / length;
  const cut = [0, 1];
  for (const [origin, delta, low, high] of [[ax, dx, b.x0, b.x1], [az, dz, b.z0, b.z1]]) {
    if (Math.abs(delta) < 0.0001) continue;
    for (const edge of [low, high]) {
      const t = (edge - origin) / delta;
      if (t > 0 && t < 1) cut.push(t);
    }
  }
  cut.sort((a, b) => a - b);
  const shade = Math.round(75 + 13 * (1 - power) + 8 * phase);
  for (let i = 1; i < cut.length; i++) {
    const start = cut[i - 1], end = cut[i], mid = (start + end) * 0.5;
    const x = ax + dx * mid, z = az + dz * mid;
    if (end - start < 1e-5 || x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1) continue;
    const base = out.pos.length / 3;
    for (const t of [start, end]) {
      for (const side of [-1, 1]) {
        const px = ax + dx * t + nx * side, pz = az + dz * t + nz * side;
        out.pos.push(px, terrain ? terrain(px, pz) + 0.08 : 0, pz);
        out.rgb.push(shade, shade + 1, shade + 4);
        out.uv.push(side, t * length, phase, power);
      }
    }
    out.index.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
  }
}

function roadMaterial() {
  const shader = flatMaterial({ decal: true, surface: 3 });
  const varying = 'varying vec4 vRoad;';
  shader.vertexShader = shader.vertexShader
    .replace('attribute vec3 aColor;', 'attribute vec3 aColor; attribute vec4 aRoad; ' + varying)
    .replace('vWorld = wp.xyz;', 'vRoad = aRoad; vWorld = wp.xyz;');
  shader.fragmentShader = shader.fragmentShader
    .replace('uniform vec3 uEmissive;', 'uniform vec3 uEmissive; ' + varying)
    .replace('col += vec3(0.35, 0.7, 1.0)', /* glsl */ `
      if (uNight > 0.001) {
        float spacing = mix(28.0, 48.0, vRoad.z);
        float along = vRoad.y / spacing + vRoad.z;
        float lamp = floor(along);
        float offset = mix(-0.22, 0.22, hash21(vec2(lamp, vRoad.z * 711.0)));
        float d = (fract(along) - 0.5 + offset) * 4.4;
        float across = abs(vRoad.x - (mod(lamp, 2.0) - 0.5) * 1.10);
        float pool = exp(-d * d * 1.55 - across * across * 1.8);
        pool *= (1.0 - smoothstep(0.56, 1.0, abs(vRoad.x)));
        float strength = (0.72 + 0.48 * hash21(vec2(lamp + 17.0, vRoad.z * 311.0))) * vRoad.w;
        vec3 warm = mix(vec3(0.83, 0.47, 0.20), vec3(0.69, 0.72, 0.71), step(0.73, vRoad.z));
        col += warm * uNight * strength * (0.08 + 0.84 * mix(pool, 0.17, smoothstep(0.13, 0.62, fwidth(along))));
      }
      col += vec3(0.35, 0.7, 1.0)`);
  return limitMapLighting(shader);
}

// The baked light map belongs to the playable map; its texture edge would
// otherwise repeat the last row of lamps all the way into the distance.
function limitMapLighting(material) {
  material.fragmentShader = material.fragmentShader.replace(
    'vec3 l = texture2D(uStreet, (wp.xz - uStreetBox.xy) * uStreetBox.zw).rgb;',
    `vec2 streetUv = (wp.xz - uStreetBox.xy) * uStreetBox.zw;
     vec2 streetEdge = min(streetUv, 1.0 - streetUv);
     float streetFade = smoothstep(0.0, 0.018, min(streetEdge.x, streetEdge.y));
     vec3 l = texture2D(uStreet, streetUv).rgb * streetFade;`);
  return material;
}

function atAny(x, z, sources) {
  let strength = 0;
  for (const [a, b, rx, rz, power] of sources) {
    if (Math.abs(x - a) < 3.4 * rx && Math.abs(z - b) < 3.4 * rz) strength += power * gaussian(x, z, a, b, rx, rz);
  }
  return strength;
}

function reservePeaks(city, mask, records) {
  let count = 0;
  for (const [lat, lon, w, l, h, style, spire = 0] of peaks) {
    const [x, z] = project(city.meta, lat, lon), [u, v] = street(x, z);
    const name = districtAt(x, z, u, v), bearing = districts[name].bearing;
    const scale = fittingLot(mask, x, z, w, l, bearing);
    if (!scale) continue;
    const { place, local } = frame(bearing), [a, d] = local(x, z);
    const ground = x < bankAt(z) - 320 ? jerseyHeight(x, z) : 0;
    const hu = w * scale, hv = l * scale;
    mask.fill(footprint(place, a, d, hu + 5, hv + 5));
    const glass = style === 'glass';
    const c = glass ? 0x738b99 : style === 'dark' ? 0x494b50 : 0xb1a28b;
    const facade = { c, g: Number(glass), st: glass ? 3 : 2, s: Math.round(h * 2.47) % 1000, t: h + ground };
    const podium = Math.min(32, h * 0.14), chamfer = glass ? Math.min(hu, hv) * 0.28 : 0;
    records.push({ ...facade, p: footprint(place, a, d, hu, hv, chamfer), m: Math.max(0, ground - 5), h: ground + podium });
    records.push({ ...facade, p: footprint(place, a, d, hu * 0.86, hv * 0.86, chamfer),
      m: ground + podium - 0.1, h: ground + h * 0.86 });
    records.push({ ...facade, p: footprint(place, a, d, hu * (glass ? 0.74 : 0.55), hv * (glass ? 0.74 : 0.55), chamfer),
      m: ground + h * 0.86 - 0.1, h: ground + h, ...(style === 'dark' ? { r: 12 } : {}) });
    if (spire) {
      const stem = spire > 80 ? 1.7 : 3.6;
      records.push({ ...facade, c: 0xa6a19a, cr: 1, g: 0, p: footprint(place, a, d, stem, stem),
        m: ground + h - 0.12, h: ground + h + spire, r: spire * 0.83 });
    }
    count++;
  }
  return count;
}

function addFabric(city, mask, fringe, roads, parcels, green, rand, detailRand, triangleLimit) {
  const b = city.meta.bounds;
  const cores = skylines.map(([, lat, lon, ...shape]) => [...project(city.meta, lat, lon), ...shape]);
  const sheds = industry.map(([lat, lon, ...shape]) => [...project(city.meta, lat, lon), ...shape]);
  const blocks = Object.entries(districts).flatMap(([name, profile]) => blockGrid(name, profile, b, rand));
  blocks.sort((a, b) => a.distance - b.distance);
  const groups = new Map();
  let buildings = 0, triangles = 0;

  for (const block of blocks) {
    if (triangles > triangleLimit - 550) break;
    const { name, profile, place, bend, a0, a1, d0, d1, x, z, v, distance, stride } = block;
    const [mu, mv] = [(a0 + a1) / 2, (d0 + d1) / 2];
    const [cx, cz] = bend(mu, mv);
    const [tu, tv] = street(cx, cz);
    const near = 1 - smooth(550, 3100, distance), far = smooth(2750, 9700, distance);
    const radius = Math.min(34, (a1 - a0) * 0.22);
    if (distance > 200 && !mask.free(tu - 2, tv - 2, tu + 2, tv + 2, 0)
      && !mask.free(tu - radius, tv, tu - radius + 3, tv + 3, 0)
      && !mask.free(tu + radius, tv, tu + radius + 3, tv + 3, 0)) continue;
    const core = atAny(x, z, cores);
    const industrial = Math.min(1, atAny(x, z, sheds)) * (1 - 0.68 * smooth(35, 135, core));
    const wideRoad = name === 'uptown' || name === 'downtown' || core > 65;
    const roadW = wideRoad ? 11.5 : 7.5;
    const roadD = wideRoad ? 7.7 : 6.4;
    const width = a1 - a0 - roadW * 2 - 4, depth = d1 - d0 - roadD * 2 - 4;
    const terrain = x < bankAt(z) - 295 ? jerseyHeight : null;
    const border = 1 - smooth(110, 460, distance);
    const vacant = rand() > profile.density - 0.29 * far - 0.12 * near + 0.12 * border + 0.09 * smooth(60, 135, core);
    const depot = industrial > 0.28 && rand() < industrial * 0.76;
    const longBlock = width > depth * 1.06;
    const front = longBlock ? width : depth, back = longBlock ? depth : width;
    const townhouses = !depot && core < 75 && rand() < mix(0.18, 0.58, near);
    const lot = (depot ? 67 : profile.lot) * (1.26 + 0.60 * (1 - near) + 2.8 * far + 0.9 * (stride - 1));
    const count = Math.max(1, Math.min(stride > 1 ? 4 : 10,
      Math.round(front / (lot * (1 - 0.31 * smooth(57, 132, core))) * mix(0.83, 1.19, rand()))));
    const doubleRow = stride === 1 ? mix(0.29, 0.74, near) + 0.14 * smooth(32, 100, core) : 0.13;
    const rows = back > (depot ? 91 : 36) && rand() < (depot ? 0.29 : doubleRow) ? 2 : 1;
    const lotW = front / count, lotD = back / rows;
    const localRecords = [];
    let filled = 0;

    if (!vacant) for (let row = 0; row < rows; row++) {
      let cursor = -front / 2;
      for (let i = 0; i < count; i++) {
        const end = i === count - 1 ? front / 2 : -front / 2 + lotW * (i + 1 + mix(-0.31, 0.31, rand()));
        const span = end - cursor;
        const fa = (cursor + end) * 0.5, fd = (row - (rows - 1) * 0.5) * lotD + mix(-0.12, 0.12, rand()) * lotD;
        cursor = end;
        if (rand() < (townhouses ? 0.045 : 0.10 + far * 0.14)) continue;
        const a = mu + (longBlock ? fa : fd), d = mv + (longBlock ? fd : fa);
        const [px, pz] = bend(a, d);
        const [pu, pv] = street(px, pz);
        if (districtAt(px, pz, pu, pv) !== name) continue;
        const w = Math.min(83, span * (townhouses ? mix(0.44, 0.49, rand()) : mix(0.31, 0.47, rand())));
        const l = Math.min(67, lotD * (depot ? mix(0.33, 0.48, rand()) : mix(0.31, 0.48, rand())));
        const [hu, hv] = longBlock ? [w, l] : [l, w];
        const fit = fittingLot(mask, px, pz, hu, hv, profile.bearing);
        if (!fit || Math.min(hu, hv) * fit < 3.6 || fit < 0.50 && distance > 170) continue;
        const h = depot ? mix(6, 14.5, rand()) : districtHeight(block, core, industrial, rand);
        const [lx, lz] = place(a, d);
        const shifted = (p, q) => {
          const [ox, oz] = place(p, q);
          return [ox + px - lx, oz + pz - lz];
        };
        triangles += addLot(localRecords, { place: shifted, a, d, w: hu * fit, l: hv * fit, x: px, z: pz },
          h, core, depot, distance, terrain, detailRand);
        if (distance < 240) fringe.fill(footprint(shifted, a, d, hu * fit + 2, hv * fit + 2));
        filled++;
      }
    }

    if (distance < 8200 && (filled || vacant && mask.free(tu - 14, tv - 14, tu + 14, tv + 14, 0))) {
      const pad = footprint(bend, mu, mv, width * 0.5, depth * 0.5);
      const grass = vacant && rand() < 0.47 * (1 - near) && core < 27 && industrial < 0.27;
      const col = Math.round(132 + mix(-13, 19, rand()) - 17 * industrial);
      outsidePolygon(grass ? green : parcels, pad, grass ? [109, 132, 86] : [col + 4, col + 2, col - 3], b, terrain);
      const strength = mix(0.59, 1.0, smooth(0, 110, core)) * (1 - 0.50 * industrial);
      const from = bend(a0, d0);
      streetRibbon(roads, from, bend(a1, d0), roadD, strength * 0.85, rand(), b, terrain);
      streetRibbon(roads, from, bend(a0, d1), roadW, strength, rand(), b, terrain);
      if (distance < 240) {
        fringe.fill(footprint(bend, mu, d0, (a1 - a0) / 2, roadD));
        fringe.fill(footprint(bend, a0, mv, roadW, (d1 - d0) / 2));
      }
    }

    if (filled) {
      const group = name === 'palisades' ? (z < -3500 ? 'North Jersey' : 'New Jersey inland')
        : name === 'hoboken' || name === 'jerseyCity' ? 'Hudson waterfront'
          : name === 'astoria' || name === 'queens' ? 'Queens'
            : name === 'greenpoint' || name === 'brooklyn' || name === 'southBrooklyn' ? 'Brooklyn'
              : name === 'bronx' ? 'The Bronx' : v >= 0 ? 'Upper Manhattan' : 'Lower Manhattan';
      if (!groups.has(group)) groups.set(group, []);
      const records = groups.get(group);
      for (const record of localRecords) records.push(record);
      buildings += filled;
    }
  }
  return { groups, buildings };
}

// Small yards at the cut do not always coincide with a synthetic block's
// lot centres. Fill only parcels that miss both the mapped and generated fabric.
function stitchMapEdge(b, map, fringe, records, canopy, rand) {
  let buildings = 0, trees = 0;
  const sides = [
    [b.x0, b.z0, b.x1, b.z0, 0, -1], [b.x0, b.z1, b.x1, b.z1, 0, 1],
    [b.x0, b.z0, b.x0, b.z1, -1, 0], [b.x1, b.z0, b.x1, b.z1, 1, 0],
  ];
  for (const [ax, az, bx, bz, nx, nz] of sides) {
    const length = Math.hypot(bx - ax, bz - az);
    for (let d = 15; d < 140; d += 24) {
      for (let t = 12; t < length - 12; t += 25) {
        const f = (t + (rand() - 0.5) * 14) / length, depth = d + rand() * 12;
        const x = mix(ax, bx, f) + depth * nx, z = mix(az, bz, f) + depth * nz;
        const [u, v] = street(x, z);
        if (!map.free(u - 4, v - 4, u + 4, v + 4, 0) || !fringe.clearPatch(u, v, 5)) continue;
        const profile = districts[districtAt(x, z, u, v)];
        const fit = frame(profile.bearing), [a, e] = fit.local(x, z);
        const w = mix(6.2, 13, rand()), l = mix(8, 15, rand());
        if (fittingLot(map, x, z, w, l, profile.bearing) === 1
          && fittingLot(fringe, x, z, w, l, profile.bearing) === 1) {
          const h = mix(profile.low * 0.85, profile.high, rand());
          const p = footprint(fit.place, a, e, w, l);
          records.push({ ...colourFor(rand, h, false, 0, 0.48), p, h });
          fringe.fill(p);
          buildings++;
        } else if (rand() < 0.30) {
          tree(canopy, u, v, mix(6.5, 12, rand()), mix(3.7, 6.8, rand()), rand, false);
          fringe.fill(rect(u - 4, v - 4, u + 4, v + 4));
          trees++;
        }
      }
    }
  }
  return { buildings, trees };
}

function addBridges(meta, out) {
  for (const [from, to, tower, deck, top, width, colour] of bridges) {
    const [ax, az] = project(meta, ...from), [bx, bz] = project(meta, ...to);
    const length = Math.hypot(bx - ax, bz - az), dx = (bx - ax) / length, dz = (bz - az) / length;
    const place = ([d, y, a]) => [ax + d * dx - a * dz, y, az + d * dz + a * dx];
    const steel = colour.map(c => Math.round(c * 0.86));
    const deckColour = [96, 96, 95];
    const quad = (a, b, c, d, rgb) => {
      const v = out.pos.length / 3;
      for (const p of [a, b, c, d]) {
        out.pos.push(...place(p));
        out.rgb.push(...rgb);
      }
      out.index.push(v, v + 1, v + 2, v, v + 2, v + 3);
    };
    const girder = (a, b, offset, half, bottom, topA, topB, rgb, cap = false) => {
      quad([a, topA, offset - half], [a, topA, offset + half], [b, topB, offset + half], [b, topB, offset - half], rgb);
      quad([a, bottom, offset - half], [a, topA, offset - half], [b, topB, offset - half], [b, bottom, offset - half], rgb);
      quad([b, bottom, offset + half], [b, topB, offset + half], [a, topA, offset + half], [a, bottom, offset + half], rgb);
      if (cap) {
        quad([a, bottom, offset + half], [a, topA, offset + half], [a, topA, offset - half], [a, bottom, offset - half], rgb);
        quad([b, bottom, offset - half], [b, topB, offset - half], [b, topB, offset + half], [b, bottom, offset + half], rgb);
      }
    };
    const towers = [tower * length, (1 - tower) * length];
    const ramp = towers[0] * 0.78;
    girder(0, ramp, 0, width, 7, 8, deck, deckColour);
    girder(ramp, length - ramp, 0, width, deck - 4.2, deck, deck, deckColour);
    girder(length - ramp, length, 0, width, 7, deck, 8, deckColour);
    for (const t of towers) {
      for (const side of [-1, 1]) girder(t - 5, t + 5, side * (width + 1), 3.8, 0, top, top, colour, true);
      for (const y of [deck - 3, top - 10, deck + (top - deck) * 0.43]) {
        girder(t - 4, t + 4, 0, width + 3.1, y - 3, y + 2, y + 2, colour, true);
      }
    }
    const cable = d => {
      if (d < towers[0]) return mix(deck - 2, top, (d / towers[0]) ** 1.32);
      if (d > towers[1]) return mix(deck - 2, top, ((length - d) / towers[0]) ** 1.32);
      const t = (d - towers[0]) / (towers[1] - towers[0]);
      return mix(deck + 4, top, (2 * t - 1) ** 2);
    };
    for (const side of [-1, 1]) {
      const a = side * (width + 1);
      const samples = [0, ...Array.from({ length: 45 }, (_, i) => length * (i + 1) / 46), ...towers, length].sort((a, b) => a - b);
      for (let i = 1; i < samples.length; i++) {
        const d = samples[i], prev = samples[i - 1], ya = cable(prev), yb = cable(d);
        quad([prev, ya - 0.7, a], [prev, ya + 0.7, a], [d, yb + 0.7, a], [d, yb - 0.7, a], steel);
        if (d > ramp && d < length - ramp && yb > deck + 3) {
          quad([d - 0.36, deck, a], [d - 0.36, yb, a], [d + 0.36, yb, a], [d + 0.36, deck, a], steel);
        }
      }
    }
  }
}

export function addSurroundings(scene, city, { seed = 7 } = {}) {
  const start = performance.now();
  const stats = { buildings: 0, triangles: 0, drawCalls: 0, trees: 0, generationMs: 0 };
  const rand = randomSource(seed), detailRand = randomSource(seed ^ 0x42f716b9);
  const water = batch(), green = batch(), canopy = batch(), roads = { ...batch(), uv: [] };
  const parcels = batch(), hills = batch(), background = batch(), spans = batch();
  const mask = new FootprintMask(city.meta.bounds);
  for (const a of city.areas) if (a.k === 'water') mask.fill(a.p, a.o);
  const islands = [
    [-3230, 7310, -2975, 6920, -2730, 6970, -2510, 7270, -2535, 7590, -2775, 7710, -3130, 7570],
    [-5220, 7350, -5050, 7330, -4955, 7440, -5095, 7550, -5210, 7510],
    [-4880, 6245, -4730, 6205, -4600, 6320, -4705, 6380, -4875, 6340],
  ];
  for (const [i, sections] of RIVER_BANKS.entries()) {
    const ring = riverRing(sections);
    const holes = i === 5 ? islands : [];
    mask.fill(ring, holes);
    polygon(water, ring, null, null, holes);
  }
  for (const island of islands) {
    mask.fill(island);
    polygon(green, island, [103, 129, 81]);
  }
  stats.trees = centralPark(city, mask, water, green, canopy, rand);
  protectMap(city, mask);
  stats.trees += addParks(city, mask, green, canopy, rand);
  addBroadway(mask, roads, city.meta.bounds);
  const landmarks = [];
  const peakCount = reservePeaks(city, mask, landmarks);
  mask.index();
  const b = city.meta.bounds;
  outsidePolygon(background, [-21000, -21000, 21000, -21000, 21000, 21000, -21000, 21000],
    OUTER_GROUND, b);
  addHills(hills, b);
  addBridges(city.meta, spans);
  const landTriangles = (canopy.index.length + water.index.length + hills.index.length + green.index.length) / 3;
  const fringe = new FootprintMask(b, 0);
  const { groups, buildings } = addFabric(city, mask, fringe, roads, parcels, green, rand, detailRand, 518000 - landTriangles);
  const seam = stitchMapEdge(b, mask, fringe, landmarks, canopy, detailRand);
  const material = limitMapLighting(buildingMaterial());
  // Keep the shared facade shader. Fewer suburban ground floors have shops,
  // and their far-field colour should read as part of the street lighting.
  material.fragmentShader = material.fragmentShader
    .replace('if (y < gf && base < 0.5)', 'if (y < gf && base < 0.5 && fract(seed * 41.73) > mix(0.58, 0.24, glass))')
    .replace('vec3(1.0, 0.86, 0.62) * 0.9, uNight), 0.5)', 'vec3(1.0, 0.86, 0.62) * 0.46, uNight), 0.47)');
  const add = (name, mesh, order) => {
    mesh.name = 'Surroundings · ' + name;
    mesh.renderOrder = order;
    stats.triangles += mesh.geometry.index.count / 3;
    stats.drawCalls++;
    scene.add(mesh);
  };
  const meshLayer = (name, layer, shader, order, slopes = false) => {
    if (!layer.index.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(layer.pos, 3));
    if (layer.uv) geometry.setAttribute('aRoad', new THREE.Float32BufferAttribute(layer.uv, 4));
    if (layer.rgb.length) geometry.setAttribute('aColor', new THREE.Uint8BufferAttribute(layer.rgb, 3, true));
    geometry.setIndex(layer.index);
    if (slopes) geometry.computeVertexNormals();
    else if (layer.rgb.length) {
      const normals = new Int8Array(layer.pos.length);
      for (let i = 1; i < normals.length; i += 3) normals[i] = 127;
      geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3, true));
    }
    geometry.computeBoundingSphere();
    add(name, new THREE.Mesh(geometry, shader), order);
  };
  const flat = options => limitMapLighting(flatMaterial(options));
  meshLayer('Outer ground', background, flat({ decal: true, surface: 1 }), -49.99);
  meshLayer('Palisades terrain', hills, flat({ surface: 2 }), -49.98, true);
  meshLayer('Outer parcels', parcels, flat({ decal: true, surface: 1 }), -49.8);
  meshLayer('Outer parks', green, flat({ decal: true, surface: 2 }), -49.1);
  meshLayer('Outer streets', roads, roadMaterial(), -49.2);
  meshLayer('River and park water extensions', water, waterMaterial(), -48.1);
  meshLayer('Park canopy', canopy, flat(), 0, true);
  meshLayer('Outer bridges', spans, flat({ doubleSide: true, emissive: [0.042, 0.024, 0.01] }), 0, true);
  if (landmarks.length) add('Skyline peaks and edge infill', buildingsMesh(landmarks, material), 0);
  for (const [name, records] of groups) add(name, buildingsMesh(records, material), 0);
  stats.buildings = buildings + peakCount + seam.buildings;
  stats.trees += seam.trees;
  stats.generationMs = performance.now() - start;
  return { stats };
}
