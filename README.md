# wpx-in-web

Proof of concept: run **Windows Phone 8.1** in a web browser.

Non-commercial, research/PoC only. No Microsoft images are stored in this repo.

Live demo: https://wpx.chinmaykabi.com (view, scroll and tap tiles; apps do not open yet, see limitations)

## How it works

A real WP 8.1 **x86** system image (from the SDK emulator) is booted by a patched [v86](https://github.com/copy/v86),
an x86 emulator compiled to WebAssembly, using plain BIOS/IDE/VGA hardware models.
For touch, the page also emulates a small slice of **Hyper-V** (SynIC, VMBus and a synthetic HID device), because
the image only takes absolute input through its own Hyper-V drivers (`web/hyperv.js`, `v86-patches/`).

- The page restores a saved VM snapshot (gzip parts, ~117 MB) so it starts in seconds instead of a ~11 min cold boot.
- The 10 GB disk is never downloaded whole: it is split into 256 KiB chunks and v86 fetches only what the phone reads.
- Hosting: one Cloudflare Worker serves the page, snapshot parts and disk chunks from an R2 bucket
  (missing disk chunks are served as zeros). See `cloudflare/worker.js`.

## Status

| Step | State |
|------|-------|
| WP 8.1 image from the SDK, converted VHD to raw | done |
| Boots in native QEMU (BIOS, IDE, std VGA) | done |
| Boots in v86 in the browser | done (~8.5 min cold) |
| Snapshot restore (gzip parts + DecompressionStream) | done (~10 s download, Start screen in seconds) |
| Hosted on Cloudflare (Worker + R2) | done |
| Scrolling the Start screen | works |
| Tapping tiles (absolute touch via emulated VMBus + synthetic HID) | **works**: the tapped tile presses and its launch animation plays |
| Opening apps | **not working**: apps start, then the Start screen returns |
| Frame rate | ~1.5 fps while dragging, ~2.4 fps while settling (about **3x** the stock v86), see below |

## Limitations and known causes

**Frame rate (measured).** There is no GPU here, so Windows Phone draws its whole UI in software (about 70 M guest
instructions per frame). Stock v86 spent about 40% of its time in per-instruction SSE helper calls; the patched JIT now
emits WebAssembly SIMD for the hot packed SSE instructions (`v86-patches/0002`, verified against the helpers on
1.26 billion executions with 0 mismatches). Same machine, same snapshot, interleaved headless runs (9 phases each):

| | stock v86 (npm) | patched |
|---|---|---|
| dragging | 0.41 fps, 28 M instr/s | **1.49 fps**, 98 M instr/s |
| settling after a drag | 0.94 fps, 63 M instr/s | **2.39 fps**, 155 M instr/s |

Details and the remaining ideas are in the wiki's
[Performance and Frame Rate](https://github.com/Chinmay-KB/wpx-in-web/wiki/Performance-and-Frame-Rate) page.
Measure with `tools/cdp_profile.py`.

**Input.** Taps go through an emulated Hyper-V synthetic HID device (absolute coordinates), the same path the SDK
emulator uses. See the wiki's [Touch Input via Hyper-V](https://github.com/Chinmay-KB/wpx-in-web/wiki/Touch-Input-via-Hyper-V)
page for how it works and the driver checks that had to be patched in memory.

**Apps.** Tapping a tile starts the app's process (for example `Calendar.exe`), but the app exits on its own with
code 1 after about 13 s and the Start screen comes back. Not yet understood; slowness alone does not explain it
(running the guest clock 4x slower does not help).

**Corrections to earlier notes.** Earlier I treated an unchanging Start screen as "frozen". Measurement shows the guest
is simply idle when nothing is happening, and it does respond to the mouse (scrolling works). Single-frame
"boots to the Start screen" checks were not enough; use frame hashes over time and the instruction counter.

## Layout

- `web/` the page (`index.html`), Hyper-V emulation (`hyperv.js`), dev server (`server.py`, Range support, same chunk
  URLs as the Worker, can proxy the live site), v86 BIOS files, patched v86 build (`vendor/v86`)
- `v86-patches/` changes to v86 (Hyper-V hooks, inline SIMD JIT, time scaling); build with `tools/build_v86.sh`
- `cloudflare/worker.js` Worker serving the site, snapshot parts and disk chunks from R2
- `tools/` VHD to raw conversion, MBR/EBR parsing, QMP screenshots, chunk/snapshot upload scripts,
  and DevTools-protocol checks (`cdp_check.py`, `cdp_perf.py`, `cdp_profile.py`)
- `docs/FINDINGS.md` detailed notes

## Reproducing (high level)

1. Take `flash.vhd` from `Microsoft SDKs\Windows Phone\v8.1\Emulation\Images` (Windows Phone SDK 8.1).
2. `python tools/vhd2raw.py flash.vhd flash.raw`
3. Bake first-run setup once in QEMU with 2 CPUs (`-machine pc -cpu Nehalem -smp 2`, no `snapshot=on`);
   the first-run setup did not complete with 1 CPU.
4. Run `web/server.py` with `WPX_DISK=baked.raw`, open `/?autosave=900` in a browser to create `state.bin`.
5. `tools/upload.py` and `tools/upload_state.py` chunk the disk and snapshot and upload them to the Worker.

Disk images (10 GB raw) are never committed; see `.gitignore`.
