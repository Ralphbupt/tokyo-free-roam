// One headless Chrome, GPU enabled. Runs the normal 1080p game loop with in-memory dense planting.
// Usage: node tools/tree-bench.mjs /tmp/tree-bench [--url http://localhost:5183] [--frames 300] [--views views.json] [--compare]
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:5183' },
    frames: { type: 'string', default: '300' },
    views: { type: 'string' },
    compare: { type: 'boolean' },
    // measure the district's own trees (as planted in city.json) instead of the dense test planting
    real: { type: 'boolean' },
    rounds: { type: 'string' },
  },
  allowPositionals: true,
});
if (positionals.length !== 1 || !Number.isInteger(Number(values.frames)) || Number(values.frames) < 1)
  throw new Error('Usage: node tools/tree-bench.mjs <output folder> [--frames 300] [--views views.json] [--compare]');
const out = positionals[0];
const views = values.views ? JSON.parse(await readFile(values.views, 'utf8')) : [
  { name: 'woods-100k', pos: [873, 2.7, -1445], yaw: -34, pitch: 8 },
  { name: 'whole-park-100k', pos: [1010, 1290, -1660], yaw: -31, pitch: -89, fov: 61 },
];

const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
if (!chrome) throw new Error('Chrome not found');
if (!(await fetch(values.url)).ok) throw new Error('Dev server is unavailable');
await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'manhattan-tree-bench-'));
const child = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--mute-audio', '--no-first-run',
  '--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []), '--ignore-gpu-blocklist',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  '--window-size=1920,1080', '--user-data-dir=' + profile, values.url], { stdio: ['ignore', 'ignore', 'pipe'] });

function densePlanting(city, random) {
  function bounds(p) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 2) {
      b[0] = Math.min(b[0], p[i]);
      b[1] = Math.min(b[1], p[i + 1]);
      b[2] = Math.max(b[2], p[i]);
      b[3] = Math.max(b[3], p[i + 1]);
    }
    return b;
  }
  function inside(x, z, p) {
    let yes = false;
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      if ((p[i + 1] > z) === (p[j + 1] > z)) continue;
      if (x < p[i] + (p[j] - p[i]) * (z - p[i + 1]) / (p[j + 1] - p[i + 1])) yes = !yes;
    }
    return yes;
  }
  function area(p) {
    let sum = 0;
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) sum += p[j] * p[i + 1] - p[i] * p[j + 1];
    return Math.abs(sum) * 0.5;
  }
  const cell = 40, blocked = new Map(), roads = new Map();
  const key = (x, z) => x + ',' + z;
  function index(map, b, entry) {
    for (let x = Math.floor(b[0] / cell); x <= Math.floor(b[2] / cell); x++)
      for (let z = Math.floor(b[1] / cell); z <= Math.floor(b[3] / cell); z++) {
        const k = key(x, z);
        let list = map.get(k);
        if (!list) map.set(k, (list = []));
        list.push(entry);
      }
  }
  for (const zone of city.areas) if (zone.k === 'water' || zone.k === 'pitch' || zone.k === 'play' || zone.k === 'plaza')
    index(blocked, bounds(zone.p), zone);
  for (const road of city.roads) {
    const margin = (road.w || 3) * 0.5 + 1.1, p = road.p;
    for (let i = 2; i < p.length; i += 2) {
      const x = p[i - 2], z = p[i - 1], dx = p[i] - x, dz = p[i + 1] - z, length = dx * dx + dz * dz;
      if (!length) continue;
      index(roads, [Math.min(x, p[i]) - margin, Math.min(z, p[i + 1]) - margin,
        Math.max(x, p[i]) + margin, Math.max(z, p[i + 1]) + margin], { x, z, dx, dz, length, margin });
    }
  }

  const parks = city.areas.filter((a) => a.k === 'park' && area(a.p) > 6500).map((a) => ({ ...a, b: bounds(a.p), area: area(a.p) }));
  const main = parks.find((a) => inside(900, -1300, a.p));
  if (!main) throw new Error('Central Park polygon is missing');
  const data = city.trees.slice(), add = Math.max(0, 100000 - data.length / 3);
  const total = parks.reduce((sum, park) => sum + (park === main ? park.area * 2.3 : park.area), 0);
  function nearRoad(x, z, k) {
    return roads.get(k)?.some((r) => {
      const t = Math.max(0, Math.min(1, ((x - r.x) * r.dx + (z - r.z) * r.dz) / r.length));
      return (x - r.x - r.dx * t) ** 2 + (z - r.z - r.dz * t) ** 2 < r.margin ** 2;
    });
  }
  for (let made = 0, tries = 0; made < add; tries++) {
    if (tries > add * 40) throw new Error('Could not find enough valid planting positions');
    let pick = random() * total;
    const park = parks.find((p) => (pick -= p.area * (p === main ? 2.3 : 1)) <= 0);
    const [x0, z0, x1, z1] = park.b;
    const x = x0 + (x1 - x0) * random(), z = z0 + (z1 - z0) * random();
    if (!inside(x, z, park.p) || park.o?.some((p) => inside(x, z, p))) continue;
    const k = key(Math.floor(x / cell), Math.floor(z / cell));
    if (nearRoad(x, z, k) || blocked.get(k)?.some((a) => inside(x, z, a.p) && !a.o?.some((p) => inside(x, z, p)))) continue;
    data.push(x, z, 0.62 + random() * 0.83);
    made++;
  }
  return data;
}

async function measure(view, frameCount) {
  const g = window.__game, { renderer, camera, directorUI, THREE, recorder } = g;
  await recorder.still(view, { width: 1920, height: 1080, settle: 1 });
  const draw = renderer.render, drawObject = renderer.renderBufferDirect, update = directorUI.update;
  const oldSize = renderer.getSize(new THREE.Vector2()), ratio = renderer.getPixelRatio();
  const rad = THREE.MathUtils.degToRad;
  const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(rad(view.pitch), -rad(view.yaw), 0, 'YXZ'));
  const gl = renderer.getContext(), gpuTimer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const frames = [], timings = [], pending = [], renderSubmit = [], synced = [], pixel = new Uint8Array(4);
  let count = -45, last = 0, trees = { calls: 0, triangles: 0 }, before = null;
  let cameraPass = false;
  const collectGpu = () => {
    if (!gpuTimer) return;
    const disjoint = gl.getParameter(gpuTimer.GPU_DISJOINT_EXT);
    while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = pending.shift();
      if (!disjoint) timings.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(q);
    }
  };
  const result = (xs) => {
    if (!xs.length) return null;
    const sorted = xs.slice().sort((a, b) => a - b);
    return { mean: xs.reduce((sum, x) => sum + x, 0) / xs.length, p50: sorted[Math.floor(xs.length * 0.50)],
      p95: sorted[Math.floor(xs.length * 0.95)], max: sorted.at(-1), samples: xs.length };
  };
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(1920, 1080, false);
    directorUI.update = () => {
      camera.position.fromArray(view.pos);
      camera.quaternion.copy(turn);
      camera.aspect = 1920 / 1080;
      camera.fov = view.fov || 60;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      return true;
    };

    return await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Benchmark timed out')), 90000);
      renderer.renderBufferDirect = function (...args) {
        const object = args[4], info = renderer.info.render, calls = info.calls, triangles = info.triangles;
        drawObject.apply(this, args);
        if (cameraPass && object.parent?.name === 'Trees') {
          trees.calls += info.calls - calls;
          trees.triangles += info.triangles - triangles;
        }
      };
      renderer.render = function (scene, eye) {
        if (eye !== camera) return draw.call(this, scene, eye);
        cameraPass = true;
        trees = { calls: 0, triangles: 0 };
        const start = performance.now();
        const recording = count >= 0 && count < frameCount;
        const q = gpuTimer && recording && count % 3 === 0 ? gl.createQuery() : null;
        if (q) gl.beginQuery(gpuTimer.TIME_ELAPSED_EXT, q);
        draw.call(this, scene, eye);
        if (q) {
          gl.endQuery(gpuTimer.TIME_ELAPSED_EXT);
          pending.push(q);
        }
        cameraPass = false;
        if (recording) {
          frames.push(start - last);
          renderSubmit.push(performance.now() - start);
          // wait for the GPU to finish this pass: render time including the GPU, comparable between runs
          // (the timer query is unreliable on Metal)
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          synced.push(performance.now() - start);
          before = { total: { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }, trees };
        }
        last = start;
        count++;
        if (count >= frameCount + 12) {
          collectGpu();
          clearTimeout(timeout);
          resolve({
            view: view.name, pixelSize: gl.drawingBufferWidth + 'x' + gl.drawingBufferHeight,
            gpu: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
            frameMs: result(frames), renderSubmitMs: result(renderSubmit), syncedMs: result(synced), gpuMs: result(timings), ...before,
          });
        }
      };
    });
  } finally {
    renderer.render = draw;
    renderer.renderBufferDirect = drawObject;
    directorUI.update = update;
    for (const q of pending) gl.deleteQuery(q);
    renderer.setPixelRatio(ratio);
    renderer.setSize(oldSize.x, oldSize.y, false);
  }
}

let socket;
try {
  const port = await new Promise((resolve, reject) => {
    const fail = setTimeout(() => reject(new Error('Chrome did not start')), 15000);
    child.once('exit', () => { clearTimeout(fail); reject(new Error('Chrome exited')); });
    child.stderr.on('data', (buffer) => {
      const match = String(buffer).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (match) { clearTimeout(fail); resolve(Number(match[1])); }
    });
  });
  let tab;
  for (let i = 0; i < 50 && !tab; i++) {
    const tabs = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json(), () => []);
    tab = tabs.find((t) => t.type === 'page' && t.url.startsWith(values.url));
    if (!tab) await new Promise((r) => setTimeout(r, 200));
  }
  if (!tab) throw new Error('Chrome did not open the game');
  const waits = new Map(), problems = new Set();
  let id = 0;
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  socket.onclose = () => {
    for (const { reject } of waits.values()) reject(new Error('Chrome disconnected'));
  };
  socket.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type))
      problems.add(m.params.args.map((a) => a.value || a.description).join(' ').slice(0, 1500));
    if (m.method === 'Runtime.exceptionThrown')
      problems.add(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    const pending = waits.get(m.id);
    if (!pending) return;
    waits.delete(m.id);
    const err = m.error?.message || m.result.exceptionDetails?.exception?.description;
    if (err) pending.reject(new Error(err));
    else pending.resolve(m.result.result?.value);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waits.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = (expression) => send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  await send('Runtime.enable');
  // Keep a loaded sample stable if the shared Vite server sees another engineer's edit.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.WebSocket = class extends WebSocket {
      constructor(url, protocols) {
        if (protocols === 'vite-hmr') return Object.assign(new EventTarget(), { close() {}, send() {} });
        super(url, protocols);
      }
    };
  ` });
  await send('Page.reload');
  for (let i = 0; !(await run('!!window.__game')); i++) {
    if (i === 180 || await run('/加载失败/.test(document.querySelector("#overlay")?.innerText || "")'))
      throw new Error('Game did not finish loading\n' + [...problems].join('\n'));
    await new Promise((r) => setTimeout(r, 500));
  }

  const planting = values.real ? await run(`(() => { window.__benchTrees = window.__game.trees;
    return { count: window.__game.trees.count, real: true }; })()`) : await run(`(async () => {
    const game = window.__game, old = game.trees;
    const { treeRandom } = await import('/src/tree-geometry.js');
    const data = (${densePlanting})(game.city, treeRandom(938201));
    const replacement = new old.constructor(game.scene, data);
    const start = performance.now();
    const models = await replacement.loadModels(), loadMs = performance.now() - start;
    if (!models.length) throw Error('Missing tree atlases');
    old.dispose();
    replacement.build();
    old.update = replacement.update.bind(replacement);
    window.__benchTrees = replacement;
    const atlases = performance.getEntriesByType('resource').filter((entry) => /tree-(sprays|impostors)[.]png$/.test(entry.name));
    return { count: replacement.count, loadMs, buildMs: performance.now() - start - loadMs,
      initialAssetMs: atlases.slice(0, 2).map((entry) => entry.duration) };
  })()`);
  console.log(JSON.stringify(planting));
  const results = [];
  const withoutTrees = [];
  // --rounds n: measure each view n times with and without trees, interleaved, so that drift of the machine
  // (heat, other work) falls on both alike; the cost of the trees is the median of the differences
  const rounds = Number(values.rounds || 1);
  const costs = {};
  for (let round = 0; round < rounds; round++) for (const view of views) {
    await run('window.__benchTrees.root.visible = true');
    const result = await run(`(${measure})(${JSON.stringify(view)}, ${Number(values.frames)})`);
    results.push(result);
    console.log(JSON.stringify(result));
    if (round === 0) {
      const data = await run(`window.__game.recorder.still(${JSON.stringify(view)}, { width: 1920, height: 1080, settle: 0.3 })`);
      await writeFile(join(out, view.name + '.png'), Buffer.from(data.split(',')[1], 'base64'));
    }
    if (values.compare) {
      await run('window.__benchTrees.root.visible = false');
      const bare = await run(`(${measure})(${JSON.stringify(view)}, ${Number(values.frames)})`);
      withoutTrees.push(bare);
      console.log(JSON.stringify({ withoutTrees: bare }));
      (costs[view.name] ||= []).push(result.syncedMs.p50 - bare.syncedMs.p50);
    }
  }
  for (const [name, list] of Object.entries(costs)) {
    const sorted = list.slice().sort((a, b) => a - b);
    console.log(JSON.stringify({ treeCost: name, medianMs: sorted[sorted.length >> 1], all: list.map((x) => +x.toFixed(2)) }));
  }
  if (problems.size) console.warn([...problems].join('\n'));
  await writeFile(join(out, 'results.json'), JSON.stringify({ planting, results, withoutTrees, problems: [...problems] }, null, 2));
} finally {
  socket?.close();
  child.kill();
  if (child.exitCode === null && child.signalCode === null) await new Promise((r) => child.once('exit', r));
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
