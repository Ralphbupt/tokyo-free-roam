// The frame-rate cap's schedule (settings.js skipFrame): which of the display's frames to draw.
//
//   const due = pacer();
//   due(t, interval)   true: draw this frame. t: the frame's time (requestAnimationFrame's timestamp, ms),
//                      interval: ms between frames under the cap (1000 / cap)
//
// A frame is drawn when its time has come, give or take `tolerance` ms; the next one is then due an interval
// later. Kept on a schedule rather than measured from the last frame drawn: one frame late does not make the
// next, on time, look early (and be dropped). The next is due no earlier than now (after a frame missed, the
// next display frame is drawn; a schedule left far behind is not made up with a burst) and at most an interval
// and half the tolerance from now, so a display a little faster than the cap (60.05 Hz) never drifts ahead of
// the schedule until it skips a frame. (Not a whole interval: frames drawn up to the tolerance early would then
// pull the schedule forward, 62 frames a second at 144 Hz.)
export function pacer(tolerance = 2) {
  let due = -Infinity;
  return (t, interval) => {
    if (t < due - tolerance) return false;
    const next = due === -Infinity ? t + interval : due + interval;
    due = Math.min(Math.max(next, t), t + interval + tolerance / 2);
    return true;
  };
}
