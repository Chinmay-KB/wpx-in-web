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
| Boot natively in QEMU (BIOS, IDE, std VGA, TCG) | done: renders the real Start screen |
| Input (mouse/keyboard/touch) | blocked, see below |
| Bake first-run setup into the disk copy | done (completed with 2 CPUs) |
| Guest stays alive after the Start screen renders | **unresolved**: see "Open problem" |
| Boot in a browser (v86) | renders the same Start screen frame (~8.5 min); guest then stalls |
| Snapshot restore (v86 `save_state`) | mechanism works, but the saved guest was already stalled |
| Cloudflare hosting (R2 bucket + Worker on wpx.chinmaykabi.com) | infrastructure deployed; nothing uploaded yet |
| Input via VMBus synthetic HID | not started |

Plan A (current): **view-only** demo in the browser. Not yet met: the screen renders once
but does not animate afterwards.

## Open problem: the guest freezes after the Start screen renders

Verified by hashing screenshots over time (identical hash = frozen):
- v86 cold boot: frames change until ~500 s, then are byte-identical for 500+ s.
- Native QEMU, baked disk: frozen at ~5-6 min with 1 CPU (restricted flags, HPET off),
  2 CPUs (restricted flags), 1 CPU (restricted flags, HPET on) and 1 CPU (default CPU, HPET on).
  So CPU count, CPU feature set and HPET are NOT the cause.
- An earlier native run (2 CPUs, default CPU, USB tablet+keyboard attached, HPET on)
  showed differing frames over time. The only differences from the frozen runs are the USB
  devices and that run being the first-run bake. Next: re-test with and without
  `-usb -device usb-tablet`, and check whether the guest is halted (QEMU process CPU
  delta 0 suggests no timer interrupts are arriving).
- Caveat on early notes: "boots to the Start screen" claims were based on a single frame.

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
