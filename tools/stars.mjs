// The naked-eye stars for the sky (src/stars.js), from the Yale Bright Star Catalogue, 5th revised edition
// (Hoffleit & Warren 1991, NASA ADC catalogue V/50; no copyright, see ASSETS.md).
//
//   mkdir -p data/raw/bsc5 && curl -o data/raw/bsc5/bsc5.dat.gz http://tdc-www.harvard.edu/catalogs/bsc5.dat.gz
//   npm run stars       (= node tools/stars.mjs data/raw/bsc5/bsc5.dat.gz [--mag 5.0] [--out public/stars.bin])
//
// The file is the CDS / NASA ADC catalogue V/50 "catalog" (9,110 lines of 197 characters), as the Smithsonian
// Telescope Data Center serves it (http only; sha256 0471ced07fc241e625613baa689b2fa5f4b59fd733f731003e57d2d436036cdb
// for the copy used on 2026-11-28, which gives 1,630 stars to V 5.0).
//
// The catalogue is read as plain fixed-width text (its ReadMe, "Byte-by-byte Description of file: catalog")
// and nothing in it is run. Each star is moved by its proper motion to EPOCH (positions stay on the J2000
// equator; src/astro.js precesses them to the date).
//
// public/stars.bin, little-endian: 'STAR', uint32 count, then 8 bytes a star, brightest first:
//   int16 x, y, z   the direction, J2000 equatorial (x to RA 0h, y to RA 6h, z to the north pole) x 32767
//   uint8 mag       (V + 2) x 40          (V from -2 to 4.375 in steps of 0.025)
//   int8  bv        B-V x 60, clamped     (B-V unknown: 0.6, a sun-like white)
import { readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { mag: { type: 'string', default: '5.0' }, out: { type: 'string', default: 'public/stars.bin' } } });
if (positionals.length !== 1) {
  console.error('Usage: node tools/stars.mjs <bsc5.dat.gz | catalog> [--mag 5.0] [--out public/stars.bin]');
  process.exit(1);
}
const EPOCH = 2026.0, LIMIT = Number(values.mag);
let raw = await readFile(positionals[0]);
if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw, { maxOutputLength: 8e6 });
const text = raw.toString('latin1');
if (text.length > 4e6) throw new Error('that is not the Bright Star Catalogue (too big)');

// bytes are 1-based in the ReadMe
const field = (line, a, b) => line.slice(a - 1, b).trim();
const num = (line, a, b) => {
  const s = field(line, a, b);
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  return Number(s);
};
const R = Math.PI / 180;
const stars = [];
let lines = 0, skipped = 0;
for (const line of text.split(/\r?\n/)) {
  if (line.length < 110) continue;
  lines++;
  const hr = num(line, 1, 4), rh = num(line, 76, 77), rm = num(line, 78, 79), rs = num(line, 80, 83);
  const sign = field(line, 84, 84), dd = num(line, 85, 86), dm = num(line, 87, 88), ds = num(line, 89, 90);
  const V = num(line, 103, 107), bv = num(line, 110, 114);
  if ([hr, rh, rm, rs, dd, dm, ds, V].some((v) => v === null) || (sign !== '+' && sign !== '-')) {
    skipped++;
    continue;
  }
  if (V > LIMIT) continue;
  let ra = (rh + rm / 60 + rs / 3600) * 15, dec = (sign === '-' ? -1 : 1) * (dd + dm / 60 + ds / 3600);
  if (ra < 0 || ra >= 360 || Math.abs(dec) > 90) throw new Error(`HR ${hr}: a position out of range`);
  // proper motion (arcsec a year: pmRA along the great circle, as in the catalogue) to EPOCH
  const pmRA = num(line, 149, 154) || 0, pmDE = num(line, 155, 160) || 0, years = EPOCH - 2000;
  dec += (pmDE * years) / 3600;
  ra += (pmRA * years) / 3600 / Math.max(Math.cos(dec * R), 1e-6);
  stars.push({ hr, name: field(line, 5, 14), ra, dec, V, bv: bv ?? 0.6 });
}
if (lines < 9000 || stars.length < 100) throw new Error(`only ${lines} catalogue lines, ${stars.length} stars: not the BSC5?`);
stars.sort((a, b) => a.V - b.V);

const out = Buffer.alloc(8 + stars.length * 8);
out.write('STAR', 0, 'latin1');
out.writeUInt32LE(stars.length, 4);
stars.forEach((s, i) => {
  const o = 8 + i * 8, cd = Math.cos(s.dec * R);
  out.writeInt16LE(Math.round(cd * Math.cos(s.ra * R) * 32767), o);
  out.writeInt16LE(Math.round(cd * Math.sin(s.ra * R) * 32767), o + 2);
  out.writeInt16LE(Math.round(Math.sin(s.dec * R) * 32767), o + 4);
  out.writeUInt8(Math.max(0, Math.min(255, Math.round((s.V + 2) * 40))), o + 6);
  out.writeInt8(Math.max(-127, Math.min(127, Math.round(s.bv * 60))), o + 7);
});
await writeFile(values.out, out);
console.log(`${values.out}: ${stars.length} stars to V ${LIMIT} (of ${lines} catalogue lines; ${skipped} without a position), ${out.length} bytes`);
console.log('brightest:', stars.slice(0, 6).map((s) => `HR ${s.hr} ${s.name} V ${s.V}`).join(', '));
