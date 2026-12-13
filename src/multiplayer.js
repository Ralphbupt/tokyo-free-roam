// Other players in the same district, and what everyone shares: glue between the game (main.js), the
// connection (net.js) and the drawing (remote-players.js). Without a configured server (see net.js
// roomUrl) it stays offline, and only the local extras work (the sword chase view, emotes do nothing).
//
// Shared with the room:     our pose ~12 times a second while moving; the world (time of day, weather and the
//                           server's clock; T asks for a time, the server rate-limits); the light show (G) and
//                           fireworks (K) for everyone; emotes 1-4; horn (Y)
// Driven by the server clock: the trains (src/trains.js is a pure function of time)
// Kept local (they differ between players): the AI traffic and the signals it runs, parked cars, cars
//                           knocked about. Remote players' cars are solid to our car (soft collision only).
//
// main.js uses: mp.cars (far cars, drawn with the traffic), mp.allCars (to bump into), mp.clock(), mp.update(dt),
// mp.key(code), mp.chase(), mp.shareShow(from, dir), mp.shareFireworks(seed, at, yaw), mp.requestTime(mode),
// and sets mp.onWorld(world, now) / mp.onShow(from, dir) / mp.onFireworks({ seed, at, yaw }).
// The nearest remote cars are drawn by their own CarRig (rolling, steering wheels, lamps): rig() makes one.
//
// Rooms: a server with a world room (docs/PROTOCOL.md) has everyone in one room and sends each player only
// who is near; then what goes over the wire is in the world frame (src/world-frame.js converts to and from
// the session's frame), flying between districts changes nothing, people coming into or going out of view
// (join / leave with aoi) are not announced, and the count is the server's online total. Otherwise one room
// per district, as below.

import * as THREE from 'three';
import { Net, roomUrl } from './net.js';
import { RemotePlayers, SelfSword } from './remote-players.js';
import { COLOURS, EMOTES, FLAG_LIGHTS, FLAG_BOOST, FLAG_BRAKE, FLAG_REST, FLAG_TELEPORT, FX_FIREWORKS, TIME_MODES } from './net-protocol.js';
import { profile, saveProfile, device } from './start-screen.js';
import { NetHud } from './net-hud.js';
import { settings, onSettings } from './settings.js';
import { session } from './auth.js';
import { avatarSystem, avatarKey, avatarIndex, avatarInfo, carBump } from './avatars.js';
import * as mecha from './mecha.js';
import { mechaSystem, wireAv } from './mecha.js';
import * as avatarKit from './avatars.js';
import { t, tx } from './i18n.js';
import { worldMap } from './world-frame.js';
import { datasetOf } from './datasets.js';

const SEND_HZ = 12;

// frame: the session's frame (lat0, lon0, mx, mz: the first district's; main.js wframe)
export function createMultiplayer({ scene, camera, player, area, hud, env, rig = null, frame = null }) {
  const url = roomUrl();
  const remote = new RemotePlayers(scene, hud);
  const ui = new NetHud(hud, remote);
  const me = profile();
  const rideNow = () => (settings().game.ride === 'sword' ? 'sword' : 'mecha'); // the flying mount (settings.js; the mecha by default)
  let ride = rideNow();
  const sword = new SelfSword(scene, COLOURS[me.colour], avatarKey(me.avatar), ride);
  const avatars = avatarSystem(scene);
  const mechas = mechaSystem(scene);
  let net = null, started = false, sendT = 0, still = 0, rested = true, lastMode = '', lastSent = null;
  // The room is the district's (one room per district: docs/PROTOCOL.md); what goes over the wire is in that
  // district's metres. Flying into another district switches rooms (mp.setArea): off is where that
  // district's origin lies in the world (src/datasets.js), so world = room + off.
  let off = { x: 0, z: 0 };
  const toRoom = (p) => (off.x || off.z ? { ...p, x: p.x - off.x, z: p.z - off.z } : p);
  // In the world room the wire is in the world frame instead (net.frame === 'world').
  const wmap = worldMap(frame || datasetOf(area));
  const inWorld = () => net?.frame === 'world';
  const toWire = (p) => (inWorld() ? wmap.toWorld({ ...p }) : toRoom(p));
  const fromWire = (x, z) => (inWorld() ? wmap.fromWorld({ x, z }) : { x: x + off.x, z: z + off.z });
  const pose = { mode: 'fly', vehicle: null, flags: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vy: 0, vz: 0, steer: 0 };
  const RIGS = 3, rigs = []; // the nearest remote cars, drawn in full (car-rig.js)
  const near = [];
  const mp = {
    online: false,
    cars: [], // remote cars beyond the rigs: drawn as instances with the traffic
    allCars: remote.cars,
    world: null,
    chaseView: ride === 'mecha', // (the mecha is meant to be seen: its flyers start in the chase view; X still switches)
    selfInShots: false, // (true: a shot's camera shows our flying mount too: stills of the mecha itself)
    onWorld: () => {},
    onShow: () => {},
    onFireworks: () => {},
    remote,
    kit: { mecha, avatars: avatarKit, own: () => sword }, // (for tests and stills: the same modules the game uses, our own mount)
    get net() { return net; },
    get ride() { return ride; }, // our flying mount: 'sword' | 'mecha'
  };

  onSettings((s) => {
    remote.showNames = s.game.names;
    remote.nameReach = s.game.nameReach;
    // another mount: ours at once, and a fresh hello so the others see it too (the hello is where `av` goes)
    if (rideNow() !== ride) {
      setInspecting(false);
      ride = rideNow();
      mp.chaseView = ride === 'mecha';
      window.dispatchEvent(new Event('tokyo:profile'));
    }
  });

  function start() {
    if (started || !url) return;
    started = true;
    const p = profile();
    sword.setColour(COLOURS[p.colour] || COLOURS[0], avatarKey(p.avatar), ride);
    const world = !new URLSearchParams(location.search).has('districtroom');
    net = new Net(url, area, { name: p.name, colour: p.colour, av: wireAv(avatarIndex(avatarKey(p.avatar)), ride), token: session()?.token }, { world });
    net.onStatus = (status, text) => {
      mp.online = status === 'online';
      ui.status(status, text);
    };
    net.onWelcome = (m) => {
      remote.clear();
      for (const o of m.players) remote.add(o);
      ui.self(m);
      ui.total = inWorld() && Number.isInteger(m.online) ? m.online : null; // (a district room: everyone in it is shown)
      ui.refresh(net?.id);
      mp.world = m.world;
      if (settings().game.sharedTime && m.world) mp.onWorld(m.world, true);
      lastSent = null; // send our pose straight away
    };
    // (aoi: came into or went out of view in the world room; still online, so no notice)
    net.onJoin = (m) => {
      remote.add(m);
      ui.refresh(net?.id);
      if (!m.aoi) ui.toast(t('mp.join', { name: m.name }));
    };
    net.onLeave = (m) => {
      if (m.all) remote.clear();
      else {
        const p = remote.players.get(m.id);
        if (p && !m.aoi) ui.toast(t('mp.leave', { name: p.name }));
        remote.remove(m.id);
      }
      ui.refresh(net?.id);
    };
    // the total is the server's alone (it says when it changed, at most every 10 s; the HUD shows at least those shown)
    net.onOnline = (m) => {
      if (!inWorld() || !Number.isInteger(m.n)) return;
      ui.total = m.n;
      ui.refresh(net?.id);
    };
    net.onSnap = (s) => {
      if (inWorld()) for (const q of s.players) wmap.fromWorld(q);
      else if (off.x || off.z) for (const q of s.players) { q.x += off.x; q.z += off.z; }
      remote.receive(s, net?.id);
    };
    net.onWorld = (m) => {
      if (m.busy) return ui.toast(t('mp.busyTime'));
      mp.world = m;
      if (settings().game.sharedTime) mp.onWorld(m, false);
    };
    net.onEvent = (m) => {
      const who = remote.players.get(m.from);
      if (m.k === 'show' && m.from !== net?.id) {
        const o = fromWire(m.o[0], m.o[2]);
        mp.onShow(new THREE.Vector3(o.x, m.o[1], o.z), new THREE.Vector3(...m.d), who?.name);
      } else if (m.k === 'fx' && m.f === FX_FIREWORKS && m.from !== net?.id && m.a.length === 5) {
        const o = fromWire(m.a[1], m.a[3]);
        mp.onFireworks({ seed: m.a[0], at: [o.x, m.a[2], o.z], yaw: m.a[4] });
      }
      else if (m.k === 'emote') remote.emote(m.from, m.e);
      else if (m.k === 'horn' && who?.view) honk(who.view, camera.position);
    };
    net.start();
    if (!mp.hooked) window.addEventListener('pagehide', () => net?.stop());
    mp.hooked = true;
  }

  // Into another district's room: leave this one, join that one (the next update joins, as at the start).
  // offset: where its origin lies in the world.
  mp.setArea = (key, offset = { x: 0, z: 0 }) => {
    if (key === area) return;
    area = key;
    off = { x: offset.x, z: offset.z };
    mp.area = key;
    if (net) net.area = key; // (the district's room, should the server lose its world room on a restart)
    if (net?.world) return; // one world room for the whole trip: nothing to switch
    if (net) {
      net.stop();
      net = null;
      started = false;
      remote.clear();
      ui.refresh?.(null);
    }
    lastSent = null;
  };
  mp.area = area;

  // what we look like to the others, from the player (and the car they drive)
  function readPose() {
    const v = player.vehicle;
    pose.mode = player.mode;
    pose.flags = 0;
    if (v) {
      pose.vehicle = v.type;
      pose.x = v.x; pose.y = v.y || 0; pose.z = v.z;
      pose.yaw = v.h; pose.pitch = v.pitch || 0;
      pose.vx = v.vx; pose.vy = v.vy || 0; pose.vz = v.vz;
      pose.steer = Math.max(-1, Math.min(1, (v.steer || 0) / 0.6)); // (0.6 rad: drive.js maxSteer at rest)
      pose.flags |= FLAG_LIGHTS;
      if (v.braking || v.handbrake) pose.flags |= FLAG_BRAKE;
    } else {
      pose.vehicle = null;
      pose.x = player.pos.x; pose.z = player.pos.z;
      pose.y = player.mode === 'walk' ? player.pos.y - 1.7 : player.pos.y; // feet on foot, the eye flying
      pose.yaw = player.yaw; pose.pitch = player.pitch;
      pose.vx = player.vel.x; pose.vy = player.vel.y; pose.vz = player.vel.z;
      pose.steer = 0;
    }
    if (player.key?.('ShiftLeft') || player.key?.('ShiftRight')) pose.flags |= FLAG_BOOST;
    return pose;
  }
  const moved = (a, b) => !b || a.mode !== b.mode || Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z) > 0.03 || Math.abs(a.yaw - b.yaw) > 0.01 || Math.abs(a.pitch - b.pitch) > 0.02;

  // the map's teleport (main.js teleportTo): the next pose sent is flagged a jump, however short the way, and
  // the chase camera is put straight behind us there (no glide across the city)
  let jumped = false;
  mp.jumped = () => {
    jumped = !!net;
    chaseFresh = true;
    if (sword.rig) sword.rig.h = null; // (our avatar faces the way we look there, not the way it last walked)
  };

  // cars: the traffic and loose cars near us (main.js), so avatars on foot can hop out of their way
  // directed: a shot's camera (stills, recordings, the director): our flying mount is not in the picture
  mp.update = (dt, cars = null, directed = false) => {
    if (player.active) start();
    const p = readPose();
    avatars.begin(camera, env.uNight.value);
    mechas.begin(camera, env.uNight.value);
    // ourselves as the others see us: riding the sword in the fly chase view, our avatar when walking in
    // third person (main.js draws no human figure for the player); the camera frames the avatar we chose
    const info = avatarInfo(sword.rig.key);
    player.aimHeight = info.aim;
    player.armScale = info.arm;
    if (player.mode === 'walk' && cars) {
      const push = carBump(p.x, p.y, p.z, cars);
      if (push && sword.rig.bumpT > 1.2) {
        // a real hop aside (the player's own physics carries it: walls still stop it)
        sword.rig.bump(push[0], push[1]);
        player.vel.x += push[0] * 4;
        player.vel.z += push[1] * 4;
        player.vel.y = 5.5;
        player.onGround = false;
      }
    }
    remote.traffic = cars;
    if ((mp.chaseView && player.mode === 'fly' && (!directed || mp.selfInShots)) || (player.mode === 'walk' && player.thirdPerson && (player.arm ?? 1) * player.armLen > 0.9)) sword.draw(p, dt, env.uNight.value, { ground: player.onGround }); // (not when the arm is squeezed to the head)
    else sword.hide();
    if (net) {
      sendT += dt;
      const changed = moved(p, lastSent);
      if (changed) {
        still = 0;
        rested = false;
        net.wake();
      } else still += dt;
      if (sendT >= 1 / SEND_HZ && (changed || p.mode !== lastMode || jumped)) {
        // a jump (the map's teleport, entering a car) is not motion: say so, so nobody sees us glide there
        if (jumped || (lastSent && Math.hypot(p.x - lastSent.x, p.z - lastSent.z) > 320 * Math.max(sendT, 0.05) + 10)) p.flags |= FLAG_TELEPORT;
        jumped = false;
        net.pose(toWire(p));
        lastSent = { ...p };
        lastMode = p.mode;
        sendT = 0;
      } else if (!rested && still > 0.25) {
        net.pose(toWire({ ...p, vx: 0, vy: 0, vz: 0, flags: p.flags | FLAG_REST })); // stopped: the last word
        rested = true;
      }
      remote.update(dt, net.now(), camera, env.uNight.value);
      drawRigs();
      ui.tick(dt, net);
    }
    avatars.end();
    mechas.end();
  };

  // the nearest few remote cars get a full CarRig each; the rest go to the traffic's instanced drawing
  function drawRigs() {
    near.length = 0;
    for (const c of remote.cars) near.push(c);
    const p = camera.position;
    near.sort((a, b) => (a.x - p.x) ** 2 + (a.z - p.z) ** 2 - ((b.x - p.x) ** 2 + (b.z - p.z) ** 2));
    mp.cars.length = 0;
    for (let i = 0; i < near.length; i++) {
      const close = rig && i < RIGS && (near[i].x - p.x) ** 2 + (near[i].z - p.z) ** 2 < 250 ** 2;
      if (!close) mp.cars.push(near[i]);
    }
    for (let i = 0; i < RIGS; i++) {
      const c = near[i] && (near[i].x - p.x) ** 2 + (near[i].z - p.z) ** 2 < 250 ** 2 ? near[i] : null;
      if (!rigs[i] && c && rig) rigs[i] = rig();
      if (rigs[i]) rigs[i].update(c);
    }
  }

  // the shared clock for what runs on time (trains), in seconds; the local clock when offline
  mp.clock = (local) => (net && net.online ? (net.now() / 1000) % 86400 : local);

  // T: the time of day is the room's (unless the player chose local time in the settings)
  mp.requestTime = (mode) => {
    if (!mp.online || !settings().game.sharedTime || !TIME_MODES.includes(mode)) return false;
    net.time(mode);
    return true;
  };
  // K: the same fireworks show for everyone (same seed, site and direction)
  mp.shareFireworks = (seed, at, yaw) => {
    if (!mp.online) return;
    const o = inWorld() ? wmap.toWorld({ x: at[0], z: at[2] }) : { x: at[0] - off.x, z: at[2] - off.z };
    net.event('fx', { f: FX_FIREWORKS, a: [seed, o.x, at[1], o.z, yaw] });
  };
  // G: tell the room where the light was fired from
  mp.shareShow = (from, dir) => {
    if (!mp.online) return;
    const o = inWorld() ? wmap.toWorld({ x: from.x, z: from.z }) : { x: from.x - off.x, z: from.z - off.z };
    net.event('show', { o: [o.x, from.y, o.z], d: [dir.x, dir.y, dir.z] });
  };

  // keys only multiplayer uses (codes after the player's key bindings): returns true when handled
  // (Y is the horn only while driving; otherwise it falls through)
  mp.key = (code) => {
    const emote = { Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3 }[code];
    if (emote !== undefined) {
      sword.rig.emote(emote); // our own avatar plays it (online or not)
      if (net && mp.online) {
        net.event('emote', { e: emote });
        ui.toast(`${EMOTES[emote]}`);
      }
      return true;
    }
    if (code === 'KeyY' && player.mode === 'drive') {
      honk(null, null);
      if (mp.online) net.event('horn', {});
      return true;
    }
    if (code === 'KeyG' && player.mode === 'fly' && ride === 'mecha') {
      setInspecting(!inspecting);
      mp.chaseView = true;
      chaseFresh = true;
      if (inspecting) selectView(0, true);
      else ui.toast(t('mecha.on'));
      return true;
    }
    if (code === 'KeyX') {
      setInspecting(false);
      mp.chaseView = !mp.chaseView;
      ui.toast(t(ride === 'mecha' ? (mp.chaseView ? 'mecha.on' : 'mecha.off') : mp.chaseView ? 'sword.on' : 'sword.off'));
      return true;
    }
    if (code === 'Tab') {
      ui.toggleList();
      return true;
    }
    return false;
  };

  // The chase view: while flying, the camera sits behind and above the sword (call after player.update).
  const back = new THREE.Vector3(), up = new THREE.Vector3();
  // It trails a little (a spring, so speed shows) and banks gently into turns; first person stays level.
  const chasePos = new THREE.Vector3(), want = new THREE.Vector3();
  let chaseFresh = true, lastYaw = 0, bank = 0, lensAdded = 0, arm = 0;
  // the mecha's camera: off to the right and above at a hover (three-quarters: the visor, a shoulder, a wing),
  // straight behind at speed; on taking off it swings round to the face for a moment (reveal), and after a
  // few seconds hovering untouched it drifts half round (idle); any input brings it straight back
  let side = 0, reveal = 0, revealT = 1, idle = 0, idleT = 0, lastPitch = 0, wasDeployed = 1, angS = 0;
  const smooth01 = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
  const lookQ = new THREE.Quaternion(), turnQ = new THREE.Quaternion(), aimM = new THREE.Matrix4(), target = new THREE.Vector3(), Yup = new THREE.Vector3(0, 1, 0);
  // the mecha's lens widens a little at speed (a few degrees, eased: a strong widening makes people queasy)
  const lens = (extra) => {
    if (!extra && !lensAdded) return; // (never touched: the lens is the settings' or a driving camera's)
    const fov = settings().graphics.fov + extra;
    lensAdded = extra;
    if (Math.abs(camera.fov - fov) < 0.01) return;
    camera.fov = fov;
    camera.updateProjectionMatrix();
  };
  // Orbit independently of the pilot's heading, including in multiplayer.
  let inspecting = false, azimuth = 0, elevation = 0;
  let zoom = 1, zoomTarget = 1, focusY = -1.35, preset = 0, turning = false;
  const views = [
    { key: 'mecha.full', angle: Math.PI - 0.28, y: -1.35, zoom: 1 },
    { key: 'mecha.chest', angle: Math.PI + 0.24, y: -0.42, zoom: 1.92 },
    { key: 'mecha.engines', angle: 0.32, y: -0.96, zoom: 1.77 },
  ];
  const dock = document.createElement('div');
  dock.className = 'inspect-dock';
  const buttons = views.map(({ key }, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    tx(button, () => t(key));
    button.addEventListener('click', () => selectView(index));
    dock.append(button);
    return button;
  });
  const hint = document.createElement('small');
  const updateHint = () => {
    dock.classList.toggle('locked', !!document.pointerLockElement);
    hint.textContent = t(device.touch ? 'mecha.pinch' : document.pointerLockElement ? 'mecha.locked' : 'mecha.wheel');
  };
  document.addEventListener('pointerlockchange', updateHint);
  dock.append(hint);
  hud.append(dock);
  function selectView(index, snap = false) {
    preset = index;
    const view = views[index];
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)));
    turning = !snap;
    zoomTarget = view.zoom;
    if (snap) {
      azimuth = view.angle - player.yaw;
      elevation = 0.08;
      zoom = view.zoom;
      focusY = view.y;
      updateHint();
    }
  }
  mp.nextInspection = () => selectView((preset + 1) % views.length);
  mp.zoomOrbit = (steps) => {
    if (!inspecting) return false;
    zoomTarget = Math.max(0.8, Math.min(2.4, zoomTarget * Math.exp(-steps * 0.15)));
    return true;
  };
  const setInspecting = (active) => {
    inspecting = active;
    hud.classList.toggle('inspecting', active);
  };
  mp.endInspection = () => setInspecting(false);
  mp.isInspecting = () => inspecting;
  mp.orbit = (dx, dy) => {
    if (!inspecting) return false;
    turning = false;
    azimuth -= dx;
    elevation = Math.max(-0.65, Math.min(1.1, elevation - dy));
    return true;
  };
  mp.chase = (dt = 1 / 60) => {
    if (inspecting) {
      const axes = player._axes();
      if (player.mode !== 'fly' || axes.f || axes.r || axes.u) setInspecting(false);
      else {
        lens(0);
        // Fit both the wing span and the feet even on a portrait screen.
        const view = views[preset], ease = 1 - Math.exp(-dt * 9);
        if (turning) {
          const delta = view.angle - player.yaw - azimuth;
          azimuth += Math.atan2(Math.sin(delta), Math.cos(delta)) * ease;
          elevation += (0.08 - elevation) * ease;
        }
        zoom += (zoomTarget - zoom) * ease;
        focusY += (view.y - focusY) * ease;
        const full = 1.45 + 3.52 / (Math.tan(camera.fov * Math.PI / 360) * Math.min(1, camera.aspect));
        const radius = Math.max(2.95, full / zoom);
        target.copy(player.pos);
        target.y += (sword.mecha?.lift || 0) + focusY;
        camera.position.setFromSphericalCoords(radius, Math.PI / 2 - elevation, azimuth).add(target);
        camera.position.y = Math.max(0.5, camera.position.y);
        camera.lookAt(target);
        camera.updateMatrixWorld();
        chaseFresh = true;
        idleT = idle = reveal = arm = 0;
        revealT = wasDeployed = 1;
        angS = side;
        return;
      }
    }
    if (!mp.chaseView || player.mode !== 'fly') {
      chaseFresh = true;
      reveal = idle = idleT = 0;
      revealT = 1;
      angS = side;
      wasDeployed = 0;
      lens(0);
      return;
    }
    back.set(0, 0, 1).applyQuaternion(camera.quaternion);
    up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    let aim = 0; // (how far the camera turns to look at the mecha rather than where the player looks)
    if (ride === 'mecha') {
      // a 5 m machine: the camera stands further back and higher, so it never fills the picture; it trails
      // less at speed (the spring stiffens), so the mecha stays readable; the lens a few degrees wider
      const fast = Math.min(1, Math.max(0, (player.speed - 20) / 120));
      arm += (fast - arm) * (1 - Math.exp(-dt * 2));
      const narrow = Math.min(2, Math.max(1, 1 / camera.aspect)) ** 0.7; // (a phone held upright: the picture is narrow, stand back more)
      // input: a key, the touch stick and buttons (player._axes), or the view turning (mouse, finger, pad)
      const ax = player._axes ? player._axes() : null;
      let key = false;
      for (const k of player.keys) if (k !== 'KeyV') key = true; // (V itself, still held from taking off, is not input)
      const input = key || (ax && (ax.f || ax.r || ax.u)) || Math.abs(player.yaw - lastYaw) > 1e-4 || Math.abs(player.pitch - lastPitch) > 1e-4;
      lastPitch = player.pitch;
      const m = sword.mecha, deployed = m ? m.deploy : 1;
      if (m && m.flying && wasDeployed < 0.05 && deployed > 0) revealT = 0; // (it has just begun to unfold)
      wasDeployed = deployed;
      if (input && revealT < 1 && revealT > 0.05) revealT = 1; // (cancelled at once by anything the player does)
      revealT = Math.min(1, revealT + dt);
      reveal = revealT < 0.4 ? smooth01(revealT / 0.25) : 1 - smooth01((revealT - 0.4) / 0.45); // (round in 0.25 s, a look, back by 0.85 s)
      idleT = input ? 0 : idleT + dt;
      const idleWant = idleT > 4 ? Math.min(Math.PI, (idleT - 4) * 0.22) : 0;
      idle += (idleWant - idle) * (1 - Math.exp(-dt * (input ? 6 : 2)));
      side += ((1 - arm) * 0.7 / narrow ** 2 - side) * (1 - Math.exp(-dt * 3));
      // (radians round to the right from straight behind; eased, and the camera kept on the circle, so it swings
      // round the mecha rather than cutting through it)
      angS += (side + idle + reveal * 2.75 - angS) * (1 - Math.exp(-dt * 12));
      const ang = angS, round = Math.min(1, Math.max(0, (ang - side) / 0.9));
      const dist = (12.5 - 1.5 * arm) * narrow * (1 - 0.38 * round), h = (2.6 + 1.3 * arm) * narrow * (1 - 0.7 * round) + 0.6 * round;
      target.copy(camera.position).addScaledVector(Yup, -0.5);
      want.copy(back).multiplyScalar(dist).applyAxisAngle(Yup, ang).add(camera.position).addScaledVector(up, h);
      // the view turns a little toward the mecha at the side (less off to the side on a narrow screen), and looks
      // right at it when swung round
      turnQ.setFromAxisAngle(Yup, side * 0.6);
      camera.quaternion.premultiply(turnQ);
      aim = round; // (swung round: it looks at the mecha)
      lens(chaseFresh ? 0 : 7 * arm * arm * (3 - 2 * arm));
    } else {
      lens(0);
      want.copy(camera.position).addScaledVector(back, 5).addScaledVector(up, 1.1);
    }
    const turn = chaseFresh ? 0 : Math.atan2(Math.sin(player.yaw - lastYaw), Math.cos(player.yaw - lastYaw)) / Math.max(dt, 1e-3);
    lastYaw = player.yaw;
    if (chaseFresh) {
      chasePos.copy(want);
      bank = 0;
      chaseFresh = false;
    } else {
      chasePos.lerp(want, 1 - Math.exp(-dt * (ride === 'mecha' ? Math.min(40, 9 + 0.15 * player.speed + 30 * Math.min(1, Math.abs(angS - side))) : 9)));
      bank += (Math.max(-0.2, Math.min(0.2, -turn * 0.06)) - bank) * (1 - Math.exp(-dt * 4));
    }
    camera.position.copy(chasePos);
    if (aim > 0.001) {
      aimM.lookAt(camera.position, target, Yup);
      lookQ.setFromRotationMatrix(aimM);
      camera.quaternion.slerp(lookQ, aim);
    }
    camera.rotation.z = bank;
    if (ride === 'mecha' && arm > 0.01) camera.rotateX(-0.1 * arm); // (and looks down on its back a little at speed)
    camera.updateMatrixWorld();
  };

  // a new nickname, colour, avatar or sign-in: our own sword and avatar, and a fresh hello to the room
  window.addEventListener('tokyo:profile', () => {
    sword.setColour(COLOURS[profile().colour] || COLOURS[0], avatarKey(profile().avatar), ride);
    if (net) {
      net.stop();
      net = null;
      started = false;
      remote.clear();
    }
  });
  // the avatar picked in the settings: kept with the profile, then the same as any profile change
  window.addEventListener('tokyo:avatar', (e) => {
    saveProfile({ ...profile(), avatar: avatarKey(e.detail) });
    window.dispatchEvent(new Event('tokyo:profile'));
  });
  window.addEventListener('tokyo:notice', (e) => ui.toast(e.detail));
  return mp;
}

// A short two-tone horn, quieter with distance (WebAudio, made on first use).
let audioCtx = null;
function honk(at, ear) {
  try {
    audioCtx ||= new AudioContext();
    const d = at && ear ? Math.hypot(at.x - ear.x, at.y - ear.y, at.z - ear.z) : 0;
    const level = 0.18 * Math.max(0, 1 - d / 300) * settings().audio.master;
    if (level < 0.005) return;
    const t = audioCtx.currentTime, g = audioCtx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.02);
    g.gain.setValueAtTime(level, t + 0.32);
    g.gain.linearRampToValueAtTime(0, t + 0.4);
    g.connect(audioCtx.destination);
    for (const f of [392, 494]) {
      const o = audioCtx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      const lp = audioCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1400;
      o.connect(lp).connect(g);
      o.start(t);
      o.stop(t + 0.42);
    }
  } catch { /* no audio */ }
}
