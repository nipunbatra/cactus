import { EXAMPLES, CATEGORIES, SKILLS, byId } from "./examples.js";
import { Explorer, runMirage, getLive } from "./explorer.js";
import { Overlay } from "./overlay.js";
import { countsByName, esc } from "./views.js";
import * as mirage from "./mirage-client.js";
import { renderAsk, fmtCall } from "./lang-views.js";
import { ACT, actPlan, groundCheck } from "./agents.js";
import * as needle from "./needle-client.js";

// Start fetching Mirage (23 MB, cached after the first visit) as soon as the page is idle:
// every figure on this page is computed live on the visitor's device.
(window.requestIdleCallback || ((f) => setTimeout(f, 600)))(() => mirage.preload());

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const toast = (msg) => { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 2600); };

/** Run fn once when el scrolls near the viewport. */
function whenVisible(el, fn, margin = "300px") {
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); fn(); } }, { rootMargin: margin });
  io.observe(el);
}

// ---------------- theme, nav, progress ----------------
(function chrome() {
  const saved = (() => { try { return localStorage.getItem("theme"); } catch { return null; } })();
  if (saved) document.documentElement.dataset.theme = saved;
  $("#theme-btn").addEventListener("click", () => {
    const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    const next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch {}
    window.dispatchEvent(new Event("themechange"));
  });
  const bar = $("#progress"), top = $("#topbar");
  const links = $$(".topnav a");
  const sections = links.map((a) => $(a.getAttribute("href")));
  const onScroll = () => {
    const h = document.documentElement;
    bar.style.width = `${(h.scrollTop / Math.max(1, h.scrollHeight - h.clientHeight)) * 100}%`;
    top.classList.toggle("scrolled", h.scrollTop > 10);
    let cur = -1;
    sections.forEach((s, i) => { if (s && s.getBoundingClientRect().top < 140) cur = i; });
    links.forEach((a, i) => a.classList.toggle("active", i === cur));
  };
  addEventListener("scroll", onScroll, { passive: true });
  onScroll();
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { rootMargin: "-40px" });
  $$(".reveal").forEach((el) => io.observe(el));
})();

// ---------------- model status pill ----------------
(function pill() {
  const p = $("#model-pill"), txt = $("[data-text]", p);
  mirage.onStatus((s) => {
    p.dataset.phase = s.phase;
    txt.textContent =
      s.phase === "idle" ? "Model not loaded" :
      s.phase === "loading" ? `Loading ${Math.min(100, Math.round((s.received / s.total) * 100))}%` :
      s.phase === "running" ? "Running…" :
      s.phase === "ready" ? `Mirage ready · loaded in ${(s.loadMs / 1000).toFixed(1)} s` :
      `Error: ${s.error}`;
  });
  const load = () => { mirage.preload(); toast("Downloading Mirage (≈23 MB). It is cached for next time."); };
  p.addEventListener("click", load);
  $("#hero-load").addEventListener("click", load);
})();

// ---------------- hero (live) ----------------
(async function hero() {
  const ids = ["living-room", "receipt", "traffic-junction", "kitchen-appliances", "aqi-monitor", "polish-bakery", "construction-site"];
  const stage = $("#hero-stage"), img = $("#hero-img");
  const ov = new Overlay(stage, img, { layers: { boxes: true, masks: true, labels: true, text: true } });
  const dots = $("#hero-dots"), cap = $("#hero-cap");
  dots.innerHTML = ids.map((id, i) => `<button aria-label="${esc(byId[id].title)}" data-i="${i}"></button>`).join("");
  let i = 0, timer, token = 0;
  const status = () => {
    const s = mirage.status;
    return s.phase === "loading" ? `downloading Mirage ${(s.received / 1e6).toFixed(1)} / 23 MB…` : "running Mirage on your device…";
  };
  const show = async (k) => {
    const my = ++token;
    i = (k + ids.length) % ids.length;
    const id = ids[i];
    $$("button", dots).forEach((b, j) => b.classList.toggle("on", j === i));
    ov.set(null);
    img.src = `examples/${id}.jpg`;
    await img.decode().catch(() => {});
    cap.innerHTML = `<b>${esc(byId[id].title)}</b> · ${status()}`;
    const v = await runMirage(img, id).catch(() => null);
    if (my !== token || !v) return;
    ov.set(v.result, { animate: true });
    cap.innerHTML = `<b>${esc(byId[id].title)}</b> · <span class="live-dot"></span>live: ${v.result.objects?.length || 0} objects, ${v.result.text?.length || 0} text lines in ${Math.round(v.ms)} ms on your device`;
  };
  mirage.onStatus((s) => { if (s.phase === "loading" && !getLive(ids[i])) cap.innerHTML = `<b>${esc(byId[ids[i]].title)}</b> · ${status()}`; });
  const loop = () => { clearInterval(timer); timer = setInterval(() => show(i + 1), 6500); };
  dots.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { show(+b.dataset.i); loop(); } });
  stage.addEventListener("pointerenter", () => clearInterval(timer));
  stage.addEventListener("pointerleave", loop);
  await show(0);
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) loop();
})();

// ---------------- 01 main explorer ----------------
(() => new Explorer($("#explorer-main"), {
  examples: ["living-room", "kitchen-appliances", "receipt", "dog-park", "traffic-junction", "fridge", "paris-sign", "aqi-monitor", "empty-office", "stubble-burning"],
  tab: "scene",
}))();

// ---------------- 02 skills ----------------
const SKILL_DEFS = [
  { key: "describe", ico: "◉", blurb: "Scene, lighting, attributes", tab: "scene", ex: ["living-room", "solar-dusty", "stubble-burning", "dashboard"],
    text: "Mirage starts with the scene: what kind of place it is, the lighting, the surface, the time of day. Then it gives attributes for each object (colour, material, label). The record is structured, so you can filter it: <i>every red object</i>, <i>anything metal on the table</i>." },
  { key: "detect", ico: "▢", blurb: "Open-vocabulary boxes", tab: "objects", ex: ["kitchen-appliances", "traffic-junction", "empty-office", "fridge"],
    text: "Up to 64 boxes, named by the language decoder, not taken from a fixed class list. Boxes use a 0–1000 coordinate frame relative to the image. Boxes of one entity share an <code>id</code>." },
  { key: "segment", ico: "◐", blurb: "A mask per object", tab: "masks", ex: ["waste-bin", "dog-park", "robot-table", "kitchen-appliances"],
    text: "Every described object can come with a mask: one outline, separate pieces, a merged path, or a run-length bitmap. Masks come from 32 shared prototypes, so each extra mask costs almost nothing." },
  { key: "ocr", ico: "Aa", blurb: "306 Latin characters", tab: "text", ex: ["receipt", "aqi-monitor", "bus-stop", "star-label", "water-meter", "whiteboard"],
    text: "Detected text crops go to a small CTC reader with a 306-character Latin alphabet. Each line comes back with a box and a score. It reads the receipt and the PM2.5 monitor well. It ignores the Gujarati on the bus stop, as designed, and struggles with handwriting." },
  { key: "count", ico: "#", blurb: "Instances, not guesses", tab: "objects", ex: ["campus-bikes", "parking-aerial", "construction-site", "empty-office"],
    text: "Count with the detector: group the boxes by name. That gave 6 bicycles (7 in the image) and 43 monitors. The form's bounded-integer field is also shown on the Decision tab. In our tests it collapsed towards 0, so treat it with care." },
  { key: "decide", ico: "✓", blurb: "Constrained decision forms", tab: "form", ex: ["ac-window", "ev-charging", "empty-office", "solar-dusty", "camera-trap", "robot-table"],
    text: "Give Mirage a form: an <code>enum</code> of answers, a bounded <code>integer</code>, a short <code>string</code>. Every candidate is scored, including an explicit <i>abstain</i>. When the model is unsure, it says so (see the robot table) instead of making something up." },
  { key: "relate", ico: "↔", blurb: "Who is on, in, holding what", tab: "relations", ex: ["living-room", "kitchen-appliances", "fridge", "dog-park"],
    text: "Relations and events refer to objects by <code>id</code>. That turns the record into a small graph a planner, a robot or an LLM can walk: <i>table on rug</i>, <i>lamp next to sofa</i>." },
  { key: "multilingual", ico: "文", blurb: "en de fr es it nl pl", tab: "scene", ex: ["dog-park", "polish-bakery", "paris-sign", "living-room"], languages: ["en", "de", "fr", "es", "it", "nl", "pl"],
    text: "Pass <code>language</code> and the whole record (scene, names, attributes) is written in German, French, Spanish, Italian, Dutch or Polish. Press a language button to re-run live." },
  { key: "ask", ico: "?", blurb: "+ Qwen3-0.6B on WebGPU", tab: "ask", ex: ["receipt", "aqi-monitor", "campus-bikes", "medicine", "living-room", "traffic-junction"],
    text: "General question answering. A small text-only LLM reads Mirage's record and answers in a sentence: <i>what is the total</i>, <i>what is the PM2.5 reading</i>, <i>how often should it be taken</i>. A 0-parameter rule reader answers beside it, so you can see where the LLM adds something and where it goes wrong." },
  { key: "act", ico: "⚡", blurb: "+ Needle tool calls", tab: "act", ex: ["empty-office", "receipt", "ac-window", "medicine", "robot-table", "waste-bin"],
    text: "Mirage's checks and OCR decide whether to act. Needle, Cactus's 35 MB tool-calling model, turns the request into a schema-valid call. Lights off, expense filed, reminder set. Low-confidence calls are withheld, and a grounding check blocks actions on objects Mirage never saw." },
];

(function skills() {
  $("#skill-index").innerHTML = SKILL_DEFS.map((s) => `<a class="skill-card" href="#try-${s.key}"><span class="ico">${s.ico}</span><b>${SKILLS[s.key]}</b><span>${s.blurb}</span></a>`).join("");
  $("#skill-sections").innerHTML = SKILL_DEFS.map((s, i) => `
    <div class="skill" id="try-${s.key}">
      <div class="skill-head">
        <div><span class="cat">Skill ${i + 1} of ${SKILL_DEFS.length}${i >= 8 ? " · with a language model" : ""}</span><h3>${SKILLS[s.key]}</h3></div>
        <p style="margin:0">${s.text}</p>
      </div>
      <div data-skill="${s.key}"></div>
    </div>`).join("");
  for (const s of SKILL_DEFS) {
    const el = $(`[data-skill="${s.key}"]`);
    new Explorer(el, { examples: s.ex, tab: s.tab, languages: s.languages, tabs: ["scene", "objects", "masks", "text", "relations", "form", "ask", "act", "json"] });
  }
})();

// ---------------- 03 gallery ----------------
(function gallery() {
  const filters = [["all", "All 32"], ["lab", "Sustainability lab picks"], ...Object.entries(CATEGORIES).map(([k, v]) => [k, v.label])];
  let active = "all";
  $("#filters").innerHTML = filters.map(([k, l]) => `<button class="chip" data-f="${k}" aria-pressed="${k === active}">${k in CATEGORIES ? `<span class="sw" style="background:${CATEGORIES[k].color}"></span>` : ""}${esc(l)}</button>`).join("");
  $("#gallery").innerHTML = EXAMPLES.map((ex) => `
    <button class="app-card" data-id="${ex.id}" data-cat="${ex.cat}" data-lab="${!!ex.lab}">
      <div class="thumb"><img src="examples/thumb/${ex.id}.jpg" alt="" loading="lazy"></div>
      <div class="body">
        <span class="cat" style="color:${CATEGORIES[ex.cat].color}"><i style="background:${CATEGORIES[ex.cat].color}"></i>${CATEGORIES[ex.cat].label}</span>
        <h4>${esc(ex.title)}</h4>
        <div class="chips" style="gap:4px">${ex.lab ? `<span class="tag tag-lab">lab</span>` : ""}${ex.skills.map((s) => `<span class="tag">${SKILLS[s]}</span>`).join("")}<span class="tag">Ask</span>${ACT[ex.id] ? `<span class="tag">Act</span>` : ""}</div>
        <p class="small muted" style="margin:0">${esc(ex.story.split(". ")[0])}.</p>
        <div class="answer">▶ open to run it live</div>
      </div>
    </button>`).join("");
  $("#filters").addEventListener("click", (e) => {
    const b = e.target.closest("[data-f]"); if (!b) return;
    active = b.dataset.f;
    $$("#filters .chip").forEach((c) => c.setAttribute("aria-pressed", c === b));
    $$(".app-card").forEach((c) => { c.hidden = !(active === "all" || (active === "lab" ? c.dataset.lab === "true" : c.dataset.cat === active)); });
  });
  const modal = $("#app-modal");
  let modalExplorer = null;
  $("#gallery").addEventListener("click", (e) => {
    const card = e.target.closest(".app-card"); if (!card) return;
    const ex = byId[card.dataset.id];
    $("#modal-cat").innerHTML = `${CATEGORIES[ex.cat].label}${ex.lab ? " · sustainability lab" : ""}`;
    $("#modal-title").textContent = ex.title;
    $("#modal-story").textContent = ex.story;
    modal.showModal();
    modal.dataset.id = ex.id;
    const tab = ex.form ? "form" : ex.skills.includes("ocr") ? "text" : "objects";
    if (!modalExplorer) modalExplorer = new Explorer($("#modal-explorer"), { examples: [ex.id], thumbs: false, tab });
    else { modalExplorer.setTab(tab); modalExplorer.show(ex.id); }
    history.replaceState(null, "", `#app-${ex.id}`);
  });
  document.addEventListener("app:open", (e) => {
    const card = $(`.app-card[data-id="${e.detail.id}"]`);
    if (!card) return;
    card.click();
    if (e.detail.tab) setTimeout(() => modalExplorer?.setTab(e.detail.tab), 0);
  });
  $("#modal-close").addEventListener("click", () => modal.close());
  modal.addEventListener("click", (e) => { if (e.target === modal) modal.close(); });
  modal.addEventListener("close", () => history.replaceState(null, "", "#applications"));
  $("#modal-pg").addEventListener("click", () => {
    modal.close();
    document.dispatchEvent(new CustomEvent("playground:load", { detail: { id: modal.dataset.id } }));
    $("#playground").scrollIntoView();
  });
  const m = location.hash.match(/^#app-([a-z0-9-]+)$/);
  if (m && byId[m[1]]) setTimeout(() => $(`.app-card[data-id="${m[1]}"]`)?.click(), 300);
})();

// ---------------- 04 architecture ----------------
(function arch() {
  const N = [
    { k: "img", x: 6, y: 88, w: 104, t: "Image", s: "→ 512 px canvas", d: "<b>Input.</b> RGB pixels of any size. Aspect ratio is kept on a 512&nbsp;px canvas. The browser build here caps input at 1024&nbsp;px on each side, and this page downsizes to 768 first." },
    { k: "stem", x: 136, y: 88, w: 140, t: "Conv stem", s: "5 stages → 16×16", d: "<b>Convolutional stem.</b> Five stages with widths 32, 64, 128, 256 and 512 bring the 512&nbsp;px canvas down to a <b>16&nbsp;×&nbsp;16</b> grid. Its finer stages also feed the detection and mask heads, so they get high-resolution features without running the encoder at that resolution." },
    { k: "body", x: 306, y: 30, w: 172, t: "16 body blocks", s: "dwconv · HConvGLU · GRN", d: "<b>16 body blocks.</b> Each one is a gated depthwise convolution, an HConvGLU mixer (Hadamard transform, 65-wide bands, gate) and Global Response Normalisation. Width 512. Weights were initialised with Gabor filters." },
    { k: "attn", x: 306, y: 146, w: 172, t: "12 attention blocks", s: "GQA · 4 registers", d: "<b>12 attention blocks</b> over the 256 image cells. Grouped-query attention (4 query heads, 1 shared key/value head, qk 32, v 64), 4 register tokens as scratch space, and a gated level memory that blends earlier features into the final grid without adding tokens. Each block also has an HConvGLU." },
    { k: "mem", x: 508, y: 88, w: 158, t: "Image memory", s: "256 cells + box slots", d: "<b>Image memory.</b> 16&nbsp;×&nbsp;16&nbsp;×&nbsp;512 encoder cells, plus one <i>region slot</i> per proposed box: its centre feature (128-d), corner code (64-d) and pooled encoder feature (512-d). The decoder attends to this memory and points at slots, so it never writes coordinates as text." },
    { k: "det", x: 700, y: 10, w: 158, t: "Detection head", s: "64×64 heatmaps", d: "<b>Detection.</b> On a 64&nbsp;×&nbsp;64 pyramid level, each cell predicts 2 centre heat logits (object and text), 4 sizes and 4 offsets. A 3&nbsp;×&nbsp;3 peak filter and top-k give up to <b>64 object</b> and <b>32 text</b> boxes, in 0–1000 coordinates. It assigns no class names." },
    { k: "mask", x: 700, y: 70, w: 158, t: "Mask head", s: "32 prototypes", d: "<b>Masks.</b> 32 prototype maps at 128&nbsp;×&nbsp;128, computed once per image. Each object reads 32 coefficients at its box centre, and its mask is σ(a·P) cropped to the box. Polygons are traced at 0.5 with marching squares." },
    { k: "ctc", x: 700, y: 130, w: 158, t: "CTC reader", s: "48 px text crops", d: "<b>Text reader.</b> Crops resized to 48&nbsp;px high are read through overlapping 320&nbsp;px windows (stride 224). Output is 80 frames of 384 features, then greedy CTC over 306 Latin characters. Reader output goes straight into the JSON, not back into the language decoder." },
    { k: "dec", x: 700, y: 190, w: 158, t: "Decoder", s: "8 layers · 4 mHC lanes", d: "<b>Language decoder.</b> 8 layers of the “Simple Attention” family shared with Needle and Whistle (2 kv heads, qk 48, v 64), Hadamard MLPs, hashed <i>engram</i> lookups (18,432 slots) and 4 mHC residual lanes. It cross-attends to image memory and writes compact line-based fields. Vocabulary 8192, up to 1536 tokens." },
    { k: "json", x: 888, y: 100, w: 100, t: "JSON", s: "the record", d: "<b>Output.</b> The runtime expands the decoder's compact fields into JSON: scene, objects (id, name, bbox, score, description, mask), text, relations, events, reasoning and form. Region references are resolved to geometry here." },
  ];
  const H = 46;
  const byK = Object.fromEntries(N.map((n) => [n.k, n]));
  const E = [["img", "stem"], ["stem", "body"], ["body", "attn"], ["attn", "mem"], ["stem", "det"], ["stem", "mask"], ["mem", "det"], ["mem", "dec"], ["det", "ctc"], ["det", "mask"], ["mask", "json"], ["ctc", "json"], ["dec", "json"], ["det", "json"]];
  const port = (n, side) => side === "r" ? [n.x + n.w, n.y + H / 2] : [n.x, n.y + H / 2];
  const path = (a, b) => {
    const A = byK[a], B = byK[b];
    if (a === "body" && b === "attn") return `M${A.x + A.w / 2},${A.y + H} L${B.x + B.w / 2},${B.y - 2}`;
    if (a === "det" && (b === "ctc" || b === "mask")) return `M${A.x + A.w - 14},${A.y + H} L${A.x + A.w - 14},${B.y - 2}`;
    const [x1, y1] = port(A, "r"), [x2, y2] = port(B, "l");
    const mx = (x1 + x2) / 2;
    return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2 - 2},${y2}`;
  };
  const svg = `<svg viewBox="0 0 994 250" role="img" aria-label="Mirage architecture diagram">
    <defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="var(--ink-3)"/></marker></defs>
    ${E.map(([a, b]) => `<path class="edge" d="${path(a, b)}"/>`).join("")}
    <path class="flow" d="${[["img","stem"],["stem","body"],["body","attn"],["attn","mem"],["mem","dec"],["dec","json"]].map(([a,b])=>path(a,b)).join(" ")}"/>
    ${N.map((n) => `<g class="node" data-k="${n.k}" tabindex="0" role="button" style="cursor:pointer"><rect x="${n.x}" y="${n.y}" width="${n.w}" height="${H}" rx="9"/><text x="${n.x + 10}" y="${n.y + 19}">${n.t}</text><text class="sub" x="${n.x + 10}" y="${n.y + 35}">${n.s}</text></g>`).join("")}
  </svg>`;
  $("#arch").innerHTML = `<div style="overflow-x:auto"><div style="min-width:760px">${svg}</div></div>`;
  const pick = (k) => {
    $$("#arch .node").forEach((g) => g.classList.toggle("on", g.dataset.k === k));
    $("#arch-detail").innerHTML = byK[k].d;
  };
  $$("#arch .node").forEach((g) => {
    g.addEventListener("click", () => pick(g.dataset.k));
    g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(g.dataset.k); } });
  });
  pick("attn");
})();

// widgets (separate modules; each exports mount(el)). Mounted up front so the layout is stable
// for anchor links; each widget starts its own GPU work only when it scrolls into view.
$$("[data-widget]").forEach(async (el) => {
  try {
    const m = await import(`./widgets/${el.dataset.widget}.js`);
    m.mount(el);
  } catch (e) {
    console.error(e);
    el.innerHTML = `<div class="widget"><p class="muted small">This interactive figure failed to load: ${esc(e.message)}</p></div>`;
  }
});

// After lazy content settles, re-align the initial #hash target.
if (location.hash && !location.hash.startsWith("#app-")) {
  const t = document.querySelector(location.hash);
  if (t) {
    const timers = [300, 900, 1800].map((ms) => setTimeout(() => t.scrollIntoView(), ms));
    const stop = () => timers.forEach(clearTimeout);
    ["wheel", "touchstart", "keydown", "pointerdown"].forEach((ev) => addEventListener(ev, stop, { once: true, passive: true }));
  }
}

// ---------------- 05 speed ----------------
(function speed() {
  const base = [
    { l: "Galaxy S26 · NPU", ms: 74, cls: "hi" },
    { l: "Laptop CPU · warm median", ms: 77.5 },
    { l: "Galaxy S26 · CPU", ms: 107 },
  ];
  const mine = [];
  const draw = () => {
    const rows = [...base, ...mine];
    const max = Math.max(...rows.map((r) => r.ms), 200);
    const lg = (v) => Math.log10(Math.max(10, v)) - 1;
    $("#speed-chart").innerHTML = rows.map((r) => `<div class="hbar ${r.cls || ""}"><span>${esc(r.l)}</span><span class="track"><span class="fill" style="width:${(lg(r.ms) / lg(max)) * 100}%">${r.ms >= 1000 ? (r.ms / 1000).toFixed(2) + " s" : Math.round(r.ms) + " ms"}</span></span></div>`).join("") +
      `<p class="tiny muted" style="margin:4px 0 0">Bar length is on a log scale.</p>`;
  };
  draw();
  const env = async () => {
    const gpu = navigator.gpu ? await navigator.gpu.requestAdapter().then((a) => a ? (a.info?.vendor || "WebGPU adapter") : "no adapter").catch(() => "unavailable") : "not supported";
    $("#bench-env").innerHTML = `This device: ${navigator.hardwareConcurrency || "?"} logical cores · WebAssembly ${typeof WebAssembly === "object" ? "✓" : "✗"} · cross-origin isolated (threads) ${self.crossOriginIsolated ? "✓" : "✗ (single-threaded build)"} · WebGPU: ${esc(gpu)}`;
  };
  env();
  document.addEventListener("mirage:live", (e) => {
    const r = mine.find((m) => m.k === "last") || (mine.push({ k: "last", cls: "you" }), mine.at(-1));
    r.l = `This browser · last live run`; r.ms = e.detail.ms; draw();
  });
  $("#bench-btn").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      const img = new Image(); img.src = "examples/living-room.jpg"; await img.decode();
      const run = async (label, options, k) => {
        const ts = [];
        for (let i = 0; i < 3; i++) { btn.textContent = `${label} ${i + 1}/3…`; ts.push((await mirage.describe(img, { options, maxSide: 512 })).ms); }
        ts.sort((a, b) => a - b);
        const row = mine.find((m) => m.k === k) || (mine.push({ k, cls: "you" }), mine.at(-1));
        row.l = `This browser · ${label} (median)`; row.ms = ts[1]; draw();
      };
      btn.textContent = "Loading model…";
      await run("objects + boxes", { sections: ["objects"], fields: ["bbox", "score"] }, "light");
      await run("full record", mirage.DEFAULT_OPTIONS, "full");
      btn.textContent = "Run again";
    } catch (e) { toast(e.message); btn.textContent = "Benchmark this device"; }
    btn.disabled = false;
  });
})();

// ---------------- 06 ASK ----------------
(function ask() {
  const rows = [
    ["Question only", 9.3], ["Scene fields only", 28.1], ["Record, no trace", 33.1, "hi"], ["Record + reasoning trace", 31.3], ["Another image's record", 22.2],
  ];
  $("#vqa-chart").innerHTML = rows.map(([l, v, c]) => `<div class="hbar ${c || ""}"><span>${l}</span><span class="track"><span class="fill" style="width:${(v / 40) * 100}%">${v}</span></span></div>`).join("");
  const sel = $("#qa-example");
  sel.innerHTML = EXAMPLES.map((e) => `<option value="${e.id}">${esc(e.title)}</option>`).join("");
  sel.value = "receipt";
  const setEx = async () => {
    const id = sel.value, img = $("#qa-img");
    img.src = `examples/${id}.jpg`;
    $("#qa-panel").innerHTML = `<p class="small muted">Step 1: Mirage is reading this image on your device…</p>`;
    try {
      const v = await runMirage(img, id);
      if (sel.value !== id) return;
      renderAsk($("#qa-panel"), { id, result: v.result, form: v.form });
      $("#qa-panel").insertAdjacentHTML("afterbegin", `<p class="tiny muted" style="margin:0 0 8px">Step 1 done: Mirage read the image in ${Math.round(v.ms)} ms. Step 2: ask the LLM.</p>`);
    } catch (e) { $("#qa-panel").innerHTML = `<div class="callout">Mirage failed: ${esc(e.message)}</div>`; }
  };
  sel.addEventListener("change", setEx);
  whenVisible(sel, setEx);
})();

// ---------------- 07 ACT ----------------
(function act() {
  const grid = $("#act-grid");
  const ids = Object.keys(ACT);
  grid.innerHTML = ids.map((id) => `<div class="act-row" data-id="${id}" role="group">
      <img src="examples/thumb/${id}.jpg" alt="" loading="lazy">
      <span class="act-title">${esc(byId[id].title)}</span>
      <span class="act-gate" data-gate>Mirage checks the photo, then Needle may call ${ACT[id].tools.map((t) => `<code>${t}</code>`).join(", ")}</span>
      <span class="act-call" data-call><button class="btn sm" data-go>▶ Run see → act</button> <button class="btn sm ghost" data-open>details</button></span>
    </div>`).join("");
  const imgs = {};
  grid.addEventListener("click", async (e) => {
    const row = e.target.closest(".act-row");
    if (!row) return;
    const id = row.dataset.id;
    if (e.target.closest("[data-open]")) { document.dispatchEvent(new CustomEvent("app:open", { detail: { id, tab: "act" } })); return; }
    if (!e.target.closest("[data-go]")) return;
    const call = $("[data-call]", row), gate = $("[data-gate]", row);
    call.innerHTML = `<span class="muted">1/2 Mirage is looking…</span>`;
    try {
      const img = imgs[id] || (imgs[id] = Object.assign(new Image(), { src: `examples/${id}.jpg` }));
      const v = await runMirage(img, id);
      const plan = actPlan(id, v.result, v.form);
      gate.innerHTML = `${plan.gate.go ? "✓" : "✗"} ${esc(plan.gate.why)} <span class="tiny muted">(Mirage ${Math.round(v.ms)} ms)</span>`;
      if (!plan.gate.go) { call.innerHTML = `<span class="muted">no action: the gate stayed closed</span> <button class="btn sm ghost" data-open>details</button>`; return; }
      call.innerHTML = `<span class="muted">2/2 Needle is deciding…</span>`;
      const r = await needle.run(plan.tools, plan.request);
      const c = r.result.function_calls?.[0], sup = r.result.suppressed_calls?.[0], g = c ? groundCheck(plan, c) : null;
      call.innerHTML = (c ? (g && !g.ok ? `<s>${esc(fmtCall(c))}</s> <span class="tag">blocked: not detected</span>` : `<b>${esc(fmtCall(c))}</b> <span class="tag">${r.result.confidence.toFixed(2)}</span>`)
        : sup ? `<s class="muted">${esc(fmtCall(sup))}</s> <span class="tag">withheld ${r.result.confidence.toFixed(2)}</span>` : `<span class="muted">no call</span>`)
        + ` <span class="tiny muted">${Math.round(r.ms)} ms</span> <button class="btn sm ghost" data-open>details</button>`;
    } catch (err) { call.innerHTML = `<span class="muted">error: ${esc(err.message)}</span>`; }
  });
})();

// ---------------- 07 playground ----------------
whenVisible($("#pg"), async () => (await import("./playground.js")).mount($("#pg")), "600px");

// ---------------- 08 code ----------------
(function code() {
  const tabs = {
    Python: `pip install -U "cactus-compute[vision]"

import cactus

vision = cactus.Mirage()            # fetches engine + mirage.cact once, then cached
result = vision.describe("photo.jpg")
print(result["scene"], [o["name"] for o in result["objects"]])

# Only what you need: objects + text, with polygon masks
result = vision.describe(
    "photo.jpg",
    sections=["objects", "text"],
    fields=["bbox", "score", "mask"],
    mask_format="polygons",          # largest | polygons | merged | bitmap
    conf=0.3, max_objects=32,
    language="de",                   # en de fr es it nl pl
)

# A decision form: ordered, constrained fields
form = vision.extract("photo.jpg", {
    "window":  {"enum": ["open", "closed"]},
    "people":  {"type": "integer", "minimum": 0, "maximum": 10},
})
print(form["form"]["window"])        # {"value": "open", "probabilities": {..., "-": abstain}}`,
    C: `#include "cactus.h"

// load once (weights are a single memory-mappable .cact file)
cactus_load(cact_bytes, cact_len);

char out[1 << 20];
const char *opts =
  "{\\"sections\\":[\\"scene\\",\\"objects\\",\\"text\\"],"
  "\\"fields\\":[\\"bbox\\",\\"score\\",\\"mask\\"],"
  "\\"mask_format\\":\\"polygons\\"}";

int n = cactus_describe(rgb, width, height, opts,
                        "en",        /* language          */
                        NULL,        /* keywords, \\n-sep  */
                        out, sizeof out);
if (n < 0) fprintf(stderr, "%s\\n", cactus_last_error());`,
    Browser: `// mirage.worker.js: what this page does
const BASE = "https://huggingface.co/Cactus-Compute";
importScripts(\`\${BASE}/cactus/resolve/<rev>/releases/4.0.0/wasm/cactus.js\`);
const engine = await createCactus({ wasmBinary });   // 1.2 MB, SHA-256 checked

const cact = new Uint8Array(await (await fetch(\`\${BASE}/mirage/resolve/<rev>/mirage.cact\`)).arrayBuffer());
const p = engine._malloc(cact.length);
engine.HEAPU8.set(cact, p);
engine._cactus_load(p, BigInt(cact.length));

// rgb: Uint8Array(width * height * 3), max 1024 px per side
const out = engine._malloc(16 << 20);
const img = engine._malloc(rgb.length); engine.HEAPU8.set(rgb, img);
engine.ccall("cactus_describe", "number",
  ["number","number","number","string","string","string","number","number"],
  [img, width, height, JSON.stringify(options), "en", null, out, 16 << 20]);
const result = JSON.parse(engine.UTF8ToString(out));`,
  };
  const names = Object.keys(tabs);
  $("#code").innerHTML = `<div class="codetabs"><div class="tabs" role="tablist">${names.map((n, i) => `<button role="tab" data-t="${n}" aria-selected="${i === 0}">${n}</button>`).join("")}</div><button class="copy">copy</button><pre><code></code></pre></div>`;
  const show = (n) => { $("#code code").textContent = tabs[n]; $$("#code [data-t]").forEach((b) => b.setAttribute("aria-selected", b.dataset.t === n)); $("#code").dataset.cur = n; };
  $$("#code [data-t]").forEach((b) => b.addEventListener("click", () => show(b.dataset.t)));
  $("#code .copy").addEventListener("click", () => navigator.clipboard.writeText(tabs[$("#code").dataset.cur]).then(() => toast("Copied")));
  show("Python");
})();

// ---------------- 09 limits ----------------
(function limits() {
  const L = [
    ["Satellite views are off-distribution", "brick-kilns", "Top-down brick kilns came back as <b>“car ×25, pit bull ×6”</b>, and the form said <code>kilns = 0</code> at 95%. Remote sensing needs a fine-tune, which the Cactus platform offers for Needle."],
    ["Integer form fields collapse to 0", "parking-aerial", "<code>cars</code> (0–30) returned <b>0 at 98%</b> on a lot where the detector drew <b>10 car boxes</b>. Count with detections. Keep integer fields for small, salient quantities."],
    ["Short text form fields wander", "ac-window", "Asked for the AC set-point as a string, the form wrote <b>“curtains”</b>. The OCR section is the reliable way to read text. We removed string fields from this page's forms."],
    ["Accents and odd glyphs get lost", "paris-sign", "<b>“CAFE DE LA PA”</b> lost its É, PIECZYWO came back as <b>“PIECaY”</b>, handwriting became <b>“Cue of Friuy”</b>, and ₹ is not in the alphabet. Cactus's own example misreads ARRÊT as ARRÉT."],
    ["Confident, wrong names", "camera-trap", "An IR nilgai was named <b>“horse”</b>, and the decision chose <b>dog (53%)</b>. A construction site gained a <b>“wheelchair”</b>. Names come from a 51M-parameter decoder, so verify them before acting."],
    ["Abstention is a feature, use it", "robot-table", "Asked which object to pick, the model chose <b>abstain at 72%</b>. In a robot loop, treat “-” as “ask again or move the camera”. Do not take the top choice anyway."],
    ["Rotated text is skipped", "bookshelf", "The reader works on horizontal lines. Vertical book spines produced <b>no text at all</b>. Rotate crops yourself if your domain needs it."],
    ["A 0.6B reader still makes things up", "traffic-junction", "Reading Mirage's record, Qwen3-0.6B answered <b>“13 buses”</b> when 2 were detected. It said the air was <b>“healthy”</b> next to OCR reading UNHEALTHY, and it added a <b>$</b> to a rupee receipt. Show the record next to the answer, as this page does."],
    ["Needle wants short, direct requests", "receipt", "Quoting the whole receipt with 8 tools led Needle to <b>withhold</b> its call (confidence 0.08). A gate that quotes just the merchant and TOTAL lines produced <b>add_expense(BLUE TOKAI CAFE, 412)</b> at 0.79."],
    ["The browser is the slow target", null, "Single-threaded WebAssembly takes about 1–1.5&nbsp;s per full record on a recent laptop, against 74&nbsp;ms on the S26 NPU. For live video in a browser, ask for fewer sections and fields, or send a smaller image."],
  ];
  $("#limits-grid").innerHTML = L.map(([t, id, body]) => `<div class="limit">${id ? `<button class="app-card" data-open="${id}" style="all:unset;cursor:pointer;display:block;margin:-16px -18px 12px;border-radius:14px 14px 0 0;overflow:hidden;aspect-ratio:16/7;background:#111"><img src="examples/thumb/${id}.jpg" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover;display:block"></button>` : ""}<h4>${t}</h4><p style="margin:0">${body}</p></div>`).join("");
  $("#limits-grid").addEventListener("click", (e) => { const b = e.target.closest("[data-open]"); if (b) $(`#gallery .app-card[data-id="${b.dataset.open}"]`)?.click(); });
})();
