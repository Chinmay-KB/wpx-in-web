"""Load a URL in headless Edge/Chrome via the DevTools protocol and capture screenshots over time.

Usage: python cdp_check.py PORT OUT_DIR SECONDS_CSV [WIDTH HEIGHT]
Edge must already be running with --remote-debugging-port=PORT and a page open.
Needs: pip install websocket-client (pass its location via PYTHONPATH).
"""
import base64
import json
import os
import sys
import time
import urllib.request

import websocket

port, out, times = int(sys.argv[1]), sys.argv[2], [int(x) for x in sys.argv[3].split(",")]
os.makedirs(out, exist_ok=True)
tabs = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
page = next(t for t in tabs if t.get("type") == "page")
ws = websocket.create_connection(page["webSocketDebuggerUrl"], timeout=60, suppress_origin=True)
_id = 0


def call(method, **params):
    global _id
    _id += 1
    ws.send(json.dumps({"id": _id, "method": method, "params": params}))
    while True:
        r = json.loads(ws.recv())
        if r.get("id") == _id:
            return r.get("result", r)


w = int(sys.argv[4]) if len(sys.argv) > 4 else 1400
h = int(sys.argv[5]) if len(sys.argv) > 5 else 900
call("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=1, mobile=False)
t0 = time.time()
for t in times:
    time.sleep(max(0, t - (time.time() - t0)))
    shot = call("Page.captureScreenshot", format="png")
    with open(os.path.join(out, f"live_{t:04d}.png"), "wb") as f:
        f.write(base64.b64decode(shot["data"]))
    info = call("Runtime.evaluate", expression=(
        "JSON.stringify({bar: document.getElementById('bar').style.width,"
        " loadingDone: document.getElementById('loading').classList.contains('done'),"
        " running: window.emulator ? window.emulator.is_running() : null,"
        " ins: window.emulator ? window.emulator.get_instruction_counter() : null})"))
    print(t, info.get("result", {}).get("value"), flush=True)
ws.close()
