// Tiny WebGPU helper + shared widget utilities for the explainer widgets.
// Everything here degrades gracefully: getDevice() resolves to null when WebGPU is
// unavailable, and every widget keeps a plain-JS code path.

let devicePromise = null;
let device = null;
let adapterInfo = null;

/** Cached GPUDevice, or null when WebGPU is unavailable / fails. */
export function getDevice() {
  if (devicePromise) return devicePromise;
  devicePromise = (async () => {
    try {
      if (typeof navigator === "undefined" || !navigator.gpu) return null;
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!adapter) return null;
      adapterInfo = adapter.info || null;
      const dev = await adapter.requestDevice();
      dev.lost.then(() => { device = null; devicePromise = null; });
      dev.addEventListener?.("uncapturederror", (e) => console.warn("[gpu]", e.error?.message || e));
      device = dev;
      return dev;
    } catch (err) {
      console.warn("[gpu] WebGPU unavailable:", err);
      return null;
    }
  })();
  return devicePromise;
}

/** Human label for the compute backend, e.g. "WebGPU · apple / metal-3". */
export function gpuLabel() {
  if (!device) return "CPU fallback";
  const i = adapterInfo || {};
  const bits = [i.vendor, i.architecture || i.device].filter(Boolean).join(" / ");
  return bits ? `WebGPU · ${bits}` : "WebGPU";
}

/** Storage buffer from a typed array (or a byte length). */
export function makeBuffer(dev, dataOrBytes, extraUsage = 0) {
  const isData = typeof dataOrBytes !== "number";
  const size = Math.max(16, Math.ceil((isData ? dataOrBytes.byteLength : dataOrBytes) / 4) * 4);
  const buf = dev.createBuffer({
    size,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | extraUsage,
  });
  if (isData) dev.queue.writeBuffer(buf, 0, dataOrBytes.buffer, dataOrBytes.byteOffset, dataOrBytes.byteLength);
  return buf;
}

/** Uniform buffer from a typed array (padded to 16 bytes). */
export function makeUniform(dev, data) {
  const size = Math.max(16, Math.ceil(data.byteLength / 16) * 16);
  const buf = dev.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  dev.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
  return buf;
}

/** Copy a GPU buffer back to the CPU as a typed array (Float32Array by default). */
export async function readBuffer(dev, buf, byteLength, Ctor = Float32Array) {
  const staging = dev.createBuffer({ size: byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const enc = dev.createCommandEncoder();
  enc.copyBufferToBuffer(buf, 0, staging, 0, byteLength);
  dev.queue.submit([enc.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const out = new Ctor(staging.getMappedRange().slice(0));
  staging.unmap();
  staging.destroy();
  return out;
}

const pipeCache = new WeakMap();
/** Compute pipeline (layout "auto") for a WGSL source; cached per device+source. */
export function makePipeline(dev, code, entryPoint = "main") {
  let m = pipeCache.get(dev);
  if (!m) pipeCache.set(dev, (m = new Map()));
  const key = entryPoint + "\n" + code;
  if (!m.has(key)) {
    const module = dev.createShaderModule({ code });
    m.set(key, dev.createComputePipeline({ layout: "auto", compute: { module, entryPoint } }));
  }
  return m.get(key);
}

/** Bind group for group(0); buffers are bound at @binding(0..n-1) in order. */
export function makeBindGroup(dev, pipeline, buffers) {
  return dev.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
  });
}

/** Encode and submit passes [{pipeline, bindGroup, groups:[x,y,z]}]; resolves when the GPU is done. */
export async function dispatch(dev, passes) {
  const enc = dev.createCommandEncoder();
  for (const p of passes) {
    const pass = enc.beginComputePass();
    pass.setPipeline(p.pipeline);
    pass.setBindGroup(0, p.bindGroup);
    pass.dispatchWorkgroups(...p.groups);
    pass.end();
  }
  dev.queue.submit([enc.finish()]);
  await dev.queue.onSubmittedWorkDone();
}

/**
 * One-shot convenience: run `code` over `inputs` (typed arrays, bound first, in order),
 * an optional `uniform` (bound next), and one Float32 output of `outLength` (bound last).
 * Returns the output Float32Array.
 */
export async function runCompute(dev, { code, inputs = [], uniform = null, outLength, groups }) {
  const bufs = inputs.map((a) => makeBuffer(dev, a));
  if (uniform) bufs.push(makeUniform(dev, uniform));
  const out = makeBuffer(dev, outLength * 4);
  bufs.push(out);
  const pipeline = makePipeline(dev, code);
  await dispatch(dev, [{ pipeline, bindGroup: makeBindGroup(dev, pipeline, bufs), groups }]);
  const res = await readBuffer(dev, out, outLength * 4);
  bufs.forEach((b) => b.destroy());
  return res;
}

// ---------------------------------------------------------------------------
// Shared widget utilities (theme, canvases, lazy init, badges, RNG)
// ---------------------------------------------------------------------------

/** Read the current theme palette from CSS custom properties. */
export function palette() {
  const s = getComputedStyle(document.documentElement);
  const v = (n, d) => (s.getPropertyValue(n).trim() || d);
  return {
    ink: v("--ink", "#17191c"), ink2: v("--ink-2", "#44474d"), ink3: v("--ink-3", "#74777d"),
    paper: v("--paper", "#f5f2ea"), paper2: v("--paper-2", "#ece7db"), card: v("--card", "#fffdf8"),
    accent: v("--accent", "#1f7a4d"), heat1: v("--heat-1", "#ff8a3d"), heat2: v("--heat-2", "#e2457a"),
    heat3: v("--heat-3", "#7b5cff"), rule: v("--rule", "#d9d3c4"),
    mono: v("--f-mono", "ui-monospace, monospace"),
  };
}

/** "#rrggbb" / "#rgb" / "rgb(r,g,b)" -> [r,g,b]. */
export function rgb(color) {
  const c = color.trim();
  if (c[0] === "#") {
    const h = c.length === 4 ? c.slice(1).split("").map((x) => x + x).join("") : c.slice(1, 7);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  const m = c.match(/[\d.]+/g);
  return m ? m.slice(0, 3).map(Number) : [128, 128, 128];
}

/** Call fn on OS colour-scheme change and on the page's `themechange` event. */
export function onTheme(fn) {
  const run = () => requestAnimationFrame(() => fn());
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", run);
  window.addEventListener("themechange", run);
}

/** Run fn once, the first time el comes near the viewport. */
export function onVisible(el, fn, rootMargin = "200px") {
  if (!("IntersectionObserver" in window)) { fn(); return; }
  const io = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) { io.disconnect(); fn(); }
  }, { rootMargin });
  io.observe(el);
}

export const reducedMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Make a canvas crisp at devicePixelRatio and keep it sized to its container width.
 * heightFor(cssWidth) -> cssHeight. draw(ctx, w, h) is called with ctx in CSS pixels.
 * Returns redraw().
 */
export function crispCanvas(canvas, heightFor, draw) {
  let w = 0, h = 0;
  const redraw = () => {
    const cw = Math.max(200, Math.round(canvas.parentElement?.clientWidth || 320));
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    w = cw; h = Math.round(heightFor(cw));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    canvas.style.imageRendering = "auto";
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    draw(ctx, w, h);
  };
  if ("ResizeObserver" in window && canvas.parentElement) {
    let last = 0;
    new ResizeObserver(() => {
      const cw = Math.round(canvas.parentElement.clientWidth);
      if (cw !== last) { last = cw; redraw(); }
    }).observe(canvas.parentElement);
  }
  return redraw;
}

/** A backend badge; call setBadge(span, onGpu) once the backend is known. */
export function makeBadge() {
  const s = document.createElement("span");
  s.className = "gpu-badge";
  s.textContent = "…";
  return s;
}
export function setBadge(span, on) {
  span.className = on ? "gpu-badge on" : "gpu-badge";
  span.textContent = on ? "WebGPU" : "JS fallback";
  span.title = on ? gpuLabel() : "WebGPU unavailable: computing in JavaScript";
}

/** Small seeded PRNG + Gaussian sampler. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.gauss = () => {
    let u = 0;
    while (u === 0) u = next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
  };
  return next;
}

/** Tiny DOM builder: h("div", {class:"x"}, ...children). */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}

/** A `.control` row: label | range | output. Returns {row, input, out}. */
export function slider(label, { min, max, step = 1, value }, fmt = (v) => v) {
  const input = h("input", { type: "range", min, max, step, value, "aria-label": label });
  const out = h("output", {}, fmt(+value));
  const row = h("label", { class: "control" }, h("span", {}, label), input, out);
  input.addEventListener("input", () => { out.textContent = fmt(+input.value); });
  return { row, input, out };
}

/** A `.chips` toggle group. Returns {el, get value()}; onChange(value). */
export function chips(options, value, onChange, label = "") {
  const el = h("div", { class: "chips", role: "group", "aria-label": label });
  let cur = value;
  const btns = options.map(([val, text]) => {
    const b = h("button", { type: "button", class: "chip", "aria-pressed": String(val === cur) }, text);
    b.addEventListener("click", () => {
      cur = val;
      btns.forEach((x, i) => x.setAttribute("aria-pressed", String(options[i][0] === cur)));
      onChange(cur);
    });
    el.append(b);
    return b;
  });
  return { el, get value() { return cur; } };
}

/** `.readout` tile; returns {el, set(big, caption?)}. */
export function readout(caption) {
  const b = h("b", {}, "–"), s = h("span", {}, caption);
  return { el: h("div", { class: "readout" }, b, s), set(v, c) { b.textContent = v; if (c != null) s.textContent = c; } };
}

export const fmtInt = (n) => Math.round(n).toLocaleString("en-US");
export const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
