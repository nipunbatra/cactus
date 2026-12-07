// The playground: any image / webcam, every cactus_describe option, a form builder,
// layer toggles, and the equivalent Python call.
import { EXAMPLES, byId } from "./examples.js";
import { Overlay } from "./overlay.js";
import { renderAsk, renderAct } from "./lang-views.js";
import { TOOLS, textRows } from "./agents.js";
import { sceneHTML, objectsHTML, textHTML, relationsHTML, reasoningHTML, formHTML, jsonHTML, linkListToOverlay, esc } from "./views.js";
import * as mirage from "./mirage-client.js";

const SECTIONS = ["scene", "objects", "text", "relations", "events", "regions", "reasoning"];
const FIELDS = ["bbox", "score", "description", "mask", "position", "count"];
const LANGS = [["", "auto (English)"], ["en", "English"], ["de", "Deutsch"], ["fr", "Français"], ["es", "Español"], ["it", "Italiano"], ["nl", "Nederlands"], ["pl", "Polski"]];
const TEMPLATES = {
  "Energy waste": [["occupied", "choice", "yes, no"], ["lights", "choice", "on, off"], ["window", "choice", "open, closed"]],
  "Safety check": [["helmets_visible", "choice", "all, some, none"], ["hazard", "choice", "fire, smoke, spill, none"]],
  "Robot pick": [["target", "choice", "mug, apple, bottle, phone, none"]],
  "Waste stream": [["stream", "choice", "recyclable, organic, hazardous, mixed"]],
  "Room type": [["room", "choice", "kitchen, bedroom, office, bathroom, living room, outdoors"]],
  "People count": [["people", "count", "0-10"]],
};

const $ = (s, r) => r.querySelector(s);
const $$ = (s, r) => [...r.querySelectorAll(s)];

export function mount(root) {
  const st = {
    sections: new Set(["scene", "objects", "text", "relations", "reasoning"]),
    fields: new Set(["bbox", "score", "description", "mask"]),
    mask_format: "polygons", conf: null, text_conf: null, max_objects: null, language: "", keywords: "", maxSide: 768,
    form: [], tab: "scene", result: null, formResult: null, ms: 0, looping: false, stream: null, exampleId: "kitchen-appliances",
  };

  root.innerHTML = `
  <div class="pg">
    <aside class="pg-side">
      <fieldset><legend>Sections</legend><div class="checks" data-sections>${SECTIONS.map((s) => `<label><input type="checkbox" value="${s}" ${st.sections.has(s) ? "checked" : ""}>${s}</label>`).join("")}</div></fieldset>
      <fieldset><legend>Fields per object</legend><div class="checks" data-fields>${FIELDS.map((s) => `<label><input type="checkbox" value="${s}" ${st.fields.has(s) ? "checked" : ""}>${s}</label>`).join("")}</div></fieldset>
      <fieldset><legend>Thresholds &amp; limits</legend>
        <div class="control" style="grid-template-columns:90px 1fr 44px"><label for="pg-conf">conf</label><input id="pg-conf" type="range" min="0" max="0.9" step="0.05" value="0"><output data-o="conf">auto</output></div>
        <div class="control" style="grid-template-columns:90px 1fr 44px"><label for="pg-tconf">text_conf</label><input id="pg-tconf" type="range" min="0" max="0.9" step="0.05" value="0"><output data-o="tconf">auto</output></div>
        <div class="control" style="grid-template-columns:90px 1fr 44px"><label for="pg-max">max_objects</label><input id="pg-max" type="range" min="0" max="64" step="1" value="0"><output data-o="max">auto</output></div>
        <label class="small">mask_format <select id="pg-mf">${["largest", "polygons", "merged", "bitmap"].map((m) => `<option ${m === st.mask_format ? "selected" : ""}>${m}</option>`).join("")}</select></label>
        <label class="small">image size sent to the model <select id="pg-size">${[384, 512, 768, 1024].map((m) => `<option value="${m}" ${m === st.maxSide ? "selected" : ""}>${m} px</option>`).join("")}</select></label>
      </fieldset>
      <fieldset><legend>Language &amp; keywords</legend>
        <select id="pg-lang">${LANGS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
        <input type="text" id="pg-kw" placeholder="keywords to favour, comma-separated">
      </fieldset>
      <fieldset><legend>Decision form <span class="muted">(ordered)</span></legend>
        <select id="pg-tpl"><option value="">Start from a template…</option>${Object.keys(TEMPLATES).map((t) => `<option>${t}</option>`).join("")}</select>
        <div class="form-rows" data-rows></div>
        <button class="btn sm ghost" data-add type="button">+ add field</button>
        <p class="tiny muted" style="margin:0">choice: comma-separated options · count: min-max · text: short string. The form runs as a second request, because the form path skips the OCR reader.</p>
      </fieldset>
      <fieldset><legend>Equivalent Python</legend><pre class="json" data-py style="max-height:220px;font-size:11.5px"></pre></fieldset>
    </aside>
    <div class="pg-main">
      <div class="pg-source">
        <button class="btn sm" data-run>▶ Run Mirage</button>
        <label class="btn sm ghost" style="cursor:pointer">Upload<input type="file" accept="image/*" data-file hidden></label>
        <button class="btn sm ghost" data-cam>Webcam</button>
        <button class="btn sm ghost" data-loop hidden>Live loop: off</button>
        <select data-ex style="width:auto;max-width:220px" aria-label="Example image">${EXAMPLES.map((e) => `<option value="${e.id}">${esc(e.title)}</option>`).join("")}</select>
        <span class="small muted" data-timing></span>
      </div>
      <div class="layers" data-layers>Show:
        ${["boxes", "masks", "labels", "text", "relations"].map((l) => `<button class="chip" data-layer="${l}" aria-pressed="${l !== "relations"}">${l}</button>`).join("")}
      </div>
      <div class="pg-out">
        <div class="stage" data-stage>
          <img alt="Playground image" data-img>
          <video data-video playsinline muted hidden></video>
          <div class="busy"><div><div class="shimmer"></div><div data-busy>Running…</div></div></div>
        </div>
        <div class="panel">
          <div class="tabs" role="tablist">${["scene", "objects", "text", "relations", "form", "reasoning", "ask", "act", "json"].map((t) => `<button role="tab" data-tab="${t}" aria-selected="${t === st.tab}">${t === "form" ? "decision" : t === "ask" ? "ask ✦" : t === "act" ? "act ⚡" : t}</button>`).join("")}</div>
          <div data-body><p class="muted">Press <b>Run Mirage</b>. The first run downloads the 23&nbsp;MB model and caches it. You can also drop or paste an image onto the picture.</p></div>
        </div>
      </div>
    </div>
  </div>`;

  const stage = $("[data-stage]", root), img = $("[data-img]", root), video = $("[data-video]", root), body = $("[data-body]", root);
  let ov = new Overlay(stage, img);

  // ----- options -----
  const options = () => {
    const o = { sections: [...st.sections], fields: [...st.fields], mask_format: st.mask_format };
    if (st.conf) o.conf = st.conf;
    if (st.text_conf) o.text_conf = st.text_conf;
    if (st.max_objects) o.max_objects = st.max_objects;
    return o;
  };
  const formSpec = () => {
    const f = {};
    for (const r of st.form) {
      if (!r.name) continue;
      if (r.type === "choice") { const opts = r.spec.split(",").map((s) => s.trim()).filter(Boolean); if (opts.length >= 2) f[r.name] = { enum: opts }; }
      else if (r.type === "count") { const [a, b] = r.spec.split("-").map((x) => parseInt(x, 10)); f[r.name] = { type: "integer", minimum: isNaN(a) ? 0 : a, maximum: isNaN(b) ? 10 : b }; }
      else f[r.name] = { type: "string" };
    }
    return f;
  };
  const kw = () => st.keywords.split(",").map((s) => s.trim()).filter(Boolean);
  const py = () => {
    const o = options();
    const args = [`    sections=${JSON.stringify(o.sections)}`, `    fields=${JSON.stringify(o.fields)}`, `    mask_format="${o.mask_format}"`];
    if (o.conf) args.push(`    conf=${o.conf}`);
    if (o.text_conf) args.push(`    text_conf=${o.text_conf}`);
    if (o.max_objects) args.push(`    max_objects=${o.max_objects}`);
    if (st.language) args.push(`    language="${st.language}"`);
    if (kw().length) args.push(`    keywords=${JSON.stringify(kw())}`);
    let s = `import cactus\n\nvision = cactus.Mirage()\nresult = vision.describe(\n    "photo.jpg",\n${args.join(",\n")},\n)`;
    const f = formSpec();
    if (Object.keys(f).length) s += `\n\nform = vision.extract("photo.jpg", ${JSON.stringify(f, null, 4).replace(/\n/g, "\n")})`;
    $("[data-py]", root).textContent = s;
  };

  const syncSet = (sel, set) => $$(`${sel} input`, root).forEach((i) => i.addEventListener("change", () => { i.checked ? set.add(i.value) : set.delete(i.value); py(); }));
  syncSet("[data-sections]", st.sections);
  syncSet("[data-fields]", st.fields);
  const slider = (id, key, out, fmt) => $(id, root).addEventListener("input", (e) => { const v = +e.target.value; st[key] = v || null; $(`[data-o="${out}"]`, root).textContent = v ? fmt(v) : "auto"; py(); });
  slider("#pg-conf", "conf", "conf", (v) => v.toFixed(2));
  slider("#pg-tconf", "text_conf", "tconf", (v) => v.toFixed(2));
  slider("#pg-max", "max_objects", "max", (v) => v);
  $("#pg-mf", root).addEventListener("change", (e) => { st.mask_format = e.target.value; py(); });
  $("#pg-size", root).addEventListener("change", (e) => { st.maxSide = +e.target.value; });
  $("#pg-lang", root).addEventListener("change", (e) => { st.language = e.target.value; py(); });
  $("#pg-kw", root).addEventListener("input", (e) => { st.keywords = e.target.value; py(); });

  // ----- form rows -----
  const rows = $("[data-rows]", root);
  const drawRows = () => {
    rows.innerHTML = st.form.map((r, i) => `<div class="form-row" data-i="${i}">
      <input type="text" value="${esc(r.name)}" data-k="name" aria-label="field name" placeholder="field_name">
      <select data-k="type" aria-label="field type">${["choice", "count", "text"].map((t) => `<option ${t === r.type ? "selected" : ""}>${t}</option>`).join("")}</select>
      <button class="del" data-del aria-label="remove field">×</button>
      <input type="text" class="spec" value="${esc(r.spec)}" data-k="spec" aria-label="options" placeholder="${r.type === "choice" ? "yes, no" : r.type === "count" ? "0-10" : "(no options)"}" ${r.type === "text" ? "disabled" : ""}>
    </div>`).join("");
    py();
  };
  rows.addEventListener("input", (e) => { const row = e.target.closest("[data-i]"); if (!row) return; st.form[+row.dataset.i][e.target.dataset.k] = e.target.value; if (e.target.dataset.k === "type") drawRows(); else py(); });
  rows.addEventListener("change", (e) => { if (e.target.dataset.k === "type") { const row = e.target.closest("[data-i]"); st.form[+row.dataset.i].type = e.target.value; drawRows(); } });
  rows.addEventListener("click", (e) => { if (e.target.closest("[data-del]")) { st.form.splice(+e.target.closest("[data-i]").dataset.i, 1); drawRows(); } });
  $("[data-add]", root).addEventListener("click", () => { st.form.push({ name: `field_${st.form.length + 1}`, type: "choice", spec: "yes, no" }); drawRows(); });
  $("#pg-tpl", root).addEventListener("change", (e) => { const t = TEMPLATES[e.target.value]; if (t) { st.form = t.map(([name, type, spec]) => ({ name, type, spec })); drawRows(); } e.target.value = ""; });
  const formFromExample = (ex) => {
    st.form = Object.entries(ex.form || {}).map(([name, s]) => s.enum ? { name, type: "choice", spec: s.enum.join(", ") } : s.type === "integer" ? { name, type: "count", spec: `${s.minimum}-${s.maximum}` } : { name, type: "text", spec: "" });
    drawRows();
  };

  // ----- sources -----
  const showImage = (src, exId = null) => {
    stopCam();
    st.exampleId = exId;
    img.hidden = false; video.hidden = true;
    img.src = src;
    st.result = null; st.formResult = null;
    ov.set(null);
    render();
  };
  const loadExample = (id) => {
    const ex = byId[id];
    $("[data-ex]", root).value = id;
    showImage(`examples/${id}.jpg`, id);
    formFromExample(ex);
    if (ex.language) { st.language = ex.language; $("#pg-lang", root).value = ex.language; }
    if (ex.keywords) { st.keywords = ex.keywords.join(", "); $("#pg-kw", root).value = st.keywords; }
    py();
  };
  $("[data-ex]", root).addEventListener("change", (e) => loadExample(e.target.value));
  const fromFile = (file) => { if (!file || !file.type.startsWith("image/")) return; const url = URL.createObjectURL(file); showImage(url); img.onload = () => { URL.revokeObjectURL(url); img.onload = null; run(); }; };
  $("[data-file]", root).addEventListener("change", (e) => fromFile(e.target.files[0]));
  stage.addEventListener("dragover", (e) => { e.preventDefault(); stage.classList.add("drag"); });
  stage.addEventListener("dragleave", () => stage.classList.remove("drag"));
  stage.addEventListener("drop", (e) => { e.preventDefault(); stage.classList.remove("drag"); fromFile(e.dataTransfer.files[0]); });
  document.addEventListener("paste", (e) => {
    const rect = root.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) return; // only when playground is on screen
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
    if (item) fromFile(item.getAsFile());
  });
  document.addEventListener("playground:load", (e) => loadExample(e.detail.id));

  // webcam
  const camBtn = $("[data-cam]", root), loopBtn = $("[data-loop]", root);
  async function startCam() {
    try {
      st.stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 960 }, facingMode: "environment" }, audio: false });
    } catch (e) { body.innerHTML = `<div class="callout">Camera unavailable: ${esc(e.message)}</div>`; return; }
    video.srcObject = st.stream; await video.play();
    img.hidden = true; video.hidden = false;
    ov.destroy(); ov = new Overlay(stage, video); applyLayers();
    camBtn.textContent = "Stop webcam"; loopBtn.hidden = false;
  }
  function stopCam() {
    if (!st.stream) return;
    st.stream.getTracks().forEach((t) => t.stop()); st.stream = null; st.looping = false;
    video.hidden = true; img.hidden = false;
    ov.destroy(); ov = new Overlay(stage, img); applyLayers();
    camBtn.textContent = "Webcam"; loopBtn.hidden = true; loopBtn.textContent = "Live loop: off";
  }
  camBtn.addEventListener("click", () => (st.stream ? stopCam() : startCam()));
  loopBtn.addEventListener("click", async () => {
    st.looping = !st.looping;
    loopBtn.textContent = `Live loop: ${st.looping ? "on" : "off"}`;
    while (st.looping && st.stream) { await run({ quiet: true }); await new Promise((r) => setTimeout(r, 50)); }
  });

  // layers
  const applyLayers = () => { const l = {}; $$("[data-layer]", root).forEach((b) => (l[b.dataset.layer] = b.getAttribute("aria-pressed") === "true")); ov.setLayers(l); };
  $("[data-layers]", root).addEventListener("click", (e) => { const b = e.target.closest("[data-layer]"); if (!b) return; b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") !== "true"); applyLayers(); });
  applyLayers();

  // tabs
  $$("[data-tab]", root).forEach((b) => b.addEventListener("click", () => { st.tab = b.dataset.tab; $$("[data-tab]", root).forEach((x) => x.setAttribute("aria-selected", x === b)); render(); }));

  // run
  const runBtn = $("[data-run]", root);
  async function run({ quiet = false } = {}) {
    const src = st.stream ? video : img;
    if (!st.stream && !img.complete) await img.decode().catch(() => {});
    if (!quiet) stage.classList.add("is-busy");
    runBtn.disabled = true;
    try {
      const t0 = performance.now();
      const r = await mirage.describe(src, { options: options(), language: st.language || null, keywords: kw(), maxSide: st.maxSide });
      st.result = r.result; st.ms = r.ms;
      const f = formSpec();
      st.formResult = null;
      if (Object.keys(f).length && !st.stream) {
        const fr = await mirage.describe(src, { options: { sections: ["objects"], fields: ["bbox", "score"], form: f }, maxSide: st.maxSide });
        st.formResult = fr.result.form; st.formMs = fr.ms;
      }
      $("[data-timing]", root).textContent = `${Math.round(r.ms)} ms describe${st.formResult ? ` + ${Math.round(st.formMs)} ms form` : ""} · ${r.width}×${r.height} px · total ${Math.round(performance.now() - t0)} ms`;
      ov.set(st.result, { animate: !quiet });
      render();
      document.dispatchEvent(new CustomEvent("mirage:live", { detail: { ms: r.ms } }));
    } catch (e) {
      body.innerHTML = `<div class="callout">Mirage error: ${esc(e.message)}</div>`;
      st.looping = false;
    } finally {
      stage.classList.remove("is-busy");
      runBtn.disabled = false;
    }
  }
  runBtn.addEventListener("click", () => run());
  mirage.onStatus((s) => { const b = $("[data-busy]", root); if (s.phase === "loading") b.textContent = `Downloading Mirage · ${(s.received / 1e6).toFixed(1)} MB`; else if (s.phase === "running") b.textContent = "Running in WebAssembly…"; });

  function render() {
    const r = st.result;
    if (!r) return;
    const t = st.tab;
    if (t === "ask") { renderAsk(body, { id: st.exampleId || "custom", result: r, form: st.formResult, baked: null, live: true }); return; }
    if (t === "act") { renderPgAct(); return; }
    body.innerHTML =
      t === "scene" ? sceneHTML(r, st.language) :
      t === "objects" ? objectsHTML(r) :
      t === "text" ? textHTML(r) :
      t === "relations" ? relationsHTML(r) :
      t === "reasoning" ? reasoningHTML(r) :
      t === "form" ? formHTML(st.formResult, formSpec(), r) :
      `<button class="btn sm ghost" data-copy style="margin-bottom:8px">Copy JSON</button><pre class="json">${jsonHTML(st.formResult ? { ...r, form: st.formResult } : r)}</pre>`;
    $("[data-copy]", body)?.addEventListener("click", () => navigator.clipboard.writeText(JSON.stringify(st.formResult ? { ...r, form: st.formResult } : r, null, 2)));
    linkListToOverlay(body, ov);
  }

  // ----- ACT with your own tools -----
  const DEFAULT_TOOLS = ["set_lights", "set_ac", "send_alert", "create_ticket", "add_expense", "log_meter_reading", "set_reminder", "pick_object"];
  st.actTools = st.actTools || JSON.stringify(DEFAULT_TOOLS.map((n) => TOOLS[n]), null, 1);
  st.actInstr = st.actInstr || "";
  function renderPgAct() {
    const rows = textRows(st.result);
    body.innerHTML = `
      <p class="small" style="margin:0 0 8px">Write an instruction. If <i>quote OCR</i> is on, the text Mirage read is quoted into the request so Needle can pull values out of it. Edit the tools as JSON schemas. Needle does best with a short, direct instruction and a few tools.</p>
      <input type="text" data-instr placeholder="e.g. Turn off the lights in the office." value="${esc(st.actInstr)}" aria-label="Instruction">
      <label class="small" style="display:flex;gap:6px;align-items:center;margin:8px 0"><input type="checkbox" data-quote ${rows.length ? "checked" : ""}> quote OCR text (${rows.length} line${rows.length === 1 ? "" : "s"})</label>
      <details><summary class="small">Tools (${JSON.parse(st.actTools).length})</summary><textarea data-tools rows="10" aria-label="Tools JSON">${esc(st.actTools)}</textarea></details>
      <button class="btn sm" data-go style="margin:10px 0">Build request</button>
      <div data-out></div>`;
    const go = () => {
      st.actInstr = body.querySelector("[data-instr]").value.trim();
      st.actTools = body.querySelector("[data-tools]").value;
      let tools;
      try { tools = JSON.parse(st.actTools); } catch (e) { body.querySelector("[data-out]").innerHTML = `<div class="callout">Tools JSON is invalid: ${esc(e.message)}</div>`; return; }
      if (!st.actInstr) { body.querySelector("[data-out]").innerHTML = `<p class="muted small">Write an instruction first.</p>`; return; }
      const quote = body.querySelector("[data-quote]").checked && rows.length;
      const request = quote ? `${st.actInstr.replace(/[.\s]+$/, "")}: "${rows.slice(0, 16).join(" / ")}"` : st.actInstr;
      const names = new Set((st.result.objects || []).map((o) => o.name.toLowerCase()));
      const plan = { gate: { go: true, why: `your instruction · Mirage saw ${[...names].slice(0, 6).join(", ") || "no objects"}` }, request, tools, ground: null, ctx: { names } };
      renderAct(body.querySelector("[data-out]"), { id: "custom", custom: plan, result: st.result, form: st.formResult, live: true });
    };
    body.querySelector("[data-go]").addEventListener("click", go);
  }

  loadExample(st.exampleId);
}
