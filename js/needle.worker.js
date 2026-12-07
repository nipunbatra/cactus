// Needle 3 (Cactus's 35 MB tool-calling model) in a Web Worker, on the same Cactus
// WebAssembly engine as Mirage. Pinned Hugging Face revisions; cached with Cache Storage.
"use strict";

const ENGINE_BASE =
  "https://huggingface.co/Cactus-Compute/cactus/resolve/1a028f5a3972b67dd8d8752f882113d475e7ec4c/releases/4.0.0/wasm";
const NEEDLE_BASE =
  "https://huggingface.co/Cactus-Compute/needle3/resolve/d6c7d6a2e9655505e0f8e23339356dd1705900eb";
const FILES = {
  js: { url: `${ENGINE_BASE}/cactus.js`, sha: "bb61bcf0c48712bfb9cd0ade8f0748889dfde9944ac308220f42afbc605f82bc" },
  wasm: { url: `${ENGINE_BASE}/cactus.wasm`, sha: "4198b30795ded7739fe6c9e80bf26d5a844767c081574d40c8dc0487cde8b4b6" },
  model: { url: `${NEEDLE_BASE}/needle3.cact`, sha: null },
};
const CACHE_NAME = "mirage-explorer-v1";
const OUT_CAP = 65536;

async function fetchBytes({ url, sha }, label) {
  let cache = null;
  try { cache = await caches.open(CACHE_NAME); } catch (_) {}
  const hit = cache && (await cache.match(url));
  if (hit) {
    const b = new Uint8Array(await hit.arrayBuffer());
    self.postMessage({ type: "progress", label, received: b.length, total: b.length, cached: true });
    return b;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download of ${label} failed (HTTP ${res.status})`);
  const total = Number(res.headers.get("Content-Length")) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    self.postMessage({ type: "progress", label, received, total });
  }
  const b = new Uint8Array(received);
  let o = 0;
  for (const c of chunks) { b.set(c, o); o += c.length; }
  if (sha) {
    const d = await crypto.subtle.digest("SHA-256", b);
    const hex = Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, "0")).join("");
    if (hex !== sha) throw new Error(`Checksum mismatch for ${label}`);
  }
  if (cache) try { await cache.put(url, new Response(b)); } catch (_) {}
  return b;
}

let ready = null;
function ensure() {
  if (!ready) {
    ready = (async () => {
      const t0 = performance.now();
      const [src, wasm, model] = await Promise.all([
        fetchBytes(FILES.js, "engine (cactus.js)"),
        fetchBytes(FILES.wasm, "engine (cactus.wasm)"),
        fetchBytes(FILES.model, "weights (needle3.cact)"),
      ]);
      const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
      try { self.importScripts(url); } finally { URL.revokeObjectURL(url); }
      const engine = await self.createCactus({ wasmBinary: wasm });
      const p = engine._malloc(model.length);
      if (!p) throw new Error("Not enough browser memory for Needle");
      engine.HEAPU8.set(model, p);
      if (engine._cactus_load(p, BigInt(model.length)) < 0) throw new Error("Needle could not be loaded");
      const out = engine._malloc(OUT_CAP);
      self.postMessage({ type: "ready", ms: performance.now() - t0 });
      return { engine, out };
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

async function run({ tools, system, query, maxTokens }) {
  const { engine, out } = await ensure();
  self.postMessage({ type: "running" });
  if (engine.ccall("cactus_init", "number", ["string", "string", "number"], [system || "", tools, 0]) < 0) {
    throw new Error(engine.UTF8ToString(engine.ccall("cactus_last_error", "number", [], [])) || "Needle could not initialise these tools");
  }
  const t = performance.now();
  const code = engine.ccall("cactus_complete", "number",
    ["string", "number", "number", "number", "number", "number"],
    [query, 0, 0, maxTokens || 384, out, OUT_CAP]);
  const ms = performance.now() - t;
  if (code < 0) throw new Error(engine.UTF8ToString(engine.ccall("cactus_last_error", "number", [], [])) || "Needle failed");
  return { result: JSON.parse(engine.UTF8ToString(out)), ms };
}

let q = Promise.resolve();
self.onmessage = ({ data }) => {
  q = q.then(async () => {
    try {
      if (data.type === "load") { await ensure(); return; }
      const r = await run(data);
      self.postMessage({ type: "result", id: data.id, ...r });
    } catch (e) {
      self.postMessage({ type: "error", id: data.id, message: String(e.message || e) });
    }
  });
};
