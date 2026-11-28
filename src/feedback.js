// The feedback dialog (反馈): a message, a category, an optional contact, and the technical details shown to
// the player before anything is sent. POST ${apiBase()}/api/feedback, JSON, no credentials (docs/PROTOCOL.md).
// Without a server (a site built offline) the entry is hidden: feedbackAvailable() is false.
//
//   openFeedback({ onClose })   open it (the caller pauses the game; keys typed here never reach the game)
//   feedbackOpen()              whether it is open
//   setFeedbackContext(fn)      main.js: fn() -> { area, pos, mode, tour, preset, scale, fps, online }
//
// It also keeps the last few console errors (window 'error' and 'unhandledrejection'), 200 characters each,
// to send along. Never sent: a screenshot, the nickname, the account.
import './feedback.css';
import { apiBase } from './net.js';
import { t, tx, lang } from './i18n.js';
import { online } from './online.js';
import { gpuClass } from './perf.js';

const TEXT_MAX = 1000, CONTACT_MAX = 100;

// ---------------------------------------------------------------- recent errors
const errors = [];
const keepError = (msg) => {
  const s = String(msg || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!s) return;
  errors.push(s);
  if (errors.length > 5) errors.shift();
};
window.addEventListener('error', (e) => keepError(e.message || e.error?.message || (e.target && e.target !== window ? `failed to load ${e.target.src || e.target.href || e.target.tagName}` : '')), true);
window.addEventListener('unhandledrejection', (e) => keepError(`unhandled: ${e.reason?.message || e.reason}`));

let context = () => ({});
export function setFeedbackContext(fn) { context = fn; }
export const feedbackAvailable = () => !!apiBase() && online.feedback;

// what is attached: exactly what the details box shows
function details() {
  const c = context() || {};
  const r = (v, k = 1) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * k) / k : undefined);
  const meta = {
    area: c.area, pos: Array.isArray(c.pos) ? c.pos.map((v) => Math.round(v)) : undefined, mode: c.mode, tour: c.tour || undefined,
    preset: c.preset, scale: r(c.scale, 100), fps: r(c.fps, 10), gpu: gpuClass(),
    vw: innerWidth, vh: innerHeight, dpr: r(devicePixelRatio || 1, 100), ua: navigator.userAgent.slice(0, 300),
    lang: lang(), build: window.__build, online: !!c.online, errors: errors.length ? errors.slice() : undefined,
  };
  for (const k of Object.keys(meta)) if (meta[k] === undefined || meta[k] === '') delete meta[k];
  return meta;
}

// ---------------------------------------------------------------- the dialog
let box = null, onClosed = null;
export const feedbackOpen = () => !!box && !box.hidden;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) tx(e, text);
  return e;
}

function build() {
  box = el('div', 'fb');
  box.id = 'feedback';
  box.hidden = true;
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  const form = el('form', 'fb-box');
  form.noValidate = true;
  const h = el('h2', '', () => t('fb.title'));
  const intro = el('p', 'fb-intro', () => t('fb.intro'));
  // category: three segmented buttons
  const cats = el('div', 'fb-cats');
  cats.setAttribute('role', 'radiogroup');
  tx(cats, () => t('fb.cat'), 'ariaLabel');
  for (const k of ['bug', 'idea', 'other']) {
    const b = el('button', '', () => t(`fb.${k}`));
    b.type = 'button';
    b.dataset.cat = k;
    b.setAttribute('role', 'radio');
    b.addEventListener('click', () => pick(k));
    cats.append(b);
  }
  const text = el('textarea', 'fb-text');
  text.maxLength = TEXT_MAX;
  text.rows = 4;
  text.required = true;
  tx(text, () => t('fb.ph'), 'placeholder');
  tx(text, () => t('fb.text'), 'ariaLabel');
  const count = el('small', 'fb-count');
  const contactLabel = el('label', 'fb-contact');
  const contactText = el('span', '', () => t('fb.contact'));
  const contact = el('input');
  contact.type = 'text';
  contact.maxLength = CONTACT_MAX;
  contact.autocomplete = 'off';
  tx(contact, () => t('fb.contactPh'), 'placeholder');
  contactLabel.append(contactText, contact);
  const what = el('p', 'fb-what', () => t('fb.attached'));
  const more = el('details', 'fb-details');
  const summary = el('summary', '', () => t('fb.details'));
  const pre = el('pre');
  more.append(summary, pre);
  // one line per field, exactly what is sent
  more.addEventListener('toggle', () => { if (more.open) pre.textContent = Object.entries(details()).map(([k, v]) => `${k}: ${Array.isArray(v) ? (k === 'errors' ? `\n  ${v.join('\n  ')}` : v.join(', ')) : v}`).join('\n'); });
  const status = el('p', 'fb-status');
  status.setAttribute('role', 'status');
  const actions = el('div', 'fb-actions');
  const copy = el('button', 'fb-copy', () => t('fb.copy'));
  copy.type = 'button';
  copy.hidden = true;
  const cancel = el('button', 'fb-cancel', () => t('fb.cancel'));
  cancel.type = 'button';
  const send = el('button', 'fb-send', () => t('fb.send'));
  send.type = 'submit';
  actions.append(copy, cancel, send);
  // after sending: the thanks, and a close button
  const done = el('div', 'fb-done');
  done.hidden = true;
  const thanks = el('p', '', () => t('fb.thanks'));
  const close = el('button', 'fb-send', () => t('fb.close'));
  close.type = 'button';
  done.append(thanks, close);
  const fields = el('div', 'fb-fields');
  fields.append(cats, text, count, contactLabel, what, more, status, actions);
  form.append(h, intro, fields, done);
  box.append(form);
  document.body.append(box);

  let cat = 'bug';
  function pick(k) {
    cat = k;
    for (const b of cats.children) {
      b.classList.toggle('on', b.dataset.cat === k);
      b.setAttribute('aria-checked', String(b.dataset.cat === k));
    }
  }
  const drawCount = () => (count.textContent = t('fb.count', { n: [...text.value].length, max: TEXT_MAX }));
  text.addEventListener('input', () => {
    drawCount();
    if (text.value.trim()) status.textContent = '';
  });
  // the clicks stay here (the overlay underneath would resume the game)
  for (const ev of ['click', 'mousedown', 'mouseup', 'pointerdown']) box.addEventListener(ev, (e) => e.stopPropagation());
  cancel.addEventListener('click', closeFeedback);
  close.addEventListener('click', closeFeedback);
  const plain = () => `[${cat}] ${text.value}${contact.value ? `\n(${contact.value})` : ''}\n\n${JSON.stringify(details())}`;
  copy.addEventListener('click', async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(plain()); ok = true; } catch { /* no clipboard permission: the old way */ }
    if (!ok) {
      const ta = document.createElement('textarea');
      ta.value = plain();
      box.append(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch { /* nothing more to try */ }
      ta.remove();
    }
    if (ok) copy.textContent = t('fb.copied');
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!text.value.trim()) {
      status.textContent = t('fb.empty');
      status.className = 'fb-status warn';
      return text.focus();
    }
    send.disabled = true;
    send.textContent = t('fb.sending');
    status.textContent = '';
    try {
      const r = await fetch(`${apiBase()}/api/feedback`, {
        method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ category: cat, text: text.value.slice(0, TEXT_MAX * 2), contact: contact.value.trim() || undefined, meta: details() }),
      });
      if (!r.ok) throw Object.assign(new Error(r.status === 429 ? t('fb.slow') : `HTTP ${r.status}`), { http: r.status });
      fields.hidden = true;
      done.hidden = false;
      close.focus();
    } catch (err) {
      status.textContent = t('fb.failed', { why: err.http ? err.message : t('fb.network') });
      status.className = 'fb-status warn';
      copy.hidden = false;
      copy.textContent = t('fb.copy');
    } finally {
      send.disabled = false;
      send.textContent = t('fb.send');
    }
  });
  box.reset = () => {
    form.reset();
    pick('bug');
    drawCount();
    status.textContent = '';
    copy.hidden = true;
    fields.hidden = false;
    done.hidden = true;
    more.open = false;
  };
  box.focusFirst = () => text.focus();
}

export function openFeedback({ onClose } = {}) {
  if (!box) build();
  if (box.hidden) {
    // a fresh dialog, unless the last one failed to send (keep what was written)
    if (!box.querySelector('.fb-copy:not([hidden])')) box.reset();
    box.hidden = false;
  }
  onClosed = onClose || null;
  document.exitPointerLock?.();
  box.focusFirst();
}
export function closeFeedback() {
  if (!box || box.hidden) return;
  box.hidden = true;
  const fn = onClosed;
  onClosed = null;
  fn?.();
}

// while it is open the game hears no keys (typing a message must not drive the car); Esc closes it
window.addEventListener('keydown', (e) => {
  if (!feedbackOpen()) return;
  e.stopImmediatePropagation();
  if (e.code === 'Escape') {
    e.preventDefault();
    closeFeedback();
  }
}, true);
window.addEventListener('keyup', (e) => { if (feedbackOpen()) e.stopImmediatePropagation(); }, true);
