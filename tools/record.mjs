// Records shots to video from the command line. The game runs in a headless Chrome of its own (with a
// throwaway profile, so nothing of yours is touched) and records itself, frame by exact frame
// (src/recorder.js); the dev server receives the frames and writes renders/capture/<shot>.mp4.
//
//   node tools/record.mjs <shots.json> [shot numbers, from 1; default: all]
//        [--width 2560] [--height 1440] [--samples 16] [--shutter 0.5] [--supersample 1] [--fps 60] [--lead 6] [--prefix name-]
//   node tools/record.mjs --film shots/tokyo/film.json [clip numbers] [--assemble renders/preview/film.mp4]
//        every clip of the film's order, each from its own district, to the file the order names for it
//        (defaults for a preview: 1280x720, 30 fps, 12 samples, drawn at twice the size); --assemble then joins
//        them (tools/assemble.mjs, at --crf, default 14, and at the recording's --width, --height and --fps).
//        Each take goes to its clip's "file" (the dev server writes it under a temporary name in
//        renders/capture, then it is moved there); an existing file is never replaced unless --overwrite.
// samples: renders averaged into each frame (motion blur and smooth edges; 1 = none); shutter: the part of
// each frame's time they are spread over. supersample: draw this many times larger than the video and let
// ffmpeg shrink it (lanczos). At 1 the samples' sub-pixel jitter acts as a one-pixel box filter and the
// picture is soft; at 2 signs, window grids and edges come out crisp, and the glow is tighter.
//        [--url http://localhost:5183]
//        [--inject tools/mecha-driver.js]: a script evaluated in the page once it has loaded, before recording
//        (a film can name one as "inject"; shots/mecha/film.json does)
//
// A shots file belongs to one district ("area" in the file, as tools/make-shots.mjs writes it; else the AREA
// environment variable): the game is opened at <url>/?area=<district>.
// The dev server must be running (npm run dev -- --port 5183).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    width: { type: 'string' },
    height: { type: 'string' },
    supersample: { type: 'string' },
    samples: { type: 'string' },
    shutter: { type: 'string', default: '0.5' },
    fps: { type: 'string' },
    lead: { type: 'string', default: '6' },
    prefix: { type: 'string', default: '' },
    url: { type: 'string', default: 'http://localhost:5183' },
    film: { type: 'string' },
    assemble: { type: 'string' },
    crf: { type: 'string', default: '14' },
    inject: { type: 'string' },
    overwrite: { type: 'boolean', default: false },
  },
});
const slug = (text) => String(text || 'shot').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'shot';
const readShots = async (file) => {
  const source = JSON.parse(await readFile(file, 'utf8'));
  if (source?.version !== 1 || !Array.isArray(source.shots)) throw new Error(`${file}: expected a shots file as the shot panel saves it`);
  source.area ||= process.env.AREA || 'shibuya';
  return source;
};

// jobs: [{ source (a shots file), recordings: [{ index, name }] }], one Chrome each, in order
const jobs = [];
let film = null;
if (values.film) {
  film = JSON.parse(await readFile(values.film, 'utf8'));
  const wanted = positionals.map(Number);
  if (wanted.some((n) => !Number.isInteger(n) || n < 1 || n > film.clips.length)) throw new Error(`Clip numbers run from 1 to ${film.clips.length}`);
  const clips = wanted.length ? wanted.map((n) => film.clips[n - 1]) : film.clips;
  for (const clip of clips) {
    const source = await readShots(clip.shots);
    if (clip.area && clip.area !== source.area) throw new Error(`${clip.shots} is ${source.area}, but the film says ${clip.area}`);
    const index = source.shots.findIndex((s) => s.name === clip.shot);
    if (index < 0) throw new Error(`${clip.shots} has no shot named "${clip.shot}"`);
    // the take is drawn under a name of its own (renders/capture/take-<pid>-<shot>.mp4) and then moved to
    // clip.file, so a take can only ever land where the film says, and never on another file in renders/capture
    if (existsSync(clip.file) && !values.overwrite) throw new Error(`${clip.file} exists (an earlier take): point the film at a new file, or pass --overwrite`);
    const name = `take-${process.pid}-${slug(clip.shot)}`, dest = clip.file;
    const last = jobs.at(-1);
    if (last?.file === clip.shots) last.recordings.push({ index, name, dest });
    else jobs.push({ file: clip.shots, source, recordings: [{ index, name, dest }] });
  }
  values.width ??= String(film.size?.[0] || 1280);
  values.height ??= String(film.size?.[1] || 720);
  values.fps ??= String(film.fps || 30);
  values.samples ??= '12';
  values.supersample ??= '2';
  values.inject ??= film.inject;
} else {
  if (!positionals.length) {
    console.error('Usage: node tools/record.mjs <shots.json> [shot numbers] [--width 2560 --height 1440 --supersample 1.5 --fps 60] | --film shots/tokyo/film.json');
    process.exit(1);
  }
  const source = await readShots(positionals[0]);
  const wanted = positionals.slice(1).map(Number);
  if (wanted.some((n) => !Number.isInteger(n) || n < 1 || n > source.shots.length)) throw new Error(`Shot numbers run from 1 to ${source.shots.length}`);
  const indices = wanted.length ? wanted.map((n) => n - 1) : source.shots.map((_, i) => i);
  jobs.push({ file: positionals[0], source, recordings: indices.map((index) => ({ index, name: `${values.prefix}${String(index + 1).padStart(2, '0')}-${slug(source.shots[index].name)}` })) });
}
values.width ??= '2560';
values.height ??= '1440';
values.fps ??= '60';
values.samples ??= '16';
values.supersample ??= '1';
const options = { width: Number(values.width), height: Number(values.height), supersample: Number(values.supersample), samples: Number(values.samples), shutter: Number(values.shutter), fps: Number(values.fps), lead: Number(values.lead) };

const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
if (!chrome) throw new Error('No Chrome found to run the game in');
const base = values.url.replace(/\/?(\?.*)?$/, '');
if (!(await fetch(base).then((r) => r.ok, () => false))) throw new Error(`The dev server is not answering at ${base}`);

for (const job of jobs) await recordJob(job);
if (film && values.assemble) {
  const code = await new Promise((done) => spawn(process.execPath, [new URL('./assemble.mjs', import.meta.url).pathname, values.film, '--out', values.assemble, '--crf', values.crf, '--width', values.width, '--height', values.height, '--fps', values.fps], { stdio: 'inherit' }).on('close', done));
  if (code !== 0) throw new Error('assembling the film failed');
}

async function recordJob({ file, source, recordings }) {
  const pageUrl = `${base}/?area=${source.area}`;
  console.log(`${file} (${source.area}): ${pageUrl}`);
  const profile = await mkdtemp(join(tmpdir(), 'tokyo-record-'));
  const browser = spawn(chrome, [
    '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--window-size=1280,720',
    // the real graphics card, and no slowing down of a page nobody is looking at
    '--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    // lets the recorder free each uploaded frame promptly (see recorder.js); without it memory climbs by gigabytes
    '--js-flags=--expose-gc',
    pageUrl,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const quit = async () => {
    browser.kill();
    await new Promise((done) => (browser.exitCode === null ? browser.once('exit', done) : done()));
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  try {
    // Chrome says on stderr where its debugging port is
    const port = await new Promise((found, failed) => {
      let text = '';
      const timer = setTimeout(() => failed(new Error('Chrome did not start')), 30000);
      browser.stderr.on('data', (chunk) => {
        text += chunk;
        const m = text.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (m) {
          clearTimeout(timer);
          found(Number(m[1]));
        }
      });
      browser.once('exit', () => failed(new Error(`Chrome exited: ${text.slice(-300)}`)));
    });
    let page = null;
    for (let i = 0; i < 50 && !page; i++) {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json(), () => []);
      page = list.find((t) => t.type === 'page' && t.url.startsWith(base));
      if (!page) await new Promise((r) => setTimeout(r, 200));
    }
    if (!page) throw new Error('The game page did not open');

    // a very small DevTools client: run an expression in the page and wait for what it resolves to
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((open, failed) => {
      socket.onopen = open;
      socket.onerror = () => failed(new Error('could not reach the page'));
    });
    const waiting = new Map();
    let serial = 0, errors = '';
    browser.stderr.on('data', (chunk) => (errors = (errors + chunk).slice(-1500)));
    const lost = (why) => {
      for (const entry of waiting.values()) entry.failed(new Error(why));
      waiting.clear();
    };
    socket.onclose = () => lost('the connection to the game page closed');
    browser.once('exit', (code, signal) => lost(`Chrome stopped (${signal || `exit code ${code}`}): ${errors.trim().split('\n').slice(-3).join(' | ')}`));
    socket.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method === 'Inspector.targetCrashed') return lost('the game page crashed (most often: out of memory)');
      const entry = waiting.get(msg.id);
      if (!entry) return;
      waiting.delete(msg.id);
      if (msg.error) entry.failed(new Error(msg.error.message));
      else if (msg.result.exceptionDetails) entry.failed(new Error(msg.result.exceptionDetails.exception?.description || msg.result.exceptionDetails.text));
      else entry.done(msg.result.result?.value);
    };
    const run = (expression) =>
      new Promise((done, failed) => {
        const id = ++serial;
        waiting.set(id, { done, failed });
        socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      });

    socket.send(JSON.stringify({ id: ++serial, method: 'Inspector.enable' })); // to be told if the page crashes
    // wait for the city to finish loading
    let ready = false;
    for (let i = 0; i < 240 && !ready; i++) {
      const state = await run(`JSON.stringify({ ready: !!window.__game, text: document.querySelector('#overlay')?.innerText || '' })`).then(JSON.parse);
      if (/加载失败/.test(state.text)) throw new Error(`The game failed to load: ${state.text.replace(/\s+/g, ' ')}`);
      ready = state.ready;
      if (!ready) await new Promise((r) => setTimeout(r, 500));
    }
    if (!ready) throw new Error('The game did not finish loading');
    const card = await run(`(() => { const gl = window.__game.renderer.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info'); return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); })()`);
    console.log(`graphics: ${card}`);
    if (/swiftshader|llvmpipe|software/i.test(card)) console.log('  (this is software drawing: it works, slowly)');
    if (values.inject) console.log(`${values.inject}: ${await run(await readFile(values.inject, 'utf8'))}`);

    for (const { index, name, dest } of recordings) {
      const shot = source.shots[index];
      process.stdout.write(`${name}: ${shot.duration} s `);
      const job = run(`window.__game.record(${JSON.stringify(source)}, ${index}, ${JSON.stringify({ ...options, name })}).then(JSON.stringify)`).then(JSON.parse);
      // a dot every ten seconds, so a long shot is visibly alive
      const dots = setInterval(() => process.stdout.write('.'), 10000);
      job.catch(() => {}); // (reported below; this only stops Node complaining first)
      const result = await job.finally(() => clearInterval(dots));
      if (result.error) throw new Error(`${name}: ${result.error}`);
      // a scripted drive (src/autodrive.js) comes with its car and camera, frame by frame, next to the video
      if (dest && result.file) {
        await mkdir(dirname(resolve(dest)), { recursive: true });
        await rename(resolve(result.file), resolve(dest));
        result.file = dest;
      }
      if (result.track && result.file) await writeFile(result.file.replace(/\.mp4$/, '.track.json'), JSON.stringify(result.track));
      console.log(` ${result.sent} frames in ${result.seconds.toFixed(0)} s, drawn at ${result.drawn.join('x')} -> ${result.file} (${(result.bytes / 1e6).toFixed(1)} MB)`);
    }
    socket.close();
  } finally {
    await quit();
  }
}
