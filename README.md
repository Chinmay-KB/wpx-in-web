# wpx-in-web

Proof of concept: run **Windows Phone** (7.8 / 8.1) in a web browser.

Non-commercial, research/PoC only. No Microsoft images are stored in this repo.

## Goal

Boot a real Windows Phone OS image in the browser using an x86 emulator
compiled to WebAssembly (v86 or QEMU-WASM), and show the phone shell on a canvas.

## Status

| Step | State |
|------|-------|
| Find a WP image (SDK emulator `flash.vhd`, WP 8.1 x86) | done |
| Convert VHD to raw, read MBR/partitions/NTFS | done |
| Boot natively in QEMU (BIOS, IDE, std VGA, TCG) | done: reaches the real Start screen |
| Input (mouse/keyboard/touch) | blocked, see below |
| Native boot with v86-like CPU features (single CPU, no SSSE3/SSE4/HPET) | done: baked image boots to Start screen on 1 CPU |
| Bake first-run setup into the disk copy | done (needs 2 CPUs for the first run only) |
| Boot in a browser (v86) | **done**: reaches the Start screen in headless Edge (~11 min cold boot), see `docs/start-screen-v86.png` |
| Faster start (v86 `save_state` at the Start screen) | not started |
| Input via VMBus synthetic HID | not started |

Plan A (current): **view-only** demo in the browser (OS boots, animates, renders).

## Findings (see docs/FINDINGS.md)

- Image is **32-bit x86** WP 8.1 (NT kernel), MBR/BIOS boot, not ARM and not UEFI.
- It boots in stock QEMU with no Hyper-V device emulation.
- Input is the open problem: the shell expects Hyper-V's VMBus synthetic HID
  (`vmbushid`). PS/2 and USB events had no effect; the image has no USB host stack.

## Layout

- `tools/` helper scripts (VHD to raw, MBR/EBR parsing, partition carving, QMP screenshots)
- `docs/FINDINGS.md` detailed notes and next steps

## Reproducing (high level)

1. Install the Windows Phone SDK 8.1 (or take `flash.vhd` from
   `Microsoft SDKs\Windows Phone\v8.1\Emulation\Images`).
2. `python tools/vhd2raw.py flash.vhd flash.raw`
3. Boot with QEMU: `-machine pc -cpu Nehalem -m 1024 -drive file=flash.raw,format=raw,if=ide,snapshot=on -vga std`
4. Use `tools/qmp.py` to take screenshots of a headless guest.

Disk images (10 GB raw) are never committed; see `.gitignore`.
