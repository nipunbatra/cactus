// Main-thread client for the small LLM worker + the prompt that turns a Mirage record into text.
import { countsByName } from "./views.js";

export const MODEL_CHOICES = [
  ["qwen3-0.6b", "Qwen3-0.6B · 570 MB (the model in Cactus's experiment)"],
  ["smollm2-360m", "SmolLM2-360M-Instruct · 273 MB (lightest)"],
];

const listeners = new Set();
export const status = { phase: "idle", key: null, loaded: 0, total: 0, device: null, dtype: null, error: null, label: "" };
const emit = () => listeners.forEach((f) => f({ ...status }));
export const onStatus = (f) => { listeners.add(f); f({ ...status }); return () => listeners.delete(f); };

let worker = null, nextId = 1;
const pending = new Map();
function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./llm.worker.js", import.meta.url), { type: "module" });
  if (safeMode()) worker.postMessage({ type: "safe" });
  worker.onmessage = ({ data }) => {
    if (data.type === "progress") { Object.assign(status, { phase: "loading", loaded: data.loaded, total: data.total }); emit(); }
    else if (data.type === "ready") { Object.assign(status, { phase: "ready", key: data.key, device: data.device, dtype: data.dtype, label: data.label, loadMs: data.ms, error: null }); emit(); }
    else if (data.type === "token") pending.get(data.id)?.onToken?.(data.text);
    else if (data.type === "safe-mode") {
      // Garbled q4f16 output: this GPU mishandles fp16. Restart in full precision and re-ask everything pending.
      try { localStorage.setItem("llm-safe", "1"); } catch {}
      const key = status.key;
      worker.terminate(); worker = null;
      Object.assign(status, { phase: "loading", loaded: 0, total: 0, safe: true }); emit();
      for (const [id, p] of pending) {
        p.retried = true;
        if (id === data.id) p.onToken?.("That answer came out garbled: this GPU mishandles half-precision maths. Reloading the model in full precision (about 920 MB, once) and asking again…");
        getWorker().postMessage({ type: "generate", id, key, messages: p.messages, maxTokens: p.maxTokens });
      }
    }
    else if (data.type === "result" || data.type === "error") {
      const p = pending.get(data.id);
      if (data.type === "error" && !p) { Object.assign(status, { phase: "error", error: data.message }); emit(); return; }
      pending.delete(data.id);
      if (status.phase === "running") { status.phase = "ready"; emit(); }
      data.type === "error" ? p.reject(new Error(data.message)) : p.resolve({ ...data, retried: p.retried || false });
    }
  };
  worker.onerror = (e) => { Object.assign(status, { phase: "error", error: e.message || "LLM worker failed" }); emit(); };
  return worker;
}

const safeMode = () => { try { return localStorage.getItem("llm-safe") === "1"; } catch { return false; } };

export function load(key) {
  if (status.key === key && status.phase !== "error" && status.phase !== "idle") return;
  Object.assign(status, { phase: "loading", key, loaded: 0, total: 0, error: null });
  emit();
  getWorker().postMessage({ type: "load", key });
}

export function chat(key, messages, { onToken, maxTokens = 64 } = {}) {
  const id = nextId++;
  if (status.key !== key) load(key);
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onToken, messages, maxTokens });
    getWorker().postMessage({ type: "generate", id, key, messages, maxTokens });
    if (status.phase === "ready") { status.phase = "running"; emit(); }
  });
}

// ---------------- prompt ----------------
function where(b) {
  if (!b) return "";
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  const h = cx < 333 ? "left" : cx > 666 ? "right" : "centre";
  const v = cy < 333 ? "top" : cy > 666 ? "bottom" : "middle";
  return v === "middle" && h === "centre" ? "centre" : `${v}-${h}`;
}

/** A compact, faithful text rendering of Mirage's JSON (masks dropped, boxes as coarse positions). */
export function recordText(r, form = null) {
  if (!r) return "(no record)";
  const lines = [];
  if (r.scene) lines.push("SCENE: " + Object.entries(r.scene).map(([k, v]) => `${k.replace(/_/g, " ")}=${v}`).join("; "));
  const groups = new Map();
  for (const o of r.objects || []) {
    const g = groups.get(o.name) || { n: 0, attrs: new Set(), pos: [] };
    g.n++;
    for (const v of Object.values(o.description || {})) if (typeof v === "string") g.attrs.add(v);
    if (g.pos.length < 3) g.pos.push(where(o.bbox));
    groups.set(o.name, g);
  }
  if (groups.size) {
    lines.push(`OBJECTS DETECTED (${r.objects.length} boxes):`);
    for (const [name, g] of groups) lines.push(`- ${name}: ${g.n} detected${g.attrs.size ? "; " + [...g.attrs].slice(0, 4).join(", ") : ""}; at ${[...new Set(g.pos)].join(", ")}`);
  } else lines.push("OBJECTS: none detected");
  const text = (r.text || []).map((t) => t.string).filter(Boolean);
  lines.push(text.length ? "TEXT READ (OCR): " + text.map((s) => `"${s}"`).join(" | ") : "TEXT READ (OCR): none");
  const nm = new Map((r.objects || []).map((o) => [o.id, o.name]));
  const rels = (r.relations || []).map((x) => `${nm.get(x.subject) || "?"} ${x.predicate} ${nm.get(x.object) || "?"}`).filter((s) => !s.includes("?"));
  if (rels.length) lines.push("RELATIONS: " + rels.join("; "));
  if (form && Object.keys(form).length) {
    lines.push("CHECKS: " + Object.entries(form).map(([k, v]) => `${k}=${v.value ?? "unsure"}${v.probabilities && v.value != null ? ` (${Math.round((v.probabilities[v.value] || 0) * 100)}%)` : ""}`).join("; "));
  }
  return lines.join("\n");
}

export const SYSTEM_PROMPT =
  "You answer questions about a photo you cannot see. A small vision model looked at the photo and wrote the record below: " +
  "the scene, every object it detected with how many it found, the text it read, and a few checks. " +
  "Answer in one short sentence using the record. For 'how many' questions, use the detected count. " +
  "Only if the record has nothing related, say the record doesn't show it.";

export function messagesFor(record, question, key) {
  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: `RECORD\n${record}\n\nQUESTION: ${question}${key?.startsWith("qwen3") ? " /no_think" : ""}` },
  ];
}

export function approxTokens(s) { return Math.round(s.length / 3.6); }
export { countsByName };
