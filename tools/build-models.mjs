// Turns the raw generated models (cars and trees) into small game-ready ones.
// Usage: node tools/build-models.mjs [kinds: cars landmarks trees; default all, and people]
// A model whose output is newer than its raw file is left as it is (REBUILD=1 to redo everything).
//
// For each public/models/<kind>/raw/<name>.glb it merges the meshes, reduces the triangle count,
// keeps only the colour texture (shrunk) and writes public/models/<kind>/<name>.glb, plus a
// manifest.json telling the game which models exist. Anything without a model keeps its built-in
// stand-in shape.

import { readdir, writeFile, stat } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, flatten, join, weld, simplify, prune, textureCompress, compactPrimitive } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import draco3d from 'draco3dgltf';
import sharp from 'sharp';

const KINDS = {
  cars: {
    texture: 1024,
    // target triangle counts
    names: {
      sedan: 3500, suv: 3500, taxi: 3500, van: 3500, truck: 4500, bus: 4500,
      pickup: 3500, police: 3800, ambulance: 4200, firetruck: 5000, schoolbus: 4500,
    },
  },
  // The near model keeps plenty of detail and a 2K texture shared with the far model.
  landmarks: {
    texture: 2048,
    errors: [0.0008, 0.002, 0.005, 0.012],
    farTarget: 3500,
    farTargets: {
      chrysler: 7000, empirestate: 7000, grandcentral: 18000, stpatricks: 16500,
      vessel: 8000, flatiron: 5000, intrepid: 6000, library: 6000, plaza: 8500,
      carnegie: 6000, helmsley: 6500, lipstick: 8500, nylife: 8500, via57: 6500,
      citigroup: 5500, onevanderbilt: 5500,
    },
    names: {
      chrysler: 70000, grandcentral: 60000, stpatricks: 70000, library: 60000, flatiron: 50000, vessel: 70000, intrepid: 60000,
      // the towers of the skyline
      empirestate: 60000, onevanderbilt: 45000, rockefeller30: 45000, bankofamerica: 40000, metlife: 40000, citigroup: 36000,
      nytimes: 40000, hudsonyards30: 36000, park432: 36000, centralparktower: 36000, steinway111: 40000, one57: 36000,
      moma53: 36000, jpmorgan270: 40000, hearst: 40000, helmsley: 45000, metlifetower: 45000, nylife: 45000,
      deutschebank: 40000, trump: 36000, chanin: 40000, gebuilding: 45000, waldorf: 45000, lipstick: 30000,
      madison550: 36000, worldwide: 36000, cityspire: 36000, via57: 30000, hudsonyards15: 30000, spiral: 40000,
      shed: 36000, onetimessquare: 30000, msg: 30000, unsecretariat: 24000, plaza: 50000, carnegie: 45000,
      metopera: 36000, grace: 30000,
    },
    // texture size where it differs from the kind's: the towers are many, and seen from further off
    textures: { empirestate: 2048, onevanderbilt: 2048, rockefeller30: 2048, helmsley: 2048, metlifetower: 2048, plaza: 2048 },
    texture2: 1024,
    // generated textures can be more vivid than the building: [saturation, brightness] to bring them into line
    tone: { chanin: [0.5, 0.95], jpmorgan270: [0.45, 0.85], gebuilding: [0.72, 0.95], one57: [0.7, 0.95], onevanderbilt: [0.7, 1.0], moma53: [0.75, 1.0] },
  },
  // Trees arrive as ~2 million triangles of individual leaves. Ordinary simplification cannot merge
  // separate leaves, so they use the "sloppy" simplifier, which clusters nearby geometry into a solid crown.
  trees: { texture: 1024, sloppy: true, names: { plane: 5200, locust: 5200, oak: 5200, ginkgo: 5200, elm: 5200 } },
};
// Which way a raw car's nose points along its long axis. glTF's convention is +z and the game wants
// -z, so cars are turned around unless listed here as already facing -z.
const FACES_MINUS_Z = new Set([]);

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.decoder': await draco3d.createDecoderModule(),
  'meshopt.decoder': MeshoptDecoder,
  'meshopt.encoder': MeshoptEncoder,
});
await MeshoptSimplifier.ready;

const triangles = (doc) => {
  let n = 0;
  for (const mesh of doc.getRoot().listMeshes())
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      n += (idx ? idx.getCount() : prim.getAttribute('POSITION').getCount()) / 3;
    }
  return Math.round(n);
};

// Keep a referenced vertex at each extreme so the far mesh fits the very same plot.
function extrema(positions, indices) {
  const min = [indices[0], indices[0], indices[0]], max = min.slice();
  for (const i of indices) {
    for (let axis = 0; axis < 3; axis++) {
      if (positions[3 * i + axis] < positions[3 * min[axis] + axis]) min[axis] = i;
      if (positions[3 * i + axis] > positions[3 * max[axis] + axis]) max[axis] = i;
    }
  }
  return [...min, ...max];
}

function protectLandmarkSeams(position, uv, locks) {
  // Allow collapses across normal seams, but keep UV chart boundaries so a face cannot
  // interpolate between unrelated parts of the atlas.
  const remap = MeshoptSimplifier.generatePositionRemap(position, 3);
  const seams = new Uint8Array(locks.length);
  for (let i = 0; i < locks.length; i++) {
    const j = remap[i];
    if (Math.hypot(uv[2 * i] - uv[2 * j], uv[2 * i + 1] - uv[2 * j + 1]) > 0.007) seams[j] = 2;
  }
  for (let i = 0; i < locks.length; i++) locks[i] |= seams[remap[i]];
}

async function buildFarLandmark(nearPath, farPath, target) {
  // Start from the finished near model to inherit its coordinates, UVs and mesh layout exactly.
  const doc = await io.read(nearPath);
  const root = doc.getRoot();
  const before = triangles(doc);
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const positionAccessor = prim.getAttribute('POSITION');
      const normalAccessor = prim.getAttribute('NORMAL');
      const uvAccessor = prim.getAttribute('TEXCOORD_0');
      const position = new Float32Array(positionAccessor.getArray());
      const vertexCount = position.length / 3;
      const indices = prim.getIndices()
        ? new Uint32Array(prim.getIndices().getArray())
        : Uint32Array.from({ length: vertexCount }, (_, i) => i);
      const normals = normalAccessor && new Float32Array(vertexCount * 3);
      const uv = uvAccessor && new Float32Array(vertexCount * 2);
      const uvMin = uvAccessor?.getMinNormalized([]);
      const uvMax = uvAccessor?.getMaxNormalized([]);
      const attributes = new Float32Array(vertexCount * 5);
      const n = [], t = [];
      for (let i = 0; i < vertexCount; i++) {
        if (normalAccessor) attributes.set(normalAccessor.getElement(i, n), 5 * i);
        if (uvAccessor) {
          uvAccessor.getElement(i, t);
          uv.set(t, 2 * i);
          attributes.set(t, 5 * i + 3);
        }
      }
      const extremes = extrema(position, indices);
      const bounds = extremes.map((i, k) => position[3 * i + k % 3]);
      const locks = new Uint8Array(vertexCount);
      // Keep the faces at the extrema intact as well, so their vertices remain referenced.
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i], b = indices[i + 1], c = indices[i + 2];
        if (extremes.includes(a) || extremes.includes(b) || extremes.includes(c)) {
          locks[a] = locks[b] = locks[c] = 1;
        }
      }
      if (uv) protectLandmarkSeams(position, uv, locks);
      const wanted = Math.max(3, Math.round(target * indices.length / (3 * before)) * 3);
      // Refit positions and UVs after collapses to keep features such as window rows straight.
      // A fragmented atlas can stop simplification before the target.
      const [count] = MeshoptSimplifier.simplifyWithUpdate(
        indices, position, 3, attributes, 5, [0.16, 0.16, 0.16, 3, 3],
        locks, wanted, 0.016, ['Permissive'],
      );
      const reduced = indices.subarray(0, count);
      for (let i = 0; i < vertexCount; i++) {
        // The refit may overshoot the original extents even with the extreme faces locked.
        for (let axis = 0; axis < 3; axis++) {
          const j = 3 * i + axis;
          position[j] = Math.max(bounds[axis], Math.min(bounds[axis + 3], position[j]));
        }
        if (normals) {
          const x = attributes[5 * i], y = attributes[5 * i + 1], z = attributes[5 * i + 2];
          const length = Math.hypot(x, y, z) || 1;
          normals[3 * i] = x / length;
          normals[3 * i + 1] = y / length;
          normals[3 * i + 2] = z / length;
        }
        if (uv) {
          // Keep the refit inside the original UV range so atlas edges cannot wrap.
          uv[2 * i] = Math.max(uvMin[0], Math.min(uvMax[0], attributes[5 * i + 3]));
          uv[2 * i + 1] = Math.max(uvMin[1], Math.min(uvMax[1], attributes[5 * i + 4]));
        }
      }
      const farExtremes = extrema(position, reduced);
      if (farExtremes.some((i, k) => bounds[k] !== position[3 * i + k % 3])) {
        throw new Error(`${farPath}: simplification changed the model bounds`);
      }
      prim.setAttribute('POSITION', positionAccessor.clone().setArray(position).setNormalized(false));
      if (normals) prim.setAttribute('NORMAL', normalAccessor.clone().setArray(normals).setNormalized(false));
      if (uv) prim.setAttribute('TEXCOORD_0', uvAccessor.clone().setArray(uv).setNormalized(false));
      prim.setMaterial(null).setIndices(doc.createAccessor().setType('SCALAR').setArray(reduced));
      compactPrimitive(prim);
    }
  }
  await doc.transform(prune({ keepAttributes: true }));
  await io.write(farPath, doc);
  console.log(`${farPath}: ${before.toLocaleString()} → ${triangles(doc).toLocaleString()} triangles`);
}

const only = process.argv.slice(2);
const FIRST_LANDMARKS = new Set(['chrysler', 'grandcentral', 'stpatricks', 'library', 'flatiron', 'vessel', 'intrepid']);
for (const [kind, cfg] of Object.entries(KINDS)) {
  if (only.length && !only.includes(kind)) continue;
  const raw = `public/models/${kind}/raw`, out = `public/models/${kind}`;
  let files = [];
  try {
    files = (await readdir(raw)).filter((f) => f.endsWith('.glb')).sort();
  } catch {}
  const manifest = {};
  for (const file of files) {
    const name = file.replace(/\.glb$/, '');
    const target = cfg.names[name];
    if (!target) {
      console.log(`${kind}/${file}: not a known name, skipped`);
      continue;
    }
    const far = kind === 'landmarks' ? `${name}.far.glb` : null;
    const farMade = far && await stat(`${out}/${far}`).catch(() => null);
    const farTarget = far && (cfg.farTargets[name] || cfg.farTarget);
    const entry = kind === 'cars' ? { file, flip: !FACES_MINUS_Z.has(name) } : far ? { file, far } : { file };
    // A missing or stale far file needs only the finished near model.
    const made = await stat(`${out}/${file}`).catch(() => null), source = await stat(`${raw}/${file}`);
    if (made && made.mtimeMs > source.mtimeMs && process.env.REBUILD !== '1') {
      if (far && (!farMade || farMade.mtimeMs < made.mtimeMs)) {
        await buildFarLandmark(`${out}/${file}`, `${out}/${far}`, farTarget);
      }
      manifest[name] = entry;
      continue;
    }
    const doc = await io.read(`${raw}/${file}`);
    const before = triangles(doc);
    const side = kind === 'landmarks' && !FIRST_LANDMARKS.has(name) ? cfg.textures[name] || cfg.texture2 : cfg.texture;

    // plain, uncompressed output so the game needs no decoders
    for (const ext of doc.getRoot().listExtensionsUsed())
      if (/draco|meshopt/i.test(ext.extensionName)) ext.dispose();
    // only the colour map matters at these distances
    for (const mat of doc.getRoot().listMaterials())
      mat.setNormalTexture(null).setOcclusionTexture(null).setMetallicRoughnessTexture(null).setEmissiveTexture(null);

    await doc.transform(dedup(), flatten(), join(), weld());
    if (cfg.sloppy) {
      const prims = doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
      const total = prims.reduce((n, p) => n + p.getIndices().getCount(), 0);
      for (const prim of prims) {
        const idx = prim.getIndices();
        const want = Math.max(300, Math.round((target * idx.getCount()) / total) * 3);
        const [out] = MeshoptSimplifier.simplifySloppy(new Uint32Array(idx.getArray()), new Float32Array(prim.getAttribute("POSITION").getArray()), 3, null, want, 1);
        prim.setIndices(doc.createAccessor().setType("SCALAR").setArray(out));
        compactPrimitive(prim);
      }
    }
    // simplify in a few passes, allowing more error each time, until the target is reached
    for (const error of cfg.sloppy ? [] : cfg.errors || [0.004, 0.012, 0.03, 0.07]) {
      const now = triangles(doc);
      if (now <= target * 1.15) break;
      await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: target / now, error }));
    }
    if (!cfg.sloppy && triangles(doc) > target * 2.2) {
      const prims = doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
      const total = prims.reduce((n, p) => n + p.getIndices().getCount(), 0);
      for (const prim of prims) {
        const idx = prim.getIndices();
        const want = Math.max(300, Math.round((target * 1.5 * idx.getCount()) / total) * 3);
        const [out] = MeshoptSimplifier.simplifySloppy(new Uint32Array(idx.getArray()), new Float32Array(prim.getAttribute("POSITION").getArray()), 3, null, want, 1);
        prim.setIndices(doc.createAccessor().setType("SCALAR").setArray(out));
        compactPrimitive(prim);
      }
    }
    await doc.transform(prune(), textureCompress({ encoder: sharp, targetFormat: 'jpeg', resize: [side, side], quality: 86 }));
    const tone = cfg.tone && cfg.tone[name];
    if (tone) {
      for (const tex of doc.getRoot().listTextures()) {
        tex.setImage(await sharp(Buffer.from(tex.getImage())).modulate({ saturation: tone[0], brightness: tone[1] }).jpeg({ quality: 88 }).toBuffer());
      }
    }

    await io.write(`${out}/${file}`, doc);
    if (far) await buildFarLandmark(`${out}/${file}`, `${out}/${far}`, farTarget);
    const size = (await stat(`${out}/${file}`)).size, rawSize = (await stat(`${raw}/${file}`)).size;
    manifest[name] = entry;
    console.log(
      `${kind}/${name}: ${before.toLocaleString()} → ${triangles(doc).toLocaleString()} triangles, ` +
        `${(rawSize / 1e6).toFixed(1)} MB → ${(size / 1e3).toFixed(0)} kB`
    );
  }
  if (files.length) await writeFile(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
  console.log(`${kind} manifest: ${Object.keys(manifest).join(', ') || '(none)'}`);
}

// ---------------------------------------------------------------- people
// Rigged, animated characters: public/models/people/raw/<name>-<clip>.glb (one animation per file) or
// <name>.glb (several animations in one file). Files ending in -static are ignored. Skinning and
// animation are kept; only the triangle count and the texture are reduced. The manifest tells the game
// which file holds the mesh ("base") and which file holds each clip.
{
  const raw = 'public/models/people/raw', out = 'public/models/people';
  const ORDER = ['player', 'suit', 'coat', 'hoodie', 'worker', 'elder', 'jogger'];
  const CLIPS = ['idle', 'walk', 'run', 'jump'];
  let files = [];
  try {
    files = (await readdir(raw)).filter((f) => f.endsWith('.glb') && !f.endsWith('-static.glb')).sort();
  } catch {}
  const found = {};
  for (const file of files) {
    const stem = file.replace(/\.glb$/, '');
    const cut = stem.lastIndexOf('-');
    const clip = cut > 0 && CLIPS.includes(stem.slice(cut + 1)) ? stem.slice(cut + 1) : null;
    const name = clip ? stem.slice(0, cut) : stem;
    const target = name === 'player' ? 7000 : 3500;

    const doc = await io.read(`${raw}/${file}`);
    const before = triangles(doc);
    const skins = doc.getRoot().listSkins().length;
    const animations = doc.getRoot().listAnimations().map((a) => a.getName());
    for (const ext of doc.getRoot().listExtensionsUsed())
      if (/draco|meshopt/i.test(ext.extensionName)) ext.dispose();
    for (const mat of doc.getRoot().listMaterials())
      mat.setNormalTexture(null).setOcclusionTexture(null).setMetallicRoughnessTexture(null).setEmissiveTexture(null);
    // no flatten() or join() here: they would bake the skeleton away
    await doc.transform(dedup(), weld());
    for (const error of [0.002, 0.006, 0.015, 0.035]) {
      const now = triangles(doc);
      if (now <= target * 1.15) break;
      await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: target / now, error }));
    }
    const px = name === 'player' ? 1024 : 512;
    await doc.transform(prune(), textureCompress({ encoder: sharp, targetFormat: 'jpeg', resize: [px, px], quality: 86 }));
    await io.write(`${out}/${file}`, doc);
    const size = (await stat(`${out}/${file}`)).size, rawSize = (await stat(`${raw}/${file}`)).size;
    console.log(
      `people/${stem}: ${before.toLocaleString()} → ${triangles(doc).toLocaleString()} triangles, ` +
        `${(rawSize / 1e6).toFixed(1)} MB → ${(size / 1e3).toFixed(0)} kB, ${skins} skin, animations: ${animations.join(', ') || 'none'}`
    );
    if (!skins || !animations.length) continue; // nothing the game can animate
    const entry = (found[name] ||= { base: null, clips: {} });
    if (clip) {
      entry.clips[clip] = file;
      if (clip === 'walk' || !entry.base) entry.base = file;
    } else {
      // several animations in one file: the game picks each out by name
      entry.base = file;
      for (const c of CLIPS) if (animations.some((a) => a.toLowerCase().includes(c))) entry.clips[c] = file;
      if (!Object.keys(entry.clips).length) entry.clips.walk = file;
    }
  }
  const manifest = {};
  for (const name of [...ORDER, ...Object.keys(found).filter((n) => !ORDER.includes(n))]) if (found[name]?.base) manifest[name] = found[name];
  if (files.length) await writeFile(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
  console.log(`people manifest: ${Object.entries(manifest).map(([n, e]) => `${n} (${Object.keys(e.clips).join('/')})`).join(', ') || '(none)'}`);
}
