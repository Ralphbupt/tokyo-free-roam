#!/usr/bin/env node
/**
 * PLATEAU CityGML → TNB1 building footprints (data/raw/plateau-bin/<code>.bin).
 *
 * Extracts per-building LOD0 footprint polygon + measured height, simplifies the
 * ring (Douglas-Peucker), and writes `[{ h, pts: [[x, z], ...] }]` in TNB1 world units
 * (1 unit = 10 m, see tools/plateau-tnb.mjs). Exterior ring only.
 *
 * Usage: node tools/convert-citygml.mjs <bldg-gml-dir...> <out.bin|out.json>
 * Normally run by tools/fetch-convert-purge.sh, one municipality at a time.
 *
 * Copied in 2026-12 from the deleted ~/tokyo-nights project (tools/convert-citygml.mjs, MIT, same
 * author); only the imports, the argument defaults and this header changed, so a rebuilt .bin
 * matches the ones that project made.   出典：国土交通省 Project PLATEAU
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { project, encodeTNB1 } from './plateau-tnb.mjs'

const argv = process.argv.slice(2)
if (argv.length < 2) {
  console.error('usage: node tools/convert-citygml.mjs <bldg-gml-dir...> <out.bin|out.json>')
  process.exit(1)
}
const OUT = argv[argv.length - 1]
const DIRS = argv.slice(0, -1)
const SIMPLIFY_TOL = 0.08 // world units (80 cm) — keeps curved facades smooth

/** Perpendicular distance from p to segment a-b */
function segDist(p, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1]
  const len2 = dx * dx + dz * dz
  if (len2 < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1])
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz))
}

/** Douglas-Peucker on an open polyline */
function dpSimplify(pts, tol) {
  if (pts.length <= 2) return pts
  let maxD = 0, maxI = 0
  for (let i = 1; i < pts.length - 1; i++) {
    const d = segDist(pts[i], pts[0], pts[pts.length - 1])
    if (d > maxD) { maxD = d; maxI = i }
  }
  if (maxD <= tol) return [pts[0], pts[pts.length - 1]]
  const left = dpSimplify(pts.slice(0, maxI + 1), tol)
  const right = dpSimplify(pts.slice(maxI), tol)
  return left.slice(0, -1).concat(right)
}

function signedArea(pts) {
  let a = 0
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[(i + 1) % pts.length]
    a += x0 * z1 - x1 * z0
  }
  return a / 2
}

// `fetch-plateau.mjs` writes `<code>/*.gml`; the older hand-unzipped layout is
// `<ward>/udx/bldg/*.gml`. Accept a directory that holds either, so a caller never
// has to know which tool produced it.
const gmlDir = (d) => {
  const inner = join(d, 'udx', 'bldg')
  try { if (statSync(inner).isDirectory()) return inner } catch { /* not that layout */ }
  return d
}
const files = []
for (const d of DIRS) {
  const dir = gmlDir(d)
  for (const f of readdirSync(dir).filter(f => f.endsWith('.gml'))) files.push(join(dir, f))
}
if (files.length === 0) {
  console.error(`No .gml files under ${DIRS.join(', ')} — fetch them first (tools/fetch-plateau.mjs)`)
  process.exit(1)
}

const buildings = []
let noFootprint = 0, degenerate = 0

for (const file of files) {
  const gml = readFileSync(file, 'utf8')
  const chunks = gml.split('<bldg:Building ')
  let count = 0
  for (let ci = 1; ci < chunks.length; ci++) {
    const chunk = chunks[ci]

    // PLATEAU sentinels: measuredHeight ~29997, storeysAboveGround 9999 = missing
    const hMatch = chunk.match(/<bldg:measuredHeight[^>]*>([\d.]+)/)
    const storeys = chunk.match(/<bldg:storeysAboveGround>(\d+)/)
    let hRaw = hMatch ? parseFloat(hMatch[1]) : NaN
    // **This cut-off was 260 m, and it was quietly demolishing Tokyo** (2026-07-31).
    // It is a *sentinel* test — PLATEAU writes ~29997 for missing measuredHeight — but
    // it was written as a plausibility bound tuned on Shibuya, where the tallest real
    // building is ~250 m. The moment the data covered all 23 wards it started deleting
    // every genuine tower above it: measured across the converted set, the global
    // maximum came out at **256.7 m**, and Sumida — which contains the 634 m Skytree —
    // peaked at 161.2 m. Skytree, Tokyo Tower and the Azabudai/Toranomon towers were
    // all being replaced by storeys x 3, or by 3 m where there is no storeys tag.
    //
    // The standing rule (CLAUDE.md) is that a gate must be derived from the thing it
    // gates against, never typed, because typed gates go stale when the system's
    // extent changes. This one went stale exactly that way. The thing being gated is
    // the sentinel, so the bound belongs next to the sentinel (~29997) and not next to
    // the tallest building anyone had seen: 1 km is far above any structure on Earth
    // and three orders of magnitude below the sentinel.
    if (!Number.isFinite(hRaw) || hRaw > 1000) {
      const st = storeys ? parseInt(storeys[1]) : NaN
      hRaw = Number.isFinite(st) && st < 100 ? st * 3 : 3
    }
    const h = Math.max(hRaw, 2) / 10

    const fpSection = chunk.match(/<bldg:lod0(?:RoofEdge|FootPrint)>[\s\S]*?<gml:posList>([\d.\sEe+-]+)<\/gml:posList>/)
    if (!fpSection) { noFootprint++; continue }

    const nums = fpSection[1].trim().split(/\s+/)
    let pts = []
    for (let i = 0; i + 1 < nums.length; i += 3) {
      const lat = parseFloat(nums[i]), lon = parseFloat(nums[i + 1])
      if (Number.isFinite(lat) && Number.isFinite(lon)) pts.push(project(lat, lon))
    }
    // GML rings repeat the first point at the end — drop it, and drop near-dupes
    if (pts.length > 1 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-6) pts.pop()
    pts = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 0.02)
    if (pts.length < 3) { degenerate++; continue }

    // Simplify (closed ring: run DP on the open sequence + closing edge check)
    let ring = dpSimplify([...pts, pts[0]], SIMPLIFY_TOL)
    ring.pop()
    if (ring.length < 3) { degenerate++; continue }

    const area = Math.abs(signedArea(ring))
    if (area < 0.03) { degenerate++; continue } // < 3 m² — sheds/noise

    // Normalize winding to CCW (in x/z) so roof caps triangulate face-up consistently
    if (signedArea(ring) < 0) ring.reverse()

    buildings.push({
      h: Math.round(h * 100) / 100,
      pts: ring.map(([x, z]) => [Math.round(x * 100) / 100, Math.round(z * 100) / 100]),
    })
    count++
  }
  console.log(`${file}: ${count} buildings`)
}

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, OUT.endsWith('.bin') ? encodeTNB1(buildings) : JSON.stringify(buildings))
const hs = buildings.map(b => b.h * 10).sort((a, b) => a - b)
const verts = buildings.reduce((s, b) => s + b.pts.length, 0)
console.log(`\nTotal: ${buildings.length} buildings, ${verts} ring points → ${OUT}`)
console.log(`Skipped: ${noFootprint} without footprint, ${degenerate} degenerate`)
console.log(`Heights: median ${hs[hs.length >> 1]}m, p95 ${hs[Math.floor(hs.length * 0.95)]}m, max ${hs[hs.length - 1]}m`)
