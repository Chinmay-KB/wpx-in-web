# wpx-in-web

Proof of concept: run **Windows Phone 8.1** in a web browser.

Non-commercial, research/PoC only. No Microsoft images are stored in this repo.

Live demo: https://wpx.chinmaykabi.com (view + scroll only, see limitations)

## How it works

A real WP 8.1 **x86** system image (from the SDK emulator) is booted by [v86](https://github.com/copy/v86),
an x86 emulator compiled to WebAssembly, using plain BIOS/IDE/VGA hardware models
(no Hyper-V device emulation was needed to boot).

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
| Scrolling the Start screen | works (relative PS/2 mouse) |
| Tapping tiles / opening apps | **not working**, see below |
| Frame rate | **poor**: ~1-2 screen updates/s while scrolling, see below |

## Limitations and known causes

**Frame rate (measured).** About 1.3-1.6 screen updates/s while scrolling, at about 70 M guest instructions per frame.
There is no GPU here, so Windows Phone draws its whole UI in software. The host CPU profile shows about 40% of the time
in v86's helper functions for SSE vector instructions, which v86 emulates with one function call each. The screen copy,
input handling and page are each under 1%. Options are listed in the wiki's
[Performance and Frame Rate](https://github.com/Chinmay-KB/wpx-in-web/wiki/Performance-and-Frame-Rate) page.
The main ones are inline WebAssembly SIMD for SSE in a v86 fork (about 1.5-2x) and warming the JIT behind the
loading screen. Measure with `tools/cdp_profile.py`.

**Input.** v86 gives the guest a *relative* PS/2 mouse and WP draws no cursor, so the guest's pointer drifts away from
the real mouse. Drags scroll, but a click lands wherever the invisible pointer is. Taps on a tile did nothing even
after 90 s. The original Hyper-V emulator used the VMBus synthetic HID (`vmbushid`); that path does not exist here.
Ideas: absolute-position emulation on top of relative moves (clamp to a corner, then move by known counts, needs
calibration), or a minimal VMBus + synthetic HID device.

**Corrections to earlier notes.** Earlier I treated an unchanging Start screen as "frozen". Measurement shows the guest
is simply idle when nothing is happening, and it does respond to the mouse (scrolling works). Single-frame
"boots to the Start screen" checks were not enough; use frame hashes over time and the instruction counter.

## Layout

- `web/` the page (`index.html`), dev server (`server.py`, Range support, same chunk URLs as the Worker), v86 BIOS files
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
