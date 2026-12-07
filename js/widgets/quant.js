// "21.6 MB: what 2-bit weights do": a codebook quantization lab (WebGPU + JS),
// an image intuition pump, and a model-size calculator.
import {
  getDevice, makeBuffer, makeUniform, readBuffer, makePipeline, makeBindGroup, dispatch,
  palette, onTheme, onVisible, crispCanvas, makeBadge, setBadge, rng, h, chips, readout, median,
} from "../gpu.js";

const ROWS = 2048, COLS = 2048, NTOT = ROWS * COLS, SAMPLE = 65536;
const PARAMS = 51.3e6, EMB = 8192 * 512, HCONV = 2_809_856, REST = PARAMS - EMB - HCONV, MB = 1e6;

// ---------- quantizer (shared by weights and pixels) ----------
/** Per-group absmax-normalised values of the first `count` elements. */
function normalised(w, g, count) {
  const u = new Float32Array(count);
  for (let s = 0; s < count; s += g) {
    let m = 0; for (let i = s; i < s + g; i++) m = Math.max(m, Math.abs(w[i]));
    for (let i = s; i < s + g; i++) u[i] = m ? w[i] / m : 0;
  }
  return u;
}
/** 2^b levels in [-1, 1]: an evenly spaced grid, or a 1-D k-means (Lloyd) codebook. */
function codebook(u, bits, mode, iters = 16) {
  const L = 1 << bits;
  if (mode === "uniform") return Float32Array.from({ length: L }, (_, i) => (L === 1 ? 0 : -1 + (2 * i) / (L - 1)));
  const s = Float32Array.from(u).sort(), n = s.length, pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + s[i];
  const lower = (x) => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (s[m] < x) lo = m + 1; else hi = m; } return lo; };
  let c = Float64Array.from({ length: L }, (_, i) => s[Math.min(n - 1, Math.floor(((i + 0.5) / L) * n))]);
  for (let it = 0; it < iters; it++) {
    const cuts = [0]; for (let i = 0; i < L - 1; i++) cuts.push(lower((c[i] + c[i + 1]) / 2)); cuts.push(n);
    c = c.map((old, i) => (cuts[i + 1] > cuts[i] ? (pre[cuts[i + 1]] - pre[cuts[i]]) / (cuts[i + 1] - cuts[i]) : old));
    c.sort();
  }
  return Float32Array.from(c);
}
const boundaries = (lv) => Float32Array.from({ length: Math.max(1, lv.length - 1) }, (_, i) => (lv.length > 1 ? (lv[i] + lv[i + 1]) / 2 : 0));
/** Quantise+dequantise w in place into `out` (optional); returns {err, sig} sums of squares. */
function quantJS(w, g, lv, bd, count = w.length, out = null) {
  let err = 0, sig = 0;
  const nb = lv.length - 1;
  for (let s = 0; s < count; s += g) {
    let m = 0; for (let i = s; i < s + g; i++) m = Math.max(m, Math.abs(w[i]));
    for (let i = s; i < s + g; i++) {
      const u = m ? w[i] / m : 0; let lo = 0, hi = nb;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (u > bd[mid]) lo = mid + 1; else hi = mid; }
      const q = lv[lo] * m, d = w[i] - q; err += d * d; sig += w[i] * w[i];
      if (out) out[i] = q;
    }
  }
  return { err, sig };
}
const QUANT_WGSL = `
struct P { g: u32, nb: u32, ngroups: u32, pad: u32 };
@group(0) @binding(0) var<storage, read> W: array<f32>;
@group(0) @binding(1) var<storage, read> LV: array<f32>;
@group(0) @binding(2) var<storage, read> BD: array<f32>;
@group(0) @binding(3) var<uniform> p: P;
@group(0) @binding(4) var<storage, read_write> OUT: array<f32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let gi = gid.x; if (gi >= p.ngroups) { return; }
  let s = gi * p.g; var m = 0.0;
  for (var i = 0u; i < p.g; i++) { m = max(m, abs(W[s + i])); }
  var err = 0.0; var sig = 0.0;
  for (var i = 0u; i < p.g; i++) {
    let w = W[s + i]; var u = 0.0; if (m > 0.0) { u = w / m; }
    var lo = 0u; var hi = p.nb;
    loop { if (lo >= hi) { break; } let mid = (lo + hi) / 2u; if (u > BD[mid]) { lo = mid + 1u; } else { hi = mid; } }
    let d = w - LV[lo] * m; err += d * d; sig += w * w;
  }
  OUT[2u * gi] = err; OUT[2u * gi + 1u] = sig;
}`;

function makeWeights(dist) {
  const R = rng(dist === "gauss" ? 21 : 22), w = new Float32Array(NTOT), sd = 0.02;
  if (dist === "gauss") for (let i = 0; i < NTOT; i++) w[i] = R.gauss() * sd;
  else for (let i = 0; i < NTOT; i++) { // Student-t, 3 d.o.f., unit variance
    const a = R.gauss(), b = R.gauss(), c = R.gauss(), z = R.gauss();
    w[i] = (z / Math.sqrt((a * a + b * b + c * c) / 3)) * (sd / Math.sqrt(3));
  }
  return w;
}
/** Procedural 256×160 grayscale test card (no external image needed). */
function proceduralImage(W = 256, H = 160) {
  const p = new Float32Array(W * H), R = rng(5);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0.25 + 0.5 * (y / H);
    const hill = H * (0.62 + 0.08 * Math.sin(x / 23) + 0.05 * Math.sin(x / 7.3));
    if (y > hill) v = 0.18 + 0.12 * Math.sin(x / 3 + y / 5) * (y / H);
    const dx = x - 190, dy = y - 45; if (dx * dx + dy * dy < 24 * 24) v = 0.95 - 0.25 * Math.sqrt(dx * dx + dy * dy) / 24;
    if (x > 24 && x < 104 && y > 22 && y < 72) v = 0.5 + 0.45 * Math.cos((x - 24) * (x - 24) / 260);
    if (x > 120 && x < 160 && y > 90 && y < 130) v = ((x >> 3) + (y >> 3)) & 1 ? 0.92 : 0.08;
    p[y * W + x] = Math.max(0, Math.min(1, v + 0.015 * R.gauss()));
  }
  return { W, H, p };
}
async function photoImage(W = 256) {
  const img = new Image(); img.src = new URL("../../examples/living-room.jpg", import.meta.url).href;
  await img.decode();
  const H = Math.round((W * img.naturalHeight) / img.naturalWidth), c = document.createElement("canvas");
  c.width = W; c.height = H; const x = c.getContext("2d"); x.drawImage(img, 0, 0, W, H);
  const d = x.getImageData(0, 0, W, H).data, p = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) p[i] = (0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]) / 255;
  return { W, H, p };
}

export function mount(el) {
  if (el.dataset.mounted) return;
  el.dataset.mounted = "1";
  el.classList.add("widget");
  const st = { dist: "gauss", bits: 2, g: 64, mode: "lloyd", img: "proc" };
  let W = null, wDist = null, gpuW = null, dev = null, ready = false, lv = null, hist = null, job = 0;
  const badge = makeBadge();

  // ----- controls -----
  const recompute = () => { if (ready) run(); };
  const cDist = chips([["gauss", "Gaussian"], ["heavy", "Heavy-tailed (t₃)"]], st.dist, (v) => { st.dist = v; recompute(); }, "Weight distribution");
  const cBits = chips([1, 2, 3, 4, 8].map((b) => [b, `${b}-bit`]), st.bits, (v) => { st.bits = v; recompute(); }, "Bits");
  const cG = chips([16, 32, 64, 128].map((g) => [g, `group ${g}`]), st.g, (v) => { st.g = v; recompute(); }, "Group size");
  const cMode = chips([["lloyd", "k-means codebook"], ["uniform", "uniform grid"]], st.mode, (v) => { st.mode = v; recompute(); }, "Codebook");
  const histCv = h("canvas", { "aria-label": "Histogram of normalised weights with codebook levels" });
  const ro = { mse: readout("relative MSE"), snr: readout("SNR"), bpw: readout("bits / weight"), t: readout("quantise 4.2M weights") };
  const note = h("p", { class: "tiny muted", style: "margin:8px 0 0" });

  const drawHist = crispCanvas(histCv, (w) => Math.min(220, w * 0.5), (ctx, w, hh) => {
    if (!hist) return;
    const C = palette(), max = Math.max(...hist), pad = 18, bw = w / hist.length;
    ctx.fillStyle = C.ink3; ctx.globalAlpha = 0.55;
    hist.forEach((c, i) => { const v = (Math.sqrt(c / max)) * (hh - pad - 6); ctx.fillRect(i * bw, hh - pad - v, bw - 0.5, v); });
    ctx.globalAlpha = 1; ctx.strokeStyle = C.heat2; ctx.lineWidth = lv.length > 32 ? 0.6 : 1.6;
    for (const l of lv) { const x = ((l + 1) / 2) * w; ctx.beginPath(); ctx.moveTo(x, 4); ctx.lineTo(x, hh - pad); ctx.stroke(); }
    ctx.fillStyle = C.ink3; ctx.font = `10.5px ${C.mono}`;
    ctx.fillText("−1", 2, hh - 4); ctx.fillText("+1", w - 18, hh - 4);
    ctx.fillText("w / group absmax  (bar height ∝ √count)", w / 2 - 110, hh - 4);
    ctx.fillStyle = C.heat2; ctx.fillText(`${lv.length} codebook levels`, 4, 14);
  });

  async function run() {
    const my = ++job;
    if (!W || wDist !== st.dist) {
      note.textContent = "Generating 2048 × 2048 weights…"; await new Promise((r) => setTimeout(r, 20));
      W = makeWeights(st.dist); wDist = st.dist;
      if (gpuW) { gpuW.destroy(); gpuW = null; }
    }
    const u = normalised(W, st.g, SAMPLE);
    lv = codebook(u, st.bits, st.mode); const bd = boundaries(lv);
    hist = new Array(96).fill(0); for (const x of u) hist[Math.min(95, Math.floor(((x + 1) / 2) * 96))]++;
    drawHist();
    const ngroups = NTOT / st.g;
    let err = 0, sig = 0, ms = 0, check = "";
    try {
      if (dev) {
        gpuW ||= makeBuffer(dev, W);
        const bufs = [gpuW, makeBuffer(dev, lv), makeBuffer(dev, bd), makeUniform(dev, new Uint32Array([st.g, lv.length - 1, ngroups, 0])), makeBuffer(dev, ngroups * 8)];
        const pipe = makePipeline(dev, QUANT_WGSL), pass = [{ pipeline: pipe, bindGroup: makeBindGroup(dev, pipe, bufs), groups: [Math.ceil(ngroups / 64), 1, 1] }];
        await dispatch(dev, pass); // warm-up
        const ts = []; let out;
        for (let r = 0; r < 3; r++) { const t0 = performance.now(); await dispatch(dev, pass); out = await readBuffer(dev, bufs[4], ngroups * 8); ts.push(performance.now() - t0); }
        ms = median(ts);
        for (let i = 0; i < ngroups; i++) { err += out[2 * i]; sig += out[2 * i + 1]; }
        // verify the GPU against the JS quantiser on the first 64K weights
        const ref = quantJS(W, st.g, lv, bd, SAMPLE); let ge = 0; for (let i = 0; i < SAMPLE / st.g; i++) ge += out[2 * i];
        check = Math.abs(ge - ref.err) / ref.err < 1e-3 ? " GPU matches the JS quantiser on the first 64K weights ✓." : " (GPU/JS mismatch!)";
        bufs.slice(1).forEach((b) => b.destroy());
      } else {
        const t0 = performance.now(); ({ err, sig } = quantJS(W, st.g, lv, bd)); ms = performance.now() - t0;
      }
    } catch (e) { console.error(e); note.textContent = "Quantisation failed: " + e.message; return; }
    if (my !== job) return;
    const rel = err / sig;
    ro.mse.set(rel < 1e-4 ? rel.toExponential(1) : rel.toFixed(4), "relative MSE ‖w − ŵ‖² / ‖w‖²");
    ro.snr.set(`${(-10 * Math.log10(rel)).toFixed(1)} dB`, "signal-to-noise");
    ro.bpw.set((st.bits + 16 / st.g).toFixed(2), `bits / weight (${st.bits} + one FP16 scale per ${st.g})`);
    ro.t.set(`${ms.toFixed(1)} ms`, `quantise + dequantise 4.2M weights (${dev ? "WebGPU" : "JS"})`);
    note.textContent = `Toy matrix: 2048 × 2048 random weights, absmax scale per group of ${st.g}, ${st.mode === "lloyd" ? "codebook fitted by 16 Lloyd (1-D k-means) iterations on 64K samples" : "evenly spaced levels"}.${check} This is a generic codebook quantiser in the spirit of Cactus Quants, not their exact algorithm.`;
    drawImage();
  }

  // ----- image intuition pump -----
  const cImg = chips([["proc", "procedural test card"], ["photo", "living-room photo"]], st.img, (v) => { st.img = v; loadImage(); }, "Image");
  const cvA = h("canvas", { "aria-label": "Original grayscale" }), cvB = h("canvas", { "aria-label": "Quantised grayscale" });
  const imgInfo = h("p", { class: "tiny muted mono", style: "margin:6px 0 0" });
  let image = proceduralImage();
  async function loadImage() {
    try { image = st.img === "photo" ? await photoImage() : proceduralImage(); } catch { image = proceduralImage(); imgInfo.textContent = "Photo failed to load; using the test card."; }
    drawImage();
  }
  function paint(cv, vals, w, hh) {
    cv.width = w; cv.height = hh; const ctx = cv.getContext("2d"), id = ctx.createImageData(w, hh);
    for (let i = 0; i < w * hh; i++) { const v = Math.max(0, Math.min(255, vals[i] * 255)); id.data.set([v, v, v, 255], 4 * i); }
    ctx.putImageData(id, 0, 0);
  }
  function drawImage() {
    const { W: iw, H: ih, p } = image, n = iw * ih, cnt = n - (n % st.g);
    let mean = 0; for (const x of p) mean += x; mean /= n;
    const c = Float32Array.from(p, (x) => x - mean), out = Float32Array.from(c);
    const levels = codebook(normalised(c, st.g, cnt), st.bits, st.mode, 12);
    const { err } = quantJS(c, st.g, levels, boundaries(levels), cnt, out);
    paint(cvA, p, iw, ih); paint(cvB, out.map((x) => x + mean), iw, ih);
    imgInfo.textContent = `${st.bits}-bit, groups of ${st.g} pixels along each row · PSNR ${(10 * Math.log10(cnt / err)).toFixed(1)} dB`;
  }

  // ----- size calculator -----
  const zoom = chips([[false, "full scale"], [true, "zoom 0–25 MB"]], false, () => drawSize(), "Scale");
  const sizeCv = h("canvas", { "aria-label": "Model size: FP32, FP16, all 2-bit and Mirage's mix" });
  const segs = () => {
    const C = palette();
    return [
      { label: "FP32 (all weights)", parts: [[PARAMS * 4, C.ink3, ""]] },
      { label: "FP16", parts: [[PARAMS * 2, C.ink3, ""]] },
      { label: "Everything at 2 bits (no overhead)", parts: [[PARAMS / 4, C.accent, ""]] },
      { label: "Mirage's mix (estimate)", parts: [[EMB / 2, C.heat1, "emb 4b"], [HCONV * 2, C.heat3, "HConvGLU fp16"], [REST / 4, C.accent, "rest+mHC 2b"]] },
    ];
  };
  const drawSize = crispCanvas(sizeCv, () => 4 * 46 + 46, (ctx, w, hh) => {
    const C = palette(), max = zoom.value ? 25 * MB : 210 * MB, x0 = 0, bw = w - 2, sx = (b) => x0 + (Math.min(b, max) / max) * bw;
    ctx.font = `12px ${C.mono}`; ctx.textBaseline = "alphabetic";
    segs().forEach((row, r) => {
      const y = 8 + r * 46, total = row.parts.reduce((a, p) => a + p[0], 0);
      ctx.fillStyle = C.ink; ctx.fillText(`${row.label}: ${(total / MB).toFixed(1)} MB${total > max ? "  →" : ""}`, x0, y + 10);
      let acc = 0;
      for (const [b, col] of row.parts) { ctx.fillStyle = col; ctx.fillRect(sx(acc), y + 16, Math.max(1, sx(acc + b) - sx(acc)), 18); acc += b; }
    });
    const mx = sx(21.6 * MB); ctx.strokeStyle = C.heat2; ctx.lineWidth = 2; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(mx, 18); ctx.lineTo(mx, 184); ctx.moveTo(mx, 204); ctx.lineTo(mx, hh - 16); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = C.heat2; ctx.fillText("real .cact file: 21.6 MB", Math.min(mx + 4, w - 170), hh - 4);
    // legend for the Mirage bar's segments
    let lx = 0; ctx.font = `10.5px ${C.mono}`;
    for (const [, col, name] of segs()[3].parts) { ctx.fillStyle = col; ctx.fillRect(lx, 191, 9, 9); ctx.fillStyle = C.ink3; ctx.fillText(name, lx + 12, 199); lx += ctx.measureText(name).width + 22; }
  });

  el.append(
    h("p", { class: "small muted" }, "51.3M parameters in 21.6 MB: most matrices keep only 2 bits per weight, an index into a small learned codebook, plus a scale per group. The matrix and image below are toys, quantised live."),
    h("div", { class: "math" }, "ŵ = s · c[q],  q = argminᵢ |w/s − cᵢ|,  s = max|w| per group"),
    h("h4", { style: "margin:18px 0 8px;display:flex;gap:8px;align-items:center" }, "Quantisation lab ", badge),
    h("div", { style: "display:grid;gap:8px" }, cDist.el, cBits.el, cG.el, cMode.el),
    h("div", { style: "margin-top:12px" }, histCv),
    h("div", { class: "readouts" }, Object.values(ro).map((x) => x.el)), note,
    h("h4", { style: "margin:18px 0 8px" }, "Same quantiser, applied to pixels"),
    cImg.el,
    h("div", { style: "display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px" },
      h("div", {}, h("div", { class: "tiny muted" }, "original (8-bit)"), cvA), h("div", {}, h("div", { class: "tiny muted" }, "quantised (settings above)"), cvB)),
    imgInfo,
    h("h4", { style: "margin:18px 0 8px" }, "Where the 21.6 MB goes"), zoom.el, h("div", { style: "margin-top:10px" }, sizeCv),
    h("p", { class: "tiny muted", style: "margin:8px 0 0" },
      "Estimate from published numbers: token embedding 8192 × 512 = 4,194,304 params at 4 bits (2.1 MB), HConvGLU bands 2,809,856 params at FP16 (5.6 MB), the remaining ≈44.3M at 2 bits (11.1 MB); the small mHC routing matrices are really 4-bit but are folded into the remainder. That sums to ≈18.8 MB; codebooks, group scales, other FP16 tensors and the tokenizer plausibly account for the gap to the real 21.6 MB."),
  );
  drawImage(); drawSize();
  onTheme(() => { drawHist(); drawSize(); });
  onVisible(el, async () => {
    dev = await getDevice(); setBadge(badge, !!dev);
    ready = true; run();
  });
}
