// The connection to a room server (docs/PROTOCOL.md): connect, say hello, keep the clock in step, send
// our pose, hand everything received to the callbacks. It knows nothing about drawing or the game.
//
// Multiplayer is off unless a server is configured: VITE_ROOM_URL at build time ("same-origin" for a
// server on the site's own host, or a ws(s):// URL), or ?room=<ws url> in the page's address (for testing
// against a local server). ?solo turns it off whatever the build says.
//
// One world room or a room per district: a server whose /api/status says world: true, with the world frame
// we know (src/world-frame.js), gets us in its world room (area=world, hello frame "world"; then net.frame is
// "world" and poses go in world coordinates: multiplayer.js converts). Any other server (no world room, no
// status endpoint, another frame) gets the district's room, as before. The status is asked again before each
// reconnect, so a server switched either way between restarts is followed. ?districtroom keeps us in district
// rooms whatever the server offers (for testing the old way against a world server).

import { PROTOCOL_VERSION, CLOSE_SIGNIN, encodePose, decodeSnap, POSE_BYTES } from './net-protocol.js';
import { t } from './i18n.js';
import { sameWorldFrame } from './world-frame.js';

export function roomUrl() {
  const q = new URLSearchParams(location.search);
  if (q.has('solo')) return '';
  let url = q.get('room') || import.meta.env.VITE_ROOM_URL || '';
  if (url === 'same-origin') url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  return /^wss?:\/\//.test(url) ? url : '';
}

// the HTTP API's origin (accounts, feedback): the room URL with ws -> http and the trailing /ws removed;
// empty when the site is built without a server
export function apiBase() {
  const ws = roomUrl();
  return ws ? ws.replace(/^ws/, 'http').replace(/\/ws$/, '') : '';
}

const MAX_SHARD = 15;

export class Net {
  // url: the room endpoint (…/ws); area: district key; who: { name, colour, token? };
  // world: join the server's world room when it has one (see above)
  constructor(url, area, who, { world = false } = {}) {
    this.url = url;
    this.area = area;
    this.who = who;
    this.wantWorld = world;
    this.world = false; // the server has a world room in our frame: connect to it
    this.frame = null; // "world" once welcomed into the world room (poses in world coordinates); null: the district's
    this.shard = 0;
    this.ws = null;
    this.id = 0;
    this.online = false;
    this.offset = 0; // server clock - our clock, ms
    this.bestRtt = Infinity;
    this.backoff = 1000;
    this.stopped = false;
    this.status = 'idle';
    this.seq = 0;
    this.buf = new ArrayBuffer(POSE_BYTES);
    this.counters = { sent: 0, sentBytes: 0, got: 0, gotBytes: 0, since: performance.now() };
    // callbacks (set by the caller)
    this.onWelcome = this.onJoin = this.onLeave = this.onSnap = this.onEvent = this.onWorld = this.onStatus = this.onOnline = () => {};
  }

  // the server's clock, in ms (Date-style)
  now() {
    return Date.now() + this.offset;
  }

  async start() {
    this.stopped = false;
    // ask first whether rooms are on (the kill switch answers here, without opening a socket)
    const st = await this.fetchStatus();
    if (this.stopped) return;
    if (st) {
      if (st.multiplayer === false) return this.setStatus('off', t('net.off'));
      // rooms for signed-in players only, and we have no session: stay solo, open no socket
      if (st.requireAuth && !this.who.token) return this.setStatus('signin', t('net.signin'));
    } // (no status endpoint: try the socket anyway)
    this.open();
  }
  // GET /api/status (null when it fails); notes whether to use the server's world room
  async fetchStatus() {
    let st = null;
    try {
      const r = await fetch(this.url.replace(/^ws/, 'http').replace(/\/ws$/, '/api/status'), { cache: 'no-store' });
      st = r.ok ? await r.json() : {};
    } catch { /* no status endpoint */ }
    this.world = !!(this.wantWorld && st && st.world === true && sameWorldFrame(st.worldFrame));
    return st;
  }
  // a reconnect: which kind of room the server has now (its other answers are left to the socket, as before)
  async reopen() {
    if (this.wantWorld) await this.fetchStatus();
    this.open();
  }
  stop() {
    this.stopped = true;
    clearInterval(this.pinger);
    if (this.ws) this.ws.close(1000, 'bye');
  }
  setStatus(status, text) {
    this.status = status;
    this.onStatus(status, text);
  }

  open() {
    if (this.stopped) return;
    const u = new URL(this.url);
    u.searchParams.set('area', this.world ? 'world' : this.area);
    u.searchParams.set('shard', String(this.shard));
    this.setStatus('connecting', t('net.connecting'));
    const ws = (this.ws = new WebSocket(u));
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, name: this.who.name, colour: this.who.colour, av: this.who.av, token: this.who.token || undefined, frame: this.world ? 'world' : undefined }));
      this.pingAt = performance.now();
      clearInterval(this.pinger);
      this.pinger = setInterval(() => this.ping(), 15000);
    };
    ws.onmessage = (e) => this.receive(e.data);
    ws.onclose = (e) => this.closed(e);
  }

  ping() {
    if (this.ws?.readyState === 1) this.text({ t: 'ping', c: Date.now() });
  }

  receive(data) {
    this.counters.got++;
    if (typeof data === 'string') {
      this.counters.gotBytes += data.length;
      let m;
      try { m = JSON.parse(data); } catch { return; }
      if (m.t === 'welcome') {
        this.id = m.id;
        this.online = true;
        this.frame = this.world && (m.frame === undefined || m.frame === 'world') ? 'world' : null;
        this.backoff = 1000;
        this.offset = m.now - Date.now();
        this.bestRtt = Infinity;
        this.ping();
        this.setStatus('online', t('net.online', { n: this.shard + 1 }));
        this.onWelcome(m);
      } else if (m.t === 'pong') {
        // keep the offset from the quickest round trip seen (the least skewed by queueing)
        const t = Date.now(), rtt = t - m.c;
        if (rtt >= 0 && rtt <= this.bestRtt * 1.5 + 20) {
          this.bestRtt = Math.min(this.bestRtt, rtt);
          this.rtt = rtt;
          this.offset = m.s - (m.c + t) / 2;
        }
      } else if (m.t === 'join') this.onJoin(m);
      else if (m.t === 'leave') this.onLeave(m);
      else if (m.t === 'ev') this.onEvent(m);
      else if (m.t === 'world') this.onWorld(m);
      else if (m.t === 'online') this.onOnline(m);
      else if (m.t === 'full') this.full = true;
      else if (m.t === 'denied') this.denied = m.why || 'signin';
      else if (m.t === 'bye') this.restarting = true;
    } else {
      this.counters.gotBytes += data.byteLength;
      const snap = decodeSnap(data);
      if (snap) this.onSnap(snap);
    }
  }

  closed(e) {
    clearInterval(this.pinger);
    const was = this.online;
    this.online = false;
    this.frame = null;
    this.ws = null;
    if (was) this.onLeave({ all: true });
    if (this.stopped) return this.setStatus('idle', '');
    if (e.code === 4001 || this.full) {
      // full: the next room of this district
      this.full = false;
      if (this.shard < MAX_SHARD) {
        this.shard++;
        return this.open();
      }
      return this.setStatus('full', t('net.full'));
    }
    if (e.code === 4005) return this.setStatus('old', t('net.old'));
    // sign-in required (our session was missing, expired or refused): solo until the player signs in, no retries
    if (e.code === CLOSE_SIGNIN || this.denied) return this.setStatus('signin', t('net.signin'));
    if (e.code === 4004) {
      this.idle = true;
      return this.setStatus('idle', t('net.idle'));
    }
    if (e.code === 4003) return this.setStatus('kicked', t('net.kicked'));
    if (e.code === 1012 || this.restarting) {
      // the server is restarting (an update): come back in a moment, spread out so not everyone at once
      this.restarting = false;
      this.setStatus('retry', t('net.restart'));
      return setTimeout(() => this.reopen(), 1000 + Math.random() * 3000);
    }
    this.setStatus('retry', t('net.retry'));
    setTimeout(() => this.reopen(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, 30000);
  }
  // after an idle disconnect: come back when the player moves
  wake() {
    if (this.idle && !this.ws) {
      this.idle = false;
      this.open();
    }
  }

  text(obj) {
    if (this.ws?.readyState !== 1) return false;
    const s = JSON.stringify(obj);
    this.ws.send(s);
    this.counters.sent++;
    this.counters.sentBytes += s.length;
    return true;
  }
  pose(p) {
    if (!this.online || this.ws?.readyState !== 1) return;
    p.seq = this.seq = (this.seq + 1) & 255;
    this.ws.send(encodePose(p, this.buf));
    this.counters.sent++;
    this.counters.sentBytes += POSE_BYTES;
  }
  event(k, fields) {
    return this.online && this.text({ t: 'ev', k, ...fields });
  }
  // ask the room for a time of day (one of TIME_MODES)
  time(mode) {
    return this.online && this.text({ t: 'time', mode });
  }
}
