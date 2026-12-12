// Detailed models for a handful of famous buildings.
//
// city.json lists each landmark with the rectangle it stands on (centre, long side L, short side W,
// the direction of the long side) and its height. A model is stretched to exactly that box, so it
// lines up with the streets whatever proportions it was generated with. The plain extruded pieces it
// replaces are then left out of the city (see the `lm` tag on buildings).

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { landmarkMaterial } from './shaders.js';
import { bake } from './cars.js';

// The fit puts a model's longer side along the landmark's longer side, which leaves its front facing
// one of two ways (or one of four for a square footprint). To settle it we need to know which way the
// model's front points in its own file (front: a direction in the model's x-z plane) and which way the
// real front faces (bearing: degrees clockwise from north; Manhattan's avenues run at about 29).
const FACING = {
  chrysler: { front: [1, 0], bearing: 119 }, // entrance on Lexington Avenue, to the east
  grandcentral: { front: [1, 0], bearing: 209 }, // the great windows look south down Park Avenue
  stpatricks: { front: [0, -1], bearing: 299 }, // the spires face Fifth Avenue, to the west
  library: { front: [1, 0], bearing: 119 }, // steps and lions on Fifth Avenue, to the east
  flatiron: { front: [1, 0], bearing: 29 }, // the prow points uptown
  intrepid: { front: [1, 0], bearing: 119 }, // bow towards the shore
};
// How much of a model's height is below the ground line (a hull below the water, or a leftover base slab).
const SUNK = { intrepid: 0.13, stpatricks: 0.012, grandcentral: 0.012, metopera: 0.02 };
// Extra quarter turns on top of the above, if one still looks wrong.
const TURNS = { metopera: 1 }; // its arches are on the model's long side, but face the plaza across the building's short side

// The colour of the light on a building's crown at night, where it is not the usual warm white.
const CROWN_LIGHT = {
  empirestate: [1.25, 1.3, 1.45], // white tonight
  chrysler: [1.5, 1.45, 1.3], // the crown's triangles of white light
  onevanderbilt: [0.7, 0.95, 1.5],
  bankofamerica: [1.1, 1.3, 1.5],
  nytimes: [1.2, 1.2, 1.25],
  hudsonyards30: [0.8, 1.0, 1.4],
  citigroup: [1.3, 1.3, 1.35],
  metlifetower: [1.4, 1.2, 0.8],
  nylife: [1.5, 1.15, 0.55], // the gilded pyramid
  helmsley: [1.5, 1.2, 0.6],
  spiral: [0.75, 1.1, 1.3],
  one57: [0.8, 0.95, 1.35],
  rockefeller30: [1.35, 1.25, 1.1],
};
// Buildings whose texture shows plain dark window openings: those can be lit at night. (On the ornate
// ones the dark parts are carving and shadow, and lighting them looks like glowing cracks.)
const PLAIN_WINDOWS = new Set([
  'empirestate', 'rockefeller30', 'metlife', 'bankofamerica', 'onevanderbilt', 'nytimes', 'hudsonyards30', 'park432',
  'centralparktower', 'one57', 'citigroup', 'jpmorgan270', 'steinway111', 'hearst', 'deutschebank', 'moma53', 'madison550',
  'worldwide', 'trump', 'cityspire', 'spiral', 'via57', 'lipstick', 'waldorf', 'metlifetower',
]);

const FAR_MAX_HEIGHT_PX = 240;
const FAR_HYSTERESIS = 0.1;

// Returns Map id -> { geo, map, farGeo? } from public/models/landmarks/manifest.json.
export async function loadLandmarkModels(base = '/models/landmarks/') {
  const models = new Map();
  let manifest;
  try {
    const res = await fetch(base + 'manifest.json');
    if (!res.ok) return models;
    manifest = await res.json();
  } catch {
    return models;
  }
  const loader = new GLTFLoader();
  for (const [id, cfg] of Object.entries(manifest)) {
    try {
      const { geo, map } = bake((await loader.loadAsync(base + cfg.file)).scene);
      if (!map) throw new Error('model has no colour texture');
      map.anisotropy = 8;
      const model = { geo, map };
      models.set(id, model);
      if (cfg.far) {
        try {
          model.farGeo = bake((await loader.loadAsync(base + cfg.far)).scene).geo;
        } catch (err) {
          console.warn(`landmark "${id}" far model not used:`, err.message);
        }
      }
    } catch (err) {
      console.warn(`landmark "${id}" not used:`, err.message);
    }
  }
  return models;
}

// The transform that takes a model, as it comes out of its file, onto its landmark's spot on the map.
// box: the model's bounding box in its own coordinates ({ min: [x, y, z], max: [x, y, z] }).
// Pure maths, so the game and the Blender export place every landmark identically.
export function fitMatrix(lm, box, turns = TURNS) {
  const dx = box.max[0] - box.min[0], dy = box.max[1] - box.min[1], dz = box.max[2] - box.min[2];
  // keep track of where the model's front ends up as we turn it
  const facing = FACING[lm.id];
  let fx = facing ? facing.front[0] : 1, fz = facing ? facing.front[1] : 0, quarter = 0;
  const turn = (q) => {
    const c = Math.cos((q * Math.PI) / 2), s = Math.sin((q * Math.PI) / 2);
    [fx, fz] = [fx * c + fz * s, -fx * s + fz * c];
    quarter += q;
  };
  if (dz > dx) turn(1); // long side along x
  if (facing) {
    // of the turns that keep the fit (two for an oblong, four for a square), take the one that
    // leaves the front closest to its real bearing once the model is swung onto the map
    const beta = (facing.bearing * Math.PI) / 180, wantX = Math.sin(beta), wantZ = -Math.cos(beta);
    let best = 0, bestDot = -Infinity;
    for (const k of lm.L / lm.W < 1.2 ? [0, 1, 2, 3] : [0, 2]) {
      const a1 = (k * Math.PI) / 2, c1 = Math.cos(a1), s1 = Math.sin(a1);
      const x1 = fx * c1 + fz * s1, z1 = -fx * s1 + fz * c1;
      const c2 = Math.cos(-lm.a), s2 = Math.sin(-lm.a);
      const dot = (x1 * c2 + z1 * s2) * wantX + (-x1 * s2 + z1 * c2) * wantZ;
      if (dot > bestDot) { bestDot = dot; best = k; }
    }
    turn(best);
  }
  if (turns[lm.id]) turn(turns[lm.id]);
  // after an odd number of quarter turns the model's x and z extents have swapped places
  const odd = ((quarter % 2) + 2) % 2 === 1, ex = odd ? dz : dx, ez = odd ? dx : dz;
  // the listed height is what shows above the ground; anything sunk is extra, pushed below it
  const sunk = SUNK[lm.id] || 0, full = lm.h / (1 - sunk);
  const m = new THREE.Matrix4(), step = new THREE.Matrix4();
  // read bottom to top: centre the model and stand it on y = 0, turn it, stretch it to the
  // landmark's box, sink it, swing its long side to the landmark's direction, move it into place
  m.makeTranslation(lm.x, 0, lm.z);
  m.multiply(step.makeRotationY(-lm.a));
  m.multiply(step.makeTranslation(0, -full * sunk, 0));
  m.multiply(step.makeScale(lm.L / ex, full / dy, lm.W / ez));
  m.multiply(step.makeRotationY((quarter * Math.PI) / 2));
  m.multiply(step.makeTranslation(-(box.min[0] + box.max[0]) / 2, -box.min[1], -(box.min[2] + box.max[2]) / 2));
  return m;
}

// Stands each loaded model on its spot. Returns the set of landmark numbers that now have a model,
// so the city builder can leave out the pieces they replace.
export function placeLandmarks(scene, city, models, turns = TURNS) {
  const placed = new Set();
  const lods = [];
  (city.landmarks || []).forEach((lm, i) => {
    const model = models.get(lm.id);
    if (!model) return;
    // (copies: the models are loaded once and shared by every district that is built, streamed in or again)
    const geo = model.geo.clone();
    model.map.userData.shared = true;
    geo.computeBoundingBox();
    const b = geo.boundingBox;
    const fit = fitMatrix(lm, { min: b.min.toArray(), max: b.max.toArray() }, turns);
    const farGeo = model.farGeo ? model.farGeo.clone() : null;
    // Floodlit at night, as these buildings are (the material needs to know how tall this one stands).
    const y0 = b.min.clone().applyMatrix4(fit).y, y1 = b.max.clone().applyMatrix4(fit).y;
    const mesh = new THREE.Mesh(geo, landmarkMaterial(model.map, { ground: Math.min(y0, y1), height: Math.abs(y1 - y0), accent: CROWN_LIGHT[lm.id], seed: i * 0.37, windows: PLAIN_WINDOWS.has(lm.id) ? 0.6 : 0 }));
    if (farGeo) {
      const corners = [];
      for (const x of [b.min.x, b.max.x])
        for (const y of [b.min.y, b.max.y])
          for (const z of [b.min.z, b.max.z])
            corners.push(new THREE.Vector4(x, y, z, 1).applyMatrix4(fit));
      farGeo.applyMatrix4(fit);
      farGeo.computeBoundingSphere();
      lods.push({ mesh, geo, farGeo, corners });
    }
    geo.applyMatrix4(fit);
    geo.computeBoundingSphere();
    mesh.layers.enable(1); // casts sun shadows
    mesh.layers.enable(2); // a building: the contact map draws it (shadows.js ContactMap)
    mesh.name = lm.id;
    mesh.userData.lodGeos = farGeo ? [geo, farGeo] : [geo]; // (both, for freeing: district.js)
    scene.add(mesh);
    placed.add(i);
  });
  if (lods.length) switchLandmarksBeforeRender(scene, lods);
  return placed;
}

function switchLandmarksBeforeRender(scene, lods) {
  const previous = scene.onBeforeRender;
  const viewport = new THREE.Vector4(), clip = new THREE.Vector4();
  const viewProjection = new THREE.Matrix4();
  const farByCamera = new WeakMap();
  scene.onBeforeRender = function (renderer, scene, camera, target) {
    previous?.call(this, renderer, scene, camera, target);
    if (camera.isOrthographicCamera && camera.layers.isEnabled(1)) {
      for (const { mesh, farGeo } of lods) mesh.geometry = farGeo;
      return;
    }
    if (!camera.isPerspectiveCamera) {
      for (const { mesh, geo } of lods) mesh.geometry = geo;
      return;
    }
    let far = farByCamera.get(camera);
    if (!far) farByCamera.set(camera, far = new Set());
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    // The active viewport is already in physical pixels, including offscreen recording targets.
    const halfHeight = renderer.getCurrentViewport(viewport).w * 0.5;
    for (const { mesh, geo, farGeo, corners } of lods) {
      let bottom = Infinity, top = -Infinity;
      for (const corner of corners) {
        clip.copy(corner).applyMatrix4(viewProjection);
        if (clip.w <= camera.near) {
          // A box crossing the near plane can fill the picture.
          top = Infinity;
          break;
        }
        const y = clip.y / clip.w;
        bottom = Math.min(bottom, y);
        top = Math.max(top, y);
      }
      const limit = FAR_MAX_HEIGHT_PX * (far.has(mesh) ? 1 : 1 - FAR_HYSTERESIS);
      if (top !== Infinity && (top - bottom) * halfHeight <= limit) {
        far.add(mesh);
        mesh.geometry = farGeo;
      } else {
        far.delete(mesh);
        mesh.geometry = geo;
      }
    }
  };
}
