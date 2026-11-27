// Tour mode (观光模式 / Auto tour): on phones and tablets the "Auto tour" button of touch flight (touch.js)
// starts it, for watching rather than playing. The player rides a car that drives itself around the district's landmark (autodrive.js's Route and
// Pilot, the film's driver, steering the player's own car through player.autopilot), filmed by the chase
// camera. One finger drags the view round (look.js's orbit); a button switches to a slow aerial orbit of the
// landmark and back. Buttons: aerial / street, settings, feedback, another district (the language switch is
// the HUD's); with touch flight (opts.fly): fly myself, aerial / street, the menu. Desktop: ?tour=1.
//
//   const tour = createTour({ ... })   (main.js)
//   tour.begin()        put the car on the road near the landmark and set off (on the first tap)
//   tour.camera(dt)     after player.update: the aerial camera, and a wider lens in portrait
//   tour.hold           true while a menu or dialog is open: the car pulls up and waits
//   tour.running        between begin() and end()
//   tour.end()          out of the car and the tour's buttons gone (touch.js: back to flying)
import './tour.css';
import { Route, Pilot } from './autodrive.js';
import { t, tx } from './i18n.js';
import { openSettings, settingsOpen } from './settings.js';
import { openFeedback, feedbackOpen, feedbackAvailable } from './feedback.js';
import { onOnline } from './online.js';

const AROUND = 700; // m: the drive keeps to the streets within this distance of the landmark
const TOUCH_LOOK = 2.2; // look.js counts per CSS pixel of finger travel

// The district's landmark: Tokyo Tower or Skytree where the district has them, else its tallest pinned building.
export function landmarkOf(city) {
  const towers = (city.towers || []).map((tw) => ({ x: tw.x, z: tw.z, h: /sky/i.test(tw.id) ? 634 : 333, id: tw.id }));
  if (towers.length) return towers.sort((a, b) => b.h - a.h)[0];
  const list = (city.landmarks || []).slice().sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || b.h - a.h);
  return list[0] ? { x: list[0].x, z: list[0].z, h: list[0].h, id: list[0].id } : { x: 0, z: 0, h: 150, id: 'centre' };
}

export function createTour({ player, camera, canvas, looker, city, graph, traffic, placeCar, resetCar, scaleLights, fly, menu }) {
  const lm = landmarkOf(city);
  let route = null, pilot = null, stuckT = 0, aerial = false, angle = 0, tilt = 0.42, started = false;
  const tour = { hold: false, get aerial() { return aerial; }, get running() { return started; }, landmark: lm };

  // ---- the drive
  const near = graph.nodes.filter((n) => n.out.length && Math.hypot(n.x - lm.x, n.z - lm.z) < AROUND);
  const pool = near.length > 20 ? near : graph.nodes.filter((n) => n.out.length);
  const pickNode = (from) => {
    for (let k = 0; k < 40; k++) {
      const n = pool[Math.floor(Math.random() * pool.length)];
      if (!from || Math.hypot(n.x - from.x, n.z - from.z) > 260) return n;
    }
    return pool[Math.floor(Math.random() * pool.length)];
  };
  // a new route: from where the last one ends (through its last street, so it never begins with a U-turn),
  // or from the car, on through three far-apart corners near the landmark
  function plan() {
    const v = player.vehicle;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const pts = [];
        const last = route && attempt < 3 ? route.des.at(-1) : null;
        if (last) pts.push([last.from.x, last.from.z], [last.to.x, last.to.z]);
        else pts.push([v.x, v.z]);
        let at = { x: pts.at(-1)[0], z: pts.at(-1)[1] };
        for (let i = 0; i < 3; i++) {
          const n = pickNode(at);
          pts.push([n.x, n.z]);
          at = n;
        }
        const r = new Route(graph, pts, { pace: 0.9 });
        if (r.n < 80) continue;
        route = r;
        pilot = new Pilot(r);
        pilot.i = r.nearest(v.x, v.z, 0, r.n); // where the car is along it (not only near the start)
        return true;
      } catch { /* no way by road between those corners: pick others */ }
    }
    return false;
  }
  const STOP = { f: 0, r: 0, handbrake: true, boost: false };
  function drive(v, dt) {
    if (tour.hold || !pilot) return STOP;
    if (pilot.i > route.n - 70) plan(); // nearly at the end: on to the next corners without stopping
    const input = pilot.input(v, traffic, traffic.time, dt);
    // stuck for long (a jam the driver cannot clear, a wall): back on the road and a fresh route
    stuckT = Math.abs(v.speed) < 0.3 ? stuckT + dt : 0;
    if (stuckT > 14) {
      stuckT = 0;
      resetCar();
      route = null;
      plan();
    }
    return input;
  }

  tour.begin = () => {
    if (started) return;
    started = true;
    document.body.classList.add('tour');
    if (!placeCar(lm.x, lm.z)) placeCar(player.pos.x, player.pos.z);
    player.view = 'chase';
    player.autopilot = drive;
    plan();
    bar.hidden = false;
  };
  tour.end = () => {
    if (!started) return;
    started = false;
    if (aerial) setAerial(false);
    document.body.classList.remove('tour');
    bar.hidden = true;
    player.autopilot = null;
    route = pilot = null;
    finger = null;
    const v = player.vehicle;
    if (v) {
      if (!player.exit()) { player.vehicle = null; player.mode = 'walk'; }
      player.pos.set(v.x, (v.y || 0) + 30, v.z); // (flying away from the car, above it)
    }
    camera.fov = 70;
    camera.updateProjectionMatrix();
    scaleLights?.();
  };

  // ---- the cameras
  tour.camera = (dt) => {
    if (!started) return;
    tour.hold = settingsOpen() || feedbackOpen() || !player.active; // (paused, or a menu open: the car waits)
    const portrait = camera.aspect < 1;
    if (aerial) {
      if (!tour.hold) angle += dt * 0.05; // a slow turn round the landmark
      const R = Math.max(520, Math.min(1300, lm.h * 2.6)) * (portrait ? 1.35 : 1);
      const y = lm.h * 0.55 + R * Math.tan(tilt);
      camera.position.set(lm.x + Math.sin(angle) * R, y, lm.z + Math.cos(angle) * R);
      camera.lookAt(lm.x, lm.h * 0.42, lm.z);
      camera.fov = 50;
      player.pos.copy(camera.position); // (the HUD's height and the city's level of detail follow the camera)
    }
    // portrait: a wider lens, so the street is not a slot (the chase camera sets its own each frame)
    if (portrait) camera.fov = Math.min(100, (2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) / Math.pow(camera.aspect, 0.7)) * 180) / Math.PI);
    camera.updateProjectionMatrix();
  };
  function setAerial(on) {
    aerial = on;
    if (on) {
      const v = player.vehicle || player.pos;
      angle = Math.atan2(v.x - lm.x, v.z - lm.z); // from the side the car is on
    } else player.driveCam?.reset();
    airBtn.textContent = t(aerial ? 'tour.street' : 'tour.air');
    scaleLights?.();
  }

  // ---- one finger looks round (the chase camera's orbit, via look.js; the aerial view turns)
  let finger = null;
  canvas.style.touchAction = 'none';
  canvas.addEventListener('pointerdown', (e) => {
    if (!started || e.pointerType === 'mouse') return; // (a mouse drags through look.js already)
    finger = { id: e.pointerId, x: e.clientX, y: e.clientY };
    canvas.setPointerCapture?.(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!finger || e.pointerId !== finger.id) return;
    const dx = e.clientX - finger.x, dy = e.clientY - finger.y;
    finger.x = e.clientX;
    finger.y = e.clientY;
    if (aerial) {
      angle -= dx * 0.006;
      tilt = Math.max(0.12, Math.min(1.0, tilt + dy * 0.003));
    } else looker.feed(dx * TOUCH_LOOK, dy * TOUCH_LOOK);
  });
  const lift = (e) => { if (finger && e.pointerId === finger.id) finger = null; };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
  // a mouse (desktop ?tour=1) turns the aerial view too
  let mouseDown = false;
  canvas.addEventListener('mousedown', () => (mouseDown = true));
  window.addEventListener('mouseup', () => (mouseDown = false));
  window.addEventListener('mousemove', (e) => {
    if (aerial && mouseDown && started) {
      angle -= e.movementX * 0.006;
      tilt = Math.max(0.12, Math.min(1.0, tilt + e.movementY * 0.003));
    }
  });

  // ---- the buttons
  const bar = document.createElement('div');
  bar.className = 'tour-bar';
  bar.hidden = true;
  const button = (key, fn, cls = '') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    if (key) tx(b, () => t(key));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      fn();
    });
    bar.append(b);
    return b;
  };
  if (fly) button('tour.fly', fly, 'tour-main'); // (touch flight: back to flying, the menu has the rest)
  const airBtn = button(null, () => setAerial(!aerial), fly ? '' : 'tour-main');
  tx(airBtn, () => t(aerial ? 'tour.street' : 'tour.air'));
  if (menu) button('touch.menu', menu);
  else button('tour.settings', () => openSettings());
  const fbBtn = menu ? { hidden: true } : button('tour.feedback', () => openFeedback());
  if (!menu) button('tour.district', () => {
    const u = new URL(location.href);
    u.searchParams.delete('area');
    location.href = u;
  });
  const hint = document.createElement('div');
  hint.className = 'tour-hint';
  tx(hint, () => t('tour.hint'));
  for (const ev of ['mousedown', 'mouseup', 'pointerdown']) bar.addEventListener(ev, (e) => e.stopPropagation());
  document.getElementById('hud').append(bar, hint);
  const drawEntries = () => (fbBtn.hidden = menu ? true : !feedbackAvailable());
  drawEntries();
  onOnline(drawEntries);
  return tour;
}
