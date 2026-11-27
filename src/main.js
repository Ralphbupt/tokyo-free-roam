import * as THREE from 'three';
import { env, setNight, skyMaterial, bakeClouds, bakeStreetLight } from './shaders.js';
import { buildCity } from './city.js';
import { Colliders } from './collide.js';
import { Player } from './player.js';
import { Cars, parkCars } from './cars.js';
import { RoadGraph, Traffic } from './traffic.js';
import { Vehicle, LINEUP } from './drive.js';
import { CarRig } from './car-rig.js';
import { DriveSim, keepLeftLane } from './autodrive.js';
import { PLAYER_VIEWS, VIEW_NAMES } from './drive-cam.js';
import { Nav } from './nav.js';
import { Trees, preloadTreeAtlases } from './trees.js';
import { SunShadow } from './shadows.js';
import { LightShow } from './lightshow.js';
import { addRoofDetails } from './roofs.js';
import { addSurroundings } from './surroundings.js';
import { addFarCity } from './far-city.js';
import { addTowers, towerColliders } from './towers.js';
import { Surfaces } from './surfaces.js';
import { Obstacles } from './obstacles.js';
import { GameAudio } from './audio.js';
import { People } from './people.js';
import { Pedestrians } from './pedestrians.js';
import { loadLandmarkModels, placeLandmarks } from './landmarks.js';
import { addBridgeStructures } from './bridges.js';
import { addRails } from './rails.js';
import { Director } from './director.js';
import { createDirectorUI } from './director-ui.js';
import { createRecorder } from './recorder.js';
import { createPost } from './post.js';
import { Labels } from './labels.js';
import { Transit, loadTransit } from './transit.js';
import { placeDrones, useCityLasers } from './showfx.js';
import { planFromEvent } from './fireworks.js';
import { Fireworks } from './fireworks-view.js';
import { FestivalRunner, duskAfterSunset, festivalLine, festivalNow, festivalPlaces, nearestFestival, setDusk, setFestivalClock, watchPose } from './festival.js';
import { sunTimes } from './astro.js';
import { addSigns } from './signs.js';
import { planStreet, addStreetFurniture, parkedCars } from './street-furniture.js';
import { planLots, addStreetGround } from './street-ground.js';
import { addTrains } from './trains.js';
// online play, start screen, settings and sign-in (all optional: see docs/PROTOCOL.md)
import { device, chooseArea, trackedFetch, fetchBinary, showReady } from './start-screen.js';
import { DRIVING, setPreset, settings, onSettings, remapKey, applyEngine, openSettings, settingsOpen, onSettingsClose, skipFrame, speedText, setSetting, keyName } from './settings.js';
import { setFeedbackContext } from './feedback.js'; // (first of the UI modules: it starts keeping console errors)
import { createPauseMenu } from './pause-menu.js';
import { createTour } from './tour.js';
import { createSky, applyUrl } from './sky.js';
import { createWeatherFeed, WEATHER_SOURCE_DEFAULT } from './weather.js';
import './auth.js';
import { createMultiplayer } from './multiplayer.js';
import { createLook } from './look.js';
import { t, tx, onLang, progress, placeName } from './i18n.js'; // every visible string: src/i18n.js
import { langSwitch } from './start-screen.js';
import { gpuTimer, autoTune } from './perf.js';

const $ = (id) => document.getElementById(id);
const canvas = $('scene');
const overlay = $('overlay');
const overlayTitle = $('overlay-title');
const overlayText = $('overlay-text');
// What the overlay card says, kept so a language switch can say it again: ['load', key] | ['progress', msg]
// | ['ready'] | ['paused'] | ['failed', message]
let card = ['load', 'load.prep'];
let areaKey = null;
function showCard(next = card) {
  card = next;
  const [kind, arg] = card;
  if (kind === 'load') overlayText.textContent = t(arg);
  else if (kind === 'progress') overlayText.textContent = progress(arg);
  else if (kind === 'ready' && device.tour) {
    overlayTitle.textContent = t(`d.${areaKey}`);
    overlayText.textContent = t('ready.tour'); // (Tour mode: a tap starts the self-driving car)
  } else if (kind === 'ready') {
    overlayTitle.textContent = t(`d.${areaKey}`);
    overlayText.replaceChildren(t('ready.click'), document.createElement('br'));
    const sub = document.createElement('span'), k = document.createElement('kbd');
    sub.className = 'sub';
    k.textContent = 'Enter';
    const [before, after] = t('ready.enter').split('{k}');
    sub.append(before, k, after);
    if (DRIVING) overlayText.append(sub);
  } else if (kind === 'paused') {
    overlayTitle.textContent = t('pause.title');
    overlayText.textContent = t('pause.click');
  } else if (kind === 'failed') {
    overlayTitle.textContent = t('load.failed');
    overlayText.textContent = arg;
  }
}
if (!overlay.classList.contains('picking')) overlayTitle.textContent = t('load.title');
showCard();
onLang(() => {
  if (card[0] === 'load' || card[0] === 'progress') overlayTitle.textContent = overlay.classList.contains('picking') ? overlayTitle.textContent : t('load.title');
  if (!overlay.classList.contains('picking')) showCard();
});

if (!device.webgl2) throw new Error('WebGL 2 is not available'); // start-screen.js has said so on the overlay
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' }); // edges are smoothed in post.js, where the scene is drawn
// Phones and small machines draw fewer pixels; and no window gets more than graphics.maxPixels (settings.js)
// real pixels: the scene itself is never drawn with more than 3.2 million (quality.cap below), so a 4K
// screen at 2x (8.3 million) only paid for enlarging it, in the last pass and in the browser's compositing.
const pixelRatioNow = () => Math.min(window.devicePixelRatio || 1, device.lowEnd ? 1.25 : 2,
  Math.sqrt((settings().graphics?.maxPixels || 5.2e6) / Math.max(1, window.innerWidth * window.innerHeight)));
let pixelRatio = pixelRatioNow();
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
bakeClouds(renderer);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.4, 20000);
const post = createPost(renderer, scene, camera); // glow, highlights, grading; and motion blur for recordings

const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), skyMaterial());
sky.scale.setScalar(9000);
sky.renderOrder = 1000; // the last of the opaque things: on the far plane, shaded only where nothing else is (shaders.js skyMaterial)
sky.frustumCulled = false;
scene.add(sky);

let world = null; // { stats, lights, trees }
let player = null;
let city = null;
let nightTarget = 0;
let directorUI = null; // the shot-design panel (B)
let recorder = null; // records a shot to video, frame by exact frame (Z in the shot panel)
let nav = null; // minimap, search, route
let labels = null; // names over the landmarks (labels.js)
let transit = null; // the railway and subway network (transit.js), loaded after the city is up
let trees = null;
let street = null; // lamp posts, signals, poles and wires... (street-furniture.js)
let shadow = null;
let people = null; // draws passers-by and the player's figure
const crowd = []; // everyone to draw this frame
let peds = null; // passers-by (simulation only; people draws them)
const movers = [], yieldTo = [];
const myCar = { x: 0, y: 0, z: 0, h: 0, v: 0 }, myFeet = { x: 0, y: 0, z: 0 }, pedFocus = { x: 0, y: 0, z: 0 };
const audio = new GameAudio(); // silent until the first click (browsers require a gesture)
let lastThud = 0;
let lightShow = null;
let mp = null; // other players and what the room shares (multiplayer.js); offline without a server
let looker = null; // mouse capture, look, wheel zoom, arrow-key and right-stick look (look.js)
let skyCtl = null; // the real Tokyo sky: time, sun, moon, weather (sky.js)
let tour = null; // Tour mode on phones and tablets, or ?tour=1 (tour.js): a self-driving car, no keyboard needed
const aim = new THREE.Vector3();
// Fire a ball of light where the camera is looking; the show only reads at night, so night falls with the first shot.
function fireLight(from, dir) {
  if (!lightShow || (!from && !player.active)) return;
  if (!from) mp?.shareShow(camera.position, camera.getWorldDirection(aim)); // G starts it for the whole room
  if (from) aim.copy(dir);
  if (lightShow.fire(from || camera.position, from ? aim : camera.getWorldDirection(aim))) {
    nightTarget = 1;
    skyCtl?.showNight(60); // (in the real sky by day: night for the show, then the real sky again)
    audio.fire();
    if (!lightShow.formation) {
      // the drones write TOKYO, then 東京, about a kilometre ahead in open sky, facing whoever fired
      // (placeDrones in showfx.js keeps the words clear of Tokyo Tower, Skytree and the tall towers)
      const yaw = (Math.atan2(aim.x, -aim.z) * 180) / Math.PI, pitch = (Math.asin(Math.max(-1, Math.min(1, aim.y))) * 180) / Math.PI;
      const p = from || camera.position, plan = placeDrones(city, [p.x, p.y, p.z], yaw, pitch, { fov: camera.fov, aspect: camera.aspect });
      lightShow.startDrones(plan, env.uTime.value + 5);
    }
  }
}
// K: a fireworks show (fireworks.js) about 900 m ahead, a different one each time; night falls for it
let showSeed = 1;
// remote: { seed, at: [x, y, z], yaw } when another player in the room fired it (the same show for everyone)
function fireFireworks(remote) {
  if (!lightShow || (!remote && !player.active)) return;
  nightTarget = 1;
  skyCtl?.showNight(60);
  camera.getWorldDirection(aim);
  const p = remote ? remote.at : [camera.position.x, camera.position.y, camera.position.z];
  const yaw = remote ? remote.yaw : (Math.atan2(aim.x, -aim.z) * 180) / Math.PI;
  const seed = remote ? remote.seed : showSeed++;
  if (!remote) mp?.shareFireworks(seed, p, yaw);
  lightShow.fireworks.start(planFromEvent({ site: 'auto', shells: 'show', seed, seconds: 45 }, p, yaw));
}
// the evening's fireworks festivals (festival.js): on the world's clock, the same for everyone; they never
// change the time of day, and are off while a shot plays or records
let festival = null;
let festRow = null;
// what the festivals need from the sky and the settings: the 夜晚 preset (demo programme outside the
// evening), rain (called off), the time-lapse speed, the language
function festOpts() {
  // (rain: the weather the sky is going to, forced or reported; the sky fades into it over 90 s, the call is at once)
  const st = skyCtl?.state(), k = (st?.override || st?.feed)?.kind;
  return { demo: st?.mode === 'night', rain: k === 'rain' || k === 'thunder', speed: st?.speed ?? 1, lang: settings().lang };
}
// Go and watch the nearest festival (on now, or next): fly to its viewing spot, or the edge of the district
// facing it. For the start screen / pause menu ("去看花火"); returns what nearestFestival() says, or null.
function goWatchFireworks() {
  if (!city || !player) return null;
  const n = nearestFestival(city.meta.key, festivalNow(), festOpts());
  if (!n || player.mode === 'drive') return n;
  const pose = watchPose(city.meta, n);
  player.mode = 'fly';
  player.pos.set(pose.x, pose.y, pose.z);
  player.yaw = pose.yaw;
  player.pitch = pose.pitch;
  return n;
}
let cars = null; // car meshes
let traffic = null; // self-driving cars
const loose = []; // cars the player has driven (and maybe left somewhere)
const nearby = []; // scratch list

// The closest car the player could get into from where they stand.
function carInReach() {
  const p = player.pos, feet = p.y - 1.7;
  let best = null, bd = 4.6 * 4.6;
  for (const v of loose) {
    const d = (v.x - p.x) ** 2 + (v.z - p.z) ** 2;
    if (d < bd && Math.abs(v.y - feet) < 2.5) { bd = d; best = v; }
  }
  if (feet < 2.5)
    for (const c of cars.parkedNear(p.x, p.z, 4.6, nearby)) {
      const d = (c.x - p.x) ** 2 + (c.z - p.z) ** 2;
      if (d < bd) { bd = d; best = c; }
    }
  return best;
}
function enterCar() {
  if (player.mode !== 'walk') return;
  let car = carInReach();
  if (!car) return;
  if (!(car instanceof Vehicle)) {
    // a parked car comes off the kerb and becomes a real, driveable one
    cars.removeParked(car);
    car = new Vehicle(car.type, car.tint, car.x, car.z, car.h);
    loose.push(car);
  }
  player.enter(car);
}
// ---- getting straight into a car, and back onto the road
let carRig = null; // draws the one car seen up close (car-rig.js)
let lineup = -1; // which of LINEUP the N key gave last
const roadPose = { x: 0, y: 0, z: 0, h: 0 };
// The keep-left lane nearest (x, z) on a road at about height y, in the direction closest to heading h.
function laneNear(x, z, y, h) {
  let best = null, bd = Infinity;
  for (const e of traffic.graph.edges) {
    const p = e.pts;
    for (let i = 3; i < p.length; i += 3) {
      const ax = p[i - 3], az = p[i - 2], dx = p[i] - ax, dz = p[i + 1] - az, l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      const qx = ax + dx * t, qz = az + dz * t, qy = p[i - 1] + (p[i + 2] - p[i - 1]) * t;
      const d = (qx - x) ** 2 + (qz - z) ** 2 + 4 * (qy - y) ** 2 + (e.cls === 2 ? 30 : 0);
      if (d < bd) { bd = d; best = { e, s: e.cum[i / 3 - 1] + Math.sqrt(l2) * t }; }
    }
  }
  if (!best) return null;
  const { e } = best, g = traffic.graph;
  let pick = null;
  for (const de of [e.fwd, e.rev]) {
    if (!de) continue;
    const s = Math.max(4, Math.min(e.len - 4, de.forward ? best.s : e.len - best.s));
    g.pose(de, s, keepLeftLane(g, e, de.forward), roadPose);
    const turn = Math.abs(Math.atan2(Math.sin(roadPose.h - h), Math.cos(roadPose.h - h)));
    if (!pick || turn < pick.turn) pick = { ...roadPose, turn };
  }
  return pick;
}
// Clear the traffic out of the way of a car put down on the road.
function clearAround(x, z, r = 11) {
  for (const c of traffic.cars) if ((c.x - x) ** 2 + (c.z - z) ** 2 < r * r) c.done = true;
}
// N: a car of the lineup, waiting on the road nearest to where you are (or look), facing your way.
// at: { x, z } puts it on the road nearest there instead (Tour mode). Returns whether a car was placed.
function driveNow(at0) {
  if (!player) return false;
  const v0 = player.vehicle;
  let x = player.pos.x, z = player.pos.z, y = player.pos.y - 1.7, h = player.yaw;
  if (at0) { x = at0.x; z = at0.z; y = 0; }
  else if (v0) { x = v0.x; z = v0.z; y = v0.y; h = v0.h; }
  else if (player.mode === 'fly') {
    // the ground the camera looks at (or straight below)
    camera.getWorldDirection(aim);
    const reach = aim.y < -0.05 ? Math.min(player.pos.y / -aim.y, 900) : 0;
    x += aim.x * reach;
    z += aim.z * reach;
    y = 0;
  }
  const at = laneNear(x, z, y, h);
  if (!at) return false;
  if (v0) {
    player.exit() || (player.vehicle = null, player.mode = 'walk');
    const i = loose.indexOf(v0);
    if (v0.called && i >= 0) loose.splice(i, 1); // the last car called up goes away with it
  }
  lineup = (lineup + 1) % LINEUP.length;
  const pick = LINEUP[lineup];
  const car = new Vehicle(pick.type, pick.tint, at.x, at.z, at.h);
  car.y = at.y;
  car.called = pick.name;
  loose.push(car);
  clearAround(at.x, at.z);
  player.mode = 'walk';
  player.enter(car);
  return true;
}
// R: back on the road, facing along it, stopped (for a car stuck against a wall or turned round).
function resetCar() {
  const v = player && player.vehicle;
  if (!v) return;
  const at = laneNear(v.x, v.z, v.y, v.h);
  if (!at) return;
  v.place(at.x, at.z, at.h, at.y);
  clearAround(at.x, at.z);
  player.driveCam?.reset();
}
// Everything solid a driven car can bump into right now: each other car as two circles, nose and tail.
const solids = [];
function addSolid(c, len, r, extra) {
  const off = len * 0.26, sin = Math.sin(c.h), cos = Math.cos(c.h);
  const y = c.y || 0;
  solids.push({ x: c.x + sin * off, y, z: c.z - cos * off, r, ...extra }, { x: c.x - sin * off, y, z: c.z + cos * off, r, ...extra });
}
const postsNear = [];
function solidsAround(v) {
  solids.length = 0;
  for (const c of traffic.cars) if ((c.x - v.x) ** 2 + (c.z - v.z) ** 2 < 900) addSolid(c, c.half * 2, c.half > 3 ? 1.4 : 1.1, { car: c });
  for (const c of cars.parkedNear(v.x, v.z, 14, nearby)) addSolid(c, 4.6, 1.1, { parked: c });
  for (const c of loose) if (c !== v && (c.x - v.x) ** 2 + (c.z - v.z) ** 2 < 400) addSolid(c, c.len, 1.1, { loose: c });
  if (mp) for (const c of mp.allCars) if ((c.x - v.x) ** 2 + (c.z - v.z) ** 2 < 400) addSolid(c, c.len, 1.1, { remote: c }); // other players' cars (soft: nothing is shoved)
  // and the posts, poles and boxes that stand on the pavements (street-furniture.js)
  if (street) for (const p of street.postsNear(v.x, v.z, 12, postsNear)) solids.push(p);
  return solids;
}
// Cars the player rams get knocked along: a parked one comes off the kerb, and both kinds then slide to a stop.
function applyShoves() {
  for (const s of solids) {
    if (!s.shove) continue;
    let car = s.loose;
    if (s.parked && !s.parked.gone) {
      cars.removeParked(s.parked);
      car = new Vehicle(s.parked.type, s.parked.tint, s.parked.x, s.parked.z, s.parked.h);
      loose.push(car);
    }
    if (car) {
      car.vx += s.shove.vx;
      car.vz += s.shove.vz;
    }
  }
  // keep the pile of abandoned cars bounded: the oldest ones quietly disappear
  while (loose.length > 80) loose.splice(loose[0] === player.vehicle ? 1 : 0, 1);
}
const COAST = { f: 0, r: 0, handbrake: true, boost: false };

const drawn = new THREE.Vector2();
// the street lights are points: their size on screen follows the picture's height and the lens
let lensNow = 0;
function scaleLights() {
  lensNow = camera.fov;
  if (world) world.lights.material.uniforms.uScale.value = (renderer.getDrawingBufferSize(drawn).y * post.scale) / (2 * Math.tan((camera.fov * Math.PI) / 360));
}
function resize() {
  if (recorder && recorder.busy) return; // a recording has its own picture size; the window's comes back after it
  pixelRatio = pixelRatioNow();
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.getDrawingBufferSize(drawn);
  post.setSize(drawn.x, drawn.y, quality.scaleNow());
  scaleLights();
}
window.addEventListener('resize', resize);
// Draw at exactly w x h pixels whatever the window's size (for recording). Returns a function that undoes it.
function viewport(w, h) {
  const fov = camera.fov;
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  post.samples = 4;
  post.setSize(w, h, 1);
  scaleLights();
  return () => {
    renderer.setPixelRatio(pixelRatio);
    camera.fov = fov;
    renderer.setSize(window.innerWidth, window.innerHeight);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.getDrawingBufferSize(drawn);
    post.samples = quality.steps[quality.step][0];
    post.setSize(drawn.x, drawn.y, quality.scaleNow());
    scaleLights();
  };
}

// ---------------------------------------------------------------- input
const locked = () => document.pointerLockElement === canvas;
let pauseMenu = null; // (pause-menu.js, made once the city is ready)
const paused = () => !!pauseMenu?.shown;
function start() {
  if (!player) return;
  player.active = true;
  audio.unlock();
  pauseMenu?.hide();
  overlay.classList.add('hidden');
  if (tour) return tour.begin(); // (no mouse capture: a finger drags the view)
  looker?.lock(); // raw mouse where the browser offers it; if refused, dragging with a button held looks
}
// The pause menu over the stopped game (Esc, or the mouse released): resume, settings, feedback, district, account.
function pause() {
  if (!player || !player.active || !pauseMenu) return;
  showCard(['paused']);
  overlay.classList.remove('hidden');
  pauseMenu.show();
  player.active = false;
  player.keys.clear();
  if (locked()) document.exitPointerLock?.();
}
overlay.addEventListener('click', start); // (a click outside the menu; the menu's own clicks stop at the menu)
canvas.addEventListener('click', () => {
  if (player && !locked() && !tour) start();
});
document.addEventListener('pointerlockchange', () => {
  if (!player) return;
  if (!locked() && player.active) pause(); // Esc releases the mouse: the game pauses
});
// (mouse movement, buttons and the wheel are look.js's; clicks never fire anything in the game)
window.addEventListener('keydown', (ev) => {
  if (!player || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  const e = remapKey(ev); // the player's key bindings (settings.js): e.code is the key's job, as the game knows it
  if (!e) return;
  if (e.release) return player.keys.delete(e.code); // a toggled boost switching off
  if (recorder.busy) {
    // nothing may disturb a recording; Esc ends it early and keeps what was recorded
    if (e.code === 'Escape') recorder.cancel();
    e.preventDefault();
    return;
  }
  // Tour mode: no keyboard controls (Esc still pauses on a desktop testing it with ?tour=1)
  if (tour && player.active) {
    if (e.code === 'Escape') pause();
    return;
  }
  if (directorUI.handleKey(e)) return; // the shot panel's own keys, and any key while a shot plays
  // Esc: the search box and the shot panel's text fields take it first; with the mouse captured the browser
  // uses it to release the mouse (then the game pauses); playing without a capture it pauses; on the start
  // card it opens the settings. (While paused, pause-menu.js has the keys.)
  if (e.code === 'Escape' && !locked()) return player.active ? pause() : openSettings();
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  player.keys.add(e.code);
  if (!player.active) {
    // on the title card: Enter starts straight in a car
    if (e.code === 'Enter' && overlay.classList.contains('ready')) {
      start();
      if (!tour && DRIVING) driveNow();
    }
    if (e.code === 'Space' && overlay.classList.contains('ready')) start(); // Space starts too, as games do
    return;
  }
  if (e.code === 'Tab') e.preventDefault();
  if (mp && mp.key(e.code)) return; // emotes 1-4, horn Y, sword view X, player list Tab
  if (e.code === 'KeyF') return nav.openSearch();
  if (e.code === 'KeyT') return nav.openMap(); // the big map, with the rail and subway lines
  if (e.code === 'KeyM') audio.setMuted(!audio.muted);
  if (e.code === 'KeyC' && player.mode === 'walk') player.thirdPerson = !player.thirdPerson;
  if (e.code === 'KeyC' && player.mode === 'drive') player.nextView(); // (C is 下降 when flying; only a view change in a car)
  if (e.code === 'KeyN' && DRIVING) driveNow();
  if (e.code === 'KeyR' && player.mode === 'drive') resetCar();
  if (e.code === 'KeyV') player.toggleMode();
  if (e.code === 'KeyE') {
    const was = player.mode;
    if (was === 'walk' && DRIVING) enterCar();
    else if (was === 'drive' && player.speed < 3) player.exit();
    if (player.mode !== was) audio.door();
  }
  // (no day/night key and no time-lapse: the city always shows Tokyo's real time; ?time= remains for the tools)
  if (e.code === 'KeyH') document.body.classList.toggle('no-hud');
  if (e.code === 'Slash') { // the key list: short by default, everything on /
    const open = $('help').classList.toggle('open');
    $('help-toggle').textContent = t(open ? 'help.less' : 'help.all');
  }
});
window.addEventListener('keyup', (ev) => {
  const e = player && remapKey(ev, false);
  if (e) player.keys.delete(e.code);
});
window.addEventListener('blur', () => player?.keys.clear());

// ---------------------------------------------------------------- HUD
const prompt = $('prompt');
const hudDest = { row: $('row-dest'), text: $('s-dest') };
const dash = { box: $('drive'), speed: $('d-speed'), gear: $('d-gear'), rev: $('d-rev'), car: $('d-car'), view: $('d-view'), hint: $('d-hint') };
let stuck = 0, padWas = [];
// a gamepad's buttons that act once per press: Y next view, X back on the road, A (on foot or flying) a car
function pollPad() {
  const g = navigator.getGamepads ? [...navigator.getGamepads()].find((p) => p && p.mapping === 'standard') : null;
  if (!g || !player.active) return;
  const now = g.buttons.map((b) => b.pressed);
  if (player.mode === 'drive') {
    if (now[3] && !padWas[3]) player.nextView();
    if (now[2] && !padWas[2]) resetCar();
  } else if (now[0] && !padWas[0] && DRIVING) driveNow();
  padWas = now;
}
// the driving panel: speed, gear, revs, which car and which view (refreshed every frame while driving)
function updateDash(dt) {
  const v = player.mode === 'drive' ? player.vehicle : null;
  dash.box.hidden = !v;
  if (!v) return;
  dash.speed.textContent = Math.round(Math.abs(v.speed) * 3.6);
  dash.gear.textContent = v.gear < 0 ? 'R' : Math.abs(v.speed) < 0.3 && v.throttle <= 0 ? 'N' : v.gear;
  const r = Math.max(0, Math.min(1, (v.rpm - 850) / 5750));
  dash.rev.style.transform = `scaleX(${r.toFixed(3)})`;
  dash.rev.classList.toggle('red', r > 0.9);
  dash.car.textContent = v.called ? t(`car.${v.called}`) : t('dash.parked');
  dash.view.textContent = VIEW_NAMES[player.view] ? t(`view.${player.view}`) : '';
  // pushing against something for a while: say how to get back on the road
  stuck = player.active && v.throttle !== 0 && Math.abs(v.speed) < 0.6 ? stuck + dt : Math.max(0, stuck - dt * 2);
  dash.hint.textContent = t(stuck > 2.5 ? 'dash.stuck' : 'dash.hint');
  dash.hint.classList.toggle('warn', stuck > 2.5);
}
const hudSky = $('sky-line');
const hud = { mode: $('s-mode'), pos: $('s-pos'), alt: $('s-alt'), speed: $('s-speed'), place: $('s-place'), fps: $('s-fps') };
function nearestPlace(x, z) {
  let best = null, bd = 150 * 150;
  for (const p of city.places) {
    const d = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}
function updateHud(fps) {
  const m = city.meta;
  const lat = m.lat0 - player.pos.z / m.mz, lon = m.lon0 + player.pos.x / m.mx;
  hud.mode.textContent = t(player.mode === 'drive' ? 'mode.drive' : player.mode === 'fly' ? 'mode.fly' : player.onGround ? 'mode.walk' : 'mode.fall');
  const tip = DRIVING && player.mode === 'walk' && player.active && carInReach() ? t('tip.enter') : player.mode === 'drive' && player.speed < 3 ? t('tip.exit') : '';
  prompt.textContent = tip;
  prompt.classList.toggle('show', !!tip);
  hud.pos.textContent = `${lat.toFixed(5)}°N  ${lon.toFixed(5)}°E`;
  hud.alt.textContent = `${player.mode === 'drive' ? 0 : Math.max(0, player.pos.y - (player.mode === 'walk' ? 1.7 : 0)).toFixed(0)} m`;
  hud.speed.textContent = speedText(player.speed);
  const place = nearestPlace(player.pos.x, player.pos.z);
  hud.place.textContent = place ? placeName(place) : '—';
  if (skyCtl) hudSky.textContent = skyCtl.hud();
  hud.fps.textContent = `${fps.toFixed(0)} fps` + (post.scale < 0.995 ? ` · ${t('hud.scale')} ${(post.scale * 100).toFixed(0)}%` : '');
  if (festRow) {
    const line = settings().game.festival === false ? '' : festivalLine(city.meta.key, festivalNow(), festOpts());
    festRow.hidden = !line;
    festRow.lastChild.textContent = line;
  }
}

// ---------------------------------------------------------------- loop
const clock = new THREE.Clock();
let night = 0, hudTimer = 0, frames = 0, fpsTime = 0, fps = 60;
const fpsRing = [];
const look = new THREE.Vector3(), filmed = new THREE.Vector3();
// Day (0) or night (1): read it with no argument, or switch at once, without the usual dusk.
function nightNow(v) {
  if (v === undefined) return nightTarget;
  night = nightTarget = v ? 1 : 0;
  setNight(night);
  if (world) world.lights.visible = night > 0.02;
  return night;
}
// Holds the frame rate on slower graphics cards by giving up picture quality a step at a time: first
// fewer samples per pixel on edges, then drawing the scene smaller than the window (post.js enlarges it).
// It climbs back when there is time to spare, and waits longer before trying a step that just failed.
// Where the browser can time the graphics card (perf.js) it only steps down when the card is what is slow:
// a smaller picture does nothing for a slow processor. And it never goes below graphics.minPixels drawn.
const quality = {
  steps: [[4, 1], [2, 1], [2, 0.88], [2, 0.78], [2, 0.69], [2, 0.61], [2, 0.54], [2, 0.48]], // [samples, scale]
  step: 0,
  times: [],
  gpuTimes: [],
  gpu: gpuTimer(renderer),
  calm: 0, // seconds of smooth running at this step
  patience: 4, // seconds of smooth running before trying one step up
  tried: -1, // the step last climbed to, while it is still on trial
  wait: 0, // frames to ignore after a change
  // a window with very many pixels starts smaller: more than this many are never drawn
  cap: () => Math.min(1, Math.sqrt(3.2e6 / Math.max(1, renderer.getDrawingBufferSize(drawn).x * drawn.y))),
  // ... and however slow the frames, at least this many are (a readable picture; the preset's own size if smaller)
  floor: () => Math.min(1, Math.sqrt((settings().graphics?.minPixels || 0.9e6) / Math.max(1, renderer.getDrawingBufferSize(drawn).x * drawn.y))),
  // the scale the scene is drawn at for this step
  scaleNow(step = this.step) {
    const top = this.steps[0][1] * this.cap();
    return Math.round(Math.min(top, Math.max(this.steps[step][1] * this.cap(), this.floor())) * 100) / 100;
  },
  // whether a step down would draw less: fewer samples, or fewer pixels (not once at the floor)
  lower() {
    const next = this.step + 1;
    return next < this.steps.length && (this.steps[next][0] < this.steps[this.step][0] || this.scaleNow(next) < this.scaleNow() - 0.004);
  },
  apply() {
    post.samples = this.steps[this.step][0];
    post.scale = this.scaleNow();
    scaleLights();
    this.times.length = 0;
    this.gpuTimes.length = 0;
    this.wait = 4;
  },
  // ms: how long the last frame took, as the screen saw it
  frame(ms) {
    if (this.wait > 0) return this.wait--;
    this.times.push(ms);
    if (this.gpu.ms != null) this.gpuTimes.push(this.gpu.ms);
    if (this.times.length < 30) return;
    const sorted = this.times.slice().sort((x, y) => x - y), typical = sorted[15];
    this.times.length = 0;
    this.typical = typical;
    this.measured = (this.measured || 0) + 1;
    const seconds = (typical * 30) / 1000;
    // the time a frame may take: a sixtieth of a second, or longer under a frame-rate cap (settings.js),
    // which must not read as slow frames
    const cap = settings().graphics?.fpsCap, budget = Math.max(1000 / 60, cap ? 1000 / cap : 0);
    const gpu = this.gpuTimes.length >= 3 ? this.gpuTimes.sort((x, y) => x - y)[this.gpuTimes.length >> 1] : null;
    this.gpuTimes.length = 0;
    // (a GPU busy far less than the frame: the processor or the browser is what is slow)
    const gpuBound = gpu == null || gpu > Math.min(typical * 0.6, budget * 0.85);
    if (typical > budget * 1.29 && !gpuBound) this.calm = 0;
    else if (typical > budget * 1.29 && this.lower()) {
      // under about 47 frames a second: one step down (two if far under)
      if (this.tried === this.step) this.patience = Math.min(this.patience * 2, 60);
      this.step = Math.min(this.step + (typical > budget * 1.8 ? 2 : 1), this.steps.length - 1);
      this.tried = -1;
      this.calm = 0;
      this.apply();
    } else if (typical < budget * 1.054) {
      this.calm += seconds;
      if (this.calm > 2) this.tried = -1; // the step climbed to has held
      if (this.calm > this.patience && this.step > 0) {
        this.step--;
        this.tried = this.step;
        this.calm = 0;
        this.apply();
      }
    } else this.calm = 0;
  },
};
function frame() {
  requestAnimationFrame(frame);
  if (skipFrame()) return; // the frame-rate cap (settings.js)
  const elapsed = clock.getDelta(), dt = Math.min(elapsed, 0.05);
  if (recorder && recorder.busy) return; // the recorder steps and draws the game itself
  // (a long gap is the tab coming back or the city loading, not a slow frame)
  if (world && elapsed < 0.25 && !document.hidden) quality.frame(elapsed * 1000);
  tick(dt);
  quality.gpu.begin();
  post.render();
  quality.gpu.end();
  quality.gpu.poll();
}
// Advance everything by dt. With a pose ({ pos, quat, fov }, as director.bake() gives them) the camera is
// put there instead of following the player: that is how a recording drives the game. fine: this is one
// of many small steps within a frame (a recording's motion blur), so only what moves needs doing.
function tick(dt, pose, fine = false) {
  env.uTime.value += dt;

  if (night !== nightTarget) {
    night += Math.sign(nightTarget - night) * dt / 1.6;
    night = Math.max(0, Math.min(1, night));
    const e = night * night * (3 - 2 * night);
    setNight(e);
    if (world) world.lights.visible = e > 0.02;
  }
  // the sky (sky.js) sets the day-night value itself from the real sun, or the fixed looks T picks; a
  // recording keeps the sky exactly as it always was unless its shot asks for a real one (recorder.js)
  if (skyCtl && !(recorder && recorder.busy && !skyCtl.filming)) {
    const t = skyCtl.update(dt, camera);
    if (!(recorder && recorder.busy)) night = nightTarget = t;
    if (world) world.lights.visible = t > 0.02;
  }

  if (player) {
    // a scripted drive (autodrive.js, while recording) moves its car, the traffic and its camera itself
    const drive = pose && pose.drive;
    if (drive) drive.advance(dt);
    else {
      if (looker && !pose) looker.update(dt); // this frame's look input, before the player moves
      player.update(dt);
      if (tour && !pose) tour.camera(dt); // Tour mode: the aerial view, and a wider lens in portrait
    }
    if (mp && !pose) mp.chase(dt); // flying in the sword view: the camera sits behind the sword
    if (!pose && camera.fov !== lensNow) scaleLights(); // the driving cameras widen the lens with speed
    // while a shot plays the director owns the camera, and the city's life gathers around what it sees
    let eye = null;
    if (pose) {
      const at = drive ? drive.pose : pose;
      camera.position.fromArray(at.pos);
      camera.quaternion.fromArray(at.quat);
      if (camera.fov !== at.fov) {
        camera.fov = at.fov;
        camera.updateProjectionMatrix();
        scaleLights();
      }
      camera.updateMatrixWorld();
      // ... around the ground the picture looks at, which from high up is far from the camera
      camera.getWorldDirection(look);
      const reach = Math.min(look.y < -0.02 ? camera.position.y / -look.y : Infinity, 450 + camera.position.y);
      eye = filmed.set(camera.position.x + look.x * reach, camera.position.y, camera.position.z + look.z * reach);
      if (drive) eye = filmed.set(drive.view.x, 0, drive.view.z); // (the drive's traffic lives around its car)
    } else if (directorUI.update(dt)) eye = camera.position;
    sky.position.copy(camera.position);

    // traffic lives around the player (or the car they are in), and gives way to cars the player has used
    const v = player.vehicle;
    if (v) applyShoves();
    for (const c of loose) if (c !== v && (c.vx || c.vz)) {
      c.update(dt, COAST, player.colliders, [], city.meta.bounds, player.surfaces, player.obstacles);
      if (Math.abs(c.vx) + Math.abs(c.vz) < 0.05) c.vx = c.vz = 0;
    }
    // traffic gives way to cars the player has used, and to the player on foot
    // passers-by need to know about moving cars (to wait at the kerb)...
    movers.length = 0;
    for (const c of traffic.cars) movers.push(c);
    if (v) {
      myCar.x = v.x; myCar.y = v.y; myCar.z = v.z; myCar.h = v.h; myCar.v = Math.abs(v.speed);
      movers.push(myCar);
    }
    pedFocus.x = eye ? eye.x : v ? v.x : player.pos.x;
    pedFocus.z = eye ? eye.z : v ? v.z : player.pos.z;
    pedFocus.y = eye ? eye.y : v ? v.y : player.mode === 'fly' ? player.pos.y : player.pos.y - 1.7;
    peds.update(dt, pedFocus, movers);
    // ...and traffic gives way to cars the player has used, the player on foot, and anyone on a crossing
    yieldTo.length = 0;
    for (const c of loose) yieldTo.push(c);
    if (player.mode === 'walk') {
      myFeet.x = player.pos.x; myFeet.y = player.pos.y - 1.7; myFeet.z = player.pos.z;
      yieldTo.push(myFeet);
    }
    for (const p of peds.people) if (p.crossing) yieldTo.push(p);
    if (!drive) traffic.update(dt, eye || (v ? { x: v.x, y: 0, z: v.z } : player.pos), yieldTo);
    // driving into someone knocks them down
    if (v && Math.abs(v.speed) > 3) {
      const sn = Math.sin(v.h), cs = Math.cos(v.h), reach = (v.radius + 0.35) ** 2;
      for (const p of peds.people) {
        if (p.state === 'down' || Math.abs(p.y - v.y) > 2) continue;
        const dx = p.x - v.x, dz = p.z - v.z;
        if (dx * dx + dz * dz > 25) continue;
        const off = v.len * 0.27;
        if ((dx - sn * off) ** 2 + (dz + cs * off) ** 2 < reach || (dx + sn * off) ** 2 + (dz - cs * off) ** 2 < reach) {
          peds.knock(p, v.vx, v.vz);
          audio.impact(4);
        }
      }
    }
    if (!fine) cars.updateParked(camera.position);
    // the car seen up close (the player's, or the scripted drive's) is drawn on its own (car-rig.js)
    const close = drive ? drive.view : v;
    carRig.update(close);
    const others = mp ? mp.cars : []; // other players' cars (the nearest few are drawn by their own rigs)
    cars.drawDynamic(loose.length || others.length ? traffic.cars.concat(v ? loose.filter((c) => c !== v) : loose, others) : traffic.cars, camera.position, env.uNight.value);
    if (!fine) {
      nav.update(dt, v || player.pos, v ? player.camH + player.orbit : player.yaw, player.mode === 'fly' ? player.pos.y : 0, !!v, hudDest);
      trees.update(camera.position);
      street.update(camera.position, traffic);
      labels.update(camera, player.mode === 'fly' ? 6000 : 1200);
      if (transit) transit.update(camera, !!pose || recorder.busy); // (nothing unless the lines are on in the city: settings game.transit; never in a shot)
    }
    lightShow.update(dt, camera.position);
    // (not in shots, not when switched off in the settings: 游戏 / 花火大会)
    if (festival) festival.update(camera.position, { active: !pose && !eye && settings().game.festival !== false, night: env.uNight.value, ...festOpts() });
    if (street) street.trains.update(mp ? mp.clock(env.uTime.value) : env.uTime.value); // the room's clock when online
    crowd.length = 0;
    if (player.visibleFigure && !mp) crowd.push(player.visibleFigure); // (with multiplayer.js the player walks as their avatar, like everyone: avatars.js)
    for (const p of peds.people) crowd.push(p);
    people.draw(crowd, dt, camera.position);
    if (mp && !fine) mp.update(dt, loose.length ? traffic.cars.concat(loose) : traffic.cars); // (cars: avatars on foot hop out of their way)
    // sound follows what the player is doing
    if (v && v.impact > 1.5 && env.uTime.value - lastThud > 0.18) {
      lastThud = env.uTime.value;
      audio.impact(v.impact);
    }
    if (!fine) {
      audio.update(dt, {
        mode: player.mode,
        speed: player.speed,
        altitude: v ? v.y : player.mode === 'fly' ? player.pos.y : Math.max(0, player.pos.y - 1.7),
        onGround: player.onGround,
        throttle: v && player.active ? (player.key('KeyW') || player.key('ArrowUp') ? 1 : 0) - (player.key('KeyS') || player.key('ArrowDown') ? 1 : 0) : 0,
        boost: player.active && (player.key('ShiftLeft') || player.key('ShiftRight')),
        handbrake: !!v && player.active && player.key('Space'),
        slip: v ? Math.abs(v.vx * Math.cos(v.h) + v.vz * Math.sin(v.h)) : 0,
        rpm: v ? v.rpm : 0,
        gear: v ? v.gear : 0,
        night: env.uNight.value,
      });
      // (overcast: no hard shadows; env.uWeather.z is 0 whenever the sky is the old one)
      shadow.update(eye || player.vehicle || player.pos, eye ? eye.y : player.mode === 'fly' ? player.pos.y : 0, env.uWeather.value.z > 0 ? 1 - (1 - env.uNight.value) * (1 - env.uWeather.value.z) : env.uNight.value);
    }

    frames++;
    fpsTime += dt;
    hudTimer += dt;
    if (fpsTime >= 0.5) {
      fps = frames / fpsTime;
      fpsRing.push(fps); // (the last 5 s, for the feedback dialog)
      if (fpsRing.length > 10) fpsRing.shift();
      frames = 0;
      fpsTime = 0;
    }
    if (!fine && !drive) {
      updateDash(dt);
      pollPad();
    }
    if (hudTimer >= 0.2) {
      hudTimer = 0;
      updateHud(fps);
    }
  }
}

// ---------------------------------------------------------------- boot
async function boot() {
  showCard(['load', 'load.data']);
  // Which district of Tokyo: ?area=shinjuku (the list is in tools/area.mjs).
  areaKey = await chooseArea(); // ?area=, or the start screen's district picker
  showCard(['load', 'load.data']);
  preloadTreeAtlases(); // the biggest download (trees.js), alongside the city's own data rather than after it
  const res = await trackedFetch(`/cities/${areaKey}.json`);
  if (!res.ok) throw new Error(`cities/${areaKey}.json: HTTP ${res.status}（先运行 AREA=${areaKey} npm run data 生成数据）`);
  // the rest of Tokyo around the district (tools/far-city.mjs); without it the city just ends at the box
  const farReq = trackedFetch(`/cities/${areaKey}.far.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  // what stands in the streets, from OSM (tools/street-data.mjs); without it everything is placed from the road map
  const streetReq = trackedFetch(`/cities/${areaKey}.street.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  city = await res.json();
  if (city.lod2) city.lod2Data = await fetchBinary(`/${city.lod2.file}`); // (gzipped in the production build)
  const brandSub = $('brand-sub');
  const drawBrand = () => (brandSub.textContent = t('brand.sub', { area: t(`d.${areaKey}`) }));
  drawBrand();

  showCard(['load', 'load.landmarks']);
  const landmarks = placeLandmarks(scene, city, await loadLandmarkModels());
  world = await buildCity(city, scene, (msg) => showCard(['progress', msg]), landmarks);
  const towers = addTowers(scene, city); // Tokyo Tower and Skytree, built in code (their survey boxes are left out)
  const signs = addSigns(scene, city); // signboards, billboards and big screens (src/signs.js)
  // lamp posts, signals, utility poles and wires, guard pipes, signs, vending machines... (src/street-furniture.js)
  // (a breath between the long steps, so the page never stands frozen for half a second while loading)
  const breathe = () => new Promise((r) => setTimeout(r));
  const streetData = await streetReq, streetPlan = planStreet(city, { street: streetData, lamps: Array.from(world.lights.geometry.attributes.position.array) });
  await breathe();
  street = addStreetFurniture(scene, streetPlan);
  // street lights whose post could not stand anywhere but in the road go (street-furniture.js)
  world.lights.geometry.setAttribute('position', new THREE.Float32BufferAttribute(streetPlan.lampsKept, 3));
  // pavements with kerbs and tactile lines, road paint, car parks, school grounds, shrines (src/street-ground.js)
  await breathe();
  const lots = planLots(city, streetData, { colliders: streetPlan.colliders });
  street.ground = addStreetGround(scene, city, streetPlan, lots);
  street.trains = addTrains(scene, city, streetData); // trains on the railways, on the game's clock (src/trains.js)
  {
    // what lights the streets at night: every street lamp, and the signs and screens
    const lit = [], at = world.lights.geometry.attributes.position, rnd = (i, k) => Math.abs(Math.sin(i * 127.1 + k * 311.7) * 43758.5453) % 1;
    for (let i = 0; i < at.count; i++) {
      const cool = rnd(i, 1) < 0.25; // most are warm; some newer, whiter ones
      if (at.getY(i) < 6) lit.push(at.getX(i), at.getZ(i), 7, 1.1, 0.86, 0.56); // a path lamp: lower, and its pool smaller
      else lit.push(at.getX(i), at.getZ(i), 13, ...(cool ? [1.25, 1.3, 1.28] : [1.55, 1.18, 0.76]));
    }
    // the glow of the signboards and screens on the street below them (tools/signage.mjs)
    for (const v of city.signs?.l || []) lit.push(v);
    for (const v of street.plan.lights) lit.push(v); // vending machines and bus shelters
    // The map must reach past every lamp's pool of light: outside it the map's edge is stretched to the
    // horizon, and a lit edge showed as bright streaks radiating from the district at night.
    const reach = { ...city.meta.bounds };
    for (let i = 0; i < lit.length; i += 6) {
      const r = lit[i + 2] * 6; // how far a lamp's light spreads (see bakeStreetLight)
      reach.x0 = Math.min(reach.x0, lit[i] - r); reach.x1 = Math.max(reach.x1, lit[i] + r);
      reach.z0 = Math.min(reach.z0, lit[i + 1] - r); reach.z1 = Math.max(reach.z1, lit[i + 1] + r);
    }
    bakeStreetLight(renderer, reach, lit);
  }
  const bridges = addBridgeStructures(scene, city); // piers under raised roads, and the Queensboro truss
  const rails = addRails(scene, city); // tracks, viaducts and platforms (city.rails, from tools/rails.mjs)
  showCard(['load', 'load.trees']);
  trees = new Trees(scene, city.trees, city.treeKinds);
  const treeModels = await trees.loadModels();
  trees.build();
  showCard(['load', 'load.collide']);
  await new Promise((r) => setTimeout(r));
  const colliders = new Colliders(city.buildings.concat(towerColliders(city)));
  showCard(['load', 'load.roofs']);
  await new Promise((r) => setTimeout(r));
  const roofs = addRoofDetails(scene, city.buildings, colliders, landmarks, city.signs); // (kept clear of the rooftop billboards)
  // Tokyo: the far scenery in surroundings.js is Manhattan's (two rivers, New Jersey, the bridges), so it is
  // off until Tokyo's own is built. See ROADMAP.md, task T5.
  if (city.meta.surroundings === 'manhattan') addSurroundings(scene, city);
  let farCity = null; // (built once the start card is up: see the end of boot)
  showCard(['load', 'load.cars']);
  await new Promise((r) => setTimeout(r));
  const graph = new RoadGraph(city.roads);
  cars = new Cars(scene);
  const models = await cars.loadModels();
  cars.buildParked(parkedCars(city, graph, streetPlan, lots)); // kerbside and car parks, kept clear of junctions, crossings, furniture (street-furniture.js)
  carRig = new CarRig(scene, cars, world.lights.material.uniforms.uScale);
  traffic = new Traffic(graph);
  shadow = new SunShadow(renderer, scene);
  people = new People(scene);
  const characters = await people.loadModels();
  // No passers-by in this project (the owner's call: procedural people look uncanny). 220 in the original.
  peds = new Pedestrians(city.roads, { count: 0, radius: 170, kinds: people.kinds });
  useCityLasers(city); // the light show's lasers stand on this district's tallest landmarks
  lightShow = new LightShow(scene, colliders);
  lightShow.onBurst = (x, z) => audio.burst(Math.hypot(x - camera.position.x, z - camera.position.z));
  festival = new FestivalRunner({ area: city.meta.key, meta: city.meta, view: new Fireworks(scene), audio });
  for (const p of festivalPlaces(city.meta)) city.places.push(p); // (searchable with F: 花火)
  festRow = document.createElement('div');
  festRow.hidden = true;
  festRow.innerHTML = '<i></i><b style="white-space:normal;overflow:visible;text-overflow:clip"></b>';
  tx(festRow.firstChild, () => t('fest.label')); // (i18n.js)
  $('status').append(festRow);
  nav = new Nav(city, graph, scene);
  labels = new Labels(city, $('hud'));
  labels.enabled = settings().game?.labels !== false;
  labels.colliders = colliders; // (labels behind buildings are hidden from street level)
  // typing in the search box must not fly the player around; closing it drops straight back into the game
  nav.onOpen = () => {
    player.active = false;
    player.keys.clear();
    document.exitPointerLock?.();
  };
  nav.onClose = start;
  nav.isMapKey = (ev) => !ev.code.startsWith('Shift') && remapKey(ev)?.code === 'KeyT'; // (the player may have moved it: settings.js)
  nav.mapKeyName = () => keyName((settings().controls.bind.KeyT || ['KeyT'])[0] || 'KeyT');
  nav.onTransitMode = (mode) => setSetting('game.transit', mode); // the big map's checkbox

  const p = new Player(camera, colliders, city.meta.spawn, city.meta.bounds);
  p.solids = solidsAround;
  p.surfaces = new Surfaces(city.roads);
  // what the driven car can hit besides buildings and cars: the street's furniture and trees (obstacles.js)
  p.obstacles = new Obstacles(streetPlan, city.trees);
  onSettings((st) => (p.shake = st.game?.shake ?? 1)); // the camera-shake setting (settings.js game.shake)
  onSettings((st) => { if (labels) labels.enabled = st.game?.labels !== false; }); // building and place names on or off (settings.js game.labels)
  traffic.keepClear = [{ get x() { return p.vehicle ? p.vehicle.x : 1e9; }, get z() { return p.vehicle ? p.vehicle.z : 1e9; } }]; // no traffic appears on top of the player's car
  p.update(0);
  const director = new Director(camera);
  // a scripted drive for the recorder (autodrive.js): the shot's "drive" on this district's streets
  const driveWorld = { graph, traffic, colliders, surfaces: p.surfaces, bounds: city.meta.bounds };
  const driveShot = (shot) => new DriveSim(driveWorld, shot.drive);
  // the real sky: Tokyo's time, sun, moon and weather (sky.js); ?time= ?date= ?speed= ?weather= ?weatherSource=
  skyCtl = createSky({ city, scene });
  const skyUrl = applyUrl(skyCtl);
  // the festivals run on the sky's clock (time-lapse, scrubbing, ?time=, ?date=, a server's clock), their
  // guerrilla shows from the first full hour at least 30 minutes after that day's real sunset (astro.js)
  setFestivalClock(() => skyCtl.now());
  setDusk((day) => duskAfterSunset(sunTimes(day * 86400000 + 3 * 3600000, city.meta.lat0, city.meta.lon0).sunset));
  // the weather: online from the room (mp.onWorld below); else the site's own copy (tools/weather-fetch.mjs,
  // trusted for 3 h), else one call an hour straight to Open-Meteo (weather.js). window.TOKYO_WEATHER_SOURCE:
  // where a deployment serves its copy; ?weatherSource=none: never the site's copy.
  const weatherSource = skyUrl.weatherSource === 'none' ? null : skyUrl.weatherSource || window.TOKYO_WEATHER_SOURCE || WEATHER_SOURCE_DEFAULT;
  let weatherFeed = null;
  const startWeatherFeed = () => (weatherFeed ||= createWeatherFeed((w) => skyCtl.feed(w), { source: weatherSource, lat: city.meta.lat0, lon: city.meta.lon0 }));
  // the settings page's 时间与天气 (settings.js game.timeMode / timeSpeed / weather / clock): applied when they
  // change (and at start, unless the URL said otherwise)
  const skySet = {};
  onSettings((s) => {
    const g = s.game, first = !skySet.done;
    hudSky.hidden = g.clock === false;
    Object.assign(skySet, { done: true, mode: g.timeMode, speed: g.timeSpeed, weather: g.weather });
  });
  if (!skyUrl.forced) startWeatherFeed();
  recorder = createRecorder({ renderer, scene, camera, tick, viewport, night: nightNow, lightShow, post, drive: driveShot, sky: skyCtl });
  // record a shot: silent, and with the player's own controls switched off while it runs
  const record = async (source, index, options) => {
    const muted = audio.muted, active = p.active;
    audio.setMuted(true);
    p.active = false;
    p.keys.clear();
    try {
      return await recorder.record(source, index, options);
    } finally {
      audio.setMuted(muted);
      p.active = active;
      traffic.random = null; // (a scripted drive seeds the traffic's dice; back to chance)
    }
  };
  directorUI = createDirectorUI({
    director, camera, player: p,
    extras: [['KeyZ', 'Z', '录制当前镜头成视频', () => record(director.toJSON(), director.current).catch((err) => console.error(err))]],
  });
  player = p;
  resize();
  looker = createLook({ canvas, player: p, camera, isBusy: () => recorder.busy });
  onSettings((s) => {
    const c = s.controls;
    p.prefs = { flyPitchMove: c.flyPitchMove, autoCentre: c.autoCentre, centreDelay: c.centreDelay };
  });
  mp = createMultiplayer({ scene, camera, player: p, area: areaKey, hud: $('hud'), env, rig: () => new CarRig(scene, cars, world.lights.material.uniforms.uScale) });
  // what the room shares: the time of day (and later the weather: w.weather, for the sky agent)
  mp.onWorld = (w, now) => {
    // the room's clock, time of day and weather drive the sky (sky.js); the server's weather replaces the local feed
    skyCtl.applyWorld(w, now);
    if (w.weather && weatherFeed) { weatherFeed.stop(); weatherFeed = null; }
    if (w.timeMode === 'day' && lightShow) lightShow.reset();
  };
  mp.onShow = (from, dir) => fireLight(from, dir);
  mp.onFireworks = (remote) => fireFireworks(remote);
  applyEngine({ quality, post, camera, traffic, audio, farCity: null, resize, scaleLights }); // (the far city's switch is below)
  // the graphics options settings.js leaves to the game: sun shadows, overhead wires, the far city and how far
  // out its buildings are drawn, and the canvas's pixel budget (graphics.shadows / wires / far / farRange / maxPixels)
  let pixelBudget = settings().graphics.maxPixels;
  const showFar = (g) => {
    if (!farCity) return;
    const b = city.meta.bounds, range = g.farRange || Infinity, on = g.far !== false;
    for (const v of [farCity.ground, farCity.towers, farCity.crowns]) for (const m of [].concat(v || [])) m.visible = on;
    for (const m of farCity.buildings) m.visible = on && Math.hypot(Math.max(b.x0 - m.position.x, 0, m.position.x - b.x1), Math.max(b.z0 - m.position.z, 0, m.position.z - b.z1)) < range;
  };
  onSettings((st) => {
    const g = st.graphics;
    shadow.enabled = g.shadows !== false;
    if (street.wires) street.wires.visible = g.wires !== false;
    showFar(g);
    if (g.maxPixels !== pixelBudget) {
      pixelBudget = g.maxPixels;
      resize();
    }
  });
  autoTune({ quality, settings, setPreset, onSettings, busy: () => recorder.busy });
  pauseMenu = createPauseMenu({ resume: start });
  onSettingsClose(() => {
    if (overlay.classList.contains('hidden') && !tour) start();
    else if (paused()) pauseMenu.focus();
  });
  // Tour mode (phones and tablets, or ?tour=1): the self-driving car starts on the first tap
  if (device.tour) tour = createTour({ player: p, camera, canvas, looker, city, graph, traffic, placeCar: (x, z) => driveNow({ x, z }), resetCar, scaleLights });
  // what the feedback dialog attaches (feedback.js shows it to the player before sending)
  setFeedbackContext(() => ({
    area: areaKey,
    pos: p.vehicle ? [p.vehicle.x, p.vehicle.y || 0, p.vehicle.z] : [p.pos.x, p.pos.y, p.pos.z],
    mode: p.mode, tour: !!tour, preset: settings().graphics.preset, scale: post.scale,
    fps: fpsRing.length ? fpsRing.reduce((a, b) => a + b, 0) / fpsRing.length : fps, online: !!mp?.online,
  }));

  const s = world.stats;
  const drawCounts = () => ($('counts').textContent = t('counts', { b: s.buildings.toLocaleString(), r: s.roads.toLocaleString(), t: s.trees.toLocaleString(), c: cars.parkedCount.toLocaleString() }));
  drawCounts();
  // a language switch redraws what was written once (the rest is written every frame or on demand)
  onLang(() => {
    drawBrand();
    drawCounts();
    labels.relabel?.();
    nav.relabel?.();
    transit?.relabel();
    updateHud(fps);
  });
  $('brand').append(langSwitch('hud-lang')); // the small language switch in the HUD's title panel
  showCard(['ready']);
  overlay.classList.add('ready');
  showReady(); // the nickname row on the start card
  performance.mark('tokyo:card'); // (tools/load-bench.mjs: when the start card says the city is ready)

  // The rest of Tokyo around the district (far-city.js), built after the start card is up: the card comes
  // half a second sooner, and the far city is there a moment later (before window.__game, which the tools wait for).
  const far = await farReq;
  if (far) {
    await new Promise((r) => setTimeout(r));
    farCity = await addFarCity(scene, city, far);
    showFar(settings().graphics);
  }

  // the railway and subway network (tools/transit.mjs): stations to search for, lines on the maps; fetched
  // now, after the city, so it never holds up the first load (and the game is whole without it)
  loadTransit(areaKey).then((data) => {
    if (!data) return;
    transit = new Transit(data, city);
    nav.setTransit(transit);
    onSettings((st) => transit.setMode(st.game?.transit || 'map', scene, $('hud'))); // off / maps / maps and city
    if (window.__game) window.__game.transit = transit;
  });

  performance.mark('tokyo:ready');
  // handy for debugging from the console
  window.__game = { tour, pause, labels, shadow, quality, setPreset, settings, mp, looker, settingsOpen, THREE, renderer, scene, camera, player, tick, viewport, nightNow, env, world, city, cars, traffic, graph, nav, trees, roofs, audio, people, peds, characters, landmarks, towers, signs, street, bridges, rails, lightShow, fireLight, fireFireworks, festival, goWatchFireworks, nearestFestival, loose, directorUI, carRig, driveNow, resetCar, DriveSim, driveWorld, driveShot, director, recorder, record, post, models, treeModels, enterCar, farCity, setNight: (v) => skyCtl.setMode(v ? 'night' : 'day'), sky: skyCtl, startWeatherFeed, get weatherFeed() { return weatherFeed; } };
}

frame();
window.__build = '2026-11-27.3'; // changing this changes the bundle's file name (see docs: a bad cached copy of a hashed file can only be escaped by a new name)
boot().catch((err) => {
  console.error(err);
  showCard(['failed', String(err.message || err)]);
});
