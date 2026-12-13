// The start screen: what this device can do, the district picker, the nickname, and the loading bar.
//
//   device                 { webgl2, touchOnly, small, lowEnd, touch, tour }: checked once, when this module loads; without
//                          WebGL2 the overlay says so (main.js stops before making a renderer)
//   chooseArea()           the district: ?area= if valid, else the picker (also remembers it in the URL)
//   trackedFetch(url)      fetch() that moves the loading bar (a drop-in for the city-data fetches)
//   profile()              { name, colour } the player picked (kept in localStorage)
import './start-screen.css';
import { COLOURS, NAME_MAX } from './net-protocol.js';
import { avatarPicker } from './avatars.js';
import { ridePicker } from './mecha.js';
import { t, tx, lang, LANGS, LANG_NAMES, onLang, requestLang, retext } from './i18n.js';
import { online, onOnline, onlineMode } from './online.js';
import { openFeedback, feedbackAvailable } from './feedback.js';

// texts that depend on the server (online / solo until sign-in / offline) are said again when it answers
onOnline(() => { retext(); drawLinks(); });

// names and lines in src/i18n.js (d.<key>, d.<key>.sub)
export const DISTRICTS = ['shibuya', 'shinjuku', 'tower', 'marunouchi', 'asakusa'].map((key) => ({ key }));
// the required credits keep their own wording in every language; the MIT line is translated
const ATTRIBUTION = () => `出典：国土交通省 Project PLATEAU · © OpenStreetMap contributors · ${t('attr.based')}`;

// ---------------------------------------------------------------- device
export const device = (() => {
  let webgl2 = false;
  try {
    webgl2 = !!document.createElement('canvas').getContext('webgl2');
  } catch { /* no WebGL */ }
  const touchOnly = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
  const small = Math.min(innerWidth, innerHeight) < 560;
  const lowEnd = small || touchOnly || (navigator.deviceMemory && navigator.deviceMemory <= 4) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4);
  // touch flight (src/touch.js): touch-only devices fly with a joystick, Auto tour (src/tour.js) a button away;
  // ?touch=1 forces it (testing on a desktop), ?touch=0 never. ?tour=1: the old Tour mode only (no flying).
  const qs = new URLSearchParams(location.search), q = qs.get('tour'), qt = qs.get('touch');
  const tour = q === '1';
  const touch = !tour && q !== '0' && (qt === '1' || (qt !== '0' && touchOnly));
  return { webgl2, touchOnly, small, lowEnd: !!lowEnd, tour, touch };
})();

const card = () => document.querySelector('#overlay .card');
// the credits line (PLATEAU, OpenStreetMap, the MIT original): on the start card, and small on the pause menu
export function attributionLine(className = 'ss-attr') {
  const p = document.createElement('p');
  p.className = className;
  return tx(p, ATTRIBUTION);
}
const attribution = () => attributionLine();
if (!device.webgl2) {
  const c = card();
  c.replaceChildren();
  const h = document.createElement('h1');
  tx(h, () => t('webgl.title'));
  const p = document.createElement('p');
  tx(p, () => t('webgl.text'));
  c.append(h, p, attribution());
}

// ---------------------------------------------------------------- profile
const KEY = 'tokyo-roam.profile';
export function profile() {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* private window */ }
  if (typeof p.name !== 'string' || !p.name) p.name = `${t('nick.default')}${Math.floor(1000 + Math.random() * 9000)}`;
  if (!Number.isInteger(p.colour) || p.colour < 0 || p.colour >= COLOURS.length) p.colour = Math.floor(Math.random() * COLOURS.length);
  saveProfile(p); // (a made-up default must stay the same from now on)
  return p;
}
export function saveProfile(p) {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* private window */ }
}
// the same rule the server applies (it is only a convenience here: the server checks again)
export const tidyName = (s) => [...String(s).normalize('NFKC').replace(/[^\p{L}\p{N} _\-.·・ー]/gu, '').replace(/\s+/g, ' ').trim()].slice(0, NAME_MAX).join('');

// the small links beside the nickname: 设置 · 反馈 · 登录 (each shown when it can do something)
const linkRows = new Set();
function drawLinks() {
  for (const r of linkRows) {
    r.querySelector('.ss-fb').hidden = !feedbackAvailable();
    r.querySelector('.ss-in').hidden = !(online.requireAuth && online.signin && !online.signedIn);
  }
}
function linkButton(cls, key, fn) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `ss-gear ${cls}`;
  tx(b, () => t(key));
  b.addEventListener('click', fn);
  return b;
}
// the mount chosen in the settings (read straight from storage: settings.js imports this module)
function savedRide() {
  // (as settings.js reads it: the mecha unless the player picked the sword themselves)
  try { const g = JSON.parse(localStorage.getItem('tokyo-roam.settings') || 'null')?.game; return g?.rideChosen && g.ride === 'sword' ? 'sword' : 'mecha'; } catch { return 'mecha'; }
}
// a change to the nickname, colour or avatar applies at once: multiplayer.js re-introduces us to the room
const announce = () => window.dispatchEvent(new Event('tokyo:profile'));

function profileRow() {
  const p = profile();
  const row = document.createElement('div');
  row.className = 'ss-profile';
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = NAME_MAX * 2;
  input.value = p.name;
  tx(input, () => t('start.nick'), 'placeholder');
  tx(input, () => t('start.nick'), 'aria-label');
  input.spellcheck = false;
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) input.blur();
  });
  input.addEventListener('blur', () => { input.value = tidyName(input.value) || profile().name; });
  input.addEventListener('input', () => {
    const name = tidyName(input.value);
    if (name && !online.signedIn) saveProfile({ ...profile(), name }); // (a signed-in name is the account's: on change, below)
  });
  // done typing: the same path as Settings → 账号 (auth.js: the account's name when signed in, then the room)
  input.addEventListener('change', () => {
    const name = tidyName(input.value);
    if (name) window.dispatchEvent(new CustomEvent('tokyo:nick', { detail: name }));
  });
  window.addEventListener('tokyo:profile', () => { if (document.activeElement !== input) input.value = profile().name; });
  const label = document.createElement('span');
  tx(label, () => t({ offline: 'start.nick.offline', solo: 'start.nick.solo', online: online.signedIn ? 'start.nick.account' : 'start.nick' }[onlineMode()]));
  const dots = document.createElement('span');
  dots.className = 'ss-dots';
  const dotsLabel = document.createElement('span');
  dotsLabel.style.cssText = 'opacity:.75;font-size:12px;margin-right:6px;align-self:center';
  tx(dotsLabel, () => t('start.colour.label'));
  dots.append(dotsLabel);
  COLOURS.forEach((c, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.style.background = c;
    tx(b, () => t('start.colour'), 'title');
    tx(b, () => t('start.colour') + ' ' + (i + 1), 'aria-label');
    b.setAttribute('aria-pressed', String(i === p.colour));
    b.addEventListener('click', () => {
      saveProfile({ ...profile(), colour: i });
      for (const o of dots.querySelectorAll('button')) o.setAttribute('aria-pressed', String(o === b));
      announce();
    });
    dots.append(b);
  });
  const links = document.createElement('span');
  links.className = 'ss-links';
  links.append(
    linkButton('', 'start.settings', () => window.dispatchEvent(new Event('tokyo:open-settings'))),
    linkButton('ss-fb', 'start.feedback', () => openFeedback()),
    linkButton('ss-in', 'start.signin', () => window.dispatchEvent(new CustomEvent('tokyo:open-settings', { detail: 'account' }))),
  );
  linkRows.add(links);
  const avatars = avatarPicker(p.avatar, (avatar) => { saveProfile({ ...profile(), avatar }); announce(); }, lang(), COLOURS[p.colour]);
  // the flying mount (kept in the settings: settings.js listens for tokyo:ride)
  const rideLabel = document.createElement('span');
  rideLabel.style.cssText = 'opacity:.75;font-size:12px;margin:0 4px 0 6px;align-self:center';
  tx(rideLabel, () => t('ride.label'));
  const rides = ridePicker(savedRide(), (ride) => window.dispatchEvent(new CustomEvent('tokyo:ride', { detail: ride })), (r) => t(`ride.${r}`));
  onLang(() => rides.relabel());
  const rideBox = document.createElement('span');
  rideBox.className = 'ss-ride';
  rideBox.style.cssText = 'display:inline-flex;align-items:center';
  rideBox.append(rideLabel, rides);
  const identity = document.createElement('label');
  identity.className = 'ss-name';
  identity.append(label, input);
  row.append(identity, dots, avatars, rideBox, links);
  drawLinks();
  // typing a name must not start the game (a click on the overlay does)
  for (const ev of ['click', 'mousedown', 'keydown']) row.addEventListener(ev, (e) => e.stopPropagation());
  return row;
}

// ---------------------------------------------------------------- district
const MB = (b) => (b / 1e6).toFixed(b < 1e7 ? 1 : 0);
const sizes = typeof __CITY_BYTES__ === 'undefined' ? {} : __CITY_BYTES__; // eslint-disable-line no-undef
const ROUGH_GZIP = { json: 0.3, 'far.json': 0.33, 'street.json': 0.38, 'lod2.bin': 0.31 }; // measured on the data, for the picker's estimate
function bytesFor(key, packed) {
  const s = sizes[key] || {};
  return Object.entries(s).reduce((sum, [k, v]) => sum + v * (packed || (k === 'lod2.bin' && import.meta.env.PROD) ? ROUGH_GZIP[k] || 1 : 1), 0) + (packed ? 16.4e6 : 18.4e6); // + code, car models, tree / sign / street atlases (measured on the build: the PNGs and GLBs hardly compress)
}

export function chooseArea() {
  const asked = new URLSearchParams(location.search).get('area');
  const known = DISTRICTS.find((d) => d.key === asked);
  const c = card();
  const setBackdrop = (key) => document.getElementById('overlay').style.setProperty('--district', `url("/districts/${key}.webp")`);
  if (known) {
    setBackdrop(known.key);
    loading.total = bytesFor(known.key, false);
    c.append(attribution());
    readyRow = profileRow();
    return Promise.resolve(known.key);
  }
  return new Promise((resolve) => {
    document.getElementById('overlay').classList.add('picking');
    const title = document.getElementById('overlay-title'), text = document.getElementById('overlay-text');
    const titleNow = () => (document.getElementById('overlay').classList.contains('picking') ? t('app.title') : title.textContent);
    const textNow = () => (document.getElementById('overlay').classList.contains('picking') ? t({ offline: 'start.pick.offline', solo: 'start.pick.solo', online: 'start.pick.online' }[onlineMode()]) : text.textContent);
    tx(title, titleNow);
    tx(text, textNow);
    const grid = document.createElement('div');
    grid.className = 'ss-grid';
    for (const d of DISTRICTS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ss-area';
      b.style.setProperty('--district', `url("/districts/${d.key}.webp")`);
      const name = document.createElement('b'), sub = document.createElement('span'), size = document.createElement('small');
      tx(name, () => t(`d.${d.key}`));
      tx(sub, () => t(`d.${d.key}.sub`));
      tx(size, () => (sizes[d.key] ? t('start.size', { mb: MB(bytesFor(d.key, true)) }) : ''));
      b.append(name, sub, size);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const url = new URL(location.href);
        url.searchParams.set('area', d.key);
        history.replaceState(null, '', url);
        setBackdrop(d.key);
        grid.remove();
        row.remove();
        if (warn) warn.remove();
        document.getElementById('overlay').classList.remove('picking');
        loading.total = bytesFor(d.key, false);
        readyRow = profileRow();
        resolve(d.key);
      });
      grid.append(b);
    }
    const row = profileRow();
    let warn = null;
    // phones and tablets: say plainly how they play (touch flight, Auto tour)
    if (device.tour || device.touch || device.small) {
      warn = document.createElement('p');
      warn.className = 'ss-warn';
      tx(warn, () => t(device.touch ? 'start.touch' : device.tour ? 'start.tour' : 'start.warn'));
    }
    c.append(...(warn ? [warn] : []), grid, row, attribution()); // (the phone's note first: it says what the phone gets)
  });
}

// The nickname row, again on the "click to start" card (call when the city is ready).
let readyRow = null;
export function showReady() {
  bar.remove();
  if (readyRow && !readyRow.isConnected) card().insertBefore(readyRow, card().querySelector('.ss-attr'));
}

// ---------------------------------------------------------------- loading bar
const loading = { total: 0, got: 0 };
const bar = document.createElement('div');
bar.className = 'ss-bar';
bar.append(document.createElement('i'), document.createElement('span'));
function drawBar() {
  if (!bar.isConnected) {
    const t = document.getElementById('overlay-text');
    t.after(bar);
  }
  const f = loading.total ? Math.min(1, loading.got / loading.total) : 0;
  bar.firstChild.style.width = `${(f * 100).toFixed(1)}%`;
  bar.lastChild.textContent = loading.total ? `${MB(loading.got)} / ${MB(loading.total)} MB` : `${MB(loading.got)} MB`;
}
// Like fetch(), but counts the bytes as they arrive (after the host's compression is undone, which is
// why the total comes from the build rather than the response).
export async function trackedFetch(url, init) {
  const res = await fetch(url, init);
  if (!res.ok || !res.body) return res;
  const reader = res.body.getReader(), parts = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loading.got += value.byteLength;
    drawBar();
  }
  return new Response(new Blob(parts), { status: res.status, headers: res.headers });
}
// A binary data file as an ArrayBuffer, or null. The production build stores these gzipped under the same
// name (hosts do not compress application/octet-stream), so a gzip header means: unpack it here.
export async function fetchBinary(url) {
  try {
    const res = await trackedFetch(url);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer(), head = new Uint8Array(buf, 0, 2);
    if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;
    return await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- language switch
// A small segmented control: 中文 · 日本語 · English. One click switches everything at once (no reload).
export function langSwitch(className = '') {
  const box = document.createElement('div');
  box.className = `lang-switch ${className}`;
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Language / 语言 / 言語');
  const draw = () => {
    for (const b of box.children) b.classList.toggle('on', b.dataset.lang === lang());
  };
  for (const l of LANGS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.lang = l;
    b.lang = l === 'zh' ? 'zh-CN' : l;
    b.textContent = LANG_NAMES[l];
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      requestLang(l);
    });
    box.append(b);
  }
  for (const ev of ['mousedown', 'mouseup']) box.addEventListener(ev, (e) => e.stopPropagation());
  draw();
  onLang(draw);
  return box;
}
// on the start, loading, ready and pause cards: top right of the overlay
document.getElementById('overlay')?.append(langSwitch('ss-lang'));
