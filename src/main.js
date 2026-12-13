import * as THREE from 'three';
import { env, setNight, skyMaterial, bakeClouds, bakeStreetPlaces, buildingMaterial } from './shaders.js';
import { groundPlane } from './city.js';
import { Player } from './player.js';
import { Cars, parkCars } from './cars.js';
import { RoadGraph, Traffic } from './traffic.js';
import { Vehicle, LINEUP } from './drive.js';
import { CarRig } from './car-rig.js';
import { DriveSim, keepLeftLane } from './autodrive.js';
import { PLAYER_VIEWS, VIEW_NAMES } from './drive-cam.js';
import { Nav } from './nav.js';
import { preloadTreeAtlases } from './trees.js';
import { SunShadow } from './shadows.js';
import { LightShow } from './lightshow.js';
import { addSurroundings } from './surroundings.js';
import { addFarCity, showFarCity, disposeFarCity } from './far-city.js';
import { GameAudio } from './audio.js';
import { People } from './people.js';
import { Pedestrians } from './pedestrians.js';
import { loadLandmarkModels } from './landmarks.js';
import { Director } from './director.js';
import { createDirectorUI } from './director-ui.js';
import { createRecorder } from './recorder.js';
import { createPost } from './post.js';
import { Labels } from './labels.js';
import { Transit, loadTransit } from './transit.js';
import { placeDrones, useCityLasers, LASER_TOWERS } from './showfx.js';
import { planFromEvent } from './fireworks.js';
import { Fireworks } from './fireworks-view.js';
import { FestivalRunner, duskAfterSunset, festivalStatus, festivalNow, festivalByKey, festivalPlaces, nearestFestival, say, setDusk, setFestivalClock, watchPose } from './festival.js';
import { sunTimes } from './astro.js';
// the city as datasets streamed in and out while flying (src/datasets.js, src/district.js)
import { DATASETS, datasetOf, frameOf, offsetIn, boxIn, inBox, boxDistance, latLonOf } from './datasets.js';
import { District, worldColliders, worldSurfaces, worldObstacles } from './district.js';
import { TileStream, loadTileIndex, tileDatasets, farTileBoxes, districtCost } from './tiles.js'; // the 1 km tiles between the districts
import { WORLD } from './world-frame.js';
import { Fader, fadeMaterial, unfadeMaterial } from './fade.js'; // what streams in dissolves in
// online play, start screen, settings and sign-in (all optional: see docs/PROTOCOL.md)
import { device, chooseArea, trackedFetch, fetchBinary, showReady } from './start-screen.js';
import { DRIVING, setPreset, settings, onSettings, remapKey, applyEngine, openSettings, settingsOpen, onSettingsClose, skipFrame, idling, fpsCapNow, speedText, setSetting, keyName } from './settings.js';
import { setFeedbackContext } from './feedback.js'; // (first of the UI modules: it starts keeping console errors)
import { createPauseMenu } from './pause-menu.js';
import { createTour } from './tour.js';
import { createTouch } from './touch.js';
import { createGuide } from './guide.js';
import { createSky, applyUrl } from './sky.js';
import { createWeatherFeed, WEATHER_SOURCE_DEFAULT } from './weather.js';
import './auth.js';
import { createMultiplayer } from './multiplayer.js';
import { createLook } from './look.js';
import { t, tx, onLang, progress, placeName } from './i18n.js'; // every visible string: src/i18n.js
import { createCompass } from './compass.js';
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
  else if (kind === 'ready' && (device.tour || device.touch)) {
    overlayTitle.textContent = t(`d.${areaKey}`);
    overlayText.textContent = t(device.touch ? 'ready.touch' : 'ready.tour'); // (a tap starts flying, or the self-driving car)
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
let mechaWas = false; // (flying in the mecha last frame: main.js plays its unfolding)
let lightShow = null;
let mp = null; // other players and what the room shares (multiplayer.js); offline without a server
let looker = null; // mouse capture, look, wheel zoom, arrow-key and right-stick look (look.js)
let skyCtl = null; // the real Tokyo sky: time, sun, moon, weather (sky.js)
let tour = null; // Tour mode on phones and tablets, or ?tour=1 (tour.js): a self-driving car, no keyboard needed
let touch = null; // touch flight on phones and tablets (touch.js): joystick, drag to look, search and map buttons
// ---- the world: one frame for the session (the first district's), and the districts loaded in it
// (src/datasets.js, src/district.js). `current` is the one the player is in: the map, the search, the
// rail lines, the festivals, the room and the address follow it; the globals city, world, trees, street,
// traffic and graph are its. Others stream in as the player flies towards them (streamWorld below).
let wframe = null;
const districts = []; // loading or ready, in the order they came
let current = null, firstDistrict = null;
const shown = new Set(); // keys of the districts drawn now (ready and in the scene)
let far = null; // the far city drawn now: { key, group, bounds }
const lightScale = { value: 1 }; // the street lights' point size, shared by every district's lights (scaleLights)
let tiles = null; // the tiles between the districts (tiles.js), when the site has them
const shownList = () => {
  const list = districts.filter((d) => d.state === 'ready' && shown.has(d.key));
  return tiles ? list.concat(tiles.shown()) : list;
};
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
      const p = from || camera.position, plan = placeDrones(worldView(current), [p.x, p.y, p.z], yaw, pitch, { fov: camera.fov, aspect: camera.aspect });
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
// Go and watch the nearest festival (on now, or next), or the one named (key, ?watch=): fly to where its
// bursts are framed (festival.js watchPose). Streaming (desktops), anywhere over Tokyo: the districts and tiles
// there come as the player arrives. In one district (phones and tablets), the view from the district nearest
// that spot: another district is the page again there (?area=, ?watch=, as the map's switchTo), this one its
// edge facing the show. For the HUD's 去看 button and the pause menu; returns the festival, or null.
// quiet: put the player there without the notice (it waits for the game to start: see start()).
function goWatchFireworks(key, { quiet = false } = {}) {
  if (!city || !player) return null;
  const st = key ? null : festState();
  const n = key ? festivalByKey(key) : st.n;
  if (!n) return null;
  if (touch?.touring) touch.endTour(); // (Auto tour drives: out of the car first)
  if (player.mode === 'drive') return n;
  let pose;
  if (STREAMING) {
    const b = worldBounds(), m = 1500; // (player.js lets it fly 1.8 km beyond them)
    pose = watchPose({ ...wframe, bounds: { x0: b.x0 - m, x1: b.x1 + m, z0: b.z0 - m, z1: b.z1 + m } }, n);
  } else {
    if (st?.away) {
      const u = new URL(location.href);
      u.searchParams.set('area', st.away);
      u.searchParams.set('watch', n.festival.key);
      location.href = u;
      return n;
    }
    pose = watchPose(city.meta, n); // (in the district's metres: the world's, in one district)
    pose.x += current.offset.x;
    pose.z += current.offset.z;
  }
  player.mode = 'fly';
  player.vel.set(0, 0, 0);
  player.pos.set(pose.x, pose.y, pose.z);
  player.yaw = pose.yaw;
  player.pitch = pose.pitch;
  const arrive = () => notice(t('fest.arrive', { name: festName(n) }));
  if (quiet) arriveLater = arrive;
  else arrive();
  return n;
}
let arriveLater = null; // (?watch=: the arrival notice, said once the start card is gone)
const festName = (n) => say(settings().lang, n.festival.key);
// The festival for the HUD's row and the pause menu (festival.js festivalStatus): { n, line, go, away }, worked
// out at most once a second (at once when the language or the district changes). away: in one district, the
// district to watch it from when that is another page (goWatchFireworks goes there), else null.
let festCache = null;
function festState() {
  if (!city) return { n: null, line: '', go: false, away: null };
  const o = festOpts(), area = city.meta.key, now = performance.now();
  if (festCache && now - festCache.at < 1000 && festCache.lang === o.lang && festCache.area === area) return festCache.st;
  const st = festivalStatus(area, festivalNow(), o);
  let away = null;
  if (st.n && !STREAMING) {
    // (the district nearest the spot it is watched from)
    const spot = watchPose({ ...wframe, bounds: { x0: -1e7, x1: 1e7, z0: -1e7, z1: 1e7 } }, st.n);
    const ds = DATASETS.map((q) => [q, boxDistance(boxIn(wframe, q), spot.x, spot.z)]).sort((a, b) => a[1] - b[1])[0][0];
    if (ds.key !== current.key) away = ds.key;
  }
  festCache = { at: now, lang: o.lang, area, st: { ...st, away } };
  return festCache.st;
}
// the HUD's festival line: what comes after its last 「·」 (「正在进行」, 「还有 12 分钟」) is never broken (style.css
// #row-fest b span), so a long line breaks before it or at a space before the 「·」, never leaving one word alone
function festLine(el, line) {
  if (el.dataset.line === line) return;
  el.dataset.line = line;
  line = line.replace(/-/g, '‑'); // (nor at a hyphen: 「(pop-up)」)
  const cut = line.lastIndexOf(' · ');
  if (cut < 0) return (el.textContent = line);
  const tail = document.createElement('span');
  tail.textContent = line.slice(cut + 3);
  el.replaceChildren(`${line.slice(0, cut)} · `, tail);
}
// the 去看 buttons' words: 「去浅草看」 when it means going to another district (the district's short name)
const festGoWord = (st, word) => (st.away ? t('fest.goTo', { area: t(`d.${st.away}`).split(' · ')[0] }) : t(word));
// what the 去看 button and the menu offer: the festival on now or starting within half an hour (not called off
// by rain, not while driving); otherwise they only say when the next one is (no flight to an empty sky)
function festGoable() {
  if (!city || !player || settings().game.festival === false || player.mode === 'drive') return null;
  const st = festState();
  return st.go ? st.n : null;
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
  lightScale.value = (renderer.getDrawingBufferSize(drawn).y * post.scale) / (2 * Math.tan((camera.fov * Math.PI) / 360));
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
  if (arriveLater) {
    arriveLater();
    arriveLater = null;
  }
  if (touch) return touch.begin(); // (no mouse capture: fingers fly and look)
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
  if (mp?.isInspecting()) {
    if (locked() && player.active) mp.nextInspection();
    return;
  }
  if (player && !locked() && !tour && !touch) start();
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
  if (tour?.running && player.active) {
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
  if (e.code === 'KeyV') toggleMode(); // (not where there are no streets to land on: see the world section)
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
{
  // 取消导航: the × after the destination (nav.js cancelDestination)
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'dest-x';
  x.textContent = '×';
  tx(x, () => t('nav.cancel'), 'title');
  tx(x, () => t('nav.cancel'), 'ariaLabel');
  x.addEventListener('pointerdown', (e) => e.stopPropagation());
  x.addEventListener('click', (e) => {
    e.stopPropagation();
    nav?.cancelDestination();
    x.blur();
  });
  hudDest.row.append(x);
}
const dash = { box: $('drive'), speedo: $('speedo'), gear: $('d-gear'), rev: $('d-rev'), car: $('d-car'), view: $('d-view'), hint: $('d-hint') };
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
// driving, in the HUD's bottom left: speed, gear, revs, which car and which view (refreshed every frame)
function updateDash(dt) {
  const v = player.mode === 'drive' ? player.vehicle : null;
  dash.box.hidden = !v;
  dash.speedo.classList.toggle('driving', !!v);
  if (!v) return;
  showSpeed(Math.abs(v.speed));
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
const hud = { mode: $('s-mode'), pos: $('s-pos'), alt: $('s-alt'), speed: $('s-speed'), unit: $('s-unit'), place: $('s-place'), fps: $('s-fps') };
// the big number and its unit (settings.js speedText: km/h or mph)
function showSpeed(mps) {
  const [n, unit] = speedText(mps).split(' ');
  if (hud.speed.textContent !== n) hud.speed.textContent = n;
  if (hud.unit.textContent !== unit) hud.unit.textContent = unit;
}
// the compass at the top: the way the camera looks (degrees, 0 north, clockwise), every frame
const compass = createCompass($('compass'));
const facing = new THREE.Vector3();
function updateCompass() {
  camera.getWorldDirection(facing);
  if (Math.abs(facing.x) + Math.abs(facing.z) > 1e-4) compass.update((Math.atan2(facing.x, -facing.z) * 180) / Math.PI);
}
// (x, z: world metres; the places of every district drawn now)
function nearestPlace(x, z) {
  let best = null, bd = 150 * 150;
  for (const dist of shownList()) {
    const lx = x - dist.offset.x, lz = z - dist.offset.z;
    for (const p of dist.city.places) {
      const d = (p.x - lx) ** 2 + (p.z - lz) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
  }
  return best;
}
let lastHeight;
function updateHud(fps) {
  const { lat, lon } = latLonOf(wframe, player.pos.x, player.pos.z);
  hud.mode.textContent = t(player.mode === 'drive' ? 'mode.drive' : player.mode === 'fly' ? 'mode.fly' : player.onGround ? 'mode.walk' : 'mode.fall');
  const tip = DRIVING && player.mode === 'walk' && player.active && carInReach() ? t('tip.enter') : player.mode === 'drive' && player.speed < 3 ? t('tip.exit') : '';
  prompt.textContent = tip;
  prompt.classList.toggle('show', !!tip);
  hud.pos.textContent = `${lat.toFixed(4)}°N ${lon.toFixed(4)}°E`;
  const height = Math.max(0, player.pos.y);
  const climbing = player.mode === 'fly' && lastHeight != null ? height - lastHeight : 0;
  const altitude = player.mode === 'walk' ? Math.max(0, player.pos.y - 1.7).toFixed(0) : player.mode === 'drive' ? '0' : height.toFixed(0);
  if (hud.alt.firstChild?.textContent !== altitude) {
    hud.alt.replaceChildren(altitude, Object.assign(document.createElement('small'), { textContent: 'm' }));
  }
  hud.alt.dataset.trend = climbing > 0.01 ? 'up' : climbing < -0.01 ? 'down' : '';
  lastHeight = player.mode === 'fly' ? height : null;
  if (player.mode !== 'drive') showSpeed(player.speed);
  const place = nearestPlace(player.pos.x, player.pos.z);
  hud.place.textContent = place ? placeName(place) : '—';
  if (skyCtl) hudSky.textContent = skyCtl.hud();
  hud.fps.textContent = `${fps.toFixed(0)} fps` + (post.scale < 0.995 ? ` · ${t('hud.scale')} ${(post.scale * 100).toFixed(0)}%` : '');
  if (festRow) {
    const st = settings().game.festival === false ? null : festState(), line = st?.line || '';
    festRow.hidden = !line;
    festLine(festRow.children[1], line);
    const go = !!line && !!festGoable(); // (the 去看 button: see festGoable)
    const btn = festRow.lastChild, word = go ? festGoWord(st, 'fest.go') : '';
    btn.hidden = !go;
    if (go && btn.textContent !== word) btn.textContent = word;
    festRow.classList.toggle('can', go);
  }
}

// ---------------------------------------------------------------- loop
const allTraffic = []; // every shown district's traffic, this frame
const navFocus = { x: 0, y: 0, z: 0 };
let lastFrame = null; // the time of the last frame drawn (requestAnimationFrame's timestamp, ms)
let night = 0, hudTimer = 0, frames = 0, fpsTime = 0, fps = 60;
const fpsRing = [];
const look = new THREE.Vector3(), filmed = new THREE.Vector3();
// Day (0) or night (1): read it with no argument, or switch at once, without the usual dusk.
function nightNow(v) {
  if (v === undefined) return nightTarget;
  night = nightTarget = v ? 1 : 0;
  setNight(night);
  for (const d of shownList()) d.world.lights.visible = night > 0.02;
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
    const cap = fpsCapNow(), budget = Math.max(1000 / 60, cap ? 1000 / cap : 0);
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
function frame(t) {
  requestAnimationFrame(frame);
  // the frame-rate cap (settings.js); with a card, the map or a menu over the city, or the window in the
  // background, only a few frames a second: the world still keeps time, in steps of up to 0.05 s
  const now = t ?? performance.now(); // (the first call is not from requestAnimationFrame)
  if (skipFrame(!overlay.classList.contains('hidden') || nav?.mapOpen || nav?.searching || settingsOpen(), now)) return;
  // the time between the frames drawn, as the display shows them (their timestamps, not when this runs)
  const elapsed = lastFrame == null ? 0 : Math.max(0, now - lastFrame) / 1000, steps = idling() ? Math.min(4, Math.max(1, Math.ceil(elapsed / 0.05))) : 1, dt = Math.min(elapsed / steps, 0.05);
  lastFrame = now;
  if (recorder && recorder.busy) return; // the recorder steps and draws the game itself
  // (a long gap is the tab coming back or the city loading, not a slow frame)
  if (world && elapsed < 0.25 && !document.hidden && !idling()) quality.frame(elapsed * 1000);
  for (let i = 1; i < steps; i++) tick(dt);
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
    for (const d of shownList()) d.world.lights.visible = e > 0.02;
  }
  // the sky (sky.js) sets the day-night value itself from the real sun, or the fixed looks T picks; a
  // recording keeps the sky exactly as it always was unless its shot asks for a real one (recorder.js)
  if (skyCtl && !(recorder && recorder.busy && !skyCtl.filming)) {
    const t = skyCtl.update(dt, camera);
    if (!(recorder && recorder.busy)) night = nightTarget = t;
    for (const d of shownList()) d.world.lights.visible = t > 0.02;
  }

  if (player) {
    // a scripted drive (autodrive.js, while recording) moves its car, the traffic and its camera itself
    const drive = pose && pose.drive;
    if (drive) drive.advance(dt);
    else {
      if (looker && !pose) looker.update(dt); // this frame's look input, before the player moves
      walkFrom.copy(player.pos);
      player.update(dt);
      if (!pose && streamOn) keepOnStreets();
      if (tour && !pose) tour.camera(dt); // Tour mode: the aerial view, and a wider lens in portrait
      if (touch && !pose) touch.update(dt); // touch flight: the automatic flight to a place chosen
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
      c.update(dt, COAST, player.colliders, [], player.bounds, player.surfaces, player.obstacles);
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
    // every district drawn now runs its own traffic, trees, furniture and trains, in its own frame
    // (district.js); a scripted drive moves the first district's traffic itself
    const focus = eye || (v ? { x: v.x, y: 0, z: v.z } : player.pos);
    const trainTime = mp ? mp.clock(env.uTime.value) : env.uTime.value;
    allTraffic.length = 0;
    if (!fine) far?.group.near?.update(camera.position);
    for (const d of shownList()) {
      d.update(drive && d === firstDistrict ? 0 : dt, camera.position, focus, yieldTo, trainTime, fine);
      for (const c of d.traffic.cars) {
        c.ox = d.offset.x; // (cars.js draws it there; avatars.js bumps into it there)
        c.oz = d.offset.z;
        allTraffic.push(c);
      }
    }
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
    cars.drawDynamic(loose.length || others.length ? allTraffic.concat(v ? loose.filter((c) => c !== v) : loose, others) : allTraffic, camera.position, env.uNight.value);
    if (!fine) {
      // (the map and the route are the current district's, in its metres)
      nav.update(dt, current.local(v || player.pos, navFocus), v ? player.camH + player.orbit : player.yaw, player.mode === 'fly' ? player.pos.y : 0, !!v, hudDest);
      labels.update(camera, player.mode === 'fly' ? 6000 : 1200);
      if (transit) transit.update(camera, !!pose || recorder.busy); // (nothing unless the lines are on in the city: settings game.transit; never in a shot)
    }
    lightShow.update(dt, camera.position);
    // (not in shots, not when switched off in the settings: 游戏 / 花火大会)
    if (festival) festival.update(camera.position, { active: !pose && !eye && settings().game.festival !== false, night: env.uNight.value, ...festOpts() });
    crowd.length = 0;
    if (player.visibleFigure && !mp) crowd.push(player.visibleFigure); // (with multiplayer.js the player walks as their avatar, like everyone: avatars.js)
    for (const p of peds.people) crowd.push(p);
    people.draw(crowd, dt, camera.position);
    if (mp && !fine) mp.update(dt, loose.length ? allTraffic.concat(loose) : allTraffic, !!pose); // (cars: avatars on foot hop out of their way; pose: a shot's camera, which shows no mount of ours)
    if (!fine && !pose) streamWorld(dt); // districts in and out as the player flies (below)
    if (!fine) {
      fader?.update(dt); // what streams in dissolves in (fade.js)
      // the light map baked once for everything that came or went (bakeLights), and tiles let go freed one
      // per frame (each frees by walking the scene for buffers still in use: several in one frame was a 50-80
      // ms stall)
      if (bakeSoon) { bakeSoon = false; bakeNow(); }
      if (freeing.length && freeing[0].next().done) freeing.shift();
    }
    // sound follows what the player is doing
    if (v && v.impact > 1.5 && env.uTime.value - lastThud > 0.18) {
      lastThud = env.uTime.value;
      audio.impact(v.impact);
    }
    // the mecha: unfolding as we take off in it (a sound), its thrusters while we fly
    const mechaOn = !!mp && mp.ride === 'mecha' && player.mode === 'fly' && !pose;
    if (!pose) { // (a shot's camera neither plays it nor arms it again)
      if (mechaOn && !mechaWas && player.active) audio.mechaUnfold();
      mechaWas = mechaOn;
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
        mecha: mechaOn ? 1 : 0, // (flying in the mecha: its thrusters)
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
      updateCompass();
    }
    if (hudTimer >= 0.2) {
      hudTimer = 0;
      updateHud(fps);
    }
  }
}

// ---------------------------------------------------------------- the world: districts in and out
// Flying across Tokyo: the far city (far-city.js) is always there; a district the player comes within LOAD_AT
// of loads in the background, a slice of work between frames (district.js), and appears whole when ready;
// one left further behind than KEEP_TILL is let go. At most MAX_FULL districts are held (a third waits until
// one of them can go). The district the player is in is `current` (setCurrent); the far city is always the
// current district's own (.far.json: dense near it, sparse far off), swapped in the background when the
// player enters another. Where no district's streets are (between districts) the player can fly but not
// land, and walking stops at the edge of the streets (toggleMode, keepOnStreets).
// Off on phones and tablets (Tour mode drives in one district) and with ?nostream.
// (and with ?drive: a driven car knows only the first district's streets and walls)
const STREAMING = !device.tour && !device.touch && !DRIVING && !new URLSearchParams(location.search).has('nostream');
const LOAD_AT = 1800, KEEP_TILL = 3000, MAX_FULL = 2, ENTER_IN = 40; // m
let streamOn = false; // (from the end of boot)
let shared = null; // what every district shares (boot): { landmarkModels, cars }
const solids3d = worldColliders(shownList); // every loaded district's buildings, for the player and the labels
let showFar = () => {}, drawCounts = () => {}, redrawBrand = () => {};
const stream = { log: [], loading: null, farBuilding: null, timer: 0, jobs: 0, wanted: false };
let fader = null; // (boot)
let bakeSoon = false;
const freeing = []; // districts and tiles gone from the picture, to free: generators (district.js disposeSteps), a few ms a frame
let sceneSerial = 0; // changes whenever a district or tile comes into the scene (what is being freed looks again for what is in use)
const note = (msg) => {
  stream.log.push([Math.round(performance.now()), msg]);
  if (stream.log.length > 300) stream.log.shift();
};
const notice = (text) => window.dispatchEvent(new CustomEvent('tokyo:notice', { detail: text }));
// a breath until the next frame has been drawn, for work done between frames
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
// slices of at most about `budget` ms of work per frame (a step that runs longer still runs whole; the long
// ones pause every few ms: steps.js). With the frame's own few ms, well within a sixtieth of a second.
function frameSlice(budget = 8) {
  let t0 = performance.now();
  return async () => {
    if (performance.now() - t0 < budget) return;
    await nextFrame();
    t0 = performance.now();
  };
}
// every dataset's box together, in world metres (how far the player may fly: player.js adds 1.8 km)
function worldBounds() {
  let b = null;
  for (const ds of DATASETS) {
    const x = boxIn(wframe, ds);
    b = b ? { x0: Math.min(b.x0, x.x0), x1: Math.max(b.x1, x.x1), z0: Math.min(b.z0, x.z0), z1: Math.max(b.z1, x.z1) } : { ...x };
  }
  return b;
}
// One map of street light for every district drawn (shaders.js bakeStreetPlaces), in world metres: each
// district's and tile's own lamps and shop fronts, built once as it loaded (district.js light). The map must
// reach past every lamp's pool of light: outside it the map's edge is stretched to the horizon, and a lit edge
// showed as bright streaks radiating from the district at night. Asked for when what is drawn changes, and
// baked once in the next frame (tick), however many times it was asked for.
function bakeLights() {
  bakeSoon = true;
}
function bakeNow() {
  bakeStreetPlaces(renderer, shownList().map((d) => d.light).filter(Boolean));
}
// what shows depends on which districts are drawn: another district's stand-ins, the far city's buildings
function refreshShown() {
  for (const d of districts) for (const si of d.standIns) si.mesh.visible = !shown.has(si.key);
  showFar(settings().graphics);
  fader?.reassert(); // (what is dissolving away stays until it has)
}
// A district that has finished loading goes into the scene, all in one frame.
function attachDistrict(d) {
  const t0 = performance.now();
  d.world.lights.material.uniforms.uScale = lightScale;
  d.world.lights.visible = night > 0.02;
  d.traffic.density = settings().graphics.traffic;
  if (!d.ds.tile) for (const p of festivalPlaces(d.city.meta)) d.city.places.push(p); // (searchable with F: 花火)
  const o = d.offset;
  cars.buildParked(o.x || o.z ? d.parked.map((c) => ({ ...c, x: c.x + o.x, z: c.z + o.z })) : d.parked, d.key); // (one Cars draws every district's: world metres)
  scene.add(d.group);
  sceneSerial++;
  shown.add(d.key);
  labels?.addSet(d.key, d.city.places, d.offset);
  refreshShown();
  bakeLights();
  note(`attached ${d.key} in ${Math.round(performance.now() - t0)} ms`);
}
// (out of the picture at once; its buffers are freed a few ms a frame after, as a tile's are)
function detachDistrict(d) {
  const t0 = performance.now();
  shown.delete(d.key);
  labels?.removeSet(d.key);
  cars.dropParked(d.key);
  d.state = 'gone';
  d.group.removeFromParent();
  const i = districts.indexOf(d);
  if (i >= 0) districts.splice(i, 1);
  refreshShown();
  bakeLights();
  freeing.push(freeSteps(d, `unloaded ${d.key}`));
  note(`detached ${d.key} in ${Math.round(performance.now() - t0)} ms`);
}
function* freeSteps(d, said, done = () => {}) {
  const t0 = performance.now();
  yield* d.disposeSteps(scene, () => sceneSerial);
  done();
  note(`${said} (freed over ${Math.round(performance.now() - t0)} ms, ${d.kept} shared geometries kept)`);
}
// Coming and going with a dissolve (fade.js): a district or tile that has finished loading dissolves in while
// the far city's buildings it replaces dissolve out, pixel for pixel; a tile let go dissolves out while they
// come back. The old side's buildings are drawn with a material of their own while they do.
const farMeshes = () => (far ? far.group.buildings : []).concat(...districts.map((d) => d.standIns.map((s) => s.mesh)));
async function arrive(d) {
  const prepared = fader ? await fader.prepare(d.group, 0) : null;
  if (d.state !== 'ready') throw new Error('cancelled');
  const before = farMeshes().filter((m) => m.visible);
  attachDistrict(d);
  if (!prepared) return;
  const olds = before.filter((m) => !m.visible), material = olds.length ? buildingMaterial() : null;
  fader.start(prepared, { olds: olds.map((mesh) => ({ mesh, material })), done: () => { material?.dispose(); refreshShown(); } });
}
async function leave(d, done) {
  const prepared = fader ? await fader.prepare(d.group, 1) : null;
  const before = new Set(farMeshes().filter((m) => m.visible));
  shown.delete(d.key);
  labels?.removeSet(d.key);
  cars.dropParked(d.key);
  refreshShown();
  bakeSoon = true;
  const gone = () => {
    d.group.visible = false;
    freeing.push(freeSteps(d, `unloaded ${d.key}`, done));
  };
  if (!prepared) return gone();
  const olds = farMeshes().filter((m) => m.visible && !before.has(m)), material = olds.length ? buildingMaterial() : null;
  fader.start(prepared, { dir: -1, olds: olds.map((mesh) => ({ mesh, material })), done: () => { material?.dispose(); gone(); refreshShown(); } });
}
// The railway and subway network of a district (transit.js): its stations to search for, its lines on the maps.
let transitFor = null;
function useTransit(d) {
  transit?.dispose();
  transit = null;
  transitFor = d.key;
  loadTransit(d.key).then((data) => {
    if (!data || transitFor !== d.key || current !== d) return;
    transit = new Transit(data, d.city, d.offset);
    nav.setTransit(transit);
    transit.setMode(settings().game?.transit || 'map', d.group, $('hud'));
    if (window.__game) window.__game.transit = transit;
  });
}
// The district the player is in: the minimap and search, the rail lines, the festivals' line, the room, the
// address bar (?area=, without a reload) and the title follow it.
function setCurrent(d, { quiet = false } = {}) {
  current = d;
  city = d.city;
  world = d.world;
  trees = d.trees;
  street = d.street;
  traffic = d.traffic;
  areaKey = d.key;
  if (quiet) return;
  nav.setCity(d.city, d.graph, d.group, d.offset);
  useTransit(d);
  if (festival) festival.area = d.key;
  mp?.setArea(d.key, d.offset);
  const url = new URL(location.href);
  url.searchParams.set('area', d.key);
  history.replaceState(null, '', url);
  redrawBrand();
  drawCounts();
  // the light show's lasers stand on this district's tallest landmarks (showfx.js), in world metres
  useCityLasers(d.city);
  for (const l of LASER_TOWERS) { l[0] += d.offset.x; l[2] += d.offset.z; }
  notice(t('world.enter', { area: t(`d.${d.key}`) }));
  if (window.__game) Object.assign(window.__game, { city, world, traffic, graph: d.graph, trees, street });
  note(`current ${d.key}`);
}
// The far city around a district (its .far.json), at its offset; the other districts' boxes are kept apart
// in it so that what a drawn district covers is hidden (far-city.js). Built hidden, then swapped in at once.
async function buildFar(d, data, { slice, warm = false, sliced = false }) {
  if (!data) return;
  const boxes = DATASETS.filter((x) => x.key !== d.key).map((x) => {
    const b = boxIn(wframe, x);
    return { key: x.key, box: { x0: b.x0 - d.offset.x, x1: b.x1 - d.offset.x, z0: b.z0 - d.offset.z, z1: b.z1 - d.offset.z } };
  }).concat(tiles ? farTileBoxes(tiles.all, wframe, d) : []); // (each tile's box, less the districts': tiles.js)
  // (near-woods.js: trees in place of the crowns' height field round the viewer, planted between frames)
  const near = { slice: nextFrame, view: (cam) => d.view(cam), lines: () => shownList().map((x) => ({ roads: x.city?.roads, ox: x.offset.x, oz: x.offset.z })) };
  const group = await addFarCity(scene, d.city, data, () => {}, { offset: d.offset, boxes, slice, sliced, hidden: true, near });
  if (warm) await warmUp(d, group.root);
  group.root.visible = false;
  if (d.state !== 'ready') return disposeFarCity(group);
  const old = far, t0 = performance.now();
  far = { key: d.key, group, bounds: d.ds.bounds };
  group.root.visible = true;
  showFar(settings().graphics);
  if (old) disposeFarCity(old.group);
  note(`far swapped in ${Math.round(performance.now() - t0)} ms`);
  if (window.__game) window.__game.farCity = group;
}
async function swapFar(d) {
  stream.farBuilding = d.key;
  const t0 = performance.now();
  note(`far ${d.key}`);
  try {
    const data = await fetch(`/cities/${d.key}.far.json`).then((r) => (r.ok ? r.json() : null));
    await nextFrame();
    await buildFar(d, data, { slice: frameSlice(), warm: true, sliced: true });
    note(`far ready ${d.key} ${Math.round(performance.now() - t0)} ms`);
  } catch (err) {
    console.warn('far city', d.key, err);
  } finally {
    stream.farBuilding = null;
  }
}
async function loadDistrict(ds) {
  const d = new District(ds, wframe);
  districts.push(d);
  stream.loading = d;
  stream.jobs++;
  const t0 = performance.now();
  note(`load ${ds.key}`);
  try {
    // what a drawn district's box holds is that district's: left out here, unless that district itself left
    // this one's box out when it was built (then the overlap is this one's to draw: see district.js)
    const exclude = shownList().filter((x) => !x.exclude?.some((e) => e.key === ds.key)).map((x) => ({ key: x.key, box: x.box }));
    await d.load({ shared, exclude, slice: frameSlice(), fetchBinary });
    await warmUp(d);
    if (d.state !== 'ready') throw new Error('cancelled');
    await arrive(d);
    note(`ready ${ds.key} ${Math.round(performance.now() - t0)} ms`);
  } catch (err) {
    if (err.message !== 'cancelled') console.warn('district', ds.key, err);
    else note(`cancelled ${ds.key}`);
    const i = districts.indexOf(d);
    if (i >= 0) districts.splice(i, 1);
    d.state = 'gone';
    d.group.removeFromParent();
    freeing.push(freeSteps(d, `let go of ${ds.key}`));
  } finally {
    stream.loading = null;
  }
}
// Hand a built district's buffers to the graphics card a few meshes per frame before it is shown, so the
// frame it appears in does not have to upload all of it at once: each batch is drawn once into a tiny
// target with a camera that sees the whole district. The target is of the kind the game draws the scene into
// (post.js: half-float colour, depth, as many samples): the graphics card builds a program's pipeline for
// each kind of target at the first draw into one, so a new program is ready for the real one too.
// opts: { objects (only these, of root), targets (default: the one like the scene's now),
//         draw(batch, render) (default: render()): around each batch's draw }
const warmTargets = new Map(); // samples -> target
const warmTarget = (samples = post.samples) => {
  if (!warmTargets.has(samples)) warmTargets.set(samples, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: true, samples }));
  return warmTargets.get(samples);
};
const warmCam = new THREE.OrthographicCamera(-20000, 20000, 20000, -20000, -5000, 5000);
warmCam.layers.enableAll();
warmCam.position.set(0, 2000, 0);
warmCam.lookAt(0, 0, 0);
async function warmUp(d, root = d.group, alive = () => d.state === 'ready', opts = {}) {
  const mine = [];
  root.traverse((o) => { if (o.isMesh || o.isPoints || o.isLine) mine.push(o); });
  const all = opts.objects || mine;
  const before = renderer.getRenderTarget(), auto = renderer.autoClear;
  warmCam.position.set(d.offset.x, 2000, d.offset.z);
  warmCam.lookAt(d.offset.x, 0, d.offset.z);
  warmCam.updateMatrixWorld();
  let i = 0;
  while (i < all.length && alive()) {
    const t0 = performance.now();
    // (everything as it was again before the frame is drawn: root may be in the picture)
    const was = mine.map((o) => o.visible), hook = root.onBeforeRender, rootVisible = root.visible;
    root.onBeforeRender = () => {};
    root.visible = true;
    for (const o of mine) o.visible = false;
    try {
      const batch = [];
      // a few meshes at a time: about 4 ms of uploads a frame
      while (i < all.length && performance.now() - t0 < 4) {
        const o = all[i++];
        o.visible = true;
        batch.push(o);
        if (batch.length >= 6) break;
      }
      const render = () => {
        for (const target of opts.targets || [warmTarget()]) {
          renderer.setRenderTarget(target);
          renderer.render(root, warmCam);
        }
      };
      if (opts.draw) opts.draw(batch, render);
      else render();
    } finally {
      renderer.setRenderTarget(before);
      renderer.autoClear = auto;
      mine.forEach((o, k) => (o.visible = was[k]));
      root.onBeforeRender = hook;
      root.visible = rootVisible;
    }
    await nextFrame();
  }
}
// one of objects for each material and layout of buffers among them (what a program's pipeline depends on)
function oneOfEach(objects) {
  const seen = new Set();
  return objects.filter((o) => {
    const g = o.geometry, a = Object.entries(g?.attributes || {}).map(([k, x]) => `${k}:${x.itemSize}:${x.normalized}:${x.array?.constructor.name || x.data?.array.constructor.name}:${x.isInterleavedBufferAttribute ? `${x.data.stride}/${x.offset}` : ''}`);
    const key = [].concat(o.material).map((m) => m.uuid).join() + `|${o.type}|${!!o.isInstancedMesh}|${!!g?.index}|${a.join()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
// The dissolves' own programs (fade.js), drawn once at boot behind the start card for every kind of scene
// target the quality ladder may draw into (its sample counts): compileAsync links them off the main thread,
// but the graphics card builds a program's pipeline only at its first draw, and the first fade stood still for
// half a second while it did. The first district's own materials with their variant, and the far city's
// buildings with the old side's material (oldFade: kept for good, so that its program is never let go when a
// fade's own copy is). Nothing shows: the variant is drawn whole (as without it) while the district is in the
// picture, and the far buildings wear the old side's material only while their batch is drawn.
let oldFade = null;
async function warmFades(d) {
  if (!fader) return;
  const t0 = performance.now();
  const targets = [...new Set(quality.steps.map((s) => s[0]).concat(post.samples))].map((n) => warmTarget(n));
  const prepared = await fader.prepare(d.group, 1), t1 = performance.now();
  const mats = new Set(prepared.mats), news = [];
  d.group.traverse((o) => { if ((o.isMesh || o.isPoints || o.isLine) && [].concat(o.material).some((m) => mats.has(m))) news.push(o); });
  try {
    await warmUp(d, d.group, () => d.state === 'ready', { targets, objects: (news.one = oneOfEach(news)) });
  } finally {
    for (const m of prepared.mats) unfadeMaterial(m);
  }
  // (one that is drawn anyway: a far mesh lets its buffers' copies go once they are on the graphics card)
  const olds = far ? far.group.buildings.filter((m) => m.visible).concat(far.group.buildings).slice(0, 1) : [];
  if (olds.length) {
    oldFade = buildingMaterial();
    fadeMaterial(oldFade, -1);
    const swap = (meshes, fn) => {
      const own = meshes.map((m) => m.material);
      for (const m of meshes) m.material = oldFade;
      try { return fn(); } finally { meshes.forEach((m, i) => (m.material = own[i])); }
    };
    // (linked off the main thread first: a far mesh wearing it for the moment compileAsync looks)
    await swap([olds[0]], () => renderer.compileAsync(olds[0], warmCam, scene)).catch(() => {});
    await warmUp(d, far.group.root, () => true, { targets, objects: olds, draw: (batch, render) => swap(batch, render) });
  }
  note(`fades warmed in ${Math.round(performance.now() - t0)} ms (compiled in ${Math.round(t1 - t0)} ms; ${prepared.mats.length} materials, ${news.one?.length} meshes drawn, samples ${[...warmTargets.keys()].join(' ')})`);
}
// Each frame (in tick): which district the player is in, and what to load or let go.
function streamWorld(dt) {
  if (!streamOn || !current) return;
  stream.timer -= dt;
  if (stream.timer > 0) return;
  stream.timer = 0.25;
  const p = player.vehicle || player.pos;
  // in another district once ENTER_IN m inside it and out of the current one's box (a border is not crossed
  // back and forth; where boxes overlap the player stays in the one they came from until they leave it)
  if (!inBox(current.box, p.x, p.z, 0))
    for (const d of shownList()) if (d !== current && !d.ds.tile && inBox(d.box, p.x, p.z, -ENTER_IN)) { setCurrent(d); break; }
  const distOf = (ds) => boxDistance(boxIn(wframe, ds), p.x, p.z);
  // the far city is the current district's own
  if (far?.key !== current.key && !stream.farBuilding && !stream.loading) {
    swapFar(current);
    return;
  }
  // let go what is far behind (never the current district, nor the one whose far city is drawn)
  for (const d of [...districts]) {
    if (d === current || d.key === far?.key || d.state !== 'ready') continue;
    if (distOf(d.ds) > KEEP_TILL) detachDistrict(d);
  }
  // a load no longer wanted stops
  if (stream.loading && distOf(stream.loading.ds) > KEEP_TILL) stream.loading.state = 'gone';
  const want = stream.loading || stream.farBuilding ? null : DATASETS.filter((ds) => !districts.some((d) => d.key === ds.key) && distOf(ds) < LOAD_AT).sort((a, b) => distOf(a) - distOf(b))[0];
  // (tiles and districts share one budget: tiles further off than this district make room for it, tiles.js)
  stream.wanted = !!want && (!tiles || tiles.makeRoom(districtCost(want.key), distOf(want), p, false, true));
  tiles?.update(p); // the tiles around the player: never while a district that can come is wanted or loading
  if (!stream.wanted || tiles?.busy()) return;
  if (tiles && !tiles.makeRoom(districtCost(want.key), distOf(want), p)) return;
  if (districts.length >= MAX_FULL) {
    // make room: the furthest one that may go, if it is further than the one wanted
    const victim = districts.filter((d) => d.state === 'ready' && d !== current && d.key !== far?.key).sort((a, b) => distOf(b.ds) - distOf(a.ds))[0];
    if (!victim || distOf(victim.ds) <= distOf(want)) return;
    detachDistrict(victim);
  }
  loadDistrict(want);
}
// What the maps (nav.js) need of the world: every district's and the tiles' files for the map's pieces and the
// railway network (map-engine.js), in this session's metres; where a destination may be; and the way to
// another district where none stream (phones and tablets: the page reloads there, with the destination).
function mapWorld() {
  const at = (ds) => ({ ...offsetIn(wframe, ds), box: boxIn(wframe, ds) });
  const tilesOn = !new URLSearchParams(location.search).has('notiles');
  return {
    init: {
      t: 'init',
      home: areaKey,
      far: { url: `/cities/${areaKey}.far.json`, ox: 0, oz: 0 }, // (the first district's frame is the session's)
      districts: DATASETS.map((ds) => { const o = at(ds); return { key: ds.key, url: `/cities/${ds.key}.json`, ox: o.x, oz: o.z, box: o.box }; }),
      // (the tiles placed by the world frame's plain shift: within a metre of where tiles.js puts them)
      tiles: tilesOn ? { index: '/tiles/v1/index.json', shift: offsetIn(wframe, WORLD) } : null,
      transit: DATASETS.map((ds) => { const o = at(ds); return { url: `/cities/${ds.key}.transit.json`, ox: o.x, oz: o.z, box: o.box }; }),
    },
    districts: DATASETS.map((ds) => ({ key: ds.key, box: boxIn(wframe, ds) })),
    shown: () => shownList(),
    canGo: (x, z) => {
      if (STREAMING) return inBox(worldBounds(), x, z, 1700) ? 'ok' : 'far'; // (player.js: bounds + 1.8 km)
      if (inBox(current.box, x, z)) return 'ok';
      const ds = DATASETS.find((q) => inBox(boxIn(wframe, q), x, z));
      return ds ? { district: ds.key } : 'notile';
    },
    // 传送 (the map's teleport: teleportTo): as canGo, but walking or driving (streaming) into a district not
    // drawn is the page again there (the streets must be there to land on)
    canTeleport(x, z) {
      const can = this.canGo(x, z);
      if (can !== 'ok' || !STREAMING || !player || player.mode === 'fly' || canLand(x, z)) return can;
      const ds = DATASETS.find((q) => inBox(boxIn(wframe, q), x, z));
      return ds ? { district: ds.key } : 'ok'; // (between the districts: the nearest drawn ground, or flying)
    },
    // the page again in another district: with ?dest= (the place becomes the destination there), or with
    // teleport, ?tp=x,z,mode,yaw,y (the player arrives there at once, in the mode they are in: arriveFromUrl)
    switchTo: (key, x, z, { teleport = false } = {}) => {
      const o = offsetIn(wframe, datasetOf(key)), u = new URL(location.href);
      const lx = (x - o.x).toFixed(1), lz = (z - o.z).toFixed(1);
      u.searchParams.set('area', key);
      u.searchParams.delete(teleport ? 'dest' : 'tp');
      if (!teleport) u.searchParams.set('dest', `${lx},${lz}`);
      else {
        const v = player?.vehicle, yaw = v ? v.h : player?.yaw || 0;
        u.searchParams.set('tp', `${lx},${lz},${player?.mode || 'fly'},${Math.round((yaw * 180) / Math.PI)},${Math.round(player?.pos.y || 0)}`);
      }
      location.href = u;
    },
  };
}
// What showfx.js placeDrones needs of a district (its towers and tall buildings), in world metres.
function worldView(d) {
  const o = d.offset, sh = (p) => p.map((v, i) => v + (i % 2 ? o.z : o.x));
  return {
    towers: (d.city.towers || []).map((t) => ({ ...t, x: t.x + o.x, z: t.z + o.z })),
    buildings: d.city.buildings.filter((b) => (b.t || b.h) >= 120).map((b) => ({ ...b, p: sh(b.p) })),
  };
}
// V: flying down to walk only where there are streets (a district drawn in full)
const canLand = (x, z) => shownList().some((d) => inBox(d.box, x, z, -2));
function toggleMode() {
  if (player.mode === 'fly' && !canLand(player.pos.x, player.pos.z)) {
    const coming = stream.loading && inBox(stream.loading.box, player.pos.x, player.pos.z, 0);
    notice(t(coming ? 'world.loading' : 'world.noland'));
    return;
  }
  player.toggleMode();
}
// On foot, the streets end at the edge of the districts drawn: the player stops there (and is told how to go on).
let edgeSaid = -1e9;
const walkFrom = new THREE.Vector3();
function keepOnStreets() {
  if (player.mode !== 'walk' || canLand(player.pos.x, player.pos.z)) return;
  if (!canLand(walkFrom.x, walkFrom.z)) return; // (already outside somehow: never trap the player)
  player.pos.x = walkFrom.x;
  player.pos.z = walkFrom.z;
  player.vel.x = player.vel.z = 0;
  if (performance.now() - edgeSaid > 4000) {
    edgeSaid = performance.now();
    notice(t('world.edge'));
  }
}

// ---------------------------------------------------------------- 传送 (the big map's teleport: nav.js)
// The player goes straight to a place, in the mode they are in, behind a short dark fade (the camera snaps
// there: no glide). Flying: over the spot at the height flown, or at least 60 m above the tallest roof within
// 50 m. Walking: the nearest pavement, path or open ground, never in a building, on a carriageway, a crossing
// or water. Driving: the nearest lane, keeping left, facing along it, the traffic cleared off it. Where the
// streets are not drawn (between the districts, no tile), walking lands on the nearest drawn ground within
// 600 m, else the player arrives flying (with a notice). The destination goes; the room sees a jump
// (multiplayer.js mp.jumped: the teleport flag), not a glide.
const tpFade = document.createElement('div');
tpFade.id = 'tp-fade';
document.body.append(tpFade);
const segGap = (ax, az, bx, bz, x, z) => {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
  const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
  return Math.hypot(x - ax - dx * u, z - az - dz * u);
};
const inRing = (x, z, p) => {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2)
    if (p[i + 1] > z !== p[j + 1] > z && x < ((p[j] - p[i]) * (z - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) inside = !inside;
  return inside;
};
// the tallest roof within r m of (x, z) (every drawn district's and tile's buildings), 0 if none
function roofTop(x, z, r = 50) {
  const any = (y) => solids3d.hitBox(x, z, 0, r, r, y, 3000);
  if (!any(0.5)) return 0;
  let lo = 0.5, hi = 3000;
  for (let i = 0; i < 16; i++) {
    const m = (lo + hi) / 2;
    if (any(m)) lo = m;
    else hi = m;
  }
  return hi;
}
// Where to stand near (x, z), world metres: { x, z, feet, gap (m to the nearest carriageway's edge) }, or null.
// The candidates: the spot itself, the middle of each footpath near it, and just past each kerb of each road
// near it (the pavement), at the point nearest the spot and a little either way along; the nearest that is
// on drawn ground, clear of every carriageway, crossing and railway track on the ground, out of the water and
// out of every building.
function walkSpot(x, z, reach = 140) {
  const segs = [], water = [], cands = [{ x, z }];
  for (const d of shownList()) {
    if (!inBox(d.box, x, z, reach + 60)) continue;
    const ox = d.offset.x, oz = d.offset.z;
    for (const a of d.city.areas || []) if (a.k === 'water') water.push({ p: a.p, ox, oz });
    // railway tracks on the ground are no place to stand either (2.5 m either side of the line)
    for (const tr of d.city.rails?.t || [])
      for (let i = 0; i + 3 < tr.p.length; i += 2)
        if (Math.max(tr.y?.[i / 2] ?? 0, tr.y?.[i / 2 + 1] ?? 0) < 1.5 && segGap(tr.p[i] + ox, tr.p[i + 1] + oz, tr.p[i + 2] + ox, tr.p[i + 3] + oz, x, z) < reach + 30)
          segs.push([tr.p[i] + ox, tr.p[i + 1] + oz, tr.p[i + 2] + ox, tr.p[i + 3] + oz, 2.5]);
    for (const r of d.city.roads) {
      const p = r.p;
      for (let i = 0; i + 3 < p.length; i += 2) {
        if (r.y && Math.max(r.y[i / 2], r.y[i / 2 + 1]) > 0.3) continue; // (a raised road is walked under)
        const ax = p[i] + ox, az = p[i + 1] + oz, bx = p[i + 2] + ox, bz = p[i + 3] + oz;
        const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
        if (L < 0.01) continue;
        const near = segGap(ax, az, bx, bz, x, z);
        if (near > reach + r.w + 20) continue;
        if (r.k !== 1) segs.push([ax, az, bx, bz, r.w / 2]); // carriageway (0) and crossing (2)
        if (near > reach || r.k === 2) continue;
        const ux = dx / L, uz = dz / L, t0 = Math.max(0, Math.min(L, (x - ax) * ux + (z - az) * uz));
        for (const s of [0, -6, 6, -14, 14]) {
          const t = t0 + s;
          if (t < 0 || t > L) continue;
          const cx = ax + ux * t, cz = az + uz * t;
          if (r.k === 1) cands.push({ x: cx, z: cz, ux, uz });
          else for (const side of [1, -1]) for (const off of [1.4, 2.6]) cands.push({ x: cx - uz * side * (r.w / 2 + off), z: cz + ux * side * (r.w / 2 + off), ux, uz });
        }
      }
    }
  }
  const gapAt = (px, pz) => {
    let g = Infinity;
    for (const q of segs) g = Math.min(g, segGap(q[0], q[1], q[2], q[3], px, pz) - q[4]);
    return g;
  };
  cands.sort((a, b) => (a.x - x) ** 2 + (a.z - z) ** 2 - ((b.x - x) ** 2 + (b.z - z) ** 2));
  for (const c of cands) {
    if (!canLand(c.x, c.z)) continue;
    const gap = gapAt(c.x, c.z);
    if (gap < 0.6) continue;
    if (water.some((w) => inRing(c.x - w.ox, c.z - w.oz, w.p))) continue;
    const feet = Math.max(solids3d.floor(c.x, c.z, 0.3, 0.6), player.surfaces?.heightAt(c.x, c.z, 0.3, 0.6) || 0);
    if (feet > 1.2) continue; // (on top of something: not the street)
    // (nor in a parked car: its outline and a little room, forward being (sin h, -cos h))
    if (cars?.parkedNear(c.x, c.z, 4, []).some((q) => {
      const dx = c.x - q.x, dz = c.z - q.z, along = dx * Math.sin(q.h) - dz * Math.cos(q.h), side = dx * Math.cos(q.h) + dz * Math.sin(q.h);
      return Math.abs(along) < 2.7 && Math.abs(side) < 1.4;
    })) continue;
    if (solids3d.hitBox(c.x, c.z, 0, 0.6, 0.6, feet + 0.25, feet + 2.2)) continue;
    return { x: c.x, z: c.z, feet, gap, ux: c.ux, uz: c.uz };
  }
  return null;
}
// Put the player at (x, z), world metres, in the mode given. Returns what was done (for the tools).
function placeAt(x, z, mode) {
  player.vel.set(0, 0, 0);
  if (mode === 'drive' && player.vehicle) {
    const v = player.vehicle, o = current.offset;
    const at = laneNear(x - o.x, z - o.z, 0, v.h);
    if (at) {
      v.place(at.x + o.x, at.z + o.z, at.h, at.y);
      clearAround(at.x, at.z);
      player.driveCam?.reset();
      return { mode: 'drive', x: at.x + o.x, z: at.z + o.z, h: at.h };
    }
    return { mode: 'drive', none: true };
  }
  if (mode === 'walk') {
    let spot = walkSpot(x, z);
    if (!spot && !canLand(x, z)) {
      // not drawn here: the nearest drawn ground, if near
      let best = null, bd = 600;
      for (const d of shownList()) {
        const b = d.box, m = 25, cx = Math.max(b.x0 + m, Math.min(b.x1 - m, x)), cz = Math.max(b.z0 + m, Math.min(b.z1 - m, z));
        const dd = Math.hypot(cx - x, cz - z);
        if (dd < bd) { bd = dd; best = { x: cx, z: cz }; }
      }
      if (best) spot = walkSpot(best.x, best.z);
    }
    if (spot) {
      player.mode = 'walk';
      player.onGround = false;
      player.pos.set(spot.x, spot.feet + 1.7, spot.z);
      // facing along the pavement (the way nearer the way they faced), not into a shop window
      if (spot.ux !== undefined) {
        const h = Math.atan2(spot.ux, -spot.uz), back = h + Math.PI;
        const off = (a) => Math.abs(Math.atan2(Math.sin(a - player.yaw), Math.cos(a - player.yaw)));
        player.yaw = off(h) <= off(back) ? h : Math.atan2(Math.sin(back), Math.cos(back));
        player.pitch = -0.08;
      }
      player.figure.h = player.yaw;
      return { mode: 'walk', ...spot };
    }
    notice(t('tp.fly'));
  }
  // flying: the height flown, at least 60 m over the roofs within 50 m (where nothing is drawn yet, over the
  // far city's tall buildings, which have no walls until their district or tile comes)
  const roof = Math.max(roofTop(x, z), canLand(x, z) ? 0 : 240);
  player.mode = 'fly';
  player.pos.set(x, Math.min(2400, Math.max(mode === 'fly' ? player.pos.y : 0, roof + 60)), z);
  return { mode: 'fly', x, z, y: player.pos.y, roof };
}
let tpBusy = false;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// place: in the session's metres (nav.js); a station's street spot (place.go) where it has one
async function teleportTo(place) {
  if (!player || tpBusy || recorder?.busy) return null;
  tpBusy = true;
  try {
    if (touch?.touring) touch.endTour();
    touch?.cancelFlight?.();
    nav.cancelDestination();
    const at = place.go || place;
    tpFade.classList.add('on');
    await wait(170);
    const done = placeAt(at.x, at.z, player.mode);
    mp?.jumped?.();
    await nextFrame();
    await nextFrame();
    tpFade.classList.remove('on');
    return done;
  } finally {
    tpBusy = false;
  }
}
// ?tp=x,z,mode,yaw,y (the district's metres, degrees, metres): a teleport from another district's map
// (mapWorld switchTo), taken out of the address again; the player starts there, in that mode
function arriveFromUrl() {
  const u = new URL(location.href), v = u.searchParams.get('tp');
  if (!v) return null;
  u.searchParams.delete('tp');
  history.replaceState(null, '', u);
  const [x, z, mode, yaw, y] = v.split(',');
  const X = +x + current.offset.x, Z = +z + current.offset.z;
  if (!Number.isFinite(X) || !Number.isFinite(Z)) return null;
  if (Number.isFinite(+yaw)) player.yaw = (+yaw * Math.PI) / 180;
  if (Number.isFinite(+y)) player.pos.y = +y;
  if (mode === 'drive' && DRIVING) {
    player.mode = 'walk';
    if (driveNow({ x: X, z: Z })) return { mode: 'drive', x: player.vehicle.x, z: player.vehicle.z, h: player.vehicle.h };
  }
  player.mode = 'fly';
  return placeAt(X, Z, mode === 'walk' || mode === 'drive' ? 'walk' : 'fly');
}

// ---------------------------------------------------------------- boot
async function boot() {
  showCard(['load', 'load.data']);
  // Which district of Tokyo: ?area=shinjuku (the list is in tools/area.mjs).
  areaKey = await chooseArea(); // ?area=, or the start screen's district picker
  showCard(['load', 'load.data']);
  preloadTreeAtlases(); // the biggest download (trees.js), alongside the city's own data rather than after it
  // The world frame of this session is this district's (src/datasets.js): every coordinate the tools, shots
  // and the recorder use stays as it was; other districts stream in at their offsets.
  wframe = frameOf(datasetOf(areaKey));
  // the rest of Tokyo around the district (tools/far-city.mjs); without it the city just ends at the box
  const farReq = trackedFetch(`/cities/${areaKey}.far.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  // the tiles between the districts, if this site has them (tiles.js; ?notiles: without)
  const tileIndexReq = STREAMING && !new URLSearchParams(location.search).has('notiles') ? loadTileIndex() : Promise.resolve(null);
  const brandSub = $('brand-sub');
  const drawBrand = () => (brandSub.textContent = t('brand.sub', { area: t(`d.${areaKey}`) }));
  drawBrand();
  scene.add(groundPlane()); // the ground under everything, for the whole session (city.js)
  scene.onBeforeRender = (r, sc, cam, target) => {
    // the districts' own render hooks (trees, landmarks' far shapes), each with the camera in its frame
    for (const d of shownList()) d.group.onBeforeRender(r, sc, d.view(cam), target);
    far?.group.near?.beforeRender(r, sc, cam, target);
  };
  // what every district shares: the landmark models, the car models (one Cars draws every district's
  // parked and moving cars: cars.js)
  showCard(['load', 'load.landmarks']);
  const [landmarkModels] = await Promise.all([loadLandmarkModels()]);
  cars = new Cars(scene);
  const modelsReq = cars.loadModels();
  shared = { landmarkModels, cars };
  // (a breath between the long steps, so the page never stands frozen for half a second while loading: at
  // most every 40 ms, now that the work pauses every few ms (steps.js), and each breath costs a few ms)
  let breathed = performance.now();
  const breathe = () => {
    if (performance.now() - breathed < 40) return Promise.resolve();
    return new Promise((r) => setTimeout(r)).then(() => (breathed = performance.now()));
  };
  const first = new District(datasetOf(areaKey), wframe);
  firstDistrict = first;
  districts.push(first);
  await first.load({
    shared,
    slice: breathe,
    progress: (kind, arg) => showCard([kind, arg]),
    fetchJson: async (url) => {
      const res = await trackedFetch(url);
      if (!res.ok && url.endsWith(`${areaKey}.json`)) throw new Error(`cities/${areaKey}.json: HTTP ${res.status}（先运行 AREA=${areaKey} npm run data 生成数据）`);
      return res.ok ? res.json() : null;
    },
    fetchBinary, // (gzipped in the production build)
  });
  const models = await modelsReq;
  attachDistrict(first);
  setCurrent(first, { quiet: true });
  const colliders = first.colliders, landmarks = first.landmarks, towers = first.towers, signs = first.signs, bridges = first.bridges, rails = first.rails, roofs = first.roofs, treeModels = first.treeModels;
  const streetPlan = first.plan;
  // Tokyo: the far scenery in surroundings.js is Manhattan's (two rivers, New Jersey, the bridges), so it is
  // off until Tokyo's own is built. See ROADMAP.md, task T5.
  if (city.meta.surroundings === 'manhattan') addSurroundings(scene, city);
  let farCity = null; // (built once the start card is up: see the end of boot)
  showCard(['load', 'load.cars']);
  await new Promise((r) => setTimeout(r));
  const graph = first.graph;
  carRig = new CarRig(scene, cars, lightScale);
  shadow = new SunShadow(renderer, scene);
  people = new People(scene);
  const characters = await people.loadModels();
  // No passers-by in this project (the owner's call: procedural people look uncanny). 220 in the original.
  peds = new Pedestrians(city.roads, { count: 0, radius: 170, kinds: people.kinds });
  useCityLasers(city); // the light show's lasers stand on this district's tallest landmarks
  lightShow = new LightShow(scene, solids3d);
  lightShow.onBurst = (x, z) => audio.burst(Math.hypot(x - camera.position.x, z - camera.position.z));
  // (the festivals' sites in world metres: the runner's frame is the world's; its area follows the player)
  festival = new FestivalRunner({ area: city.meta.key, meta: city.meta, view: new Fireworks(scene), audio });
  festRow = document.createElement('div');
  festRow.id = 'row-fest';
  festRow.hidden = true;
  festRow.innerHTML = '<i class="hud-label"></i><b></b><button type="button" class="fest-go" hidden></button>';
  tx(festRow.firstChild, () => t('fest.label')); // (i18n.js)
  festRow.lastChild.addEventListener('click', (e) => {
    e.stopPropagation();
    goWatchFireworks();
    e.currentTarget.blur();
  });
  $('status').append(festRow);
  nav = new Nav(city, graph, first.group, mapWorld());
  nav.destFromUrl(); // (a destination chosen on another district's map: Nav.choose, mapWorld switchTo)
  labels = new Labels(null, $('hud'));
  for (const d of shownList()) labels.addSet(d.key, d.city.places, d.offset);
  labels.enabled = settings().game?.labels !== false;
  labels.colliders = solids3d; // (labels behind buildings are hidden from street level)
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
  nav.onTeleport = (place) => teleportTo(place); // the big map's 传送
  nav.onCancel = () => touch?.cancelFlight?.(); // 取消导航: a phone's automatic flight there stops too

  // the player walks and flies through every loaded district at once (district.js worldColliders); it may fly
  // anywhere over Tokyo's datasets and a little beyond (player.js keeps it within bounds + 1.8 km)
  const p = new Player(camera, solids3d, city.meta.spawn, STREAMING ? worldBounds() : city.meta.bounds);
  p.solids = solidsAround;
  p.surfaces = worldSurfaces(shownList);
  // what the driven car can hit besides buildings and cars: the street's furniture and trees (obstacles.js)
  p.obstacles = worldObstacles(shownList);
  p.driveColliders = colliders; // (driving, ?drive, stays in the first district: drive.js reads its grid)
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
  looker = createLook({ canvas, player: p, camera, orbit: (x, y) => mp?.orbit(x, y), zoomOrbit: steps => mp?.zoomOrbit(steps), isBusy: () => recorder.busy });
  onSettings((s) => {
    const c = s.controls;
    p.prefs = { flyPitchMove: c.flyPitchMove, autoCentre: c.autoCentre, centreDelay: c.centreDelay };
  });
  mp = createMultiplayer({ scene, camera, player: p, area: areaKey, hud: $('hud'), env, frame: wframe, rig: () => new CarRig(scene, cars, lightScale) });
  // (a district entered before the room was made: its room)
  if (current !== firstDistrict) mp.setArea(current.key, current.offset);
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
  showFar = (g) => {
    if (!far) return;
    showFarCity(far.group, far.bounds, { on: g.far !== false, range: g.farRange || Infinity, shown });
  };
  onSettings((st) => {
    const g = st.graphics;
    shadow.enabled = g.shadows !== false;
    env.uShopDetail.value = g.samples > 0 ? 1 : 0; // (the two lowest presets: shop fronts without their rooms and reflections, shaders.js)
    if (street.wires) street.wires.visible = g.wires !== false;
    showFar(g);
    for (const d of districts) if (d.traffic) d.traffic.density = g.traffic;
    if (g.maxPixels !== pixelBudget) {
      pixelBudget = g.maxPixels;
      resize();
    }
  });
  autoTune({ quality, settings, setPreset, onSettings, busy: () => recorder.busy });
  pauseMenu = createPauseMenu({
    resume: start,
    route: {
      name: () => nav.dest ? placeName(nav.dest) : '',
      stop() {
        nav.cancelDestination();
      },
    },
    // 去看花火: the festival on or soon, else (greyed) when the next one is
    fireworks: {
      line: () => (settings().game.festival === false ? '' : festState().line),
      can: () => !!festGoable(),
      label: () => festGoWord(festState(), 'pause.fireworks'),
      go: () => { if (goWatchFireworks()) start(); },
    },
  });
  onSettingsClose(() => {
    if (overlay.classList.contains('hidden') && !tour?.running) start();
    else if (paused()) pauseMenu.focus();
  });
  // Tour mode (phones and tablets, or ?tour=1): the self-driving car starts on the first tap
  if (device.tour || device.touch) tour = createTour({ player: p, camera, canvas, looker, city, graph, traffic, placeCar: (x, z) => driveNow({ x, z }), resetCar, scaleLights, ...(device.touch && { fly: () => touch.endTour(), menu: pause }) });
  if (device.touch) touch = createTouch({ player: p, camera, looker, nav, tour, pause, mp, toWorld: (x, z) => ({ x: x + current.offset.x, z: z + current.offset.z }), colliders: solids3d });
  createGuide({ player: p, nav, paused }); // the first-visit guide (guide.js: once, keyboard and mouse only)
  // what the feedback dialog attaches (feedback.js shows it to the player before sending)
  setFeedbackContext(() => ({
    area: areaKey,
    // (in the metres of the district the player is in, as everything else about a district)
    pos: p.vehicle ? [p.vehicle.x, p.vehicle.y || 0, p.vehicle.z] : [p.pos.x - current.offset.x, p.pos.y, p.pos.z - current.offset.z],
    mode: touch && !tour.running ? `touch-${p.mode}` : p.mode, tour: !!tour?.running, preset: settings().graphics.preset, scale: post.scale,
    fps: fpsRing.length ? fpsRing.reduce((a, b) => a + b, 0) / fpsRing.length : fps, online: !!mp?.online,
  }));

  // (the district the player is in: drawn again when that changes)
  drawCounts = () => {
    const s = world.stats;
    $('counts').textContent = t('counts', { b: s.buildings.toLocaleString(), r: s.roads.toLocaleString(), t: s.trees.toLocaleString(), c: cars.parkedCount.toLocaleString() });
  };
  redrawBrand = drawBrand;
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
  // ?watch=<festival>: brought here by 去看 in another district (goWatchFireworks), taken out of the address again
  const watchKey = new URLSearchParams(location.search).get('watch');
  if (watchKey) {
    const u = new URL(location.href);
    u.searchParams.delete('watch');
    history.replaceState(null, '', u);
    goWatchFireworks(watchKey, { quiet: true }); // (the notice once the start card is gone: start())
  }
  arriveFromUrl(); // ?tp=: a teleport chosen on another district's map (nav.js _teleport, mapWorld switchTo)
  showCard(['ready']);
  overlay.classList.add('ready');
  showReady(); // the nickname row on the start card
  performance.mark('tokyo:card'); // (tools/load-bench.mjs: when the start card says the city is ready)

  // The rest of Tokyo around the district (far-city.js), built after the start card is up: the card comes
  // half a second sooner, and the far city is there a moment later (before window.__game, which the tools wait for).
  fader = new Fader(renderer, scene, camera);
  const tileIndex = await tileIndexReq, tileSets = tileIndex ? tileDatasets(tileIndex, datasetOf(areaKey)) : [];
  if (tileSets.length)
    tiles = new TileStream(tileSets, {
      wframe, shared, scene, fetchBinary, slice: () => frameSlice(), warm: (d) => warmUp(d), arrive, leave,
      districts: () => districts, districtBusy: () => !!(stream.loading || stream.farBuilding), districtWanted: () => stream.wanted,
      // (districts a nearer tile may send away: not the one the player is in, nor the one whose far city is drawn)
      districtVictims: (p) => districts.filter((d) => d.state === 'ready' && d !== current && d.key !== far?.key)
        .map((d) => ({ dist: boxDistance(d.box, p.x, p.z), cost: districtCost(d.key), go: () => detachDistrict(d) })),
      density: () => settings().graphics.traffic,
    });
  await buildFar(first, await farReq, { slice: () => new Promise((r) => setTimeout(r)) });
  farCity = far?.group || null;
  await warmFades(first);

  // the railway and subway network (tools/transit.mjs): stations to search for, lines on the maps; fetched
  // now, after the city, so it never holds up the first load (and the game is whole without it). The
  // current district's (setCurrent loads it again for each district the player enters).
  useTransit(first);
  onSettings((st) => transit?.setMode(st.game?.transit || 'map', current.group, $('hud'))); // off / maps / maps and city

  performance.mark('tokyo:ready');
  // handy for debugging from the console
  window.__game = { tour, touch, pause, labels, shadow, quality, setPreset, settings, mp, looker, settingsOpen, THREE, renderer, scene, camera, player, tick, viewport, nightNow, env, world, city, cars, traffic, graph, nav, trees, roofs, audio, people, peds, characters, landmarks, towers, signs, street, bridges, rails, lightShow, fireLight, fireFireworks, festival, goWatchFireworks, nearestFestival, loose, directorUI, carRig, driveNow, resetCar, DriveSim, driveWorld, driveShot, director, recorder, record, post, models, treeModels, enterCar, teleportTo, placeAt, walkSpot, farCity, setNight: (v) => skyCtl.setMode(v ? 'night' : 'day'), sky: skyCtl, startWeatherFeed, get weatherFeed() { return weatherFeed; },
    // the world of several districts (src/datasets.js, src/district.js): what is loaded, which one the player
    // is in, the far city drawn now, and the streaming (stream.log: what it did and when)
    districts, get current() { return current; }, get far() { return far; }, frame: wframe, shown, stream, transit, tiles, fader };
  streamOn = STREAMING;
}

frame();
window.__build = '2026-11-28.4'; // changing this changes the bundle's file name (see docs: a bad cached copy of a hashed file can only be escaped by a new name)
boot().catch((err) => {
  console.error(err);
  showCard(['failed', String(err.message || err)]);
});
