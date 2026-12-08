"""Profile the live page while dragging the Start screen, via the DevTools protocol.

Usage: python cdp_profile.py [--url URL] [--headed] [--hz 60] [--seconds 15] [--out DIR]

Launches Edge with a throwaway profile, waits for the first guest frame, then for each phase reports:
  - guest instructions/s and screen updates/s (putImageData calls),
  - emulator duty cycle: share of wall time spent inside v86's main_loop,
  - PS/2 mouse packets sent and the queue length,
and during the drag phase records a host CPU profile (DevTools Profiler) and samples the guest
instruction pointer after every emulator time slice. Raw data goes to --out.
Needs: pip install websocket-client
"""
import argparse
import collections
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request

import websocket

ap = argparse.ArgumentParser()
ap.add_argument("--url", default="https://wpx.chinmaykabi.com/")
ap.add_argument("--headed", action="store_true")
ap.add_argument("--hz", type=float, default=60)
ap.add_argument("--hz2", type=float, default=10, help="second drag rate (0 to skip)")
ap.add_argument("--warmup", type=float, default=0, help="seconds of unmeasured drag before measuring")
ap.add_argument("--rates", default="", help="A/B mode, e.g. 60,10,60,10: alternate drag rates, no profiles")
ap.add_argument("--seconds", type=float, default=15)
ap.add_argument("--port", type=int, default=9333)
ap.add_argument("--out", default=tempfile.gettempdir())
ap.add_argument("--edge", default=r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
args = ap.parse_args()
os.makedirs(args.out, exist_ok=True)

profile_dir = tempfile.mkdtemp(prefix="wpx-edge-", dir=os.environ.get("WPX_PROFILE_DIR") or None)
cmd = [args.edge, f"--remote-debugging-port={args.port}", f"--user-data-dir={profile_dir}",
       "--no-first-run", "--no-default-browser-check", "--window-size=1280,1000",
       "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-features=CalculateNativeWinOcclusion", "about:blank"]
if not args.headed:
    cmd.insert(1, "--headless=new")
proc = subprocess.Popen(cmd)

for _ in range(60):
    try:
        tabs = json.load(urllib.request.urlopen(f"http://127.0.0.1:{args.port}/json"))
        page = next(t for t in tabs if t.get("type") == "page")
        break
    except Exception:
        time.sleep(0.5)
ws = websocket.create_connection(page["webSocketDebuggerUrl"], timeout=120, suppress_origin=True)
_id = 0


def call(method, **params):
    global _id
    _id += 1
    ws.send(json.dumps({"id": _id, "method": method, "params": params}))
    while True:
        r = json.loads(ws.recv())
        if r.get("id") == _id:
            if "error" in r:
                raise RuntimeError(f"{method}: {r['error']}")
            return r.get("result", {})


def ev(expr):
    r = call("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
    if "exceptionDetails" in r:
        raise RuntimeError(r["exceptionDetails"])
    return r["result"].get("value")


def identify(pages):
    """For each hot page, find the PE image containing it: module name, section, offset."""
    out = {}
    for pg in pages:
        info = None
        # drivers are loaded on 4K boundaries: search back page by page inside the page (one CDP call)
        found = ev(f"""(() => {{ for (let b = {pg}; b > {pg} - 0x2000000; b -= 0x1000) {{
            const h = window.__rd(b, 2); if (h && h[0] === 0x4D && h[1] === 0x5A) {{
              const l = window.__rd(b + 0x3C, 4); if (!l) continue;
              const lf = l[0] | l[1] << 8 | l[2] << 16 | l[3] << 24; const pe = window.__rd(b + lf, 4);
              if (pe && pe[0] === 0x50 && pe[1] === 0x45 && pe[2] === 0 && pe[3] === 0) return b >>> 0; }} }}
            return -1; }})()""")
        if found is not None and found >= 0:
            base = found
            lfanew = int.from_bytes(bytes(ev(f"window.__rd({base + 0x3C}, 4)")), "little")
            pe = ev(f"window.__rd({base + lfanew}, 248)")
            if pe:
                if bytes(pe[:4]) == b"PE\0\0":
                    nsec = int.from_bytes(bytes(pe[6:8]), "little")
                    optsz = int.from_bytes(bytes(pe[20:22]), "little")
                    opt = pe[24:]
                    size_img = int.from_bytes(bytes(opt[56:60]), "little")
                    exp_rva = int.from_bytes(bytes(opt[96:100]), "little")
                    name = "?"
                    if exp_rva:
                        ed = ev(f"window.__rd({base + exp_rva}, 40)")
                        if ed:
                            nrva = int.from_bytes(bytes(ed[12:16]), "little")
                            nb = ev(f"window.__rd({base + nrva}, 64)")
                            if nb:
                                name = bytes(nb).split(b"\0")[0].decode("latin1")
                    sect = "?"
                    st = ev(f"window.__rd({base + lfanew + 24 + optsz}, {40 * nsec})")
                    if st:
                        for k in range(nsec):
                            e = st[40 * k:40 * k + 40]
                            vs, va = int.from_bytes(bytes(e[8:12]), "little"), int.from_bytes(bytes(e[12:16]), "little")
                            if va <= pg - base < va + max(vs, 1):
                                sect = bytes(e[:8]).split(b"\0")[0].decode("latin1")
                    inside = pg - base < size_img
                    info = dict(module=name, base=f"{base:08x}", rva=f"{pg - base:x}", section=sect, inside_image=inside)
        out[f"{pg:08x}"] = info
    return out


try:
    call("Page.enable")
    call("Page.navigate", url=args.url)
    t0 = time.time()
    while True:
        time.sleep(2)
        try:
            if ev("!!document.querySelector('#loading.done') && !!window.emulator && window.emulator.is_running()"):
                break
        except Exception:
            pass
        if time.time() - t0 > 300:
            sys.exit("page never showed a frame")
    print(f"first frame after {time.time() - t0:.0f}s; settling 20s", flush=True)
    time.sleep(20)

    # Hooks: frame counter, main_loop duty cycle, guest EIP samples, PS/2 packets.
    ev(r"""(() => {
      const v = window.emulator.v86, cpu = v.cpu, ps2 = cpu.devices.ps2;
      const c = document.querySelector('#screen_container canvas'), ctx = c.getContext('2d');
      window.__s = { frames: 0, busy: 0, ticks: 0, packets: 0, sampling: false, eips: [], ins: 0, lastIns: window.emulator.get_instruction_counter() >>> 0 };
      const S = window.__s;
      const put = ctx.putImageData.bind(ctx);
      ctx.putImageData = function () { S.frames++; return put.apply(null, arguments); };
      const tick = v.do_tick.bind(v);
      v.do_tick = function () {
        const a = performance.now();
        tick();
        S.busy += performance.now() - a; S.ticks++;
        { const c = window.emulator.get_instruction_counter() >>> 0; S.ins += (c - S.lastIns) >>> 0; S.lastIns = c; }
        if (S.sampling && S.eips.length < 200000) S.eips.push(cpu.instruction_pointer[0] >>> 0, cpu.cpl[0]);
      };
      const pkt = ps2.send_mouse_packet.bind(ps2);
      ps2.send_mouse_packet = function (dx, dy) { S.packets++; return pkt(dx, dy); };
      const m = () => cpu.mem8, u32 = (pa) => (m()[pa] | m()[pa+1] << 8 | m()[pa+2] << 16 | m()[pa+3] << 24) >>> 0;
      // side-effect-free guest page walk (32-bit, with or without PAE); returns -1 if not present
      window.__pa = (va) => {
        va >>>= 0; const cr3 = cpu.cr[3] >>> 0, pae = cpu.cr[4] & 32;
        if (pae) {
          const pdpte = u32((cr3 & ~31) + (va >>> 30) * 8); if (!(pdpte & 1)) return -1;
          const pde = u32((pdpte & 0xFFFFF000) + ((va >>> 21) & 511) * 8); if (!(pde & 1)) return -1;
          if (pde & 0x80) return ((pde & 0xFFE00000) | (va & 0x1FFFFF)) >>> 0;
          const pte = u32((pde & 0xFFFFF000) + ((va >>> 12) & 511) * 8); if (!(pte & 1)) return -1;
          return ((pte & 0xFFFFF000) | (va & 0xFFF)) >>> 0;
        }
        const pde = u32((cr3 & 0xFFFFF000) + (va >>> 22) * 4); if (!(pde & 1)) return -1;
        if (pde & 0x80) return ((pde & 0xFFC00000) | (va & 0x3FFFFF)) >>> 0;
        const pte = u32((pde & 0xFFFFF000) + ((va >>> 12) & 1023) * 4); if (!(pte & 1)) return -1;
        return ((pte & 0xFFFFF000) | (va & 0xFFF)) >>> 0;
      };
      // read n bytes of guest virtual memory (null where unmapped)
      window.__rd = (va, n) => { const out = []; for (let i = 0; i < n; i++) { const pa = window.__pa(va + i); if (pa < 0 || pa >= m().length) return null; out.push(m()[pa]); } return out; };
      window.__hash = (va) => { const b = window.__rd(va, 4096); if (!b) return null; let h = 2166136261; for (const x of b) h = Math.imul(h ^ x, 16777619); return h >>> 0; };
      window.__snap = () => ({ f: S.frames, b: S.busy, t: S.ticks, p: S.packets, q: ps2.mouse_buffer.length,
                               i: S.ins, now: performance.now() });
    })()""")

    rect = ev("(() => { const r = document.getElementById('phone').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()")
    cx = rect[0] + rect[2] / 2
    ytop, ybot = rect[1] + rect[3] * 0.3, rect[1] + rect[3] * 0.8

    def drag(seconds, hz, speed=150.0):
        # Time-based: y follows a triangle wave at a fixed speed (px/s), so every event rate scrolls
        # the same distance; only the number of mouse events changes.
        span = ybot - ytop
        start = time.time()
        end = start + seconds
        call("Input.dispatchMouseEvent", type="mouseMoved", x=cx, y=ybot)
        call("Input.dispatchMouseEvent", type="mousePressed", x=cx, y=ybot, button="left", clickCount=1)
        y = ybot
        nxt = start
        while time.time() < end:
            pos = ((time.time() - start) * speed) % (2 * span)
            y = ybot - (pos if pos < span else 2 * span - pos)
            call("Input.dispatchMouseEvent", type="mouseMoved", x=cx, y=y, button="left", buttons=1)
            nxt += 1 / hz
            time.sleep(max(0, nxt - time.time()))
        call("Input.dispatchMouseEvent", type="mouseReleased", x=cx, y=y, button="left", clickCount=1)

    results = []
    colinfo = []

    def phase(label, seconds, hz=None, profile=False):
        if profile:
            call("Profiler.enable")
            call("Profiler.setSamplingInterval", interval=200)
            ev("window.__s.eips = []; window.__s.sampling = true")
            call("Profiler.start")
        a = ev("window.__snap()")
        if hz:
            ev("window.__f0 = (() => { const c = document.querySelector('#screen_container canvas'); return c.getContext('2d').getImageData(0, 0, c.width, c.height).data.slice(); })()")
            drag(seconds, hz)
            colinfo.append(ev("""(() => { const c = document.querySelector('#screen_container canvas');
              const a = window.__f0, b = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, W = c.width, H = c.height;
              let inL = 0, inR = 0, litR = 0, maxx = 0;
              for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = 4 * (y * W + x);
                const ch = a[i] !== b[i] || a[i+1] !== b[i+1] || a[i+2] !== b[i+2];
                if (x < 480) inL += ch; else { inR += ch; litR += (b[i] + b[i+1] + b[i+2]) > 30; }
                if (ch && x > maxx) maxx = x; }
              return { W, H, changed_left: inL, changed_right: inR, lit_right: litR, rightmost_changed_x: maxx }; })()"""))
        else:
            time.sleep(seconds)
        b = ev("window.__snap()")
        prof = None
        if profile:
            prof = call("Profiler.stop")["profile"]
            ev("window.__s.sampling = false")
        dt = (b["now"] - a["now"]) / 1000
        row = dict(label=label, mips=(b["i"] - a["i"]) / dt / 1e6, fps=(b["f"] - a["f"]) / dt,
                   duty=(b["b"] - a["b"]) / 1000 / dt, ticks=(b["t"] - a["t"]) / dt,
                   packets=(b["p"] - a["p"]) / dt, queue=b["q"])
        results.append(row)
        print(f"{label:<14} {row['mips']:6.1f} M ins/s  {row['fps']:4.1f} fps  duty {row['duty']*100:4.0f}%  "
              f"{row['ticks']:5.0f} slices/s  {row['packets']:5.1f} mouse pkts/s  queue {row['queue']}  vis {ev('document.visibilityState')}", flush=True)
        return prof

    if args.warmup:
        drag(args.warmup, 30)  # unmeasured: warm the JIT and disk cache, first drag after restore is atypical
        time.sleep(10)
    if args.rates:
        # A/B mode: alternate drag rates at the same scroll speed, each followed by a tail; no profiles.
        for hz in [float(x) for x in args.rates.split(",")]:
            phase(f"drag {hz:g}Hz", args.seconds, hz)
            phase("tail 0-10s", 10)
        print("canvas change during each drag:", colinfo)
        sys.exit(0)
    phase("idle", 10)
    prof = phase(f"drag {args.hz:g}Hz", args.seconds, args.hz, profile=True)
    eips = ev("window.__s.eips")
    pairs0 = list(zip(eips[0::2], eips[1::2]))
    hot_pages = [p for p, _ in collections.Counter(e & 0xFFFFF000 for e, _ in pairs0).most_common(12)]
    hashes_before = ev(f"{json.dumps(hot_pages)}.map(window.__hash)")
    phase("tail 0-10s", 10)
    if args.hz2:
        prof2 = phase(f"drag {args.hz2:g}Hz", args.seconds, args.hz2, profile=True)
        phase("tail 0-10s", 10)

    hashes_after = ev(f"{json.dumps(hot_pages)}.map(window.__hash)")
    modinfo = identify(hot_pages)
    code_dump = {f"{pg:08x}": ev(f"window.__rd({pg}, 4096)") for pg in hot_pages[:4]}

    tag = f"{'headed' if args.headed else 'headless'}-{int(time.time())}"
    with open(os.path.join(args.out, f"profile-{tag}.cpuprofile"), "w") as f:
        json.dump(prof, f)
    if args.hz2:
        with open(os.path.join(args.out, f"profile2-{tag}.cpuprofile"), "w") as f:
            json.dump(prof2, f)
    with open(os.path.join(args.out, f"eips-{tag}.json"), "w") as f:
        json.dump(eips, f)
    with open(os.path.join(args.out, f"phases-{tag}.json"), "w") as f:
        json.dump(results, f, indent=1)

    # ---- host profile summary ----
    nodes = {n["id"]: n for n in prof["nodes"]}
    parent = {}
    for n in prof["nodes"]:
        for ch in n.get("children", []):
            parent[ch] = n["id"]
    self_us = collections.Counter()
    for sid, d in zip(prof["samples"], prof["timeDeltas"]):
        self_us[sid] += d
    total = sum(self_us.values())

    def key(n):
        cf = n["callFrame"]
        url = cf.get("url", "")
        name = cf.get("functionName") or "(anonymous)"
        if url.startswith("wasm://") and "v86" not in url and name.startswith("$"):
            pass
        if url.startswith("wasm://") and not any(s in name for s in ("::", "_")) and "function[" in name:
            return "[JIT-generated guest code]"
        base = url.rsplit("/", 1)[-1][:30]
        return f"{name}  ({base})" if base else name

    by_self = collections.Counter()
    for nid, us in self_us.items():
        by_self[key(nodes[nid])] += us
    print(f"\nhost profile: {total/1e6:.1f}s sampled. Top self time:")
    for k, us in by_self.most_common(35):
        print(f"  {100*us/total:5.1f}%  {k}")

    # inclusive buckets: first matching ancestor name decides
    buckets = [("screen blit (svga_fill_pixel_buffer / putImageData / update_screen)",
                ("svga_fill_pixel_buffer", "putImageData", "update_screen", "screen_fill_buffer")),
               ("JIT compile (codegen / jit)", ("codegen", "jit_", "jit::", "compile")),
               ("MMIO / port I/O callbacks", ("mmap_", "io_port_", "port60", "port64")),
               ("hardware timers", ("run_hardware_timers", "timer")),
               ("main_loop (guest execution)", ("main_loop",))]
    incl = collections.Counter()
    for nid, us in self_us.items():
        chain, x = [], nid
        while x is not None:
            chain.append(nodes[x]["callFrame"].get("functionName", ""))
            x = parent.get(x)
        hit = "other (page, GC, idle, browser)"
        for label, pats in buckets:
            if any(p in fn for fn in chain for p in pats):
                hit = label
                break
        incl[hit] += us
    print("\ninclusive buckets (first match wins, in this order):")
    for k, us in incl.most_common():
        print(f"  {100*us/total:5.1f}%  {k}")

    # ---- guest EIP summary ----
    pairs = list(zip(eips[0::2], eips[1::2]))
    kern = sum(1 for e, c in pairs if c == 0)
    print("\ncanvas change during each drag (start vs end frame):", colinfo)
    print("\nNOTE: EIP samples are taken where v86 ends a time slice, which is interrupt delivery or HLT,"
          " so they are NOT a guest profile.")
    print(f"guest EIP samples: {len(pairs)}  kernel (CPL0) {100*kern/max(1,len(pairs)):.0f}%")
    regions = collections.Counter((e & 0xFFFF0000, c) for e, c in pairs)
    for (r, c), n in regions.most_common(20):
        print(f"  {100*n/len(pairs):5.1f}%  {r:08x} cpl{c}")
    pages = collections.Counter(e & 0xFFFFF000 for e, _ in pairs)
    print("\nhot 4K pages: share, page, code hash changed between drags?, owning image")
    for i, pg in enumerate(hot_pages):
        chg = "?" if hashes_before[i] is None or hashes_after[i] is None else ("CHANGED" if hashes_before[i] != hashes_after[i] else "same")
        print(f"  {100*pages[pg]/len(pairs):5.1f}%  {pg:08x}  {chg:8}  {modinfo.get(f'{pg:08x}')}")
    print("\ntop exact EIPs:")
    for e, n in collections.Counter(e for e, _ in pairs).most_common(15):
        print(f"  {100*n/len(pairs):5.1f}%  {e:08x}")
    with open(os.path.join(args.out, f"code-{tag}.json"), "w") as f:
        json.dump(code_dump, f)
    with open(os.path.join(args.out, f"modules-{tag}.json"), "w") as f:
        json.dump(modinfo, f, indent=1)
finally:
    try:
        ws.close()
    except Exception:
        pass
    proc.terminate()
    try:
        proc.wait(timeout=15)
    except Exception:
        pass
    import shutil
    shutil.rmtree(profile_dir, ignore_errors=True)
