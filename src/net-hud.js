// The multiplayer corner of the HUD: who is here (a count, and the list on Tab; in a world room the online total
// and the list of those nearby), the connection's state,
// and short notices (someone joined, an emote sent). Names are always set as text, never as HTML.
import './net-hud.css';
import { COLOURS } from './net-protocol.js';
import { t, tx, onLang } from './i18n.js';

export class NetHud {
  constructor(hud, remote) {
    this.remote = remote;
    this.el = document.createElement('div');
    this.el.className = 'mp-hud';
    this.el.hidden = true;
    this.count = document.createElement('div');
    this.count.className = 'mp-count';
    this.list = document.createElement('ul');
    this.list.className = 'mp-list';
    this.list.hidden = true;
    this.state = document.createElement('div');
    this.state.className = 'mp-state';
    // sign-in required and we have none: a button to the account panel (the only clickable part of this corner)
    this.signin = document.createElement('button');
    this.signin.type = 'button';
    this.signin.className = 'mp-signin';
    this.signin.hidden = true;
    tx(this.signin, () => t('net.signinBtn'));
    this.signin.addEventListener('click', (e) => {
      e.stopPropagation();
      window.dispatchEvent(new CustomEvent('tokyo:open-settings', { detail: 'account' }));
    });
    for (const ev of ['mousedown', 'mouseup', 'pointerdown']) this.signin.addEventListener(ev, (e) => e.stopPropagation());
    this.el.append(this.count, this.state, this.signin, this.list);
    this.toasts = document.createElement('div');
    this.toasts.className = 'mp-toasts';
    (hud.querySelector('#corner') || hud).append(this.el); // (top right, with the fireworks line: style.css #corner)
    hud.append(this.toasts);
    this.me = null;
    this.total = null; // players online in the whole world room (its online messages); null in a district room
    this.statsT = 0;
    onLang(() => this.relabel());
  }
  status(status, text) {
    this.el.hidden = false;
    this.el.dataset.status = status;
    this.statusNow = status;
    this.state.textContent = text;
    this.state.title = '';
    this.signin.hidden = status !== 'signin';
    if (status !== 'online') this.count.textContent = t('mp.title');
  }
  // (a language switch: the state line again; the online one is redrawn by tick() every few seconds)
  relabel() {
    if (this.statusNow === 'signin') this.state.textContent = t('net.signin');
  }
  self(m) {
    this.me = { id: m.id, name: m.name, colour: m.colour, vf: m.vf };
  }
  refresh(selfId) {
    // in a world room the server tells the total (total), and the list holds only the players near us
    const n = this.remote.players.size + (this.me ? 1 : 0);
    if (this.total != null) this.count.textContent = t('mp.countNear', { n: Math.max(this.total, n), near: this.remote.players.size });
    else this.count.textContent = t('mp.count', { n });
    this.list.replaceChildren();
    const row = (p, mine) => {
      const li = document.createElement('li');
      const dot = document.createElement('i');
      dot.style.background = COLOURS[p.colour] || p.hex || '#fff';
      const name = document.createElement('span');
      name.textContent = p.name + (mine ? t('mp.me') : '');
      li.append(dot, name);
      if (p.vf) {
        const v = document.createElement('small');
        v.textContent = '✓';
        v.title = t('mp.verified');
        li.append(v);
      }
      this.list.append(li);
    };
    if (this.me) row(this.me, true);
    for (const p of this.remote.players.values()) row({ name: p.name, hex: p.hex, vf: p.vf }, false);
  }
  toggleList() {
    this.list.hidden = !this.list.hidden;
  }
  toast(text) {
    const t = document.createElement('div');
    t.textContent = text;
    this.toasts.append(t);
    setTimeout(() => t.classList.add('out'), 2200);
    setTimeout(() => t.remove(), 2800);
    while (this.toasts.children.length > 4) this.toasts.firstChild.remove();
  }
  // traffic, for the curious (shown in the state line every few seconds)
  tick(dt, net) {
    this.statsT += dt;
    if (this.statsT < 3 || net.status !== 'online') return;
    this.statsT = 0;
    const c = net.counters, secs = (performance.now() - c.since) / 1000;
    this.state.textContent = `${t('mp.room', { n: net.shard + 1 })} · ${net.rtt ?? '—'} ms · ↓${(c.gotBytes / secs / 1000).toFixed(1)} kB/s`;
    this.state.title = `sent ${c.sent} msgs (${(c.sentBytes / 1000).toFixed(0)} kB), received ${c.got} msgs (${(c.gotBytes / 1000).toFixed(0)} kB)`;
  }
}
