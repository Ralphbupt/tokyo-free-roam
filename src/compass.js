// The HUD's compass: a strip of ticks and bearings that slides as the view turns, a reading in the middle
// (main.js calls update() every frame with the camera's bearing). The points' names come from i18n.js.
import { t, onLang } from './i18n.js';

const PX = 3; // pixels per degree
const SPAN = [-180, 540]; // degrees drawn (wide enough that any bearing has the strip on both sides)

export function createCompass(root) {
  const strip = root.querySelector('.cp-strip');
  const read = root.querySelector('.cp-read');
  const marks = [];
  function build() {
    const names = t('hud.compass').split(' '); // N NE E SE S SW W NW
    const out = [];
    marks.length = 0;
    for (let d = SPAN[0]; d <= SPAN[1]; d += 5) {
      const b = ((d % 360) + 360) % 360, x = (d - SPAN[0]) * PX;
      const tick = document.createElement('i');
      tick.className = b % 45 === 0 ? 'cp-t cp-major' : b % 15 === 0 ? 'cp-t cp-mid' : 'cp-t';
      tick.style.left = `${x}px`;
      out.push(tick);
      if (b % 45 === 0) {
        const s = document.createElement('b');
        s.className = b % 90 === 0 ? 'cp-n cp-card' : 'cp-n';
        s.textContent = names[b / 45];
        s.style.left = `${x}px`;
        out.push(s);
      } else if (b % 15 === 0) {
        const s = document.createElement('span');
        s.className = 'cp-n cp-deg';
        s.textContent = b;
        s.style.left = `${x}px`;
        out.push(s);
      }
    }
    strip.replaceChildren(...out);
  }
  build();
  onLang(build);
  let shown = null;
  return {
    // bearing: degrees, 0 north, clockwise
    update(bearing) {
      const b = ((bearing % 360) + 360) % 360;
      const w = root.clientWidth;
      if (!w) return; // (hidden)
      strip.style.transform = `translateX(${(w / 2 - (b - SPAN[0]) * PX).toFixed(1)}px)`;
      const r = Math.round(b) % 360;
      if (r !== shown) {
        shown = r;
        read.textContent = `${String(r).padStart(3, '0')}°`;
      }
    },
  };
}
