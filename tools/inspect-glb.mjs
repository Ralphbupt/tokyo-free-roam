// Prints triangle count, bounds and texture sizes of GLB files:  node tools/inspect-glb.mjs <file.glb> [more]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import draco3d from 'draco3dgltf';
import sharp from 'sharp';

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'meshopt.decoder': MeshoptDecoder,
  'draco3d.decoder': await draco3d.createDecoderModule(),
});
for (const file of process.argv.slice(2)) {
  const doc = await io.read(file);
  const root = doc.getRoot();
  let triangles = 0;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const mesh of root.listMeshes()) for (const prim of mesh.listPrimitives()) {
    const index = prim.getIndices(), position = prim.getAttribute('POSITION');
    triangles += (index ? index.getCount() : position.getCount()) / 3;
    const lo = position.getMin([]), hi = position.getMax([]);
    for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], lo[i]); max[i] = Math.max(max[i], hi[i]); }
  }
  console.log(file, '\n  triangles', Math.round(triangles), 'meshes', root.listMeshes().length, 'materials', root.listMaterials().length);
  console.log('  bounds', min.map((v) => v.toFixed(3)).join(' '), '..', max.map((v) => v.toFixed(3)).join(' '));
  for (const texture of root.listTextures()) {
    const meta = await sharp(texture.getImage()).metadata();
    console.log('  texture', texture.getName() || '-', texture.getMimeType(), `${meta.width}x${meta.height}`, Math.round(texture.getImage().byteLength / 1024) + ' KB');
  }
  for (const material of root.listMaterials()) {
    console.log('  material', material.getName() || '-', 'base', !!material.getBaseColorTexture(), 'normal', !!material.getNormalTexture(), 'metalRough', !!material.getMetallicRoughnessTexture(), 'metallic', material.getMetallicFactor(), 'rough', material.getRoughnessFactor());
  }
}
