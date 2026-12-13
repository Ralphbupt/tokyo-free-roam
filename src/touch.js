// Touch flight (触屏飞行): what phones and tablets play with. The left thumb is a joystick that appears where
// it lands (forward / back / sideways; pushed past its ring it boosts), any other finger drags the view round,
// two buttons on the right climb and sink. Forward follows the view (settings controls.flyPitchMove, on by
// default), so tilting the view down and pushing forward dives, as on the desktop. Buttons top right: the
// menu (the pause menu: settings, district, feedback, account), search (places and stations, as F), the
// rail map (as T), and Auto tour (tour.js: the self-driving car, for watching). Choosing a place in the
// search or a station on the map flies there by itself (any touch on the controls takes over again).
//
//   const touch = createTouch({ player, camera, looker, nav, tour, pause, mp, toWorld, colliders })   (main.js)
//   touch.begin()       the first tap on the start card, and every resume: the controls show (flight)
//   touch.update(dt)    after player.update: an automatic flight to a place moves the camera
//   touch.touring       true while Auto tour drives
//   touch.flyTo(place)  fly to a place of the current district (its metres, as nav.dest)
//
// Only on touch-only devices (start-screen.js device.touch), or with ?touch=1 on a desktop for testing.
import './touch.css';
import { device } from './start-screen.js';
import { t, tx, placeName } from './i18n.js';

if (device.touch) {
  document.documentElement.classList.add('touch-device');
  // no page zoom, pull-to-refresh or double-tap zoom anywhere in the game; iOS's own pinch gesture events too
  for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
}

const LOOK_X = 2.4, LOOK_Y = 1.8; // look.js counts per CSS pixel of finger travel (about 0.3° per pixel)
const R = 52; // px: the joystick's reach
const HINT_KEY = 'tokyo-roam.touchHint';

const ICON = {
  inspect: '<circle cx="12" cy="13" r="4"/><path d="M3 7h4l2-3h6l2 3h4v13H3z"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>',
  map: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/>',
  tour: '<path d="M5 15l1.6-5A2 2 0 0 1 8.5 8.6h7a2 2 0 0 1 1.9 1.4L19 15"/><rect x="3.5" y="15" width="17" height="4" rx="1.5"/><circle cx="7.5" cy="19.5" r="1.3"/><circle cx="16.5" cy="19.5" r="1.3"/>',
  up: '<path d="M6 15l6-6 6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
};
const svg = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;

export function createTouch({ player, camera, looker, nav, tour, pause, mp, toWorld, colliders }) {
  const canvas = document.getElementById('scene');
  const hud = document.getElementById('hud');
  let started = false, touring = false;
  const stick = (player.stick = { f: 0, r: 0, u: 0, boost: false }); // player.js adds it to the keys' axes
  const touch = { get touring() { return touring; }, stick };

  // ---------------------------------------------------------------- the controls
  const ui = document.createElement('div');
  ui.className = 'touch-ui';
  ui.hidden = true;
  const button = (cls, icon, key, fn, { caption = true } = {}) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `touch-btn ${cls}`;
    b.innerHTML = svg(icon);
    tx(b, () => t(key), 'ariaLabel');
    tx(b, () => t(key), 'title');
    if (caption) {
      const c = document.createElement('span');
      tx(c, () => t(key));
      b.append(c);
    }
    if (fn) b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    return b;
  };
  const top = document.createElement('div');
  top.className = 'touch-top';
  top.append(
    button('t-menu', 'menu', 'touch.menu', () => pause()),
    button('t-search', 'search', 'touch.search', () => openSearch()),
    button('t-map', 'map', 'touch.map', () => openMap()),
    button('t-tour', 'tour', 'touch.tour', () => startTour()),
  );
  const inspect = button('t-inspect', 'inspect', 'mecha.inspect', () => { takeOver(); mp.key('KeyG'); });
  top.append(inspect);
  // climb and sink: held down
  const updown = document.createElement('div');
  updown.className = 'touch-updown';
  const hold = (b, u) => {
    const on = (e) => { e.preventDefault(); b.setPointerCapture?.(e.pointerId); b.classList.add('on'); stick.u = u; takeOver(); };
    const off = () => { b.classList.remove('on'); if (stick.u === u) stick.u = 0; };
    b.addEventListener('pointerdown', on);
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, off);
  };
  const upBtn = button('t-up', 'up', 'touch.up', null, { caption: false });
  const downBtn = button('t-down', 'down', 'touch.down', null, { caption: false });
  hold(upBtn, 1);
  hold(downBtn, -1);
  updown.append(upBtn, downBtn);
  // the joystick: a ring at rest bottom left (where the thumb goes), and wherever the thumb lands in the left part
  const joy = document.createElement('div');
  joy.className = 'touch-joy';
  joy.innerHTML = '<i></i>';
  const knob = joy.firstChild;
  // the first-use hints (one per control, gone after a few seconds or once used)
  const hints = document.createElement('div');
  hints.className = 'touch-hints';
  const hint = (cls, key) => {
    const h = document.createElement('div');
    h.className = `touch-hint ${cls}`;
    tx(h, () => t(key));
    hints.append(h);
    return h;
  };
  hint('h-joy', 'touch.hint.move');
  hint('h-look', 'touch.hint.look');
  hint('h-updown', 'touch.hint.updown');
  hint('h-top', 'touch.hint.find');
  ui.append(joy, top, updown, hints);
  for (const ev of ['mousedown', 'mouseup', 'click', 'pointerdown']) top.addEventListener(ev, (e) => e.stopPropagation());
  hud.append(ui);

  // ---------------------------------------------------------------- fingers on the view
  // left part of the screen, lower two thirds: the joystick; anywhere else (or a second finger there): looking
  let joyFinger = null, lookFinger = null, pinch = null;
  const separation = () => Math.max(12, Math.hypot(lookFinger.x - pinch.x, lookFinger.y - pinch.y));
  const restAt = () => {
    const r = joy.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const inJoyZone = (x, y) => x < innerWidth * 0.45 && y > innerHeight * (innerWidth < innerHeight ? 0.42 : 0.3);
  canvas.addEventListener('pointerdown', (e) => {
    if (!started || touring || e.pointerType === 'mouse' || !player.active) return;
    e.preventDefault();
    canvas.setPointerCapture?.(e.pointerId);
    const rest = restAt();
    const inspecting = mp.isInspecting();
    if (inspecting && lookFinger && !pinch) {
      pinch = { id: e.pointerId, x: e.clientX, y: e.clientY };
    } else if (!joyFinger && (inspecting ? Math.hypot(e.clientX - rest.x, e.clientY - rest.y) < R : inJoyZone(e.clientX, e.clientY))) {
      joyFinger = { id: e.pointerId, x0: e.clientX, y0: e.clientY };
      joy.style.transform = `translate(${e.clientX - rest.x}px, ${e.clientY - rest.y}px)`;
      joy.classList.add('on');
      setKnob(0, 0);
      takeOver();
      used('joy');
    } else if (!lookFinger) {
      lookFinger = { id: e.pointerId, x: e.clientX, y: e.clientY };
      used('look');
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (pinch && lookFinger && mp.isInspecting()) {
      const finger = e.pointerId === pinch.id ? pinch : e.pointerId === lookFinger.id ? lookFinger : null;
      if (!finger) return;
      const before = separation();
      finger.x = e.clientX;
      finger.y = e.clientY;
      mp.zoomOrbit(Math.log(before / separation()) / 0.15);
      return;
    }
    if (joyFinger && e.pointerId === joyFinger.id) setKnob(e.clientX - joyFinger.x0, e.clientY - joyFinger.y0);
    else if (lookFinger && e.pointerId === lookFinger.id) {
      const dx = e.clientX - lookFinger.x, dy = e.clientY - lookFinger.y;
      lookFinger.x = e.clientX;
      lookFinger.y = e.clientY;
      if (auto) return; // (an automatic flight keeps its own view; a look does not stop it)
      looker.feed(dx * LOOK_X, dy * LOOK_Y);
    }
  });
  const lift = (e) => {
    if (joyFinger && e.pointerId === joyFinger.id) {
      joyFinger = null;
      joy.style.transform = '';
      joy.classList.remove('on', 'boost');
      setKnob(0, 0);
    }
    if (pinch?.id === e.pointerId) pinch = null;
    if (lookFinger?.id === e.pointerId) {
      lookFinger = pinch;
      pinch = null;
    }
  };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
  // (no long-press menu, magnifier or text selection on the view)
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  // the joystick's deflection: dead zone, a gentle curve for fine moves near the centre, boost past the ring
  function setKnob(dx, dy) {
    const d = Math.hypot(dx, dy), k = d > R ? R / d : 1;
    knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
    const m = Math.min(1, d / R), dead = 0.12;
    const g = m < dead ? 0 : Math.pow((m - dead) / (1 - dead), 1.4) / (m || 1);
    stick.r = dx / R * g * (d > R ? R / d : 1);
    stick.f = -dy / R * g * (d > R ? R / d : 1);
    stick.boost = d > R * 1.45;
    joy.classList.toggle('boost', stick.boost);
  }

  // ---------------------------------------------------------------- first-use hints
  let hintsLeft = 0;
  try { hintsLeft = Math.max(0, 2 - Number(localStorage.getItem(HINT_KEY) || 0)); } catch { hintsLeft = 1; }
  const seen = new Set();
  function used(what) {
    seen.add(what);
    if (seen.has('joy') && seen.has('look')) hints.classList.add('done');
  }
  function showHints() {
    if (!hintsLeft) return;
    hintsLeft = 0;
    try { localStorage.setItem(HINT_KEY, String(Number(localStorage.getItem(HINT_KEY) || 0) + 1)); } catch { /* private window */ }
    hints.classList.add('show');
    setTimeout(() => hints.classList.add('done'), 9000);
  }

  // ---------------------------------------------------------------- start, tour
  touch.begin = () => {
    if (touring) return; // (a resume during Auto tour: tour.js carries on)
    if (!started) {
      started = true;
      if (player.mode !== 'fly') player.mode = 'fly';
      showHints();
    }
    document.body.classList.add('touch-on');
    ui.hidden = false;
  };
  function startTour() {
    mp.endInspection();
    if (!tour || touring) return;
    cancelAuto();
    touring = true;
    ui.hidden = true;
    document.body.classList.remove('touch-on');
    releaseAll();
    tour.begin();
  }
  // tour.js's 自己飞 button: out of the car, a little above it, flying
  touch.endTour = () => {
    if (!touring) return;
    tour.end();
    touring = false;
    player.mode = 'fly';
    player.vel.set(0, 0, 0);
    player.pos.y = Math.max(player.pos.y, 40);
    touch.begin();
  };
  function releaseAll() {
    joyFinger = lookFinger = pinch = null;
    joy.style.transform = '';
    joy.classList.remove('on', 'boost');
    setKnob(0, 0);
    stick.u = 0;
    upBtn.classList.remove('on');
    downBtn.classList.remove('on');
  }

  // ---------------------------------------------------------------- search and map: choose, and fly there
  let destBefore = null;
  function openSearch() {
    releaseAll();
    hints.classList.add('done');
    destBefore = nav.dest;
    nav.openSearch();
    nav.input.focus(); // (iOS opens the keyboard only for a focus inside the tap itself)
  }
  function openMap() {
    releaseAll();
    hints.classList.add('done');
    destBefore = nav.dest;
    nav.openMap();
    addMapClose();
  }
  // a close button on the search box and the big map (there is no Esc on a phone)
  const closer = (fn) => {
    const b = button('touch-close', 'close', 'touch.close', fn, { caption: false });
    b.addEventListener('mousedown', (e) => e.stopPropagation());
    return b;
  };
  document.getElementById('search').append(closer(() => nav.closeSearch(null)));
  let mapClose = false;
  function addMapClose() {
    if (mapClose || !nav.mapEl) return;
    mapClose = true;
    nav.mapEl.append(closer(() => nav.closeMap(null)));
  }
  // nav calls onClose after setting the destination: a new one is flown to
  const closed = nav.onClose;
  nav.onClose = () => {
    closed();
    if (started && !touring && nav.dest && nav.dest !== destBefore) touch.flyTo(nav.dest);
  };

  // ---------------------------------------------------------------- the automatic flight to a place
  // Up to a cruising height clear of everything under the way, across, and down to a spot a little short
  // of the place and above it, looking at it. Eased in and out; 3 to 12 s whatever the distance.
  let auto = null;
  const smooth = (u) => u * u * (3 - 2 * u);
  // the height of the tallest thing at (x, z) within r metres (buildings: colliders), to 40 m
  function heightAt(x, z, r = 12) {
    if (!colliders.hit(x, z, 0.5, 900, r)) return 0;
    let lo = 0, hi = 900;
    for (let i = 0; i < 9; i++) {
      const mid = (lo + hi) / 2;
      if (colliders.hit(x, z, mid, 900, r)) lo = mid;
      else hi = mid;
    }
    return hi;
  }
  touch.flyTo = (place) => {
    mp.endInspection();
    const tgt = toWorld(place.x, place.z), p0 = player.pos.clone();
    const dx = tgt.x - p0.x, dz = tgt.z - p0.z, dist = Math.hypot(dx, dz);
    const th = place.h || 0; // the place's own height (a tower), or the street
    // where to stop: back from the place towards where we came from, high enough to see it whole
    const back = Math.max(220, Math.min(480, th * 1.1 + 100));
    const ux = dist > 1 ? dx / dist : 0, uz = dist > 1 ? dz / dist : 1;
    const ex = tgt.x - ux * back, ez = tgt.z - uz * back;
    let ey = Math.max(110, th * 0.55 + 40); // (a low place from about 25° above it: the place and around it)
    while (ey < 900 && colliders.hit(ex, ez, ey - 12, ey + 12, 14)) ey += 20; // (never stop inside a building)
    // the cruise: over the tallest thing along the way
    let peak = 0;
    for (let i = 1; i < 40; i++) {
      const u = i / 40;
      peak = Math.max(peak, heightAt(p0.x + (ex - p0.x) * u, p0.z + (ez - p0.z) * u));
    }
    const cruise = Math.max(p0.y, ey, peak + 35, Math.min(420, 60 + dist * 0.18));
    auto = {
      p0, ex, ey, ez, cruise, t: 0, T: Math.max(3, Math.min(12, 2 + Math.hypot(ex - p0.x, ez - p0.z) / 160)),
      look: { x: tgt.x, y: th * 0.5, z: tgt.z }, name: place, yaw0: player.yaw, pitch0: player.pitch,
    };
    player.mode = 'fly';
    player.vel.set(0, 0, 0);
  };
  function cancelAuto() {
    if (!auto) return;
    auto = null;
    player.vel.set(0, 0, 0);
  }
  function takeOver() { cancelAuto(); }
  touch.cancelFlight = cancelAuto;
  touch.flying = () => !!auto;
  const wrap = (a) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
  touch.update = (dt) => {
    inspect.hidden = mp.ride !== 'mecha' || player.mode !== 'fly';
    inspect.classList.toggle('on', mp.isInspecting());
    if (!auto || touring) return;
    if (!player.active) return; // (paused: the flight waits)
    const a = auto;
    a.t = Math.min(a.T, a.t + dt);
    const u = a.t / a.T, s = smooth(u);
    // height: up to the cruise quickly, along, then down to the end (an arc, never under the cruise mid-way)
    const climb = smooth(Math.min(1, u / 0.3)), fall = smooth(Math.max(0, (u - 0.65) / 0.35));
    const y = a.p0.y + (a.cruise - a.p0.y) * climb + (a.ey - a.cruise) * fall;
    player.pos.set(a.p0.x + (a.ex - a.p0.x) * s, y, a.p0.z + (a.ez - a.p0.z) * s);
    // the view: turns to face the place early on, looking down at it more as it comes closer
    const lx = a.look.x - player.pos.x, lz = a.look.z - player.pos.z, ly = a.look.y - player.pos.y;
    const yaw = Math.atan2(lx, -lz), pitch = Math.max(-1.2, Math.min(0.2, Math.atan2(ly, Math.hypot(lx, lz))));
    const k = smooth(Math.min(1, u / 0.25));
    player.yaw = a.yaw0 + wrap(yaw - a.yaw0) * k;
    player.pitch = a.pitch0 + (pitch - a.pitch0) * k;
    player.vel.set(0, 0, 0);
    camera.position.copy(player.pos);
    camera.rotation.set(player.pitch, -player.yaw, 0, 'YXZ');
    if (a.t >= a.T) {
      auto = null;
      // there: the route and the beam go, and the HUD says so (as nav does on arrival)
      const name = nav.dest;
      if (name) {
        nav.setDestination(null);
        nav.arrived = 4;
        nav.arrivedName = placeName(name);
      }
    }
  };
  return touch;
}
