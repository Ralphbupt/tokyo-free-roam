// What the graphics card is, and how long it really spends on a frame.
//
//   gpuClass(gl?)        'discrete' | 'laptop' | 'apple' | 'integrated' | 'software' | 'unknown', from the
//                        renderer's name (WEBGL_debug_renderer_info). Used only to choose a starting quality
//                        preset (and sent with feedback). gpuClass.wasHigh: whether the rule before settings
//                        version 7 started this card at 高 (Apple Pro/Max chips, laptop GeForces): settings.js
//   atlasUrl(url)        the URL to fetch a texture atlas from (WebP in the built game)
//   gpuTimer(renderer)   { begin(), end(), ms }: the GPU time of the work between begin() and end(), from
//                        EXT_disjoint_timer_query_webgl2 where the browser has it (Chrome on desktop; not
//                        Safari or Firefox), a few frames late; ms is null where it has not.
//
// The frame-rate keeper in main.js (quality) uses the GPU time to tell a slow graphics card from a slow
// processor: drawing fewer pixels only helps the first.

// The production build (tools/dist-plugin.mjs) also writes every texture atlas as lossless WebP: the same
// pixels, a third smaller to download. The built game asks for those; the dev server (and so every tool)
// for the PNGs the tools write.
export const atlasUrl = (url) => (import.meta.env?.PROD ? url.replace(/\.png$/, '.webp') : url);

let cached = null;
export function gpuClass(gl = null) {
  if (cached) return cached;
  let name = '';
  try {
    const own = !gl;
    gl ||= document.createElement('canvas').getContext('webgl2');
    const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
    name = String((info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) || (gl && gl.getParameter(gl.RENDERER)) || '');
    if (own) gl?.getExtension('WEBGL_lose_context')?.loseContext(); // (a throwaway context: let it go at once)
  } catch { /* no WebGL */ }
  const n = name.toLowerCase();
  if (/swiftshader|llvmpipe|softpipe|software|basic render/.test(n)) cached = 'software';
  // Apple, every chip: Pro and Max ones are fast, but in a laptop (most of them) 高 at 60 frames a second
  // runs the fans, and the picture at 中 on a Retina screen is still drawn above the window's own pixels
  else if (/apple/.test(n)) cached = 'apple';
  else if (/intel|uhd|iris|hd graphics|mali|adreno|powervr|videocore|radeon\(tm\) graphics|radeon graphics|vega \d+ graphics|radeon \d{3}m/.test(n)) cached = 'integrated';
  // a laptop's own GeForce or Radeon: fast, and loud
  else if (/(nvidia|geforce|rtx|gtx|radeon).*(laptop|max-q|mobile|\d{3,4}m\b)/.test(n)) cached = 'laptop';
  else if (/nvidia|geforce|quadro|rtx|gtx|radeon|amd/.test(n)) cached = 'discrete';
  else cached = 'unknown';
  // (before settings version 7: Apple M Pro/Max/Ultra counted as discrete, "Apple GPU" as unknown, laptop
  // cards as discrete; all of them started at 高)
  gpuClass.wasHigh = cached === 'laptop' || (cached === 'apple' && (/apple m\d+ (pro|max|ultra)/.test(n) || /^apple gpu$/.test(n)));
  return cached;
}

// On a first visit, once the city runs: if even the lowest step of the frame-rate keeper (main.js quality)
// is slow for a few seconds, the next preset down is chosen (setPreset, settings.js), at most twice, and not
// once the player has picked a preset themselves. quality.typical: its last typical frame time (ms).
export function autoTune({ quality, settings, setPreset, onSettings, busy = () => false, key = 'tokyo-perf-tuned' }) {
  const ORDER = ['ultra', 'high', 'medium', 'low', 'perf'];
  let done = false;
  try { done = localStorage.getItem(key) === '1'; } catch { /* private window */ }
  if (done || !setPreset) return;
  const finish = () => {
    done = true;
    try { localStorage.setItem(key, '1'); } catch { /* private window */ }
  };
  let ours = settings().graphics.preset, slow = 0, steps = 0, ran = 0, seen = quality.measured || 0;
  onSettings((s) => { if (!done && s.graphics.preset !== ours) finish(); }); // the player chose
  const timer = setInterval(() => {
    if (done) return clearInterval(timer);
    // (only on fresh measurements of the game's own frames: not while hidden, or while a recording draws)
    if (document.hidden || busy() || (quality.measured || 0) === seen) return;
    seen = quality.measured;
    ran++;
    const g = settings().graphics, cap = g.powerSave ? Math.min(g.fpsCap || 30, 30) : g.fpsCap, budget = Math.max(1000 / 60, cap ? 1000 / cap : 0);
    slow = !quality.lower() && quality.typical > budget * 1.8 ? slow + 1 : 0;
    const next = ORDER[ORDER.indexOf(ours) + 1];
    if (slow >= 4 && next && steps < 2) {
      steps++;
      slow = 0;
      ours = next;
      setPreset(next);
    }
    if (ran > 45) finish(); // 45 seconds of play decide it
  }, 1000);
}

export function gpuTimer(renderer) {
  const gl = renderer.getContext();
  let ext = null;
  try { ext = gl.getExtension('EXT_disjoint_timer_query_webgl2'); } catch { /* none */ }
  const pending = [];
  let open = null, every = 0;
  const timer = {
    ms: null, // the last GPU time read back, in milliseconds
    available: !!ext,
    begin() {
      if (!ext || open || pending.length > 3 || every++ % 3) return; // one frame in three is plenty
      open = gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT, open);
    },
    end() {
      if (!open) return;
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      pending.push(open);
      open = null;
    },
    // read back what has finished (call once a frame, outside begin..end)
    poll() {
      if (!ext) return;
      const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
      while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
        const q = pending.shift();
        const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
        gl.deleteQuery(q);
        // (a clock that reads nothing is no clock: trust only plausible times)
        if (!disjoint && ns > 2e5) timer.ms = ns / 1e6;
      }
    },
  };
  return timer;
}
