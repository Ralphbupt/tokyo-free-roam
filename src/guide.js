// The first-visit guide: a small card at the top of the screen, once, after the player first starts. Five
// steps one at a time: move and look, V to land / take off, F to search, T for the rail map, Esc for the menu.
// A step moves on when the player does it (or did it already), or after a few seconds. Skip: the button, or
// Backspace (no key can be bound to Backspace, settings.js). Done or skipped, it never comes back.
// Keyboard and mouse only: nothing on phones, tablets or in Tour mode (they have their own hints).
//
//   createGuide({ player, nav, paused })   (main.js, once the city is ready; returns null when not shown)
//   ?guide=1 shows it again whatever was stored (testing), ?guide=0 never
import './guide.css';
import { t, onLang } from './i18n.js';
import { settings, settingsOpen, keyName } from './settings.js';
import { device } from './start-screen.js';

const KEY = 'tokyo-roam.guide'; // '1' once done or skipped (its own key, so the settings' version is untouched)
// id: what the player did that counts (see watch()); keys: the canonical codes shown, as the player bound
// them; time: seconds before it moves on by itself
const STEPS = [
  { id: 'move', text: 'guide.move', keys: ['KeyW', 'KeyA', 'KeyS', 'KeyD'], time: 4 },
  { id: 'fly', text: 'guide.fly', keys: ['KeyV'], time: 4 },
  { id: 'search', text: 'guide.search', keys: ['KeyF'], time: 3 },
  { id: 'map', text: 'guide.map', keys: ['KeyT'], time: 3 },
  { id: 'menu', text: 'guide.menu', keys: ['Escape', 'Slash'], time: 3.5 },
];

const stored = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
const store = () => { try { localStorage.setItem(KEY, '1'); } catch { /* private window */ } };
const keyLabel = (code) => (code === 'Escape' ? 'Esc' : keyName((settings().controls.bind[code] || [code])[0] || code));
const kbd = (text) => Object.assign(document.createElement('kbd'), { textContent: text });

export function createGuide({ player, nav, paused }) {
  const q = new URLSearchParams(location.search).get('guide');
  if (q === '0' || device.tour || device.touchOnly || device.touch || (stored() && q !== '1')) return null;

  const card = document.createElement('div');
  card.id = 'guide';
  card.className = 'panel gone';
  card.setAttribute('role', 'status');
  card.setAttribute('aria-live', 'polite');
  const dots = document.createElement('span');
  dots.className = 'g-dots';
  for (let i = 0; i < STEPS.length; i++) dots.append(document.createElement('i'));
  const text = document.createElement('span');
  text.className = 'g-text';
  const skip = document.createElement('button');
  skip.type = 'button';
  skip.className = 'g-skip';
  card.append(dots, text, skip);
  for (const ev of ['click', 'mousedown', 'mouseup', 'pointerdown']) card.addEventListener(ev, (e) => e.stopPropagation()); // (a click here must not start or look)
  skip.addEventListener('click', () => finish());
  document.getElementById('hud').append(card);

  let step = -1, elapsed = 0, okUntil = 0, started = false, over = false;
  const seen = {}, from = { x: 0, z: 0, yaw: 0, pitch: 0, mode: '' };

  function draw() {
    if (step < 0 || over) return;
    const s = STEPS[step];
    // the string's {0} {1} … are the keys, drawn as keys
    const parts = t(s.text).split(/\{(\d)\}/);
    text.replaceChildren(...parts.map((p, i) => (i % 2 ? kbd(keyLabel(s.keys[Number(p)])) : p)));
    skip.replaceChildren(t('guide.skip'), ' ', kbd('Backspace'));
    dots.querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i <= step));
  }
  function next() {
    do step++; while (step < STEPS.length && seen[STEPS[step].id]); // (already done: no need to say it)
    if (step >= STEPS.length) return finish();
    elapsed = 0;
    card.classList.remove('ok');
    text.classList.remove('in');
    void text.offsetWidth; // (restart the fade-in)
    text.classList.add('in');
    draw();
  }
  function finish() {
    if (over) return;
    over = true;
    store();
    clearInterval(timer);
    card.classList.add('gone');
    setTimeout(() => card.remove(), 400);
  }
  // what the player has done so far (each step counts once, even before it is shown)
  function watch() {
    const p = player.pos, turn = Math.abs(Math.atan2(Math.sin(player.yaw - from.yaw), Math.cos(player.yaw - from.yaw)));
    if (Math.hypot(p.x - from.x, p.z - from.z) > 4) seen.moved = true;
    if (turn > 0.35 || Math.abs(player.pitch - from.pitch) > 0.25) seen.looked = true;
    if (seen.moved && seen.looked) seen.move = true;
    if (player.mode !== from.mode) seen.fly = true;
    if (nav.searching) seen.search = true;
    if (nav.mapOpen) seen.map = true;
    if (paused()) seen.menu = true;
  }
  const DT = 0.2;
  const timer = setInterval(() => {
    if (over) return;
    if (!started) {
      if (!player.active) return; // (from the first start, not on the title card)
      started = true;
      Object.assign(from, { x: player.pos.x, z: player.pos.z, yaw: player.yaw, pitch: player.pitch, mode: player.mode });
      next();
    }
    watch();
    const busy = !player.active || nav.searching || nav.mapOpen || settingsOpen() || document.hidden || document.body.classList.contains('no-hud');
    const now = performance.now();
    if (okUntil) {
      if (now < okUntil) return;
      okUntil = 0;
      next();
      if (over) return;
    }
    if (seen[STEPS[step].id]) {
      // done: a moment's tick on the card when it can be seen, else straight on
      if (busy) next();
      else { card.classList.remove('gone'); card.classList.add('ok'); okUntil = now + 700; }
      return;
    }
    card.classList.toggle('gone', busy);
    if (busy) return; // (the time only runs while the card can be read)
    elapsed += DT;
    if (elapsed > STEPS[step].time) next();
  }, DT * 1000);
  // Backspace skips (only while playing, and never while typing)
  window.addEventListener('keydown', (e) => {
    if (over || e.code !== 'Backspace' || !started || !player.active || nav.searching || settingsOpen()) return;
    if (e.target?.closest?.('input, textarea, select, [contenteditable]')) return;
    e.preventDefault();
    finish();
  });
  onLang(draw);
  return { finish, get step() { return over ? -1 : step; } };
}
