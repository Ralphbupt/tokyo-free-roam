// Width of a landmark model at each height, in metres as placed in the city:
//   node tools/profile-glb.mjs <landmark id> [slices=40]
// Shows whether the fit to the map footprint has stretched the model (width along its two axes).
import { readFile } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import draco3d from 'draco3dgltf';

const id = process.argv[2], slices = Number(process.argv[3] || 40);
const scene = JSON.parse(await readFile('export/scene.json', 'utf8'));
const lm = scene.landmarks.find((l) => l.id === id);
const m = lm.matrix;
const sx = Math.hypot(m[0], m[1], m[2]), sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10]);
console.log(id, 'height', lm.height, 'scale x', sx.toFixed(1), 'y', sy.toFixed(1), 'z', sz.toFixed(1),
  'turn', (Math.atan2(-m[2], m[0]) * 180 / Math.PI).toFixed(1), 'deg', 'at', m[12].toFixed(1), m[13].toFixed(1), m[14].toFixed(1));
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'meshopt.decoder': MeshoptDecoder, 'draco3d.decoder': await draco3d.createDecoderModule(),
});
const doc = await io.read(`public/models/landmarks/${id}.glb`);
const rows = Array.from({ length: slices }, () => [Infinity, -Infinity, Infinity, -Infinity]);
let top = 0;
const prims = doc.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives());
for (const prim of prims) top = Math.max(top, prim.getAttribute('POSITION').getMax([])[1]);
for (const prim of prims) {
  const p = prim.getAttribute('POSITION'), v = [0, 0, 0];
  for (let i = 0; i < p.getCount(); i++) {
    p.getElement(i, v);
    const row = rows[Math.min(slices - 1, Math.floor(v[1] / top * slices))];
    row[0] = Math.min(row[0], v[0]); row[1] = Math.max(row[1], v[0]); row[2] = Math.min(row[2], v[2]); row[3] = Math.max(row[3], v[2]);
  }
}
rows.forEach((r, i) => console.log(`${((i + 0.5) / slices * top * sy).toFixed(0).padStart(4)} m   x ${((r[1] - r[0]) * sx).toFixed(1).padStart(6)} m   z ${((r[3] - r[2]) * sz).toFixed(1).padStart(6)} m   centre ${((r[1] + r[0]) / 2 * sx).toFixed(1).padStart(5)} ${((r[3] + r[2]) / 2 * sz).toFixed(1).padStart(5)} m`));
