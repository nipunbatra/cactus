// HTML renderers for Mirage results: caption, scene, objects, text, relations,
// reasoning, decision form and pretty JSON. Pure functions returning strings or nodes.
import { colorFor } from "./overlay.js";

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** Unique entities: Mirage gives several boxes the same id when they belong to one entity. */
export function countsByName(result) {
  const m = new Map();
  for (const o of result?.objects || []) {
    const k = o.name;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

const article = (w) => (/^[aeiou]/i.test(w) ? "an" : "a");
const plural = (w, n) => (n === 1 ? w : /(s|x|ch|sh)$/.test(w) ? w + "es" : /[^aeiou]y$/.test(w) ? w.slice(0, -1) + "ies" : w + "s");

/** A one-sentence caption assembled from the scene graph (this is the page's template, not model text). */
export function caption(result) {
  if (!result) return "";
  const s = result.scene || {};
  const objs = result.objects || [];
  const firstAttr = new Map();
  for (const o of objs) {
    if (firstAttr.has(o.name)) continue;
    const d = o.description || {};
    firstAttr.set(o.name, d.color || d.material || d.label || "");
  }
  const counts = countsByName(result).slice(0, 5);
  const parts = counts.map(([name, n]) => {
    const a = firstAttr.get(name);
    return n > 1 ? `${n} ${plural(name, n)}` : `${article(a || name)} ${a ? a + " " : ""}${name}`;
  });
  const setting = s.setting ? `${s.lighting && s.lighting.split(" ").length === 1 ? s.lighting + " " : ""}${s.setting}` : "scene";
  let out = `${cap(article(setting))} ${setting}`;
  if (parts.length) out += ` with ${parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts.at(-1) : parts[0]}`;
  const text = (result.text || []).filter((t) => t.string?.trim().length > 2).slice(0, 2).map((t) => `“${t.string}”`);
  if (text.length) out += `; visible text reads ${text.join(" and ")}`;
  return out + ".";
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function sceneHTML(result, lang = null) {
  const s = result?.scene || {};
  const rows = Object.entries(s).map(([k, v]) => `<dt>${esc(k.replace(/_/g, " "))}</dt><dd>${esc(v)}</dd>`).join("");
  const cap = !lang || lang === "en"
    ? `<p class="caption-gen">${esc(caption(result))}</p><p class="tiny muted">Sentence assembled by this page from Mirage's structured fields below.</p>`
    : `<p class="caption-gen">${esc(countsByName(result).slice(0, 6).map(([n, k]) => (k > 1 ? `${k} × ${n}` : n)).join(" · "))}</p><p class="tiny muted">Every name and attribute below was written by Mirage in <b>${esc(lang)}</b>.</p>`;
  return `${cap}
    <dl class="kv">${rows || "<dd class='muted'>No scene fields</dd>"}</dl>`;
}

export function objectsHTML(result) {
  const objs = result?.objects || [];
  if (!objs.length) return `<p class="muted">No objects above the confidence threshold.</p>`;
  const counts = countsByName(result);
  const summary = counts.map(([n, c]) => `<span class="tag">${esc(n)} × ${c}</span>`).join(" ");
  const items = objs.map((o, i) => {
    const attrs = o.description ? Object.entries(o.description).map(([k, v]) => `${esc(v)}`).join(" · ") : "";
    const pos = o.position ? ` · ${esc(o.position)}` : "";
    return `<li data-kind="object" data-index="${i}"><span class="sw" style="background:${colorFor(o.id)}"></span>
      <span><b>${esc(o.name)}</b> <span class="attrs">${attrs}${pos}</span></span>
      <span class="score">${o.score != null ? o.score.toFixed(2) : ""}</span></li>`;
  }).join("");
  return `<div class="chips" style="gap:6px;margin-bottom:12px">${summary}</div><ul class="olist">${items}</ul>`;
}

export function textHTML(result) {
  const t = result?.text || [];
  if (!t.length) return `<p class="muted">No text regions found. (The form path skips the OCR reader, and Mirage reads Latin script only.)</p>`;
  return `<ul class="olist textlist">${t.map((x, i) => `<li data-kind="text" data-index="${i}"><span class="str">${esc(x.string)}</span><span class="score">${x.score != null ? x.score.toFixed(2) : ""}</span></li>`).join("")}</ul>`;
}

export function relationsHTML(result) {
  const rels = result?.relations || [];
  const evs = result?.events || [];
  const name = new Map();
  for (const o of result?.objects || []) if (!name.has(o.id)) name.set(o.id, o.name);
  const nm = (id) => esc(name.get(id) ?? `#${id}`);
  let html = "";
  if (rels.length) html += rels.map((r) => `<div class="rel"><b>${nm(r.subject)}</b><span class="pred">${esc(r.predicate)}</span><b>${nm(r.object)}</b></div>`).join("");
  if (evs.length) html += `<h4 style="margin-top:14px">Events</h4>` + evs.map((e) => `<div class="rel">${esc(typeof e === "string" ? e : JSON.stringify(e))}</div>`).join("");
  return html || `<p class="muted">No relations returned for this image.</p>`;
}

export function reasoningHTML(result) {
  const r = result?.reasoning;
  if (!r) return `<p class="muted">No reasoning trace requested.</p>`;
  const parts = String(r).split(/\s*\|\s*/).filter(Boolean);
  return `<div class="reasoning">${parts.map((p) => `<div>${esc(p)}</div>`).join("")}</div>
    <p class="tiny muted" style="margin-top:10px">The trace is generated text. Cactus notes it can include inferred details that are wrong, and that it gave no reliable benefit to a downstream text model.</p>`;
}

/** Decision form. formSpec is the request, formOut is result.form. */
export function formHTML(formOut, formSpec = {}, result = null) {
  if (!formOut || !Object.keys(formOut).length) return `<p class="muted">No decision form for this example.</p>`;
  const counts = new Map(countsByName(result));
  return Object.entries(formOut).map(([field, out]) => {
    const spec = formSpec[field] || {};
    const probs = out.probabilities;
    let body = "";
    if (probs) {
      let entries = Object.entries(probs);
      const isInt = spec.type === "integer";
      if (isInt && entries.length > 8) {
        entries = entries.sort((a, b) => b[1] - a[1]).slice(0, 6).sort((a, b) => (a[0] === "-" ? 1 : b[0] === "-" ? -1 : +a[0] - +b[0]));
      }
      const best = out.value;
      body = `<div class="bars">${entries.map(([k, p]) => {
        const win = String(best) === k;
        const ab = k === "-";
        return `<div class="bar${win ? " win" : ""}${ab ? " abstain" : ""}"><span class="lbl">${ab ? "abstain" : esc(k)}</span><span class="track"><span class="fill" style="width:${(p * 100).toFixed(1)}%"></span></span><span class="pct">${(p * 100).toFixed(0)}%</span></div>`;
      }).join("")}</div>`;
      if (isInt) {
        const guess = [...counts.entries()].find(([n]) => fuzzy(field, n));
        if (guess) body += `<p class="tiny muted" style="margin:6px 0 0">Detector found <b>${guess[1]}</b> “${esc(guess[0])}” box${guess[1] === 1 ? "" : "es"} on the same image.</p>`;
      }
    } else {
      body = `<div class="mono small">${esc(JSON.stringify(out.value))} <span class="muted">p=${out.probability != null ? out.probability.toFixed(2) : "?"}</span></div>`;
    }
    const v = out.value == null ? `<span class="muted">abstained</span>` : esc(out.value);
    return `<div class="form-field"><div class="fname"><span>${esc(field)}</span><span class="fval">${v}</span></div>${body}</div>`;
  }).join("") + `<p class="tiny muted">Probabilities are over the choices you supply plus an explicit <i>abstain</i> option (“-”). They are conditional on the wording, not real-world accuracy.</p>`;
}

function fuzzy(field, name) {
  const f = field.toLowerCase().replace(/_/g, " ").replace(/s\b/, "");
  const n = name.toLowerCase();
  return n.includes(f) || f.includes(n) || f.split(" ").some((w) => w.length > 3 && n.includes(w.replace(/s$/, "")));
}

/** Find the detected object that best matches a chosen label (for linkBox). */
export function linkedBox(result, label) {
  if (!label || !result?.objects) return null;
  const l = label.toLowerCase();
  const syn = { remote: ["remote", "controller"], mug: ["mug", "cup"], car: ["car", "vehicle", "suv"], nilgai: ["antelope", "deer", "nilgai", "horse", "cow"], apple: ["apple", "fruit"] };
  const keys = syn[l] || [l];
  const hits = result.objects.filter((o) => keys.some((k) => o.name.toLowerCase().includes(k)));
  if (!hits.length) return null;
  return hits.sort((a, b) => (b.score || 0) - (a.score || 0))[0];
}

/** Syntax-highlighted JSON with long number arrays folded. */
export function jsonHTML(obj, { fold = true } = {}) {
  const str = JSON.stringify(obj, (k, v) => {
    if (fold && Array.isArray(v) && v.length > 16 && typeof v[0] === "number") return `⟨${v.length / 2} polygon points⟩`;
    return v;
  }, 2);
  return esc(str)
    .replace(/(&quot;)([^&]*?)(&quot;)(\s*:)/g, '<span class="k">$1$2$3</span>$4')
    .replace(/:\s(&quot;.*?&quot;)/g, ': <span class="s">$1</span>')
    .replace(/(?<=[\s\[,])(-?\d+(\.\d+)?)(?=[,\n\]])/g, '<span class="n">$1</span>')
    .replace(/\b(true|false|null)\b/g, '<span class="b">$1</span>');
}

/** Wire hover between a list panel and an overlay. */
export function linkListToOverlay(container, overlay) {
  container.querySelectorAll("li[data-kind]").forEach((li) => {
    li.addEventListener("mouseenter", () => {
      overlay.setHighlight({ kind: li.dataset.kind, index: +li.dataset.index, id: overlay.result?.objects?.[+li.dataset.index]?.id });
    });
    li.addEventListener("mouseleave", () => overlay.setHighlight(null));
  });
}
