// Vite plugin for the production build (npm run build -> dist/, a static site):
//  - tells the loading screen how big each district's files are (__CITY_BYTES__), for a real progress bar
//    (hosts compress JSON on the way, so the browser cannot learn the size from the response)
//  - stores the binary LOD2 files gzipped under their own names (hosts compress JSON on the fly but not
//    application/octet-stream; src/start-screen.js fetchBinary() unpacks them): marunouchi 13 MB -> 4 MB
//  - leaves out of dist/ what only Blender uses: the tree models (the browser draws trees from two atlases)
//  - writes each texture atlas also as lossless WebP (exact: the same pixels, transparent ones included), which
//    the built game loads instead (src/perf.js atlasUrl): 13 MB of PNG -> 8.6 MB
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

//  - the 1 km tiles between the districts (public/tiles/, src/tiles.js) ship as they are, their LOD2 gzipped
//    like the districts'; they are not in git: the deploy fetches them first (npm run data:pull)
const BLENDER_ONLY = [/^models\/trees\/.*\.glb$/, /^models\/trees\/manifest\.json$/];
const ATLASES = [/^models\/trees\/tree-(sprays|impostors)\.png$/, /^signs\/signs-[a-z]+\.png$/, /^street\/atlas\.png$/];

export function distPlugin() {
  let root = process.cwd(), outDir = 'dist';
  return {
    name: 'tokyo-dist',
    config(config) {
      const dir = join(config.root || root, 'public', 'cities'), bytes = {};
      if (existsSync(dir))
        for (const f of readdirSync(dir)) {
          const m = f.match(/^([a-z0-9-]+)\.(json|far\.json|street\.json|lod2\.bin)$/);
          if (m) (bytes[m[1]] ||= {})[m[2]] = statSync(join(dir, f)).size;
        }
      return { define: { __CITY_BYTES__: JSON.stringify(bytes) } };
    },
    configResolved(c) {
      root = c.root;
      outDir = c.build.outDir;
    },
    async closeBundle() {
      const out = join(root, outDir);
      if (!existsSync(out)) return;
      let dropped = 0;
      const atlases = [];
      const walk = (rel) => {
        for (const f of readdirSync(join(out, rel), { withFileTypes: true })) {
          const r = rel ? `${rel}/${f.name}` : f.name;
          if (f.isDirectory()) walk(r);
          else if (/^(cities|tiles)\/.*\.lod2\.bin$/.test(r)) {
            const raw = readFileSync(join(out, r));
            if (raw[0] !== 0x1f) writeFileSync(join(out, r), gzipSync(raw, { level: 9 }));
          } else if (ATLASES.some((re) => re.test(r))) {
            atlases.push(r);
          } else if (BLENDER_ONLY.some((re) => re.test(r))) {
            dropped += statSync(join(out, r)).size;
            rmSync(join(out, r));
          }
        }
      };
      walk('');
      if (dropped) console.log(`tokyo-dist: left out ${(dropped / 1e6).toFixed(1)} MB of Blender-only files`);
      if (atlases.length) {
        const { default: sharp } = await import('sharp');
        let before = 0, after = 0;
        for (const r of atlases) {
          const file = join(out, r);
          await sharp(file).webp({ lossless: true, exact: true, effort: 6 }).toFile(file.replace(/\.png$/, '.webp'));
          before += statSync(file).size;
          after += statSync(file.replace(/\.png$/, '.webp')).size;
        }
        console.log(`tokyo-dist: ${atlases.length} atlases as lossless WebP, ${(before / 1e6).toFixed(1)} MB -> ${(after / 1e6).toFixed(1)} MB`);
      }
    },
  };
}
