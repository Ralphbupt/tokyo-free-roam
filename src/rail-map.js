// Every railway and subway line and station of the districts and the tiles, as one network in the session's
// metres (merged in src/map-engine.js), drawn on both maps of src/nav.js: lines that run side by side are
// drawn apart in lanes when the map is zoomed out, and one line can be picked out (the rest dimmed).
// Its stations are places to search for and to go to.
//
// Plain coloured lines, plain circles and the lines' names: no operator's symbols or logos.

import { norm } from './transit.js';

// the legend's groups, by operator
export const GROUPS = ['metro', 'toei', 'jr', 'other'];
export function groupOf(l) {
  const op = l.op?.[1] || '';
  if (op === 'Tokyo Metro') return 'metro';
  if (/^Toei/.test(op)) return 'toei';
  if (/^JR/.test(op)) return 'jr';
  return 'other';
}

export class RailMap {
  constructor({ lines, stations }) {
    this.lines = lines;
    for (const l of lines) l.op ||= ['', '', ''];
    this.stations = stations.map((st) => ({ ...st, lines: st.l.map((i) => lines[i]) }));
    // each station a place (as transit.js addPlaces makes them): found by its names and its lines' names
    for (const st of this.stations) {
      const alias = [st.ja, st.en, st.zh];
      for (const l of st.lines) alias.push(l.ja, l.en, l.zh, l.op[0] + l.ja, `${l.op[1]} ${l.en}`, l.op[2] + l.zh);
      st.place = { n: `${st.en} Station`, en: `${st.en} Station`, ja: `${st.ja}駅`, zh: `${st.zh}站`, x: st.x, z: st.z, h: 0, station: st, alias: alias.map(norm) };
    }
  }

  // ctx is set up in metres; px: metres per screen pixel. view: [x0, z0, x1, z1] (m) or null.
  // hi: the id of a line to pick out (the rest dimmed). width, dot: in screen pixels.
  draw(ctx, px, view, { width = 2.2, dot = 2.6, hi = null } = {}) {
    const seen = (b) => !view || (b[2] > view[0] && b[0] < view[2] && b[3] > view[1] && b[1] < view[3]);
    const lane = px > 4 ? 'l2' : 'l1';
    const sp = (width * 1.25 + 0.6) * px; // one lane's step across (m)
    const path = (seg) => {
      const p = seg.p, n = seg.nrm, L = seg[lane];
      ctx.beginPath();
      for (let i = 0; i < p.length / 2; i++) {
        const o = L[i] * sp, x = p[2 * i] + n[2 * i] * o, z = p[2 * i + 1] + n[2 * i + 1] * o;
        if (i) ctx.lineTo(x, z);
        else ctx.moveTo(x, z);
      }
    };
    const w = (seg) => (seg.u ? width : width * 1.25) * px;
    ctx.save();
    ctx.lineCap = ctx.lineJoin = 'round';
    // a dark casing under every line, then the colours (in reverse, so where lines share a track the
    // subways and the Yamanote Line end up on top); underground lines a little narrower and softer
    const dim = hi ? 0.16 : 1;
    ctx.strokeStyle = `rgba(14, 18, 26, ${hi ? 0.4 : 0.85})`;
    for (const l of this.lines)
      for (const seg of l.s) {
        if (!seen(seg.box)) continue;
        ctx.lineWidth = w(seg) + 2 * px;
        path(seg);
        ctx.stroke();
      }
    for (const l of [...this.lines].reverse()) {
      if (l.id === hi) continue;
      ctx.strokeStyle = l.c;
      for (const seg of l.s) {
        if (!seen(seg.box)) continue;
        ctx.globalAlpha = (seg.u ? 0.92 : 1) * dim;
        ctx.lineWidth = w(seg);
        path(seg);
        ctx.stroke();
      }
    }
    const pick = hi ? this.lines.find((l) => l.id === hi) : null;
    if (pick) {
      // the one picked out: wider, with a light edge, over everything
      ctx.globalAlpha = 1;
      for (const [style, extra] of [['rgba(255, 255, 255, 0.9)', 3], [pick.c, 0]]) {
        ctx.strokeStyle = style;
        for (const seg of pick.s) {
          if (!seen(seg.box)) continue;
          ctx.lineWidth = w(seg) * 1.5 + extra * px;
          path(seg);
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
    // stations: plain white circles, bigger where more lines meet
    const r0 = dot * px;
    for (const st of this.stations) {
      if (view && (st.sx < view[0] || st.sx > view[2] || st.sz < view[1] || st.sz > view[3])) continue;
      const on = !pick || st.lines.includes(pick);
      ctx.globalAlpha = on ? 1 : 0.25;
      const r = r0 * (st.l.length > 2 ? 1.45 : st.l.length > 1 ? 1.2 : 1) * (pick && on ? 1.15 : 1);
      ctx.beginPath();
      ctx.arc(st.sx, st.sz, r, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.lineWidth = 1.4 * px;
      ctx.strokeStyle = '#141a24';
      ctx.stroke();
    }
    ctx.restore();
  }

  // the nearest station within r metres of (x, z)
  stationAt(x, z, r) {
    let best = null, bd = r * r;
    for (const st of this.stations) {
      const d = (st.sx - x) ** 2 + (st.sz - z) ** 2;
      if (d < bd) { bd = d; best = st; }
    }
    return best;
  }

  // the legend: every line, by group
  groups() {
    const out = Object.fromEntries(GROUPS.map((g) => [g, []]));
    for (const l of this.lines) out[groupOf(l)].push(l);
    return GROUPS.map((g) => ({ key: g, lines: out[g] })).filter((g) => g.lines.length);
  }
}
