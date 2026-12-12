// Checks how looking around behaves, in a real (headless) Chrome with the dev server running:
// mouse deltas -> yaw/pitch in each mode, frame-rate independence, the pitch clamp, invert Y, the spike
// filter, dragging with real mouse events, the wheel, arrow-key look, the driving camera's swing and its
// return, the on-foot camera arm against a wall, and that all five districts load without errors.
//   node tools/look-test.mjs [out dir=renders/look] [--url http://localhost:5187]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { url: { type: 'string', default: 'http://localhost:5187' }, only: { type: 'string', default: '' } } });
const out = positionals[0] || 'renders/look';
mkdirSync(out, { recursive: true });
const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'].find(existsSync);
const dir = mkdtempSync(join(tmpdir(), 'tokyo-look-'));
const browser = spawn(chrome, ['--headless=new', `--user-data-dir=${dir}`, '--remote-debugging-port=0', '--no-first-run', '--mute-audio', '--window-size=1280,720', '--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let log = '';
const port = await new Promise((ok) => browser.stderr.on('data', (c) => { log += c; const m = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//); if (m) ok(Number(m[1])); }));
let page;
for (let i = 0; i < 50 && !page; i++) { page = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())).find((t) => t.type === 'page'); await sleep(200); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const wait = new Map(), errors = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  const w = wait.get(m.id);
  if (w) { wait.delete(m.id); w(m); }
};
const send = (method, params = {}) => new Promise((ok) => { const i = ++id; wait.set(i, ok); ws.send(JSON.stringify({ id: i, method, params })); });
const run = async (e) => {
  const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
};
const shot = async (name) => {
  await sleep(300);
  const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 88 });
  writeFileSync(join(out, `${name}.jpg`), Buffer.from(r.result.data, 'base64'));
  console.log('  still:', join(out, `${name}.jpg`));
};
async function load(area) {
  errors.length = 0;
  await send('Page.navigate', { url: `${values.url}/?area=${area}` });
  for (let i = 0; i < 240; i++) {
    await sleep(500);
    if (await run('!!(window.__game && window.__game.looker)').catch(() => false)) return true;
  }
  return false;
}
const P = (e) => run(`(() => { const g = window.__game, p = g.player; ${e} })()`);
const pose = () => P(`return JSON.stringify({ yaw: +p.yaw.toFixed(4), pitch: +p.pitch.toFixed(4), mode: p.mode, orbit: +(p.orbit || 0).toFixed(4), orbitPitch: +(p.orbitPitch || 0).toFixed(4) });`).then(JSON.parse);
const setSettings = (controls) => run(`(async () => { const S = await import('/src/settings.js'); const c = S.settings(); S.replaceSettings({ ...c, controls: { ...c.controls, ...${JSON.stringify(controls)} } }); return 'ok'; })()`);
const report = (name, ok, detail) => console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);

try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await load('shibuya');
  await P(`document.querySelector('#overlay').classList.add('hidden'); p.active = true; return 1;`);
  // the fly items below are first person (the lens at the settings' fov): the mecha, the default mount,
  // starts in the chase view, whose lens widens with speed
  await P(`if (g.mp) g.mp.chaseView = false; return 1;`);
  await setSettings({ sensX: 1, sensY: 1, invertY: false, smooth: 0, fovScale: true });

  // 1. mouse counts -> radians, fly mode (first person, fov 70: lens factor 1)
  let a = await pose();
  await P(`g.looker.feed(100, 0); g.looker.update(1 / 60); return 1;`);
  let b = await pose();
  const dyaw = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw));
  report('fly: 100 counts right = 0.22 rad', Math.abs(dyaw - 0.22) < 0.002, `yaw ${a.yaw} -> ${b.yaw}`);
  await P(`g.looker.feed(0, 100); g.looker.update(1 / 60); return 1;`);
  let c = await pose();
  report('fly: 100 counts down = pitch -0.22', Math.abs(c.pitch - b.pitch + 0.22) < 0.002, `pitch ${b.pitch} -> ${c.pitch}`);
  // 2. frame-rate independence (with smoothing on, the hardest case): 1 s at 30 fps vs at 120 fps
  await setSettings({ smooth: 0.05 });
  const fr = await P(`
    const go = (fps) => { p.yaw = 0; g.looker.feed(400, 0); for (let i = 0; i < fps * 0.25; i++) g.looker.update(1 / fps); const q = p.yaw; for (let i = 0; i < fps * 0.75; i++) g.looker.update(1 / fps); return [q, p.yaw]; };
    return JSON.stringify({ f30: go(30), f120: go(120) });`).then(JSON.parse);
  report('smoothing 50 ms: same total turn at 30 and 120 fps', Math.abs(fr.f30[1] - fr.f120[1]) < 1e-3 && Math.abs(fr.f30[1] - 0.88) < 0.01, JSON.stringify(fr));
  report('smoothing 50 ms: same curve at 30 and 120 fps (after 0.25 s)', Math.abs(fr.f30[0] - fr.f120[0]) < 0.01, '');
  await setSettings({ smooth: 0 });
  // 3. clamp, invert, spike
  await P(`p.pitch = 0; g.looker.feed(0, -500); g.looker.update(1/60); g.looker.feed(0, -500); g.looker.update(1/60); return 1;`);
  report('pitch clamps at +1.5 (no flip over the top)', (await pose()).pitch === 1.5, `pitch ${(await pose()).pitch}`);
  await setSettings({ invertY: true });
  await P(`p.pitch = 0; g.looker.feed(0, 100); g.looker.update(1/60); return 1;`);
  report('invert Y: mouse down looks up', (await pose()).pitch > 0.2, `pitch ${(await pose()).pitch}`);
  await setSettings({ invertY: false });
  a = await pose();
  await P(`g.looker.feed(5000, 0); g.looker.update(1/60); return 1;`);
  report('a single 5000-count jump (a glitch) is ignored', (await pose()).yaw === a.yaw, '');
  // 4. real mouse events: drag with the left button (no pointer lock in a headless page)
  await P(`p.yaw = 0; p.pitch = 0; return 1;`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 600, y: 360 });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 600, y: 360, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 10; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 600 + i * 10, y: 360, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 700, y: 360, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(200);
  b = await pose();
  report('left-drag 100 px turns right by ~0.22 rad', Math.abs(b.yaw - 0.22) < 0.03, `yaw ${b.yaw}`);
  const lockInfo = await run(`JSON.stringify({ locked: !!document.pointerLockElement })`);
  console.log('      pointer lock in headless after the click:', lockInfo);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 600, y: 360, button: 'right', buttons: 2, clickCount: 1 });
  for (let i = 1; i <= 10; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 600 - i * 10, y: 360, button: 'right', buttons: 2 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 500, y: 360, button: 'right', buttons: 0, clickCount: 1 });
  await sleep(200);
  report('right-drag back returns the yaw', Math.abs((await pose()).yaw) < 0.03, `yaw ${(await pose()).yaw}`);
  report('no context menu / text selection on drag', (await run(`String(window.getSelection())`)) === '', '');
  // 5. arrow-key look (option), and the arrows no longer move
  await setSettings({ arrowLook: true });
  const before = await P(`p.yaw = 0; return JSON.stringify([p.pos.x, p.pos.z]);`);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'ArrowRight', key: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await sleep(500);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'ArrowRight', key: 'ArrowRight', windowsVirtualKeyCode: 39 });
  const arrowYaw = (await pose()).yaw;
  const after = await P(`return JSON.stringify([p.pos.x, p.pos.z]);`);
  report('arrow look: Right held 0.5 s turns ~1.1 rad and does not move', arrowYaw > 0.8 && arrowYaw < 1.4 && Math.hypot(...JSON.parse(after).map((v, i) => v - JSON.parse(before)[i])) < 0.5, `yaw ${arrowYaw}`);
  await setSettings({ arrowLook: false });
  // 6. the wheel: fly speed; on foot the arm, down to first person
  const wheel = (dy) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 360, deltaX: 0, deltaY: dy });
  await wheel(-100);
  report('wheel up while flying: faster', (await P(`return p.flyMul;`)) > 1.1, `flyMul ${await P('return p.flyMul;')}`);
  await P(`p.flyMul = 1; p.toggleMode(); p.thirdPerson = true; p.armLen = 4.2; return 1;`);
  await sleep(1500);
  for (let i = 0; i < 12; i++) await wheel(-100);
  report('wheel in on foot: arm shortens to first person', (await P(`return p.thirdPerson;`)) === false, '');
  await wheel(100);
  report('wheel out again: third person', (await P(`return p.thirdPerson;`)) === true, `arm ${await P('return p.armLen.toFixed(2);')}`);
  await P(`p.armLen = 4.2; return 1;`);
  // 7. on-foot camera arm against a wall: stand with a building right behind the camera
  const wall = await P(`
    const b = g.city.buildings.find((b) => b.h > 25 && Math.hypot(b.cx ?? b.x ?? 0, b.cz ?? b.z ?? 0) < 400) || g.city.buildings[0];
    return JSON.stringify(Object.keys(b).slice(0, 8));`);
  console.log('      building fields:', wall);
  // find a wall by walking a ray from the spawn street until the colliders say so
  const placed = await P(`
    // a pavement beside a street near the spawn, with a building's wall 2-3 m behind (away from the road)
    const s = g.city.meta.spawn, C = g.player.colliders;
    for (const r of g.city.roads) {
      if (r.w < 8 || r.c === 2) continue;
      for (let i = 2; i < r.p.length; i += 2) {
        const ax = r.p[i - 2], az = r.p[i - 1], bx = r.p[i], bz = r.p[i + 1];
        const mx = (ax + bx) / 2, mz = (az + bz) / 2, L = Math.hypot(bx - ax, bz - az) || 1;
        if (Math.hypot(mx - s.x, mz - s.z) > 700) continue;
        for (const side of [-1, 1]) {
          const nx = (-(bz - az) / L) * side, nz = ((bx - ax) / L) * side; // away from the road
          const x = mx + nx * (r.w / 2 + 1.5), z = mz + nz * (r.w / 2 + 1.5);
          if (C.hit(x, z, 0, 3, 0.8) || !C.hit(x + nx * 2.6, z + nz * 2.6, 1, 3, 0.3)) continue;
          p.mode = 'walk'; p.thirdPerson = true; p.armLen = 4.2; p.pos.set(x, 1.7, z); p.vel.set(0, 0, 0);
          p.yaw = Math.atan2(-nx, nz); p.pitch = -0.12; p.arm = undefined; // facing the road, the wall behind
          return JSON.stringify({ x: +x.toFixed(1), z: +z.toFixed(1), road: r.n || '' });
        }
      }
    }
    return 'none';`);
  await sleep(1200);
  const cam = await P(`const c = g.camera.position; return JSON.stringify({ inside: p.colliders.hit(c.x, c.z, c.y - 0.2, c.y + 0.2, 0.2), dist: +Math.hypot(c.x - p.pos.x, c.z - p.pos.z).toFixed(2), arm: +(p.arm || 0).toFixed(2), feet: +(p.pos.y - 1.7).toFixed(2), camY: +c.y.toFixed(2), headHit: p.colliders.hit(p.pos.x, p.pos.z, p.pos.y - 0.05, p.pos.y + 0.55, 0.3), bodyHit: p.colliders.hit(p.pos.x, p.pos.z, p.pos.y - 1.0, p.pos.y, 0.3) });`).then(JSON.parse);
  report('on foot, back to a wall: the camera stays out of the wall', !cam.inside, `${placed} ${JSON.stringify(cam)}`);
  await P(`g.setNight(0); return 1;`);
  await shot('walk-back-to-wall');
  await P(`p.yaw += Math.PI / 2; return 1;`);
  await sleep(800);
  await shot('walk-wall-beside');
  // 8. driving: swing the chase camera with the mouse, then watch it come back while the car moves
  await P(`g.driveNow(); p.keys.add('KeyW'); return 1;`);
  await sleep(2500);
  await P(`g.looker.feed(350, 0); g.looker.feed(350, 0); return JSON.stringify(p.mode);`).then((m) => console.log('      mode before the swing:', m));
  await sleep(300);
  const t0 = Date.now(), track = [];
  for (let i = 0; i < 18; i++) {
    const q = await pose();
    track.push(`${((Date.now() - t0) / 1000).toFixed(1)}s:${q.orbit.toFixed(2)}`);
    if (i === 1) await shot('drive-orbit-swung');
    await sleep(250);
  }
  console.log('      orbit over time (s:rad):', track.join(' '));
  const first = Number(track[2].split(':')[1]), last = Number(track.at(-1).split(':')[1]);
  report('drive: the swing holds ~2 s, then eases back behind the car', first > 1 && Math.abs(last) < 0.15, `held ${first}, ended ${last}`);
  await shot('drive-orbit-returned');
  await P(`p.lookBack = true; return 1;`);
  await sleep(400);
  await shot('drive-look-behind');
  await P(`p.lookBack = false; p.keys.clear(); return 1;`);
  // 9. the settings page, controls tab
  await run(`window.dispatchEvent(new Event('tokyo:open-settings')); 'ok'`);
  await sleep(600);
  await shot('settings-camera');
  await run(`document.querySelector('#settings .st-body').scrollTop = 640; 'ok'`);
  await shot('settings-camera-2');
  await run(`document.querySelector('#settings .st-close').click(); 'ok'`);
  console.log('errors on shibuya:', errors.length ? errors.slice(0, 3) : 'none');
  // 10. every district loads
  if (!values.only) for (const area of ['shinjuku', 'tower', 'marunouchi', 'asakusa']) {
    const ok = await load(area);
    report(`${area} loads without console errors`, ok && !errors.length, errors.slice(0, 2).join(' | '));
  }
} finally {
  browser.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true });
}
