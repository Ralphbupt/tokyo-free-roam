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

- `~/tokyo-nights/data/raw/plateau-bin` (read only).
- `data/plateau-index.json`.
- For LOD2: `data/raw/lod2/<ward>` for Chiyoda, Chuo, Minato, Shinjuku, Taito and Sumida. Fetch it with `AREA=<district> node tools/lod2-fetch.mjs`. Shibuya's LOD2 is read from `~/tokyo-nights`. Bunkyo (13105) is not in `tools/lod2-sources.mjs`, so the western edge of Ueno Park has no LOD2. That only matters for buildings of 60 m or more.

Run:

```bash
npm run tiles:build          # both gaps, every step below, in order
# or step by step, for one gap:
export REGION=kanda          # or aoyama, or x0,z0,x1,z1 in km
node tools/fetch-osm.mjs     # Overpass in 4 pieces of about 2.5 km, merged; skips what is already there
node tools/nature-from-cache.mjs   # only if the nature download keeps failing: tokyo-nights cache plus the pieces that did arrive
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

- kanda: the tokyo-nights cache plus the 1 of 4 Overpass pieces that arrived.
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
