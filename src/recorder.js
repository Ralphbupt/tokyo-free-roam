// Records a designed shot to video, exactly. The game is stepped by a fixed 1/fps for every frame, so
// the result does not depend on how fast this machine draws: no dropped or uneven frames. Each frame is
// drawn larger than the video (for clean edges and calm window grids), read back, and sent to the dev
// server (vite.config.js), which feeds ffmpeg and writes renders/capture/<name>.mp4.
//
// A shot is a Director shot (director.js) plus two optional fields the recorder understands:
//   night:  true to record it at night (a number between 0 and 1: dusk, held at that point of the blend)
//   events: [{ t: seconds from the shot's start (negative: before the first frame), and one of
//              fire: true         launch a ball of light from the camera, along its view
//              fire: [x, y, z]    ... towards that point
//              from: [x, y, z]    (with fire) launch it from there instead of from the camera
//              burst: [x, z]      start a wave of the light show at that spot at once
//              drones: {...}      send up a drone formation (planDrones() in showfx.js: text, centre, yaw, width, from)
//              fireworks: {...}   start a fireworks show (planFromEvent() in fireworks.js: site, shells, seed, wind);
//                                 its clock starts at exactly `t` (the shot's clock), as tools/bake-shots.mjs has it }]
//   sky:    (optional; src/sky.js) { date: 'YYYY-MM-DD', time: 'HH:MM' (Japan) } for the real sun and moon of that
//           moment (the day-night value then follows the sun and `night` is ignored), and/or { weather: 'rain'
//           | 'clear' | 'cloudy' | 'overcast' | 'fog' | 'snow' | 'thunder' | a weather object } (weather.js).
//           Without it a shot's sky is exactly as it always was. Views for still() take the same field.

import * as THREE from 'three';
import { Director } from './director.js';
import { env, setNight } from './shaders.js';
import { planFromEvent } from './fireworks.js';

// A shot's or view's time of day: false/0 day, true/1 night, or a number in between for dusk, held still
// (the game's own day-to-night blend, with the lights already on).
// skyCtl, spec: the real sky (sky.js) and the shot's `sky` field; no field: the sky as it always was.
function timeOfDay(night, value, skyCtl, spec) {
  const v = value === true ? 1 : Math.min(1, Math.max(0, Number(value) || 0));
  night(v > 0 ? 1 : 0);
  if (v > 0 && v < 1) setNight(v);
  if (skyCtl) skyCtl.film(spec || null);
}

// the compass bearing a camera looks along (degrees, 0 north, clockwise)
const bearing = (camera) => {
  const d = camera.getWorldDirection(new THREE.Vector3());
  return (Math.atan2(d.x, -d.z) * 180) / Math.PI;
};

const slug = (name) =>
  String(name || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'shot';
// give the page a moment without a timer (timers crawl when the page is in the background)
const breathe = () =>
  new Promise((done) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = done;
    channel.port2.postMessage(0);
  });

// tick(dt, pose): advance the whole game by dt with the camera at pose ({ pos, quat, fov }), without drawing
// viewport(w, h): draw at exactly w x h pixels; returns a function that puts the window's own size back
// night(v): read the game's day (0) or night (1) with no argument, or switch to it at once
// post: the picture pipeline (post.js): render() for one sample, renderExposure() for a frame exposed over time
// drive(shot): for a shot with a "drive" (a scripted drive, autodrive.js), the DriveSim that films it
export function createRecorder({ renderer, scene, camera, tick, viewport, night, lightShow, post, drive, sky = null }) {
  const badge = document.createElement('div');
  badge.style.cssText =
    'position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:50;padding:8px 14px;border-radius:10px;' +
    'background:rgba(12,14,20,.82);color:#ffd76a;font:600 13px/1.4 system-ui,sans-serif;pointer-events:none;display:none';
  document.body.append(badge);
  let hideTimer = 0;
  const show = (text, seconds = 0) => {
    clearTimeout(hideTimer);
    badge.textContent = text;
    badge.style.display = 'block';
    if (seconds) hideTimer = setTimeout(() => (badge.style.display = 'none'), seconds * 1000);
  };

  const send = async (path, body) => {
    const res = await fetch(`/__capture/${path}`, { method: 'POST', body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `录制服务没有响应（HTTP ${res.status}）；录制只在开发服务器下可用`);
    return data;
  };

  const self = {
    busy: false,
    cancel() {
      self.cancelled = true;
    },

    // One picture of the game from a given view, as a PNG data URL: for checking how things look without
    // a screen (tools/still.mjs). view: { pos: [x, y, z], yaw, pitch (degrees), fov, night: true|false,
    // bursts: [[x, z, seconds ago], ...] for a light show already under way;
    // drones: { ...as planDrones() in showfx.js, ago: seconds since they left } for a formation in the sky }.
    // settle: seconds the city runs at that view first, so nearby detail has been swapped in.
    async still(view, { width = 1600, height = 900, settle = 1.5 } = {}) {
      if (self.busy) throw new Error('正在录制');
      const rad = THREE.MathUtils.degToRad;
      const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(rad(view.pitch || 0), -rad(view.yaw || 0), rad(view.roll || 0), 'YXZ'));
      const pose = { pos: view.pos, quat: turn.toArray(), fov: view.fov || 60 };
      self.busy = true;
      const before = night(), restore = viewport(width, height);
      try {
        timeOfDay(night, view.night, sky, view.sky);
        lightShow.reset();
        const steps = Math.round(settle * 60);
        // view.time: the game's clock at the picture (seconds; trains run on it, src/trains.js)
        if (view.time != null) env.uTime.value = view.time - steps / 60;
        if (view.drones) lightShow.startDrones(view.drones, env.uTime.value + settle - (view.drones.ago || 0));
        // fireworks: { ...as a shot event's, ago: seconds since the show started }
        if (view.fireworks) lightShow.fireworks.start(planFromEvent(view.fireworks, view.pos, view.yaw || 0), env.uTime.value + steps / 60 - (view.fireworks.ago || 0));
        for (let i = steps; i > 0; i--) {
          tick(1 / 60, pose);
          for (const b of view.bursts || []) if (Math.round(b[2] * 60) === i) lightShow.burst(b[0], b[1]);
        }
        // (a real sky may have wet roads, which mirror the last frame's glow: draw one from here first)
        if (view.sky) post.render();
        // sixteen jittered renders of the still scene: smooth edges and calm window grids
        post.renderExposure(16, () => {});
        return renderer.domElement.toDataURL('image/png');
      } finally {
        restore();
        night(before);
        sky?.film(undefined);
        self.busy = false;
      }
    },

    // How long the game takes to draw a frame from a given view, in milliseconds (the median of `frames`
    // frames drawn the way the game draws them, each forced to finish before the clock is read).
    // samples, scale: the game's picture quality to time it at (see `quality` in main.js).
    bench(view, { width = 1920, height = 1080, frames = 120, samples = 4, scale = 1 } = {}) {
      const rad = THREE.MathUtils.degToRad;
      const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(rad(view.pitch || 0), -rad(view.yaw || 0), 0, 'YXZ'));
      const pose = { pos: view.pos, quat: turn.toArray(), fov: view.fov || 60 };
      self.busy = true;
      const before = night(), restore = viewport(width, height), gl = renderer.getContext(), px = new Uint8Array(4), times = [], thinking = [];
      try {
        night(view.night ? 1 : 0);
        sky?.film(view.sky || null);
        post.samples = samples;
        post.scale = scale;
        for (let i = 0; i < 60; i++) tick(1 / 60, pose);
        for (let i = 0; i < frames + 10; i++) {
          const t0 = performance.now();
          tick(1 / 60, pose);
          const t1 = performance.now();
          post.render();
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          if (i >= 10) {
            times.push(performance.now() - t0);
            thinking.push(t1 - t0);
          }
        }
      } finally {
        restore();
        night(before);
        sky?.film(undefined);
        self.busy = false;
      }
      times.sort((x, y) => x - y);
      thinking.sort((x, y) => x - y);
      // update: the part of each frame spent moving the world on, before any drawing
      return { median: times[times.length >> 1], update: thinking[thinking.length >> 1], p95: times[Math.floor(times.length * 0.95)], calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
    },

    // source: what director.toJSON() gives; index: which of its shots.
    // The video is width x height at fps. Each frame is the average of `samples` renders spread over the
    // time the shutter is open (shutter: the fraction of a frame's duration, 0.5 = a film camera's 180
    // degrees), each nudged by a fraction of a pixel: that gives motion blur and smooth edges together.
    // supersample: draw larger than the video as well (rarely needed with many samples).
    // lead: seconds the city runs around the first view before the first frame, so streets are not empty.
    async record(source, index, { width = 2560, height = 1440, supersample = 1, samples = 16, shutter = 0.5, fps = 60, lead = 6, name } = {}) {
      if (self.busy) throw new Error('正在录制');
      const director = new Director(new THREE.PerspectiveCamera());
      director.fromJSON(source);
      const shot = director.shots[index];
      // a scripted drive moves its own camera (autodrive.js); its steps carry it instead of a pose
      const sim = shot?.drive && drive ? drive(shot) : null;
      if (!shot || (!shot.keys?.length && !sim)) throw new Error('没有这个镜头，或者它还没有关键帧');
      // the camera's path in fine steps: `sub` of them per frame, of which the last `samples` are exposed
      const sub = samples > 1 ? Math.max(samples, Math.round(samples / Math.min(Math.max(shutter, 0.05), 1))) : 1;
      const path = sim
        ? Array.from({ length: Math.round(shot.duration * fps) * sub }, () => ({ drive: sim }))
        : director.bake(fps * sub).frames.filter((f) => f.shot === index);
      const track = []; // a drive's car and camera, frame by frame (for the bake, and to compare recordings)
      const frames = path.filter((_, i) => i % sub === 0);
      const gl = renderer.getContext(), most = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
      const scale = Math.min(supersample, most / width, most / height);
      const w = 2 * Math.floor((width * scale) / 2), h = 2 * Math.floor((height * scale) / 2);
      const title = name || `${String(index + 1).padStart(2, '0')}-${slug(shot.name)}`;
      const dt = 1 / fps, fineDt = dt / sub, aim = new THREE.Vector3(), origin = new THREE.Vector3();
      const events = (shot.events || []).map((e) => ({ ...e, done: false }));
      const run = (time) => {
        for (const e of events) {
          if (e.done || e.t > time + 1e-6) continue;
          e.done = true;
          if (e.burst) lightShow.burst(e.burst[0], e.burst[1]);
          else if (e.drones) lightShow.startDrones(e.drones);
          else if (e.fireworks) lightShow.fireworks.start(planFromEvent(e.fireworks, camera.position.toArray(), bearing(camera)), e.t);
          else if (e.fire) {
            const from = e.from ? origin.fromArray(e.from) : camera.position;
            if (Array.isArray(e.fire)) aim.fromArray(e.fire).sub(from).normalize();
            else camera.getWorldDirection(aim);
            lightShow.fire(from, aim);
          }
        }
      };

      self.busy = true;
      self.cancelled = false;
      const before = night(), restore = viewport(w, h);
      const pixels = new Uint8Array(w * h * 4);
      let started = false, sent = 0, result = {};
      const began = performance.now();
      try {
        timeOfDay(night, shot.night, sky, shot.sky);
        lightShow.reset(); // no light show left over from before
        show(`准备录制「${shot.name || title}」…`);
        await breathe();
        // long enough for the streets to fill, and for anything the shot wants to have happened already
        // (a drive runs from its start: its first frame is `from` seconds into it)
        const ahead = sim ? shot.drive.from || 0 : Math.max(lead, ...events.map((e) => 0.5 - e.t));
        // the game's clock reads 0 at the shot's first frame, so what runs on it (trains, src/trains.js) is
        // where tools/bake-shots.mjs puts it for Blender
        env.uTime.value = -Math.round(ahead * fps) * dt;
        for (let i = Math.round(ahead * fps); i > 0 && !self.cancelled; i--) {
          tick(dt, frames[0]);
          run(-i * dt);
          if (i % 60 === 0) await breathe();
        }
        if (shot.sky) post.render(); // (wet roads mirror the frame before: give the first frame one from here)
        await send(`start?name=${title}&w=${w}&h=${h}&ow=${width}&oh=${height}&fps=${fps}`);
        started = true;
        for (let i = 0; i < frames.length && !self.cancelled; i++) {
          if (sub === 1) {
            tick(dt, frames[i]);
            run(i * dt);
            post.render();
          } else {
            // the fine steps that lead up to this frame: shutter closed for the first of them...
            const at = (j) => path[Math.max(0, Math.min(path.length - 1, (i - 1) * sub + j))];
            const step = (j) => {
              tick(fineDt, at(j), j < sub);
              run((i - 1) * dt + j * fineDt);
            };
            for (let j = 1; j <= sub - samples; j++) step(j);
            // ...and open for the rest, one render after each
            post.renderExposure(samples, (k) => step(sub - samples + 1 + k));
          }
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          if (sim) track.push(sim.sample());
          await send('frame', pixels);
          sent++;
          // Each upload leaves a copy of the frame behind until the garbage collector happens to run, and it
          // has no idea how big those are. Where it can be asked to (tools/record.mjs starts Chrome that way), ask.
          if (i % 6 === 5 && typeof globalThis.gc === 'function') globalThis.gc();
          if (i % 10 === 0) show(`录制中 ${i + 1} / ${frames.length} 帧 · ${width}×${height} · Esc 取消`);
        }
      } finally {
        if (started) result = await send('end').catch((err) => ({ error: err.message }));
        restore();
        night(before);
        sky?.film(undefined);
        self.busy = false;
      }
      result = { ...result, sent, total: frames.length, cancelled: self.cancelled, seconds: (performance.now() - began) / 1000, drawn: [w, h] };
      if (sim) result.track = { fps, from: shot.drive.from || 0, drive: shot.drive, frames: track };
      if (result.error) show(`录制失败：${result.error}`, 12);
      else show(self.cancelled ? `已取消，录到第 ${sent} 帧：${result.file}` : `已保存 ${result.file}（${sent} 帧）`, 10);
      return result;
    },
  };
  return self;
}
