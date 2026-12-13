# Stage C1: the tile data pipeline (Kanda/Akihabara/Ueno and Aoyama/Gaien)

These are the hand-off notes for the merge diffs in this folder.

## What is in this folder

- `*.diff`: one unified diff per changed tracked file, taken against `/Users/liko/tokyo-blender` as it stood when the work finished. Apply them with `patch -p1 < x.diff` from the repo root. Every diff passes `--dry-run` on a fresh copy.
- `new-files/tools/`: five new files.
  - `world.mjs`: the world frame, the tile grid, the gaps, REGION parsing and the coverage mask.
  - `tiles-cut.mjs`: cuts a region's uncut build into tiles.
  - `tiles-as-area.mjs`: joins tiles into a temporary district file, for looking at them in today's game.
  - `tile-geom.mjs`: line cutting and ring clipping.
  - `lod2-bin.mjs`: reads, splits and writes the L2B1 LOD2 files.
- Not included: `src/start-screen.js`. My copy carries a one-line local hack there, so that `?area=tiles-*` opens. It is not for merge.

## Rebuilding both gaps from scratch

Prerequisites:

- `data/raw/plateau-bin/<code>.bin` and `data/raw/osm-cache/*.json`. See "Rebuilding the source data" below.
- `data/plateau-index.json` (committed).
- For LOD2: `data/raw/lod2/<ward>` for Chiyoda, Chuo, Minato, Shinjuku, Shibuya (13113), Taito and Sumida. Fetch it with `AREA=<district> node tools/lod2-fetch.mjs`, or `REGION=<region> node tools/lod2-fetch.mjs` for a gap's own squares. Bunkyo (13105) is not in `tools/lod2-sources.mjs`, so the western edge of Ueno Park has no LOD2. That only matters for buildings of 60 m or more.

Run:

```bash
npm run tiles:build          # both gaps, every step below, in order
# or step by step, for one gap:
export REGION=kanda          # or aoyama, palace, or x0,z0,x1,z1 in km
node tools/fetch-osm.mjs     # Overpass in 4 pieces of about 2.5 km, merged; skips what is already there
node tools/nature-from-cache.mjs   # only if the nature download keeps failing: the all-Tokyo cache plus the pieces that did arrive
node tools/plateau-buildings.mjs   # PLATEAU outlines; region ids are hashed from the outline (stable under any cut)
node tools/lod2.mjs          # LOD2 of buildings >= 60 m and of landmarks, from every ward the box reaches
node tools/build-city.mjs    # uncut city in the world frame -> data/raw/world/<region>/build/city.json (+ .lod2.bin)
node tools/street-data.mjs   # -> build/city.street.json
node tools/transit.mjs       # -> build/city.transit.json (needs the transit download)
node tools/tiles-cut.mjs     # -> public/tiles/v1/<ix>_<iz>.json, .street.json, .lod2.bin, transit-<region>.json, index.json
```

To look at the result in today's game (scratch files, never commit them):

```bash
node tools/tiles-as-area.mjs tiles-akiba 1,-3,3,-1 [--with marunouchi] [--spawn x,z,y,yaw]
# then http://localhost:<port>/?area=tiles-akiba (needs the local start-screen hack above)
node tools/audit-street.mjs tiles-akiba
```

Measured timings are in TIMINGS below.

## Rebuilding the source data

Everything below lives in `data/raw/`, which is git-ignored. Until 2026-12-07 it was read from a separate project, `~/tokyo-nights`. That folder has been deleted, and nothing may refer to it again. The tools that made the data were copied into `tools/` (MIT, same author); each one says so in its header.

| what | path | kept | made by |
| --- | --- | --- | --- |
| PLATEAU outlines and measured heights, TNB1 (`tools/plateau-tnb.mjs`), one file per municipality | `data/raw/plateau-bin/<code>.bin` | 48 files, 231 MB, 4,870,729 buildings | `tools/fetch-plateau.mjs`, `tools/convert-citygml.mjs`, `tools/fetch-convert-purge.sh` |
| PLATEAU CKAN survey (zip URLs and sizes) | `data/raw/plateau-ckan.json` | 30 kB | `node tools/fetch-plateau.mjs --list` |
| OSM Kanto extract (Geofabrik) | `data/raw/osm/kanto-latest.osm.pbf` | 531 MB | `curl` |
| all-Tokyo OSM caches in the Overpass `out geom` shape: water (44 km box), green (17.22 km), far roads (16 km) | `data/raw/osm-cache/tokyo.{water.overpass.44km,green.overpass.17.22km,far-roads.overpass}.json` | 56 MB | `tools/osm-caches.py` |
| PLATEAU LOD2 CityGML, only the 1 km squares the districts and gaps need | `data/raw/lod2/<code>/` | 7.3 GB (Shibuya 13113: 1.0 GB) | `tools/lod2-fetch.mjs` |

From scratch, from the repository root (measured 2026-12-16 on the M4 Pro, about 50 GB free):

```bash
node tools/fetch-plateau.mjs --list                                        # ~2 min
tools/fetch-convert-purge.sh $(node tools/fetch-plateau.mjs --codes far)   # ~7 min (23 wards 5 min, the other 25 2 min)
curl -L -o data/raw/osm/kanto-latest.osm.pbf https://download.geofabrik.de/asia/japan/kanto-latest.osm.pbf   # ~7 min
python3 -m venv /tmp/osmenv && /tmp/osmenv/bin/pip install osmium         # outside package.json
/tmp/osmenv/bin/python -I tools/osm-caches.py data/raw/osm/kanto-latest.osm.pbf data/raw/osm-cache   # ~8 min, 2.9 GB of memory
for a in shibuya shinjuku tower marunouchi asakusa; do AREA=$a node tools/lod2-fetch.mjs; done
for r in kanda aoyama palace; do REGION=$r node tools/lod2-fetch.mjs; done
```

- **PLATEAU.** `fetch-plateau.mjs` reads each municipality's CityGML zip over HTTP Range and takes only `udx/bldg/*.gml`: 4.2 GB downloaded for the 48, which unpack to 76 GB of GML. Only the LOD0 outline and `measuredHeight` are kept, so `fetch-convert-purge.sh` converts one municipality at a time and deletes its GML at once. The peak was about 3.5 GB of raw GML (Nerima, 13120). `far` is the list of what `tools/far-city.mjs` reads: every municipality in `data/plateau-index.json` whose box meets a district box grown by its 16 km REACH. That is the 23 wards, 12 Tama cities, Kawasaki and 12 Saitama towns. tokyo-nights had 69; the other 21 are never read. The newest release is still FY2025 (FY2024 for Saitama, FY2022 for Kawasaki), so the rebuilt files match `data/plateau-index.json` exactly, with the same counts and bounds for all 48.
- **OSM.** Overpass is not used here. `osm-caches.py` asks the original tokyo-nights queries of the pbf: the same tags, the same boxes around Shibuya station (35.658, 139.7016) and Overpass's rule for what is in a box. A way is in when one of its nodes is inside or one of its segments crosses the box. A relation is in when one of its members is. The extract must cover the 44 km box, which Kanto does.
- **The rest of the district data** (`data/raw/<district>/*.json`) still comes from Overpass through `fetch-osm.mjs` and the steps in `CLAUDE.md`.

### The palace strip (added 2026-12-16)

A third gap, `REGION=palace`: tiles -1_-1, -1_0 and -1_1, between Marunouchi's west edge (x = -316) and the Aoyama tiles (x = -1000), north of the Tower district: Kitanomaru, Chidorigafuchi, Hanzomon, the palace's western woods, Sakuradamon, Nagatacho and the Diet. Built the same way as the other two (`npm run tiles:build` now runs all three). It shares seams with tile 0_-1 (Kanda, x = 0) and with -2_0 and -2_1 (Aoyama, x = -1000); everywhere else it meets district boxes or unbuilt land.

Roads, rails, street and transit came from Overpass (`fetch-osm.mjs`, 2026-12-16). Overpass would not give the nature and building-tag queries that day, so `nature.json` and `osm-buildings.json` were cut from `data/raw/osm/kanto-latest.osm.pbf` with the same tags, the region's box and the in-box rule of `osm-caches.py`, written in Overpass's `out geom` shape. Checked on Marunouchi against its Overpass files: building tags 8529 against 8528, identical geometry on all shared ways; nature within a few elements per kind, plus 1008 single trees. Palace: 1419 nature elements (886 single trees), 7169 tagged buildings. `fetch-osm.mjs` skips both files when they exist.

## Future `npm run data:pull` (not written)

Tiles are not committed (`public/tiles/` is git-ignored) and the production build drops them (`tools/dist-plugin.mjs`). The plan:

1. A maintainer runs `npm run tiles:build`.
2. They pack `public/tiles/v1` as `tiles-v1.tar.zst` (or zip) and attach it to a GitHub Release, for example tag `tiles-v1-YYYYMMDD`.
3. `data:pull` downloads that asset with `gh release download <tag> -p 'tiles-v1.*'`, checks each file against `index.json` (bytes and sha256 prefix), and unpacks it into `public/tiles/v1`.
4. Once the tile loader ships, `dist-plugin.mjs` stops dropping `tiles/`, or the deploy fetches the asset instead.

## TIMINGS (measured 2026-11-28 on the M4 Pro)

| step | kanda (16 tiles) | aoyama (12 tiles) |
| --- | --- | --- |
| fetch-osm (Overpass) | about 3.5 h of wall time, for both gaps together, during an Overpass outage (504/502/timeouts on every mirror). The building-tags query needed pieces of about 1.25 km, and quarters of those. | (same run) |
| plateau-buildings | 0.8 s | 0.4 s |
| lod2 | 5.1 s | 3.5 s |
| build-city | 5.8 s | 3.2 s |
| street-data | 0.1 s | 0.1 s |
| transit | 0.2 s | 0.2 s |
| tiles-cut | 0.3 s | 0.2 s |

On a healthy Overpass the downloads are 4 pieces x 6 kinds per gap, plus a 6 s pause each, so expect 10 to 20 minutes. All the work after the download takes about 10 s per gap.

Nature for both gaps comes from `tools/nature-from-cache.mjs`:

- kanda: the all-Tokyo cache (then still in `~/tokyo-nights`) plus the 1 of 4 Overpass pieces that arrived.
- aoyama: the cache only.

So there are fewer OSM single trees and no piers outside that piece. For a full download later:

```bash
rm data/raw/world/<r>/nature.json && REGION=<r> node tools/fetch-osm.mjs --only nature
```

Then run the build steps again.

## The tile format, for the runtime (stage C2)

- **Frame.** One world frame, given in `index.json` under `frame`: lat0 35.6855, lon0 139.7525, mx = 111320·cos(lat0) = 90417.575 m/°, mz = 110574 m/°. x points east and z points south. Tile (ix, iz) covers x from ix·1000 up to but not including (ix+1)·1000, and the same for z.
- **Tile city file.** `<ix>_<iz>.json` has the same shape as `public/cities/<area>.json`. The differences:
  - `meta.frame` is `'world'`.
  - `meta.tile` is `[ix, iz]`.
  - `meta.bounds` is the tile box.
  - `meta.schema` is `'tokyo-tile/1'`.
  - `lm` indexes the tile's own `landmarks`.
  - `lod2.file` is `tiles/v1/<key>.lod2.bin`, in L2B1 format as before.
  - Roads and tracks may carry `g0` / `g1` (see Seams).
- **Street data.** `<key>.street.json` has the same shape as `<area>.street.json`, without `clear` and `trainOffset`.
- **Transit.** `transit-<region>.json` holds the region's lines and stations, uncut, in the world frame.
- **Seams.**
  - A road or track that crosses a tile edge is cut there. Both pieces end on one shared point: the exact edge coordinate, with the other coordinate rounded to 0.1 m, written identically in both tiles.
  - The piece that ends at the seam carries `g1: [x, z]`, the next point beyond it in the other tile. The piece that starts there carries `g0`.
  - Joined, the two pieces share a node key, so `src/traffic.js` and `src/city.js` see one continuous street. That is exactly what `tiles-as-area` does.
  - A lone tile's roads stop squarely at the edge, with no end caps.
  - Bridge heights `y` are interpolated to the cut point.
  - Areas (parks, water, plazas) are clipped to the tile grown by 0.5 m, so neighbouring tiles overlap by 1 m.
  - Everything else belongs to exactly one tile, the one holding its point:
    - buildings: the outline's interior point, the same point for all of a building's parts and tiers;
    - landmark pieces: the landmark's own point;
    - trees, signs, sign lights, places, towers: their position;
    - platforms and lots: their middle;
    - LOD2 buildings: the middle of their vertices.
- **District to world.** `index.json` `districts.<key>` gives `{a, bx, bz}`, so that x_w = a·x + bx and z_w = z + bz. Using bx and bz alone (a pure shift) leaves an error of up to (a−1)·x:

| district | a − 1 | bx (m) | bz (m) | shift-only error at its east/west edges | measured on shared buildings, shift only (median / 99%) | measured, exact affine (median / 99%) |
| --- | --- | --- | --- | --- | --- | --- |
| shibuya | −2.443e−4 | −4656.51 | 2156.19 | ±0.29 m | 0.20 / 0.31 m | 0.03 / 0.11 m |
| shinjuku | +6.90e−5 | −4656.51 | −608.16 | ±0.09 m | (no shared tiles built) | |
| tower | −3.132e−4 | −1085.01 | 2764.35 | ±0.47 m | 0.22 / 0.41 m | 0.06 / 0.11 m |
| marunouchi | −7.52e−5 | 1039.80 | 663.44 | ±0.10 m | 0.11 / 0.12 m | 0.06 / 0.11 m |
| asakusa | +3.198e−4 | 4566.09 | −2819.64 | ±0.46 m | 0.29 / 0.49 m | 0.07 / 0.10 m |

  The remaining 0.1 m is the 0.1 m rounding of both files. With the exact affine the district and tile geometry agree to that rounding.
- **Node key limit.** The node key `round(x*10)*100003 + round(z*10)` collides once z spans more than 10 km. The world frame's z runs from −4036 to +4036 for the five districts, so it is safe now. It is not safe for all of Tokyo.
# Stage C2: tiles streaming in at runtime, dissolves, far-city colours, hosting

Diffs are against `/Users/liko/tokyo-blender` as it stood at hand-back (after the world-room merge into
`src/main.js`, 3-way merged; every diff passes `patch --dry-run -p1` on a fresh copy, and the patched copy
plus `new-files/` builds and passes look-test 20/20 and i18n 0).

Apply: `for d in merge-diffs/*.diff merge-diffs/.*.diff; do patch -p1 < $d; done; cp -R merge-diffs/new-files/* .`

## Files

New (`new-files/`):
- `src/tiles.js`: tile index, placement, the shared byte budget, the streamer (load / release / traffic share).
- `src/fade.js`: the screen-door dissolve (shader variant patched in per material, compiled off-thread first).
- `tools/tiles-pack.mjs` (`npm run tiles:pack`), `tools/data-pull.mjs` (`npm run data:pull`).

Changed:
- `src/main.js`: tiles in `shownList()` (so traffic, lights, colliders, labels, landing all include them); `arrive()` /
  `leave()` with dissolves (districts arrive with a dissolve too; districts still leave without one); district
  loading shares the budget with tiles; tiles never become `current`; far city gets tile buckets; lights re-baked
  once per frame at most and released tiles freed one per frame; `?notiles` switch; `window.__game.tiles/fader`.
- `src/district.js`: a dataset may bring its own shift (`ds.place`); tiles skip stand-ins and leave district boxes
  out of their ground mask; tiles share tree shapes; tile LOD2 bytes dropped after build.
- `src/far-city.js`: buckets may carry `minus` boxes (tile box less district boxes); `lookOf` now uses the
  district/tile palette, height mix and facade styles of `tools/build-city.mjs`.
- `src/trees.js`: `shareShapes` option; growing a batch frees only its own per-tree buffers (needed once shapes
  are shared; harmless otherwise).
- `tools/dist-plugin.mjs`: `tiles/` stays in dist, its `.lod2.bin` gzipped like the districts'.
- `.github/workflows/deploy.yml`: `npm run data:pull` before the build. `package.json`: two scripts.
  `.gitignore`: `release/`. README (en/zh) and CONTRIBUTING: one line each about `data:pull`.

## Decisions taken (the user may want to revisit)

1. **Placement**: one plain shift per region, fitted to the districts that region touches as they are placed this
   session (seams 0.2-1.1 m by start district). The world-room `src/world-frame.js` maps points outside districts
   with `offsetIn(session, WORLD)`; my shift differs from that by at most 1.1 m (x only; z identical):
   shibuya start kanda +0.90 / aoyama -0.75, shinjuku +0.02 / +0.10, tower +1.09 / -0.94, marunouchi +0.42 / -0.31,
   asakusa -0.73 / +0.82 m. So a remote player between districts is drawn up to ~1 m off the tile city. If exact
   agreement matters more than the seams, replace `regionShift()` in `src/tiles.js` by `offsetIn(frameDs, WORLD)`
   (one line), at the cost of tile-to-district seams of up to ~2 m instead of ~1 m.
2. **Overlap rule**: a tile never builds anything whose point (building outline mean, tree, lamp, sign, ...) lies in
   any district box, loaded or not (`district.js excludeBoxes`). Those places stay the far city's until the district
   itself loads. Roads only partly inside are kept whole (as stage B does between districts). Tiles >= 99.5 %
   inside districts are never loaded (-2_2, -2_3).
3. **Budget**: tiles and districts share one budget = the two largest districts' city files (7.35 MB). A tile counts
   `city bytes x (1 - 0.5 x district share) + 0.25 MB`. Nearer first: a tile may evict tiles, or districts other than
   the current / far-city one, that are >= 150 m further; a district evicts tiles further than itself.
4. **Fade**: 1 s screen-door dissolve; the far buildings it replaces dissolve the other way pixel for pixel. Tiles
   dissolve out when released. Districts dissolve in; their release (at 3 km) still pops, as in stage B.
5. **Far-city palette** changed for everyone (statistical match to the full-detail look, see numbers).

## Numbers

Flights: headless Chrome (Metal), 1280x633 canvas, positions driven from a script, frame deltas of rAF with the
still captures cut out. Routes: Marunouchi (1400,-300) -> Akihabara -> Ueno -> Asakusa (4.7 km); Shibuya station ->
Omotesando -> Gaien -> Aoyama-itchome -> Tokyo Tower (5.7 km). 55 m/s at 250 m, 40 m/s at 80 m.

| flight | before: p95 / worst ms | after (final3): p95 / worst ms | frames >50 ms before / after |
| --- | --- | --- | --- |
| M 250 m day | 18.1 / 83.7 | 18.1 / 40.0 (final4: 17.9 / 37.7) | 1 / 0 |
| M 80 m night | 17.9 / 35.7 | 18.1 / 37.5 | 0 / 0 |
| M 80 m day | - | 17.9 / 37.0 | - / 0 |
| M 250 m night | - | 18.1 / 34.4 | - / 0 |
| S 250 m day | 17.9 / 277.1 | 17.9 / 54.5 | 5 / 1 |
| S 80 m night | 17.8 / 59.0 | 18.1 / 52.1 (final4: 18.1 / 51.6) | 3 / 1 |
| S 80 m day | - | 17.8 / 54.5 | - / 2 |
| S 250 m night | - | 17.8 / 53.9 | - / 1 |

Median 16.7 ms (vsync) everywhere. The remaining 50 ms frames are inside district loads (stage B's own slices:
`load tower`, `load marunouchi`), not tile loads. Tile loads take 0.3-0.9 s of 5 ms slices. Two fixes found on the
way: compiling the dissolve variant for the screen instead of a render target recompiled every program on first
draw (a 100 ms frame); releasing 7 tiles at once (when Asakusa takes the budget) re-baked the light map 7 times and
freed 7 tiles in one frame (81 ms). Both fixed.
Without tiles (`public/tiles` removed): same event sequence as before; M 250 day p95 18.0 / worst 37.9 ms (before 83.7:
the district dissolve compile fix also covers it).

Memory, JS heap after two forced GCs / geometry bytes held (MB), hovering at 250 m until settled:

| place | stage B (no tiles) | with tiles (final) |
| --- | --- | --- |
| Tokyo st north | 357 / 303 (M+T) | 293 / 283 (M + 6 tiles) |
| Akihabara | 370 / 310 (M+A) | 287 / 280 (M + 5) |
| Ueno | 370 / 310 (M+A) | 284 / 279 (M + 5) |
| Asakusa edge | 357 / 346 (M+A) | 354 / 309 (A + 4) |
| Omotesando | 368 / 286 (S+T) | 263 / 249 (S + 6) |
| Gaien | 328 / 269 (S+Shinjuku) | 273 / 254 (S + 7) |
| Aoyama-itchome | 369 / 286 (S+T) | **393 / 310 (S+T + 2)** |

Stage B's own peak in these measurements is 370 MB heap / 346 MB geometry. One point is over on heap: S + Tower +
2 tiles at Aoyama-itchome, +23 MB (6 %); geometry stays under. Before the tree-shape sharing a tile held ~17 MB of
cloned tree shapes; that is gone. The byte budget is a proxy; tightening `TILE_FIXED` in `src/tiles.js` removes the
overshoot at the price of fewer tiles (I measured a stricter weighting: Akihabara then had only 3 tiles).

Colour match (far city vs full detail, mean linear RGB of buildings by height band, all 28 tiles vs Marunouchi's far
file within 5 km): before, the far city's low buildings were 10-18 % brighter and its 15-45 m buildings had no glass
(detail: 10 %). After: within 1-3 % in every band, glass shares equal (0 / 10 / 45 / 71 %). Individual buildings
still change colour in the dissolve (the far city has no per-building seed shared with the generator).

## Stills (all in `P-tiles/`, scratch)

- Flights, every 400 m: `final3/{m,s}{80,250}{d,n}-NN.png` (contact sheets `final3/sheet-*.png` where made,
  `final/sheet-m80n.png`, `after3/sheet.png`, `final4/sheet-m250d.png`); before: `before/*.png`.
- Handover mid-dissolve (8 s fade for the camera): `fade2/fade-0-before.png`, `fade-1-early`, `fade-2-mid`,
  `fade-3-late`, `fade-5-all`; crops `fade2/crop-*.png`; colour pair sheet `fade2/colour-pair-sheet.png`
  (top left: old far palette, top right: new far palette, bottom: mid-dissolve, full detail).
- Seams: `seams/seam-tt-{day,night,above}.png` (tile 1_-2 / 1_-3 on Chuo-dori),
  `seams/seam-td-M-*.png` (tile 1_-1 / Marunouchi north edge), `seams/seam-td-T*.png` (tile -3_1 / Tower west edge,
  Aoyama-dori), `seams/seam-td-S-*.png` (tile -4_2 / Shibuya east edge).

## Weak or unverified

- Shadows do not dissolve (shadow pass draws the new buildings from the first frame).
- Parked cars, and materials shared with what is already showing, pop instead of dissolving.
- Traffic is per tile: cars leave at a tile seam (`road leaves the map`) instead of driving on. Visible at street level only.
- Minimap, search, transit lines and the room stay the current district's while over tiles (the map is empty there).
- With the memory cap, coverage thins when two districts are held: e.g. arriving at Asakusa evicts the tiles behind,
  and near Ueno some of Ueno Park was far city for a few seconds in the final M flight.
- Districts leaving at 3 km still pop (far city back in one frame), as stage B.
- Phones/tablets: unchanged by construction (`STREAMING` false there, so the tile index is never fetched); not run on a device.
- Real-GPU check at night only in headless Chrome with Metal; lights, signs, shadows looked right in the night flights.

## Release commands (not run; nothing created, uploaded or pushed)

```bash
cd /Users/liko/tokyo-blender
npm run tiles:pack        # checks every file against index.json -> release/tiles-v1.tar.gz (+ .sha256), 6.6 MB
gh release create tiles-v1 release/tiles-v1.tar.gz release/tiles-v1.tar.gz.sha256 \
  --repo Ralphbupt/tokyo-free-roam --title "Tiles v1" \
  --notes "1 km tiles between the districts (docs/TILES.md)."
# later rebuilds: gh release upload tiles-v1 release/tiles-v1.tar.gz release/tiles-v1.tar.gz.sha256 --clobber
npm run data:pull         # check: downloads, verifies, unpacks into public/tiles/v1 ("already complete" if same)
```

The deploy workflow runs `npm run data:pull` before `npm run build`; with no release it says so and builds without
tiles (exit 0); a wrong download fails the deploy (exit 1). `dist/tiles` is 17 MB (lod2 gzipped), 79 files.
After the first deploy with tiles, also check `https://tokyo.liko.page/tiles/v1/index.json` is 200 application/json
(the client treats an HTML answer as "no tiles").

Tested: pack -> serve -> pull round trip gives identical files; a second pull skips; an HTML answer fails with a
message; the real release URL (none yet) exits 0 with "no tiles release".
