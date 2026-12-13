// Long work in steps: a generator that yields wherever it may pause, so that a district can be built between
// frames (district.js _steps, main.js frameSlice) while the same work still runs whole where nothing waits
// (at boot, in the tools).
//
//   const due = pauses()   due(): true once about `ms` of work has gone by since the work last went on;
//                          the caller then yields (if (due()) yield 'what';). The clock starts again at the
//                          first call after the pause, so the time spent waiting is not counted.
//   whole(gen)             runs a generator through at once and returns its value
//   stepped(gen, slice)    the same between frames: await slice() at each yield (async)
//
// A pause never changes what is built: the work goes on from where it stopped, in the same order. What the
// work reads must not change while it waits (the callers' inputs are their own, or never changed).
export function pauses(ms = 3) {
  let t = null;
  return () => {
    const now = performance.now();
    if (t === null) { t = now; return false; }
    if (now - t < ms) return false;
    t = null;
    return true;
  };
}
export function whole(gen) {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}
export async function stepped(gen, slice) {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
    await slice();
  }
}
