"""Upload the static site files to the wpx Worker (-> R2 site/). Used by CI.

Env: WPX_BASE (default https://wpx.chinmaykabi.com), UPLOAD_TOKEN.
Usage: python deploy_site.py
"""
import os
import sys
import urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web")
BUILD = os.path.join(ROOT, "vendor", "v86")   # patched v86 (Hyper-V hooks), see v86-patches/
FILES = {
    "index.html": os.path.join(ROOT, "index.html"),
    "hyperv.js": os.path.join(ROOT, "hyperv.js"),
    "libv86.js": os.path.join(BUILD, "libv86.js"),
    "v86.wasm": os.path.join(BUILD, "v86.wasm"),
    "seabios.bin": os.path.join(ROOT, "seabios.bin"),
    "vgabios.bin": os.path.join(ROOT, "vgabios.bin"),
}

base = os.environ.get("WPX_BASE", "https://wpx.chinmaykabi.com").rstrip("/")
token = os.environ.get("UPLOAD_TOKEN", "").strip()
if not token:
    sys.exit("UPLOAD_TOKEN is not set")

for name, path in FILES.items():
    data = open(path, "rb").read()
    req = urllib.request.Request(f"{base}/_u/site/{name}", data=data, method="PUT",
                                 headers={"x-upload-token": token,
                                          "Content-Type": "application/octet-stream",
                                          "User-Agent": "wpx-ci/1.0"})  # default Python UA is blocked (1010)
    with urllib.request.urlopen(req, timeout=120) as r:
        r.read()
    print("uploaded", name, len(data))
