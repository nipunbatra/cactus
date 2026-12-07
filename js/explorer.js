// A figure that shows one image + Mirage overlay + tabbed result panel.
// Results come from baked JSON (computed earlier by the real model in a browser)
// and can be re-run live on the visitor's device.
import { Overlay } from "./overlay.js";
import { sceneHTML, objectsHTML, textHTML, relationsHTML, reasoningHTML, formHTML, jsonHTML, linkListToOverlay, linkedBox, esc } from "./views.js";
import { byId } from "./examples.js";
import { renderAsk, renderAct, loadLang } from "./lang-views.js";
import { hasAct } from "./agents.js";
import * as mirage from "./mirage-client.js";

const baked = new Map();
export async function loadBaked(id) {
  if (!baked.has(id)) baked.set(id, fetch(`examples/results/${id}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  return baked.get(id);
}
export const live = new Map(); // id -> { describe, form, ms, lang }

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
          ${o.live ? `<button class="btn sm" data-live>▶ Run live on this device</button>` : ""}
        </div>
      </div>`;
    this.stage = this.root.querySelector(".stage");
    this.img = this.stage.querySelector("img");
    this.body = this.root.querySelector("[data-body]");
    this.overlay = new Overlay(this.stage, this.img, { layers: TAB_LAYERS[this.tab] });
    this.root.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => this.setTab(b.dataset.tab)));
    this.root.querySelectorAll(".thumbs button").forEach((b) => b.addEventListener("click", () => this.show(b.dataset.id)));
    this.root.querySelector("[data-live]")?.addEventListener("click", () => this.runLive());
    this.root.querySelectorAll("[data-lang]").forEach((b) => b.addEventListener("click", () => { this.lang = b.dataset.lang; this.runLive(); }));
    this.img.addEventListener("load", () => this.overlay.draw());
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
    const d = live.get(id) || (await loadBaked(id));
    if (this.current !== id) return;
    this.data = d && { describe: d.describe?.result, form: d.form?.result?.form, formSpec: d.form?.options?.form || ex.form, live: live.has(id), ms: d.ms ?? d.describe?.ms, lang: d.lang || d.describe?.language };
    this.#update(true);
  }

  setTab(t) {
    this.tab = t;
    this.root.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === t));
    this.overlay.setLayers(TAB_LAYERS[t]);
    this.#update(false);
  }

  #update(animate) {
    const d = this.data, ex = byId[this.current];
    const r = d?.describe;
    this.overlay.set(r || null, { animate });
    // counts on tabs
    const n = { act: hasAct(this.current) ? "" : "", objects: r?.objects?.length, masks: r?.objects?.filter((o) => o.mask)?.length, text: r?.text?.length, relations: r?.relations?.length, form: d?.form ? Object.keys(d.form).length : 0 };
    this.root.querySelectorAll("[data-n]").forEach((s) => (s.textContent = n[s.dataset.n] ? n[s.dataset.n] : ""));
    // focus box for decisions
    let focus = null;
    if (this.tab === "form" && ex.linkBox && d?.form?.[ex.linkBox]?.value) focus = linkedBox(r, d.form[ex.linkBox].value)?.bbox || null;
    this.overlay.setFocus(focus);
    const badge = this.root.querySelector("[data-badge]");
    badge.textContent = d ? (d.live ? `LIVE · ${Math.round(d.ms)} ms on this device${d.lang ? " · " + d.lang : ""}` : `PRE-COMPUTED · real model output${d.lang ? " · " + d.lang : ""}`) : "no result yet";
    this.root.querySelector("[data-src]").innerHTML = `${esc(ex.title)} · <span class="muted">AI-generated image</span>`;
    this.root.querySelectorAll("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", (d?.lang || "en") === b.dataset.lang));
    if (!r) { this.body.innerHTML = `<p class="muted">No pre-computed result. Press “Run live”.</p>`; return; }
    const t = this.tab;
    let html = "";
    if (t === "scene") html = sceneHTML(r, d.lang);
    else if (t === "objects" || t === "masks") html = objectsHTML(r) + (t === "masks" ? `<p class="tiny muted" style="margin-top:10px">Each mask comes from 32 shared prototype maps weighted by per-object coefficients, traced into polygons at the 0.5 threshold.</p>` : "");
    else if (t === "text") html = textHTML(r);
    else if (t === "relations") html = relationsHTML(r);
    else if (t === "reasoning") html = reasoningHTML(r);
    else if (t === "form") {
      html = formHTML(d.form, d.formSpec, r);
      if (ex.form) html = `<pre class="json" style="max-height:140px;margin-bottom:14px">${jsonHTML({ form: d.formSpec || ex.form })}</pre>` + html;
      if (ex.linkBox) html += `<p class="tiny muted">The highlighted box is the detected object whose name matches the chosen answer (linked by this page).</p>`;
    } else if (t === "json") html = `<pre class="json">${jsonHTML(d.form ? { ...r, form: d.form } : r)}</pre>`;
    else if (t === "ask" || t === "act") {
      const id = this.current;
      this.body.innerHTML = `<p class="muted small">Loading…</p>`;
      loadLang(id).then((baked) => {
        if (this.current !== id || this.tab !== t) return;
        const ctx = { id, result: r, form: d.form, baked, live: d.live };
        (t === "ask" ? renderAsk : renderAct)(this.body, ctx);
      });
      return;
    }
    this.body.innerHTML = html;
    linkListToOverlay(this.body, this.overlay);
  }

  async runLive() {
    const id = this.current, ex = byId[id];
    const btn = this.root.querySelector("[data-live]");
    if (btn) btn.disabled = true;
    this.stage.classList.add("is-busy");
    try {
      if (!this.img.complete) await this.img.decode();
      const lang = this.lang || ex.language || null;
      const t0 = performance.now();
      const res = await mirage.describe(this.img, { options: mirage.DEFAULT_OPTIONS, language: lang, keywords: ex.keywords });
      let form = null;
      if (ex.form) {
        const f = await mirage.describe(this.img, { options: { sections: ["objects"], fields: ["bbox", "score"], form: ex.form } });
        form = f.result;
      }
      live.set(id, { describe: { result: res.result }, form: form && { result: form, options: { form: ex.form } }, ms: res.ms, lang, total: performance.now() - t0 });
      if (this.current === id) {
        const l = live.get(id);
        this.data = { describe: l.describe.result, form: l.form?.result?.form, formSpec: ex.form, live: true, ms: l.ms, lang: l.lang };
        this.#update(true);
      }
      document.dispatchEvent(new CustomEvent("mirage:live", { detail: { id, ms: res.ms } }));
    } catch (e) {
      this.body.insertAdjacentHTML("afterbegin", `<div class="callout">Could not run Mirage here: ${esc(e.message)}</div>`);
    } finally {
      this.stage.classList.remove("is-busy");
      if (btn) btn.disabled = false;
    }
  }
}
