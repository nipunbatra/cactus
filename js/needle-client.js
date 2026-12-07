// Client for the Needle worker. Same one-call-per-worker pattern as mirage-client.js.
const listeners = new Set();
let worker = null, nextId = 1, everReady = false, chain = Promise.resolve();
const pending = new Map();
export const status = { phase: "idle", received: 0, total: 0, loadMs: 0, error: null };
const emit = () => listeners.forEach((f) => f({ ...status }));
export const onStatus = (f) => { listeners.add(f); f({ ...status }); return () => listeners.delete(f); };

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./needle.worker.js", import.meta.url));
  const parts = {};
  worker.onmessage = ({ data }) => {
    if (data.type === "progress") {
      if (everReady) return;
      parts[data.label] = { r: data.received, t: data.total || data.received };
      let r = 0, t = 0;
      for (const p of Object.values(parts)) { r += p.r; t += p.t; }
      Object.assign(status, { phase: "loading", received: r, total: Math.max(t, 36.6e6) });
      emit();
    } else if (data.type === "ready") {
      if (!everReady) { everReady = true; status.loadMs = data.ms; }
      if (status.phase === "loading" || status.phase === "idle") { status.phase = "ready"; emit(); }
    } else if (data.type === "running") {
      status.phase = "running"; emit();
    } else {
      const p = pending.get(data.id);
      if (!p) { if (data.type === "error") { Object.assign(status, { phase: "error", error: data.message }); emit(); } return; }
      pending.delete(data.id);
      status.phase = "ready"; emit();
      worker.terminate(); worker = null; getWorker().postMessage({ type: "load" });
      data.type === "error" ? p.reject(new Error(data.message)) : p.resolve(data);
    }
  };
  return worker;
}

export function preload() { if (status.phase === "idle") { status.phase = "loading"; emit(); } getWorker().postMessage({ type: "load" }); }

/** tools: array of JSON-schema tools; system: facts string/JSON; query: request text. */
export function run(tools, query, system = "", maxTokens = 384) {
  const go = () => new Promise((resolve, reject) => {
    const id = nextId++;
    if (status.phase === "idle") { status.phase = "loading"; emit(); }
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ type: "run", id, tools: JSON.stringify(tools), system: typeof system === "string" ? system : JSON.stringify(system), query, maxTokens });
  });
  const p = chain.then(go, go);
  chain = p.catch(() => {});
  return p;
}
