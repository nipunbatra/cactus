# Mirage, in your browser

An interactive narrative, gallery and playground for **[Mirage](https://cactuscompute.com/blog/mirage)**, the 51.3M-parameter, 21.6 MB vision model by Cactus Compute. It describes scenes, detects and segments objects, reads text (OCR), returns relations and fills constrained decision forms. Here it runs **live in the browser**.

- **Real model, on device.** The page loads Cactus's unmodified WebAssembly engine (`cactus.js` + `cactus.wasm`, SHA-256 pinned) and `mirage.cact` from pinned Hugging Face revisions. It runs them in a Web Worker and caches them with the Cache Storage API. Images never leave the device.
- **32 applications.** Energy and buildings (meters, BEE star labels, empty lit offices, AC with an open window, NILM appliance inventory, dusty solar panels, EV bays), air and environment (brick kilns, PM2.5 monitors, sensor nodes, stubble burning, waste sorting, camera traps), mobility, document and sign reading in four languages, robotics and accessibility. Each one comes with a decision form.
- **Eight skill demos:** describe, detect, segment, read, count, decide, relate, multilingual.
- **WebGPU explainers** of the architecture: HConvGLU (Walsh–Hadamard plus banded mixing), 2-bit codebook quantization, prototype masks, class-free detection heads, and CTC decoding over overlapping windows.
- **Speed benchmark** of your device against the published Galaxy S26 numbers.
- **"Ask the record"**: a 0-parameter rule-based reader that shows what Mirage's JSON can answer, next to Cactus's Qwen3-0.6B VQA results.
- **Ask:** Qwen3-0.6B runs in the browser on WebGPU with Transformers.js and answers questions from Mirage's record (96 pre-computed answers, or ask live).
- **Act:** Mirage gates and fills requests for Needle, Cactus's 35 MB tool-calling model, in 19 see-and-do pipelines, with confidence withholding and a grounding check.
- **Playground:** upload, paste, drag or webcam (live loop), every `cactus_describe` option, a form builder, and the equivalent Python code.
- **Honest limits** observed on the examples.

This is an **unofficial** explainer. It is not affiliated with or endorsed by Cactus Compute. Mirage and the Cactus engine are Apache-2.0. All example images are AI-generated.

## Run locally

```bash
python3 tools/bake_server.py   # static server on http://localhost:8123
```

Plain `python3 -m http.server` works as well. A server is needed because the page uses ES modules and a Web Worker.

## Re-computing the example results

`examples/results/*.json` holds real model output, pre-computed in a browser so the page renders instantly. To regenerate it, start `tools/bake_server.py` and open <http://localhost:8123/tools/bake.html>. Keep the tab in the foreground, because Chrome throttles background tabs. Add `?only=id1,id2` to re-bake a subset. Add an example by putting `examples/<id>.jpg` (≤1024 px), a 360 px `examples/thumb/<id>.jpg` and an entry in `js/examples.js`.

## Layout

| Path | What |
|---|---|
| `index.html`, `css/site.css` | The narrative page |
| `js/mirage.worker.js`, `js/mirage-client.js` | Engine and weights loading, caching, `cactus_describe` |
| `js/overlay.js`, `js/views.js`, `js/explorer.js` | Drawing results and the tabbed result figure |
| `js/app.js`, `js/playground.js`, `js/reader.js` | Page sections, playground, rule-based Q&A |
| `js/gpu.js`, `js/widgets/*.js` | WebGPU explainers, each with a JS fallback |
| `examples/` | Images, thumbnails, baked results |
| `tools/` | Bake server and page, debugging probe |

Deployment: pushing to `master` publishes the site with `.github/workflows/pages.yml`. Set *Settings → Pages → Source* to **GitHub Actions**.
