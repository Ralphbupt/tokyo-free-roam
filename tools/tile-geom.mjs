// Geometry shared by tools/tiles-cut.mjs and tools/tiles-as-area.mjs: cutting lines at the 1 km tile edges
// (tools/world.mjs) with one shared point at every cut, and clipping rings to a box.
import { TILE, tileOf, tileKey } from './world.mjs';

const r1 = (v) => Math.round(v * 10) / 10;

// Sutherland-Hodgman clip of a ring [[x, z], ...] against an axis-aligned box (as tools/build-city.mjs).
export function clipRing(ring, b) {
  const edges = [
    [(p) => p[0] >= b.x0, (p, q) => [b.x0, p[1] + ((q[1] - p[1]) * (b.x0 - p[0])) / (q[0] - p[0])]],
    [(p) => p[0] <= b.x1, (p, q) => [b.x1, p[1] + ((q[1] - p[1]) * (b.x1 - p[0])) / (q[0] - p[0])]],
    [(p) => p[1] >= b.z0, (p, q) => [p[0] + ((q[0] - p[0]) * (b.z0 - p[1])) / (q[1] - p[1]), b.z0]],
    [(p) => p[1] <= b.z1, (p, q) => [p[0] + ((q[0] - p[0]) * (b.z1 - p[1])) / (q[1] - p[1]), b.z1]],
  ];
  let out = ring;
  for (const [inside, cut] of edges) {
    const src = out;
    out = [];
    for (let i = 0; i < src.length; i++) {
      const cur = src[i], prev = src[(i + src.length - 1) % src.length];
      const ci = inside(cur), pi = inside(prev);
      if (ci) {
        if (!pi) out.push(cut(prev, cur));
        out.push(cur);
      } else if (pi) out.push(cut(prev, cur));
    }
    if (out.length < 3) return [];
  }
  return out;
}

// p: flat [x, z, ...]; per: { name: [values per point] } interpolated (lerp) or carried (step) to a cut point.
// tileAt(x, z): the tile object holding a point, or null outside the tiles wanted. step: the names in per that
// are carried, not interpolated. Returns the pieces [{ tile, p, per, g0, g1 }].
export function cutLine(p, per = {}, step = new Set(), tileAt) {
  const pts = [];
  const n = p.length / 2;
  const val = (i) => Object.fromEntries(Object.entries(per).map(([k, a]) => [k, a[i]]));
  for (let i = 0; i < n; i++) {
    const ax = p[2 * i], az = p[2 * i + 1];
    pts.push({ x: ax, z: az, v: val(i) });
    if (i === n - 1) break;
    const bx = p[2 * i + 2], bz = p[2 * i + 3];
    const cuts = [];
    for (let k = Math.ceil(Math.min(ax, bx) / TILE); k * TILE < Math.max(ax, bx); k++) {
      const X = k * TILE;
      if (X > Math.min(ax, bx) && X < Math.max(ax, bx)) cuts.push({ t: (X - ax) / (bx - ax), x: X, z: null });
    }
    for (let k = Math.ceil(Math.min(az, bz) / TILE); k * TILE < Math.max(az, bz); k++) {
      const Z = k * TILE;
      if (Z > Math.min(az, bz) && Z < Math.max(az, bz)) cuts.push({ t: (Z - az) / (bz - az), x: null, z: Z });
    }
    cuts.sort((a, b) => a.t - b.t);
    for (const c of cuts) {
      const v = {};
      for (const [k, a] of Object.entries(per)) v[k] = step.has(k) ? a[i] : r1(a[i] + (a[i + 1] - a[i]) * c.t);
      pts.push({ x: c.x ?? r1(ax + (bx - ax) * c.t), z: c.z ?? r1(az + (bz - az) * c.t), v, seam: true });
    }
  }
  // each segment belongs to the tile its middle is in; runs of segments in one tile are the pieces
  const runs = [];
  for (let j = 0; j + 1 < pts.length; j++) {
    const a = pts[j], b = pts[j + 1];
    if (Math.hypot(b.x - a.x, b.z - a.z) < 1e-6) continue; // (a cut through a tile corner)
    const t = tileAt((a.x + b.x) / 2, (a.z + b.z) / 2) || { outside: tileKey(...tileOf((a.x + b.x) / 2, (a.z + b.z) / 2)) };
    const last = runs[runs.length - 1];
    if (last && last.t === t) last.j1 = j + 1;
    else if (last && t.outside && last.t.outside === t.outside) last.j1 = j + 1;
    else runs.push({ t, j0: j, j1: j + 1 });
  }
  const out = [];
  for (const r of runs) {
    if (r.t.outside) continue;
    const seq = [];
    for (let j = r.j0; j <= r.j1; j++) {
      const q = pts[j], last = seq[seq.length - 1];
      if (last && Math.abs(last.x - q.x) < 0.01 && Math.abs(last.z - q.z) < 0.01) {
        if (q.seam) seq[seq.length - 1] = q; // (keep the seam's own point where a vertex lay right by it)
        continue;
      }
      seq.push(q);
    }
    if (seq.length < 2) continue;
    const piece = { tile: r.t, p: seq.flatMap((q) => [q.x, q.z]), per: {} };
    for (const k of Object.keys(per)) piece.per[k] = seq.map((q) => q.v[k]);
    // the point beyond each cut end, for the tangent there
    const before = (j) => { for (let i = j - 1; i >= 0; i--) if (Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z) >= 0.01) return pts[i]; return null; };
    const after = (j) => { for (let i = j + 1; i < pts.length; i++) if (Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z) >= 0.01) return pts[i]; return null; };
    if (r.j0 > 0) { const g = before(r.j0); if (g) piece.g0 = [g.x, g.z]; }
    if (r.j1 < pts.length - 1) { const g = after(r.j1); if (g) piece.g1 = [g.x, g.z]; }
    out.push(piece);
  }
  return out;
}
