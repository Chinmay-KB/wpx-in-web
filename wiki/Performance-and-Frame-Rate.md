# Performance and Frame Rate

This page records what was measured, what the cause is, and the options for making it faster.

## Update: inline SIMD is implemented (option A)

`v86-patches/0002-jit-inline-wasm-simd-for-sse.patch` makes the JIT emit WebAssembly SIMD (v128) for the hot packed SSE
instructions instead of one helper call each: mulps/addps/subps/divps/minps/maxps/cmpps, cvtps2dq/cvtdq2ps,
and/or/andn/xor, integer add/sub/mul/compare, unpacks, shufps and the shift-by-immediate forms.

- **Correctness:** a verify build ran inline code and the original helper side by side on real guest data during a
  drag: 1,260,864,388 executions over 41 opcode variants, **0 mismatches**. Snapshot restore renders identically.
- **Speed** (same machine and snapshot, quiet machine, headless Edge, interleaved runs, 6 phases each,
  `tools/cdp_profile.py`):

| Phase | stock v86 (npm) | patched | gain |
|---|---|---|---|
| dragging | 1.50 fps, 98 M instr/s | **3.08 fps**, 195 M instr/s | 2.0x |
| settling | 2.15 fps, 141 M instr/s | **3.95 fps**, 252 M instr/s | 1.8x |

  - The live site measured 2.9-3.5 fps dragging and 3.5-4.0 fps settling after the deploy.
  - An earlier set of runs, taken while other emulators were busy on the same machine, showed bigger gaps (3.6x
    dragging, 2.5x settling; 9 phases each). The quiet numbers above are the ones to quote.
  - The pre-SIMD fork built with the same toolchain measured like stock v86, so the gain is the SIMD change.
  - `wasm-opt -O2` on top did not help.
- After the change none of the old SSE helpers appear in the profile.
- **Time scaling** (`?timescale=2/3`, guest clock faster than real time): inconclusive. The first run (busy machine)
  was worse; the second had the best settling numbers of the set. Not enabled.

The text below is the original analysis.

Constraint: speed-ups must not change what the phone shows. Disabling live tiles, animations or transparency in the guest is **not** an option.

## How it was measured

`tools/cdp_profile.py` opens the live page in Edge (headed or headless) through the DevTools protocol and drags the Start screen. For each phase it reports:

- guest instructions per second;
- screen updates per second (`putImageData` calls);
- emulator duty cycle (share of wall time spent inside v86's `main_loop`);
- PS/2 mouse packets per second.

During the drag it also records a host CPU profile. v86's release `v86.wasm` has a name section, so the profile shows v86's Rust function names. Useful flags:

- `--headed`
- `--warmup 20`: an unmeasured drag first, because the first drag after a snapshot restore is unrepresentative
- `--rates 60,10,60,10`: alternate mouse event rates at the same scroll speed
- `--hz` / `--hz2`: event rates for the two profiled drags

Needs `pip install websocket-client`.

## Measurements (Edge, Windows, one test machine)

| State | M instructions/s | Screen updates/s |
|---|---|---|
| Idle | about 2.5 | 0 |
| First drag after snapshot restore | 40-75 | 0.5-1.1 |
| Drag, warmed up | 85-110 | 1.3-1.6 |
| Settling after a drag | 100-150 | 1.6-2.3 |

- **Cost per frame is roughly constant at 65-75 M guest instructions**, so frame rate tracks emulator speed almost linearly.
- **The guest only redraws the phone column.** The guest screen is 1024x768. Comparing frames before and after a drag, about 4% of changed pixels lie right of x=480 (none beyond x=822).

## Where the host CPU time goes (warmed-up drag)

Two independent profiles:

| Share of host CPU | Run 1 | Run 2 |
|---|---|---|
| **v86 SSE helper functions** (one call per guest SSE instruction) | **42.9%** | **39.8%** |
| JIT-generated guest code (v86's generated wasm modules) | 29.8% | 33.0% |
| `(program)`: browser/V8 native time | 6.6% | 7.4% |
| Interpreter + dispatch loop + JIT bookkeeping | about 7% | about 10% |
| Memory slow paths, MMIO, port I/O | about 1% | about 1% |
| Copying frames to the canvas | < 0.2% | < 0.2% |

The hottest helpers are packed-float SSE:

- `mulps`, `andps`, `cvtps2dq` (plus its `round`), `addps`, `orps`, `minps`, `cvtdq2ps`, `andnps`, `divps`, `maxps`, `cmpps`;
- integer SSE: `paddd`, `psubw`, `paddw`, `pmullw`, shifts, `pcmpgtd`.

That mix is a software rasterizer. `d3d10warp.dll` (WARP, Windows' software Direct3D) is mapped in the guest, which fits, but it is not proven that all of this code is WARP.

## The issues, in order of impact

### 1. No GPU, so the phone draws its whole UI in software

The emulated machine has only a basic VGA/VBE display. Windows Phone therefore draws every frame on the emulated CPU, which comes to about 70 M guest instructions per frame. This is the root cause; everything else below is about how expensive v86 makes that work.

### 2. v86 emulates SSE instructions very slowly

**What SSE is.** SSE instructions work on 128-bit registers holding four numbers at once: one `addps` adds four pairs of floats, for example a whole RGBA pixel. A software rasterizer is built around these instructions, and on a real CPU each one takes about one cycle.

**What v86 does with them.** v86 compiles most guest code to WebAssembly. For SSE, though, it emits a **function call to a helper** per instruction. The helper loads the four values from emulated register memory, computes them one at a time and stores them back. This is the largest single cost: about 40% of host time in the helpers, plus call overhead counted under JIT code.

### 3. Cold JIT after snapshot restore

v86 does not save its compiled code in the snapshot. Each restore starts with nothing compiled, so the first 20-30 s of interaction spend about 25% of host time in the interpreter, the JIT and V8 compiling generated modules. During that window the drag runs at about 1.1 fps instead of about 1.5.

### 4. Emulation shares the page's main thread

v86 runs on the main thread together with input handling and screen updates. This was measured as small; while the guest is busy, the emulator duty cycle is 75-90%.

## Options

| # | Option | Expected gain | Effort | Notes |
|---|---|---|---|---|
| A | **Fast SSE in v86:** fork v86 and make its JIT emit WebAssembly SIMD (`v128`) inline for the ~15 hot packed ops instead of calling helpers | about 1.5-2x fps (helper time is ~40%, so ~1.7x if it vanished, plus some call overhead) | days to weeks; needs the Rust toolchain and a v86 build | The phone software is unchanged; only the emulator gets faster |
| B | **Warm the JIT behind the loading screen:** run a scripted drag before revealing the phone | removes the slow first 20-30 s; no change at steady state | about an hour, page only | Could also auto-play a short scroll |
| C | **Virtual GPU backed by WebGPU:** emulate a graphics device in v86, have a guest driver forward Direct3D work, and render it with WebGPU on the real GPU | potentially smooth | research project | Needs a WP 8.1 driver for that device. None exists for anything v86 emulates. See below |
| D | **Run v86 in a Web Worker** with `OffscreenCanvas` | small (main thread is already 75-90% emulator) | moderate | Keeps the page responsive more than it speeds up the guest |

### About WebGPU (option C)

- **WebGPU cannot speed up the CPU emulation itself.** Instruction emulation is strictly sequential, and a GPU round trip costs far more than emulating one instruction.
- **The part of the pipeline that is GPU-shaped, copying frames, is already under 0.2%.**
- **WebGPU only helps if the guest stops drawing in software,** which means giving it a virtual graphics card plus a driver. That leaves two routes:
  - write a 3D-capable Windows display driver for WP 8.1 and get it loaded on the image; or
  - emulate the Hyper-V devices the image already has drivers for (VMBus plus synthetic video). This overlaps with the [input](Input-Why-Taps-Do-Not-Work) work, since taps also need VMBus. Still unknown: whether WP 8.1's Hyper-V video path rendered 3D on the host GPU, or only displayed a software-drawn frame. In the second case it would not help speed.

## Ruled out (measured)

| Idea | Result |
|---|---|
| Batching mouse events (fewer PS/2 interrupts) | No effect. After warm-up, 60 Hz and 10 Hz input at the same scroll speed gave the same fps (1.1/1.5/1.6 vs 1.4/1.6/1.3). An earlier apparent 3x gap was run order (cold JIT) plus faster scrolling at 60 Hz. |
| Lower guest resolution (for example a custom VGA BIOS mode list) | Little to gain: the guest already redraws almost only the left 480 columns. |
| Framebuffer write path, screen copy, page CSS | Under about 1% combined. |
| v86's `?use-scheduling-api` URL switch | No gain under load. When idle it spins (about 100k slices/s, 51% duty), so it is a net cost. |
| Headed vs headless browser | No difference beyond run-to-run noise. |
| Making the guest draw less (fewer live tiles, no animations) | Excluded by choice: the demo should show the real phone. |

## Measurement pitfalls

- **v86's instruction counter is a 32-bit value and can wrap or misread.** Trust fps over M instructions/s when a row looks odd.
- **The first drag after a snapshot restore is always slower** (cold JIT). Use `--warmup`.
- **Sampling the guest EIP from the page is useless.** v86 ends a time slice when it delivers an interrupt or executes HLT. The samples land on the HAL's interrupt entry stub (91%) and the idle `sti; hlt`, not on the code doing the work. The host CPU profile is the reliable view.
- Results above come from one machine. Re-measure on others before quoting numbers.
