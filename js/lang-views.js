// ASK and ACT panels, shared by the explorer figures, the modal, the playground and their own sections.
import { esc } from "./views.js";
import { answer as ruleAnswer } from "./reader.js";
import * as llm from "./llm-client.js";
import * as needle from "./needle-client.js";
import { ASK, ACT, actPlan, groundCheck, TOOLS } from "./agents.js";

const langCache = new Map();
export function loadLang(id) {
  if (!langCache.has(id)) langCache.set(id, fetch(`examples/results/${id}--lang.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  return langCache.get(id);
}

export const fmtCall = (c) => c ? `${c.name}(${Object.entries(c.arguments || {}).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ")})` : "";
const sec = (ms) => (ms >= 1000 ? (ms / 1000).toFixed(1) + " s" : Math.round(ms) + " ms");
let defaultKey = "qwen3-0.6b";

function llmLoadNote() {
  const s = llm.status;
  if (s.phase === "loading") return `Downloading ${s.key} · ${(s.loaded / 1e6).toFixed(0)} / ${(s.total / 1e6 || 570).toFixed(0)} MB (cached after)`;
  if (s.phase === "ready" || s.phase === "running") return `${s.label} ready · ${s.device}/${s.dtype}`;
  if (s.phase === "error") return `LLM error: ${s.error}`;
  return "Live answers download the LLM once (WebGPU recommended), then run locally.";
}

/**
 * Render the ASK panel into el.
 * ctx: { id, result, form, baked (lang json or null), live (bool: result is a live run) }
 */
export function renderAsk(el, ctx) {
  const qs = ASK[ctx.id] || ["What is in this picture?", "Is there any text? What does it say?", "Where was this taken?"];
  const bakedQA = !ctx.live && ctx.baked?.ask?.qa ? ctx.baked.ask.qa : [];
  const record = llm.recordText(ctx.result, ctx.form);
  const tokens = llm.approxTokens(llm.SYSTEM_PROMPT + record);
  el.innerHTML = `
    <p class="small" style="margin:0 0 10px">A <b>text-only</b> LLM answers from Mirage's record. It never sees the pixels. The rule-based reader (0 parameters) answers the same questions for comparison.</p>
    <div class="qa-log" data-log style="max-height:none">${qs.map((q, i) => {
      const b = bakedQA.find((x) => x.q === q);
      const r = ruleAnswer(q, ctx.result);
      return `<div class="qa-q">${esc(q)}</div>
        <div class="qa-a" data-a="${i}">${b ? `<b>${esc(b.a)}</b><small>${esc(ctx.baked.ask.model)} · ${sec(b.ms)} on WebGPU · pre-computed</small>` : `<span class="muted">Not asked yet.</span> <button class="chip" data-askq="${i}" style="padding:2px 9px;font-size:12px">ask live</button>`}</div>
        <div class="qa-a" style="opacity:.75;font-size:13px">${esc(r.text)}<small>rules · ${esc(r.why)}</small></div>`;
    }).join("")}</div>
    <form data-form style="display:flex;gap:6px;margin-top:12px"><input type="text" data-q placeholder="Ask your own question…" aria-label="Your question"><button class="btn sm">Ask</button></form>
    <div class="form-row" style="display:flex;gap:8px;align-items:center;margin-top:8px;background:none;border:0;padding:0">
      <select data-model style="width:auto" aria-label="Language model">${llm.MODEL_CHOICES.map(([k, l]) => `<option value="${k}" ${k === defaultKey ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>
    </div>
    <p class="tiny muted" data-note style="margin:6px 0 0">${esc(llmLoadNote())}</p>
    <details style="margin-top:10px"><summary class="small">What the LLM reads (≈${tokens} tokens)</summary><pre class="json" style="white-space:pre-wrap;max-height:260px">${esc(llm.SYSTEM_PROMPT + "\n\nRECORD\n" + record)}</pre></details>`;
  const note = el.querySelector("[data-note]");
  const unsub = llm.onStatus(() => { if (!el.isConnected) return unsub(); note.textContent = llmLoadNote(); });
  const sel = el.querySelector("[data-model]");
  sel.addEventListener("change", () => (defaultKey = sel.value));
  const log = el.querySelector("[data-log]");
  const ask = async (q, target) => {
    const key = sel.value;
    target.innerHTML = `<span class="muted">thinking…</span>`;
    try {
      const res = await llm.chat(key, llm.messagesFor(record, q, key), { onToken: (t) => (target.innerHTML = `<b>${esc(t)}</b>`) });
      target.innerHTML = `<b>${esc(res.text)}</b><small>${esc(res.model)} · ${sec(res.ms)} · ${res.device}/${res.dtype} · live · ${res.promptTokens} prompt tokens</small>`;
    } catch (e) { target.innerHTML = `<span class="muted">LLM error: ${esc(e.message)}</span>`; }
  };
  el.querySelectorAll("[data-askq]").forEach((b) => b.addEventListener("click", () => ask(qs[+b.dataset.askq], b.closest(".qa-a"))));
  el.querySelector("[data-form]").addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = el.querySelector("[data-q]");
    const q = inp.value.trim();
    if (!q) return;
    inp.value = "";
    log.insertAdjacentHTML("beforeend", `<div class="qa-q">${esc(q)}</div><div class="qa-a" data-new></div><div class="qa-a" style="opacity:.75;font-size:13px">${esc(ruleAnswer(q, ctx.result).text)}<small>rules</small></div>`);
    const t = [...log.querySelectorAll("[data-new]")].at(-1);
    t.removeAttribute("data-new");
    ask(q, t);
  });
}

/** One rendered pipeline trace for ACT. */
function traceHTML(plan, res) {
  const steps = [];
  steps.push(`<li><span class="step-n">1</span><div><b>Mirage decides whether</b><div class="small">${plan.gate.go ? "✓" : "✗"} ${esc(plan.gate.why)}</div></div></li>`);
  if (!plan.gate.go) {
    steps.push(`<li><span class="step-n">2</span><div><b>No action</b><div class="small muted">The gate is closed, so nothing is sent to Needle. A cautious agent does nothing when the eyes are unsure.</div></div></li>`);
    return `<ol class="trace">${steps.join("")}</ol>`;
  }
  steps.push(`<li><span class="step-n">2</span><div><b>Request to Needle</b><div class="mono small">“${esc(plan.request)}”</div></div></li>`);
  if (res) {
    const r = res.result || res;
    const call = r.function_calls?.[0];
    const sup = r.suppressed_calls?.[0];
    const conf = r.confidence != null ? r.confidence.toFixed(2) : "?";
    if (call) steps.push(`<li><span class="step-n">3</span><div><b>Needle decides how</b> <span class="tag">confidence ${conf}</span><div class="call">${esc(fmtCall(call))}</div>${r.function_calls.length > 1 ? `<div class="tiny muted">+ ${r.function_calls.slice(1).map(fmtCall).map(esc).join(", ")}</div>` : ""}</div></li>`);
    else if (sup) steps.push(`<li><span class="step-n">3</span><div><b>Needle withheld the call</b> <span class="tag">confidence ${conf}</span><div class="call muted" style="text-decoration:line-through">${esc(fmtCall(sup))}</div><div class="tiny muted">Calls under 0.1 confidence, or ones the request doesn't support, are suppressed: show them to a person to confirm.</div></div></li>`);
    else steps.push(`<li><span class="step-n">3</span><div><b>Needle made no call</b><div class="small muted">${esc(r.reasoning || "")}</div></div></li>`);
    const g = res.ground ?? (call && plan.ground ? groundCheck(plan, call) : null);
    if (g) steps.push(`<li><span class="step-n">4</span><div><b>Grounding check</b><div class="small">${g.ok ? "✓" : "✗"} ${esc(g.why)}</div></div></li>`);
  } else steps.push(`<li><span class="step-n">3</span><div><b>Needle decides how</b><div class="small muted">Press “Run Needle live”.</div></div></li>`);
  return `<ol class="trace">${steps.join("")}</ol>`;
}

/**
 * Render the ACT panel.
 * ctx: { id, result, form, baked, live, customTools?, customInstruction? }
 */
export function renderAct(el, ctx) {
  const def = ACT[ctx.id];
  if (!def && !ctx.custom) {
    el.innerHTML = `<p class="muted">No action defined for this example. Try the <a href="#playground">playground</a> to write your own tools.</p>`;
    return;
  }
  const plan = ctx.custom ? ctx.custom : actPlan(ctx.id, ctx.result, ctx.form);
  const bakedRes = !ctx.live && !ctx.custom && ctx.baked?.act?.result ? { result: ctx.baked.act.result, ground: ctx.baked.act.ground } : null;
  el.innerHTML = `
    <p class="small" style="margin:0 0 10px"><b>Mirage (22 MB) sees, Needle (35 MB) acts.</b> Mirage's checks, detections and OCR decide <i>whether</i> to act and fill the request. Needle, Cactus's tool-calling model, turns it into a schema-valid call. Both run on the same WebAssembly engine.</p>
    <div data-trace>${traceHTML(plan, bakedRes)}</div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:12px 0 8px">
      <button class="btn sm" data-run ${plan.gate.go ? "" : "disabled"}>▶ Run Needle live (35 MB, cached)</button>
      <span class="tiny muted" data-st>${bakedRes ? `pre-computed · ${sec(ctx.baked.act.ms || 0)} in the browser` : ""}</span>
    </div>
    <details><summary class="small">Tools offered to Needle (${plan.tools.length})</summary><pre class="json" style="max-height:240px">${esc(JSON.stringify(plan.tools, null, 2))}</pre></details>`;
  el.querySelector("[data-run]")?.addEventListener("click", async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    const st = el.querySelector("[data-st]");
    const unsub = needle.onStatus((s) => { st.textContent = s.phase === "loading" ? `downloading Needle · ${(s.received / 1e6).toFixed(0)} / 37 MB` : s.phase === "running" ? "Needle is thinking…" : st.textContent; });
    try {
      const r = await needle.run(plan.tools, plan.request);
      el.querySelector("[data-trace]").innerHTML = traceHTML(plan, r);
      st.textContent = `live · ${sec(r.ms)} on this device`;
    } catch (err) { st.textContent = `Needle error: ${err.message}`; }
    unsub(); b.disabled = false;
  });
}

export { TOOLS };
