// Loading benchmark: time to ready, bytes, main-thread long tasks, per district, in a fresh headless Chrome
// each time (empty cache). Optionally with a throttled network.
//   node tools/load-bench.mjs [--url http://localhost:5194] [--areas shinjuku,shibuya] [--runs 2] [--net 50]  (Mbit/s)
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
const { values } = parseArgs({ options: { url: { type: 'string', default: 'http://localhost:5194' }, areas: { type: 'string', default: 'shinjuku' }, runs: { type: 'string', default: '2' }, net: { type: 'string' }, profile: { type: 'boolean' } } });
const OBSERVE = `window.__lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: 'longtask', buffered: true });`;
for (const area of values.areas.split(',')) for (let run = 0; run < Number(values.runs); run++) {
  const profile = await mkdtemp(join(tmpdir(), 'tokyo-load-'));
  const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', '--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--mute-audio', '--window-size=1600,900', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const port = await new Promise((ok) => child.stderr.on('data', (b) => { const m = String(b).match(/listening on ws:\/\/127\.0\.0\.1:(\d+)/); if (m) ok(m[1]); }));
    let tab; for (let i = 0; i < 50 && !tab; i++) { tab = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())).find((t) => t.type === 'page'); if (!tab) await new Promise((r) => setTimeout(r, 200)); }
    const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
    let id = 0; const waits = new Map(); let bytes = 0; const sizes = new Map();
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === 'Network.loadingFinished') bytes += m.params.encodedDataLength; if (m.method === 'Network.responseReceived') sizes.set(m.params.requestId, m.params.response.url); if (m.method === 'Network.loadingFinished' && sizes.has(m.params.requestId)) sizes.set(m.params.requestId, [sizes.get(m.params.requestId), m.params.encodedDataLength]); const w = waits.get(m.id); if (w) { waits.delete(m.id); w(m); } };
    const send = (method, params = {}) => new Promise((r) => { waits.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
    const run = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
    await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    if (values.net) await send('Network.emulateNetworkConditions', { offline: false, latency: 30, downloadThroughput: (Number(values.net) * 1e6) / 8, uploadThroughput: 2e6 });
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: OBSERVE });
    if (values.profile) { await send('Profiler.enable'); await send('Profiler.setSamplingInterval', { interval: 200 }); await send('Profiler.start'); }
    const t0 = Date.now();
    await send('Page.navigate', { url: `${values.url}/?area=${area}` });
    for (let i = 0; i < 2400 && !(await run('!!window.__game')); i++) await new Promise((r) => setTimeout(r, 50));
    const wall = Date.now() - t0;
    const r = JSON.parse(await run(`JSON.stringify({ ready: Math.round(performance.now()), marks: performance.getEntriesByType('mark').map((m) => [m.name, Math.round(m.startTime)]), lt: window.__lt, heap: Math.round(performance.memory?.usedJSHeapSize / 1048576) })`));
    const lt = r.lt.filter(([s]) => s <= r.ready);
    if (values.profile) {
      const { profile } = (await send('Profiler.stop')).result;
      const self = new Map(), total = new Map(), byId = new Map(profile.nodes.map((n) => [n.id, n])), parent = new Map();
      for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
      const dt = (profile.endTime - profile.startTime) / profile.samples.length / 1000;
      const name = (n) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop().split('?')[0]}:${n.callFrame.lineNumber + 1}`;
      for (const id of profile.samples) {
        const n = byId.get(id); self.set(name(n), (self.get(name(n)) || 0) + dt);
        const seen = new Set();
        for (let k = id; k != null; k = parent.get(k)) { const nm = name(byId.get(k)); if (!seen.has(nm)) { seen.add(nm); total.set(nm, (total.get(nm) || 0) + dt); } }
      }
      console.log('self:', [...self].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${v.toFixed(0)}ms ${k}`).join('\n  '));
      console.log('total:', [...total].sort((a, b) => b[1] - a[1]).filter(([k]) => !/^\(|^boot|^\(anon\) :0/.test(k)).slice(0, 40).map(([k, v]) => `${v.toFixed(0)}ms ${k}`).join('\n  '));
    }
    const big = [...sizes.values()].filter((v) => Array.isArray(v)).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([u, b]) => `${(b / 1e6).toFixed(2)}MB ${u.replace(values.url, '')}`);
    console.log(JSON.stringify({ area, run, net: values.net || 'local', readyMs: r.ready, wallMs: wall, MB: +(bytes / 1e6).toFixed(2), longTasks: lt.length, longTaskMs: lt.reduce((s, [, d]) => s + d, 0), longestTask: Math.max(0, ...lt.map(([, d]) => d)), marks: r.marks, heapMB: r.heap, big }));
    ws.close();
  } finally { child.kill(); await new Promise((r) => child.once('exit', r)); await rm(profile, { recursive: true, force: true }); }
}
