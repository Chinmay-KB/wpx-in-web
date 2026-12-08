"""Run the page in headless Edge and drive it over the DevTools protocol.

Usage as a script:
  python cdp_run.py URL --seconds 600 --out DIR [--shots 30] [--headed]
Captures console messages to DIR/console.log and a screenshot of the page every --shots seconds.

As a module:
  from cdp_run import Browser
  b = Browser(url); b.ev("1+1"); b.screenshot("x.png"); b.mouse("mousePressed", x, y); b.close()
Needs: pip install websocket-client
"""
import argparse
import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

import websocket

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"


class Browser:
    def __init__(self, url, port=9341, headed=False, console_path=None, size=(1280, 1000)):
        # Throwaway profile (set WPX_PROFILE_DIR to keep them off a small system drive); removed on close().
        self.profile = tempfile.mkdtemp(prefix="wpx-edge-", dir=os.environ.get("WPX_PROFILE_DIR") or None)
        cmd = [EDGE, f"--remote-debugging-port={port}", f"--user-data-dir={self.profile}", "--no-first-run",
               "--no-default-browser-check", f"--window-size={size[0]},{size[1]}",
               "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
               "--disable-backgrounding-occluded-windows", "about:blank"]
        if not headed:
            cmd.insert(1, "--headless=new")
        self.proc = subprocess.Popen(cmd)
        for _ in range(60):
            try:
                tabs = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
                page = next(t for t in tabs if t.get("type") == "page")
                break
            except Exception:
                time.sleep(0.5)
        self.ws = websocket.create_connection(page["webSocketDebuggerUrl"], timeout=300, suppress_origin=True)
        self._id = 0
        self._lock = threading.Lock()
        self._results = {}
        self._console = open(console_path, "a", encoding="utf-8") if console_path else None
        self._reader = threading.Thread(target=self._read, daemon=True)
        self._reader.start()
        self.call("Page.enable")
        self.call("Runtime.enable")
        self.call("Page.navigate", url=url)

    def _read(self):
        while True:
            try:
                r = json.loads(self.ws.recv())
            except Exception:
                return
            if "id" in r:
                self._results[r["id"]] = r
            elif r.get("method") == "Runtime.consoleAPICalled" and self._console:
                args = " ".join(str(a.get("value", a.get("description", ""))) for a in r["params"]["args"])
                self._console.write(f"[{r['params']['type']}] {args}\n")
                self._console.flush()
            elif r.get("method") == "Runtime.exceptionThrown" and self._console:
                self._console.write("[exception] " + json.dumps(r["params"]["exceptionDetails"])[:2000] + "\n")
                self._console.flush()

    def call(self, method, **params):
        with self._lock:
            self._id += 1
            i = self._id
            self.ws.send(json.dumps({"id": i, "method": method, "params": params}))
        t0 = time.time()
        while i not in self._results:
            if time.time() - t0 > 300:
                raise TimeoutError(method)
            time.sleep(0.002)
        r = self._results.pop(i)
        if "error" in r:
            raise RuntimeError(f"{method}: {r['error']}")
        return r.get("result", {})

    def ev(self, expr):
        r = self.call("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
        if "exceptionDetails" in r:
            raise RuntimeError(json.dumps(r["exceptionDetails"])[:1000])
        return r["result"].get("value")

    def screenshot(self, path):
        data = self.call("Page.captureScreenshot", format="png")["data"]
        with open(path, "wb") as f:
            f.write(base64.b64decode(data))

    def mouse(self, kind, x, y, buttons=0):
        p = dict(type=kind, x=x, y=y)
        if kind in ("mousePressed", "mouseReleased"):
            p.update(button="left", clickCount=1)
        if buttons:
            p.update(button="left", buttons=buttons)
        self.call("Input.dispatchMouseEvent", **p)

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass
        self.proc.terminate()
        try:
            self.proc.wait(timeout=15)
        except Exception:
            pass
        shutil.rmtree(self.profile, ignore_errors=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("url")
    ap.add_argument("--seconds", type=float, default=600)
    ap.add_argument("--shots", type=float, default=30)
    ap.add_argument("--out", default=".")
    ap.add_argument("--headed", action="store_true")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    b = Browser(a.url, headed=a.headed, console_path=os.path.join(a.out, "console.log"))
    t0 = time.time()
    try:
        while time.time() - t0 < a.seconds:
            time.sleep(a.shots)
            b.screenshot(os.path.join(a.out, f"s{int(time.time() - t0):05d}.png"))
    finally:
        b.close()
