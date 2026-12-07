// "Reading text: CTC over overlapping windows": greedy CTC collapse on a synthetic
// frame path, the 306-character alphabet, and the 48×320 sliding-window layout.
import { palette, onTheme, crispCanvas, reducedMotion, rng, h, slider, readout } from "../gpu.js";

// ---------- the 306-character alphabet ----------
const EXTRA = "¡£¥§©«®°¶·»¿€•…–—‘’“”";
export const CHARSET = (() => {
  const cs = [];
  for (let c = 0x20; c <= 0x7e; c++) cs.push(String.fromCodePoint(c)); // 95 printable ASCII
  for (let c = 0xc0; c <= 0xff; c++) if (c !== 0xd7 && c !== 0xf7) cs.push(String.fromCodePoint(c)); // À–ÿ minus × ÷
  for (let c = 0x100; c <= 0x17f; c++) cs.push(String.fromCodePoint(c)); // Latin Extended-A
  cs.push(...EXTRA);
  return cs;
})();
const IN_SET = new Set(CHARSET);
if (CHARSET.length !== 306) console.warn("[ctc] charset size", CHARSET.length);

// Illustrative look-alikes (Cyrillic/Greek capitals that share Latin glyphs).
const LOOKALIKE = { А: "A", В: "B", Е: "E", К: "K", М: "M", Н: "H", О: "O", Р: "P", С: "C", Т: "T", Х: "X", а: "a", е: "e", о: "o", р: "p", с: "c", у: "y", х: "x", Α: "A", Β: "B", Ε: "E", Η: "H", Ι: "I", Κ: "K", Μ: "M", Ν: "N", Ο: "O", Ρ: "P", Τ: "T", Χ: "X", Υ: "Y", Ζ: "Z" };
/** -> {tok, flag}: flag is "", "misread" (closest in-alphabet glyph) or "dropped". */
function classify(ch) {
  if (IN_SET.has(ch)) return { tok: ch, flag: "" };
  if (LOOKALIKE[ch]) return { tok: LOOKALIKE[ch], flag: "misread" };
  const base = ch.normalize("NFD")[0];
  if (base !== ch && IN_SET.has(base)) return { tok: base, flag: "misread" };
  return { tok: null, flag: "dropped" };
}

/** Synthesize a plausible argmax path: 2–4 frames per char, occasional blanks, blank between doubles. */
export function synthPath(text, seed) {
  const R = rng(seed), F = [], chars = Array.from(text);
  const blank = (src = -1, flag = "") => F.push({ tok: null, src, flag });
  blank(); if (R() < 0.5) blank();
  let prev = null;
  chars.forEach((ch, i) => {
    const { tok, flag } = classify(ch);
    if (!tok) { blank(i, flag); blank(i, flag); prev = null; return; }
    if (tok === prev || R() < 0.3) blank(); // a blank is *required* between repeated letters
    const span = 2 + Math.floor(R() * 3);
    for (let s = 0; s < span; s++) F.push({ tok, src: i, flag });
    prev = tok;
  });
  blank(); blank();
  return F;
}
/** Greedy CTC: emit k when k ≠ blank and k ≠ previous; previous updates on blanks too. */
export function greedy(path) {
  let prev = null; const out = [], emitAt = [];
  path.forEach((f, t) => { if (f.tok !== null && f.tok !== prev) { out.push(f.tok); emitAt.push(t); } prev = f.tok; });
  return { text: out.join(""), emitAt };
}
const runsOf = (path) => {
  const runs = [];
  path.forEach((f, t) => { const last = runs[runs.length - 1]; if (last && last.tok === f.tok) { last.len++; last.end = t; } else runs.push({ tok: f.tok, len: 1, end: t, flag: f.flag }); });
  return runs;
};

// ---------- window layout ----------
export const WIN = 320, STRIDE = 224, FRAMES = 80, PX_PER_FRAME = 4, DROP = 12, KEEP_TO = 68;
export function windowLayout(U) {
  const n = 1 + Math.max(0, Math.ceil((U - WIN) / STRIDE)), wins = [];
  for (let j = 0; j < n; j++) {
    const x = STRIDE * j, start = j === 0 ? 0 : DROP, end = j === n - 1 ? Math.ceil((U - x) / PX_PER_FRAME) : KEEP_TO;
    wins.push({ x, start, end, kept: end - start });
  }
  return { n, wins, total: wins.reduce((a, w) => a + w.kept, 0) };
}
{ // self-check against the published example: a 1,200 px strip
  const t = windowLayout(1200);
  if (t.wins.map((w) => w.kept).join() !== "68,56,56,56,64" || t.total !== 300) console.warn("[ctc] window formula mismatch", t);
}

const cellCss = "display:inline-flex;align-items:center;justify-content:center;min-width:1.7em;height:1.9em;padding:0 3px;border-radius:5px;font:13px var(--f-mono);border:1px solid var(--rule);background:var(--paper-2);color:var(--ink);transition:opacity .2s";
const show = (tok) => (tok === null ? "ε" : tok === " " ? "␣" : tok);

export function mount(el) {
  if (el.dataset.mounted) return;
  el.dataset.mounted = "1";
  el.classList.add("widget");
  let text = "ŚWIEŻE PIECZYWO", seed = 1, path = [], runs = [], dec = null, step = 0, timer = null;

  const input = h("input", { type: "text", value: text, "aria-label": "Text to decode", spellcheck: "false" });
  const presets = h("div", { class: "chips", style: "margin-top:8px" },
    ["ŚWIEŻE PIECZYWO", "Rue de Rivoli", "balloon", "₹ 250 भारत", "МОСКВА", "Tiếng Việt"].map((p) =>
      h("button", { type: "button", class: "chip", onclick: () => { input.value = p; rebuild(); } }, p)));
  const playBtn = h("button", { type: "button", class: "btn sm" }, "▶ Play");
  const stepBtn = h("button", { type: "button", class: "btn sm ghost" }, "Step");
  const shufBtn = h("button", { type: "button", class: "btn sm ghost" }, "New path");
  const rowF = h("div", { style: "display:flex;flex-wrap:wrap;gap:3px" }), rowR = h("div", { style: "display:flex;flex-wrap:wrap;gap:3px" });
  const rowO = h("div", { style: "font:400 30px/1.2 var(--f-display);min-height:1.3em;word-break:break-all" });
  const flags = h("p", { class: "small", style: "margin:8px 0 0" });
  const ro = { T: readout("frames (argmax path)"), R: readout("runs after merging"), O: readout("characters out") };

  function rebuild() {
    text = input.value; path = synthPath(text, seed + text.length * 7919); runs = runsOf(path); dec = greedy(path);
    const bad = [...new Set(Array.from(text).filter((c) => !IN_SET.has(c)))];
    flags.innerHTML = "";
    if (bad.length) {
      flags.append(h("b", { style: "color:var(--heat-2)" }, "Outside the 306-character alphabet: "),
        bad.map((c) => { const k = classify(c); return `“${c}” → ${k.flag === "misread" ? `misread as “${k.tok}”` : "dropped"}  `; }).join(""),
        h("span", { class: "muted" }, " (illustrative: on unseen scripts the real model's output is unpredictable)"));
    } else flags.append(h("span", { class: "muted" }, "Every character is in Mirage's 306-character Latin alphabet."));
    ro.T.set(path.length); ro.R.set(runs.length); ro.O.set(Array.from(dec.text).length);
    stop(); step = reducedMotion() ? path.length + runs.length : 0; render();
  }
  function render() {
    const T = path.length, emits = new Set(dec.emitAt);
    rowF.replaceChildren(...path.map((f, t) => {
      const c = h("span", { style: cellCss, title: `frame ${t}` }, show(f.tok));
      if (f.tok === null) c.style.color = "var(--ink-3)";
      if (f.flag) c.style.border = "1px dashed var(--heat-2)";
      if (t < step && emits.has(t)) { c.style.background = "var(--accent-soft)"; c.style.borderColor = "var(--accent)"; }
      if (t < step && !emits.has(t) && f.tok !== null) c.style.opacity = ".45"; // merged repeat
      if (t === step - 1 && step <= T) c.style.outline = "2px solid var(--heat-2)";
      return c;
    }));
    const rStep = Math.max(0, step - T);
    rowR.replaceChildren(...runs.filter((r) => r.end < step).map((r, i) => {
      const c = h("span", { style: cellCss }, show(r.tok), h("sub", { class: "tiny muted" }, `×${r.len}`));
      if (r.tok === null) { c.style.color = "var(--ink-3)"; if (i < rStep) { c.style.opacity = ".3"; c.style.textDecoration = "line-through"; } }
      else if (i < rStep) { c.style.background = "var(--accent-soft)"; c.style.borderColor = "var(--accent)"; }
      return c;
    }));
    rowO.textContent = runs.slice(0, rStep).filter((r) => r.tok !== null).map((r) => r.tok).join("") || " ";
    if (step >= T + runs.length) rowO.textContent = dec.text || " ";
    playBtn.textContent = timer ? "❚❚ Pause" : step >= T + runs.length ? "↺ Replay" : "▶ Play";
  }
  const stop = () => { clearInterval(timer); timer = null; };
  playBtn.onclick = () => {
    if (timer) { stop(); render(); return; }
    const end = path.length + runs.length;
    if (step >= end) step = 0;
    if (reducedMotion()) { step = end; render(); return; }
    timer = setInterval(() => { step++; if (step >= end) stop(); render(); }, 110);
    render();
  };
  stepBtn.onclick = () => { stop(); step = Math.min(path.length + runs.length, step + 1); render(); };
  shufBtn.onclick = () => { seed++; rebuild(); };
  input.addEventListener("input", rebuild);

  // ----- window layout -----
  const uS = slider("strip width U", { min: 48, max: 4000, value: 1200 }, (v) => `${v} px`);
  const exBtn = h("button", { type: "button", class: "btn sm ghost" }, "Published example: 1,200 px");
  exBtn.onclick = () => { uS.input.value = 1200; uS.input.dispatchEvent(new Event("input")); };
  const winCv = h("canvas", { "aria-label": "Sliding 48×320 windows over a text strip" });
  const wro = { n: readout("windows"), f: readout("frames kept"), ratio: readout("processed / unique width"), per: readout("kept per window") };
  let U = 1200;
  const drawWin = crispCanvas(winCv, () => 150, (ctx, w) => {
    const C = palette(), L = windowLayout(U), span = Math.max(U, L.wins[L.n - 1].x + WIN), sc = (w - 2) / span;
    ctx.font = `10.5px ${C.mono}`;
    ctx.fillStyle = C.ink3; ctx.fillText(`text strip: ${U} × 48 px`, 0, 10);
    ctx.fillStyle = C.paper2; ctx.fillRect(0, 16, span * sc, 22);
    ctx.fillStyle = C.ink3; ctx.globalAlpha = 0.35; ctx.fillRect(0, 16, U * sc, 22); ctx.globalAlpha = 1;
    const cols = [C.accent, C.heat3];
    L.wins.forEach((win, j) => {
      const y = 50 + (j % 2) * 30, x = win.x * sc;
      ctx.strokeStyle = C.ink3; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, WIN * sc - 1, 22);
      ctx.fillStyle = cols[j % 2]; ctx.globalAlpha = 0.75;
      ctx.fillRect(x + win.start * PX_PER_FRAME * sc, y + 1, win.kept * PX_PER_FRAME * sc, 21); ctx.globalAlpha = 1;
      // joined output: kept frame ranges tile the strip exactly
      ctx.fillStyle = cols[j % 2]; ctx.fillRect(x + win.start * PX_PER_FRAME * sc, 118, win.kept * PX_PER_FRAME * sc, 14);
    });
    ctx.fillStyle = C.ink3;
    ctx.fillText("48×320 windows every 224 px (shaded = frames kept)", 0, 46 + 64 + 2);
    ctx.fillText(`joined: ${L.total} frames × 4 px = ${L.total * 4} px`, 0, 146);
  });
  function updateWin() {
    const L = windowLayout(U);
    wro.n.set(L.n, `windows: 1 + max(0, ⌈(U − 320) / 224⌉)`);
    wro.f.set(L.total, `frames kept of ${L.n * FRAMES} computed`);
    wro.ratio.set(`${((L.n * WIN) / U).toFixed(2)}×`, "processed / unique width (→ 320/224 ≈ 1.43)");
    const ks = L.wins.map((x) => x.kept);
    wro.per.set(ks.length > 6 ? `${ks.slice(0, 3).join(", ")} … ${ks.at(-1)}` : ks.join(", "), "frames kept per window");
    drawWin();
  }
  uS.input.addEventListener("input", () => { U = +uS.input.value; updateWin(); });

  const lab = (t) => h("div", { class: "tiny muted", style: "margin:12px 0 4px" }, t);
  el.append(
    h("p", { class: "small muted" }, "Each 4-pixel column of a text crop becomes a frame, and every frame votes for one of 306 characters or a blank (ε). The frame path below is synthesised (a toy), but the collapse rule is the real greedy CTC decoder."),
    h("div", { class: "math" }, "out = [ k_t : k_t ≠ ε and k_t ≠ k_(t−1) ]   (k_(t−1) updates on blanks too)"),
    h("div", { style: "margin-top:14px" }, input), presets,
    h("div", { style: "display:flex;gap:8px;margin-top:12px;flex-wrap:wrap" }, playBtn, stepBtn, shufBtn),
    lab("1 · argmax per frame (green = emitted, faded = repeat merged)"), rowF,
    lab("2 · merge repeats into runs"), rowR,
    lab("3 · drop blanks"), rowO, flags,
    h("div", { class: "readouts" }, Object.values(ro).map((x) => x.el)),
    h("h4", { style: "margin:20px 0 8px" }, "Long strips: overlapping 48 × 320 windows"),
    h("p", { class: "small" }, "A crop is resized to 48 px high, so U = max(1, round(48·w/h)). Windows start every 224 px (96 px overlap); each yields 80 frames × 384 features. Every window but the first drops its first 12 frames, and every window but the last stops at frame 68, so the kept frames tile the strip with no gaps or duplicates."),
    h("div", { class: "controls" }, uS.row), exBtn, h("div", { style: "margin-top:10px" }, winCv),
    h("div", { class: "readouts" }, Object.values(wro).map((x) => x.el)),
  );
  rebuild(); updateWin();
  onTheme(drawWin);
}
