// Frame-time benchmark of the whole game, per district and fixed view, in one headless Chrome (GPU on).
// For each view: CPU ms per frame split by system (the game's own update calls, wrapped), the time to
// submit the drawing, the GPU-synchronised frame time (readPixels after the frame), GPU timer queries
// where the driver has them, draw calls and triangles of the camera pass, memory; optionally the
// settled render scale of the game's dynamic-resolution ladder at 2560x1440 and 3840x2160, the cost of
// each part of the scene (hidden one at a time), the overdraw (fragments per pixel), and 4x CPU throttling.
//
//   node tools/perf-bench.mjs <out folder> [--url http://localhost:5184] [--views shots/perf/views.json]
//        [--areas shinjuku,shibuya] [--only name,name] [--frames 90] [--sweep] [--parts] [--overdraw]
//        [--throttle 4] [--size 1920x1080] [--shots] [--angle metal|swiftshader] [--label before]
//
// Views (shots/perf/views.json): { "<area>": [{ name, pos, yaw, pitch, fov, night, sky, drive }] } in the
// game's terms (still.mjs). drive: a scripted drive (shots/drive/*.json "drive" field) with "from" seconds.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: 'string', default: 'http://localhost:5184' },
    views: { type: 'string', default: 'shots/perf/views.json' },
    areas: { type: 'string' },
    only: { type: 'string' },
    frames: { type: 'string', default: '90' },
    size: { type: 'string', default: '1920x1080' },
    sweep: { type: 'boolean' },
    parts: { type: 'boolean' },
    overdraw: { type: 'boolean' },
    shots: { type: 'boolean' },
    list: { type: 'boolean' },
    alloc: { type: 'boolean' },
    heavy: { type: 'boolean' },
    preset: { type: 'string' },
    profile: { type: 'boolean' },
    throttle: { type: 'string' },
    angle: { type: 'string', default: 'metal' },
    label: { type: 'string', default: 'run' },
    query: { type: 'string', default: '' }, // extra URL parameters, e.g. "&perf=low"
  },
});
if (positionals.length !== 1) throw new Error('Usage: node tools/perf-bench.mjs <out folder> [options]');
const out = positionals[0];
await mkdir(out, { recursive: true });
const allViews = JSON.parse(await readFile(values.views, 'utf8'));
const areas = values.areas ? values.areas.split(',') : Object.keys(allViews);
const only = values.only ? new Set(values.only.split(',')) : null;
const [W, H] = values.size.split('x').map(Number);
const FRAMES = Number(values.frames);

const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
if (!chrome) throw new Error('Chrome not found');
if (!(await fetch(values.url).then((r) => r.ok, () => false))) throw new Error('Server is unavailable: ' + values.url);
const profile = await mkdtemp(join(tmpdir(), 'tokyo-perf-'));
const child = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--mute-audio', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--enable-gpu', `--use-angle=${values.angle}`, '--ignore-gpu-blocklist', '--enable-precise-memory-info',
  ...(values.angle === 'swiftshader' ? ['--enable-unsafe-swiftshader'] : []),
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  '--window-size=1280,720', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });

// ------------------------------------------------------------------ in the page
// Everything below runs in the page (stringified). g = window.__game.
async function pageMeasure(view, o) {
  const g = window.__game, { renderer, camera, post, recorder, THREE } = g, gl = renderer.getContext();
  const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const px = new Uint8Array(4);
  const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const p95 = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.floor(s.length * 0.95)] : null; };
  const rad = THREE.MathUtils.degToRad;
  recorder.busy = true; // the game's own loop stands still (main.js frame())
  const restore = g.viewport(o.w, o.h);
  const before = g.nightNow();
  const out = { view: view.name };
  // ---- systems: each update call the game makes in tick(), timed
  const sys = {};
  const wrap = (name, obj, key) => {
    if (!obj || typeof obj[key] !== 'function') return null;
    const fn = obj[key];
    sys[name] = 0;
    obj[key] = function (...a) { const t = performance.now(); try { return fn.apply(this, a); } finally { sys[name] += performance.now() - t; } };
    return () => { obj[key] = fn; };
  };
  const unwrap = [];
  let pose, sim = null;
  try {
    g.nightNow(view.night ? 1 : 0);
    g.sky.film(view.sky || null);
    g.lightShow.reset();
    if (view.drive) {
      sim = g.driveShot({ drive: view.drive });
      pose = { drive: sim };
      const ahead = Math.round((view.drive.from || 0) * 60);
      for (let i = 0; i < ahead; i++) g.tick(1 / 60, pose, i < ahead - 120);
    } else {
      const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(rad(view.pitch || 0), -rad(view.yaw || 0), 0, 'YXZ'));
      pose = { pos: view.pos, quat: turn.toArray(), fov: view.fov || 60 };
    }
    for (const [name, obj, key] of [['traffic', g.traffic, 'update'], ['trees', g.trees, 'update'], ['street', g.street, 'update'],
      ['labels', g.labels, 'update'], ['minimap+nav', g.nav, 'update'], ['sky+weather', g.sky, 'update'], ['player', g.player, 'update'],
      ['parked', g.cars, 'updateParked'], ['carsDraw', g.cars, 'drawDynamic'], ['carRig', g.carRig, 'update'], ['lightShow', g.lightShow, 'update'],
      ['trains', g.street?.trains, 'update'], ['people', g.people, 'draw'], ['peds', g.peds, 'update'], ['shadow', g.shadow, 'update'],
      ['audio', g.audio, 'update'], ['drive', sim, 'advance']]) { const u = wrap(name, obj, key); if (u) unwrap.push(u); }
    // ---- the camera pass: draw calls and triangles; and a timer query of the scene pass on odd frames
    const draw = renderer.render;
    let scenePass = null, queryScene = false;
    const pending = [], gpuScene = [], gpuFrame = [];
    renderer.render = function (s, eye) {
      if (eye !== camera) return draw.call(this, s, eye);
      const q = queryScene && timerExt ? gl.createQuery() : null;
      if (q) gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
      draw.call(this, s, eye);
      if (q) { gl.endQuery(timerExt.TIME_ELAPSED_EXT); pending.push([q, gpuScene]); }
      scenePass = { calls: this.info.render.calls, triangles: this.info.render.triangles, points: this.info.render.points, lines: this.info.render.lines };
    };
    unwrap.push(() => { renderer.render = draw; });
    const collect = () => {
      if (!timerExt) return;
      const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT);
      while (pending.length && gl.getQueryParameter(pending[0][0], gl.QUERY_RESULT_AVAILABLE)) {
        const [q, list] = pending.shift();
        if (!disjoint) list.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(q);
      }
    };
    // one frame as the game makes it: tick, then draw (post.js), then wait for the GPU
    const frameOnce = (timeIt, query = 0) => {
      sync();
      const t0 = performance.now();
      g.tick(1 / 60, pose);
      const t1 = performance.now();
      queryScene = query === 1;
      const q = query === 2 && timerExt ? gl.createQuery() : null;
      if (q) gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
      post.render();
      if (q) { gl.endQuery(timerExt.TIME_ELAPSED_EXT); pending.push([q, gpuFrame]); }
      const t2 = performance.now();
      sync();
      const t3 = performance.now();
      queryScene = false;
      collect();
      return timeIt ? [t1 - t0, t2 - t1, t3 - t1, t3 - t0] : null;
    };
    post.samples = o.preset ? g.quality.steps[0][0] : o.samples ?? 4;
    post.scale = o.preset ? g.quality.scaleNow(0) : o.scale ?? 1;
    for (let i = 0; i < 90; i++) frameOnce(false); // settle: nearby detail swapped in, traffic around
    const tick = [], submit = [], render = [], total = [];
    for (const k of Object.keys(sys)) sys[k] = 0;
    const sysFrames = {};
    const heap0 = performance.memory?.usedJSHeapSize;
    for (let i = 0; i < o.frames; i++) {
      const before = { ...sys };
      const r = frameOnce(true, (i % 2) + 1);
      tick.push(r[0]); submit.push(r[1]); render.push(r[2]); total.push(r[3]);
      for (const k of Object.keys(sys)) (sysFrames[k] ||= []).push(sys[k] - before[k]);
    }
    const heap1 = performance.memory?.usedJSHeapSize;
    for (let i = 0; i < 20 && pending.length; i++) { await new Promise((r) => setTimeout(r, 16)); collect(); }
    const systems = {};
    let named = 0;
    for (const [k, xs] of Object.entries(sysFrames)) { systems[k] = +mean(xs).toFixed(3); named += systems[k]; }
    systems.other = +(mean(tick) - named).toFixed(3);
    Object.assign(out, {
      size: `${o.w}x${o.h}`, samples: post.samples, scale: post.scale,
      cpuTickMs: +median(tick).toFixed(2), cpuTickP95: +p95(tick).toFixed(2), submitMs: +median(submit).toFixed(2),
      renderSyncedMs: +median(render).toFixed(2), frameMs: +median(total).toFixed(2), frameP95: +p95(total).toFixed(2),
      gpuFrameMs: gpuFrame.length ? +median(gpuFrame).toFixed(2) : null, gpuSceneMs: gpuScene.length ? +median(gpuScene).toFixed(2) : null,
      ...scenePass, systems, heapGrowthKBPerFrame: heap0 && heap1 ? +((heap1 - heap0) / 1024 / o.frames).toFixed(1) : null,
    });
    // ---- a heavy static frame (4K, every pixel, 4x MSAA): the per-pixel cost stands out of the noise
    if (o.heavy) {
      g.viewport(3840, 2160);
      post.samples = 4; post.scale = 1;
      for (let i = 0; i < 10; i++) frameOnce(false);
      const xs = [], gq = [];
      for (let i = 0; i < 60; i++) {
        sync();
        const q = timerExt ? gl.createQuery() : null;
        if (q) gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
        const t = performance.now();
        post.render();
        if (q) { gl.endQuery(timerExt.TIME_ELAPSED_EXT); pending.push([q, gq]); }
        sync();
        xs.push(performance.now() - t);
        collect();
      }
      for (let i = 0; i < 20 && pending.length; i++) { await new Promise((r) => setTimeout(r, 16)); collect(); }
      const s = xs.slice().sort((a, b) => a - b), sg = gq.slice().sort((a, b) => a - b);
      out.heavy = { min: +s[0].toFixed(2), p25: +s[s.length >> 2].toFixed(2), med: +s[s.length >> 1].toFixed(2), gpuMin: sg.length ? +sg[0].toFixed(2) : null, gpuMed: sg.length ? +sg[sg.length >> 1].toFixed(2) : null };
      g.viewport(o.w, o.h);
    }
    // ---- the parts of the scene, each hidden in turn: what drawing it costs (render only, static frame)
    if (o.parts) {
      const renderOnly = (n = 30) => { const xs = []; for (let i = 0; i < n + 5; i++) { sync(); const t = performance.now(); post.render(); sync(); if (i >= 5) xs.push(performance.now() - t); } return median(xs); };
      const groups = window.__perfGroups();
      const base = renderOnly(), calls0 = scenePass.calls, tris0 = scenePass.triangles;
      out.parts = { base: +base.toFixed(2) };
      for (const [name, list] of Object.entries(groups)) {
        const was = list.map((m) => m.visible), diffs = [];
        let calls = 0, tris = 0;
        for (let round = 0; round < 3; round++) {
          const b = renderOnly(16);
          list.forEach((m) => (m.visible = false));
          diffs.push(b - renderOnly(16));
          calls = calls0 - scenePass.calls; tris = tris0 - scenePass.triangles;
          list.forEach((m, i) => (m.visible = was[i]));
        }
        out.parts[name] = { ms: +median(diffs).toFixed(2), calls, tris };
      }
    }
    // ---- the dynamic-resolution ladder at bigger screens: where it settles for 60 fps (17.6 ms climbs, 21.5 drops)
    if (o.sweep) {
      out.sweep = {};
      for (const [w, h] of [[2560, 1440], [3840, 2160]]) {
        g.viewport(w, h);
        const cap = Math.min(1, Math.sqrt(3.2e6 / (w * h)));
        const steps = g.quality.steps;
        const rows = [];
        for (const [samples, scale] of steps) {
          post.samples = samples;
          post.scale = Math.round(scale * cap * 100) / 100;
          for (let i = 0; i < 10; i++) frameOnce(false);
          const xs = [], cpu = [], rs = [];
          for (let i = 0; i < 30; i++) { const r = frameOnce(true); xs.push(r[3]); cpu.push(r[0]); rs.push(r[2]); }
          rows.push({ samples, scale: post.scale, mpix: +((w * post.scale) * (h * post.scale) / 1e6).toFixed(2), frameMs: +median(xs).toFixed(2), tickMs: +median(cpu).toFixed(2), renderMs: +median(rs).toFixed(2) });
        }
        // render ms against pixels: fixed + per-megapixel (least squares), for extrapolating to slower GPUs
        const n = rows.length, sx = rows.reduce((a, r) => a + r.mpix, 0), sy = rows.reduce((a, r) => a + r.renderMs, 0);
        const sxx = rows.reduce((a, r) => a + r.mpix * r.mpix, 0), sxy = rows.reduce((a, r) => a + r.mpix * r.renderMs, 0);
        const perMpix = (n * sxy - sx * sy) / Math.max(1e-9, n * sxx - sx * sx), fixed = (sy - perMpix * sx) / n;
        const settle = (k) => { const r = rows.find((r) => r.tickMs + r.renderMs * k < 17.6); return r ? r.scale : `<${rows.at(-1).scale}`; };
        out.sweep[`${w}x${h}`] = { cap: +cap.toFixed(2), rows, fixedMs: +fixed.toFixed(2), msPerMpix: +perMpix.toFixed(2), settle: settle(1), settleGpu5x: settle(5) };
      }
      g.viewport(o.w, o.h);
    }
    // ---- overdraw (needs the page loaded with the counting shaders: window.__overdraw)
    if (o.overdraw && window.__overdraw) {
      window.__overdraw.on = true;
      frameOnce(false);
      const rt = new THREE.WebGLRenderTarget(o.w, o.h, { type: THREE.HalfFloatType, depthBuffer: true });
      const buf = new Uint16Array(rt.width * rt.height * 4);
      const half = (h) => { const e = (h >> 10) & 31, m = h & 1023; return e === 0 ? m / 16777216 : Math.pow(2, e - 15) * (1 + m / 1024); };
      const count = () => {
        renderer.setRenderTarget(rt);
        const cc = renderer.getClearColor(new THREE.Color()), ca = renderer.getClearAlpha();
        renderer.setClearColor(0, 0);
        renderer.clear();
        renderer.setClearColor(cc, ca);
        renderer.render(g.scene, camera);
        renderer.setRenderTarget(null);
        renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, buf);
        let sum = 0, max = 0; const hist = new Array(12).fill(0);
        for (let i = 0; i < buf.length; i += 4) { const c = Math.round(half(buf[i]) * 64); sum += c; max = Math.max(max, c); hist[Math.min(11, c)]++; }
        return { mean: +(sum / (buf.length / 4)).toFixed(2), max, hist: hist.map((x) => +(x / (buf.length / 4)).toFixed(3)) };
      };
      out.overdraw = count();
      out.overdraw.byPart = {};
      for (const [name, list] of Object.entries(window.__perfGroups())) {
        const was = list.map((m) => m.visible);
        list.forEach((m) => (m.visible = false));
        out.overdraw.byPart[name] = +(out.overdraw.mean - count().mean).toFixed(2);
        list.forEach((m, i) => (m.visible = was[i]));
      }
      window.__overdraw.on = false;
      rt.dispose();
    }
    // ---- memory
    const geoms = new Set(), texes = new Set();
    let geoBytes = 0, texBytes = 0;
    const addTex = (t) => { if (t && t.isTexture && !texes.has(t)) { texes.add(t); const im = t.image; const w = im?.width || 0, h = im?.height || 0, d = im?.depth || 1; texBytes += w * h * d * 4 * (t.generateMipmaps !== false && t.minFilter !== THREE.LinearFilter && t.minFilter !== THREE.NearestFilter ? 1.333 : 1); } };
    g.scene.traverse((m) => {
      if (m.geometry && !geoms.has(m.geometry)) {
        geoms.add(m.geometry);
        const size = (a) => (a.isInterleavedBufferAttribute ? 0 : a.count * a.itemSize * (a.array?.BYTES_PER_ELEMENT || 4));
        for (const a of Object.values(m.geometry.attributes)) geoBytes += size(a);
        if (m.geometry.index) geoBytes += size(m.geometry.index);
      }
      if (m.isInstancedMesh) geoBytes += m.instanceMatrix.array.byteLength + (m.instanceColor?.array.byteLength || 0);
      for (const mat of [].concat(m.material || [])) {
        for (const v of Object.values(mat)) addTex(v);
        for (const u of Object.values(mat.uniforms || {})) addTex(u.value);
      }
    });
    out.memory = { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, programs: renderer.info.programs?.length,
      geoMB: +(geoBytes / 1048576).toFixed(1), texMB: +(texBytes / 1048576).toFixed(1), heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(0) : null };
    out.gpu = (() => { const d = gl.getExtension('WEBGL_debug_renderer_info'); return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); })();
    out.timerQuery = !!timerExt;
    return out;
  } finally {
    for (const u of unwrap.reverse()) u();
    restore();
    g.nightNow(before);
    g.sky.film(undefined);
    recorder.busy = false;
  }
}

// the scene's parts, by what made them (names in the source; unnamed ones by their material)
function pageGroups() {
  const g = window.__game, groups = {};
  const put = (k, m) => (groups[k] ||= []).push(m);
  const farNames = /^(Far |Tokyo Tower$|Tokyo Skytree$)/;
  const carMeshes = new Set();
  g.cars?.scene && g.scene.children.forEach((m) => { if (m.geometry?.attributes?.aFade || m === g.cars.shades || m === g.cars.lights) carMeshes.add(m); });
  const streetNames = /^(Utility poles|Signal heads|Lamp posts|Road signs|Vending|Guard pipes|Lamp globes|Squares)/;
  const groundNames = /^(Road paint|Pavements|Open lots|Hoardings)/;
  for (const m of g.scene.children) {
    const n = m.name || '', mat = m.material, attrs = m.geometry?.attributes || {};
    if (m === g.trees?.root) put('trees', m);
    else if (farNames.test(n)) put('far city', m);
    else if (n === 'LOD2 buildings' || n === 'tokyostation') put('lod2+station', m);
    else if (n === 'Signs') put('signs', m);
    else if (n === 'Overhead wires') put('wires', m);
    else if (streetNames.test(n)) put('street furniture', m);
    else if (groundNames.test(n)) put('street ground', m);
    else if (/^(Trains|Rail )/.test(n)) put('rails+trains', m);
    else if (m.renderOrder === -100 || m.renderOrder === 1000) put('sky', m);
    else if (attrs.aInfo) put('buildings', m);
    else if (carMeshes.has(m)) put('cars', m);
    else if (m.renderOrder <= -44 && m.renderOrder >= -50) put('ground+roads+parks', m);
    else if (m.isInstancedMesh) put('roofs+other instanced', m);
    else if (m.isPoints) put('points (lights, rain)', m);
    else put('other (landmarks, towers, bridges…)', m);
  }
  return groups;
}

// counting shaders: every fragment shader ends by writing 1/64 additively (window.__overdraw.on)
const OVERDRAW = `(() => {
  const proto = WebGL2RenderingContext.prototype, src = proto.shaderSource, draws = ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'];
  window.__overdraw = { on: false };
  proto.shaderSource = function (sh, s) {
    if (this.getShaderParameter && /pc_fragColor/.test(s) && /void\\s+main\\s*\\(/.test(s)) {
      s = s.replace(/void\\s+main\\s*\\(\\s*\\)/, 'void main_od()') + '\\nuniform float uOverdrawOn;\\nvoid main() { main_od(); pc_fragColor = vec4(1.0 / 64.0); }';
    }
    return src.call(this, sh, s);
  };
  for (const d of draws) {
    const f = proto[d];
    proto[d] = function (...a) {
      if (!window.__overdraw.on) return f.apply(this, a);
      const blend = this.isEnabled(this.BLEND);
      this.enable(this.BLEND); this.blendFunc(this.ONE, this.ONE); this.blendEquation(this.FUNC_ADD);
      const r = f.apply(this, a);
      if (!blend) this.disable(this.BLEND);
      return r;
    };
  }
})();`;

// ------------------------------------------------------------------ driving Chrome
let socket;
const results = [];
try {
  const port = await new Promise((resolve, reject) => {
    const fail = setTimeout(() => reject(new Error('Chrome did not start')), 20000);
    child.once('exit', () => { clearTimeout(fail); reject(new Error('Chrome exited')); });
    child.stderr.on('data', (b) => { const m = String(b).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/); if (m) { clearTimeout(fail); resolve(Number(m[1])); } });
  });
  let tab;
  for (let i = 0; i < 50 && !tab; i++) {
    tab = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json(), () => [])).find((t) => t.type === 'page');
    if (!tab) await new Promise((r) => setTimeout(r, 200));
  }
  const waits = new Map(), problems = new Set();
  let id = 0;
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  socket.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) problems.add(m.params.args.map((a) => a.value || a.description).join(' ').slice(0, 600));
    if (m.method === 'Runtime.exceptionThrown') problems.add(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    const w = waits.get(m.id);
    if (!w) return;
    waits.delete(m.id);
    const err = m.error?.message || m.result?.exceptionDetails?.exception?.description || (m.result?.exceptionDetails && m.result.exceptionDetails.text);
    if (err) w.reject(new Error(err)); else w.resolve(m.result?.result?.value ?? m.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => { waits.set(++id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const run = (expression) => send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  await send('Runtime.enable');
  await send('Page.enable');
  // keep a loaded page stable if the dev server sees an edit
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.WebSocket = class extends WebSocket { constructor(u, p) { if (p === 'vite-hmr') return Object.assign(new EventTarget(), { close() {}, send() {} }); super(u, p); } };` });
  if (values.overdraw) await send('Page.addScriptToEvaluateOnNewDocument', { source: OVERDRAW });
  for (const area of areas) {
    const t0 = Date.now();
    await send('Page.navigate', { url: `${values.url}/?area=${area}${values.query}` });
    for (let i = 0; !(await run('!!window.__game').catch(() => false)); i++) {
      if (i > 360 || (await run('/加载失败/.test(document.querySelector("#overlay")?.innerText || "")').catch(() => false))) throw new Error(`${area} did not load\n` + [...problems].join('\n'));
      await new Promise((r) => setTimeout(r, 250));
    }
    const loadMs = Date.now() - t0;
    await run(`window.__perfGroups = ${pageGroups}; 1`);
    if (values.preset) console.log('preset', await run(`(() => { const g = window.__game; g.setPreset(${JSON.stringify(values.preset)}); return JSON.stringify(g.settings().graphics); })()`));
    if (values.list) console.log(await run(`JSON.stringify(window.__game.scene.children.map((m) => [m.name, m.type, m.material?.type, m.renderOrder, m.geometry ? (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position?.count) : m.children.length, m.isInstancedMesh ? m.count : '', Object.keys(m.material?.uniforms || {}).slice(0, 4).join(' ')]))`));
    if (values.throttle) await send('Emulation.setCPUThrottlingRate', { rate: Number(values.throttle) });
    for (const view of allViews[area]) {
      if (only && !only.has(view.name)) continue;
      if (values.alloc) await send('HeapProfiler.startSampling', { samplingInterval: 4096, includeObjectsCollectedByMinorGC: true, includeObjectsCollectedByMajorGC: true });
      if (values.profile) { await send('Profiler.enable'); await send('Profiler.setSamplingInterval', { interval: 100 }); await send('Profiler.start'); }
      const r = await run(`(${pageMeasure})(${JSON.stringify(view)}, ${JSON.stringify({ w: W, h: H, frames: FRAMES, sweep: !!values.sweep, parts: !!values.parts, overdraw: !!values.overdraw, heavy: !!values.heavy, preset: values.preset || null })})`);
      if (values.alloc) {
        const { profile } = await send('HeapProfiler.stopSampling');
        const sites = new Map();
        const walk = (n) => { const f = n.callFrame, k = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`; sites.set(k, (sites.get(k) || 0) + n.selfSize); n.children.forEach(walk); };
        walk(profile.head);
        r.allocTop = [...sites].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${(v / 1024).toFixed(0)}KB ${k}`);
      }
      if (values.profile) {
        const { profile } = await send('Profiler.stop');
        const self = new Map(), byId = new Map(profile.nodes.map((n) => [n.id, n]));
        const dt = (profile.endTime - profile.startTime) / profile.samples.length / 1000;
        for (const id of profile.samples) { const n = byId.get(id), f = n.callFrame, k = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`; self.set(k, (self.get(k) || 0) + dt); }
        r.cpuTop = [...self].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => `${v.toFixed(0)}ms ${k}`);
      }
      r.area = area;
      r.loadMs = loadMs;
      results.push(r);
      console.log(JSON.stringify(r));
      if (values.shots) {
        const data = await run(`window.__game.recorder.still(${JSON.stringify(view.drive ? { ...view, pos: [0, 0, 0] } : view)}, { width: 1280, height: 720, settle: 1 })`).catch((e) => null);
        if (data) await writeFile(join(out, `${area}-${view.name}.png`), Buffer.from(data.split(',')[1], 'base64'));
      }
    }
    if (values.throttle) await send('Emulation.setCPUThrottlingRate', { rate: 1 });
  }
  if (problems.size) console.warn('page problems:\n' + [...problems].slice(0, 10).join('\n'));
  await writeFile(join(out, `${values.label}.json`), JSON.stringify({ args: values, results, problems: [...problems] }, null, 2));
} finally {
  socket?.close();
  child.kill();
  if (child.exitCode === null && child.signalCode === null) await new Promise((r) => child.once('exit', r));
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
