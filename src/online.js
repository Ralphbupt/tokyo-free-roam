// What the start screen, the HUD and the menus need to know about the server, in one place (no imports
// but net.js, so any module may read it without import cycles). auth.js fills it in from /api/status and
// the session; listeners hear every change.
//
//   online.server       a room server is configured (net.js roomUrl): online play, sign-in and feedback possible
//   online.requireAuth  the server lets only signed-in players into rooms (REQUIRE_AUTH): guests play solo
//   online.signin       sign-in is offered (a Google client id, or the local mock)
//   online.feedback     POST /api/feedback is available
//   online.signedIn     this browser holds a live session
//   online.loaded       /api/status has answered (or failed)
import { roomUrl } from './net.js';

export const online = { server: !!roomUrl(), requireAuth: false, signin: false, feedback: false, signedIn: false, loaded: false };
const listeners = [];
export function onOnline(fn) {
  listeners.push(fn);
}
export function setOnline(patch) {
  let changed = false;
  for (const [k, v] of Object.entries(patch)) if (online[k] !== v) { online[k] = v; changed = true; }
  if (changed) for (const fn of listeners) fn(online);
}
// the truth for the start screen: 'offline' (no server), 'solo' (sign-in required, not signed in), 'online'
export const onlineMode = () => (!online.server ? 'offline' : online.requireAuth && !online.signedIn ? 'solo' : 'online');
