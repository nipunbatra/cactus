// Draws a Mirage result (0–1000 coordinates) over an image on a <canvas>.
// Layers: boxes, masks, text, relations, labels, focus (linked decision box).

const PALETTE = ["#ff8a3d", "#4cc98a", "#7b9bff", "#ff5c8a", "#ffd23f", "#3fd0d4", "#c58bff", "#a0e05a", "#ff9f80", "#5fb3ff", "#f472b6", "#facc15"];
export const colorFor = (id) => PALETTE[(Math.abs(id | 0) - 1 + PALETTE.length * 10) % PALETTE.length];

export const ALL_LAYERS = { boxes: true, masks: true, labels: true, text: true, relations: false, focus: true };

/** Normalise the various mask encodings to a list of flat polygons [x0,y0,x1,y1,...] in 0–1000 space. */
export function maskPolygons(mask) {
  if (!mask) return [];
  if (Array.isArray(mask)) {
    if (mask.length && typeof mask[0] === "number") return [mask];
    return mask.filter((p) => Array.isArray(p) && p.length >= 6);
  }
  return [];
}

export class Overlay {
  /**
   * @param {HTMLElement} stage element with position:relative that contains the image/video
   * @param {HTMLImageElement|HTMLVideoElement} media
   */
  constructor(stage, media, opts = {}) {
    this.stage = stage;
    this.media = media;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "ov";
    stage.appendChild(this.canvas);
    this.tip = document.createElement("div");
    this.tip.className = "tip";
    stage.appendChild(this.tip);
    this.result = null;
    this.layers = { ...ALL_LAYERS, ...(opts.layers || {}) };
    this.highlight = null; // { kind: 'object'|'text', index }
    this.focusBox = null; // [x0,y0,x1,y1]
    this.filter = null; // (obj) => bool
    this.progress = 1;
    this.onHover = opts.onHover || null;
    this.interactive = opts.interactive !== false;
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(stage);
    if (this.interactive) {
      stage.addEventListener("pointermove", (e) => this.#hover(e));
      stage.addEventListener("pointerleave", () => { this.tip.classList.remove("show"); this.setHighlight(null); this.onHover?.(null); });
    }
  }

  destroy() { this.ro.disconnect(); this.canvas.remove(); this.tip.remove(); }

  set(result, { animate = false } = {}) {
    this.result = result;
    if (animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const t0 = performance.now();
      const step = (t) => {
        this.progress = Math.min(1, (t - t0) / 900);
        this.draw();
        if (this.progress < 1) requestAnimationFrame(step);
      };
      this.progress = 0;
      requestAnimationFrame(step);
    } else { this.progress = 1; this.draw(); }
  }

  setLayers(l) { Object.assign(this.layers, l); this.draw(); }
  setHighlight(h) { this.highlight = h; this.draw(); }
  setFocus(box) { this.focusBox = box; this.draw(); }

  /** Rectangle (CSS px, relative to stage) that the media occupies with object-fit: contain. */
  contentRect() {
    const W = this.stage.clientWidth, H = this.stage.clientHeight;
    const mw = this.media.naturalWidth || this.media.videoWidth || W;
    const mh = this.media.naturalHeight || this.media.videoHeight || H;
    const el = this.media.getBoundingClientRect(), st = this.stage.getBoundingClientRect();
    const bw = el.width || W, bh = el.height || H;
    const s = Math.min(bw / mw, bh / mh);
    const w = mw * s, h = mh * s;
    return { x: el.left - st.left + (bw - w) / 2, y: el.top - st.top + (bh - h) / 2, w, h };
  }

  draw() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = this.stage.clientWidth, H = this.stage.clientHeight;
    if (!W || !H) return;
    if (this.canvas.width !== Math.round(W * dpr) || this.canvas.height !== Math.round(H * dpr)) {
      this.canvas.width = Math.round(W * dpr);
      this.canvas.height = Math.round(H * dpr);
    }
    const ctx = this.canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const r = this.result;
    if (!r) return;
    const R = this.contentRect();
    const X = (v) => R.x + (v / 1000) * R.w, Y = (v) => R.y + (v / 1000) * R.h;
    const p = this.progress;
    const objs = (r.objects || []).filter((o) => !this.filter || this.filter(o));
    const hl = this.highlight;
    const dimOthers = hl != null;

    // masks
    if (this.layers.masks) {
      objs.forEach((o, i) => {
        const polys = maskPolygons(o.mask);
        if (!polys.length) return;
        const on = hl && hl.kind === "object" && (hl.index === i || hl.id === o.id);
        ctx.globalAlpha = (dimOthers && !on ? 0.12 : on ? 0.55 : 0.32) * Math.min(1, p * 2 - (i / objs.length) * 0.6);
        ctx.fillStyle = colorFor(o.id);
        ctx.beginPath();
        for (const poly of polys) {
          ctx.moveTo(X(poly[0]), Y(poly[1]));
          for (let k = 2; k < poly.length; k += 2) ctx.lineTo(X(poly[k]), Y(poly[k + 1]));
          ctx.closePath();
        }
        ctx.fill("evenodd");
        ctx.globalAlpha = Math.max(0, ctx.globalAlpha + 0.3);
        ctx.strokeStyle = colorFor(o.id);
        ctx.lineWidth = 1.2;
        ctx.stroke();
      });
      ctx.globalAlpha = 1;
    }

    // boxes
    if (this.layers.boxes) {
      objs.forEach((o, i) => {
        if (!o.bbox) return;
        const on = hl && hl.kind === "object" && (hl.index === i || hl.id === o.id);
        const t = Math.max(0, Math.min(1, p * 1.6 - (i / Math.max(1, objs.length)) * 0.6));
        if (t <= 0) return;
        const [x0, y0, x1, y1] = o.bbox;
        ctx.globalAlpha = dimOthers && !on ? 0.25 : 1;
        ctx.strokeStyle = colorFor(o.id);
        ctx.lineWidth = on ? 3 : 2;
        const w = (X(x1) - X(x0)) * t, h = (Y(y1) - Y(y0)) * t;
        ctx.strokeRect(X(x0), Y(y0), w, h);
      });
      ctx.globalAlpha = 1;
    }

    // relations: arrows between box centres
    if (this.layers.relations && r.relations?.length) {
      const byId = new Map();
      for (const o of objs) if (o.bbox && !byId.has(o.id)) byId.set(o.id, o);
      ctx.lineWidth = 2;
      for (const rel of r.relations) {
        const a = byId.get(rel.subject), b = byId.get(rel.object);
        if (!a || !b) continue;
        const ax = X((a.bbox[0] + a.bbox[2]) / 2), ay = Y((a.bbox[1] + a.bbox[3]) / 2);
        const bx = X((b.bbox[0] + b.bbox[2]) / 2), by = Y((b.bbox[1] + b.bbox[3]) / 2);
        const mx = (ax + bx) / 2, my = (ay + by) / 2 - 24;
        ctx.strokeStyle = "rgba(255,255,255,.95)";
        ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo(mx, my, bx, by); ctx.stroke();
        ctx.setLineDash([]);
        const ang = Math.atan2(by - my, bx - mx);
        ctx.fillStyle = "#fff";
        ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx - 9 * Math.cos(ang - 0.4), by - 9 * Math.sin(ang - 0.4)); ctx.lineTo(bx - 9 * Math.cos(ang + 0.4), by - 9 * Math.sin(ang + 0.4)); ctx.fill();
        pill(ctx, rel.predicate, (ax + 2 * mx + bx) / 4, (ay + 2 * my + by) / 4, "#111", "#fff", 11);
      }
    }

    // text regions
    if (this.layers.text && r.text?.length) {
      r.text.forEach((t, i) => {
        if (!t.bbox) return;
        const on = hl && hl.kind === "text" && hl.index === i;
        const [x0, y0, x1, y1] = t.bbox;
        ctx.globalAlpha = (dimOthers && !on ? 0.3 : 1) * p;
        ctx.strokeStyle = "#ffe14d";
        ctx.lineWidth = on ? 2.5 : 1.5;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(X(x0), Y(y0), X(x1) - X(x0), Y(y1) - Y(y0));
        ctx.setLineDash([]);
        if (this.layers.labels && (on || r.text.length <= 14)) pill(ctx, t.string, X(x0), Y(y1) + 2, "#ffe14d", "#111", 11, "top");
      });
      ctx.globalAlpha = 1;
    }

    // labels for objects
    if (this.layers.labels && this.layers.boxes && p > 0.6) {
      const seen = new Set();
      const many = objs.length > 18;
      objs.forEach((o, i) => {
        if (!o.bbox) return;
        const on = hl && hl.kind === "object" && (hl.index === i || hl.id === o.id);
        if (many && !on && seen.has(o.name)) return;
        seen.add(o.name);
        if (dimOthers && !on) return;
        pill(ctx, o.name, X(o.bbox[0]), Y(o.bbox[1]) - 2, colorFor(o.id), "#111", 11.5, "bottom");
      });
    }

    // focus (decision-linked) box
    if (this.layers.focus && this.focusBox) {
      const [x0, y0, x1, y1] = this.focusBox;
      ctx.fillStyle = "rgba(0,0,0,.45)";
      ctx.beginPath();
      ctx.rect(R.x, R.y, R.w, R.h);
      ctx.rect(X(x1), Y(y0), X(x0) - X(x1), Y(y1) - Y(y0));
      ctx.fill("evenodd");
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 3;
      ctx.strokeRect(X(x0), Y(y0), X(x1) - X(x0), Y(y1) - Y(y0));
    }
  }

  #hover(e) {
    const r = this.result;
    if (!r) return;
    const st = this.stage.getBoundingClientRect();
    const px = e.clientX - st.left, py = e.clientY - st.top;
    const R = this.contentRect();
    const u = ((px - R.x) / R.w) * 1000, v = ((py - R.y) / R.h) * 1000;
    let best = null, bestArea = Infinity;
    if (this.layers.text) (r.text || []).forEach((t, i) => {
      const b = t.bbox; if (!b) return;
      if (u >= b[0] && u <= b[2] && v >= b[1] && v <= b[3]) {
        const a = (b[2] - b[0]) * (b[3] - b[1]);
        if (a < bestArea) { bestArea = a; best = { kind: "text", index: i, label: `“${t.string}”`, score: t.score }; }
      }
    });
    if (this.layers.boxes || this.layers.masks) (r.objects || []).forEach((o, i) => {
      if (this.filter && !this.filter(o)) return;
      const b = o.bbox; if (!b) return;
      if (u >= b[0] && u <= b[2] && v >= b[1] && v <= b[3]) {
        const a = (b[2] - b[0]) * (b[3] - b[1]) * 1.0001;
        if (a < bestArea) {
          bestArea = a;
          const attrs = o.description ? Object.values(o.description).filter((x) => typeof x === "string").join(" · ") : "";
          best = { kind: "object", index: i, id: o.id, label: `${o.name}${attrs ? " — " + attrs : ""}`, score: o.score };
        }
      }
    });
    if (best) {
      this.tip.textContent = `${best.label}${best.score != null ? `  ${best.score.toFixed(2)}` : ""}`;
      this.tip.style.left = `${px}px`;
      this.tip.style.top = `${py}px`;
      this.tip.classList.add("show");
    } else this.tip.classList.remove("show");
    const key = best ? `${best.kind}${best.index}` : null;
    if (key !== this._lastKey) {
      this._lastKey = key;
      this.setHighlight(best);
      this.onHover?.(best);
    }
  }
}

function pill(ctx, text, x, y, bg, fg, size = 11, anchor = "bottom") {
  if (!text) return;
  text = String(text);
  if (text.length > 42) text = text.slice(0, 40) + "…";
  ctx.font = `600 ${size}px Inter, system-ui, sans-serif`;
  const w = ctx.measureText(text).width + 10, h = size + 7;
  const maxX = ctx.canvas.width / (window.devicePixelRatio > 1 ? Math.min(2, window.devicePixelRatio) : 1) - w - 2;
  x = Math.max(2, Math.min(x, maxX));
  let top = anchor === "bottom" ? y - h : anchor === "top" ? y : y - h / 2;
  if (top < 2) top = 2;
  ctx.fillStyle = bg;
  roundRect(ctx, x, top, w, h, 4);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 5, top + h / 2 + 0.5);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
