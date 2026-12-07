// A figure that shows one image + Mirage overlay + tabbed result panel.
// Everything is computed LIVE on the visitor's device: Mirage runs in a Web Worker the
// moment the figure scrolls into view (the model is cached after the first download).
import { Overlay } from "./overlay.js";
import { sceneHTML, objectsHTML, textHTML, relationsHTML, reasoningHTML, formHTML, jsonHTML, linkListToOverlay, linkedBox, esc } from "./views.js";
import { byId } from "./examples.js";
import { renderAsk, renderAct } from "./lang-views.js";
import * as mirage from "./mirage-client.js";

/** Live results for this session, keyed "id|lang". */
export const live = new Map();
const inflight = new Map();
export const liveKey = (id, lang) => `${id}|${lang || byId[id]?.language || ""}`;
export const getLive = (id, lang) => live.get(liveKey(id, lang));

/** Run Mirage (describe + optional decision form) on an example image, deduplicated. */
export function runMirage(img, id, lang = null) {
  const ex = byId[id];
  const key = liveKey(id, lang);
  if (live.has(key)) return Promise.resolve(live.get(key));
  if (!inflight.has(key)) {
    inflight.set(key, (async () => {
      if (!img.complete || !img.naturalWidth) await img.decode();
      const language = lang || ex.language || null;
      const options = mirage.DEFAULT_OPTIONS;
      const t0 = performance.now();
      const res = await mirage.describe(img, { options, language, keywords: ex.keywords });
      let form = null, formMs = 0, formOptions = null;
      if (ex.form) {
        formOptions = { sections: ["objects"], fields: ["bbox", "score"], form: ex.form };
        const f = await mirage.describe(img, { options: formOptions });
        form = f.result.form; formMs = f.ms;
      }
      const v = { id, result: res.result, form, ms: res.ms, formMs, lang: language, width: res.width, height: res.height, options, formOptions, keywords: ex.keywords || null, total: performance.now() - t0 };
      live.set(key, v);
      document.dispatchEvent(new CustomEvent("mirage:live", { detail: { id, ms: res.ms } }));
      return v;
    })().finally(() => inflight.delete(key)));
  }
  return inflight.get(key);
}

const TAB_LABELS = { scene: "Scene", objects: "Objects", masks: "Masks", text: "Text", relations: "Relations", form: "Decision", reasoning: "Reasoning", ask: "Ask ✦", act: "Act ⚡", json: "JSON" };
const TAB_LAYERS = {
  scene: { boxes: true, masks: false, labels: true, text: false, relations: false, focus: false },
  objects: { boxes: true, masks: false, labels: true, text: false, relations: false, focus: false },
  masks: { boxes: false, masks: true, labels: true, text: false, relations: false, focus: false },
  text: { boxes: false, masks: false, labels: true, text: true, relations: false, focus: false },
  relations: { boxes: true, masks: false, labels: true, text: false, relations: true, focus: false },
  form: { boxes: false, masks: false, labels: false, text: false, relations: false, focus: true },
  reasoning: { boxes: true, masks: true, labels: true, text: false, relations: false, focus: false },
  json: { boxes: true, masks: true, labels: false, text: true, relations: false, focus: false },
  ask: { boxes: true, masks: false, labels: true, text: true, relations: false, focus: false },
  act: { boxes: true, masks: false, labels: true, text: true, relations: false, focus: false },
};

export class Explorer {
  constructor(root, opts) {
    this.root = root;
    this.opts = { tabs: Object.keys(TAB_LABELS), thumbs: true, live: true, ...opts };
    this.ids = this.opts.examples;
    this.current = null;
    this.tab = this.opts.tab || this.opts.tabs[0];
    this.lang = null;
    this.#render();
    this.show(this.opts.initial || this.ids[0]);
  }

  #render() {
    const o = this.opts;
    this.root.innerHTML = `
      <div class="figure">
        <div class="figure-grid">
          <div class="stage">
            <img alt="" decoding="async" loading="lazy">
            <span class="badge" data-badge></span>
            <div class="busy"><div><div class="shimmer"></div><div data-busy>Running Mirage…</div><div class="load-bar" style="width:180px;margin:8px auto 0"><i></i></div></div></div>
          </div>
          <div class="panel">
            <div class="tabs" role="tablist">${o.tabs.map((t) => `<button role="tab" data-tab="${t}" aria-selected="${t === this.tab}">${TAB_LABELS[t]}<span class="n" data-n="${t}"></span></button>`).join("")}</div>
            <div class="panel-body" data-body></div>
          </div>
        </div>
        ${o.thumbs && this.ids.length > 1 ? `<div class="thumbs">${this.ids.map((id) => `<button data-id="${id}" aria-pressed="false" title="${esc(byId[id]?.title)}"><img src="examples/thumb/${id}.jpg" alt="${esc(byId[id]?.title)}" loading="lazy"></button>`).join("")}</div>` : ""}
        <div class="figure-foot">
          ${o.languages ? `<span class="chips" data-langs>${o.languages.map((l) => `<button class="chip" data-lang="${l}" aria-pressed="false">${l}</button>`).join("")}</span>` : ""}
          <span class="small muted" data-src></span>
          <span class="spacer"></span>
          ${o.live ? `<button class="btn sm ghost" data-live>↻ Re-run</button>` : ""}
        </div>
      </div>`;
    this.stage = this.root.querySelector(".stage");
    this.img = this.stage.querySelector("img");
    this.body = this.root.querySelector("[data-body]");
    this.overlay = new Overlay(this.stage, this.img, { layers: TAB_LAYERS[this.tab] });
    this.root.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => this.setTab(b.dataset.tab)));
    this.root.querySelectorAll(".thumbs button").forEach((b) => b.addEventListener("click", () => this.show(b.dataset.id)));
    this.root.querySelector("[data-live]")?.addEventListener("click", () => { live.delete(liveKey(this.current, this.lang)); this.runLive(); });
    this.root.querySelectorAll("[data-lang]").forEach((b) => b.addEventListener("click", () => { this.lang = b.dataset.lang; const v = getLive(this.current, this.lang); if (v) { this.data = v; this.#update(true); } else this.runLive(); }));
    this.img.addEventListener("load", () => this.overlay.draw());
    this.visible = false;
    new IntersectionObserver((es) => {
      this.visible = es.some((e) => e.isIntersecting);
      if (this.visible && !this.data) this.runLive();
    }, { rootMargin: "100px" }).observe(this.root);
    this.unsub = mirage.onStatus((s) => {
      const bar = this.root.querySelector(".load-bar i");
      const msg = this.root.querySelector("[data-busy]");
      if (s.phase === "loading") { bar.style.width = `${Math.min(100, (s.received / s.total) * 100)}%`; msg.textContent = `Downloading Mirage · ${(s.received / 1e6).toFixed(1)} / 23 MB`; }
      if (s.phase === "running") { bar.style.width = "100%"; msg.textContent = "Running Mirage in WebAssembly…"; }
    });
  }

  async show(id) {
    this.current = id;
    const ex = byId[id];
    this.root.querySelectorAll(".thumbs button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.id === id));
    this.img.src = `examples/${id}.jpg`;
    this.img.alt = `${ex.title} (AI-generated image)`;
    this.lang = null;
    this.overlay.set(null);
    this.data = null;
    const v = getLive(id);
    if (v) { this.data = v; this.#update(true); return; }
    this.#update(false);
    if (this.visible) this.runLive();
  }

  setTab(t) {
    this.tab = t;
    this.root.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === t));
    this.overlay.setLayers(TAB_LAYERS[t]);
    this.#update(false);
  }

  #update(animate) {
    const d = this.data, ex = byId[this.current];
    const r = d?.result;
    this.overlay.set(r || null, { animate });
    // counts on tabs
    const n = { objects: r?.objects?.length, masks: r?.objects?.filter((o) => o.mask)?.length, text: r?.text?.length, relations: r?.relations?.length, form: d?.form ? Object.keys(d.form).length : 0 };
    this.root.querySelectorAll("[data-n]").forEach((s) => (s.textContent = n[s.dataset.n] ? n[s.dataset.n] : ""));
    // focus box for decisions
    let focus = null;
    if (this.tab === "form" && ex.linkBox && d?.form?.[ex.linkBox]?.value) focus = linkedBox(r, d.form[ex.linkBox].value)?.bbox || null;
    this.overlay.setFocus(focus);
    const badge = this.root.querySelector("[data-badge]");
    badge.textContent = d ? `LIVE ON YOUR DEVICE · ${Math.round(d.ms)} ms${d.formMs ? ` + ${Math.round(d.formMs)} ms form` : ""} · ${d.width}×${d.height}${d.lang ? " · " + d.lang : ""}` : "waiting to run…";
    this.root.querySelector("[data-src]").innerHTML = `${esc(ex.title)} · <span class="muted">AI-generated image</span>`;
    this.root.querySelectorAll("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", (d?.lang || "en") === b.dataset.lang));
    if (!r) {
      this.body.innerHTML = `<div class="waiting"><p><b>Nothing here yet. Your browser is about to compute it.</b></p>
        <ol class="small muted"><li>The image is resized to ≤768 px and turned into raw RGB bytes.</li><li>A Web Worker hands them to Cactus's WebAssembly engine with the 22 MB Mirage weights.</li><li><code>cactus_describe</code> returns JSON, and this page draws it.</li></ol>
        <p class="small muted">${mirage.status.phase === "loading" ? `Downloading Mirage: ${(mirage.status.received / 1e6).toFixed(1)} of 23 MB (once, then cached).` : "Scroll it into view, or press Re-run."}</p></div>`;
      return;
    }
    const t = this.tab;
    let html = "";
    if (t === "scene") html = sceneHTML(r, d.lang);
    else if (t === "objects" || t === "masks") html = objectsHTML(r) + (t === "masks" ? `<p class="tiny muted" style="margin-top:10px">Each mask comes from 32 shared prototype maps weighted by per-object coefficients, traced into polygons at the 0.5 threshold.</p>` : "");
    else if (t === "text") html = textHTML(r);
    else if (t === "relations") html = relationsHTML(r);
    else if (t === "reasoning") html = reasoningHTML(r);
    else if (t === "form") {
      html = formHTML(d.form, ex.form, r);
      if (ex.form) html = `<p class="tiny muted" style="margin:0 0 6px">The form sent to Mirage as a second request (${Math.round(d.formMs)} ms):</p><pre class="json" style="max-height:140px;margin-bottom:14px">${jsonHTML({ form: ex.form })}</pre>` + html;
      if (ex.linkBox) html += `<p class="tiny muted">The highlighted box is the detected object whose name matches the chosen answer (linked by this page).</p>`;
    } else if (t === "json") html = `<p class="tiny muted" style="margin:0 0 6px">Request: <code>cactus_describe(rgb, ${d.width}, ${d.height}, options, ${d.lang ? `"${d.lang}"` : "null"}, ${d.keywords ? JSON.stringify(d.keywords.join("\\n")) : "null"})</code></p>
      <pre class="json" style="max-height:120px">${jsonHTML(d.options)}</pre>
      <p class="tiny muted" style="margin:10px 0 6px">Response (${Math.round(d.ms)} ms in WebAssembly):</p><pre class="json">${jsonHTML(d.form ? { ...r, form: d.form } : r)}</pre>`;
    else if (t === "ask" || t === "act") {
      const id = this.current;
      (t === "ask" ? renderAsk : renderAct)(this.body, { id, result: r, form: d.form, live: true });
      return;
    }
    this.body.innerHTML = html;
    linkListToOverlay(this.body, this.overlay);
  }

  async runLive() {
    const id = this.current, lang = this.lang;
    const btn = this.root.querySelector("[data-live]");
    if (btn) btn.disabled = true;
    this.stage.classList.add("is-busy");
    try {
      const v = await runMirage(this.img, id, lang);
      if (this.current === id) { this.data = v; this.#update(true); }
    } catch (e) {
      this.body.insertAdjacentHTML("afterbegin", `<div class="callout">Could not run Mirage here: ${esc(e.message)}</div>`);
    } finally {
      this.stage.classList.remove("is-busy");
      if (btn) btn.disabled = false;
    }
  }
}
