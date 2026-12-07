"""Dev-only static server that also accepts baked Mirage results.

Run from the repo root:  python3 tools/bake_server.py  (serves on :8123)
Then open http://localhost:8123/tools/bake.html — it runs the real model in the
browser on every example and POSTs each result here, written to examples/results/<id>.json.
"""
import http.server
import json
import os
import re
import socketserver

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "examples", "results")
os.makedirs(OUT, exist_ok=True)


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_POST(self):
        m = re.fullmatch(r"/save/([a-z0-9-]+(?:--lang)?)", self.path)
        if not m:
            self.send_error(404)
            return
        n = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(n)
        data = json.loads(body)  # validate
        with open(os.path.join(OUT, m.group(1) + ".json"), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        self.send_response(204)
        self.end_headers()


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8123))
    print(f"serving {ROOT} on http://localhost:{port}", flush=True)
    Server(("127.0.0.1", port), Handler).serve_forever()
