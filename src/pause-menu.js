// The pause menu, as games have it: a short vertical list over the paused city. 继续 (Resume), 设置, 反馈,
// 切换区域, and 账号 when sign-in is on; the language switch and the credits small at the bottom. The
// nickname, colour and avatar are not here (the start screen and Settings → 账号 have them).
//
//   const pm = createPauseMenu({ resume })   resume(): back into the game (main.js start)
//   pm.show() / pm.hide() / pm.shown
//
// Esc or a click outside the list resumes; a click on an item does only what the item says. Up / Down move
// between the items, Enter or Space picks one. Keys never reach the game while it is shown.
import './pause-menu.css';
import { t, tx } from './i18n.js';
import { langSwitch, attributionLine } from './start-screen.js';
import { openSettings, settingsOpen } from './settings.js';
import { openFeedback, feedbackOpen, feedbackAvailable } from './feedback.js';
import { online, onOnline } from './online.js';

export function createPauseMenu({ resume }) {
  const overlay = document.getElementById('overlay');
  const box = document.createElement('div');
  box.className = 'pm';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  const title = document.createElement('h2');
  tx(title, () => t('pause.title'));
  tx(box, () => t('pause.title'), 'ariaLabel');
  const list = document.createElement('nav');
  list.className = 'pm-items';
  const item = (key, fn, cls = '') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    tx(b, typeof key === 'function' ? key : () => t(key));
    b.addEventListener('click', fn);
    list.append(b);
    return b;
  };
  const resumeBtn = item('pause.resume', () => resume(), 'pm-primary');
  item('pause.settings', () => openSettings());
  const fbBtn = item('pause.feedback', () => openFeedback({ onClose: () => focusAt(fbBtn) }));
  item('pause.district', () => {
    const u = new URL(location.href);
    u.searchParams.delete('area');
    location.href = u;
  });
  // 账号: when the server offers sign-in; worded as the way online when rooms need it
  const accountLabel = () => t(online.requireAuth && !online.signedIn ? 'pause.signin' : 'pause.account');
  const accountBtn = item(accountLabel, () => openSettings('account'));
  const hint = document.createElement('p');
  hint.className = 'pm-hint';
  tx(hint, () => t('pause.hint'));
  const foot = document.createElement('footer');
  foot.append(langSwitch('pm-lang'), attributionLine('pm-attr'));
  box.append(title, list, hint, foot);
  box.hidden = true;
  overlay.append(box);
  // a click on the menu is the menu's (the overlay around it resumes the game)
  for (const ev of ['click', 'mousedown', 'mouseup']) box.addEventListener(ev, (e) => e.stopPropagation());

  const drawEntries = () => {
    accountBtn.hidden = !(online.server && (online.signin || online.signedIn));
    accountBtn.textContent = accountLabel();
    fbBtn.hidden = !feedbackAvailable();
  };
  onOnline(drawEntries);
  const buttons = () => [...list.children].filter((b) => !b.hidden);
  function focusAt(b) {
    if (!box.hidden) (b && !b.hidden ? b : resumeBtn).focus({ preventScroll: true });
  }

  window.addEventListener('keydown', (e) => {
    if (box.hidden || settingsOpen() || feedbackOpen()) return;
    e.stopImmediatePropagation(); // the game hears nothing while paused
    if (e.code === 'Tab' || e.metaKey || e.ctrlKey) return; // (focus moves the usual way; browser shortcuts work)
    e.preventDefault();
    if (e.repeat && (e.code === 'Escape' || e.code === 'Enter')) return;
    const all = buttons(), i = all.indexOf(document.activeElement);
    if (e.code === 'Escape') resume();
    else if (e.code === 'ArrowDown' || e.code === 'ArrowUp' || e.code === 'KeyS' || e.code === 'KeyW') {
      const down = e.code === 'ArrowDown' || e.code === 'KeyS';
      const n = all.length;
      all[i < 0 ? (down ? 0 : n - 1) : (i + (down ? 1 : -1) + n) % n].focus();
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space') (all[i] || resumeBtn).click();
  }, true);
  window.addEventListener('keyup', (e) => { if (!box.hidden && !settingsOpen() && !feedbackOpen()) e.stopImmediatePropagation(); }, true);

  return {
    show() {
      drawEntries();
      box.hidden = false;
      overlay.classList.add('paused');
      requestAnimationFrame(() => focusAt(resumeBtn));
    },
    hide() {
      box.hidden = true;
      overlay.classList.remove('paused');
    },
    focus: () => focusAt(),
    get shown() { return !box.hidden; },
  };
}
