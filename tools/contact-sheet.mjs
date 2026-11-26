// A contact sheet per shot: a few stills along its path, tiled into one picture, plus a check of the path
// itself (how close it comes to buildings, landmarks, the two towers, trees and rails; how fast it moves,
// above all near the ground; how fast it turns). For judging a shot without recording it.
//
//   node tools/contact-sheet.mjs <shots.json> [shot numbers, from 1; default: all]
//        [--frames 5] [--size 640x360] [--out renders/contact/<area>] [--url http://localhost:5183] [--check-only]
//
// The shots file says its district ("area", as tools/make-shots.mjs writes it; else AREA, else Shibuya); the
// stills come from tools/still.mjs at <url>/?area=<district>, so the dev server must be running. Each shot
// gives <out>/<NN>-<name>/<k>.png and the tiled <out>/<NN>-<name>.png (tiling needs python3 with Pillow).
// Stills cannot show a ball of light in flight ("fire" events): those shots show the show's waves instead.
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Euler, Quaternion, Vector3 } from 'three';
import { Colliders } from '../src/collide.js';
import { Director } from '../src/director.js';
import { AREAS } from './area.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    frames: { type: 'string', default: '5' },
    size: { type: 'string', default: '640x360' },
    out: { type: 'string' },
    url: { type: 'string', default: 'http://localhost:5183' },
    'check-only': { type: 'boolean', default: false },
  },
});
if (!positionals.length) {
  console.error('Usage: node tools/contact-sheet.mjs <shots.json> [shot numbers] [--frames 5] [--size 640x360] [--out folder] [--url ...] [--check-only]');
  process.exit(1);
}
const source = JSON.parse(await readFile(positionals[0], 'utf8'));
if (source?.version !== 1 || !Array.isArray(source.shots)) throw new Error('Expected a shots file as the shot panel saves it');
const area = source.area || process.env.AREA || 'shibuya';
if (!AREAS[area]) throw new Error(`Unknown area "${area}"`);
const wanted = positionals.slice(1).map(Number);
if (wanted.some((n) => !Number.isInteger(n) || n < 1 || n > source.shots.length)) throw new Error(`Shot numbers run from 1 to ${source.shots.length}`);
const indices = wanted.length ? wanted.map((n) => n - 1) : source.shots.map((_, i) => i);
const count = Math.max(2, Number(values.frames));
const out = values.out || join('renders', 'contact', area);
const slug = (text) => String(text || 'shot').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'shot';
const deg = (r) => (r * 180) / Math.PI;

const city = JSON.parse(await readFile(new URL(`../public/cities/${area}.json`, import.meta.url), 'utf8'));
const colliders = new Colliders(city.buildings);
const director = new Director();
director.fromJSON(source);

// ---- the path check
function clearance(p) {
  const found = [];
  // buildings: the widest free ring around the camera, up to 12 m
  let free = 0;
  for (const r of [0, 1, 2, 3, 5, 8, 12]) {
    if (colliders.hit(p.x, p.z, p.y - 1, p.y + 1, r)) break;
    free = r;
  }
  if (free < 12) found.push(['building', free]);
  for (const l of city.landmarks || []) {
    if (!l.L || p.y > l.h + 3) continue;
    const dx = p.x - l.x, dz = p.z - l.z, c = Math.cos(l.a), s = Math.sin(l.a);
    const u = Math.abs(dx * c + dz * s) - l.L / 2, v = Math.abs(-dx * s + dz * c) - l.W / 2;
    const d = Math.hypot(Math.max(u, 0), Math.max(v, 0));
    if (d < 12) found.push([`landmark ${l.id}`, d]);
  }
  for (const t of city.towers || []) {
    if (p.y > t.h + 5) continue;
    // a tower narrows from its feet (Tokyo Tower ~90 m across, Skytree ~68 m) to a mast; keep 10 m off that cone
    const half = (t.id === 'skytree' ? 36 : 48) * Math.max(0.08, 1 - p.y / (t.h * 0.75));
    const d = Math.hypot(p.x - t.x, p.z - t.z) - half;
    if (d < 25) found.push([`tower ${t.id}`, d]);
  }
  if (p.y < 25) {
    const tr = city.trees || [];
    for (let i = 0; i < tr.length; i += 3) {
      const d = Math.hypot(p.x - tr[i], p.z - tr[i + 1]) - 3 * tr[i + 2];
      if (d < 2 && p.y < 14 * tr[i + 2] + 2) found.push(['tree', d]);
    }
  }
  for (const line of city.rails?.t || []) {
    for (let i = 0; i < line.y.length; i++) {
      const d = Math.hypot(p.x - line.p[2 * i], p.z - line.p[2 * i + 1]);
      if (d < 6 && p.y > line.y[i] - 1 && p.y < line.y[i] + 7) found.push(['rail', d]);
    }
  }
  if (p.y < 1.5) found.push(['ground', p.y]);
  return found;
}

const report = [];
const euler = new Euler(0, 0, 0, 'YXZ'), q = new Quaternion(), fwd = new Vector3();
for (const index of indices) {
  const shot = source.shots[index];
  const fps = 30, n = Math.max(2, Math.round(shot.duration * fps));
  let prev = null, prevYaw = null, worst = null, maxSpeed = 0, maxLowSpeed = 0, maxYawRate = 0, maxRoll = 0, minY = Infinity;
  for (let f = 0; f <= n; f++) {
    const { pos, quat } = director.sample(shot, f / n);
    const p = pos.clone();
    q.copy(quat);
    euler.setFromQuaternion(q, 'YXZ');
    fwd.set(0, 0, -1).applyQuaternion(q);
    const yaw = Math.atan2(fwd.x, -fwd.z);
    minY = Math.min(minY, p.y);
    maxRoll = Math.max(maxRoll, Math.abs(deg(euler.z)));
    if (prev) {
      const v = p.distanceTo(prev) * fps;
      maxSpeed = Math.max(maxSpeed, v);
      if (p.y < 30) maxLowSpeed = Math.max(maxLowSpeed, v);
      if (Math.abs(fwd.y) < 0.95) maxYawRate = Math.max(maxYawRate, Math.abs(deg(Math.atan2(Math.sin(yaw - prevYaw), Math.cos(yaw - prevYaw)))) * fps);
    }
    for (const [what, d] of clearance(p)) if (!worst || d < worst.d) worst = { what, d, t: f / fps, at: p.toArray().map(Math.round) };
    prev = p;
    prevYaw = yaw;
  }
  const line = `${String(index + 1).padStart(2, '0')} ${shot.name}: ${shot.duration} s, lowest ${minY.toFixed(1)} m, top speed ${maxSpeed.toFixed(1)} m/s` +
    (maxLowSpeed ? ` (below 30 m: ${maxLowSpeed.toFixed(1)} m/s${maxLowSpeed > 8 ? ' TOO FAST' : ''})` : '') +
    `, turn ${maxYawRate.toFixed(0)} deg/s, roll ${maxRoll.toFixed(0)} deg, ` +
    (worst ? `closest: ${worst.what} ${worst.d.toFixed(1)} m at ${worst.t.toFixed(2)} s [${worst.at}]${worst.d <= 0.5 ? ' CLIPS' : ''}` : 'nothing within reach');
  console.log(line);
  report.push(line);
}
if (values['check-only']) process.exit(0);

// ---- the stills
const [width, height] = values.size.split('x').map(Number);
const views = [], sheets = [];
for (const index of indices) {
  const shot = source.shots[index];
  const dir = join(out, `${String(index + 1).padStart(2, '0')}-${slug(shot.name)}`);
  await mkdir(dir, { recursive: true });
  const files = [];
  for (let k = 0; k < count; k++) {
    const u = k / (count - 1), t = u * shot.duration;
    const { pos, quat, fov } = director.sample(shot, Math.min(u, 0.999));
    euler.setFromQuaternion(q.copy(quat), 'YXZ');
    const view = { name: `${dir}/${k}`, pos: pos.toArray().map((v) => Math.round(v * 100) / 100), yaw: -deg(euler.y), pitch: deg(euler.x), roll: deg(euler.z), fov, night: shot.night ?? false, time: t, ...(shot.sky ? { sky: shot.sky } : {}) }; // (sky: a shot's real sky, recorder.js) // (time: the shot's clock, which the trains run on, as in a recording)
    const events = (shot.events || []).filter((e) => e.t <= t);
    const bursts = events.filter((e) => e.burst).map((e) => [e.burst[0], e.burst[1], t - e.t]);
    // a ball fired at a point bursts there, about (distance / 240 m/s) later
    for (const e of events.filter((e) => Array.isArray(e.fire))) {
      const from = e.from || pos.toArray();
      const hit = e.t + Math.hypot(e.fire[0] - from[0], e.fire[1] - from[1], e.fire[2] - from[2]) / 240;
      if (hit <= t) bursts.push([e.fire[0], e.fire[2], t - hit]);
    }
    if (bursts.length) view.bursts = bursts;
    const drones = events.find((e) => e.drones);
    if (drones) view.drones = { ...drones.drones, ago: t - drones.t };
    views.push(view);
    files.push([`${dir}/${k}.png`, `${shot.name}  t=${t.toFixed(1)}s`]);
  }
  sheets.push({ file: `${dir}.png`, files, title: `${area} ${String(index + 1).padStart(2, '0')} ${shot.name} (${shot.duration}s, night=${shot.night ?? false})` });
}
await mkdir(out, { recursive: true });
const viewsFile = join(out, `.views-${process.pid}.json`);
// still.mjs saves <folder>/<name>.png: the names here already hold the folder, so the folder is "."
await writeFile(viewsFile, JSON.stringify(views));
// a still starts a wave only if it began within the time the city settles at the view
const settle = Math.max(1.5, ...views.flatMap((v) => (v.bursts || []).map((b) => b[2] + 0.1)));
const base = values.url.replace(/\/?(\?.*)?$/, '');
try {
  const code = await new Promise((done) => spawn(process.execPath, [new URL('./still.mjs', import.meta.url).pathname, viewsFile, '.', '--size', `${width}x${height}`, '--url', `${base}/?area=${area}`, '--settle', String(settle)], { stdio: 'inherit' }).on('close', done));
  if (code !== 0) throw new Error('tools/still.mjs failed');
} finally {
  await rm(viewsFile, { force: true });
}

// ---- tiling: three across, the path check in the spare cell
const py = `
import json, sys
from PIL import Image, ImageDraw, ImageFont
job = json.loads(sys.argv[1])
w, h = ${width}, ${height}
cols = 3
cells = len(job['files']) + 1
rows = (cells + cols - 1) // cols
sheet = Image.new('RGB', (cols * w, rows * h + 28), (16, 16, 18))
draw = ImageDraw.Draw(sheet)
try:
    font = ImageFont.truetype('/System/Library/Fonts/Hiragino Sans GB.ttc', 16)
except Exception:
    font = ImageFont.load_default()
draw.text((8, 5), job['title'], fill=(255, 220, 120), font=font)
for i, (path, label) in enumerate(job['files']):
    x, y = (i % cols) * w, (i // cols) * h + 28
    sheet.paste(Image.open(path).convert('RGB').resize((w, h)), (x, y))
    draw.rectangle([x, y, x + 8 + 9 * len(label), y + 22], fill=(0, 0, 0))
    draw.text((x + 4, y + 2), label, fill=(255, 255, 255), font=font)
i = len(job['files'])
x, y = (i % cols) * w, (i // cols) * h + 28
text = job['check']
lines, line = [], ''
for word in text.split(' '):
    if len(line) + len(word) > 60:
        lines.append(line); line = ''
    line += word + ' '
lines.append(line)
draw.multiline_text((x + 10, y + 10), '\\n'.join(lines), fill=(200, 200, 200), font=font, spacing=6)
sheet.save(job['file'])
`;
for (const [i, sheet] of sheets.entries()) {
  const code = await new Promise((done) => spawn('python3', ['-c', py, JSON.stringify({ ...sheet, check: report[i] })], { stdio: 'inherit' }).on('close', done));
  console.log(code === 0 ? sheet.file : `(could not tile ${sheet.file}; the stills are in its folder)`);
}
