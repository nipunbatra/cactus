// A small text-only LLM in the browser (Transformers.js + ONNX Runtime Web, WebGPU when available).
// It never sees pixels: it only reads Mirage's record, as in Cactus's Qwen3-0.6B experiment.
import { AutoTokenizer, AutoModelForCausalLM, TextStreamer, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

env.allowLocalModels = false;

export const MODELS = {
  "qwen3-0.6b": { id: "onnx-community/Qwen3-0.6B-ONNX", label: "Qwen3-0.6B", mb: 570, think: true },
  "smollm2-360m": { id: "HuggingFaceTB/SmolLM2-360M-Instruct", label: "SmolLM2-360M-Instruct", mb: 273 },
};

let cur = null; // { key, tok, model, device, dtype }
let safe = false; // true: never use fp16 arithmetic (set after a garbled q4f16 answer on this GPU)

async function pickDevice() {
  try {
    if (safe) return { device: navigator.gpu && (await navigator.gpu.requestAdapter()) ? "webgpu" : "wasm", dtype: "q4" };
    if (!navigator.gpu) return { device: "wasm", dtype: "q4" };
    const a = await navigator.gpu.requestAdapter();
    if (!a) return { device: "wasm", dtype: "q4" };
    return { device: "webgpu", dtype: a.features.has("shader-f16") ? "q4f16" : "q4" };
  } catch { return { device: "wasm", dtype: "q4" }; }
}

async function load(key) {
  if (cur?.key === key) return cur;
  if (cur) { try { await cur.model.dispose(); } catch {} cur = null; }
  const spec = MODELS[key];
  if (!spec) throw new Error(`Unknown model ${key}`);
  const { device, dtype } = await pickDevice();
  const t0 = performance.now();
  const files = {};
  const progress_callback = (p) => {
    if (p.status === "progress" && p.file) {
      files[p.file] = { l: p.loaded, t: p.total };
      let l = 0, t = 0;
      for (const f of Object.values(files)) { l += f.l || 0; t += f.t || 0; }
      self.postMessage({ type: "progress", loaded: l, total: t, file: p.file });
    }
  };
  const tok = await AutoTokenizer.from_pretrained(spec.id, { progress_callback });
  const model = await AutoModelForCausalLM.from_pretrained(spec.id, { dtype, device, progress_callback });
  cur = { key, tok, model, device, dtype };
  self.postMessage({ type: "ready", key, device, dtype, ms: performance.now() - t0, label: spec.label });
  return cur;
}

// Half-precision (q4f16) kernels overflow on some GPUs and the model emits one token over and over
// ("#index #index …", "**u **u …"). Detect that, switch this browser to full-precision q4, and re-ask.
const degenerate = (s) => {
  const w = s.split(/\s+/).filter(Boolean);
  if (/(\S{1,12})(\s+\1){5,}/.test(s)) return true;
  if (w.length >= 8) { const m = new Map(); for (const x of w) m.set(x, (m.get(x) || 0) + 1); if (Math.max(...m.values()) / w.length > 0.5) return true; }
  return false;
};

async function generate(data) {
  const r = await generateOnce(data);
  // The client restarts a fresh worker in full precision (frees the GPU/Wasm memory) and re-asks.
  if (degenerate(r.text) && r.dtype === "q4f16") self.postMessage({ type: "safe-mode", id: data.id, garbled: r.text });
  else self.postMessage({ type: "result", id: data.id, ...r });
}

async function generateOnce({ id, key, messages, maxTokens }) {
  const { tok, model, device, dtype } = await load(key);
  const spec = MODELS[key];
  const inputs = tok.apply_chat_template(messages, { add_generation_prompt: true, return_dict: true, enable_thinking: false });
  const promptTokens = inputs.input_ids.dims.at(-1);
  let text = "", first = 0, n = 0;
  const t0 = performance.now();
  const streamer = new TextStreamer(tok, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (s) => {
      if (!first) first = performance.now();
      n++;
      text += s;
      self.postMessage({ type: "token", id, text: clean(text) });
    },
  });
  await model.generate({ ...inputs, max_new_tokens: maxTokens || 64, do_sample: false, streamer });
  const ms = performance.now() - t0;
  return { text: clean(text), ms, ttft: first ? first - t0 : ms, promptTokens, newTokens: n, model: spec.label, device, dtype };
}

// Qwen3 may still emit an (empty) think block; drop it.
const clean = (s) => s.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trim();

let q = Promise.resolve();
self.onmessage = ({ data }) => {
  q = q.then(async () => {
    try {
      if (data.type === "safe") safe = true;
      else if (data.type === "load") await load(data.key);
      else if (data.type === "generate") await generate(data);
    } catch (e) {
      self.postMessage({ type: "error", id: data.id, message: String(e?.message || e) });
    }
  });
};
