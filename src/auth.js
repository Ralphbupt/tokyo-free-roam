// Optional sign-in. Guests play with a local nickname; signing in (Google) reserves the nickname, shows it
// with a ✓ to others, and keeps the settings on the server for other devices.
//
// Needs a server (the same one as the rooms: net.js roomUrl) and, for Google, a public OAuth client id:
// VITE_GOOGLE_CLIENT_ID at build time, or whatever the server's /api/status announces. Without either,
// the account tab shows only the local nickname and colour. No client secret is ever in the browser.
//
// Flow: Google Identity Services gives the page an ID token -> POST /auth/google -> our session token
// (24 h, refreshed while in use, at most 30 days) kept in localStorage and sent as a Bearer header to
// /me, and in the room's hello.

import { apiBase } from './net.js';
import { t } from './i18n.js';
import { online, setOnline } from './online.js';
import { profile, saveProfile, tidyName } from './start-screen.js';
import { settings, replaceSettings, setSync, setAccountPage } from './settings.js';

const KEY = 'tokyo-roam.session';
let status = null;

export { apiBase }; // (net.js: the room server's https origin, empty without a server)
export function session() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    return s && s.exp * 1000 > Date.now() ? s : null;
  } catch {
    return null;
  }
}
function keep(s) {
  try { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); } catch { /* private window */ }
}
async function api(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(apiBase() + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || data.reason || `HTTP ${r.status}`), { status: r.status, data });
  return data;
}
export async function authStatus() {
  if (status || !apiBase()) return status || { google: '', mock: false };
  try {
    status = (await api('/api/status')).auth || {};
  } catch {
    status = {};
  }
  status.google = import.meta.env.VITE_GOOGLE_CLIENT_ID || status.google || '';
  return status;
}
// what the server offers, for the start screen, the HUD and the menus (online.js)
async function loadStatus() {
  if (!apiBase()) return setOnline({ loaded: true, signedIn: false });
  let raw = {};
  try { raw = await api('/api/status'); } catch { /* no server reachable: offline-looking until it answers */ }
  status = raw.auth || {};
  status.google = import.meta.env.VITE_GOOGLE_CLIENT_ID || status.google || '';
  setOnline({ loaded: true, requireAuth: !!raw.requireAuth, signin: !!(status.google || status.mock), feedback: raw.feedback === true, signedIn: !!session() });
}

// multiplayer.js reconnects with the new name/token (or drops to solo when sign-in is required and we have none)
const announce = () => {
  setOnline({ signedIn: !!session() });
  window.dispatchEvent(new Event('tokyo:profile'));
};

async function signedIn(res) {
  keep({ token: res.token, exp: res.exp, nick: res.profile.nick });
  saveProfile({ ...profile(), name: res.profile.nick });
  // settings: the server's copy wins if it has one; otherwise ours goes up
  if (res.profile.settings && res.profile.settings.v) replaceSettings(res.profile.settings);
  else syncNow(settings());
  announce();
}
export async function signInGoogle(credential) {
  await signedIn(await api('/auth/google', { method: 'POST', body: { credential } }));
}
export async function signInMock(id) {
  await signedIn(await api('/auth/mock', { method: 'POST', body: { id } }));
}
export function signOut() {
  keep(null);
  window.google?.accounts?.id?.disableAutoSelect?.();
  announce();
}
export async function deleteAccount() {
  const s = session();
  if (!s) return;
  await api('/me', { method: 'DELETE', token: s.token });
  signOut();
}
async function syncNow(value) {
  const s = session();
  if (!s) return;
  try { await api('/me', { method: 'PUT', token: s.token, body: { settings: value } }); } catch { /* next change tries again */ }
}
setSync(syncNow);

// keep the session fresh while the game is open
async function refresh() {
  const s = session();
  if (!s || s.exp * 1000 - Date.now() > 6 * 3600e3) return;
  try {
    const r = await api('/auth/refresh', { method: 'POST', token: s.token });
    keep({ ...s, token: r.token, exp: r.exp });
  } catch (err) {
    if (err.status === 401) expired();
  }
}
// the session ran out (refused on refresh, or past its time): signed out, and the player is told, never silently
function expired() {
  const was = online.signedIn;
  signOut();
  if (was) window.dispatchEvent(new CustomEvent('tokyo:notice', { detail: t(online.requireAuth ? 'auth.expiredSolo' : 'auth.expired') }));
}
setInterval(() => {
  refresh();
  if (online.signedIn && !session()) expired(); // (a laptop asleep past the token's end)
}, 60e3);
refresh();
loadStatus();

// nickname and colour changes from the settings menu
window.addEventListener('tokyo:nick', async (e) => {
  const name = tidyName(e.detail);
  const s = session();
  if (s) {
    try {
      const r = await api('/me', { method: 'PUT', token: s.token, body: { nick: name } });
      if (r.session) keep({ token: r.session.token, exp: r.session.exp, nick: r.nick });
    } catch (err) {
      const why = { taken: t('auth.taken'), reserved: t('auth.refused'), short: t('auth.short'), refused: t('auth.refused') }[err.data?.reason] || err.message;
      return window.dispatchEvent(new CustomEvent('tokyo:notice', { detail: why }));
    }
  }
  saveProfile({ ...profile(), name });
  announce();
});
window.addEventListener('tokyo:colour', (e) => {
  saveProfile({ ...profile(), colour: e.detail });
  announce();
});

// the sign-in part of the account tab
let gisLoading = null;
function loadGis() {
  gisLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = resolve;
    s.onerror = reject;
    document.head.append(s);
  });
  return gisLoading;
}
setAccountPage(async (body, row, L) => {
  if (!apiBase()) {
    const p = document.createElement('p');
    p.className = 'st-note';
    p.textContent = L('这个版本没有连接服务器：只能单机游玩，不能登录。', 'サーバー未接続のためログインできません。', 'No server configured: single-player only, no sign-in.');
    return body.append(p);
  }
  const st = await authStatus();
  const box = document.createElement('div');
  box.className = 'st-col';
  const s = session();
  const note = document.createElement('small');
  note.className = 'st-msg';
  window.addEventListener('tokyo:notice', (e) => (note.textContent = e.detail));
  const fail = (err) => (note.textContent = String(err.message || err));
  const redraw = () => document.querySelector('#settings .st-tabs button.on')?.click();
  if (s) {
    const who = document.createElement('div');
    who.textContent = L(`已登录 · ${s.nick} ✓`, `ログイン中 · ${s.nick} ✓`, `Signed in · ${s.nick} ✓`);
    const out = document.createElement('button');
    out.type = 'button';
    out.textContent = L('退出登录', 'ログアウト', 'Sign out');
    out.addEventListener('click', () => { signOut(); redraw(); });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'st-danger';
    del.textContent = L('删除账号', 'アカウント削除', 'Delete account');
    del.addEventListener('click', async () => {
      if (!confirm(L('删除账号会清除服务器上保存的昵称和设置，不能恢复。确定吗？', '削除すると元に戻せません。よろしいですか？', 'This removes your nickname and settings from the server for good. Continue?'))) return;
      try { await deleteAccount(); redraw(); } catch (err) { fail(err); }
    });
    const btns = document.createElement('span');
    btns.className = 'st-buttons';
    btns.append(out, del);
    box.append(who, btns);
  } else {
    if (st.google) {
      const holder = document.createElement('div');
      box.append(holder);
      loadGis().then(() => {
        window.google.accounts.id.initialize({ client_id: st.google, callback: (r) => signInGoogle(r.credential).then(redraw, fail) });
        window.google.accounts.id.renderButton(holder, { theme: 'filled_black', size: 'medium', shape: 'pill', text: 'signin_with' });
      }, () => fail(L('无法加载 Google 登录', 'Google ログインを読み込めません', 'Could not load Google sign-in')));
    }
    if (st.mock) {
      const mock = document.createElement('button');
      mock.type = 'button';
      mock.textContent = L('模拟登录（仅本地测试）', '模擬ログイン（ローカル専用）', 'Mock sign-in (local testing only)');
      mock.addEventListener('click', () => {
        const id = prompt('mock account id (letters/digits)', 'tester-1');
        if (id) signInMock(id).then(redraw, fail);
      });
      box.append(mock);
    }
    if (!st.google && !st.mock) {
      const p = document.createElement('small');
      p.textContent = L('服务器没有开启登录。', 'ログインは無効です。', 'Sign-in is not enabled on this server.');
      box.append(p);
    }
  }
  const privacy = document.createElement('a');
  privacy.href = '/privacy.html';
  privacy.target = '_blank';
  privacy.rel = 'noopener';
  privacy.textContent = L('隐私说明：保存了什么、怎么删除', 'プライバシー', 'Privacy: what is stored, how to delete it');
  box.append(note, privacy);
  body.querySelector('.st-signin')?.remove(); // (the tab may have been drawn twice while we waited)
  const r = online.requireAuth
    ? row(body, L('登录（联机需要）', 'ログイン（オンラインに必要）', 'Sign in (needed to play online)'), L('登录后可以和同一个区里的其他人一起玩，昵称归你，设置跨设备同步。不登录也能一个人玩。只保存昵称和设置，不保存邮箱和姓名。', 'ログインすると同じエリアの人と一緒に遊べます。ニックネームは自分専用になり、設定も端末間で同期されます。ログインしなくても一人で遊べます。保存するのはニックネームと設定だけで、メールアドレスや名前は保存しません。', 'Signed in, you play with everyone in the district, your name is reserved and your settings follow you. Without signing in you play alone. We keep only the nickname and settings, never your email or name.'), box)
    : row(body, L('登录（可选）', 'ログイン（任意）', 'Sign in (optional)'), L('登录后昵称归你、设置跨设备同步。不登录也能玩。只保存昵称和设置，不保存邮箱和姓名。', 'ログインするとニックネームが自分専用になり、設定も端末間で同期されます。ログインしなくても遊べます。保存するのはニックネームと設定だけで、メールアドレスや名前は保存しません。', 'Optional: reserves your name and syncs settings. We keep only the nickname and settings, never your email or name.'), box);
  r.classList.add('st-signin');
});
