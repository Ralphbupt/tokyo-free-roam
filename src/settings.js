// Settings: one versioned object kept in localStorage (and on the server for signed-in players), a key
// binding layer, the full-screen settings menu, and the key list in the HUD drawn from the same bindings.
//
//   settings()            the current settings (read-only object)
//   onSettings(fn)        fn(settings) now and after every change
//   remapKey(event)       a keyboard event seen through the player's bindings: { code, release, ... } or
//                         null when the key is unbound. The game reads the *canonical* codes (KeyW, Space…)
//                         that player.js / drive.js / main.js already test, so nothing there changes.
//   openSettings(tab)     the menu;  pauseMenu(handlers) the buttons on the pause card
//   applyEngine(handles)  wires the graphics / audio / view options to the running game (see main.js)
//   skipFrame(away, t)    true when the frame-rate cap says: not yet. away: nobody is watching the city (a
//                         menu or the map over it); then, and while the window is in the background, a
//                         few frames a second are drawn. t: the frame's time (requestAnimationFrame's
//                         timestamp; pace.js keeps the schedule). idling(): whether the last frame was such a one
//   fpsCapNow()           the frame-rate cap in force (power saving holds it to 30)
//   lookScale()           { x, y } for mouse look (sensitivity, invert Y)
//   speedText(mps)        "42 km/h" or "26 mph"
//
// Gamepads: the binding table is generic (action -> codes). A driving module that reads a pad can map
// its buttons to the same canonical codes (e.g. settings().pad, when added) without touching this file.

import './settings.css';
import { COLOURS, NAME_MAX } from './net-protocol.js';
import { profile, saveProfile, tidyName, device } from './start-screen.js';
import { openFeedback, feedbackOpen, feedbackAvailable } from './feedback.js';
import { gpuClass } from './perf.js';
import { pacer } from './pace.js';
import { avatarPicker, AVATAR_STRINGS } from './avatars.js';
import { ridePicker } from './mecha.js';
import { lang as i18nLang, setLang, setLangHandler, urlLang, onLang, t as T } from './i18n.js';

const VERSION = 7; // 2: separate horizontal / vertical sensitivity, camera options (look.js); 3: the language is chosen from the browser; 4: 60 frames a second unless asked otherwise; 5: building and place names start hidden; 6: flying follows where you look; 7: Apple chips and laptop graphics start at 中
const KEY = 'tokyo-roam.settings';

// ---------------------------------------------------------------- strings
const STRINGS = {
  zh: {
    title: '设置', controls: '控制', graphics: '画面', audio: '声音', game: '游戏', account: '账号', language: '语言',
    close: '关闭', resetTab: '恢复本页默认', primary: '主键', secondary: '备用键', press: '请按一个键…（Esc 取消，Backspace 清除）',
    moved: '已从「{0}」移除', resume: '继续', settings: '设置', district: '切换区域', signIn: '登录', signOut: '退出登录',
    gMove: '移动（所有模式）', gFly: '飞行', gWalk: '步行 · 驾驶', gUi: '界面 · 联机', gLook: '键盘看（方向键控制视角）',
    presets: '键位方案', pWasd: 'WASD', pArrows: '方向键', pLeft: '左手鼠标（IJKL）', resetRow: '恢复', unbound: '未绑定',
  },
  ja: {
    title: '設定', controls: '操作', graphics: 'グラフィック', audio: 'サウンド', game: 'ゲーム', account: 'アカウント', language: '言語',
    close: '閉じる', resetTab: 'このページを初期化', primary: 'メイン', secondary: 'サブ', press: 'キーを押してください…（Esc で取消、Backspace で解除）',
    moved: '「{0}」から外しました', resume: '再開', settings: '設定', district: 'エリア変更', signIn: 'ログイン', signOut: 'ログアウト',
    gMove: '移動（全モード）', gFly: '飛行', gWalk: '徒歩・運転', gUi: 'UI・オンライン', gLook: 'キーボード視点',
    presets: 'キー配置', pWasd: 'WASD', pArrows: '矢印キー', pLeft: '左手マウス（IJKL）', resetRow: '戻す', unbound: '未設定',
  },
  en: {
    title: 'Settings', controls: 'Controls', graphics: 'Graphics', audio: 'Audio', game: 'Gameplay', account: 'Account', language: 'Language',
    close: 'Close', resetTab: 'Reset this tab', primary: 'Primary', secondary: 'Secondary', press: 'Press a key… (Esc cancels, Backspace clears)',
    moved: 'Removed from “{0}”', resume: 'Resume', settings: 'Settings', district: 'Change district', signIn: 'Sign in', signOut: 'Sign out',
    gMove: 'Movement (all modes)', gFly: 'Flying', gWalk: 'Walking · Driving', gUi: 'Interface · Online', gLook: 'Keyboard look',
    presets: 'Layout', pWasd: 'WASD', pArrows: 'Arrow keys', pLeft: 'Left-handed mouse (IJKL)', resetRow: 'Reset', unbound: 'Unbound',
  },
};
export const t = (k, ...a) => (STRINGS[current.lang]?.[k] ?? STRINGS.zh[k] ?? k).replace(/\{(\d)\}/g, (_, i) => a[i]);

// ---------------------------------------------------------------- actions (rows of the key table)
// canonical: the code the game tests; label: [zh, ja, en]; def: default [primary, secondary]; short: in
// the HUD's short key list
// Driving is switched off for now (it has problems to sort out first): walking and flying only. ?drive
// turns it back on for testing. Tour mode on phones still rides its self-driving car.
export const DRIVING = new URLSearchParams(globalThis.location?.search || '').has('drive');
const ACTIONS = [
  { g: 'gMove', code: 'KeyW', def: ['KeyW', 'ArrowUp'], label: ['前进 · 油门', '前進・アクセル', 'Forward · Throttle'], short: 1 },
  { g: 'gMove', code: 'KeyS', def: ['KeyS', 'ArrowDown'], label: ['后退 · 刹车倒车', '後退・ブレーキ', 'Back · Brake/reverse'], short: 1 },
  { g: 'gMove', code: 'KeyA', def: ['KeyA', 'ArrowLeft'], label: ['向左 · 左转', '左・左折', 'Left · Steer left'], short: 1 },
  { g: 'gMove', code: 'KeyD', def: ['KeyD', 'ArrowRight'], label: ['向右 · 右转', '右・右折', 'Right · Steer right'], short: 1 },
  { g: 'gMove', code: 'ShiftLeft', def: ['ShiftLeft', 'ShiftRight'], label: ['加速 · 奔跑 · 开车时加力', 'ブースト・ダッシュ', 'Boost · Run · Overdrive'] },
  { g: 'gMove', code: 'Space', def: ['Space', ''], label: ['上升 · 步行时跳 · 开车时手刹', '上昇・ジャンプ・サイドブレーキ', 'Up · Jump · Handbrake'] },
  { g: 'gFly', code: 'KeyQ', def: ['KeyQ', ''], label: ['下降 · 开车时按住向后看', '下降・後方確認（運転中）', 'Down · Hold to look behind (driving)'] },
  { g: 'gFly', code: 'KeyV', def: ['KeyV', ''], label: ['飞行 / 落地步行', '飛行／徒歩', 'Fly / Walk'] },
  { g: 'gFly', code: 'KeyG', def: ['KeyG', ''], short: true, label: ['看机甲', 'メカを見る', 'Inspect mecha'] },
  { g: 'gFly', code: 'KeyX', def: ['KeyX', ''], label: ['飞行时第三人称（剑或机甲）', '飛行時の三人称（剣またはメカ）', 'Chase view while flying (sword or mecha)'] },
  { g: 'gWalk', code: 'KeyE', def: ['KeyE', ''], label: ['上车 / 下车 · 飞行时上升', '乗車・降車・上昇', 'Enter / exit car · Up (flying)'], short: 1 },
  { g: 'gWalk', code: 'KeyC', def: ['KeyC', ''], label: ['视角：步行切人称 · 开车切追车/车头/保险杠/环绕 · 飞行时下降', '視点切替・下降（飛行）', 'View: walking 1st/3rd person · driving chase/hood/bumper/orbit · Down (flying)'] },
  { g: 'gWalk', code: 'KeyN', def: ['KeyN', ''], label: ['叫一辆车，直接开', '車を呼ぶ', 'Call a car'], short: 1 },
  { g: 'gWalk', code: 'KeyR', def: ['KeyR', ''], label: ['开车时回到路上', '道路に戻る（運転中）', 'Back on the road (driving)'] },
  { g: 'gWalk', code: 'KeyY', def: ['KeyY', ''], label: ['鸣笛（开车时）', 'クラクション', 'Horn (driving)'] },
  { g: 'gUi', code: 'KeyF', def: ['KeyF', ''], label: ['搜索地点并导航', '場所を検索', 'Search & navigate'], short: 1 },
  { g: 'gUi', code: 'KeyT', def: ['KeyT', ''], label: ['地图（铁路和地铁线路）', '地図（鉄道・地下鉄の路線）', 'Map (rail and subway lines)'], short: 1 },
  { g: 'gUi', code: 'KeyM', def: ['KeyM', ''], label: ['静音', 'ミュート', 'Mute'] },
  { g: 'gUi', code: 'KeyH', def: ['KeyH', ''], label: ['隐藏界面', 'UI を隠す', 'Hide HUD'] },
  { g: 'gUi', code: 'KeyB', def: ['KeyB', ''], label: ['镜头设计', 'カメラ設計', 'Shot designer'] },
  { g: 'gUi', code: 'Enter', def: ['Enter', ''], label: ['标题画面：直接上车开', 'タイトル画面：すぐ運転', 'Title card: start in a car'] },
  { g: 'gUi', code: 'Tab', def: ['Tab', ''], label: ['在线玩家列表', 'プレイヤー一覧', 'Player list'] },
  { g: 'gUi', code: 'Digit1', def: ['Digit1', ''], label: ['表情 ♪', 'エモート ♪', 'Emote ♪'] },
  { g: 'gUi', code: 'Digit2', def: ['Digit2', ''], label: ['表情 ！', 'エモート ！', 'Emote !'] },
  { g: 'gUi', code: 'Digit3', def: ['Digit3', ''], label: ['表情 ？', 'エモート ？', 'Emote ?'] },
  { g: 'gUi', code: 'Digit4', def: ['Digit4', ''], label: ['表情 ♥', 'エモート ♥', 'Emote ♥'] },
  { g: 'gUi', code: 'Slash', def: ['Slash', ''], label: ['显示全部按键', 'キー一覧', 'All keys'] },
  // keyboard look (for trackpads): unbound unless 方向键控制视角 is on, which gives them the arrow keys
  { g: 'gLook', code: 'LookLeft', def: ['', ''], lookDef: ['ArrowLeft', ''], label: ['视角向左', '視点 左', 'Look left'] },
  { g: 'gLook', code: 'LookRight', def: ['', ''], lookDef: ['ArrowRight', ''], label: ['视角向右', '視点 右', 'Look right'] },
  { g: 'gLook', code: 'LookUp', def: ['', ''], lookDef: ['ArrowUp', ''], label: ['视角向上', '視点 上', 'Look up'] },
  { g: 'gLook', code: 'LookDown', def: ['', ''], lookDef: ['ArrowDown', ''], label: ['视角向下', '視点 下', 'Look down'] },
];
if (!DRIVING) {
  // no car keys anywhere (the key list, the settings page), and labels without their driving half
  for (const code of ['KeyN', 'KeyR']) ACTIONS.splice(ACTIONS.findIndex((a) => a.code === code), 1);
  const relabel = {
    KeyW: ['前进', '前進', 'Forward'], KeyS: ['后退', '後退', 'Back'], KeyA: ['向左', '左', 'Left'], KeyD: ['向右', '右', 'Right'],
    ShiftLeft: ['加速 · 奔跑', 'ブースト・ダッシュ', 'Boost · Run'], Space: ['上升 · 步行时跳', '上昇・ジャンプ', 'Up · Jump'],
    KeyE: ['飞行时上升', '上昇（飛行中）', 'Up (flying)'], KeyC: ['步行时切换第一 / 第三人称 · 飞行时下降', '視点切替（徒歩）・下降（飛行）', 'Walking: 1st / 3rd person · Down (flying)'],
  };
  for (const a of ACTIONS) {
    if (relabel[a.code]) a.label = relabel[a.code];
    if (a.code === 'KeyE') delete a.short;
    if (a.code === 'KeyV') a.short = 1;
  }
}
const ARROWS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
// a row's default keys: with keyboard look on, the arrows leave the movement rows for the look rows
function defOf(a) {
  if (!current.controls.arrowLook) return a.def;
  return a.lookDef || a.def.map((k) => (ARROWS.has(k) ? '' : k));
}
const PRESETS = {
  wasd: {},
  arrows: { KeyW: ['ArrowUp', 'KeyW'], KeyS: ['ArrowDown', 'KeyS'], KeyA: ['ArrowLeft', 'KeyA'], KeyD: ['ArrowRight', 'KeyD'], Space: ['ControlRight', 'Space'], KeyQ: ['PageDown', 'KeyQ'], KeyE: ['PageUp', 'KeyE'] },
  left: { KeyW: ['KeyI', ''], KeyS: ['KeyK', ''], KeyA: ['KeyJ', ''], KeyD: ['KeyL', ''], KeyQ: ['KeyU', ''], KeyE: ['KeyO', ''], KeyC: ['Comma', ''], ShiftLeft: ['ShiftRight', ''], KeyK: ['Semicolon', ''], KeyR: ['KeyP', ''], KeyY: ['Period', ''] },
};
const FIXED = new Set(['Escape', 'MetaLeft', 'MetaRight']); // never bindable

// ---------------------------------------------------------------- the settings object
// shadows, wires: sun shadows, overhead wires; farRange: how far out the far city's buildings go (m, 0 all);
// maxPixels: the most real pixels the canvas has; minPixels: the fewest the scene is drawn with (main.js)
const GRAPHICS = {
  perf: { scale: 0.6, samples: 0, dynamic: true, bloom: 0, far: true, traffic: 0.4, shadows: false, wires: false, farRange: 3000, maxPixels: 2.1e6, minPixels: 0.45e6 },
  low: { scale: 0.6, samples: 0, dynamic: true, bloom: 0.5, far: false, traffic: 0.5, shadows: true, wires: true, farRange: 0, maxPixels: 3.7e6, minPixels: 0.5e6 },
  medium: { scale: 0.8, samples: 2, dynamic: true, bloom: 1, far: true, traffic: 0.8, shadows: true, wires: true, farRange: 0, maxPixels: 3.7e6, minPixels: 0.7e6 },
  high: { scale: 1, samples: 4, dynamic: true, bloom: 1, far: true, traffic: 1, shadows: true, wires: true, farRange: 0, maxPixels: 5.2e6, minPixels: 0.9e6 },
  ultra: { scale: 1, samples: 4, dynamic: false, bloom: 1, far: true, traffic: 1.3, shadows: true, wires: true, farRange: 0, maxPixels: 8.3e6, minPixels: 0.9e6 },
};
// the first preset: by the device, and the graphics card's kind (perf.js): integrated cards, every Apple
// chip and laptop graphics start at medium (高 kept a laptop's fans going); desktop cards at high
// (phones and tablets, in Tour mode, start in Performance: the player's own choice, once made, is kept)
const autoPreset = () => (device.touchOnly ? 'perf' : device.lowEnd ? (device.small ? 'low' : 'medium') : { integrated: 'medium', apple: 'medium', laptop: 'medium', software: 'perf' }[gpuClass()] || 'high');
// a preset chosen for the player (main.js steps it down once on a first visit if even the lowest picture is slow)
export function setPreset(p) {
  if (!GRAPHICS[p]) return;
  current.graphics = { ...current.graphics, preset: p, ...GRAPHICS[p] };
  changed();
}
function defaults() {
  const preset = autoPreset();
  return {
    v: VERSION,
    lang: i18nLang(), // (src/i18n.js: ?lang=, the saved choice, else the browser's languages)
    controls: {
      bind: {}, sensX: 1, sensY: 1, driveSens: 1, invertY: false, smooth: 0, fovScale: true, trackpadBoost: 1.6,
      arrowLook: false, boostToggle: false, padSens: 1, padDead: 0.15, autoCentre: true, centreDelay: 2, flyPitchMove: true,
    },
    // presetChosen: the player picked the preset or changed one of its options (not Auto-detect); powerSave:
    // at most 30 frames a second and the render scale a step lower (apply, skipFrame below)
    graphics: { preset, ...GRAPHICS[preset], fov: 70, fpsCap: 60, showFps: true, presetChosen: false, powerSave: false },
    audio: { master: 1, muteUnfocused: true },
    game: { ride: 'mecha', rideChosen: false, units: 'kmh', sharedTime: true, names: true, labels: false, transit: 'map', festival: true, nameReach: 600, hud: true, shake: 1, timeMode: 'real', timeSpeed: 1, weather: 'real', clock: true }, // ride: the flying mount, 'sword' | 'mecha' (mecha.js), the mecha unless the player picked one (rideChosen); shake: camera shake on impacts, 0..1; timeMode…clock: the sky (sky.js, via main.js)
  };
}
// stored settings over the defaults, one level deep, so options added later get their default values
function merge(base, saved) {
  if (!saved || typeof saved !== 'object') return base;
  const out = { ...base };
  for (const k of Object.keys(base)) {
    if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) out[k] = { ...base[k], ...(saved[k] && typeof saved[k] === 'object' ? saved[k] : {}) };
    else if (saved[k] !== undefined && typeof saved[k] === typeof base[k]) out[k] = saved[k];
  }
  // version 1 had one sensitivity for both axes
  if ((saved.v || 1) < 2 && saved.controls && typeof saved.controls.sens === 'number') out.controls.sensX = out.controls.sensY = saved.controls.sens;
  delete out.controls.sens;
  // before version 3 the language was always the default 中文: choose it again from the browser
  if ((saved.v || 1) < 3) out.lang = base.lang;
  // before version 4 the frame rate had no cap (120 a second on a fast screen, fans at full): 60 unless one was chosen
  if ((saved.v || 1) < 4 && !out.graphics.fpsCap) out.graphics.fpsCap = 60;
  // before version 5 the names over buildings and places were on from the start: off until asked for
  if ((saved.v || 1) < 5) out.game.labels = false;
  // before version 6 W flew level whatever the view: now it flies where you look (look down and press W to descend)
  if ((saved.v || 1) < 6) out.controls.flyPitchMove = true;
  // before version 7 Apple M Pro/Max chips and laptop graphics started at 高 (fans at full on a MacBook):
  // still on that first 高, they move to the device's start now. (Version 6 did not record whether the
  // player had picked 高 themselves; presetChosen does from now on.)
  if ((saved.v || 1) < 7 && out.graphics.preset === 'high' && base.graphics.preset !== 'high' && gpuClass.wasHigh) out.graphics = { ...out.graphics, preset: base.graphics.preset, ...GRAPHICS[base.graphics.preset] };
  // the mount is the player's own pick or the default: a save from before the mecha became the default (or
  // from before there was a choice) holds 'sword' without rideChosen, which nobody picked: the default
  if (!out.game.rideChosen) out.game.ride = base.game.ride;
  out.v = VERSION;
  return out;
}
let current = (() => {
  try { return merge(defaults(), JSON.parse(localStorage.getItem(KEY) || 'null')); } catch { return defaults(); }
})();
const listeners = [];
export const settings = () => current;
export function onSettings(fn) {
  listeners.push(fn);
  fn(current);
}
let syncTimer = 0;
export let syncSettings = null; // set by auth.js: uploads settings for signed-in players
function changed(fromServer = false) {
  try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* private window */ }
  rebuildKeymap();
  setLang(current.lang); // (every language button, and this menu, end up here)
  for (const fn of listeners) fn(current);
  if (!fromServer && syncSettings) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => syncSettings(current), 1500);
  }
}
export function setSync(fn) { syncSettings = fn; }
// change one setting from outside the menu (the big map's checkbox: nav.js), as the menu would
export function setSetting(path, value) { set(path, value); }
// the start card's mount buttons (start-screen.js cannot import this module: it is imported by it)
if (typeof window !== 'undefined') window.addEventListener('tokyo:ride', (e) => pickRide(e.detail));
// the player picks a mount (either picker): from then on it is theirs, whatever the default
function pickRide(r) {
  if (r !== 'sword' && r !== 'mecha') return;
  current.game = { ...current.game, ride: r, rideChosen: true };
  changed();
}
export function replaceSettings(saved) {
  current = merge(defaults(), saved);
  changed(true);
}
function set(path, value) {
  const [a, b] = path.split('.');
  if (b) current[a] = { ...current[a], [b]: value };
  else current[a] = value;
  if (a === 'graphics' && b !== 'preset' && b in GRAPHICS.high) current.graphics.preset = 'custom';
  if (a === 'graphics' && (b === 'preset' || b in GRAPHICS.high)) current.graphics.presetChosen = true;
  changed();
}

// ---------------------------------------------------------------- key bindings
const bindsOf = (code) => current.controls.bind[code] || defOf(ACTIONS.find((a) => a.code === code));
let phys = new Map(); // physical code -> canonical code (or null: unbound)
function rebuildKeymap() {
  phys = new Map();
  for (const a of ACTIONS) for (const k of bindsOf(a.code)) if (k) phys.set(k, a.code);
  // a canonical key the player moved elsewhere no longer does its old job
  for (const a of ACTIONS) if (!phys.has(a.code) && !a.code.startsWith('Look')) phys.set(a.code, null);
}
rebuildKeymap();
if (urlLang()) current.lang = urlLang(); // ?lang= wins for this visit
setLang(current.lang);
// the language buttons (start screen, pause card, HUD) store the choice here
// the key list follows the language at once, also before the game is running
onLang(() => renderHelp());
setTimeout(() => renderHelp()); // (after this module has finished loading)
setLangHandler((l) => {
  current = { ...current, lang: l };
  changed();
  if (menu && !menu.hidden) draw();
});
let boostOn = false;
export function remapKey(e, down = true) {
  if (FIXED.has(e.code)) return e;
  const code = phys.has(e.code) ? phys.get(e.code) : e.code;
  if (!code) return null;
  // sprint as a toggle: a press switches it, releases are ignored
  let release = false;
  if (code === 'ShiftLeft' && current.controls.boostToggle) {
    if (!down) return null;
    if (e.repeat) return null;
    boostOn = !boostOn;
    release = !boostOn;
  }
  return { code, release, repeat: e.repeat, key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, target: e.target, preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation() };
}
const KEY_NAMES = { Space: 'Space', ShiftLeft: 'Shift', ShiftRight: 'R-Shift', ControlLeft: 'Ctrl', ControlRight: 'R-Ctrl', AltLeft: 'Alt', AltRight: 'R-Alt', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Slash: '/', Comma: ',', Period: '.', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`', Minus: '-', Equal: '=', Enter: 'Enter', Tab: 'Tab', PageUp: 'PgUp', PageDown: 'PgDn' };
export const keyName = (code) => (code ? KEY_NAMES[code] || code.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num') : '—');
const labelOf = (a) => a.label[{ zh: 0, ja: 1, en: 2 }[current.lang] ?? 0];

// The HUD's key list (#help), from the bindings: the short list, and everything with "/".
export function renderHelp() {
  const help = document.getElementById('help');
  if (!help) return;
  const open = help.classList.contains('open');
  const kb = (code) => {
    const k = document.createElement('kbd');
    k.textContent = keyName(code);
    return k;
  };
  const items = [];
  const move = document.createElement('span');
  for (const c of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) move.append(kb(bindsOf(c)[0]));
  move.append(L(' 移动', ' 移動', ' Move'));
  items.push(move);
  const mouse = document.createElement('span');
  const m = document.createElement('kbd');
  m.textContent = T('help.mouse');
  const hint = document.createElement('span');
  hint.id = 'mouse-hint';
  hint.textContent = T('help.look');
  mouse.append(m, ' ', hint);
  items.push(mouse);
  for (const a of ACTIONS) {
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Slash'].includes(a.code) || !bindsOf(a.code)[0]) continue;
    const s = document.createElement('span');
    if (!a.short) s.className = 'more';
    s.append(kb(bindsOf(a.code)[0]), ` ${labelOf(a)}`);
    items.push(s);
  }
  const wheel = document.createElement('span');
  wheel.className = 'more';
  wheel.textContent = L('滚轮 / 两指滚动：拉近拉远镜头 · 飞行时调速度 · 右键拖动：转向 · 中键：向后看', 'ホイール / 2本指スクロール：カメラの寄り引き · 飛行速度 · 右ドラッグ：視点 · 中ボタン：後方確認', 'Wheel / two-finger scroll: camera zoom · flight speed · Right-drag: look · Middle button: look behind');
  items.push(wheel);
  const pad = document.createElement('span');
  pad.className = 'more';
  pad.textContent = L('手柄：右扳机油门 · 左扳机刹车 · 左摇杆转向 · A 手刹 · Y 视角 · X 回到路上', 'ゲームパッド：RT アクセル · LT ブレーキ · 左スティック ハンドル · A サイドブレーキ · Y 視点 · X 道路に戻る', 'Gamepad: RT throttle · LT brake · left stick steer · A handbrake · Y view · X back on the road');
  if (DRIVING) items.push(pad);
  const esc = document.createElement('span');
  esc.className = 'more';
  esc.append(kb('Escape'), L(' 菜单 · 释放鼠标', ' メニュー · マウス解放', ' Menu / release mouse'));
  items.push(esc);
  const toggle = document.createElement('span');
  toggle.className = 'toggle';
  const tl = document.createElement('span');
  tl.id = 'help-toggle';
  tl.textContent = T(open ? 'help.less' : 'help.all');
  toggle.append(kb(bindsOf('Slash')[0]), ' ', tl);
  items.push(toggle);
  help.replaceChildren(...items);
}

// ---------------------------------------------------------------- engine wiring
let engine = null;
export function applyEngine(handles) {
  engine = handles;
  onSettings(apply);
}
let mutedByBlur = false;
function apply(s) {
  if (!engine) return;
  const { quality, post, camera, traffic, audio, farCity, resize, scaleLights } = engine;
  const g = s.graphics;
  // the quality ladder main.js climbs down when frames are slow, rebuilt from the chosen limits
  if (quality) {
    // (power saving: the top a step lower, as 高 to 中)
    const top = g.powerSave ? Math.round(g.scale * 80) / 100 : g.scale, steps = [[g.samples, top]];
    if (g.dynamic) for (const f of [0.88, 0.78, 0.69, 0.61, 0.54, 0.48]) if (top * f >= 0.3) steps.push([Math.min(g.samples, 2), Math.round(top * f * 100) / 100]);
    quality.steps = steps;
    quality.step = Math.min(quality.step, steps.length - 1);
    quality.apply();
    resize?.();
  }
  if (post) post.bloom = g.bloom;
  if (camera && camera.fov !== g.fov) {
    camera.fov = g.fov;
    camera.updateProjectionMatrix();
    scaleLights?.();
  }
  if (traffic) traffic.density = g.traffic;
  if (farCity) for (const v of Object.values(farCity)) for (const m of Array.isArray(v) ? v : [v]) if (m && 'visible' in m) m.visible = g.far;
  if (audio) audio.setVolume(s.audio.master);
  document.body.classList.toggle('no-hud', !s.game.hud);
  const fpsRow = document.getElementById('s-fps')?.parentElement;
  if (fpsRow) fpsRow.style.display = g.showFps ? '' : 'none';
  renderHelp();
  if (audio && !engine.blurHooked) {
    engine.blurHooked = true;
    document.addEventListener('visibilitychange', () => {
      if (!current.audio.muteUnfocused) return;
      if (document.hidden && !audio.muted) { audio.setMuted(true); mutedByBlur = true; }
      else if (!document.hidden && mutedByBlur) { audio.setMuted(false); mutedByBlur = false; }
    });
  }
}
let idle = false, unfocused = false;
const due = pacer();
// (the window's own blur and focus, not document.hasFocus(): a page that never had the focus, as in the
// headless tools, is not in the background)
globalThis.addEventListener?.('blur', () => (unfocused = true));
globalThis.addEventListener?.('focus', () => (unfocused = false));
const IDLE_FPS = 10;
export const fpsCapNow = () => (current.graphics.powerSave ? Math.min(current.graphics.fpsCap || 30, 30) : current.graphics.fpsCap);
export const idling = () => idle;
export function skipFrame(away = false, t = performance.now()) {
  idle = !!(away || unfocused || document.hidden);
  const cap = idle ? IDLE_FPS : fpsCapNow();
  if (!cap) return false;
  return !due(t, 1000 / cap);
}
export const lookScale = () => ({ x: current.controls.sensX, y: current.controls.sensY * (current.controls.invertY ? -1 : 1) }); // (old callers; look.js reads the settings itself)
export const speedText = (mps) => (current.game.units === 'mph' ? `${(mps * 2.23694).toFixed(0)} mph` : `${(mps * 3.6).toFixed(0)} km/h`);

// ---------------------------------------------------------------- the menu
let menu = null, tab = 'controls', capture = null, account = null;
export function setAccountPage(fn) { account = fn; } // auth.js draws the account tab's sign-in part
const TABS = ['controls', 'graphics', 'audio', 'game', 'account', 'language'];

export function openSettings(which) {
  if (which) tab = which;
  if (!menu) build();
  menu.hidden = false;
  document.exitPointerLock?.();
  draw();
  menu.querySelector('.st-tabs button.on')?.focus();
}
export function closeSettings() {
  if (!menu || menu.hidden) return;
  capture = null;
  menu.hidden = true;
  menu.dispatchEvent(new Event('close'));
}
export const settingsOpen = () => !!menu && !menu.hidden;
window.addEventListener('tokyo:open-settings', (e) => openSettings(e.detail || undefined)); // (detail: a tab, e.g. 'account')
export function onSettingsClose(fn) {
  if (!menu) build();
  menu.addEventListener('close', fn);
}

function build() {
  menu = document.createElement('div');
  menu.id = 'settings';
  menu.hidden = true;
  menu.innerHTML = '<div class="st-box"><header><h2></h2><nav class="st-tabs" role="tablist"></nav></header><div class="st-body" role="tabpanel"></div><footer><p class="st-desc"></p><div class="st-actions"><button type="button" class="st-feedback"></button><button type="button" class="st-reset"></button><button type="button" class="st-close"></button></div></footer></div>';
  document.body.append(menu);
  for (const ev of ['click', 'mousedown', 'mouseup']) menu.addEventListener(ev, (e) => e.stopPropagation());
  menu.querySelector('.st-close').addEventListener('click', closeSettings);
  menu.querySelector('.st-feedback').addEventListener('click', () => openFeedback({ onClose: () => menu.querySelector('.st-feedback').focus() }));
  menu.querySelector('.st-reset').addEventListener('click', () => {
    const d = defaults();
    if (tab === 'controls') current.controls = d.controls;
    else if (tab === 'graphics') current.graphics = d.graphics;
    else if (tab === 'audio') current.audio = d.audio;
    else if (tab === 'game') current.game = { ...d.game, ride: current.game.ride, rideChosen: current.game.rideChosen }; // (the mount is on the account tab)
    else if (tab === 'language') current.lang = d.lang;
    changed();
    draw();
  });
  menu.addEventListener('focusin', (e) => {
    const row = e.target.closest('[data-desc]');
    menu.querySelector('.st-desc').textContent = row ? row.dataset.desc : '';
  });
  // the menu's own keys (capture phase: while it is open the game sees none)
  window.addEventListener('keydown', (e) => {
    if (!settingsOpen() || feedbackOpen()) return;
    e.stopImmediatePropagation();
    if (capture) {
      e.preventDefault();
      if (e.code === 'Escape') { capture = null; return draw(); }
      bindKey(capture.code, capture.slot, e.code === 'Backspace' || e.code === 'Delete' ? '' : e.code);
      capture = null;
      return draw();
    }
    if (e.code === 'Escape') { e.preventDefault(); return closeSettings(); }
    const focus = document.activeElement;
    if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
      if (focus?.type === 'range' || focus?.tagName === 'SELECT') return;
      e.preventDefault();
      const all = [...menu.querySelectorAll('.st-body button, .st-body input, .st-body select')].filter((el) => !el.disabled && el.offsetParent);
      const i = all.indexOf(focus);
      all[Math.max(0, Math.min(all.length - 1, i + (e.code === 'ArrowDown' ? 1 : -1)))]?.focus();
    } else if ((e.code === 'ArrowLeft' || e.code === 'ArrowRight') && focus?.closest('.st-tabs')) {
      e.preventDefault();
      tab = TABS[(TABS.indexOf(tab) + (e.code === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
      draw();
      menu.querySelector('.st-tabs button.on').focus();
    }
  }, true);
  window.addEventListener('keyup', (e) => { if (settingsOpen()) e.stopImmediatePropagation(); }, true);
}

function bindKey(code, slot, key) {
  if (FIXED.has(key)) return;
  const note = menu.querySelector('.st-desc');
  const bind = { ...current.controls.bind };
  // a key does one thing: take it off any other row (and say so)
  if (key)
    for (const a of ACTIONS) {
      const b = [...bindsOf(a.code)];
      const i = b.indexOf(key);
      if (i >= 0 && !(a.code === code && i === slot)) {
        b[i] = '';
        bind[a.code] = b;
        if (a.code !== code) setTimeout(() => (note.textContent = t('moved', labelOf(a))));
      }
    }
  const mine = [...(bind[code] || bindsOf(code))];
  mine[slot] = key;
  bind[code] = mine;
  current.controls = { ...current.controls, bind };
  changed();
}

function draw() {
  if (!menu) return;
  menu.querySelector('h2').textContent = t('title');
  menu.querySelector('.st-close').textContent = device.touchOnly ? t('close') : `${t('close')}  Esc`;
  menu.querySelector('.st-reset').textContent = t('resetTab');
  const fb = menu.querySelector('.st-feedback');
  fb.textContent = T('pause.feedback');
  fb.hidden = !feedbackAvailable();
  const nav = menu.querySelector('.st-tabs');
  nav.replaceChildren(...TABS.map((k) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.role = 'tab';
    b.setAttribute('aria-selected', String(k === tab));
    b.textContent = t(k);
    b.classList.toggle('on', k === tab);
    b.addEventListener('click', () => { tab = k; draw(); menu.querySelector('.st-tabs button.on').focus(); });
    return b;
  }));
  const body = menu.querySelector('.st-body');
  if (body.dataset.tab !== tab) body.scrollTop = 0;
  body.dataset.tab = tab;
  body.replaceChildren();
  ({ controls: drawControls, graphics: drawGraphics, audio: drawAudio, game: drawGame, account: drawAccount, language: drawLanguage })[tab](body);
}

// one option row: label, control, and a description shown in the footer when focused
function row(body, label, desc, control) {
  const r = document.createElement('div');
  r.className = 'st-row';
  r.dataset.desc = desc;
  const l = document.createElement('label');
  l.textContent = label;
  if (control.classList.contains('st-toggle')) l.htmlFor = control.id;
  r.append(l, control);
  body.append(r);
  return r;
}
function heading(body, text) {
  const h = document.createElement('h3');
  h.textContent = text;
  body.append(h);
}
function slider(path, min, max, step, fmt = (v) => v) {
  const [a, b] = path.split('.');
  const wrap = document.createElement('span');
  wrap.className = 'st-slider';
  const input = document.createElement('input');
  Object.assign(input, { type: 'range', min, max, step, value: current[a][b] });
  const out = document.createElement('output');
  out.textContent = fmt(current[a][b]);
  input.addEventListener('input', () => {
    out.textContent = fmt(Number(input.value));
    set(path, Number(input.value));
  });
  wrap.append(input, out);
  return wrap;
}
function toggle(path, after) {
  const [a, b] = path.split('.');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'st-toggle';
  input.id = 'toggle-' + path;
  input.checked = !!current[a][b];
  input.addEventListener('change', () => { set(path, input.checked); after?.(); });
  return input;
}
function choice(path, options, after) {
  const [a, b] = path.split('.');
  const sel = document.createElement('select');
  for (const [v, text] of options) {
    const o = document.createElement('option');
    o.value = String(v);
    o.textContent = text;
    sel.append(o);
  }
  sel.value = String(b ? current[a][b] : current[a]);
  sel.addEventListener('change', () => {
    const raw = sel.value, v = typeof (b ? current[a][b] : current[a]) === 'number' ? Number(raw) : raw;
    set(path, v);
    after?.();
  });
  return sel;
}
function L(zh, ja, en) {
  return ({ zh, ja, en })[current.lang] ?? zh;
}

function drawControls(body) {
  const presets = document.createElement('span');
  presets.className = 'st-buttons';
  for (const [k, label] of [['wasd', t('pWasd')], ['arrows', t('pArrows')], ['left', t('pLeft')]]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', () => {
      current.controls = { ...current.controls, bind: { ...PRESETS[k] }, arrowLook: k === 'arrows' ? false : current.controls.arrowLook };
      changed();
      draw();
    });
    presets.append(b);
  }
  row(body, t('presets'), L('一次换好整套键位；之后仍可逐个修改。', 'キー配置をまとめて変更します。', 'Swap the whole layout at once; edit single keys afterwards.'), presets);
  heading(body, L('视角', '視点', 'Camera'));
  const f2 = (v) => v.toFixed(2);
  row(body, L('水平灵敏度', '水平感度', 'Horizontal sensitivity'), L('左右转动视角的快慢（鼠标、方向键、手柄右摇杆）。', '左右の視点移動の速さ。', 'How fast the view turns left and right (mouse, arrow keys, right stick).'), slider('controls.sensX', 0.1, 4, 0.05, f2));
  row(body, L('垂直灵敏度', '垂直感度', 'Vertical sensitivity'), L('上下看的快慢。', '上下の視点移動の速さ。', 'How fast the view tilts up and down.'), slider('controls.sensY', 0.1, 4, 0.05, f2));
  row(body, L('反转 Y 轴', 'Y 軸反転', 'Invert Y'), L('鼠标向前推时向下看。', 'マウスを前に動かすと下を向きます。', 'Push the mouse forward to look down.'), toggle('controls.invertY'));
  row(body, L('镜头平滑', 'カメラスムージング', 'Camera smoothing'), L('0 = 原始输入，鼠标停视角就停（推荐）。调高会让视角跟得更柔和，但有一点延迟。', '0 で入力そのまま（推奨）。', '0 = raw input: the view stops when the mouse stops (recommended). Higher is softer, with a little lag.'), slider('controls.smooth', 0, 0.15, 0.01, (v) => (v ? `${Math.round(v * 1000)} ms` : L('关', 'オフ', 'Off'))));
  row(body, L('按视野缩放灵敏度', '視野角で感度を補正', 'Scale with field of view'), L('视野变窄（车速变化、拉近）时转得慢一些，画面里的移动速度保持一致。', '視野が狭いときはゆっくり回ります。', 'Narrower lenses turn slower, so the picture moves at the same pace.'), toggle('controls.fovScale'));
  row(body, L('触控板灵敏度倍数', 'トラックパッド倍率', 'Trackpad multiplier'), L('检测到触控板（两指滚动）后，鼠标灵敏度再乘这个数。', 'トラックパッド検出時の倍率。', 'When a trackpad is detected (two-finger scrolling), mouse sensitivity is multiplied by this.'), slider('controls.trackpadBoost', 1, 3, 0.1, (v) => `×${v.toFixed(1)}`));
  row(body, L('方向键控制视角', '矢印キーで視点操作', 'Arrow keys look'), L('给触控板用户：方向键用来转视角（不再是备用的移动键），WASD 移动。', '矢印キーで視点を回します。', 'For trackpad users: the arrow keys turn the view instead of moving; WASD moves.'), toggle('controls.arrowLook', () => {
    // the arrows leave any custom movement binding, so one key never does two things
    const bind = {};
    for (const [code, keys] of Object.entries(current.controls.bind)) bind[code] = current.controls.arrowLook && !code.startsWith('Look') ? keys.map((k) => (ARROWS.has(k) ? '' : k)) : keys;
    current.controls = { ...current.controls, bind };
    changed();
    draw();
  }));
  heading(body, L('驾驶镜头', '運転カメラ', 'Driving camera'));
  row(body, L('驾驶时视角灵敏度', '運転時の視点感度', 'Driving look sensitivity'), L('开车时鼠标转动追车镜头的快慢（乘在上面两项之上）。', '運転中の倍率。', 'How fast the mouse swings the chase camera (on top of the two above).'), slider('controls.driveSens', 0.2, 3, 0.05, f2));
  row(body, L('镜头自动回正', 'カメラ自動復帰', 'Camera auto-centre'), L('松开鼠标一会儿、车在走时，镜头自己转回车后（车越快回得越快）。', '一定時間でカメラが車の後ろに戻ります。', 'After you stop moving the mouse, with the car moving, the camera eases back behind it (faster at speed).'), toggle('controls.autoCentre'));
  row(body, L('回正前等待', '復帰までの待ち', 'Auto-centre delay'), '', slider('controls.centreDelay', 0.5, 5, 0.1, (v) => `${v.toFixed(1)} s`));
  heading(body, L('飞行', '飛行', 'Flying'));
  row(body, L('前进跟随视线俯仰', '視線の向きに前進', 'Fly where you look'), L('开（默认）：朝视线方向飞，朝下看按 W 就是下降。关：W 只在水平面前进，用 Space/E 上升、Q/C 下降。', 'オン（既定）：視線の方向へ飛びます。オフ：水平に前進し、上下は Space/E・Q/C。', 'On (default): W flies where you look, so look down to descend. Off: W stays level; Space/E climb, Q/C descend.'), toggle('controls.flyPitchMove'));
  heading(body, L('手柄', 'ゲームパッド', 'Gamepad'));
  row(body, L('右摇杆灵敏度', '右スティック感度', 'Right stick sensitivity'), '', slider('controls.padSens', 0.2, 3, 0.05, f2));
  row(body, L('右摇杆死区', '右スティックのデッドゾーン', 'Right stick dead zone'), L('摇杆偏离中心多少才开始转（老手柄漂移时调大）。', 'スティックの遊び。', 'How far the stick must move before the view turns (raise it if an old pad drifts).'), slider('controls.padDead', 0.05, 0.4, 0.01, f2));
  heading(body, L('按键', 'キー', 'Keys'));
  row(body, L('加速：切换式', 'ブースト：トグル', 'Boost: toggle'), L('开：按一下加速键开启，再按一下关闭。关：按住才加速。', 'オン：押すたびに切替。オフ：押している間だけ。', 'On: press once to boost, again to stop. Off: hold.'), toggle('controls.boostToggle'));
  const table = document.createElement('div');
  table.className = 'st-keys';
  const head = document.createElement('div');
  head.className = 'st-keyhead';
  head.append(...['', t('primary'), t('secondary'), ''].map((s) => Object.assign(document.createElement('span'), { textContent: s })));
  let group = '';
  const used = new Map();
  for (const a of ACTIONS) for (const k of bindsOf(a.code)) if (k) used.set(k, (used.get(k) || 0) + 1);
  for (const a of ACTIONS) {
    if (a.g !== group) {
      group = a.g;
      heading(table, t(a.g));
      if (group === 'gMove') table.append(head);
    }
    const r = document.createElement('div');
    r.className = 'st-keyrow';
    r.dataset.desc = L('点一下再按想要的键。Backspace 清除，Esc 取消。', 'クリックしてキーを押してください。', 'Click, then press the key you want. Backspace clears, Esc cancels.');
    const name = document.createElement('span');
    name.textContent = labelOf(a);
    r.append(name);
    const b = bindsOf(a.code);
    for (const slot of [0, 1]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'st-key';
      const waiting = capture && capture.code === a.code && capture.slot === slot;
      btn.textContent = waiting ? '…' : b[slot] ? keyName(b[slot]) : t('unbound');
      btn.classList.toggle('empty', !b[slot]);
      btn.classList.toggle('conflict', !!b[slot] && used.get(b[slot]) > 1);
      btn.classList.toggle('waiting', !!waiting);
      btn.addEventListener('click', () => {
        capture = { code: a.code, slot };
        draw();
        menu.querySelector('.st-desc').textContent = t('press');
      });
      r.append(btn);
    }
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'st-rowreset';
    reset.textContent = t('resetRow');
    reset.disabled = !current.controls.bind[a.code];
    reset.addEventListener('click', () => {
      const bind = { ...current.controls.bind };
      delete bind[a.code];
      current.controls = { ...current.controls, bind };
      changed();
      draw();
    });
    r.append(reset);
    table.append(r);
  }
  body.append(table);
  if (capture) menu.querySelector('.st-key.waiting')?.focus();
}

function drawGraphics(body) {
  const presetSel = choice('graphics.preset', [['perf', L('性能模式', 'パフォーマンス', 'Performance')], ['low', L('低', '低', 'Low')], ['medium', L('中', '中', 'Medium')], ['high', L('高', '高', 'High')], ['ultra', L('极高', '最高', 'Ultra')], ['custom', L('自定义', 'カスタム', 'Custom')]], () => {
    const p = GRAPHICS[current.graphics.preset];
    if (p) { current.graphics = { ...current.graphics, ...p }; changed(); }
    draw();
  });
  const auto = document.createElement('button');
  auto.type = 'button';
  auto.textContent = L('自动检测', '自動検出', 'Auto-detect');
  auto.addEventListener('click', () => {
    const p = autoPreset();
    current.graphics = { ...current.graphics, preset: p, ...GRAPHICS[p], presetChosen: false };
    changed();
    draw();
  });
  const pr = document.createElement('span');
  pr.className = 'st-buttons';
  pr.append(presetSel, auto);
  row(body, L('画质预设', 'プリセット', 'Quality preset'), L('一次设好下面各项。自动检测按这台设备的内存、核心数和屏幕来选。', '下の項目をまとめて設定します。', 'Sets the options below at once. Auto-detect looks at this device’s memory, cores and screen.'), pr);
  row(body, T('set.powerSave'), T('set.powerSaveHint'), toggle('graphics.powerSave'));
  row(body, L('渲染比例上限', 'レンダースケール上限', 'Render scale (max)'), L('画面最多按窗口像素的多少来画。低一些更流畅、更模糊。', '描画解像度の上限。', 'The most of the window’s pixels the scene is drawn at. Lower is smoother and softer.'), slider('graphics.scale', 0.4, 1, 0.05, (v) => `${Math.round(v * 100)}%`));
  row(body, L('动态分辨率', '動的解像度', 'Dynamic resolution'), L('帧率不够时自动降低渲染比例，宽裕时再升回来。', 'フレームレートに合わせて解像度を自動調整。', 'Lowers the render scale when frames are slow, raises it again when there is time.'), toggle('graphics.dynamic'));
  row(body, L('抗锯齿', 'アンチエイリアス', 'Anti-aliasing'), L('边缘多重采样：每像素 0、2 或 4 个样本。', 'エッジのマルチサンプル数。', 'Edge multisampling: 0, 2 or 4 samples per pixel.'), choice('graphics.samples', [[0, L('关', 'オフ', 'Off')], [2, '2×'], [4, '4×']]));
  row(body, L('泛光', 'ブルーム', 'Bloom'), L('灯光、招牌、窗户的光晕强度。0 为关闭。', '光のにじみの強さ。', 'Glow around lights, signs and windows. 0 turns it off.'), slider('graphics.bloom', 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`));
  row(body, L('阴影', '影', 'Shadows'), L('太阳投下的楼和树的影子。关掉能明显省显卡。', '太陽の影。', 'Sun shadows of buildings and trees. Off saves a good deal of GPU time.'), toggle('graphics.shadows'));
  row(body, L('电线', '電線', 'Overhead wires'), L('小街上的电线杆之间的电线。', '電柱の電線。', 'The wires between utility poles on narrow streets.'), toggle('graphics.wires'));
  row(body, L('远景城市', '遠景の街', 'Distant city'), L('核心区外的低细节东京。关掉能省一些显存和绘制时间。', '中心エリア外の低詳細の街。', 'The low-detail Tokyo beyond the district. Off saves some GPU time.'), toggle('graphics.far'));
  row(body, L('车流密度', '交通量', 'Traffic density'), L('周围自动驾驶车辆的数量（只在你这边，别人看到的车流不同）。', '周囲の自動運転車の数。', 'How many self-driving cars are around you (local: others see their own traffic).'), slider('graphics.traffic', 0, 1.5, 0.05, (v) => `${Math.round(v * 100)}%`));
  row(body, L('视野', '視野角', 'Field of view'), L('垂直视野角度。', '垂直視野角。', 'Vertical field of view.'), slider('graphics.fov', 50, 100, 1, (v) => `${v}°`));
  row(body, L('帧率上限', 'フレームレート上限', 'Frame-rate cap'), L('限制每秒画多少帧，省电、降温。', '省電力のための上限。', 'Limit frames per second to save power and heat.'), choice('graphics.fpsCap', [[0, L('不限', '無制限', 'Unlimited')], [30, '30'], [60, '60'], [120, '120']]));
  row(body, L('显示帧率', 'FPS 表示', 'Show FPS'), L('在「/ 全部按键」展开的面板底部显示帧率。', '「/ すべてのキー」を開いたパネルの下に FPS を表示。', 'Show the frame rate at the foot of the key list (/ All keys).'), toggle('graphics.showFps'));
}
function drawAudio(body) {
  row(body, L('总音量', 'マスター音量', 'Master volume'), L('所有声音的总音量（引擎、街道、风、花火大会、喇叭）。', 'すべての音量。', 'Everything: engine, street, wind, festivals, horns.'), slider('audio.master', 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`));
  row(body, L('切到后台时静音', '非アクティブ時ミュート', 'Mute when unfocused'), L('切换到别的标签页或窗口时静音。', '別タブに切り替えたらミュート。', 'Silence when you switch to another tab or window.'), toggle('audio.muteUnfocused'));
}
function drawGame(body) {
  row(body, L('速度单位', '速度の単位', 'Speed units'), '', choice('game.units', [['kmh', 'km/h'], ['mph', 'mph']]));
  row(body, L('显示建筑和地点名称', '建物・場所の名前を表示', 'Show building and place names'), L('飞行和步行时浮在地标上方的名字', 'ランドマークの上に浮かぶ名前', 'The names floating over landmarks'), toggle('game.labels'));
  row(body, L('铁路和地铁线路', '鉄道・地下鉄の路線', 'Rail and subway lines'), L('小地图和地图（T）上画出线路和车站。选“地图和城市中”时，飞行中还会把地下的线路画在地面上，并在车站上方标出站名。', 'ミニマップと地図（T）に路線と駅を表示。「地図と街の中」では、飛行中に地下の路線を地面に描き、駅名も表示します。', 'Lines and stations on the minimap and the map (T). “Maps and city” also draws the underground lines on the ground and names the stations while you fly.'), choice('game.transit', [['off', L('关', 'オフ', 'Off')], ['map', L('仅地图', '地図のみ', 'Maps only')], ['all', L('地图和城市中', '地図と街の中', 'Maps and city')]]));
  row(body, L('花火大会', '花火大会', 'Fireworks festivals'), L('每晚东京各地的花火大会（隅田川、东京湾、神宫外苑……），跟随东京时间；关掉后不放也不出声。', '毎晩、東京各地の花火大会（隅田川・東京湾・神宮外苑…）。東京時間に合わせて開催。オフで表示も音もなし。', 'Nightly fireworks festivals around Tokyo (Sumida, the bay, Jingu…) on Tokyo time. Off: none drawn or heard.'), toggle('game.festival'));
  row(body, L('显示其他玩家昵称', '他プレイヤーの名前', 'Show player names'), '', toggle('game.names'));
  row(body, L('昵称显示距离', '名前の表示距離', 'Name label distance'), L('超过这个距离昵称渐隐（飞行中的玩家加倍）。', 'この距離を超えると名前が消えます。', 'Names fade out beyond this distance (doubled for flyers).'), slider('game.nameReach', 100, 2000, 50, (v) => `${v} m`));
  row(body, L('显示界面', 'UI を表示', 'Show HUD'), L('也可以随时按 H 切换。', 'H キーでも切替。', 'H toggles it any time too.'), toggle('game.hud'));
  // the sky (sky.js; main.js applies these when they change)
  heading(body, L('时间与天气', '時間と天気', 'Time & weather'));
  row(body, L('界面显示时钟', '時計を表示', 'Show clock in HUD'), L('左上角：东京时间与天气。', '左上：東京の時刻と天気。', 'Top left: Tokyo time and weather.'), toggle('game.clock'));
}
function drawLanguage(body) {
  row(body, t('language'), L('整个界面的语言，也可以在开始画面和左上角随时切换。地名会显示所选语言，下面一行是日文原名。', '画面全体の言語。スタート画面や左上でもいつでも切り替えられます。地名は選んだ言語で表示し、下の行に別の表記を出します。', 'The language of the whole interface; the start screen and the top-left corner switch it too. Place names follow it, with the Japanese original below.'), choice('lang', [['zh', '中文'], ['ja', '日本語'], ['en', 'English']], draw));
}
function drawAccount(body) {
  const p = profile();
  const name = document.createElement('input');
  name.type = 'text';
  name.value = p.name;
  name.maxLength = NAME_MAX * 2;
  const msg = document.createElement('small');
  msg.className = 'st-msg';
  name.addEventListener('input', () => {
    const v = tidyName(name.value);
    msg.textContent = !v ? L('只能用文字、数字、空格和 _ - . ・', '文字・数字のみ', 'Letters, digits, spaces and _ - . only') : v !== name.value.trim() ? L(`将保存为「${v}」`, `「${v}」として保存`, `Saved as “${v}”`) : '';
  });
  name.addEventListener('change', () => {
    const v = tidyName(name.value);
    if (v) window.dispatchEvent(new CustomEvent('tokyo:nick', { detail: v }));
  });
  const wrap = document.createElement('span');
  wrap.className = 'st-col';
  wrap.append(name, msg);
  row(body, L('昵称', 'ニックネーム', 'Nickname'), L(`最多 ${NAME_MAX} 个字。登录后昵称归你所有，别人不能再用。`, `最大 ${NAME_MAX} 文字。`, `Up to ${NAME_MAX} characters. Signed in, the name is reserved for you.`), wrap);
  const dots = document.createElement('span');
  dots.className = 'ss-dots';
  COLOURS.forEach((c, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.style.background = c;
    b.classList.toggle('on', i === p.colour);
    b.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('tokyo:colour', { detail: i }));
      for (const o of dots.children) o.classList.toggle('on', o === b);
    });
    dots.append(b);
  });
  row(body, L('颜色', 'カラー', 'Colour'), L('你的提灯、剑光和车漆的颜色。', '提灯・剣の光・車の色。', 'Your lantern, sword trail and car paint.'), dots);
  const av = AVATAR_STRINGS[current.lang] || AVATAR_STRINGS.zh;
  row(body, av.avatar, av.avatarHint, avatarPicker(p.avatar, (key) => { saveProfile({ ...profile(), avatar: key }); window.dispatchEvent(new CustomEvent('tokyo:avatar', { detail: key })); }, current.lang, COLOURS[p.colour]));
  row(body, T('ride.label'), T('ride.hint'), ridePicker(current.game.ride, pickRide, (r) => T(`ride.${r}`)));
  if (account) account(body, row, L);
}
// (the pause menu itself is src/pause-menu.js)
