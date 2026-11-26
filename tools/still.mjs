// Takes pictures of the game from given views, without a screen: the game runs in a headless Chrome of
// its own (a throwaway profile) and each view is saved as a PNG. For checking how things look.
//
//   node tools/still.mjs <views.json> <output folder> [--size 1600x900] [--settle 1.5] [--url http://localhost:5183]
//
// views.json: [{ "name": "file name without .png", "pos": [x, y, z], "yaw": degrees, "pitch": degrees,
//                "fov": degrees (default 60), "night": true|false,
//                "bursts": [[x, z, seconds ago], ...] to show the light show already under way }, ...]
// in the game's terms: metres, +x east, +y up, +z south; yaw 0 looks north and grows clockwise; pitch is
// positive looking up. The dev server must be running (npm run dev -- --port 5183).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { size: { type: 'string', default: '1600x900' }, settle: { type: 'string', default: '1.5' }, url: { type: 'string', default: 'http://localhost:5183' } },
});
if (positionals.length !== 2) {
  console.error('Usage: node tools/still.mjs <views.json> <output folder> [--size 1600x900] [--settle 1.5]');
  process.exit(1);
}
const views = JSON.parse(await readFile(positionals[0], 'utf8'));
const [width, height] = values.size.split('x').map(Number);
await mkdir(positionals[1], { recursive: true });

const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
if (!chrome) throw new Error('No Chrome found to run the game in');
if (!(await fetch(values.url).then((r) => r.ok, () => false))) throw new Error(`The dev server is not answering at ${values.url}`);
const profile = await mkdtemp(join(tmpdir(), 'tokyo-still-'));
const browser = spawn(chrome, [
  '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--mute-audio', '--window-size=1280,720', '--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  values.url,
], { stdio: ['ignore', 'ignore', 'pipe'] });
try {
  let errors = '';
  const port = await new Promise((found, failed) => {
    const timer = setTimeout(() => failed(new Error('Chrome did not start')), 30000);
    browser.stderr.on('data', (chunk) => {
      errors = (errors + chunk).slice(-1500);
      const m = errors.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        found(Number(m[1]));
      }
    });
    browser.once('exit', () => failed(new Error(`Chrome exited: ${errors.slice(-300)}`)));
  });
  let page = null;
  for (let i = 0; i < 50 && !page; i++) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json(), () => []);
    page = list.find((t) => t.type === 'page' && t.url.startsWith(values.url));
    if (!page) await new Promise((r) => setTimeout(r, 200));
  }
  if (!page) throw new Error('The game page did not open');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((open, failed) => {
    socket.onopen = open;
    socket.onerror = () => failed(new Error('could not reach the page'));
  });
  const waiting = new Map(), problems = [];
  let serial = 0;
  const lost = (why) => {
    for (const entry of waiting.values()) entry.failed(new Error(why));
    waiting.clear();
  };
  socket.onclose = () => lost('the connection to the game page closed');
  browser.once('exit', () => lost('Chrome stopped'));
  socket.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'Inspector.targetCrashed') return lost('the game page crashed');
    // what the page complains about (shader errors above all) is worth showing
    if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning')) {
      problems.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 1200));
    }
    if (msg.method === 'Runtime.exceptionThrown') problems.push(String(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text).slice(0, 1200));
    const entry = waiting.get(msg.id);
    if (!entry) return;
    waiting.delete(msg.id);
    if (msg.error) entry.failed(new Error(msg.error.message));
    else if (msg.result.exceptionDetails) entry.failed(new Error(msg.result.exceptionDetails.exception?.description || msg.result.exceptionDetails.text));
    else entry.done(msg.result.result?.value);
  };
  const send = (method, params = {}) =>
    new Promise((done, failed) => {
      const id = ++serial;
      waiting.set(id, { done, failed });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const run = (expression) => send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  await send('Runtime.enable');
  await send('Inspector.enable');
  // the page loaded before we were listening: load it again so that nothing it says is missed
  await send('Page.reload');
  let ready = false;
  for (let i = 0; i < 240 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const state = await run(`JSON.stringify({ ready: !!window.__game, text: document.querySelector('#overlay')?.innerText || '' })`).then(JSON.parse, () => ({ ready: false, text: '' }));
    if (/加载失败/.test(state.text)) throw new Error(`The game failed to load: ${state.text.replace(/\s+/g, ' ')}\n${problems.join('\n')}`);
    ready = state.ready;
  }
  if (!ready) throw new Error(`The game did not finish loading\n${problems.join('\n')}`);
  for (const view of views) {
    if (view.run) {
      // any preparation, as JavaScript run in the page; what it evaluates to (if a string) is shown
      const said = await run(view.run);
      if (typeof said === 'string') console.log(said);
    }
    if (view.bench) {
      // { "bench": true } times the view instead of photographing it
      const r = await run(`JSON.stringify(window.__game.recorder.bench(${JSON.stringify(view)}, ${JSON.stringify({ ...(view.size ? { width: view.size[0], height: view.size[1] } : {}), ...(view.quality ? { samples: view.quality[0], scale: view.quality[1] } : {}) })}))`).then(JSON.parse);
      console.log(`${view.name}: ${r.median.toFixed(1)} ms a frame (95% under ${r.p95.toFixed(1)} ms; ${r.update.toFixed(1)} ms of it updating the world), ${(1000 / r.median).toFixed(0)} fps, ${r.calls} draw calls, ${Math.round(r.triangles / 1000)}k triangles`);
      continue;
    }
    const data = await run(`window.__game.recorder.still(${JSON.stringify(view)}, ${JSON.stringify({ width, height, settle: Number(values.settle) })})`);
    const file = join(positionals[1], `${view.name}.png`);
    await writeFile(file, Buffer.from(data.split(',')[1], 'base64'));
    console.log(file);
  }
  if (problems.length) console.log(`the page reported ${problems.length} problem(s):\n` + [...new Set(problems)].slice(0, 12).join('\n'));
  socket.close();
} finally {
  browser.kill();
  await new Promise((done) => (browser.exitCode === null ? browser.once('exit', done) : done()));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
