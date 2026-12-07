// "32 shared prototypes → every object's mask": a toy YOLACT-style mask head.
// Toy prototypes (procedural, NOT Mirage's weights); per-object coefficients are
// fitted by ridge regression so each mask is a linear combination of the prototypes.
import {
  getDevice, runCompute, palette, rgb, onTheme, onVisible, crispCanvas, makeBadge, setBadge, h, slider, readout,
} from "../gpu.js";

const S = 128, NP = 32, PIX = S * S;

// ---------- toy prototypes: P[p * 32 + r] (pixel-major) ----------
const PROTO_NAMES = [];
export function makePrototypes() {
  const f = [];
  const add = (name, fn) => { PROTO_NAMES.push(name); f.push(fn); };
  add("constant", () => 1);
  add("ramp x", (x) => 2 * x - 1);
  add("ramp y", (x, y) => 2 * y - 1);
  for (const [cx, cy] of [[.25, .25], [.5, .2], [.8, .25], [.2, .55], [.5, .5], [.8, .6], [.3, .85], [.65, .85]])
    add(`blob (${cx}, ${cy})`, (x, y) => 2 * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * 0.13 ** 2)) - 0.5);
  for (const th of [0, 45, 90, 135]) {
    const c = Math.cos((th * Math.PI) / 180), s = Math.sin((th * Math.PI) / 180);
    add(`edge ${th}°`, (x, y) => Math.tanh(((x - 0.5) * c + (y - 0.5) * s) / 0.12));
  }
  for (const [u, v] of [[1, 1], [2, 0], [0, 2], [2, 1], [1, 2], [3, 0], [0, 3], [2, 2], [3, 1], [1, 3], [4, 0], [0, 4], [3, 3], [5, 0], [0, 5]])
    add(`cos ${u},${v}`, (x, y) => Math.cos(Math.PI * u * x) * Math.cos(Math.PI * v * y));
  add("checker", (x, y) => Math.tanh(4 * Math.sin(6 * Math.PI * x) * Math.sin(6 * Math.PI * y)));
  add("rings", (x, y) => Math.cos(2 * Math.PI * 5 * Math.hypot(x - 0.5, y - 0.5)));
  const P = new Float32Array(PIX * NP);
  for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) {
    const x = (px + 0.5) / S, y = (py + 0.5) / S, p = py * S + px;
    for (let r = 0; r < NP; r++) P[p * NP + r] = f[r](x, y);
  }
  return P;
}

// ---------- toy scene ----------
export const OBJECTS = [
  { name: "circle", inside: (x, y) => (x - 34) ** 2 + (y - 38) ** 2 <= 22 ** 2 },
  { name: "rounded rectangle", inside: (x, y) => { const dx = Math.max(80 - x, 0, x - 108), dy = Math.max(24 - y, 0, y - 48); return x >= 70 && x <= 118 && y >= 14 && y <= 58 && dx * dx + dy * dy <= 100; } },
  { name: "L-shape", inside: (x, y) => (x >= 18 && x <= 44 && y >= 72 && y <= 118) || (x >= 18 && x <= 92 && y >= 96 && y <= 118) },
];
for (const o of OBJECTS) { // ground truth + padded box (x0, y0, x1, y1), inclusive
  o.gt = new Uint8Array(PIX); let x0 = S, y0 = S, x1 = 0, y1 = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (o.inside(x + 0.5, y + 0.5)) {
    o.gt[y * S + x] = 1; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  o.box = [Math.max(0, x0 - 4), Math.max(0, y0 - 4), Math.min(S - 1, x1 + 4), Math.min(S - 1, y1 + 4)];
}
const inBox = (b, x, y) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];

function cholSolve(A, b, m) {
  const L = new Float64Array(m * m), z = new Float64Array(m), x = new Float64Array(m);
  for (let i = 0; i < m; i++) for (let j = 0; j <= i; j++) {
    let s = A[i * m + j]; for (let k = 0; k < j; k++) s -= L[i * m + k] * L[j * m + k];
    L[i * m + j] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / L[j * m + j];
  }
  for (let i = 0; i < m; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i * m + k] * z[k]; z[i] = s / L[i * m + i]; }
  for (let i = m - 1; i >= 0; i--) { let s = z[i]; for (let k = i + 1; k < m; k++) s -= L[k * m + i] * x[k]; x[i] = s / L[i * m + i]; }
  return x;
}
/**
 * Fit a ∈ R^m (first m prototypes) so σ(a·P_p) matches the object inside its box:
 * ridge-regularised logistic regression solved by IRLS (iteratively reweighted least squares).
 */
export function fitCoeffs(P, obj, m, lambda = 1e-5, iters = 8) {
  const [x0, y0, x1, y1] = obj.box, n = (x1 - x0 + 1) * (y1 - y0 + 1), a = new Float64Array(m);
  for (let it = 0; it < iters; it++) {
    const A = new Float64Array(m * m), g = new Float64Array(m);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const p = y * S + x, o = p * NP; let l = 0;
      for (let i = 0; i < m; i++) l += a[i] * P[o + i];
      const s = 1 / (1 + Math.exp(-l)), w = Math.max(s * (1 - s), 1e-3), r = obj.gt[p] - s;
      for (let i = 0; i < m; i++) { const pi = P[o + i]; g[i] += pi * r; for (let j = 0; j <= i; j++) A[i * m + j] += w * pi * P[o + j]; }
    }
    for (let i = 0; i < m; i++) { A[i * m + i] += lambda * n; g[i] -= lambda * n * a[i]; for (let j = 0; j < i; j++) A[j * m + i] = A[i * m + j]; }
    const d = cholSolve(A, g, m); for (let i = 0; i < m; i++) a[i] += d[i];
  }
  const out = new Float32Array(NP); out.set(a); return out; // unused prototypes keep coefficient 0
}
/** ℓ_k(p) = Σ_r a_kr P_pr for all objects (JS reference). */
export function logitsJS(P, coeffs) {
  const out = new Float32Array(coeffs.length * PIX);
  coeffs.forEach((a, k) => { for (let p = 0; p < PIX; p++) { let s = 0; for (let r = 0; r < NP; r++) s += a[r] * P[p * NP + r]; out[k * PIX + p] = s; } });
  return out;
}
const LOGIT_WGSL = `
@group(0) @binding(0) var<storage, read> P: array<f32>;
@group(0) @binding(1) var<storage, read> A: array<f32>;
@group(0) @binding(2) var<storage, read_write> OUT: array<f32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) g: vec3u) {
  let p = g.x; let k = g.y;
  if (p >= ${PIX}u) { return; }
  var s = 0.0;
  for (var r = 0u; r < 32u; r++) { s += A[k * 32u + r] * P[p * 32u + r]; }
  OUT[k * ${PIX}u + p] = s;
}`;
export function iou(obj, L, off) {
  let i = 0, u = 0;
  for (let p = 0; p < PIX; p++) {
    const m = L[off + p] >= 0 && inBox(obj.box, p % S, (p / S) | 0) ? 1 : 0, g = obj.gt[p];
    i += m & g; u += m | g;
  }
  return i / u;
}
/** Marching squares at level 0 inside a box; returns segments [x0,y0,x1,y1] in pixel-centre coords. */
function contour(L, off, b) {
  const segs = [], v = (x, y) => (inBox(b, x, y) ? L[off + y * S + x] : -1);
  const lerp = (a, c) => a / (a - c);
  for (let y = b[1] - 1; y <= b[3]; y++) for (let x = b[0] - 1; x <= b[2]; x++) {
    const a = v(x, y), c = v(x + 1, y), d = v(x + 1, y + 1), e = v(x, y + 1); // tl tr br bl
    const pts = [];
    if ((a >= 0) !== (c >= 0)) pts.push([x + lerp(a, c), y]);
    if ((c >= 0) !== (d >= 0)) pts.push([x + 1, y + lerp(c, d)]);
    if ((e >= 0) !== (d >= 0)) pts.push([x + lerp(e, d), y + 1]);
    if ((a >= 0) !== (e >= 0)) pts.push([x, y + lerp(a, e)]);
    for (let i = 0; i + 1 < pts.length; i += 2) segs.push([...pts[i], ...pts[i + 1]]);
  }
  return segs;
}

export function mount(el) {
  if (el.dataset.mounted) return;
  el.dataset.mounted = "1";
  el.classList.add("widget");
  const P = makePrototypes();
  let m = NP, sel = 0, coeffs = [], L = null, dev = null, job = 0;
  const cache = {};
  const badge = makeBadge();
  const OBJ_COL = ["heat1", "heat3", "accent"];

  const protoCv = h("canvas", { "aria-label": "32 toy prototype maps, 4 by 8" });
  const sceneCv = h("canvas", { style: "cursor:pointer", "aria-label": "Toy scene with three objects; click one" });
  const coefCv = h("canvas", { "aria-label": "32 coefficients of the selected object" });
  const lCv = h("canvas"), cropCv = h("canvas"), maskCv = h("canvas");
  const mS = slider("prototypes used", { min: 1, max: NP, value: NP });
  const ro = { sel: readout("selected object"), iou: readout("IoU vs ground truth"), mean: readout("mean IoU, 3 objects"), rank: readout("rank of all masks") };
  const info = h("p", { class: "tiny muted", style: "margin:8px 0 0" });

  // 4×8 grid of 32×32 thumbnails (downsampled 4×)
  function drawProtos() {
    const C = palette(), pos = rgb(C.heat1), neg = rgb(C.heat3), mid = rgb(C.card), T = 32, G = 2;
    protoCv.width = 8 * T + 7 * G; protoCv.height = 4 * T + 3 * G;
    const ctx = protoCv.getContext("2d"); ctx.clearRect(0, 0, protoCv.width, protoCv.height);
    for (let r = 0; r < NP; r++) {
      const id = ctx.createImageData(T, T), used = r < m;
      for (let ty = 0; ty < T; ty++) for (let tx = 0; tx < T; tx++) {
        const v = Math.max(-1, Math.min(1, P[((ty * 4 + 2) * S + tx * 4 + 2) * NP + r])), c = v >= 0 ? pos : neg, t = Math.abs(v);
        const o = (ty * T + tx) * 4;
        for (let q = 0; q < 3; q++) id.data[o + q] = mid[q] + (c[q] - mid[q]) * t;
        id.data[o + 3] = used ? 255 : 60;
      }
      ctx.putImageData(id, (r % 8) * (T + G), Math.floor(r / 8) * (T + G));
    }
  }
  const drawScene = crispCanvas(sceneCv, (w) => w, (ctx, w) => {
    const C = palette(), z = w / S;
    ctx.fillStyle = C.paper2; ctx.fillRect(0, 0, S * z, S * z);
    OBJECTS.forEach((o, k) => { // ground-truth fill
      ctx.fillStyle = C[OBJ_COL[k]]; ctx.globalAlpha = k === sel ? 0.35 : 0.18; ctx.beginPath();
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (o.gt[y * S + x]) ctx.rect(x * z, y * z, z, z);
      ctx.fill(); // one fill, so overlapping pixel edges don't double the alpha
    });
    ctx.globalAlpha = 1;
    OBJECTS.forEach((o, k) => {
      const b = o.box; ctx.strokeStyle = C[OBJ_COL[k]]; ctx.lineWidth = k === sel ? 2 : 1; ctx.setLineDash([5, 4]);
      ctx.strokeRect(b[0] * z, b[1] * z, (b[2] - b[0] + 1) * z, (b[3] - b[1] + 1) * z); ctx.setLineDash([]);
      if (L) { // predicted mask outline (marching squares at ℓ = 0, i.e. σ = 0.5)
        ctx.strokeStyle = C.ink; ctx.lineWidth = k === sel ? 2.2 : 1.4; ctx.beginPath();
        for (const [a, c, d, e] of contour(L, k * PIX, b)) { ctx.moveTo((a + 0.5) * z, (c + 0.5) * z); ctx.lineTo((d + 0.5) * z, (e + 0.5) * z); }
        ctx.stroke();
      }
      // box-centre cell on the 64×64 coefficient map
      const cx = Math.floor((b[0] + b[2] + 1) / 4), cy = Math.floor((b[1] + b[3] + 1) / 4);
      ctx.fillStyle = C[OBJ_COL[k]]; ctx.fillRect(cx * 2 * z, cy * 2 * z, 2 * z, 2 * z);
      ctx.font = `11px ${C.mono}`; ctx.fillStyle = C.ink; ctx.fillText(`a${k + 1} @ (${cx},${cy})`, b[0] * z + 3, b[1] * z - 3 < 10 ? b[3] * z + 13 : b[1] * z - 3);
    });
  });
  const drawCoef = crispCanvas(coefCv, () => 110, (ctx, w, hh) => {
    const C = palette(), a = coeffs[sel]; if (!a) return;
    const mx = Math.max(...a.map(Math.abs)) || 1, bw = w / NP, mid = hh / 2;
    ctx.strokeStyle = C.rule; ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(w, mid); ctx.stroke();
    for (let r = 0; r < NP; r++) {
      const v = (a[r] / mx) * (mid - 12);
      ctx.fillStyle = r < m ? (a[r] >= 0 ? C.heat1 : C.heat3) : C.rule;
      ctx.fillRect(r * bw + 1, v >= 0 ? mid - v : mid, bw - 2, Math.abs(v) || 1);
    }
    ctx.fillStyle = C.ink3; ctx.font = `10.5px ${C.mono}`; ctx.fillText(`a_${sel + 1} ∈ R³² (max |a| = ${mx.toFixed(1)})`, 2, 10);
  });
  function drawDetail() {
    if (!L) return;
    const C = palette(), o = OBJECTS[sel], off = sel * PIX, b = o.box, pos = rgb(C.heat1), neg = rgb(C.heat3), mid = rgb(C.card), acc = rgb(C[OBJ_COL[sel]]);
    let mx = 0; for (let p = 0; p < PIX; p++) mx = Math.max(mx, Math.abs(L[off + p]));
    const paint = (cv, fn) => { cv.width = S; cv.height = S; const ctx = cv.getContext("2d"), id = ctx.createImageData(S, S);
      for (let p = 0; p < PIX; p++) id.data.set([...fn(p % S, (p / S) | 0, L[off + p]), 255], 4 * p); ctx.putImageData(id, 0, 0); };
    const div = (v) => { const t = Math.min(1, Math.abs(v) / mx), c = v >= 0 ? pos : neg; return mid.map((q, i) => q + (c[i] - q) * t); };
    paint(lCv, (x, y, v) => div(v));
    paint(cropCv, (x, y, v) => (inBox(b, x, y) ? div(v) : mid.map((q) => q * 0.85)));
    paint(maskCv, (x, y, v) => (inBox(b, x, y) && v >= 0 ? acc : mid));
  }

  async function update() {
    const my = ++job;
    coeffs = cache[m] ||= OBJECTS.map((o) => fitCoeffs(P, o, m));
    const flat = new Float32Array(OBJECTS.length * NP); coeffs.forEach((a, k) => flat.set(a, k * NP));
    let out;
    try {
      out = dev ? await runCompute(dev, { code: LOGIT_WGSL, inputs: [P, flat], outLength: OBJECTS.length * PIX, groups: [PIX / 64, OBJECTS.length, 1] }) : logitsJS(P, coeffs);
    } catch (e) { console.warn(e); dev = null; setBadge(badge, false); out = logitsJS(P, coeffs); }
    if (my !== job) return;
    L = out;
    const ious = OBJECTS.map((o, k) => iou(o, L, k * PIX));
    ro.sel.set(OBJECTS[sel].name.split(" ").pop(), "selected object (click the scene)");
    ro.iou.set(ious[sel].toFixed(3), `IoU of ${OBJECTS[sel].name} vs ground truth`);
    ro.mean.set((ious.reduce((a, b) => a + b) / ious.length).toFixed(3), "mean IoU, all 3 objects");
    ro.rank.set(`≤ ${m}`, `rank of every mask logit map (${m} prototypes)`);
    info.textContent = `Each object's logit map is ℓ_k = P·a_k, computed for all 16,384 pixels on ${dev ? "WebGPU" : "the CPU"}. Mask = 1[p ∈ box_k]·σ(ℓ_k) ≥ 0.5, i.e. a_k·P_p ≥ 0. Here the coefficients are fitted to each toy shape by regularised logistic regression; in Mirage the network predicts them.`;
    drawProtos(); drawScene(); drawCoef(); drawDetail();
  }
  mS.input.addEventListener("input", () => { m = +mS.input.value; update(); });
  sceneCv.addEventListener("pointerdown", (e) => {
    const r = sceneCv.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * S, y = ((e.clientY - r.top) / r.height) * S;
    const hit = OBJECTS.findIndex((o) => inBox(o.box, x, y));
    if (hit >= 0) { sel = hit; update(); }
  });

  const cap = (t, cv) => h("div", {}, h("div", { class: "tiny muted" }, t), cv);
  el.append(
    h("p", { class: "small muted" }, "Toy prototypes, not Mirage's weights. One shared stack of 32 maps is computed per image; each object only adds 32 numbers, and its mask is a weighted sum of the stack, cropped to its box."),
    h("div", { class: "math" }, "ℓ_k(p) = Σᵣ a_kr P_pr ,  m_k(p) = 1[p ∈ box_k] · σ(ℓ_k(p))"),
    h("h4", { style: "margin:18px 0 8px;display:flex;gap:8px;align-items:center" }, "32 prototype maps P (128 × 128 × 32) ", badge),
    protoCv,
    h("p", { class: "tiny muted", style: "margin:6px 0 0" }, "Orange = positive, violet = negative. Ramps, blobs, edges, cosine frequencies, a checker and rings. Dimmed maps are switched off by the slider."),
    h("div", { class: "controls" }, mS.row),
    h("div", { style: "margin:12px auto 0;max-width:420px" }, sceneCv),
    h("p", { class: "tiny muted", style: "margin:6px 0 0" }, "Shaded: ground truth. Dashed: detector box. Solid line: the mask contour (marching squares at 0.5). Small square: the box-centre cell of the 64 × 64 coefficient map where a_k is read."),
    coefCv,
    h("div", { style: "display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px" }, cap("ℓ = P·a (full image)", lCv), cap("× box crop", cropCv), cap("σ(ℓ) ≥ 0.5", maskCv)),
    h("div", { class: "readouts" }, Object.values(ro).map((x) => x.el)), info,
  );
  drawProtos(); drawScene();
  onTheme(() => { drawProtos(); drawScene(); drawCoef(); drawDetail(); });
  onVisible(el, async () => { dev = await getDevice(); setBadge(badge, !!dev); update(); });
}
