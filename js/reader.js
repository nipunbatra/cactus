// A deliberately tiny, rule-based "reader" that answers questions from Mirage's JSON only.
// It stands in for the text-only LLM in Cactus's experiment, to show what the record contains.
import { countsByName } from "./views.js";

const sing = (w) => w === "people" ? "person" : w === "men" ? "man" : w === "women" ? "woman" : w.replace(/ies$/, "y").replace(/(ch|sh|x|s)es$/, "$1").replace(/s$/, "");
const norm = (s) => s.toLowerCase().replace(/[?.!]/g, "").trim();

function find(rec, phrase) {
  const p = sing(norm(phrase).replace(/^(the|a|an|any|some)\s+/, ""));
  if (!p) return [];
  return (rec.objects || []).filter((o) => {
    const n = o.name.toLowerCase();
    return n === p || n.includes(p) || sing(n) === p || p.split(" ").every((w) => n.includes(w));
  });
}

function where(b) {
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  const h = cx < 333 ? "left" : cx > 666 ? "right" : "centre";
  const v = cy < 333 ? "top" : cy > 666 ? "bottom" : "middle";
  const area = ((b[2] - b[0]) * (b[3] - b[1])) / 1e6;
  return `${v === "middle" && h === "centre" ? "in the centre" : `${v === "middle" ? "" : v + " "}${h === "centre" ? "centre" : h}`.trim()} of the image, covering about ${Math.max(1, Math.round(area * 100))}% of it`;
}

export function answer(q, rec) {
  if (!rec) return { text: "No record loaded yet.", why: "" };
  const s = norm(q);
  let m;
  if ((m = s.match(/how many (.+?)( are there| do you see| in the image| can you see|$)/))) {
    const hits = find(rec, m[1]);
    return { text: hits.length ? `${hits.length}.` : `0. None found.`, why: `Counted ${hits.length} box${hits.length === 1 ? "" : "es"} named like “${sing(m[1])}” in objects[].` };
  }
  if ((m = s.match(/^(is|are) there (an? |any )?(.+?)( in the image| here)?$/))) {
    const hits = find(rec, m[3]);
    return { text: hits.length ? `Yes (${hits.length}).` : "Not in the record.", why: hits.length ? `objects[] contains “${hits[0].name}” (score ${hits[0].score?.toFixed(2)}).` : "No object name matched. That doesn't prove it's absent." };
  }
  if ((m = s.match(/what colou?r (is|are) (the )?(.+)/))) {
    const hits = find(rec, m[3]).filter((o) => o.description?.color);
    return hits.length ? { text: `${hits[0].description.color}.`, why: `objects[].description.color of “${hits[0].name}”.` } : { text: "The record has no colour for that.", why: "No matching object with a color attribute." };
  }
  if ((m = s.match(/(what|which) (is|are)? ?(the )?(.+?) made of/))) {
    const hits = find(rec, m[4]).filter((o) => o.description?.material);
    return hits.length ? { text: `${hits[0].description.material}.`, why: `description.material of “${hits[0].name}”.` } : { text: "No material recorded.", why: "No matching object with a material attribute." };
  }
  if ((m = s.match(/where (is|are) (the )?(.+)/))) {
    const hits = find(rec, m[3]);
    return hits.length ? { text: `${cap(where(hits[0].bbox))}.`, why: `From bbox ${JSON.stringify(hits[0].bbox)} on the 0–1000 grid.` } : { text: "Not in the record.", why: "No matching object name." };
  }
  if (/text|say|read|written|sign|label|number on/.test(s)) {
    const t = (rec.text || []).map((x) => x.string).filter(Boolean);
    return t.length ? { text: `“${t.slice(0, 8).join(" · ")}”`, why: `${t.length} text line${t.length === 1 ? "" : "s"} from the OCR reader.` } : { text: "No readable text was found.", why: "text[] is empty." };
  }
  if ((m = s.match(/what is (on|under|next to|in) (the )?(.+)/))) {
    const tgt = find(rec, m[3]).map((o) => o.id);
    const names = new Map((rec.objects || []).map((o) => [o.id, o.name]));
    const rels = (rec.relations || []).filter((r) => tgt.includes(r.object) && r.predicate.includes(m[1].split(" ")[0]));
    return rels.length ? { text: `${rels.map((r) => names.get(r.subject) || `#${r.subject}`).join(", ")}.`, why: `relations[] with predicate “${rels[0].predicate}”.` } : { text: "No such relation recorded.", why: "relations[] has nothing matching." };
  }
  if (/(what|which) (kind of )?(place|room|setting|scene)|where (was|is) this|where are we/.test(s)) {
    return rec.scene?.setting ? { text: `${cap(rec.scene.setting)}.`, why: "scene.setting" } : { text: "Unknown.", why: "No scene.setting." };
  }
  for (const k of ["lighting", "weather", "time of day", "atmosphere", "surface", "sky"]) {
    if (s.includes(k)) { const v = rec.scene?.[k.replace(/ /g, "_")]; return v ? { text: `${cap(v)}.`, why: `scene.${k.replace(/ /g, "_")}` } : { text: "Not recorded.", why: `No scene.${k.replace(/ /g, "_")}.` }; }
  }
  if (/what (do you see|is in|objects|things)|list|describe/.test(s)) {
    const c = countsByName(rec).slice(0, 8);
    return { text: c.map(([n, k]) => (k > 1 ? `${k} × ${n}` : n)).join(", ") + ".", why: "Grouped objects[] by name." };
  }
  return { text: "The record doesn't say. A text model would have to guess.", why: "No rule matched. This is where the real LLM would take over." };
}
const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

export function suggestions(rec) {
  if (!rec) return [];
  const c = countsByName(rec);
  const out = [];
  if (c[0]) out.push(`How many ${c[0][0] === "person" ? "people" : c[0][0] + (c[0][0].endsWith("s") ? "" : "s")}?`);
  const colored = (rec.objects || []).find((o) => o.description?.color);
  if (colored) out.push(`What colour is the ${colored.name}?`);
  if (c[1]) out.push(`Where is the ${c[1][0]}?`);
  if (rec.text?.length) out.push("What does the text say?");
  out.push("What kind of place is this?");
  out.push("Is there a person?");
  return out.slice(0, 6);
}
