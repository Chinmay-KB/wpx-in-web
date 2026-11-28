"""Upload the site, disk chunks and VM snapshot to the wpx-in-web Worker (-> R2).

Usage: python upload.py BASE_URL TOKEN_FILE DISK_RAW STATE_BIN SITE_DIR
Skips all-zero disk chunks (the Worker serves zeros for missing chunks).
"""
import concurrent.futures as cf
import json
import os
import sys
import urllib.request

CHUNK = 262144
PART = 64 * 1024 * 1024


def put(base, token, key, data, tries=5):
    for n in range(tries):
        try:
            req = urllib.request.Request(f"{base}/_u/{key}", data=data, method="PUT",
                                         headers={"x-upload-token": token, "Content-Type": "application/octet-stream",
                                                  # Cloudflare blocks Python's default UA (error 1010)
                                                  "User-Agent": "wpx-upload/1.0"})
            with urllib.request.urlopen(req, timeout=120) as r:
                r.read()
            return
        except Exception as e:  # noqa: BLE001
            if n == tries - 1:
                raise RuntimeError(f"{key}: {e}")


def main():
    base, tokfile, disk, state, site = sys.argv[1:6]
    token = open(tokfile).read().strip()
    pool = cf.ThreadPoolExecutor(max_workers=16)

    # 1. site files
    site_files = {"index.html": "index.html", "libv86.js": "libv86.js", "v86.wasm": "v86.wasm",
                  "seabios.bin": "seabios.bin", "vgabios.bin": "vgabios.bin"}
    for name in site_files:
        p = os.path.join(site, name)
        put(base, token, "site/" + name, open(p, "rb").read())
        print("site", name, flush=True)

    # 2. snapshot in parts + manifest
    parts = []
    size = os.path.getsize(state)
    with open(state, "rb") as f:
        i = 0
        while True:
            b = f.read(PART)
            if not b:
                break
            key = f"state/part-{i:03d}"
            put(base, token, key, b)
            parts.append(key)
            print("state", key, flush=True)
            i += 1
    put(base, token, "state/manifest.json", json.dumps({"size": size, "parts": parts}).encode())

    # 3. disk chunks (non-zero only)
    futs, total, sent = [], 0, 0
    zero = bytes(CHUNK)
    with open(disk, "rb") as f:
        off = 0
        while True:
            b = f.read(CHUNK)
            if not b:
                break
            total += 1
            if len(b) < CHUNK:
                b = b + bytes(CHUNK - len(b))
            if b != zero:
                futs.append(pool.submit(put, base, token, f"disk/disk-{off}-{off + CHUNK}.img", b))
            off += CHUNK
            # bound memory: wait when too many are queued
            if len(futs) - sent > 64:
                futs[sent].result()
                sent += 1
                if sent % 500 == 0:
                    print("disk chunks uploaded", sent, flush=True)
    for fu in futs[sent:]:
        fu.result()
    print("done: scanned", total, "chunks, uploaded", len(futs), flush=True)


if __name__ == "__main__":
    main()
