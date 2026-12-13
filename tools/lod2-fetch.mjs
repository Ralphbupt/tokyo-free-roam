// Downloads only the PLATEAU LOD2 building files a district needs, straight out of the ward's CityGML zip
// on the PLATEAU CMS, without fetching the whole archive: the zip's central directory is read with HTTP
// range requests, and only the entries udx/bldg/<mesh>_bldg_*.gml for the 1 km mesh squares that cover the
// district (tools/area.mjs) are fetched and inflated (no texture folders).
//
// Usage: AREA=shinjuku node tools/lod2-fetch.mjs [--list]     (or REGION=aoyama: every ward the region's box reaches)
// Output: data/raw/lod2/<ward code>/<mesh>_bldg_6697_op.gml
// 出典：国土交通省 Project PLATEAU (G空間情報センター, dataset plateau-<code>-<ward>-2023)

import { createWriteStream, existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import { createInflateRaw } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AREA } from './area.mjs';
import { meshesIn, WARDS, AREA_WARDS } from './lod2-sources.mjs';

const LIST = process.argv.includes('--list');

async function range(url, start, end) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
      if (res.status !== 206) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (attempt >= 4) throw e;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
}

async function centralDirectory(url) {
  const head = await fetch(url, { method: 'HEAD' });
  const size = +head.headers.get('content-length');
  const tail = await range(url, Math.max(0, size - 65536 - 22), size - 1);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('no end of central directory');
  let cdSize = tail.readUInt32LE(eocd + 12), cdOff = tail.readUInt32LE(eocd + 16), count = tail.readUInt16LE(eocd + 10);
  if (cdOff === 0xffffffff || count === 0xffff) {
    // zip64: the locator sits just before the EOCD record
    const loc = eocd - 20;
    if (tail.readUInt32LE(loc) !== 0x07064b50) throw new Error('zip64 locator missing');
    const z64off = Number(tail.readBigUInt64LE(loc + 8));
    const z = await range(url, z64off, z64off + 56 - 1);
    count = Number(z.readBigUInt64LE(32));
    cdSize = Number(z.readBigUInt64LE(40));
    cdOff = Number(z.readBigUInt64LE(48));
  }
  const cd = await range(url, cdOff, cdOff + cdSize - 1);
  const entries = [];
  for (let p = 0; p < cd.length && entries.length < count; ) {
    if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory');
    const method = cd.readUInt16LE(p + 10);
    let csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24);
    const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
    let off = cd.readUInt32LE(p + 42);
    const name = cd.toString('utf8', p + 46, p + 46 + nlen);
    // zip64 extra field: the 64-bit values that overflowed, in order
    let x = p + 46 + nlen;
    const xend = x + xlen;
    while (x < xend) {
      const id = cd.readUInt16LE(x), len = cd.readUInt16LE(x + 2);
      if (id === 1) {
        let q = x + 4;
        if (usize === 0xffffffff) { usize = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (off === 0xffffffff) { off = Number(cd.readBigUInt64LE(q)); q += 8; }
      }
      x += 4 + len;
    }
    entries.push({ name, method, csize, usize, off });
    p = xend + clen;
  }
  return { size, entries };
}

async function extract(url, e, dest) {
  const lh = await range(url, e.off, e.off + 29);
  const dataStart = e.off + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  const res = await fetch(url, { headers: { Range: `bytes=${dataStart}-${dataStart + e.csize - 1}` } });
  if (res.status !== 206) throw new Error(`HTTP ${res.status}`);
  const tmp = dest + '.part';
  const body = Readable.fromWeb(res.body);
  if (e.method === 8) await pipeline(body, createInflateRaw(), createWriteStream(tmp));
  else await pipeline(body, createWriteStream(tmp));
  if (statSync(tmp).size !== e.usize) throw new Error(`${e.name}: size ${statSync(tmp).size} != ${e.usize}`);
  await rename(tmp, dest);
}

const meshes = new Set(meshesIn(AREA.bbox));
console.log(`${AREA.key}: mesh squares ${[...meshes].join(' ')}`);
let total = 0;
// a REGION (tools/world.mjs): every ward whose PLATEAU footprints reach into its box, as tools/lod2.mjs picks them
const { south, west, north, east } = AREA.bbox;
const wardsHere = AREA.region
  ? Object.entries(JSON.parse(readFileSync('data/plateau-index.json', 'utf8')))
      .filter(([code, b]) => WARDS[code] && b.north > south && b.south < north && b.east > west && b.west < east).map(([code]) => +code)
  : AREA_WARDS[AREA.key];
for (const code of wardsHere) {
  const w = WARDS[code];
  if (!w.url) {
    console.log(`  ${code} ${w.name}: local (${w.dir})`);
    continue;
  }
  const { size, entries } = await centralDirectory(w.url);
  const want = entries.filter((e) => {
    const m = e.name.match(/udx\/bldg\/(\d{8})_bldg_[^/]*\.gml$/);
    return m && meshes.has(m[1]);
  });
  const sum = want.reduce((s, e) => s + e.usize, 0), csum = want.reduce((s, e) => s + e.csize, 0);
  console.log(`  ${code} ${w.name}: zip ${(size / 1e9).toFixed(2)} GB, ${entries.length} entries; want ${want.length} bldg files, ${(csum / 1e6).toFixed(0)} MB compressed, ${(sum / 1e6).toFixed(0)} MB unpacked`);
  if (LIST) {
    for (const e of want) console.log(`    ${e.name} ${(e.csize / 1e6).toFixed(1)} -> ${(e.usize / 1e6).toFixed(1)} MB`);
    continue;
  }
  const dir = `data/raw/lod2/${code}`;
  await mkdir(dir, { recursive: true });
  for (const e of want) {
    const dest = `${dir}/${e.name.split('/').pop()}`;
    if (existsSync(dest) && statSync(dest).size === e.usize) continue;
    const t0 = Date.now();
    await extract(w.url, e, dest);
    total += e.usize;
    console.log(`    ${dest} ${(e.usize / 1e6).toFixed(1)} MB in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
}
console.log(`fetched ${(total / 1e6).toFixed(0)} MB`);
