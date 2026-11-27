// Packs public/tiles/v1 (made by `npm run tiles:build`) into one archive for a GitHub Release, after checking
// every file against index.json. It uploads nothing: it prints the commands that would.
//
//   npm run tiles:pack            -> release/tiles-v1.tar.gz (+ .sha256)
//
// The game's deploy (.github/workflows/deploy.yml) and `npm run data:pull` download that asset from the
// release tagged tiles-v1 (tools/data-pull.mjs).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd(), DIR = join(ROOT, 'public/tiles/v1'), OUT = join(ROOT, 'release');
const TAG = 'tiles-v1', ASSET = 'tiles-v1.tar.gz';
const hash = (buf) => createHash('sha256').update(buf).digest('hex');

if (!existsSync(join(DIR, 'index.json'))) {
  console.error('public/tiles/v1/index.json is missing: run `npm run tiles:build` first');
  process.exit(1);
}
const index = JSON.parse(readFileSync(join(DIR, 'index.json'), 'utf8'));
// every file index.json names must be there and match it
const files = [];
for (const t of Object.values(index.tiles)) for (const f of Object.values(t.files)) files.push(f);
for (const r of Object.values(index.regions)) if (r.transit) files.push(r.transit);
let bad = 0;
for (const f of files) {
  const p = join(DIR, f.file);
  if (!existsSync(p)) { console.error(`missing ${f.file}`); bad++; continue; }
  const buf = readFileSync(p);
  if (buf.length !== f.bytes || hash(buf).slice(0, 16) !== f.hash) { console.error(`does not match index.json: ${f.file}`); bad++; }
}
if (bad) process.exit(1);
mkdirSync(OUT, { recursive: true });
const archive = join(OUT, ASSET);
// (no extended attributes, and on a Mac no ._ files)
execFileSync('tar', ['-czf', archive, '--no-xattrs', '-C', join(ROOT, 'public/tiles'), 'v1'], {
  stdio: 'inherit',
  env: { ...process.env, COPYFILE_DISABLE: '1' },
});
const sum = hash(readFileSync(archive));
writeFileSync(`${archive}.sha256`, `${sum}  ${ASSET}\n`);
const size = readFileSync(archive).length;
console.log(`${archive}: ${(size / 1e6).toFixed(1)} MB, ${files.length + 1} files, sha256 ${sum}`);
console.log(`
To publish it (not done by this script):
  gh release create ${TAG} release/${ASSET} release/${ASSET}.sha256 --title "Tiles v1" --notes "1 km tiles between the districts (docs/TILES.md). Built ${new Date().toISOString().slice(0, 10)}."
To replace the asset of an existing release:
  gh release upload ${TAG} release/${ASSET} release/${ASSET}.sha256 --clobber`);
