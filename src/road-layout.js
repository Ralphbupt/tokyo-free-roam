// How a street's width is shared out: kerbside parking, lanes, and the painted lines. One place, read by the
// traffic (traffic.js), the parked cars (parkCars in cars.js) and the road paint (lanePaint in city.js, then
// the MARKS shader in shaders.js and, through export/city.glb, tools/blender_scene.py), so that cars drive
// exactly between the lines they are drawn with.
//
// Offsets are in metres to the RIGHT of the street's drawing direction (the order of its points), as in
// RoadGraph.pose. A two-way street's forward traffic (along the drawing direction) keeps to the DRIVE_SIDE of
// the centre line (the left in Japan, see handedness.js), and parks at the kerb on that side.
//
// The rules, Japanese practice simplified:
//   - kerbside parking strip PARK wide on each kerb if the lanes are still LANE_MIN wide; otherwise on one
//     kerb only (the forward traffic's, which on a one-way street is the DRIVE_SIDE kerb); otherwise none.
//     Expressway-class roads (class 0) never have parking.
//   - a lane is never wider than LANE_MAX; a street too narrow for its OSM lane count loses lanes until each
//     is at least LANE_FLOOR wide (a car is 1.8 m).
//   - the moving carriageway keeps a shoulder of SHOULDER between its edge line and the kerb (or the
//     parking strip).
//   - centre line on two-way streets: none if the moving carriageway is narrower than NO_CENTRE (Japanese
//     narrow streets have edge lines only); solid white with two or more lanes each way; solid orange
//     (no overtaking) on main roads (class 0 and 1) with one lane each way; dashed white otherwise.

import { DRIVE_SIDE } from './handedness.js';

export const PARK = 2.25;      // kerbside parking strip, m
export const SHOULDER = 0.5;   // from the edge line to the kerb or parking strip, m
export const LANE_MIN = 2.5;   // lanes at least this wide before a street gives up a parking strip
export const LANE_MAX = 3.4;
export const LANE_FLOOR = 2.2; // below this a street loses lanes
export const NO_CENTRE = 6.2;  // moving carriageway narrower than this: no centre line
export const CENTRE = { none: 0, dashed: 1, solid: 2, orange: 3 };

// w: road width (m), lanes: OSM lane count (both ways), oneway, cls: road class (0 main .. 2 minor)
export function roadLayout(w, lanes, oneway, cls) {
  const ways = oneway ? 1 : 2;
  let n = oneway ? Math.max(1, lanes || 1) : Math.max(1, Math.floor((lanes || 1) / 2));
  const park = cls === 0 ? 0 : PARK;
  // lane width with k parking strips
  const laneWidth = (k, n) => (w - k * park - 2 * SHOULDER) / (ways * n);
  let strips = park > 0 ? 2 : 0;
  while (strips > 0 && laneWidth(strips, n) < LANE_MIN) strips--;
  while (n > 1 && laneWidth(strips, n) < LANE_FLOOR) n--;
  let shoulder = SHOULDER;
  let lw = laneWidth(strips, n);
  if (lw < LANE_FLOOR) {
    // a very narrow street: give the shoulders up before the lanes
    shoulder = Math.max(0.15, SHOULDER - (LANE_FLOOR - lw) * ways * n / 2);
    lw = (w - strips * park - 2 * shoulder) / (ways * n);
  }
  lw = Math.min(LANE_MAX, lw);
  // which kerbs have parking: the forward traffic's kerb (DRIVE_SIDE of the drawing direction) first
  const parkFwd = strips >= 1, parkRev = strips >= 2;
  // moving carriageway, kerb to kerb less parking, in offsets right of the drawing direction
  const fwdKerb = DRIVE_SIDE * w / 2, revKerb = -DRIVE_SIDE * w / 2;
  const a = fwdKerb - DRIVE_SIDE * (parkFwd ? park : 0), b = revKerb + DRIVE_SIDE * (parkRev ? park : 0);
  const centre = (a + b) / 2;          // the centre line (two-way) or the middle of the lanes (one-way)
  const edge = Math.abs(a - b) / 2 - shoulder; // edge lines, either side of centre
  let line = CENTRE.none;
  if (!oneway && 2 * edge + 2 * shoulder >= NO_CENTRE) line = n >= 2 ? CENTRE.solid : cls <= 1 ? CENTRE.orange : CENTRE.dashed;
  return { n, lw, centre, edge, shoulder, park, parkFwd, parkRev, line, oneway: !!oneway };
}

// Sideways offset (right of the direction of travel) of lane `lane` (0 = nearest the centre line) for
// traffic going forward (along the drawing direction) or not.
export function laneOffsetOf(L, lane, forward) {
  if (L.oneway) return L.centre + (lane - (L.n - 1) / 2) * L.lw; // one-way streets only go forward
  const c = forward ? L.centre : -L.centre;
  return c + DRIVE_SIDE * (lane + 0.5) * L.lw;
}
