// Which side of the road traffic keeps to. This is the one place that says so.
//
// Japan drives on the left; the Manhattan code this project started from drove on the right. Sideways
// offsets everywhere in the code base are measured to the RIGHT of the direction of travel (see
// RoadGraph.pose in traffic.js, and `across` in the road paint), so keeping left means a negative offset.
// Everything that depends on the side multiplies by DRIVE_SIDE: moving traffic's lanes (traffic.js),
// kerbside parking (parkCars in cars.js), stop lines in the game's road shader (shaders.js) and, through
// scene.json, in Blender's (tools/export-blender.mjs -> tools/blender_scene.py).
//
// It lives in a module of its own, with no imports, so that shaders.js can read it without an import cycle
// (traffic.js -> cars.js -> shaders.js).

export const KEEP_LEFT = true;
export const DRIVE_SIDE = KEEP_LEFT ? -1 : 1; // -1: lanes lie to the left of the centre line, +1: to the right
