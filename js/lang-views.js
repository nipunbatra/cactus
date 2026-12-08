// ASK and ACT panels, shared by the explorer figures, the modal, the playground and their own sections.
import { esc } from "./views.js";
import * as llm from "./llm-client.js";
import * as needle from "./needle-client.js";
import { ASK, ACT, actPlan, groundCheck, TOOLS } from "./agents.js";

export const fmtCall = (c) => c ? `${c.name}(${Object.entries(c.arguments || {}).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ")})` : "";
const sec = (ms) => (ms >= 1000 ? (ms / 1000).toFixed(1) + " s" : Math.round(ms) + " ms");
let defaultKey = "qwen3-0.6b";

function llmLoadNote() {
  const s = llm.status;
  if (s.phase === "loading") return `Downloading ${s.key} · ${(s.loaded / 1e6).toFixed(0)} / ${(s.total / 1e6 || 570).toFixed(0)} MB (once, then cached)`;
  if (s.phase === "ready" || s.phase === "running") return `${s.label} loaded · running on ${s.device}/${s.dtype}`;
  if (s.phase === "error") return `LLM error: ${s.error}`;
  return "Not loaded yet. The first question downloads it, once.";
}

/** Generic, task-typed prompts that work on any record. */
function genericChips(r) {
  const names = [...new Map((r?.objects || []).map((o) => [o.name, 1])).keys()];
  const a = names[0] || "object", b = names[1] || names[0] || "object";
  const pl = (w) => (w === "person" ? "people" : /s$/.test(w) ? w : w + "s");
  return [
    ["describe", "Describe this photo in one sentence."],
    ["count", `How many ${pl(a)} are there?`],
    ["read", "What text can you read in the photo?"],
    ["yes/no", "Is there a person in the photo?"],
    ["where", `Where is the ${b}?`],
    ["reason", "Is anything here unsafe or wasting energy?"],
    ["accessibility", "Describe this scene for a blind person in two sentences."],
    ["structure", "List the main objects as a JSON array of strings."],
    ["translate", "Translate any text you read into Hindi."],
  ];
}

/**
 * ASK panel, live only: a question-type dropdown, an editable question, the exact prompt, the answer.
 * ctx: { id, result, form }
 */
export function renderAsk(el, ctx) {
  const opts = [...(ASK[ctx.id] || []).map((q, i) => [`about this image: ${q}`, q]), ...genericChips(ctx.result)];
  const record = llm.recordText(ctx.result, ctx.form);
  el.innerHTML = `
    <div class="ask-simple">
      <select data-type aria-label="Question type">${opts.map(([k, q], i) => `<option value="${i}">${esc(k)}</option>`).join("")}</select>
      <form data-form class="ask-row"><textarea data-input rows="2" aria-label="Your question"></textarea><button class="btn sm">Ask</button></form>
      <div class="ask-label">Prompt</div>
      <pre class="json ask-prompt" data-prompt></pre>
      <div class="ask-label">Answer</div>
      <div class="ask-answer" data-ans><span class="muted">Press Ask.</span></div>
    </div>`;
  const $q = (s) => el.querySelector(s);
  const inp = $q("[data-input]"), type = $q("[data-type]"), pre = $q("[data-prompt]"), ans = $q("[data-ans]");
  const msgs = () => llm.messagesFor(record, inp.value.trim(), defaultKey);
  const showPrompt = () => (pre.textContent = msgs().map((m) => `<${m.role}>\n${m.content}`).join("\n\n"));
  const pick = () => { inp.value = opts[+type.value][1]; showPrompt(); ans.innerHTML = `<span class="muted">Press Ask.</span>`; };
  type.addEventListener("change", pick);
  inp.addEventListener("input", showPrompt);
  pick();
  let unsub = null;
  $q("[data-form]").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!inp.value.trim()) return;
    const btn = $q("[data-form] button");
    btn.disabled = true;
    unsub?.();
    unsub = llm.onStatus((s) => { if (s.phase === "loading") ans.innerHTML = `<span class="muted">${esc(llmLoadNote())}</span>`; });
    ans.innerHTML = `<span class="muted">${llm.status.phase === "ready" ? "thinking…" : esc(llmLoadNote())}</span>`;
    try {
      const res = await llm.chat(defaultKey, msgs(), { onToken: (t) => (ans.textContent = t) });
      ans.innerHTML = `${esc(res.text)}<small>${esc(res.model)} · ${sec(res.ms)} on your ${res.device === "webgpu" ? "GPU" : "CPU"}</small>`;
    } catch (err) { ans.innerHTML = `<span class="muted">error: ${esc(err.message)}</span>`; }
    unsub?.(); unsub = null; btn.disabled = false;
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
    const g = call && plan.ground ? groundCheck(plan, call) : null;
    if (g) steps.push(`<li><span class="step-n">4</span><div><b>Grounding check</b><div class="small">${g.ok ? "✓" : "✗"} ${esc(g.why)}</div></div></li>`);
    steps.push(`<li><span class="step-n">⌁</span><div><details class="hood"><summary class="tiny">under the hood: Needle's raw response</summary><pre class="json" style="max-height:260px">${esc(JSON.stringify(r, null, 2))}</pre></details></div></li>`);
  } else steps.push(`<li><span class="step-n">3</span><div><b>Needle decides how</b><div class="small muted">Press “Run Needle live”.</div></div></li>`);
  return `<ol class="trace">${steps.join("")}</ol>`;
}

/**
 * ACT panel, live only. ctx: { id, result, form, custom? }
 */
export function renderAct(el, ctx) {
  const def = ACT[ctx.id];
  if (!def && !ctx.custom) {
    el.innerHTML = `<p class="muted">No action is set up for this image. Use the <a href="#playground">playground</a> to write your own instruction and tools.</p>`;
    return;
  }
  const plan = ctx.custom ? ctx.custom : actPlan(ctx.id, ctx.result, ctx.form);
  el.innerHTML = `
    <p class="small" style="margin:0 0 10px"><b>Mirage (22 MB) sees, Needle (35 MB) acts.</b> Mirage's live result decides <i>whether</i> to act and fills the request. Needle, Cactus's tool-calling model on the same WebAssembly engine, decides <i>how</i>. You can edit the request before running it.</p>
    <div data-trace>${traceHTML(plan, null)}</div>
    ${plan.gate.go ? `<label class="tiny muted" style="display:block;margin:10px 0 4px">Request sent to Needle (editable)</label><textarea data-req rows="3" aria-label="Request to Needle">${esc(plan.request)}</textarea>` : ""}
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0 8px">
      <button class="btn sm" data-run>${plan.gate.go ? "▶ Run Needle on your device" : "▶ Run Needle anyway"}</button>
      <span class="tiny muted" data-st>${needle.status.phase === "idle" ? "first run downloads Needle (35 MB, cached)" : ""}</span>
    </div>
    <details><summary class="small">Tools offered to Needle (${plan.tools.length})</summary><pre class="json" style="max-height:240px">${esc(JSON.stringify(plan.tools, null, 2))}</pre></details>`;
  el.querySelector("[data-run]").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    const st = el.querySelector("[data-st]");
    const req = el.querySelector("[data-req]")?.value.trim() || def?.request?.(plan.ctx) || "";
    const p2 = { ...plan, gate: plan.gate.go ? plan.gate : { go: true, why: `gate was closed (${plan.gate.why}); you ran it anyway` }, request: req };
    if (!req) { st.textContent = "Write a request first."; b.disabled = false; return; }
    const unsub = needle.onStatus((s) => { st.textContent = s.phase === "loading" ? `downloading Needle · ${(s.received / 1e6).toFixed(0)} / 37 MB` : s.phase === "running" ? "Needle is decoding a tool call…" : st.textContent; });
    try {
      const r = await needle.run(p2.tools, req);
      el.querySelector("[data-trace]").innerHTML = traceHTML(p2, r);
      st.textContent = `ran live · ${sec(r.ms)} on your device`;
    } catch (err) { st.textContent = `Needle error: ${err.message}`; }
    unsub(); b.disabled = false;
  });
  if (!plan.gate.go) {
    // offer a request even when the gate is closed, so people can see what Needle would do
    const ta = document.createElement("div");
    ta.innerHTML = `<label class="tiny muted" style="display:block;margin:10px 0 4px">Request (gate closed, so this is what <i>would</i> be sent)</label><textarea data-req rows="2">${esc(def?.request?.(plan.ctx) || "")}</textarea>`;
    el.querySelector("[data-trace]").after(ta);
  }
}

export { TOOLS };
