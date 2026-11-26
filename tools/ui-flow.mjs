// Drive the page through a scripted flow and take whole-page screenshots (menus, dialogs, HUD), in a
// headless Chrome of its own, like tools/ui-shot.mjs. For checking interface states that need clicks,
// keys and taps: the pause menu, the feedback dialog, the start screen on a phone, Tour mode.
//
//   node tools/ui-flow.mjs <flow.mjs> <output folder> [--url http://localhost:5183]
//
// flow.mjs: export default async function (page) { ... } with page =
//   open(path, { w, h, mobile, touch, dpr })   load url + path at that viewport (mobile: phone emulation)
//   run(js)                                    evaluate in the page (awaited), returns the value
//   until(js, seconds)                         wait until js is truthy (throws on timeout)
//   game(seconds)                              wait for window.__game (the city ready)
//   shot(name)                                 save <output>/<name>.png
//   key(code, opts) / type(text)               a key press (KeyboardEvent code, e.g. 'Escape') / typed text
//   click(x, y) / clickOn(selector) / tap(x, y) / drag(x0, y0, x1, y1, { touch })
//   problems                                   console errors and exceptions seen so far
//   dialogs: alert / confirm / prompt are answered (prompt with page.promptAnswer, default 'tester-1')
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { url: { type: 'string', default: 'http://localhost:5183' } } });
if (positionals.length !== 2) {
  console.error('Usage: node tools/ui-flow.mjs <flow.mjs> <output folder> [--url http://localhost:5183]');
  process.exit(1);
}
const flow = (await import(pathToFileURL(resolve(positionals[0])).href)).default;
const out = positionals[1];
await mkdir(out, { recursive: true });
const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
if (!chrome) throw new Error('No Chrome found');
const profile = await mkdtemp(join(tmpdir(), 'tokyo-flow-'));
const browser = spawn(chrome, [
  '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--mute-audio', '--window-size=1280,720', '--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let code = 0;
try {
  let errs = '';
  const port = await new Promise((found, failed) => {
    const timer = setTimeout(() => failed(new Error('Chrome did not start')), 30000);
    browser.stderr.on('data', (c) => {
      errs = (errs + c).slice(-1500);
      const m = errs.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) { clearTimeout(timer); found(Number(m[1])); }
    });
  });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) {
    target = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json(), () => [])).find((t) => t.type === 'page');
    if (!target) await sleep(200);
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((open) => (socket.onopen = open));
  const waiting = new Map(), problems = [];
  let serial = 0;
  const page = { problems, promptAnswer: 'tester-1' };
  socket.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') problems.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400));
    if (msg.method === 'Runtime.exceptionThrown') problems.push(String(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text).slice(0, 400));
    if (msg.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true, promptText: page.promptAnswer });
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
  await send('Runtime.enable');
  await send('Page.enable');
  page.run = (expression) => send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  page.until = async (js, seconds = 30) => {
    for (let i = 0; i < seconds * 4; i++) {
      if (await page.run(js).catch(() => false)) return true;
      await sleep(250);
    }
    throw new Error(`timed out waiting for: ${js}\n${problems.slice(-5).join('\n')}`);
  };
  page.open = async (path, { w = 1280, h = 720, mobile = false, touch = mobile, dpr = mobile ? 3 : 1 } = {}) => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile, screenOrientation: w < h ? { type: 'portraitPrimary', angle: 0 } : { type: 'landscapePrimary', angle: 90 } });
    await send('Emulation.setTouchEmulationEnabled', touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    if (touch) await send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
    page.size = { w, h };
    await send('Page.navigate', { url: values.url.replace(/\/$/, '') + path });
    await sleep(800);
  };
  page.game = (seconds = 120) => page.until('!!window.__game', seconds);
  page.shot = async (name) => {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(out, `${name}.png`);
    await writeFile(file, Buffer.from(shot.data, 'base64'));
    console.log(file);
  };
  const KEYS = { Escape: ['Escape', 27], Enter: ['Enter', 13], ArrowUp: ['ArrowUp', 38], ArrowDown: ['ArrowDown', 40], Space: [' ', 32], Tab: ['Tab', 9] };
  page.key = async (code) => {
    const [key, kc] = KEYS[code] || [code.replace(/^Key/, '').toLowerCase(), 0];
    await send('Input.dispatchKeyEvent', { type: 'keyDown', code, key, windowsVirtualKeyCode: kc, ...(code === 'Enter' ? { text: '\r' } : {}) });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key, windowsVirtualKeyCode: kc });
    await sleep(120);
  };
  page.type = async (text) => { await send('Input.insertText', { text }); await sleep(100); };
  page.click = async (x, y) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await sleep(150);
  };
  page.clickOn = async (selector) => {
    const at = await page.run(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.offsetParent); if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    if (!at) throw new Error(`nothing visible matches ${selector}`);
    await page.click(at[0], at[1]);
  };
  page.tap = async (x, y) => {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(200);
  };
  page.drag = async (x0, y0, x1, y1, { touch = false, steps = 12 } = {}) => {
    if (touch) {
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
      for (let i = 1; i <= steps; i++) { await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps }] }); await sleep(16); }
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1 });
      for (let i = 1; i <= steps; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps, button: 'left' }); await sleep(16); }
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1 });
    }
    await sleep(150);
  };
  page.sleep = sleep;
  await flow(page);
  console.log(problems.length ? `the page reported ${problems.length} problem(s):\n${[...new Set(problems)].slice(0, 15).join('\n')}` : 'no console errors');
  socket.close();
} catch (err) {
  console.error(err.stack || err);
  code = 1;
} finally {
  browser.kill();
  await new Promise((done) => (browser.exitCode === null ? browser.once('exit', done) : done()));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(code);
