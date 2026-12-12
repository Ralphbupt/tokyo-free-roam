// Screenshots of the interface in each language, and a scan of the page for text left in another language.
//   node tools/i18n-check.mjs [out dir=renders/i18n] [--url http://localhost:5187]
// For each of zh / ja / en: the start screen (district picker), loading, the ready card, the HUD flying and
// driving, the pause card, the settings menu, search results, a landmark label; then switches language
// live (no reload) and scans every visible text, placeholder and tooltip.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { url: { type: 'string', default: 'http://localhost:5187' }, langs: { type: 'string', default: 'zh,ja,en' } } });
const out = positionals[0] || 'renders/i18n';
mkdirSync(out, { recursive: true });
const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'].find(existsSync);
const dir = mkdtempSync(join(tmpdir(), 'tokyo-i18n-'));
const browser = spawn(chrome, ['--headless=new', `--user-data-dir=${dir}`, '--remote-debugging-port=0', '--no-first-run', '--mute-audio', '--window-size=1280,720', '--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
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
  await sleep(350);
  const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 86 });
  writeFileSync(join(out, `${name}.jpg`), Buffer.from(r.result.data, 'base64'));
};
const ready = async () => {
  for (let i = 0; i < 240; i++) {
    await sleep(500);
    if (await run('!!(window.__game && window.__game.looker)').catch(() => false)) return true;
  }
  return false;
};
// every visible text, placeholder and tooltip, with where it is
const SCAN = `(() => {
  const out = [], seen = new Set();
  const visible = (el) => { if (!el || !el.getClientRects().length) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.01; };
  const where = (el) => { const p = []; for (let e = el; e && e !== document.body && p.length < 3; e = e.parentElement) p.unshift(e.id ? '#' + e.id : e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : e.tagName.toLowerCase()); return p.join(' '); };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const s = n.textContent.trim();
    if (!s || !visible(n.parentElement)) continue;
    const k = where(n.parentElement) + '|' + s;
    if (!seen.has(k)) { seen.add(k); out.push([where(n.parentElement), s]); }
  }
  for (const el of document.querySelectorAll('[placeholder],[title]')) if (visible(el)) for (const a of ['placeholder', 'title']) if (el.getAttribute(a)) out.push([where(el) + ' @' + a, el.getAttribute(a)]);
  return JSON.stringify(out);
})()`;
const CJK = /[㐀-鿿]/, KANA = /[぀-ヿ]/;
// fixed wording that is meant to stay as it is in every language
const ALLOWED = [/出典：国土交通省 Project PLATEAU/, /^中文$/, /^日本語$/, /^English$/];
// texts that are names of places (shown with their Japanese / other form) or players: not interface text
const NAMEY = /#labels|#search-results|#s-place|#s-dest|\.mp-name|\.mp-list|#sky-line/;

async function scan(l, zhOnly) {
  const texts = JSON.parse(await run(SCAN));
  const bad = [];
  for (const [w, s] of texts) {
    if (ALLOWED.some((re) => re.test(s)) && !(l === 'en' && CJK.test(s.replace(/出典：国土交通省 Project PLATEAU|中文|日本語/g, '')))) continue;
    if (NAMEY.test(w) && !/#sky-line/.test(w)) continue;
    if (l === 'en' && (CJK.test(s) || KANA.test(s))) bad.push([w, s]);
    if (l === 'zh' && KANA.test(s) && !/日本語/.test(s)) bad.push([w, s]);
    if (l === 'ja' && [...s].some((c) => zhOnly.has(c))) bad.push([w, s]);
  }
  return { count: texts.length, bad };
}

try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  // characters that only the Chinese strings use (to catch Chinese left in the Japanese interface)
  await send('Page.navigate', { url: `${values.url}/?area=shibuya&lang=zh` });
  await ready();
  // simplified-Chinese-only forms (Japanese writes these differently: 动/動, 设/設, 车/車, 时/時 …)
  const zhOnly = new Set([...'动设览钮键车门开关时间击载图镜头飞转显语视么这们个选择线连务请进远处络难录离刚认证隐删账质预帧缩档滚鸣辆驾驶实调过阴雾种铺网测树顶发计标涩步烟']);
  console.log('strings in the table:', await run(`import('/src/i18n.js').then((m) => m.stringCount())`));
  for (const l of values.langs.split(',')) {
    errors.length = 0;
    // the start screen with the district picker (no ?area)
    await send('Page.navigate', { url: `${values.url}/?lang=${l}` });
    await sleep(2500);
    await shot(`${l}-1-start`);
    const startScan = await scan(l, zhOnly);
    // load a district
    await run(`document.querySelectorAll('.ss-area')[0].click(); 'ok'`);
    await sleep(1200);
    await shot(`${l}-2-loading`);
    await ready();
    await sleep(800);
    await shot(`${l}-3-ready`);
    await run(`(() => { const g = __game; document.querySelector('#overlay').classList.add('hidden'); g.player.active = true; return 1; })()`);
    await sleep(1500);
    await shot(`${l}-4-hud-fly`);
    const hudScan = await scan(l, zhOnly);
    // a landmark label up close, at night
    await run(`(() => { const g = __game, p = g.player, c = g.city.places.find((q) => q.pin && q.zh); p.pos.set(c.x + 120, (c.h || 40) + 30, c.z + 160); p.yaw = Math.atan2(c.x - p.pos.x, -(c.z - p.pos.z)); p.pitch = -0.15; return 1; })()`);
    await sleep(1500);
    await shot(`${l}-5-label`);
    // search results
    await run(`(() => { __game.nav.openSearch(); return 1; })()`);
    await sleep(300);
    await run(`(() => { const i = document.getElementById('search-input'); i.value = 'shibuya'; i.dispatchEvent(new Event('input')); return 1; })()`);
    await sleep(500);
    await shot(`${l}-6-search`);
    const searchScan = await scan(l, zhOnly);
    await run(`(() => { const i = document.getElementById('search-input'); i.value = 'zzzz'; i.dispatchEvent(new Event('input')); return 1; })()`);
    await sleep(300);
    const noneScan = await scan(l, zhOnly);
    await run(`(() => { __game.nav.closeSearch(null); return 1; })()`);
    // driving
    await run(`(() => { const g = __game; g.player.active = true; g.driveNow(); g.player.keys.add('KeyW'); return 1; })()`);
    await sleep(2500);
    await shot(`${l}-7-hud-drive`);
    const driveScan = await scan(l, zhOnly);
    await run(`(() => { __game.player.keys.clear(); __game.looker && __game.player.zoom(1); return 1; })()`);
    // pause card (as after Esc)
    await run(`(() => { document.dispatchEvent(new Event('pointerlockchange')); return 1; })()`);
    await sleep(500);
    await shot(`${l}-8-pause`);
    const pauseScan = await scan(l, zhOnly);
    // settings
    await run(`(() => { window.dispatchEvent(new Event('tokyo:open-settings')); return 1; })()`);
    await sleep(600);
    await shot(`${l}-9-settings`);
    const settingsScan = await scan(l, zhOnly);
    await run(`(() => { [...document.querySelectorAll('#settings .st-tabs button')][3].click(); return 1; })()`);
    await sleep(400);
    await shot(`${l}-10-settings-game`);
    const gameScan = await scan(l, zhOnly);
    await run(`(() => { document.querySelector('#settings .st-close').click(); return 1; })()`);
    const all = [startScan, hudScan, searchScan, noneScan, driveScan, pauseScan, settingsScan, gameScan];
    const bad = new Map();
    for (const s of all) for (const [w, t] of s.bad) bad.set(`${w} | ${t}`, 1);
    console.log(`\n[${l}] texts scanned: ${all.reduce((n, s) => n + s.count, 0)} · leftovers: ${bad.size} · console errors: ${errors.length}`);
    for (const k of bad.keys()) console.log('   ', k.slice(0, 200));
    if (errors.length) console.log('   errors:', errors.slice(0, 3));
  }
  // live switch without reloading: en -> ja on the ready game, the card's switch (the HUD has none: the start
  // and pause cards and the settings have it)
  await run(`(() => { document.querySelector('.ss-lang button[data-lang="ja"]').click(); return 1; })()`);
  await sleep(600);
  await shot('switch-live-ja');
  console.log('\nlive switch from the card button -> <html lang>:', await run('document.documentElement.lang'), '· mode label:', await run(`document.getElementById('s-mode').textContent`));
} finally {
  browser.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true });
}
