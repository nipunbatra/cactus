// Mirage Playground: pick an image, pick a task, see the result. Everything runs live on the visitor's device.
import * as mirage from "./mirage-client.js";
import * as llm from "./llm-client.js";
import * as needle from "./needle-client.js";
import { EXAMPLES, CATEGORIES } from "./examples.js";
import { Overlay, colorFor } from "./overlay.js";
import { esc, caption, countsByName, formHTML, jsonHTML, linkedBox } from "./views.js";
import { ASK, ACT, TOOLS, actPlan, groundCheck } from "./agents.js";

const $ = (s, r = document) => r.querySelector(s);
const sec = (ms) => (ms >= 1000 ? (ms / 1000).toFixed(1) + " s" : Math.round(ms) + " ms");
const LLM_KEY = "qwen3-0.6b";
const GENERIC_FORM = { setting: { enum: ["indoor", "outdoor"] }, people: { type: "integer", minimum: 0, maximum: 20 } };
const GENERIC_TOOLS = ["send_alert", "create_ticket", "set_lights", "add_to_shopping_list", "log_meter_reading"];

const TASKS = [
  { k: "detect", ic: "▢", label: "Detect", hint: "Find every object and draw a box around it.", layers: { boxes: true, labels: true } },
  { k: "segment", ic: "◐", label: "Segment", hint: "Outline each object's exact shape (polygon masks).", layers: { masks: true, labels: true } },
  { k: "ocr", ic: "Aa", label: "Read text", hint: "Find and read every line of text (OCR).", layers: { text: true } },
  { k: "describe", ic: "≡", label: "Describe", hint: "Summarise the scene: setting, objects, relations.", layers: { boxes: true, labels: true } },
  { k: "decide", ic: "◇", label: "Decide", hint: "Answer fixed-choice questions, with a probability for each choice. Edit the questions and re-run.", layers: { boxes: true, labels: true, focus: true } },
  { k: "ask", ic: "?", label: "Ask", llm: true, hint: "Ask anything. Qwen3-0.6B, a text-only LLM on your GPU, answers from Mirage's output.", layers: { boxes: true, labels: true, text: true } },
  { k: "act", ic: "⚡", label: "Act", llm: true, hint: "Turn what Mirage sees into a tool call with Needle, a 35 MB function-calling model.", layers: { boxes: true, labels: true, text: true } },
];
const NO_LAYERS = { boxes: false, masks: false, labels: false, text: false, relations: false, focus: false };

// ---------------- state ----------------
const byId = Object.fromEntries(EXAMPLES.map((e) => [e.id, e]));
const params = new URLSearchParams(location.search);
const state = {
  ex: byId[params.get("img")] || byId["living-room"] || EXAMPLES[0],
  task: TASKS.find((t) => t.k === params.get("task"))?.k || "detect",
  run: null, // { result, form, ms, formMs, request, formSpec }
  token: 0,
};
const cache = new Map();
const askState = {}; // per image: last question
const stage = $("#pstage"), img = $("#pimg");
const ov = new Overlay(stage, img, { layers: { ...NO_LAYERS } });

// ---------------- theme + status ----------------
try { const t = localStorage.getItem("theme"); if (t) document.documentElement.dataset.theme = t; } catch {}
$("#ptheme").addEventListener("click", () => {
  const cur = document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("theme", next); } catch {}
});
mirage.onStatus((s) => {
  const el = $("#pstatus"), t = el.lastElementChild;
  el.dataset.phase = s.phase === "running" ? "ready" : s.phase;
  if (s.phase === "loading") t.textContent = s.received ? `Downloading Mirage ${(s.received / 1e6).toFixed(0)} / 23 MB` : "Loading Mirage…";
  else if (s.phase === "ready" || s.phase === "running") t.textContent = "Mirage ready · on device";
  else if (s.phase === "error") t.textContent = "Mirage failed to load";
  stage.classList.toggle("loading", s.phase === "loading");
  if (s.total) $(".pbusy .load-bar i").style.width = `${(s.received / s.total) * 100}%`;
});
mirage.preload();

// ---------------- images ----------------
const cats = Object.entries(CATEGORIES);
$("#pcat").insertAdjacentHTML("beforeend", cats.map(([k, c]) => `<option value="${k}">${esc(c.label)}</option>`).join(""));
function drawThumbs() {
  const cat = $("#pcat").value;
  $("#pthumbs").innerHTML = EXAMPLES.filter((e) => !cat || e.cat === cat).map((e) =>
    `<button class="pthumb${e.id === state.ex.id ? " on" : ""}" data-id="${e.id}" title="${esc(e.title)}"><img src="examples/thumb/${e.id}.jpg" alt="" loading="lazy"><span>${esc(e.title)}</span></button>`).join("");
}
$("#pcat").addEventListener("change", drawThumbs);
$("#pthumbs").addEventListener("click", (e) => { const b = e.target.closest(".pthumb"); if (b) select(byId[b.dataset.id]); });

let uploads = 0;
function useFile(file) {
  if (!file || !file.type.startsWith("image/")) return;
  select({ id: `upload-${++uploads}`, title: file.name || "Your image", story: "Your own image. It stays on your device.", src: URL.createObjectURL(file), upload: true });
}
$("#pfile").addEventListener("change", (e) => useFile(e.target.files[0]));
for (const el of [$("#pupload"), stage]) {
  el.addEventListener("dragover", (e) => { e.preventDefault(); el.classList.add("drag"); });
  el.addEventListener("dragleave", () => el.classList.remove("drag"));
  el.addEventListener("drop", (e) => { e.preventDefault(); el.classList.remove("drag"); useFile(e.dataTransfer.files[0]); });
}
window.addEventListener("paste", (e) => { const f = [...(e.clipboardData?.files || [])][0]; if (f) useFile(f); });

// ---------------- running Mirage ----------------
const formFor = (ex) => ex.form || GENERIC_FORM;
function analyse(ex) {
  if (cache.has(ex.id)) return cache.get(ex.id);
  const p = (async () => {
    const im = new Image();
    im.src = ex.src || `examples/${ex.id}.jpg`;
    await im.decode();
    const request = { options: mirage.DEFAULT_OPTIONS, language: ex.language || null, keywords: ex.keywords || null };
    const res = await mirage.describe(im, request);
    const formSpec = formFor(ex);
    const r = { im, result: res.result, form: null, ms: res.ms, formMs: 0, request, formSpec, width: res.width, height: res.height };
    // The fixed-choice checks are a second Mirage pass; run it in the background so detect/segment/OCR show at once.
    r.formReady = mirage.describe(im, { options: { sections: ["objects"], fields: ["bbox", "score"], form: formSpec }, background: true })
      .then((f) => { r.form = f.result.form; r.formMs = f.ms; return r; });
    r.formReady.catch(() => {});
    return r;
  })();
  cache.set(ex.id, p);
  p.catch(() => cache.delete(ex.id));
  return p;
}

async function select(ex) {
  const my = ++state.token;
  state.ex = ex; state.run = null;
  drawThumbs();
  $("#ptitle").textContent = ex.title;
  $("#pstory").textContent = ex.story ? ex.story.split(/(?<=\.)\s/)[0] : "";
  $("#ptime").textContent = "";
  ov.set(null);
  img.src = ex.src || `examples/${ex.id}.jpg`;
  if (!ex.upload) history.replaceState(null, "", `?img=${ex.id}&task=${state.task}`);
  stage.classList.add("busy");
  renderPanel();
  try {
    const r = await analyse(ex);
    if (my !== state.token) return;
    state.run = r;
    $("#ptime").innerHTML = `<span class="live-dot"></span>Mirage ran in ${sec(r.ms)} on your device`;
    ov.set(r.result, { animate: true });
  } catch (err) {
    if (my !== state.token) return;
    $("#ptime").textContent = `Mirage failed: ${err.message}`;
  }
  if (my === state.token) { stage.classList.remove("busy"); renderPanel(); }
}

// ---------------- tasks ----------------
$("#ptasks").innerHTML = TASKS.map((t) => `<button class="ptask" role="tab" data-k="${t.k}"><span class="ic">${t.ic}</span>${t.label}${t.llm ? `<span class="new">+ LLM</span>` : ""}</button>`).join("");
$("#ptasks").addEventListener("click", (e) => {
  const b = e.target.closest(".ptask");
  if (!b) return;
  state.task = b.dataset.k;
  if (!state.ex.upload) history.replaceState(null, "", `?img=${state.ex.id}&task=${state.task}`);
  renderPanel();
});

function renderPanel() {
  const t = TASKS.find((x) => x.k === state.task);
  document.querySelectorAll(".ptask").forEach((b) => b.setAttribute("aria-selected", b.dataset.k === t.k));
  $("#phint").textContent = t.hint;
  ov.filter = null; ov.setHighlight(null); ov.setFocus(null);
  ov.setLayers({ ...NO_LAYERS, ...t.layers });
  const body = $("#pbody");
  if (!state.run) {
    body.innerHTML = `<div class="panswer empty">Mirage is looking at the image…</div>`;
    $("#praw").innerHTML = "";
    return;
  }
  if (t.k !== "detect" && t.k !== "segment" && t.k !== "ocr" && t.k !== "describe" && !state.run.form) {
    body.innerHTML = `<div class="panswer empty">Mirage is answering the fixed-choice checks…</div>`;
    const run = state.run;
    run.formReady.then(() => { if (state.run === run && state.task === t.k) renderPanel(); },
      (e) => { if (state.run === run) body.innerHTML = `<div class="panswer">Mirage failed: ${esc(e.message)}</div>`; });
    return;
  }
  VIEWS[t.k](body, state.run);
}

const raw = (obj) => ($("#praw").innerHTML = jsonHTML(obj));
const mirageRaw = (r) => raw({ call: "cactus_describe", request: r.request, response: r.result });

function objectRows(r, what) {
  const groups = new Map();
  (r.result.objects || []).forEach((o) => {
    const g = groups.get(o.name) || { n: 0, best: 0, id: o.id };
    g.n++; g.best = Math.max(g.best, o.score || 0); groups.set(o.name, g);
  });
  if (!groups.size) return `<div class="panswer empty">No objects found.</div>`;
  return `<div class="prows">${[...groups.entries()].sort((a, b) => b[1].n - a[1].n).map(([name, g]) =>
    `<div class="prow" data-name="${esc(name)}"><span class="sw" style="background:${colorFor(g.id)}"></span><span>${esc(name)}${g.n > 1 ? ` <small>× ${g.n}</small>` : ""}</span><span class="r">${what === "mask" ? `${g.n} mask${g.n > 1 ? "s" : ""}` : `${(g.best * 100).toFixed(0)}%`}</span></div>`).join("")}</div>`;
}
function hoverRows(body, toFilter) {
  body.querySelectorAll(".prow").forEach((row) => {
    row.addEventListener("pointerenter", () => toFilter(row));
    row.addEventListener("pointerleave", () => { ov.filter = null; ov.setHighlight(null); });
  });
}

const VIEWS = {
  detect(body, r) {
    const n = r.result.objects?.length || 0;
    body.innerHTML = `<div class="psec">${n} object${n === 1 ? "" : "s"} found</div>${objectRows(r, "box")}`;
    hoverRows(body, (row) => { ov.filter = (o) => o.name === row.dataset.name; ov.draw(); });
    mirageRaw(r);
  },
  segment(body, r) {
    const n = (r.result.objects || []).filter((o) => o.mask).length;
    body.innerHTML = `<div class="psec">${n} mask${n === 1 ? "" : "s"}</div>${objectRows(r, "mask")}`;
    hoverRows(body, (row) => { ov.filter = (o) => o.name === row.dataset.name; ov.draw(); });
    mirageRaw(r);
  },
  ocr(body, r) {
    const lines = r.result.text || [];
    body.innerHTML = lines.length
      ? `<div class="psec">${lines.length} line${lines.length === 1 ? "" : "s"} read</div><div class="prows">${lines.map((t, i) =>
        `<div class="prow" data-i="${i}"><span class="sw" style="background:var(--heat-1)"></span><span class="ptext">${esc(t.string)}</span><span class="r">${t.score != null ? (t.score * 100).toFixed(0) + "%" : ""}</span></div>`).join("")}</div>`
      : `<div class="panswer empty">No text found in this image.</div>`;
    hoverRows(body, (row) => ov.setHighlight({ kind: "text", index: +row.dataset.i }));
    mirageRaw({ ...r, result: { text: r.result.text } });
  },
  describe(body, r) {
    const s = r.result.scene || {};
    const rel = (r.result.relations || []).slice(0, 8);
    const objs = r.result.objects || [];
    const name = (id) => objs.find((o) => o.id === id)?.name || `#${id}`;
    body.innerHTML = `<p class="pcaption">${esc(caption(r.result))}</p>
      ${Object.keys(s).length ? `<div class="psec">Scene</div><dl class="pkv">${Object.entries(s).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : v)}</dd>`).join("")}</dl>` : ""}
      ${rel.length ? `<div class="psec">Relations</div><div class="prows">${rel.map((x) => `<div class="prow"><span class="sw" style="background:var(--heat-3)"></span><span>${esc(name(x.subject ?? x.from ?? x[0]))} <b>${esc(x.predicate ?? x.relation ?? x[1] ?? "")}</b> ${esc(name(x.object ?? x.to ?? x[2]))}</span><span></span></div>`).join("")}</div>` : ""}
      <p class="tiny muted" style="margin:0">The sentence is assembled from Mirage's structured output; the scene fields and relations are the model's own.</p>`;
    mirageRaw({ ...r, result: { scene: r.result.scene, relations: r.result.relations, reasoning: r.result.reasoning } });
  },
  decide(body, r) {
    body.innerHTML = `<div class="psec">Result</div><div data-out>${formHTML(r.form, r.formSpec, r.result)}</div>
      <div class="psec">Questions (edit and re-run)</div>
      <div class="pform"><textarea data-spec spellcheck="false" aria-label="Decision form JSON">${esc(JSON.stringify(r.formSpec, null, 2))}</textarea></div>
      <div style="display:flex;gap:8px;align-items:center"><button class="btn sm" data-go>▶ Run</button><span class="tiny muted" data-st>Use {"enum": [...]} for choices, {"type":"integer","minimum":0,"maximum":10} for counts.</span></div>`;
    const showFocus = (form, spec) => {
      const pick = Object.entries(form || {}).find(([k, v]) => spec[k]?.enum && v.value);
      const box = pick && linkedBox(r.result, pick[1].value);
      ov.setFocus(box ? box.bbox : null);
    };
    showFocus(r.form, r.formSpec);
    raw({ call: "cactus_describe", request: { options: { sections: ["objects"], fields: ["bbox", "score"], form: r.formSpec } }, response: { form: r.form } });
    body.querySelector("[data-go]").addEventListener("click", async (e) => {
      const st = body.querySelector("[data-st]");
      let spec;
      try { spec = JSON.parse(body.querySelector("[data-spec]").value); } catch (err) { st.textContent = `That is not valid JSON: ${err.message}`; return; }
      e.currentTarget.disabled = true; st.textContent = "Running Mirage…";
      try {
        const f = await mirage.describe(r.im, { options: { sections: ["objects"], fields: ["bbox", "score"], form: spec } });
        r.form = f.result.form; r.formSpec = spec;
        body.querySelector("[data-out]").innerHTML = formHTML(r.form, spec, r.result);
        showFocus(r.form, spec);
        st.textContent = `ran in ${sec(f.ms)} on your device`;
        raw({ call: "cactus_describe", request: { options: { sections: ["objects"], fields: ["bbox", "score"], form: spec } }, response: { form: r.form } });
      } catch (err) { st.textContent = `Mirage error: ${err.message}`; }
      e.currentTarget.disabled = false;
    });
  },
  ask(body, r) {
    const qs = sampleQuestions(state.ex, r.result);
    const record = llm.recordText(r.result, r.form);
    const cur = askState[state.ex.id] ?? qs[0][1];
    const own = qs.filter(([k]) => k === "this image"), kinds = qs.filter(([k]) => k !== "this image");
    body.innerHTML = `
      ${own.length ? `<div class="psec">Try a question about this image</div>
      <div class="pchips">${own.map(([, q]) => `<button class="pchip" data-q="${esc(q)}">${esc(q)}</button>`).join("")}</div>` : ""}
      <div class="pask-row"><span class="psec" style="margin:0">or a kind of task</span><select data-kind aria-label="Question type"><option value="">Pick a question type…</option>${kinds.map(([k, q], i) => `<option value="${i}">${esc(k)}: ${esc(q)}</option>`).join("")}</select></div>
      <form class="pin" data-form><textarea data-q rows="2" aria-label="Question" placeholder="Type any question about the image">${esc(cur)}</textarea><button class="btn">Ask</button></form>
      <div class="panswer empty" data-ans>Press Ask (or Enter). The first question downloads Qwen3-0.6B (570 MB, once).</div>
      <details open><summary class="psec" style="cursor:pointer;margin:0">Prompt sent to the LLM</summary><pre class="json pprompt" data-prompt></pre></details>`;
    body.querySelector("[data-kind]").addEventListener("change", (e) => { if (e.target.value === "") return; ta.value = kinds[+e.target.value][1]; show(); });
    const ta = body.querySelector("textarea[data-q]"), pre = body.querySelector("[data-prompt]"), ans = body.querySelector("[data-ans]");
    const msgs = () => llm.messagesFor(record, ta.value.trim(), LLM_KEY);
    const show = () => {
      askState[state.ex.id] = ta.value;
      pre.textContent = msgs().map((m) => `<${m.role}>\n${m.content}`).join("\n\n");
      body.querySelectorAll(".pchip").forEach((c) => c.classList.toggle("on", c.dataset.q === ta.value.trim()));
    };
    show();
    ta.addEventListener("input", show);
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); body.querySelector("[data-form]").requestSubmit(); } });
    body.querySelectorAll(".pchip").forEach((c) => c.addEventListener("click", () => { ta.value = c.dataset.q; show(); body.querySelector("[data-form]").requestSubmit(); }));
    raw({ prompt: msgs() });
    body.querySelector("[data-form]").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!ta.value.trim()) return;
      const btn = body.querySelector("[data-form] .btn");
      btn.disabled = true; ans.className = "panswer empty";
      const unsub = llm.onStatus((s) => {
        if (s.phase === "loading") ans.textContent = `Downloading Qwen3-0.6B · ${(s.loaded / 1e6).toFixed(0)} / ${((s.total || 570e6) / 1e6).toFixed(0)} MB (once, then cached)…`;
        else if (s.phase === "error") ans.textContent = `LLM error: ${s.error}`;
      });
      if (llm.status.phase === "ready") ans.textContent = "Thinking…";
      const m = msgs();
      try {
        const res = await llm.chat(LLM_KEY, m, { onToken: (t) => { ans.className = "panswer"; ans.textContent = t; } });
        ans.className = "panswer";
        ans.innerHTML = `${esc(res.text)}<small>${esc(res.model)} ${esc(res.dtype)} · ${sec(res.ms)} on your ${res.device === "webgpu" ? "GPU" : "CPU"}${res.retried ? " · retried in full precision" : ""} · ${res.promptTokens} prompt tokens → ${res.newTokens} new</small>`;
        raw({ prompt: m, answer: res.text, stats: { model: res.model, device: res.device, dtype: res.dtype, promptTokens: res.promptTokens, newTokens: res.newTokens, firstTokenMs: Math.round(res.ttft), totalMs: Math.round(res.ms) } });
      } catch (err) { ans.textContent = `LLM error: ${err.message}`; }
      unsub(); btn.disabled = false;
    });
  },
  act(body, r) {
    const def = ACT[state.ex.id];
    const plan = def ? actPlan(state.ex.id, r.result, r.form) : null;
    const tools = plan ? plan.tools : GENERIC_TOOLS.map((n) => TOOLS[n]);
    const request = plan ? (plan.request || def.request(plan.ctx)) : "";
    body.innerHTML = `
      ${plan ? `<div class="pgate ${plan.gate.go ? "go" : ""}"><b>${plan.gate.go ? "✓ Mirage says act" : "✗ Mirage says don't act"}</b><br><span class="small">${esc(plan.gate.why)}</span></div>` : ""}
      <div class="psec">Instruction to Needle</div>
      <form class="pin" data-form><textarea data-q rows="3" aria-label="Instruction" placeholder="e.g. Send a warning alert that the room is empty with the lights on.">${esc(request)}</textarea><button class="btn">Run</button></form>
      <div class="panswer empty" data-ans>Press Run. The first run downloads Needle (35 MB, once).</div>
      <div class="psec">Tools Needle can call</div>
      <div class="ptools">${tools.map((t) => `<code title="${esc(t.description || "")}">${esc(t.name)}</code>`).join("")}</div>`;
    raw({ tools });
    const ta = body.querySelector("textarea"), ans = body.querySelector("[data-ans]");
    body.querySelector("[data-form]").addEventListener("submit", async (e) => {
      e.preventDefault();
      const q = ta.value.trim();
      if (!q) return;
      const btn = body.querySelector("[data-form] .btn");
      btn.disabled = true; ans.className = "panswer empty";
      const unsub = needle.onStatus((s) => { if (s.phase === "loading") ans.textContent = `Downloading Needle · ${(s.received / 1e6).toFixed(0)} / 37 MB…`; else if (s.phase === "running") ans.textContent = "Needle is choosing a tool…"; });
      try {
        const res = await needle.run(tools, q);
        const o = res.result, c = o.function_calls?.[0], sup = o.suppressed_calls?.[0];
        const g = c && plan ? groundCheck(plan, c) : null;
        const conf = o.confidence != null ? o.confidence.toFixed(2) : "?";
        ans.className = "panswer";
        ans.innerHTML = c
          ? (g && !g.ok ? `<div class="call" style="text-decoration:line-through">${esc(fmt(c))}</div><small>Blocked: ${esc(g.why)}</small>` : `<div class="call">${esc(fmt(c))}</div><small>confidence ${conf} · ${sec(res.ms)} on your device</small>`)
          : sup ? `<div class="call muted" style="text-decoration:line-through">${esc(fmt(sup))}</div><small>Withheld: confidence ${conf} is too low · ${sec(res.ms)}</small>`
          : `No tool call.<small>${esc(o.reasoning || "")}</small>`;
        raw({ tools, query: q, response: o });
      } catch (err) { ans.textContent = `Needle error: ${err.message}`; }
      unsub(); btn.disabled = false;
    });
  },
};
const fmt = (c) => `${c.name}(${Object.entries(c.arguments || {}).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ")})`;

function sampleQuestions(ex, r) {
  const names = countsByName(r).map(([n]) => n);
  const a = names[0] || "object", b = names[1] || names[0] || "object";
  const pl = (w) => (w === "person" ? "people" : /s$/.test(w) ? w : w + "s");
  return [
    ...(ASK[ex.id] || []).map((q) => ["this image", q]),
    ["describe", "Describe this photo in one sentence."],
    ["count", `How many ${pl(a)} are there?`],
    ["read", "What text can you read in the photo?"],
    ["yes/no", "Is there a person in the photo?"],
    ["where", `Where is the ${b}?`],
    ["reason", "Is anything here unsafe or wasting energy?"],
    ["accessibility", "Describe this scene for a blind person in two sentences."],
    ["JSON", "List the main objects as a JSON array of strings."],
    ["translate", "Translate any text you read into Hindi."],
  ];
}

// ---------------- go ----------------
select(state.ex);
