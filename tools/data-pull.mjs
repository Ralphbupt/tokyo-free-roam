// Downloads the 1 km tiles between the districts (docs/TILES.md) from the project's GitHub Release and unpacks
// them into public/tiles/v1, checking every file against index.json. The game runs without them (as before
// stage C); with them, flying between districts goes over the city in full detail.
//
//   npm run data:pull                 (skips the download when public/tiles/v1 already matches)
//   npm run data:pull -- --force
//
// Where from: https://github.com/<repo>/releases/download/tiles-v1/tiles-v1.tar.gz, <repo> being
// $TILES_REPO, else $GITHUB_REPOSITORY (set in GitHub Actions), else this project's. $TILES_URL overrides the
// whole address. Fails (exit 1) only when a download arrived and is wrong; with no release yet it says so and
// exits 0, so a build without tiles still goes on.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd(), DEST = join(ROOT, 'public/tiles/v1');
const TAG = 'tiles-v1', ASSET = 'tiles-v1.tar.gz';
const repo = process.env.TILES_REPO || process.env.GITHUB_REPOSITORY || 'Ralphbupt/tokyo-free-roam';
const url = process.env.TILES_URL || `https://github.com/${repo}/releases/download/${TAG}/${ASSET}`;
const force = process.argv.includes('--force');
const hash = (buf) => createHash('sha256').update(buf).digest('hex');

// every file index.json names, present and matching (bytes and the first 16 hex of its sha256)
function check(dir) {
  const p = join(dir, 'index.json');
  if (!existsSync(p)) return ['index.json missing'];
  const index = JSON.parse(readFileSync(p, 'utf8')), wrong = [];
  const files = [];
  for (const t of Object.values(index.tiles || {})) for (const f of Object.values(t.files || {})) files.push(f);
  for (const r of Object.values(index.regions || {})) if (r.transit) files.push(r.transit);
  for (const f of files) {
    const q = join(dir, f.file);
    if (!existsSync(q)) { wrong.push(`${f.file} missing`); continue; }
    const buf = readFileSync(q);
    if (buf.length !== f.bytes || hash(buf).slice(0, 16) !== f.hash) wrong.push(`${f.file} does not match index.json`);
  }
  if (!files.length) wrong.push('index.json lists no files');
  return wrong;
}

if (!force && existsSync(DEST) && !check(DEST).length) {
  console.log('public/tiles/v1 is already complete');
  process.exit(0);
}
console.log(`downloading ${url}`);
let res;
try {
  res = await fetch(url, { redirect: 'follow' });
} catch (err) {
  console.warn(`could not download the tiles (${err.message}); the game builds without them`);
  process.exit(0);
}
if (res.status === 404) {
  console.warn(`no tiles release at ${url}; the game builds without them`);
  process.exit(0);
}
if (!res.ok) {
  console.error(`download failed: HTTP ${res.status}`);
  process.exit(1);
}
const buf = Buffer.from(await res.arrayBuffer());
console.log(`${(buf.length / 1e6).toFixed(1)} MB, sha256 ${hash(buf)}`);
// a gzip, or a tar a server already unpacked on the way (Content-Encoding): anything else (an HTML page) is not it
const gz = buf[0] === 0x1f && buf[1] === 0x8b, tar = buf.length > 262 && buf.toString('latin1', 257, 262) === 'ustar';
if (!gz && !tar) {
  console.error(`${url} did not answer with the archive (${res.headers.get('content-type') || 'unknown type'})`);
  process.exit(1);
}
// unpacked beside the old copy, checked, then swapped in (a half-unpacked folder never replaces a good one)
const work = mkdtempSync(join(tmpdir(), 'tokyo-tiles-'));
try {
  const archive = join(work, ASSET);
  writeFileSync(archive, buf);
  const out = join(work, 'out');
  mkdirSync(out);
  // (only v1/ in it: anything else in the archive is not unpacked)
  try {
    execFileSync('tar', ['-xf', archive, '-C', out, 'v1'], { stdio: 'inherit' }); // (tar finds the gzip itself)
  } catch {
    console.error('could not unpack the archive');
    process.exit(1);
  }
  const wrong = check(join(out, 'v1'));
  if (wrong.length) {
    console.error(`the archive does not match its index.json:\n  ${wrong.slice(0, 10).join('\n  ')}`);
    process.exit(1);
  }
  mkdirSync(join(ROOT, 'public/tiles'), { recursive: true });
  if (existsSync(DEST)) rmSync(DEST, { recursive: true, force: true });
  renameSync(join(out, 'v1'), DEST);
  console.log('tiles in public/tiles/v1');
} finally {
  rmSync(work, { recursive: true, force: true });
}
