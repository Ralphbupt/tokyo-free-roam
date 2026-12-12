// Screenshots of the whole page, HUD included (labels over the landmarks, the search panel), which
// tools/still.mjs cannot take: it draws the canvas only. Runs its own headless Chrome, like still.mjs.
//
//   node tools/ui-shot.mjs <views.json> <output folder> [--url http://localhost:5183/?area=shibuya] [--size 1280x720]
//
// views.json: [{ "name": "file name", "pos": [x, y, z], "yaw": degrees, "pitch": degrees,
//                "search": "text typed into the place search (F), optional" }, ...]
// The dev server must be running.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { size: { type: 'string', default: '1280x720' }, url: { type: 'string', default: 'http://localhost:5183' } },
});
if (positionals.length !== 2) {
  console.error('Usage: node tools/ui-shot.mjs <views.json> <output folder> [--url ...] [--size 1280x720]');
  process.exit(1);
}
const views = JSON.parse(await readFile(positionals[0], 'utf8'));
const [width, height] = values.size.split('x').map(Number);
await mkdir(positionals[1], { recursive: true });
const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
if (!chrome) throw new Error('No Chrome found');
const profile = await mkdtemp(join(tmpdir(), 'tokyo-ui-'));
const browser = spawn(chrome, [
  '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--mute-audio', `--window-size=${width},${height}`, '--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let errs = '';
  const port = await new Promise((found, failed) => {
    const timer = setTimeout(() => failed(new Error('Chrome did not start')), 30000);
    browser.stderr.on('data', (c) => {
      errs = (errs + c).slice(-1500);
      const m = errs.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        found(Number(m[1]));
      }
    });
  });
  let page = null;
  for (let i = 0; i < 50 && !page; i++) {
    page = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json(), () => [])).find((t) => t.type === 'page');
    if (!page) await sleep(200);
  }
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((open) => (socket.onopen = open));
  const waiting = new Map(), problems = [];
  let serial = 0;
  socket.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning')) problems.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 600));
    if (msg.method === 'Runtime.exceptionThrown') problems.push(String(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text).slice(0, 600));
    const entry = waiting.get(msg.id);
    if (!entry) return;
    waiting.delete(msg.id);
    if (msg.error) entry.failed(new Error(msg.error.message));
    else if (msg.result?.exceptionDetails) entry.failed(new Error(msg.result.exceptionDetails.exception?.description || msg.result.exceptionDetails.text));
    else entry.done(msg.result?.result?.value ?? msg.result);
  };
  const send = (method, params = {}) => new Promise((done, failed) => {
    const id = ++serial;
    waiting.set(id, { done, failed });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = (expression) => send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: values.url });
  let ready = false;
  for (let i = 0; i < 240 && !ready; i++) {
    await sleep(500);
    ready = await run('!!window.__game').catch(() => false);
  }
  if (!ready) throw new Error(`The game did not load\n${problems.join('\n')}`);
  await run(`document.getElementById('overlay').classList.add('hidden'); true`);
  for (const view of views) {
    await run(`(() => { const g = window.__game, p = g.player; if (g.nav.searching) g.nav.closeSearch(null);
      p.mode = 'fly'; p.pos.set(${view.pos.join(',')}); p.vel?.set?.(0, 0, 0);
      if (g.mp) g.mp.chaseView = false; // (the view's own camera: not behind a mount of ours, the mecha by default)
      p.yaw = ${((view.yaw || 0) * Math.PI) / 180}; p.pitch = ${((view.pitch || 0) * Math.PI) / 180}; return true; })()`);
    await sleep(2500);
    if (view.search != null) {
      await run(`(() => { const g = window.__game; g.nav.openSearch(); const i = document.getElementById('search-input');
        i.value = ${JSON.stringify(view.search)}; i.dispatchEvent(new Event('input')); return true; })()`);
      await sleep(600);
    }
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(positionals[1], `${view.name}.png`);
    await writeFile(file, Buffer.from(shot.data, 'base64'));
    const said = await run(`JSON.stringify([...document.querySelectorAll('#labels .lbl')].filter((e) => e.style.display === 'block').map((e) => e.firstChild.textContent))`);
    console.log(`${file}  labels shown: ${said}`);
    if (view.search != null) console.log('  search results: ' + (await run(`JSON.stringify([...document.querySelectorAll('#search-results li')].map((l) => l.textContent))`)));
  }
  console.log(problems.length ? `the page reported ${problems.length} problem(s):\n${[...new Set(problems)].slice(0, 12).join('\n')}` : 'no console errors or warnings');
  socket.close();
} finally {
  browser.kill();
  await new Promise((done) => (browser.exitCode === null ? browser.once('exit', done) : done()));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
