// Between the session's frame and the world room's frame (docs/PROTOCOL.md, World room).
//
// The game's coordinates are the frame of the district the session started in (src/datasets.js); every
// dataset is drawn there shifted by its offset (offsetIn), never scaled. The world room speaks one frame for
// all of Tokyo (tools/world.mjs WORLD), and a district's own coordinates go into it as x_w = a·x + bx,
// z_w = z + bz (tools/world.mjs districtToWorld; the server's src/world.js has the same numbers).
//
// So a point is mapped through the dataset drawn where it is: inside a district's box, through that
// district's own coordinates (someone standing at a doorway in Shinjuku is drawn at that doorway in a
// session that started in Shibuya); outside every district (the land between them), through the world
// frame drawn the same way, shifted by its offset. Both directions use the same boxes in the same order,
// so a point maps back to itself; where boxes meet or overlap the two choices differ by well under a metre.
// Velocities are scaled with x (a differs from 1 by a few parts in ten thousand). y, yaw, pitch: unchanged.

import { WORLD } from '../tools/world.mjs';
import { DATASETS, offsetIn, inBox } from './datasets.js';

export { WORLD };

// a server's /api/status worldFrame: the same frame as ours? (else stay in district rooms)
export function sameWorldFrame(f) {
  if (!f || typeof f !== 'object') return false;
  return ['lat0', 'lon0', 'mx', 'mz'].every((k) => Number.isFinite(f[k]) && Math.abs(f[k] - WORLD[k]) <= 1e-6 * Math.max(1, Math.abs(WORLD[k])));
}

// frame: the session's (lat0, lon0, mx, mz). Returns { toWorld(p), fromWorld(p) }: p has x, z and optionally
// vx, vz; both change p in place and return it.
export function worldMap(frame) {
  const parts = DATASETS.map((ds) => {
    const o = offsetIn(frame, ds), b = ds.bounds;
    const a = WORLD.mx / ds.mx, bx = (ds.lon0 - WORLD.lon0) * WORLD.mx, bz = -(ds.lat0 - WORLD.lat0) * WORLD.mz;
    return {
      key: ds.key, a, bx, bz, ox: o.x, oz: o.z,
      s: { x0: b.x0 + o.x, x1: b.x1 + o.x, z0: b.z0 + o.z, z1: b.z1 + o.z }, // its box in the session
      w: { x0: a * b.x0 + bx, x1: a * b.x1 + bx, z0: b.z0 + bz, z1: b.z1 + bz }, // its box in the world frame
    };
  });
  const ow = offsetIn(frame, WORLD); // where the world frame's origin lies in the session
  const find = (box, x, z) => {
    for (const q of parts) if (inBox(q[box], x, z)) return q;
    return null;
  };
  return {
    parts,
    toWorld(p) {
      const q = find('s', p.x, p.z);
      if (q) {
        p.x = q.a * (p.x - q.ox) + q.bx;
        p.z = p.z - q.oz + q.bz;
        if (p.vx != null) p.vx *= q.a;
      } else {
        p.x -= ow.x;
        p.z -= ow.z;
      }
      return p;
    },
    fromWorld(p) {
      const q = find('w', p.x, p.z);
      if (q) {
        p.x = (p.x - q.bx) / q.a + q.ox;
        p.z = p.z - q.bz + q.oz;
        if (p.vx != null) p.vx /= q.a;
      } else {
        p.x += ow.x;
        p.z += ow.z;
      }
      return p;
    },
  };
}
