// The wire format between a player's browser and a room server (docs/PROTOCOL.md describes it in words).
// No imports and no browser or server APIs, so a compatible server can copy this file as it is.
//
// Text frames are small JSON control messages (hello, join, leave, events, day/night, ping).
// Binary frames carry poses: little-endian, read with DataView, no alignment assumed.

export const PROTOCOL_VERSION = 1;
// close code: the server lets only signed-in players into rooms (REQUIRE_AUTH); sent after {"t":"denied","why":"signin"}.
// Clients stay solo and do not reconnect until the player signs in.
export const CLOSE_SIGNIN = 4006;

export const OP_POSE = 1; // client -> server, one pose
export const OP_SNAP = 2; // server -> client, the poses that changed since the last snapshot

export const MODES = ['walk', 'fly', 'drive'];
// vehicle kinds by index; a receiver that does not know one draws a sedan
export const VEHICLES = ['sedan', 'suv', 'van', 'truck', 'bus'];

export const FLAG_LIGHTS = 1; // head and tail lights on
export const FLAG_TELEPORT = 2; // the jump from the last pose is not motion: snap, do not glide (servers set it too)
export const FLAG_BOOST = 4;
export const FLAG_BRAKE = 8;
export const FLAG_REST = 16; // the sender has stopped moving: this is its last pose until it moves again

export const POSE_BYTES = 28; // op(1) mode(1) vehicle(1) flags(1) x y z (f32 x3) yaw pitch (i16 x2) vx vy vz (i16 x3) steer(i8) seq(u8)
export const SNAP_HEADER = 12; // op(1) count(1) tick(u16) serverTime ms (f64)
export const SNAP_ENTRY = 30; // id(u16) age(u8, x4 ms) + the pose's 27 bytes after its op

const ANGLE = 32767 / Math.PI; // i16 per radian
const SPEED = 100; // i16 per metre a second (so +-327 m/s)
const clamp16 = (v) => Math.max(-32767, Math.min(32767, Math.round(v)));
const wrap = (a) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;

// p: { mode, vehicle, flags, x, y, z, yaw, pitch, vx, vy, vz, steer, seq } -> ArrayBuffer(POSE_BYTES)
export function encodePose(p, buf = new ArrayBuffer(POSE_BYTES)) {
  const d = new DataView(buf);
  d.setUint8(0, OP_POSE);
  writePose(d, 1, p);
  return buf;
}
function writePose(d, o, p) {
  d.setUint8(o, Math.max(0, MODES.indexOf(p.mode)));
  d.setUint8(o + 1, p.vehicle == null ? 255 : Math.max(0, VEHICLES.indexOf(p.vehicle)));
  d.setUint8(o + 2, p.flags & 255);
  d.setFloat32(o + 3, p.x, true);
  d.setFloat32(o + 7, p.y, true);
  d.setFloat32(o + 11, p.z, true);
  d.setInt16(o + 15, clamp16(wrap(p.yaw) * ANGLE), true);
  d.setInt16(o + 17, clamp16(Math.max(-Math.PI / 2, Math.min(Math.PI / 2, p.pitch || 0)) * ANGLE), true);
  d.setInt16(o + 19, clamp16((p.vx || 0) * SPEED), true);
  d.setInt16(o + 21, clamp16((p.vy || 0) * SPEED), true);
  d.setInt16(o + 23, clamp16((p.vz || 0) * SPEED), true);
  d.setInt8(o + 25, Math.max(-127, Math.min(127, Math.round((p.steer || 0) * 127))));
  d.setUint8(o + 26, (p.seq || 0) & 255);
}
function readPose(d, o, out = {}) {
  const m = d.getUint8(o), v = d.getUint8(o + 1);
  out.mode = MODES[m] || 'walk';
  out.vehicle = v === 255 ? null : VEHICLES[v] || 'sedan';
  out.flags = d.getUint8(o + 2);
  out.x = d.getFloat32(o + 3, true);
  out.y = d.getFloat32(o + 7, true);
  out.z = d.getFloat32(o + 11, true);
  out.yaw = d.getInt16(o + 15, true) / ANGLE;
  out.pitch = d.getInt16(o + 17, true) / ANGLE;
  out.vx = d.getInt16(o + 19, true) / SPEED;
  out.vy = d.getInt16(o + 21, true) / SPEED;
  out.vz = d.getInt16(o + 23, true) / SPEED;
  out.steer = d.getInt8(o + 25) / 127;
  out.seq = d.getUint8(o + 26);
  return out;
}
// ArrayBuffer -> pose object, or null if it is not a well-formed pose
export function decodePose(buf) {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength !== POSE_BYTES) return null;
  const d = new DataView(buf);
  if (d.getUint8(0) !== OP_POSE || d.getUint8(1) >= MODES.length) return null;
  return readPose(d, 1);
}

// entries: [{ id, age (ms), pose bytes: Uint8Array(27) }] -> ArrayBuffer
export function encodeSnap(entries, serverTime, tick = 0) {
  const n = Math.min(255, entries.length);
  const buf = new ArrayBuffer(SNAP_HEADER + n * SNAP_ENTRY), d = new DataView(buf), u = new Uint8Array(buf);
  d.setUint8(0, OP_SNAP);
  d.setUint8(1, n);
  d.setUint16(2, tick & 0xffff, true);
  d.setFloat64(4, serverTime, true);
  for (let i = 0; i < n; i++) {
    const e = entries[i], o = SNAP_HEADER + i * SNAP_ENTRY;
    d.setUint16(o, e.id, true);
    d.setUint8(o + 2, Math.max(0, Math.min(255, Math.round(e.age / 4))));
    u.set(e.bytes, o + 3);
  }
  return buf;
}
// ArrayBuffer -> { tick, time, players: [{ id, age, ...pose }] } or null
export function decodeSnap(buf) {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < SNAP_HEADER) return null;
  const d = new DataView(buf);
  if (d.getUint8(0) !== OP_SNAP) return null;
  const n = d.getUint8(1);
  if (buf.byteLength !== SNAP_HEADER + n * SNAP_ENTRY) return null;
  const out = { tick: d.getUint16(2, true), time: d.getFloat64(4, true), players: [] };
  for (let i = 0; i < n; i++) {
    const o = SNAP_HEADER + i * SNAP_ENTRY;
    const p = readPose(d, o + 3, { id: d.getUint16(o, true), age: d.getUint8(o + 2) * 4 });
    out.players.push(p);
  }
  return out;
}

// Re-encode a validated pose into the 27 bytes a snapshot carries for it (servers use this after clamping).
export function poseBytes(p) {
  const buf = new ArrayBuffer(POSE_BYTES);
  writePose(new DataView(buf), 1, p);
  return new Uint8Array(buf, 1, POSE_BYTES - 1).slice();
}

// Room events anyone may start; a server relays only these kinds (see docs/PROTOCOL.md for each one's fields).
export const EVENT_KINDS = ['show', 'horn', 'emote', 'fx'];
// fx kinds: 1 = a fireworks show, a: [seed, x, y, z, yaw degrees] (src/fireworks.js planFromEvent, site 'auto')
export const FX_FIREWORKS = 1;
// the room's time of day (a client may map these onto its own sky; 'real' = Tokyo's actual time of day)
export const TIME_MODES = ['real', 'day', 'dusk', 'night'];
export const EMOTES = ['♪', '！', '？', '♥'];
// player colours, by index (a hello asks for one; a server may hand out another)
export const COLOURS = ['#ff8a3d', '#ffd23f', '#7bdff2', '#b388ff', '#ff6fae', '#7ee081', '#ff5252', '#4fc3f7', '#f4a261', '#c0f05a', '#e0e0ff', '#ffb3c7'];
export const NAME_MAX = 16;
// the hello's optional `av`: which avatar the player shows (an integer 0..AVATAR_SLOTS-1; each client maps it onto
// its own cast, src/avatars.js PICKABLE, and draws its default for one it does not know). Servers keep and relay it.
export const AVATAR_SLOTS = 16;
