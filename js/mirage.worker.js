// Mirage in a Web Worker.
// Loads the official Cactus WebAssembly engine and the 2-bit Mirage weights from
// Hugging Face (pinned revisions, SHA-256 checked engine), caches them with the
// Cache API so the second visit is instant, and runs cactus_describe off the main thread.
"use strict";

const ENGINE_BASE =
  "https://huggingface.co/Cactus-Compute/cactus/resolve/1a028f5a3972b67dd8d8752f882113d475e7ec4c/releases/4.0.0/wasm";
const MIRAGE_BASE =
  "https://huggingface.co/Cactus-Compute/mirage/resolve/76c1e9e53381aca8fc3843c636216c96ff220122";
const ENGINE_JS = { url: `${ENGINE_BASE}/cactus.js`, sha: "bb61bcf0c48712bfb9cd0ade8f0748889dfde9944ac308220f42afbc605f82bc" };
const ENGINE_WASM = { url: `${ENGINE_BASE}/cactus.wasm`, sha: "4198b30795ded7739fe6c9e80bf26d5a844767c081574d40c8dc0487cde8b4b6" };
const MODEL = { url: `${MIRAGE_BASE}/mirage.cact`, sha: null };
const CACHE_NAME = "mirage-explorer-v1";
const OUTPUT_CAPACITY = 16 * 1024 * 1024;

let state = null; // { engine, output }
let loading = null;

async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function fetchBytes({ url, sha }, label, onProgress) {
  let cache = null;
  try { cache = await caches.open(CACHE_NAME); } catch (_) { /* private mode */ }
  if (cache) {
    const hit = await cache.match(url);
    if (hit) {
      const bytes = new Uint8Array(await hit.arrayBuffer());
      onProgress?.(label, bytes.length, bytes.length, true);
      return bytes;
    }
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download of ${label} failed (HTTP ${response.status})`);
  const total = Number(response.headers.get("Content-Length")) || 0;
  let bytes;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      onProgress?.(label, received, total, false);
    }
    bytes = new Uint8Array(received);
    let o = 0;
    for (const c of chunks) { bytes.set(c, o); o += c.length; }
  } else {
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  if (sha) {
    const actual = await sha256(bytes);
    if (actual !== sha) throw new Error(`Checksum mismatch for ${label}`);
  }
  if (cache) {
    try { await cache.put(url, new Response(bytes, { headers: { "Content-Type": "application/octet-stream" } })); } catch (_) {}
  }
  return bytes;
}

function progress(label, received, total, cached) {
  self.postMessage({ type: "progress", label, received, total, cached });
}

// Note: the page's client retires this worker after every call. In Chrome, the first
// cactus_describe in a worker takes ~1.5 s, but later calls in the same worker take ~6 s,
// even on a fresh engine instance (cactus_reset doesn't help) — it behaves like a V8 Wasm
// tier-up effect. A fresh worker from Cache Storage costs ~0.15 s, so one call per worker wins.
let bytes = null; // { wasm, model, compiled }

async function instantiate() {
  const engine = await self.createCactus({ wasmBinary: bytes.wasm });
  const ptr = engine._malloc(bytes.model.length);
  if (!ptr) throw new Error("Not enough browser memory for the model");
  engine.HEAPU8.set(bytes.model, ptr);
  if (engine._cactus_load(ptr, BigInt(bytes.model.length)) < 0) {
    engine._free(ptr);
    throw new Error("The model could not be loaded");
  }
  const output = engine._malloc(OUTPUT_CAPACITY);
  if (!output) throw new Error("Not enough browser memory for the output buffer");
  return { engine, output };
}

async function load() {
  const t0 = performance.now();
  const [src, wasm, model] = await Promise.all([
    fetchBytes(ENGINE_JS, "engine (cactus.js)", progress),
    fetchBytes(ENGINE_WASM, "engine (cactus.wasm)", progress),
    fetchBytes(MODEL, "weights (mirage.cact)", progress),
  ]);
  const blobUrl = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
  try { self.importScripts(blobUrl); } finally { URL.revokeObjectURL(blobUrl); }
  bytes = { wasm, model };
  const inst = await instantiate();
  const ms = performance.now() - t0;
  self.postMessage({
    type: "ready",
    ms,
    bytes: { engine: wasm.length + src.length, model: model.length },
    models: inst.engine._cactus_models(),
  });
  return inst;
}

function ensure() {
  if (state) return Promise.resolve(state);
  if (!loading) {
    loading = (bytes ? instantiate() : load()).then((s) => (state = s)).catch((e) => { loading = null; throw e; });
  }
  return loading;
}

async function describe(msg) {
  const { id, rgb, width, height } = msg;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 1024 || height > 1024 ||
      rgb.length !== width * height * 3) {
    throw new Error("Invalid image dimensions (max 1024×1024)");
  }
  const { engine, output } = await ensure();
  const input = engine._malloc(rgb.byteLength);
  if (!input) throw new Error("The image exceeds available browser memory");
  try {
    engine.HEAPU8.set(rgb, input);
    self.postMessage({ type: "running", id });
    const options = JSON.stringify(msg.options || {});
    const language = msg.language || null;
    const keywords = Array.isArray(msg.keywords) && msg.keywords.length ? msg.keywords.join("\n") : (msg.keywords || null);
    const t = performance.now();
    const code = engine.ccall(
      "cactus_describe", "number",
      ["number", "number", "number", "string", "string", "string", "number", "number"],
      [input, width, height, options, language, keywords, output, OUTPUT_CAPACITY]
    );
    const ms = performance.now() - t;
    if (code < 0) {
      const err = engine.ccall("cactus_last_error", "number", [], []);
      throw new Error(engine.UTF8ToString(err) || "Image analysis failed");
    }
    const text = engine.UTF8ToString(output);
    return { result: JSON.parse(text), ms, raw: text.length };
  } finally {
    engine._free(input);
  }
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  if (data.type === "load") {
    queue = queue.then(() => ensure().catch((e) => self.postMessage({ type: "error", id: data.id, message: String(e.message || e) })));
    return;
  }
  if (data.type === "describe") {
    queue = queue.then(async () => {
      try {
        const out = await describe(data);
        self.postMessage({ type: "result", id: data.id, ...out });
      } catch (e) {
        self.postMessage({ type: "error", id: data.id, message: String(e.message || e) });
      }
    });
  }
};
