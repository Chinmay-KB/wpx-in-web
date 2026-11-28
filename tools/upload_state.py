"""Compress the VM snapshot into gzip parts and upload them (plus a manifest) via the Worker.

Usage: python upload_state.py BASE_URL TOKEN_FILE STATE_BIN
The page downloads the parts in parallel and inflates them with DecompressionStream.
"""
import json
import sys
import urllib.request
import zlib

PART = 64 * 1024 * 1024


def put(base, token, key, data):
    req = urllib.request.Request(f"{base}/_u/{key}", data=data, method="PUT",
                                 headers={"x-upload-token": token, "Content-Type": "application/octet-stream",
                                          "User-Agent": "wpx-upload/1.0"})
    with urllib.request.urlopen(req, timeout=300) as r:
        r.read()


def main():
    base, tokfile, state = sys.argv[1:4]
    token = open(tokfile).read().strip()
    parts, total, ctotal = [], 0, 0
    with open(state, "rb") as f:
        i = 0
        while True:
            raw = f.read(PART)
            if not raw:
                break
            co = zlib.compressobj(6, zlib.DEFLATED, 31)  # wbits 31 = gzip container
            gz = co.compress(raw) + co.flush()
            key = f"state/part-{i:03d}.gz"
            put(base, token, key, gz)
            parts.append({"key": key, "size": len(raw), "csize": len(gz)})
            total += len(raw)
            ctotal += len(gz)
            print(key, len(raw), "->", len(gz), flush=True)
            i += 1
    manifest = {"size": total, "csize": ctotal, "partSize": PART, "parts": parts}
    put(base, token, "state/manifest.json", json.dumps(manifest).encode())
    print("manifest uploaded; total", total, "->", ctotal)


if __name__ == "__main__":
    main()
