// The map's worker: fetches, unpacks and draws the map's pieces off the game's thread (src/map-engine.js).
import { MapEngine } from './map-engine.js';

const engine = new MapEngine(
  (msg, transfer) => postMessage(msg, transfer || []),
  (w, h) => new OffscreenCanvas(w, h),
  (cv) => cv.transferToImageBitmap(),
);
onmessage = (e) => engine.onMessage(e.data);
