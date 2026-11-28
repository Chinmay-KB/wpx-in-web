"""Measure emulator speed while dragging the Start screen, via the DevTools protocol.

Usage: python cdp_perf.py PORT   (Edge running with --remote-debugging-port=PORT on the live page)
Reports instructions/second and screen updates/second while idle and while dragging.
"""
import json
import sys
import time
import urllib.request

import websocket

port = int(sys.argv[1])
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


def ev(expr):
    return call("Runtime.evaluate", expression=expr, returnByValue=True)["result"].get("value")


# Count how many times the guest repaints its canvas (frames the user could see).
ev("""window.__frames = 0;
(() => { const c = document.querySelector('#screen_container canvas');
  const ctx = c.getContext('2d'); const orig = ctx.putImageData.bind(ctx);
  ctx.putImageData = function () { window.__frames++; return orig.apply(null, arguments); }; })();""")
ev("window.__ins = () => window.emulator.get_instruction_counter();")


def sample(seconds, label, action=None):
    f0, i0, t0 = ev("window.__frames"), ev("window.__ins()"), time.time()
    if action:
        action(seconds)
    else:
        time.sleep(seconds)
    f1, i1, t1 = ev("window.__frames"), ev("window.__ins()"), time.time()
    dt = t1 - t0
    print(f"{label}: {(i1 - i0) / dt / 1e6:.1f} M ins/s, {(f1 - f0) / dt:.1f} screen updates/s", flush=True)


def drag(seconds):
    # scroll the Start screen by dragging up and down inside the phone
    end = time.time() + seconds
    x = 700
    call("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=600)
    call("Input.dispatchMouseEvent", type="mousePressed", x=x, y=600, button="left", clickCount=1)
    y, d = 600, -8
    while time.time() < end:
        y += d
        if y < 300 or y > 650:
            d = -d
        call("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y, button="left", buttons=1)
        time.sleep(0.016)
    call("Input.dispatchMouseEvent", type="mouseReleased", x=x, y=y, button="left", clickCount=1)


sample(10, "idle      ")
sample(15, "dragging  ", drag)
sample(10, "idle again")
