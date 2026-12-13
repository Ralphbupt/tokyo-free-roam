#!/usr/bin/env node
/**
 * PLATEAU bulk fetcher — **only the building models, straight out of the remote zip.**
 *
 * The goal this exists for: 「我肯定是需要全真实的。全真实的东京」(user, 2026-07-30). The
 * far field is currently ~80k *invented* blocks (see `far-fill.js`); replacing them with real
 * footprints needs PLATEAU for all of Tokyo-to, not just Shibuya ward.
 *
 * **PLATEAU covers 100% of Tokyo-to** — 23 wards + 26 Tama cities + 4 west-Tama towns +
 * the islands, all with a FY2025 release (surveyed 2026-07-30, `--list`). So this is a
 * data-plumbing problem, not a data-availability one.
 *
 * **Why it reads the zips over HTTP Range instead of downloading them.** A city zip carries
 * eleven feature themes; Shibuya's is 4.5 GB extracted, of which `udx/bldg` is 1.7 GB (38%)
 * and the rest — dem 839 MB, luse 893 MB, fld 557 MB, veg, frn, tran, urf — is of no use to
 * this renderer. Both PLATEAU asset hosts (`assets.cms.plateau.reearth.io`, the `gic-plateau`
 * S3 bucket) answer `Accept-Ranges: bytes`, so we read the zip's central directory from the
 * tail, then fetch only the `udx/bldg/*.gml` byte ranges. Whole-of-Tokyo drops from tens of
 * GB to the fraction that is actually buildings.
 *
 * Zip64 is mandatory here, not optional: the 23-ward archive is 4.49 GB, past the 4 GB
 * where the classic 32-bit offsets stop working.
 *
 * Usage:
 *   node tools/fetch-plateau.mjs --list                 # survey every Tokyo dataset + zip size
 *   node tools/fetch-plateau.mjs --get 13209            # one municipality (Machida)
 *   node tools/fetch-plateau.mjs --get 23ku             # the 23 wards (one combined archive)
 *   node tools/fetch-plateau.mjs --get tama             # the 26 Tama cities + 4 towns
 *   node tools/fetch-plateau.mjs --get all              # everything on the mainland
 *
 *   node tools/fetch-plateau.mjs --get far              # what tools/far-city.mjs reads (FAR below)
 *   node tools/fetch-plateau.mjs --codes far            # just print a list's codes (for fetch-convert-purge.sh)
 *
 * Output: `data/raw/plateau-gml/<code>/*.gml` (gitignored), ready for `convert-citygml.mjs`. Anything
 * past one municipality should go through `tools/fetch-convert-purge.sh`, which deletes the raw GML as
 * soon as its .bin exists (the 23 wards are ~42 GB of GML for ~140 MB of .bin).
 *
 * Copied in 2026-12 from the deleted ~/tokyo-nights project (tools/fetch-plateau.mjs, MIT, same
 * author). Changed: the output and index paths, and the FAR list.
 * 出典：国土交通省 Project PLATEAU
 */
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'

// The CKAN survey (`--list`). Not data/plateau-index.json, which is tools/plateau.mjs's index of the .bin files.
const CACHE = 'data/raw/plateau-ckan.json'
const OUTDIR = 'data/raw/plateau-gml'
const CKAN = 'https://www.geospatial.jp/ckan/api/3/action'

// The mainland municipalities, in the order a flight out of Shibuya meets them. The
// islands (13361+) are real PLATEAU data too but 100-1000 km south — they belong to a
// different scene, not to a Tokyo skyline.
const WARDS = Array.from({ length: 23 }, (_, i) => String(13101 + i))
const TAMA = [
  '13201', '13202', '13203', '13204', '13205', '13206', '13207', '13208', '13209', '13210',
  '13211', '13212', '13213', '13214', '13215', '13218', '13219', '13220', '13221', '13222',
  '13223', '13224', '13225', '13227', '13228', '13229', '13303', '13305', '13307', '13308',
]

// **Tokyo-to is a political boundary, and the city does not stop at it.** The tiled
// set runs to +17.3 km south and -20.6 km north of Shibuya, and both of those are
// hard cuts through continuous built-up ground: Kawasaki starts where Ota ends, and
// Kawaguchi starts across the Arakawa from Kita. From `?view=bay` and `?view=edge`
// the cut is the edge of the world.
//
// `border` is the ring that closes those two edges, chosen by adjacency to the
// existing coverage rather than by prefecture:
//   - south:  Kawasaki (whole Tama-gawa frontage, 0-12 km deep)
//   - north:  the Saitama municipalities that touch the Tokyo line
// `yokohama` is a second step, not part of it — 25-35 km south, its own skyline
// (Minato Mirai), and 2.78 GB on its own.
//
// **The east edge cannot be closed**: Ichikawa, Funabashi and Urayasu sit right
// across the Edogawa and **have no PLATEAU dataset at all** (surveyed 2026-08-01 —
// Chiba has only Chiba-shi, Kisarazu, Mobara, Kashiwa, Yachiyo, Tako). The nearest
// Chiba data is Chiba-shi at ~35 km with a gap in between, so fetching it would put
// an island of real city beyond a strip of nothing — worse than the cut. See
// docs/PLAN.md P5.9.
const KAWASAKI = ['14130']
const SAITAMA_BORDER = [
  '11203', // Kawaguchi   — across the Arakawa from Kita/Adachi
  '11223', // Warabi
  '11224', // Toda        — across the Arakawa from Itabashi
  '11227', // Asaka
  '11228', // Shiki
  '11229', // Wako        — touches Nerima
  '11230', // Niiza
  '11235', // Fujimi
  '11221', // Soka        — across from Adachi
  '11234', // Yashio
  '11237', // Misato      — the Edogawa corner
]
const BORDER = [...KAWASAKI, ...SAITAMA_BORDER]
const YOKOHAMA = ['14100']

// **What tools/far-city.mjs actually reads** (2026-12): every municipality whose box meets one of the five
// districts' boxes grown by far-city's REACH (16 km). The 23 wards, 12 Tama cities, Kawasaki and the
// Saitama border towns plus Tokorozawa (11208), which only the shibuya and shinjuku boxes reach.
// tokyo-nights had fetched 69 (all of TAMA and 11215, 11225, 14150 as well); the other 21 are never read.
const FAR = [
  ...WARDS,
  '13203', '13204', '13206', '13208', '13210', '13211', '13213', '13219', '13221', '13222', '13225', '13229',
  ...KAWASAKI,
  '11203', '11208', '11221', '11223', '11224', '11227', '11228', '11229', '11230', '11234', '11235', '11237',
]

const args = process.argv.slice(2)
const has = f => args.includes(f)
const argVal = f => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null }

async function json(url) {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`${r.status} ${url}`)
  return r.json()
}

/** All `plateau-13xxx-...-<year>` datasets, keeping the newest year per municipality. */
async function resolveDatasets() {
  const { result } = await json(`${CKAN}/package_list`)
  const best = new Map()
  for (const name of result) {
    // Tokyo-to plus the three prefectures it borders — see BORDER above for why
    // only some of those municipalities are ever fetched.
    const m = name.match(/^plateau-(1[1234]\d{3})-([a-z0-9-]+?)-(\d{4})$/)
    if (!m) continue
    const [, code, slug, year] = m
    const prev = best.get(code)
    if (!prev || prev.year < year) best.set(code, { code, slug, year, name })
  }
  return best
}

/** The CityGML zip URL for one dataset. CKAN lists resources newest-spec first. */
async function citygmlUrl(datasetName) {
  const { result } = await json(`${CKAN}/package_show?id=${datasetName}`)
  for (const r of result.resources ?? []) {
    if (!/citygml/i.test(r.name ?? '')) continue
    if (!/\.zip$/i.test(r.url ?? '')) continue
    return r.url
  }
  return null
}

async function remoteSize(url) {
  const r = await fetch(url, { method: 'HEAD', redirect: 'follow' })
  const n = Number(r.headers.get('content-length'))
  return Number.isFinite(n) && n > 0 ? n : null
}

// ---------------------------------------------------------------------------
// Remote zip reader (central directory + selective entry inflate over Range)
// ---------------------------------------------------------------------------

async function getRange(url, start, end) {
  const r = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, redirect: 'follow' })
  if (r.status !== 206 && r.status !== 200) throw new Error(`range ${start}-${end}: HTTP ${r.status}`)
  return Buffer.from(await r.arrayBuffer())
}

const EOCD = 0x06054b50, EOCD64 = 0x06064b50, LOC64 = 0x07064b50, CEN = 0x02014b50

/**
 * Parse the zip central directory of a remote archive.
 * @returns entries `{ name, method, csize, size, offset }`
 */
async function readCentralDirectory(url, total) {
  // The EOCD sits in the last 22 bytes plus up to 64 KB of archive comment.
  const tailLen = Math.min(total, 65557)
  const tail = await getRange(url, total - tailLen, total - 1)
  let p = -1
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === EOCD) { p = i; break }
  if (p < 0) throw new Error('no EOCD — not a zip?')

  let cdSize = tail.readUInt32LE(p + 12)
  let cdOff = tail.readUInt32LE(p + 16)
  let count = tail.readUInt16LE(p + 10)

  // **Zip64.** The 23-ward archive is 4.49 GB, so its 32-bit fields are all 0xFFFFFFFF and
  // the real values live in the zip64 record the locator points at.
  if (cdOff === 0xffffffff || cdSize === 0xffffffff || count === 0xffff) {
    let lp = -1
    for (let i = p - 20; i >= 0; i--) if (tail.readUInt32LE(i) === LOC64) { lp = i; break }
    if (lp < 0) throw new Error('zip64 archive without a locator')
    const z64Off = Number(tail.readBigUInt64LE(lp + 8))
    const z64 = await getRange(url, z64Off, z64Off + 55)
    if (z64.readUInt32LE(0) !== EOCD64) throw new Error('bad zip64 EOCD')
    count = Number(z64.readBigUInt64LE(32))
    cdSize = Number(z64.readBigUInt64LE(40))
    cdOff = Number(z64.readBigUInt64LE(48))
  }

  const cd = await getRange(url, cdOff, cdOff + cdSize - 1)
  const entries = []
  let o = 0
  for (let i = 0; i < count && o + 46 <= cd.length; i++) {
    if (cd.readUInt32LE(o) !== CEN) break
    const method = cd.readUInt16LE(o + 10)
    let csize = cd.readUInt32LE(o + 20)
    let size = cd.readUInt32LE(o + 24)
    const nameLen = cd.readUInt16LE(o + 28)
    const extraLen = cd.readUInt16LE(o + 30)
    const commentLen = cd.readUInt16LE(o + 32)
    let offset = cd.readUInt32LE(o + 42)
    const name = cd.slice(o + 46, o + 46 + nameLen).toString('utf8')

    // Zip64 extended-information extra field: present fields appear in a fixed order,
    // but *only* those whose 32-bit slot was maxed out.
    if (size === 0xffffffff || csize === 0xffffffff || offset === 0xffffffff) {
      const ex = cd.slice(o + 46 + nameLen, o + 46 + nameLen + extraLen)
      let e = 0
      while (e + 4 <= ex.length) {
        const id = ex.readUInt16LE(e), len = ex.readUInt16LE(e + 2)
        if (id === 0x0001) {
          let f = e + 4
          if (size === 0xffffffff) { size = Number(ex.readBigUInt64LE(f)); f += 8 }
          if (csize === 0xffffffff) { csize = Number(ex.readBigUInt64LE(f)); f += 8 }
          if (offset === 0xffffffff) { offset = Number(ex.readBigUInt64LE(f)); f += 8 }
          break
        }
        e += 4 + len
      }
    }
    entries.push({ name, method, csize, size, offset })
    o += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

/** Fetch + inflate one entry. The local header length is variable, so read it first. */
async function readEntry(url, e) {
  const head = await getRange(url, e.offset, e.offset + 29)
  if (head.readUInt32LE(0) !== 0x04034b50) throw new Error(`bad local header for ${e.name}`)
  const dataStart = e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
  const raw = await getRange(url, dataStart, dataStart + e.csize - 1)
  if (e.method === 0) return raw
  if (e.method === 8) return inflateRawSync(raw)
  throw new Error(`unsupported compression ${e.method} for ${e.name}`)
}

const fmt = n => n == null ? '     ?' : `${(n / 1e9).toFixed(2)} GB`

// ---------------------------------------------------------------------------

async function list() {
  const sets = await resolveDatasets()
  const codes = [...sets.keys()].sort()
  console.log(`PLATEAU datasets, Tokyo-to and the prefectures it borders: ${codes.length}\n`)
  const index = {}
  let mainlandBytes = 0, n = 0
  const mainland = new Set([...WARDS, ...TAMA])
  const neighbour = new Set([...BORDER, ...YOKOHAMA])
  // Sequential on purpose: CKAN rate-limits, and this is a once-a-release survey.
  for (const code of codes) {
    const d = sets.get(code)
    const url = await citygmlUrl(d.name).catch(() => null)
    const size = url ? await remoteSize(url).catch(() => null) : null
    index[code] = { ...d, url, size }
    const tag = mainland.has(code) ? ''
      : neighbour.has(code) ? '  (border)'
      : code.startsWith('13') ? '  (island)' : '  (neighbouring prefecture)'
    console.log(`${code} ${d.year} ${d.slug.padEnd(22)} ${fmt(size)}${tag}`)
    if (mainland.has(code) && size) { mainlandBytes += size; n++ }
  }
  mkdirSync('data/raw', { recursive: true })
  writeFileSync(CACHE, JSON.stringify(index, null, 1))
  console.log(`\nMainland (${n} municipalities): ${fmt(mainlandBytes)} of zip`)
  console.log(`Buildings are ~38% of a PLATEAU archive, so a Range-only bldg fetch is`
    + ` ~${fmt(mainlandBytes * 0.38)}.`)
  console.log(`Index cached to ${CACHE}`)
}

async function loadIndex() {
  if (existsSync(CACHE)) return JSON.parse(readFileSync(CACHE, 'utf8'))
  throw new Error(`no ${CACHE} — run --list first`)
}

function codesOf(spec) {
  let codes
  if (spec === 'all') codes = [...WARDS, ...TAMA]
  else if (spec === '23ku') codes = WARDS
  else if (spec === 'tama') codes = TAMA
  else if (spec === 'border') codes = BORDER
  else if (spec === 'kawasaki') codes = KAWASAKI
  else if (spec === 'yokohama') codes = YOKOHAMA
  else if (spec === 'far') codes = FAR
  else codes = spec.split(',')
  return codes
}

async function get(spec) {
  const index = await loadIndex()
  const codes = codesOf(spec)
  mkdirSync(OUTDIR, { recursive: true })
  for (const code of codes) {
    const meta = index[code]
    if (!meta?.url) { console.log(`${code}: no CityGML resource — skipped`); continue }
    const dir = join(OUTDIR, code)
    const stamp = join(dir, '.done')
    if (existsSync(stamp)) { console.log(`${code} ${meta.slug}: already fetched`); continue }
    mkdirSync(dir, { recursive: true })

    const total = meta.size ?? await remoteSize(meta.url)
    const entries = await readCentralDirectory(meta.url, total)
    // `udx/bldg/*.gml` only. The sibling `*_appearance` directories are textures for the
    // LOD2 models we do not use, and every other `udx/<theme>` is a theme we do not read.
    const want = entries.filter(e => /(^|\/)udx\/bldg\/[^/]+\.gml$/i.test(e.name))
    const bytes = want.reduce((s, e) => s + e.csize, 0)
    console.log(`${code} ${meta.slug} (${meta.year}): ${entries.length} zip entries, `
      + `${want.length} bldg gml, fetching ${fmt(bytes)} of ${fmt(total)} `
      + `(${(bytes / total * 100).toFixed(1)}%)`)

    let done = 0
    const CONC = 4
    let next = 0
    await Promise.all(Array.from({ length: CONC }, async () => {
      for (;;) {
        const i = next++
        if (i >= want.length) return
        const e = want[i]
        const out = join(dir, e.name.split('/').pop())
        if (existsSync(out) && statSync(out).size === e.size) { done++; continue }
        const buf = await readEntry(meta.url, e)
        writeFileSync(out, buf)
        done++
        if (done % 10 === 0 || done === want.length) {
          process.stdout.write(`\r  ${done}/${want.length} files`)
        }
      }
    }))
    process.stdout.write('\n')
    writeFileSync(stamp, new Date(0).toISOString())
  }
}

if (has('--list')) await list()
else if (argVal('--codes')) console.log(codesOf(argVal('--codes')).join(' '))
else if (argVal('--get')) await get(argVal('--get'))
else {
  console.log('usage: node tools/fetch-plateau.mjs --list'
    + ' | --get <13209|23ku|far|tama|all|border|kawasaki|yokohama>')
  process.exit(1)
}
