// HConvGLU explainer: sequency-ordered Walsh–Hadamard matrix, banded mixers,
// receptive fields, and a live WebGPU benchmark against a dense FFN.
import {
  getDevice, makeBuffer, makeUniform, readBuffer, makePipeline, makeBindGroup, dispatch,
  palette, rgb, onTheme, onVisible, crispCanvas, makeBadge, setBadge, rng, h, slider, chips,
  readout, fmtInt, median,
} from "../gpu.js";

const N = 512, LOGN = 9, TOKENS = 256, HID = 2048, MIRAGE_K = 65, MIXERS = 28;
const DENSE_PER_MIXER = N * HID * 2; // 2,097,152 weights
const DENSE_28 = DENSE_PER_MIXER * MIXERS; // 58,720,256

// ---------- math: sequency-ordered Walsh–Hadamard ----------
const bitrev = (x, bits) => { let y = 0; for (let b = 0; b < bits; b++) y = (y << 1) | ((x >> b) & 1); return y; };
const popcnt = (x) => { let c = 0; while (x) { c += x & 1; x >>>= 1; } return c; };
/** Sequency row j of W is natural Hadamard row bitrev(gray(j)). */
export function seqPerm(n) {
  const bits = Math.log2(n), p = new Uint32Array(n);
  for (let j = 0; j < n; j++) p[j] = bitrev(j ^ (j >> 1), bits);
  return p;
}
/** Sign (+1/-1) of W[j][i] (unnormalised). */
const wSign = (perm, j, i) => (popcnt(perm[j] & i) & 1 ? -1 : 1);

/** y = W x (orthonormal, sequency order) via the fast transform: n·log2(n) add/subs. */
export function fwhtSeq(x, perm, out) {
  const n = x.length, t = Float32Array.from(x);
  for (let len = 1; len < n; len <<= 1)
    for (let i = 0; i < n; i += len << 1)
      for (let k = i; k < i + len; k++) { const a = t[k], b = t[k + len]; t[k] = a + b; t[k + len] = a - b; }
  const s = 1 / Math.sqrt(n);
  for (let j = 0; j < n; j++) out[j] = t[perm[j]] * s;
  return out;
}
/** (B u)_j = Σ_{t=-r..r} w[j, t+r] · u[j+t], zero padded. */
function band(w, u, k, out) {
  const n = u.length, r = (k - 1) >> 1;
  for (let j = 0; j < n; j++) {
    let acc = 0;
    const lo = Math.max(0, r - j), hi = Math.min(k, n - j + r);
    for (let q = lo; q < hi; q++) acc += w[j * k + q] * u[j + q - r];
    out[j] = acc;
  }
  return out;
}
const gelu = (x) => 0.5 * x * (1 + Math.tanh(Math.max(-15, Math.min(15, 0.7978845608 * (x + 0.044715 * x * x * x)))));

function randomWeights(k, seed = 7) {
  const R = rng(seed), sc = 1 / Math.sqrt(k), f = (len, s) => Float32Array.from({ length: len }, () => R.gauss() * s);
  return { k, wg: f(N * k, sc), wv: f(N * k, sc), wo: f(N * k, sc), b: f(N, 0.1) };
}
/** Reference HConvGLU forward for T tokens (X is T×N row-major). */
function hconvJS(X, W, perm, T) {
  const Y = new Float32Array(T * N), u = new Float32Array(N), a = new Float32Array(N), v = new Float32Array(N), z = new Float32Array(N), y = new Float32Array(N);
  for (let t = 0; t < T; t++) {
    fwhtSeq(X.subarray(t * N, t * N + N), perm, u);
    band(W.wg, u, W.k, a); band(W.wv, u, W.k, v);
    for (let j = 0; j < N; j++) a[j] = gelu(a[j] + W.b[j]) * v[j];
    band(W.wo, a, W.k, z);
    Y.set(fwhtSeq(z, perm, y), t * N);
  }
  return Y;
}
function denseJS(X, W1, b1, W2, T) {
  const Y = new Float32Array(T * N), hb = new Float32Array(HID);
  for (let t = 0; t < T; t++) {
    hb.set(b1);
    for (let d = 0; d < N; d++) { const x = X[t * N + d], row = d * HID; for (let m = 0; m < HID; m++) hb[m] += x * W1[row + m]; }
    for (let m = 0; m < HID; m++) hb[m] = gelu(hb[m]);
    for (let m = 0; m < HID; m++) { const g = hb[m], row = m * N; for (let j = 0; j < N; j++) Y[t * N + j] += g * W2[row + j]; }
  }
  return Y;
}

// ---------- WGSL ----------
const GELU_WGSL = `fn gelu(x: f32) -> f32 { return 0.5 * x * (1.0 + tanh(clamp(0.7978845608 * (x + 0.044715 * x * x * x), -15.0, 15.0))); }`;
// One workgroup per token: FWHT -> two bands + GELU gate -> band -> FWHT, all in shared memory.
const HCONV_WGSL = `
struct P { k: u32, r: u32, pad0: u32, pad1: u32 };
@group(0) @binding(0) var<storage, read> X: array<f32>;
@group(0) @binding(1) var<storage, read> WG: array<f32>;
@group(0) @binding(2) var<storage, read> WV: array<f32>;
@group(0) @binding(3) var<storage, read> WO: array<f32>;
@group(0) @binding(4) var<storage, read> BIAS: array<f32>;
@group(0) @binding(5) var<storage, read> PERM: array<u32>;
@group(0) @binding(6) var<uniform> p: P;
@group(0) @binding(7) var<storage, read_write> Y: array<f32>;
var<workgroup> s: array<f32, 512>;
var<workgroup> u: array<f32, 512>;
${GELU_WGSL}
fn fwht(i: u32) {
  for (var st = 0u; st < 9u; st++) {
    let len = 1u << st;
    let a = (i / len) * 2u * len + (i % len);
    let x = s[a]; let y = s[a + len];
    s[a] = x + y; s[a + len] = x - y;
    workgroupBarrier();
  }
}
fn bandAt(j: u32, which: u32) -> vec2f {
  var acc = vec2f(0.0);
  for (var q = 0u; q < p.k; q++) {
    let src = i32(j) + i32(q) - i32(p.r);
    if (src >= 0 && src < 512) {
      let w = q * 512u + j; // weights stored band-diagonal-major so neighbouring threads read neighbouring words
      if (which == 0u) { let uu = u[u32(src)]; acc += vec2f(WG[w] * uu, WV[w] * uu); }
      else { acc.x += WO[w] * s[u32(src)]; }
    }
  }
  return acc;
}
@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_id) lid: vec3u) {
  let i = lid.x; let base = wid.x * 512u; let sc = 0.04419417382;
  s[i] = X[base + i]; s[i + 256u] = X[base + i + 256u];
  workgroupBarrier();
  fwht(i);
  u[i] = s[PERM[i]] * sc; u[i + 256u] = s[PERM[i + 256u]] * sc;
  workgroupBarrier();
  for (var c = 0u; c < 2u; c++) { let j = i + c * 256u; let av = bandAt(j, 0u); s[j] = gelu(av.x + BIAS[j]) * av.y; }
  workgroupBarrier();
  for (var c = 0u; c < 2u; c++) { let j = i + c * 256u; u[j] = bandAt(j, 1u).x; }
  workgroupBarrier();
  s[i] = u[i]; s[i + 256u] = u[i + 256u];
  workgroupBarrier();
  fwht(i);
  Y[base + i] = s[PERM[i]] * sc; Y[base + i + 256u] = s[PERM[i + 256u]] * sc;
}`;
// Naive dense matmul (+ optional bias/GELU): C[t, m] = Σ_d A[t, d] B[d, m]
const DENSE_WGSL = (inner, outer, act) => `
@group(0) @binding(0) var<storage, read> A: array<f32>;
@group(0) @binding(1) var<storage, read> B: array<f32>;
@group(0) @binding(2) var<storage, read> BIAS: array<f32>;
@group(0) @binding(3) var<storage, read_write> C: array<f32>;
${GELU_WGSL}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) g: vec3u) {
  let m = g.x; let t = g.y;
  var acc = BIAS[m];
  for (var d = 0u; d < ${inner}u; d++) { acc += A[t * ${inner}u + d] * B[d * ${outer}u + m]; }
  C[t * ${outer}u + m] = ${act ? "gelu(acc)" : "acc"};
}`;

export function mount(el) {
  if (el.dataset.mounted) return;
  el.dataset.mounted = "1";
  el.classList.add("widget");
  const perm = seqPerm(N);
  let nView = 64, hoverRow = 13, k = MIRAGE_K, chan = 200;

  // ----- (a) Hadamard heatmap -----
  const hm = h("canvas", { style: "max-width:420px;margin:0 auto;cursor:crosshair", "aria-label": "Sequency-ordered Walsh–Hadamard matrix" });
  const hmInfo = h("p", { class: "tiny muted mono", style: "text-align:center;margin:6px 0 0" });
  const nChips = chips([[64, "n = 64"], [512, "n = 512"]], 64, (v) => { nView = v; hoverRow = Math.min(hoverRow, v - 1); drawHM(); }, "Matrix size");
  function drawHM() {
    const n = nView, p = seqPerm(n), C = palette(), pos = rgb(C.ink), neg = rgb(C.paper2), hi = rgb(C.heat1);
    hm.width = hm.height = n;
    const ctx = hm.getContext("2d"), img = ctx.createImageData(n, n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      let c = wSign(p, j, i) > 0 ? pos : neg;
      if (j === hoverRow) c = wSign(p, j, i) > 0 ? hi : neg.map((x, q) => (x + hi[q]) / 2);
      const o = (j * n + i) * 4; img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    let changes = 0;
    for (let i = 1; i < n; i++) if (wSign(p, hoverRow, i) !== wSign(p, hoverRow, i - 1)) changes++;
    hmInfo.textContent = `row ${hoverRow}: ${changes} sign changes · entries ±1/√${n} · W = Wᵀ = W⁻¹`;
  }
  const pickRow = (e) => {
    const r = hm.getBoundingClientRect();
    hoverRow = Math.max(0, Math.min(nView - 1, Math.floor(((e.clientY - r.top) / r.height) * nView)));
    drawHM();
  };
  hm.addEventListener("pointermove", pickRow);
  hm.addEventListener("pointerdown", pickRow);

  // ----- (b) band width -----
  const kS = slider("band width k", { min: 1, max: 511, step: 2, value: k }, (v) => (v === MIRAGE_K ? "65 ★" : v));
  const bandCv = h("canvas", { "aria-label": "Banded matrix shape and per-row storage" });
  const ro = { stored: readout("stored / band (n·k)"), active: readout("active / band"), mixer: readout("params / mixer"),
    total: readout("28 mixers"), ratio: readout("fewer params"), macs: readout("fewer MACs") };
  const mirageBtn = h("button", { type: "button", class: "btn sm ghost" }, "Snap to Mirage (k = 65)");
  mirageBtn.onclick = () => { kS.input.value = MIRAGE_K; kS.input.dispatchEvent(new Event("input")); };
  const drawBand = crispCanvas(bandCv, (w) => Math.min(w, 340) * 0.78, (ctx, w, hgt) => {
    const C = palette(), r = (k - 1) >> 1, S = hgt - 36, sc = S / N, x0 = 4, y0 = 18;
    ctx.font = `11px ${C.mono}`; ctx.fillStyle = C.ink3;
    ctx.fillText(`B: 512 × 512 (band ±${r})`, x0, 12);
    ctx.strokeStyle = C.rule; ctx.strokeRect(x0, y0, S, S);
    const pts = [[0, 0], [r + 1, 0], [N, N - r - 1], [N, N], [N - r - 1, N], [0, r + 1]].map(([c, q]) => [x0 + Math.min(N, c) * sc, y0 + Math.min(N, q) * sc]);
    ctx.fillStyle = C.accent; ctx.beginPath(); pts.forEach(([a, b], i) => (i ? ctx.lineTo(a, b) : ctx.moveTo(a, b))); ctx.closePath(); ctx.fill();
    // storage layout: n rows × k per-row weights, corners are zero padding
    const sx = x0 + S + 28, kw = Math.max(2, Math.min(w - sx - 6, k * sc));
    if (sx + 20 < w) {
      ctx.fillStyle = C.ink3; ctx.fillText(w - sx > 120 ? `stored: 512 × ${k}` : `512×${k}`, sx, 12);
      ctx.fillStyle = C.accent; ctx.fillRect(sx, y0, kw, S);
      const tri = Math.min(r, N) * sc, tw = kw * (r / k);
      ctx.fillStyle = C.paper2; ctx.strokeStyle = C.heat2;
      ctx.beginPath(); ctx.moveTo(sx, y0); ctx.lineTo(sx + tw, y0); ctx.lineTo(sx, y0 + tri); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(sx + kw, y0 + S); ctx.lineTo(sx + kw - tw, y0 + S); ctx.lineTo(sx + kw, y0 + S - tri); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = C.heat2; ctx.fillText(`zero padding: r(r+1) = ${fmtInt(r * (r + 1))}`, x0, hgt - 4);
    }
  });
  function updateK() {
    const r = (k - 1) >> 1, stored = N * k, active = stored - r * (r + 1), mixer = 3 * stored + N, tot = mixer * MIXERS;
    ro.stored.set(fmtInt(stored)); ro.active.set(fmtInt(active), `active / band (n·k − r(r+1))`);
    ro.mixer.set(fmtInt(mixer), "params / mixer (3 bands + bias)");
    ro.total.set(fmtInt(tot), `28 mixers vs ${fmtInt(DENSE_28)} dense`);
    ro.ratio.set(`${(DENSE_28 / tot).toFixed(1)}×`, "fewer params than dense FFNs");
    ro.macs.set(`${(DENSE_PER_MIXER / (3 * active)).toFixed(1)}×`, `fewer MACs/token (${fmtInt(3 * active)} vs ${fmtInt(DENSE_PER_MIXER)}, + ${fmtInt(2 * N * LOGN)} FWHT adds)`);
    drawBand(); drawRF();
  }
  kS.input.addEventListener("input", () => { k = +kS.input.value; updateK(); });

  // ----- (d) receptive field -----
  const rfCv = h("canvas", { style: "cursor:pointer", "aria-label": "Receptive field of one output channel" });
  const cS = slider("output channel j", { min: 0, max: N - 1, value: chan });
  const rfInfo = h("p", { class: "tiny muted mono", style: "margin:6px 0 0" });
  cS.input.addEventListener("input", () => { chan = +cS.input.value; drawRF(); });
  let rfW = null;
  const drawRF = crispCanvas(rfCv, () => 120, (ctx, w) => {
    if (!rfW || rfW.k !== k) { const R = rng(11); rfW = { k, wo: Float32Array.from({ length: N * k }, () => R.gauss()) }; }
    const C = palette(), r = (k - 1) >> 1, bw = w / N;
    // row j of M = W·B·W equals W (Bᵀ (W e_j))
    const e = new Float32Array(N); e[chan] = 1;
    const we = fwhtSeq(e, perm, new Float32Array(N)), f = new Float32Array(N);
    for (let j = 0; j < N; j++) for (let q = 0; q < k; q++) { const i = j + q - r; if (i >= 0 && i < N) f[i] += rfW.wo[j * k + q] * we[j]; }
    const g = fwhtSeq(f, perm, new Float32Array(N));
    let mx = 0, nz = 0; for (const x of g) { mx = Math.max(mx, Math.abs(x)); if (Math.abs(x) > 1e-7) nz++; }
    ctx.font = `11px ${C.mono}`; ctx.fillStyle = C.ink3;
    ctx.fillText("band only: B", 0, 11); ctx.fillText("Hadamard sandwich: W·B·W", 0, 67);
    ctx.fillStyle = C.paper2; ctx.fillRect(0, 16, w, 36); ctx.fillRect(0, 72, w, 44);
    const lo = Math.max(0, chan - r), hi = Math.min(N - 1, chan + r);
    ctx.fillStyle = C.accent; ctx.fillRect(lo * bw, 16, (hi - lo + 1) * bw, 36);
    ctx.fillStyle = C.heat3;
    for (let i = 0; i < N; i++) { const v = Math.sqrt(Math.abs(g[i]) / (mx || 1)) * 44; ctx.fillRect(i * bw, 116 - v, Math.max(bw, 1), v); }
    ctx.fillStyle = C.heat2; ctx.fillRect(chan * bw - 1, 14, 2, 104);
    rfInfo.textContent = `output ${chan} reads ${hi - lo + 1} of 512 inputs through the band, but ${nz} of 512 through W·B·W (bar height ∝ √|M_ji|).`;
  });
  rfCv.addEventListener("pointerdown", (e) => {
    const r = rfCv.getBoundingClientRect();
    chan = Math.max(0, Math.min(N - 1, Math.floor(((e.clientX - r.left) / r.width) * N)));
    cS.input.value = chan; cS.out.textContent = chan; drawRF();
  });

  // ----- (c) benchmark -----
  const badge = makeBadge();
  const runBtn = h("button", { type: "button", class: "btn sm" }, "Run benchmark");
  const bro = { hc: readout("HConvGLU (median)"), de: readout("dense FFN 512→2048→512"), sp: readout("speed-up"), err: readout("max |GPU − JS|") };
  const benchNote = h("p", { class: "tiny muted", style: "margin:8px 0 0" });
  let dev = null, busy = false;
  async function bench() {
    if (busy) return; busy = true; runBtn.disabled = true; runBtn.textContent = "Running…";
    await new Promise((r) => setTimeout(r, 30));
    try {
      const R = rng(3), X = Float32Array.from({ length: TOKENS * N }, () => R.gauss());
      const W = randomWeights(k, 5);
      const W1 = Float32Array.from({ length: N * HID }, () => R.gauss() / Math.sqrt(N)), b1 = new Float32Array(HID);
      const W2 = Float32Array.from({ length: HID * N }, () => R.gauss() / Math.sqrt(HID)), b2 = new Float32Array(N);
      const t0 = performance.now(), ref = hconvJS(X, W, perm, TOKENS), tJS = performance.now() - t0;
      if (dev) {
        const r = (k - 1) >> 1;
        // GPU layout: transpose each band to [q][j] for coalesced reads across threads
        const tr = (w) => { const o = new Float32Array(N * k); for (let j = 0; j < N; j++) for (let q = 0; q < k; q++) o[q * N + j] = w[j * k + q]; return o; };
        const hb = [X, tr(W.wg), tr(W.wv), tr(W.wo), W.b, perm].map((a) => makeBuffer(dev, a));
        hb.push(makeUniform(dev, new Uint32Array([k, r, 0, 0])));
        const Y = makeBuffer(dev, TOKENS * N * 4); hb.push(Y);
        const hp = makePipeline(dev, HCONV_WGSL), hcPass = [{ pipeline: hp, bindGroup: makeBindGroup(dev, hp, hb), groups: [TOKENS, 1, 1] }];
        const H1 = makeBuffer(dev, TOKENS * HID * 4), Y2 = makeBuffer(dev, TOKENS * N * 4);
        const [gX, gW1, gb1, gW2, gb2] = [X, W1, b1, W2, b2].map((a) => makeBuffer(dev, a));
        const p1 = makePipeline(dev, DENSE_WGSL(N, HID, true)), p2 = makePipeline(dev, DENSE_WGSL(HID, N, false));
        const dPass = [
          { pipeline: p1, bindGroup: makeBindGroup(dev, p1, [gX, gW1, gb1, H1]), groups: [HID / 64, TOKENS, 1] },
          { pipeline: p2, bindGroup: makeBindGroup(dev, p2, [H1, gW2, gb2, Y2]), groups: [N / 64, TOKENS, 1] },
        ];
        // Encode BATCH forward passes per submission so per-submit overhead is amortised.
        const BATCH = 20;
        const time = async (passes, reps = 7) => {
          const many = Array.from({ length: BATCH }, () => passes).flat();
          await dispatch(dev, many); // warm-up
          const ts = [];
          for (let i = 0; i < reps; i++) { const s = performance.now(); await dispatch(dev, many); ts.push((performance.now() - s) / BATCH); }
          return median(ts);
        };
        const tH = await time(hcPass), tD = await time(dPass);
        const out = await readBuffer(dev, Y, TOKENS * N * 4);
        let err = 0; for (let i = 0; i < out.length; i++) err = Math.max(err, Math.abs(out[i] - ref[i]));
        [...hb, H1, Y2, gX, gW1, gb1, gW2, gb2].forEach((b) => b.destroy());
        bro.hc.set(`${tH.toFixed(2)} ms`, `HConvGLU on WebGPU, k = ${k}, 256 tokens`);
        bro.de.set(`${tD.toFixed(2)} ms`, "dense FFN on WebGPU, 256 tokens");
        bro.sp.set(`${(tD / tH).toFixed(1)}×`, "dense ÷ HConvGLU (wall clock)");
        bro.err.set(err.toExponential(1), err < 1e-3 ? "max |GPU − JS reference| ✓" : "max |GPU − JS reference| (check!)");
        benchNote.textContent = `Per forward pass: median of 7 submissions of 20 back-to-back passes each, after warm-up. Both kernels are naive, untuned WGSL; the HConvGLU kernel is fused (FWHT → two bands + GELU gate → band → FWHT in shared memory). JS reference took ${tJS.toFixed(0)} ms.`;
      } else {
        const TD = 32, s = performance.now(); denseJS(X, W1, b1, W2, TD); const tD = (performance.now() - s) * (TOKENS / TD);
        bro.hc.set(`${tJS.toFixed(1)} ms`, `HConvGLU in JS, k = ${k}, 256 tokens`);
        bro.de.set(`${tD.toFixed(0)} ms`, "dense FFN in JS (32 tokens, ×8)");
        bro.sp.set(`${(tD / tJS).toFixed(1)}×`, "dense ÷ HConvGLU (wall clock)");
        bro.err.set("n/a", "no GPU output to verify");
        benchNote.textContent = "WebGPU is unavailable, so both layers ran in plain JavaScript on the main thread.";
      }
    } catch (err) {
      console.error(err); benchNote.textContent = "Benchmark failed: " + err.message;
    }
    busy = false; runBtn.disabled = false; runBtn.textContent = "Run again";
  }
  runBtn.onclick = bench;

  // ----- layout -----
  el.append(
    h("p", { class: "small muted" }, "A dense FFN mixes 512 channels with 2 million weights. HConvGLU rotates into the Hadamard basis, mixes with three thin bands, and rotates back. Weights below are random (a toy); the counts are Mirage's."),
    h("div", { class: "math" }, "u = W x · a = B_g u + b · v = B_v u · h = GELU(a) ⊙ v · y = W B_o h"),
    h("h4", { style: "margin:18px 0 8px" }, "W: sequency-ordered Walsh–Hadamard"), nChips.el, h("div", { style: "margin-top:10px" }, hm), hmInfo,
    h("p", { class: "tiny muted", style: "margin:6px 0 0" }, "Hover or tap a row: row j flips sign exactly j times, like a square-wave frequency. W is symmetric and orthonormal, so W⁻¹ = W and applying it costs n·log₂n = 4,608 additions instead of 262,144 multiply-adds."),
    h("h4", { style: "margin:18px 0 8px" }, "B: three thin bands"),
    h("div", { class: "controls" }, kS.row), mirageBtn, h("div", { style: "margin-top:10px;max-width:560px" }, bandCv),
    h("div", { class: "readouts" }, Object.values(ro).map((x) => x.el)),
    h("h4", { style: "margin:18px 0 8px" }, "Why a thin band is enough"),
    h("p", { class: "small" }, "On its own a band only lets channel j see its ±r neighbours. Sandwiched as W·B·W, every output depends on all 512 inputs: W spreads each input over every Hadamard coefficient, the band mixes neighbouring coefficients, and W spreads them back. Click the strip to pick a channel."),
    h("div", { class: "controls" }, cS.row), rfCv, rfInfo,
    h("h4", { style: "margin:18px 0 8px;display:flex;gap:8px;align-items:center" }, "Live benchmark: 256 tokens (a 16×16 grid) ", badge),
    runBtn, h("div", { class: "readouts" }, Object.values(bro).map((x) => x.el)), benchNote,
  );
  drawHM(); updateK();
  onTheme(() => { drawHM(); drawBand(); drawRF(); });
  onVisible(el, async () => {
    dev = await getDevice();
    setBadge(badge, !!dev);
    if (dev) bench();
    else benchNote.textContent = "WebGPU unavailable: press Run to time both layers in JavaScript (the dense one takes a moment).";
  });
}
