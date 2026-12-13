// Looking around, as PC games do it: the mouse is captured on a click (raw movement where the browser
// offers it, so the system's pointer acceleration does not bend the aim), released with Esc. Without a
// capture (some browsers, or a trackpad user who prefers it) dragging with the left or right button looks.
// The wheel (or a two-finger scroll on a trackpad) zooms: the camera arm on foot (in to first person), the
// chase distance in a car, and the flight speed in the air. Optional: look with the arrow keys, and the
// gamepad's right stick. Everything is turned into radians here and handed to the player once per frame.
//
//   const look = createLook({ canvas, player, camera, isBusy })
//   look.lock()            ask for the mouse (on a click / Enter / Space)
//   look.update(dt)        once per frame, before player.update(dt)
//   look.feed(dx, dy)      mouse counts, as a mousemove would give them (tests)
//
// The base rate is 0.0022 radians per count (about 0.13°), times the settings' horizontal / vertical
// sensitivity, times the lens: zoomed-in views turn slower (tan(fov/2) / tan(35°)), so the scene slides
// past at the same speed whatever the lens.

import { settings } from './settings.js';
import { t, tx } from './i18n.js';

const BASE = 0.0022;
const SPIKE = 1500; // counts in one event: more is a glitch (some browsers send one huge jump after locking)
const TAN35 = Math.tan((35 * Math.PI) / 180);

export function createLook({ canvas, player, camera, orbit, zoomOrbit, isBusy = () => false }) {
  let pending = { x: 0, y: 0 }; // counts not yet applied
  let smoothed = { x: 0, y: 0 };
  let skipNext = false;
  let dragButton = -1;
  let trackpad = false; // guessed from the wheel: fractional or sideways scrolling
  let toastTimer = 0;
  const locked = () => document.pointerLockElement === canvas;

  // a small notice at the bottom of the screen (zoom, flight speed)
  const toast = document.createElement('div');
  toast.className = 'look-toast';
  document.getElementById('hud')?.append(toast);
  const say = (text) => {
    toast.textContent = text;
    toast.classList.add('show');
    toastTimer = 1.2;
  };
  // the hint shown while the mouse is free and the game is running
  const hint = document.createElement('div');
  hint.className = 'look-hint';
  tx(hint, () => t('look.hint'));
  document.getElementById('hud')?.append(hint);

  async function lock() {
    if (locked() || !canvas.requestPointerLock) return;
    try {
      // raw mouse movement where supported (Chrome, Edge); others refuse the option: then a plain lock
      await canvas.requestPointerLock({ unadjustedMovement: true });
    } catch {
      try {
        await canvas.requestPointerLock();
      } catch {
        /* refused (embedded browser, no gesture): dragging still looks */
      }
    }
  }
  document.addEventListener('pointerlockchange', () => {
    skipNext = locked(); // the first movement after locking can be a jump across the screen
    pending.x = pending.y = 0;
    dragButton = -1;
  });

  canvas.addEventListener('mousedown', (e) => {
    if (locked()) return;
    if (e.button === 0 || e.button === 2) dragButton = e.button;
    if (e.button === 1) player.lookBack = true; // middle button: look behind (driving)
    e.preventDefault(); // no text selection, no browser drag gestures
  });
  window.addEventListener('mousedown', (e) => {
    if (locked() && e.button === 1) player.lookBack = true;
  });
  window.addEventListener('mouseup', (e) => {
    if (e.button === dragButton) dragButton = -1;
    if (e.button === 1) player.lookBack = false;
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('blur', () => {
    dragButton = -1;
    player.lookBack = false;
    pending.x = pending.y = 0;
  });
  window.addEventListener('mousemove', (e) => {
    if (!player.active || isBusy()) return;
    if (!locked() && dragButton < 0) return;
    if (skipNext) {
      skipNext = false;
      return;
    }
    feed(e.movementX, e.movementY);
  });
  function feed(dx, dy) {
    if (Math.abs(dx) > SPIKE || Math.abs(dy) > SPIKE) return;
    pending.x += dx;
    pending.y += dy;
  }

  // the wheel: zoom (pinch on a trackpad arrives as a wheel with ctrlKey; the page must not zoom)
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!player.active || isBusy()) return;
    if (e.deltaX !== 0 || (e.deltaMode === 0 && Math.abs(e.deltaY) < 40 && e.deltaY % 1 !== 0)) trackpad = true;
    const steps = Math.max(-3, Math.min(3, (e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY) / 100)); // + = away / slower
    if (zoomOrbit?.(steps)) return;
    const msg = player.zoom(steps);
    if (msg) say(msg);
  }, { passive: false });

  function update(dt) {
    const c = settings().controls;
    if (toastTimer > 0 && (toastTimer -= dt) <= 0) toast.classList.remove('show');
    hint.classList.toggle('show', player.active && !locked() && !isBusy());
    if (isBusy()) {
      pending.x = pending.y = 0;
      return;
    }
    // what came in from the mouse since the last frame, optionally smoothed (time constant in seconds)
    let mx = pending.x, my = pending.y;
    pending.x = pending.y = 0;
    if (c.smooth > 0) {
      smoothed.x += mx;
      smoothed.y += my;
      const take = 1 - Math.exp(-dt / Math.max(0.005, c.smooth));
      mx = smoothed.x * take;
      my = smoothed.y * take;
      smoothed.x -= mx;
      smoothed.y -= my;
    } else smoothed.x = smoothed.y = 0;
    const lens = c.fovScale ? Math.tan(((camera.fov || 70) * Math.PI) / 360) / TAN35 : 1;
    const boost = trackpad ? c.trackpadBoost : 1;
    let yaw = mx * BASE * c.sensX * lens * boost;
    let pitch = -my * BASE * c.sensY * lens * boost * (c.invertY ? -1 : 1);
    // keyboard look (arrow keys, when that option is on) and the gamepad's right stick: rates, so times dt
    const k = (code) => (player.active && player.key(code) ? 1 : 0);
    const kx = k('LookRight') - k('LookLeft'), ky = k('LookUp') - k('LookDown');
    const pad = player.active ? player.padLook(c.padDead) : null;
    const rate = 2.2 * lens; // rad/s at full deflection
    yaw += (kx * c.sensX + (pad ? pad.x * c.padSens : 0)) * rate * dt;
    pitch += (ky * c.sensY * (c.invertY ? -1 : 1) - (pad ? pad.y * c.padSens * (c.invertY ? -1 : 1) : 0)) * rate * dt;
    if ((yaw || pitch) && !orbit?.(yaw, pitch)) player.lookBy(yaw, pitch, c.driveSens);
  }

  return { lock, update, feed, locked, get trackpad() { return trackpad; } };
}
