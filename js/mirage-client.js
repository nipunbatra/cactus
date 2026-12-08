// Main-thread client for the Mirage worker. One shared worker for the whole page.
const listeners = new Set();
let worker = null;
let nextId = 1;
const pending = new Map();
let everReady = false;

// One call per worker: in Chrome the first cactus_describe in a worker is ~4x faster than
// later ones (see mirage.worker.js). After each call we retire the worker and immediately
// warm a fresh one from Cache Storage (~0.15 s), so the next call is fast too.
// A spare that sits idle for more than a few seconds gets slow too (~1.5 s → ~7 s per call in Chrome
// on macOS, probably a lower thread priority), so a spare older than SPARE_MS is replaced at call time.
const SPARE_MS = 4000;
let bornAt = 0;
function retire() {
  if (!worker) return;
  worker.terminate();
  worker = null;
  getWorker().postMessage({ type: "load" });
}
function freshIfStale() {
  if (worker && everReady && pending.size === 0 && performance.now() - bornAt > SPARE_MS) {
    worker.terminate();
    worker = null;
  }
}

export const status = { phase: "idle", label: "", received: 0, total: 0, loadMs: 0, error: null };

function emit() { for (const fn of listeners) fn({ ...status }); }
export function onStatus(fn) { listeners.add(fn); fn({ ...status }); return () => listeners.delete(fn); }

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./mirage.worker.js", import.meta.url));
  bornAt = performance.now();
  const parts = {};
  worker.onmessage = ({ data }) => {
    if (data.type === "progress") {
      if (everReady) return; // silent re-warm
      parts[data.label] = { r: data.received, t: data.total || data.received };
      let r = 0, t = 0;
      for (const p of Object.values(parts)) { r += p.r; t += p.t; }
      Object.assign(status, { phase: "loading", label: data.label, received: r, total: Math.max(t, 23e6), cached: data.cached });
      emit();
    } else if (data.type === "ready") {
      bornAt = performance.now();
      if (everReady) { if (status.phase === "loading") { status.phase = "ready"; emit(); } return; }
      everReady = true;
      Object.assign(status, { phase: "ready", loadMs: data.ms, error: null });
      emit();
    } else if (data.type === "running") {
      Object.assign(status, { phase: "running" });
      emit();
    } else if (data.type === "result" || data.type === "error") {
      const p = pending.get(data.id);
      if (data.type === "error" && !p) { Object.assign(status, { phase: "error", error: data.message }); emit(); return; }
      if (!p) return;
      pending.delete(data.id);
      if (status.phase === "running") { status.phase = "ready"; emit(); }
      retire();
      if (data.type === "error") p.reject(new Error(data.message));
      else p.resolve(data);
    }
  };
  worker.onerror = (e) => { Object.assign(status, { phase: "error", error: e.message || "Worker failed" }); emit(); };
  return worker;
}

/** Terminate the worker; the next call starts a fresh engine (weights come from Cache Storage). */
export function restart() {
  if (!worker) return;
  worker.terminate();
  worker = null;
  for (const p of pending.values()) p.reject(new Error("Engine restarted"));
  pending.clear();
  Object.assign(status, { phase: "idle" });
  emit();
}

export function preload() {
  if (status.phase === "idle") { status.phase = "loading"; emit(); }
  getWorker().postMessage({ type: "load" });
}

export const isReady = () => status.phase === "ready" || status.phase === "running";

/** Downscale any drawable to fit maxSide and return packed RGB. */
export function toRGB(source, maxSide = 768) {
  const sw = source.videoWidth || source.naturalWidth || source.width;
  const sh = source.videoHeight || source.naturalHeight || source.height;
  const s = Math.min(1, maxSide / Math.max(sw, sh));
  const width = Math.max(1, Math.round(sw * s));
  const height = Math.max(1, Math.round(sh * s));
  const c = new OffscreenCanvas(width, height);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, width, height);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2]; }
  return { rgb, width, height };
}

/**
 * Run Mirage. `source` is an <img>, <video>, <canvas> or ImageBitmap.
 * opts: { options: {...cactus_describe options}, language, keywords, maxSide }
 */
export function describe(source, opts = {}) {
  const { rgb, width, height } = toRGB(source, opts.maxSide || 768);
  const run = () => new Promise((resolve, reject) => {
    const id = nextId++;
    if (status.phase === "idle") { status.phase = "loading"; emit(); }
    freshIfStale();
    pending.set(id, { resolve, reject });
    getWorker().postMessage(
      { type: "describe", id, rgb, width, height, options: opts.options || {}, language: opts.language, keywords: opts.keywords },
      [rgb.buffer]
    );
  }).then((d) => ({ ...d, width, height }));
  // Calls run one at a time (each worker serves exactly one describe). Background calls
  // (opts.background) wait until no foreground call is queued, so a new image never waits behind them.
  return new Promise((resolve, reject) => {
    queues[opts.background ? "lo" : "hi"].push(() => run().then(resolve, reject));
    pump();
  });
}
const queues = { hi: [], lo: [] };
let busy = false;
function pump() {
  if (busy) return;
  const job = queues.hi.shift() || queues.lo.shift();
  if (!job) return;
  busy = true;
  job().finally(() => { busy = false; pump(); });
}

export const DEFAULT_OPTIONS = {
  sections: ["scene", "objects", "text", "relations", "reasoning"],
  fields: ["bbox", "score", "description", "mask"],
  mask_format: "polygons",
};
