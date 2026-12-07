// "Detection without classes": a toy 64×64 centre heatmap, 3×3 local-max NMS on
// WebGPU (JS fallback), confidence + top-k, and boxes decoded to 0–1000 coordinates.
import { getDevice, runCompute, palette, rgb, onTheme, onVisible, crispCanvas, makeBadge, setBadge, rng, h, slider, chips, readout } from "../gpu.js";

const G = 64, STRIDE = 8, CANVAS = 512, MAXK = { obj: 64, text: 32 };

const NMS_WGSL = `
@group(0) @binding(0) var<storage, read> H: array<f32>;
@group(0) @binding(1) var<storage, read_write> OUT: array<f32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= ${G}u || g.y >= ${G}u) { return; }
  let v = H[g.y * ${G}u + g.x];
  var m = v;
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let x = i32(g.x) + dx; let y = i32(g.y) + dy;
      if (x >= 0 && x < ${G} && y >= 0 && y < ${G}) { m = max(m, H[u32(y) * ${G}u + u32(x)]); }
    }
  }
  OUT[g.y * ${G}u + g.x] = select(0.0, v, v >= m);
}`;
/** 3×3 local-maximum filter (JS reference): keep a cell only if no neighbour is higher. */
export function nmsJS(H) {
  const out = new Float32Array(G * G);
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
    const v = H[y * G + x]; let m = v;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const X = x + dx, Y = y + dy; if (X >= 0 && X < G && Y >= 0 && Y < G) m = Math.max(m, H[Y * G + X]);
    }
    out[y * G + x] = v >= m ? v : 0;
  }
  return out;
}

// Toy scene: bump = {x, y (cell units, continuous), s (σ in cells), a (peak), bw, bh (box px on the 512 canvas)}
const DEFAULTS = {
  obj: [
    { x: 14.3, y: 16.6, s: 3.2, a: 0.95, bw: 150, bh: 170 }, { x: 40.7, y: 14.2, s: 2.4, a: 0.82, bw: 90, bh: 110 },
    { x: 50.4, y: 42.5, s: 3.6, a: 0.9, bw: 160, bh: 120 }, { x: 22.8, y: 47.1, s: 2.2, a: 0.66, bw: 70, bh: 90 },
    { x: 31.5, y: 31.2, s: 1.6, a: 0.48, bw: 50, bh: 50 }, { x: 56.2, y: 20.3, s: 1.5, a: 0.37, bw: 40, bh: 60 },
  ],
  text: [
    { x: 18.4, y: 8.3, s: 1.8, a: 0.9, bw: 220, bh: 36 }, { x: 44.6, y: 30.4, s: 1.6, a: 0.78, bw: 160, bh: 30 },
    { x: 26.2, y: 56.7, s: 1.4, a: 0.6, bw: 120, bh: 26 }, { x: 47.5, y: 52.1, s: 1.2, a: 0.42, bw: 80, bh: 22 },
  ],
};
function clutterBumps(seed) {
  const R = rng(seed);
  return Array.from({ length: 14 }, () => ({ x: R() * G, y: R() * G, s: 0.8 + R() * 1.2, a: 0.15 + R() * 0.35, bw: 20 + R() * 60, bh: 20 + R() * 60 }));
}
/** Heat (post-sigmoid confidence), size and offset maps from the bumps. */
function render(bumps, clutter, seed) {
  const heat = new Float32Array(G * G), owner = new Int32Array(G * G).fill(-1), R = rng(seed + 99);
  const all = clutter ? bumps.concat(clutterBumps(seed)) : bumps;
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
    let best = 0, who = -1;
    all.forEach((b, i) => { const d2 = (x + 0.5 - b.x) ** 2 + (y + 0.5 - b.y) ** 2, v = b.a * Math.exp(-d2 / (2 * b.s * b.s)); if (v > best) { best = v; who = i; } });
    const noise = clutter ? 0.06 * R() : 0.004 * R();
    heat[y * G + x] = Math.min(1, best + noise); owner[y * G + x] = who;
  }
  return { heat, owner, all };
}

export function mount(el) {
  if (el.dataset.mounted) return;
  el.dataset.mounted = "1";
  el.classList.add("widget");
  const st = { ch: "obj", clutter: false, conf: 0.3, k: 20 };
  const bumps = { obj: DEFAULTS.obj.map((b) => ({ ...b })), text: DEFAULTS.text.map((b) => ({ ...b })) };
  let dev = null, scene = null, peaks = [], nLocal = 0, job = 0, seed = 7;
  const badge = makeBadge();

  const cCh = chips([["obj", "object-centre heat (≤ 64)"], ["text", "text-centre heat (≤ 32)"]], st.ch, (v) => {
    st.ch = v; kS.input.max = MAXK[v]; if (st.k > MAXK[v]) { st.k = MAXK[v]; kS.input.value = st.k; kS.out.textContent = st.k; } update();
  }, "Heat channel");
  const clutBtn = h("button", { type: "button", class: "chip", "aria-pressed": "false" }, "add clutter");
  clutBtn.onclick = () => { st.clutter = !st.clutter; clutBtn.setAttribute("aria-pressed", String(st.clutter)); update(); };
  const resetBtn = h("button", { type: "button", class: "chip" }, "reset bumps");
  resetBtn.onclick = () => { bumps[st.ch] = DEFAULTS[st.ch].map((b) => ({ ...b })); seed++; update(); };
  const confS = slider("confidence ≥", { min: 0.05, max: 0.95, step: 0.01, value: st.conf }, (v) => v.toFixed(2));
  const kS = slider("top-k", { min: 1, max: MAXK.obj, value: st.k });
  confS.input.addEventListener("input", () => { st.conf = +confS.input.value; select(); draw(); });
  kS.input.addEventListener("input", () => { st.k = +kS.input.value; select(); draw(); });
  const cv = h("canvas", { style: "cursor:crosshair", "aria-label": "Toy 64×64 centre heatmap; click to add or remove a bump" });
  const ro = { local: readout("3×3 local maxima"), conf: readout("above confidence"), kept: readout("kept (top-k)") };
  const list = h("pre", { class: "mono tiny", style: "margin:10px 0 0;white-space:pre-wrap;background:var(--paper-2);border-radius:8px;padding:8px 10px" });
  const info = h("p", { class: "tiny muted", style: "margin:6px 0 0" });
  const off = document.createElement("canvas"); off.width = off.height = G;
  let local = null;

  function select() {
    const { heat, owner, all } = scene, cand = [];
    nLocal = 0;
    for (let i = 0; i < G * G; i++) if (local[i] > 0.02) { nLocal++; if (local[i] >= st.conf) cand.push(i); }
    cand.sort((a, b) => local[b] - local[a]);
    const nConf = cand.length;
    peaks = cand.slice(0, st.k).map((i) => {
      const cx = i % G, cy = (i / G) | 0, b = all[owner[i]];
      // the head's 4 offsets + 4 sizes, synthesised from the owning bump
      const ox = Math.max(0, Math.min(1, b.x - cx)), oy = Math.max(0, Math.min(1, b.y - cy));
      const px = (cx + ox) * STRIDE, py = (cy + oy) * STRIDE, clip = (v) => Math.max(0, Math.min(CANVAS, v));
      const box = [clip(px - b.bw / 2), clip(py - b.bh / 2), clip(px + b.bw / 2), clip(py + b.bh / 2)];
      return { i, cx, cy, px, py, score: heat[i], box, k1000: box.map((v) => Math.round((v / CANVAS) * 1000)) };
    });
    ro.local.set(nLocal, "3×3 local maxima (cells that beat all 8 neighbours)");
    ro.conf.set(nConf, `above confidence ${st.conf.toFixed(2)}`);
    ro.kept.set(peaks.length, `kept by top-k (k = ${st.k}, max ${MAXK[st.ch]})`);
    list.textContent = peaks.length
      ? peaks.slice(0, 6).map((p, r) => `#${r + 1}  score ${p.score.toFixed(2)}  cell (${p.cx},${p.cy})  box [${p.k1000.join(", ")}]`).join("\n") + (peaks.length > 6 ? `\n… ${peaks.length - 6} more` : "")
      : "no peaks survive: lower the confidence";
  }
  const draw = crispCanvas(cv, (w) => w, (ctx, w) => {
    if (!scene) return;
    const C = palette(), stops = [C.paper2, C.heat3, C.heat2, C.heat1].map(rgb), z = w / G, octx = off.getContext("2d"), id = octx.createImageData(G, G);
    for (let i = 0; i < G * G; i++) {
      const t = Math.min(0.999, scene.heat[i]) * 3, a = Math.floor(t), f = t - a, c0 = stops[a], c1 = stops[a + 1];
      id.data.set([c0[0] + (c1[0] - c0[0]) * f, c0[1] + (c1[1] - c0[1]) * f, c0[2] + (c1[2] - c0[2]) * f, 255], 4 * i);
    }
    octx.putImageData(id, 0, 0);
    ctx.imageSmoothingEnabled = false; ctx.drawImage(off, 0, 0, w, w);
    const s = w / CANVAS;
    ctx.lineWidth = 1.6; ctx.font = `11px ${C.mono}`;
    peaks.forEach((p, r) => {
      const [x0, y0, x1, y1] = p.box;
      ctx.strokeStyle = C.accent; ctx.strokeRect(x0 * s, y0 * s, (x1 - x0) * s, (y1 - y0) * s);
      ctx.fillStyle = C.card; ctx.strokeStyle = C.ink;
      ctx.beginPath(); ctx.arc(p.px * s, p.py * s, 4, 0, 7); ctx.fill(); ctx.stroke();
      if (r < 12) { ctx.fillStyle = C.ink; ctx.fillText(`${r + 1}`, p.px * s + 6, p.py * s - 5); }
    });
    // faint stride-8 grid every 8 cells for scale
    ctx.strokeStyle = C.rule; ctx.globalAlpha = 0.35; ctx.lineWidth = 1;
    for (let i = 8; i < G; i += 8) { ctx.beginPath(); ctx.moveTo(i * z, 0); ctx.lineTo(i * z, w); ctx.moveTo(0, i * z); ctx.lineTo(w, i * z); ctx.stroke(); }
    ctx.globalAlpha = 1;
  });

  async function update() {
    const my = ++job;
    scene = render(bumps[st.ch], st.clutter, seed);
    let out;
    try { out = dev ? await runCompute(dev, { code: NMS_WGSL, inputs: [scene.heat], outLength: G * G, groups: [G / 8, G / 8, 1] }) : nmsJS(scene.heat); }
    catch (e) { console.warn(e); dev = null; setBadge(badge, false); out = nmsJS(scene.heat); }
    if (my !== job) return;
    local = out;
    info.textContent = `The 3×3 max filter ran on ${dev ? "WebGPU" : "the CPU"} over all 4,096 cells. Peaks above the confidence are sorted and cut to top-k; each survivor's offsets and sizes become a box, clipped to the 512 px canvas and mapped to 0–1000. Click the map to add a bump, or click a bump to remove it.`;
    select(); draw();
  }
  cv.addEventListener("pointerdown", (e) => {
    const r = cv.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * G, y = ((e.clientY - r.top) / r.height) * G;
    const list = bumps[st.ch], hit = list.findIndex((b) => Math.hypot(b.x - x, b.y - y) < 3);
    if (hit >= 0) list.splice(hit, 1);
    else {
      const R = rng((x * 997 + y * 131) | 0), text = st.ch === "text";
      list.push({ x, y, s: text ? 1.3 + R() : 1.8 + R() * 1.6, a: 0.55 + R() * 0.4, bw: text ? 100 + R() * 140 : 60 + R() * 120, bh: text ? 20 + R() * 16 : 60 + R() * 120 });
    }
    update();
  });

  el.append(
    h("p", { class: "small muted" }, "A toy heatmap (Gaussian bumps, not Mirage's output). Mirage's heads run on a 64 × 64 × 128 feature map (stride 8 on the 512 px canvas) and emit 10 numbers per cell: 2 heat logits (object centre, text centre), 4 sizes and 4 offsets."),
    h("div", { class: "math" }, "keep c ⇔ heat(c) = max₃ₓ₃(heat) ∧ heat(c) ≥ conf, then top-k"),
    h("div", { style: "display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:14px" }, cCh.el, clutBtn, resetBtn, badge),
    h("div", { class: "controls" }, confS.row, kS.row),
    h("div", { style: "margin:10px auto 0;max-width:512px" }, cv), info,
    h("div", { class: "readouts" }, Object.values(ro).map((x) => x.el)), list,
    h("p", { class: "small", style: "margin:10px 0 0" }, "Notice what is missing: no class scores. The detector only says “something is centred here, this big”. Names like “sofa” or “bus” come later, from the language decoder reading the boxes."),
  );
  scene = render(bumps[st.ch], false, seed); local = nmsJS(scene.heat); select(); draw();
  onTheme(draw);
  onVisible(el, async () => { dev = await getDevice(); setBadge(badge, !!dev); update(); });
}
