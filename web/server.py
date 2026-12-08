"""Tiny dev server for wpx-in-web.

- Serves static files from this directory.
- Serves the (huge) disk image at /disk.raw with HTTP Range support.
- POST /shot?name=x.png  saves a PNG data URL (for headless progress checks).
- POST /log              appends text to the log file.

Env: WPX_DISK (path to raw disk image), WPX_OUT (output dir for shots/logs), PORT.
     WPX_UPSTREAM (e.g. https://wpx.chinmaykabi.com): without WPX_DISK, fetch /disk/* and /state/* from the
       live site and cache them under WPX_CACHE (default OUT/cache). WPX_STATE_DIR: serve /state/* from here first.
     WPX_V86_BUILD: directory with libv86.js, libv86-debug.js and v86.wasm (default: the npm package build).
"""
import urllib.request
import base64
import os
import re
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
DISK = os.environ.get("WPX_DISK", "")
OUT = os.environ.get("WPX_OUT", os.path.join(HERE, "out"))
PORT = int(os.environ.get("PORT", "8000"))
os.makedirs(OUT, exist_ok=True)
# Default: the patched v86 build vendored in web/vendor/v86 (Hyper-V hooks; see v86-patches/).
V86_BUILD = os.environ.get("WPX_V86_BUILD") or os.path.join(HERE, "vendor", "v86")
ALIASES = {  # the deployed site serves these at the root
    "/libv86.js": os.path.join(V86_BUILD, "libv86.js"),
    "/libv86-debug.js": os.path.join(V86_BUILD, "libv86-debug.js"),
    "/v86.wasm": os.path.join(V86_BUILD, "v86.wasm"),
}
UPSTREAM = os.environ.get("WPX_UPSTREAM", "").rstrip("/")
CACHE = os.environ.get("WPX_CACHE") or os.path.join(OUT, "cache")
STATE_DIR = os.environ.get("WPX_STATE_DIR", "")


def upstream_get(path):
    """Fetch a /disk/ or /state/ file from the live site once, then serve it from the local cache."""
    local = os.path.join(CACHE, path.lstrip("/").replace("/", os.sep))
    if not os.path.exists(local):
        req = urllib.request.Request(UPSTREAM + path, headers={"User-Agent": "wpx-dev-server/1.0"})
        with urllib.request.urlopen(req, timeout=120) as r:
            data = r.read()
        os.makedirs(os.path.dirname(local), exist_ok=True)
        with open(local + ".tmp", "wb") as f:
            f.write(data)
        os.replace(local + ".tmp", local)
    with open(local, "rb") as f:
        return f.read()


class H(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=HERE, **k)

    def log_message(self, fmt, *args):
        pass  # keep the console quiet; the disk is read in many small ranges

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        super().end_headers()

    def _disk(self, head, path=None):
        path = path or DISK
        size = os.path.getsize(path)
        rng = self.headers.get("Range")
        start, end = 0, size - 1
        code = 200
        if rng:
            m = re.match(r"bytes=(\d*)-(\d*)", rng)
            if m:
                if m.group(1):
                    start = int(m.group(1))
                    end = int(m.group(2)) if m.group(2) else size - 1
                else:  # suffix range
                    start = max(0, size - int(m.group(2)))
                end = min(end, size - 1)
                code = 206
        n = end - start + 1
        self.send_response(code)
        ctype = {"wasm": "application/wasm", "js": "text/javascript"}.get(path.rsplit(".", 1)[-1], "application/octet-stream")
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(n))
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if head:
            return
        try:
            with open(path, "rb") as f:
                f.seek(start)
                left = n
                while left > 0:
                    chunk = f.read(min(1 << 20, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        p = self.path.split("?")[0]
        if p == "/disk.raw":
            return self._disk(False)
        if p == "/state.bin":
            return self._disk(False, os.path.join(OUT, "state.bin"))
        if p in ALIASES:
            return self._disk(False, ALIASES[p])
        if STATE_DIR and p.startswith("/state/") and os.path.exists(os.path.join(STATE_DIR, p[7:])):
            return self._disk(False, os.path.join(STATE_DIR, p[7:]))
        if UPSTREAM and not DISK and (p.startswith("/disk/") or p.startswith("/state/")):
            try:
                data = upstream_get(p)
            except Exception as e:
                self.send_error(502, str(e))
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json" if p.endswith(".json") else "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        m = re.match(r"^/disk/disk-(\d+)-(\d+)\.img$", p)
        if m:  # same URLs the Cloudflare Worker serves; slice the raw image
            a, b = int(m.group(1)), int(m.group(2))
            with open(DISK, "rb") as f:
                f.seek(a)
                data = f.read(b - a)
            data += b"\0" * ((b - a) - len(data))
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        return super().do_GET()

    def do_HEAD(self):
        if self.path.split("?")[0] == "/disk.raw":
            return self._disk(True)
        return super().do_HEAD()

    def do_POST(self):
        n = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(n)
        path, _, qs = self.path.partition("?")
        if path == "/shot":
            name = re.sub(r"[^A-Za-z0-9_.-]", "_", qs.replace("name=", "") or "shot.png")
            data = body.split(b",", 1)[-1]
            with open(os.path.join(OUT, name), "wb") as f:
                f.write(base64.b64decode(data))
        elif path == "/state":
            with open(os.path.join(OUT, "state.bin"), "wb") as f:
                f.write(body)
        elif path == "/hvstate":
            with open(os.path.join(OUT, "hv.json"), "wb") as f:
                f.write(body)
        elif path == "/log":
            with open(os.path.join(OUT, "page.log"), "ab") as f:
                f.write(body + b"\n")
        self.send_response(204)
        self.end_headers()


if __name__ == "__main__":
    if (not DISK or not os.path.exists(DISK)) and not UPSTREAM:
        print("warning: WPX_DISK not set or missing; /disk.raw will fail", file=sys.stderr)
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
