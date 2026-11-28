# Findings

## Image
- Source: `Microsoft SDKs\Windows Phone\v8.1\Emulation\Images\flash.vhd`
  (dynamic VHD, 10 GB virtual, ~1.5 GB used).
- MBR layout: NTFS 32 MB, FAT32 10 MB, 0x4D 1 MB, extended 10196 MB containing
  NTFS OS (2282 MB), FAT32 (2304 MB), 0x70 (1 MB), NTFS data (5608 MB).
- `ntoskrnl.exe` / `ntdll.dll` PE machine = 0x14c (i386). Boot chain has
  `bootmgr`, `boot\bcd`; it boots under legacy BIOS.
- `qemu-img` from the Android SDK cannot write raw files over 2 GiB on this box;
  `tools/vhd2raw.py` is a size-unlimited replacement.

## Native boot (QEMU, TCG, no hypervisor)
- `-machine pc -cpu Nehalem -m 1024 -drive ...,if=ide -vga std` reaches the
  real WP 8.1 Start screen after first-run setup (~7 min under TCG).
- Renders at 1024x768 with the phone column on the left.

## v86-compatibility test (native QEMU)
- CPU flags: `-cpu Nehalem,-ssse3,-sse4.1,-sse4.2,-popcnt,-x2apic,-aes,-pclmulqdq,-xsave,-avx`,
  `-machine pc,hpet=off`, 1024 MB, IDE disk, std VGA.
- **First-run setup hangs with `-smp 1`** (frozen on the Data Sense OOBE page,
  guest idle). The same setup completes with `-smp 2`.
- Once baked, the image boots to the Start screen on `-smp 1` in under 4 min.
  So: bake with 2 CPUs once, then run single-CPU (what v86 supports).

## v86 in the browser
- v86 0.5.494 (npm), BIOS seabios, `acpi: true`, 1 GB RAM, 32 MB VGA, 1 CPU,
  async `hda` of the baked image over HTTP Range (`web/server.py`).
- Headless Edge: boot logo at ~40 s, black gap, then the real Start screen with
  live tiles and app list at ~700 s (about 11 min cold boot, no snapshot).
- The disk is never preloaded: only the ranges the guest reads are fetched.

## Prior art: how the iOS 4.x demo likely works
The tweet that started this describes userland emulation, not full-system
emulation: the (open-source) XNU kernel runs in WASM and a small ARMv7
interpreter runs the iOS binaries, handing syscalls to that kernel. That is
lighter than booting a whole phone, but it needs an open kernel. The WP NT
kernel is closed and the 8.1 userland is x86 with a large Win32/graphics layer,
so full-system emulation (this repo) is the practical route for Windows Phone.

## Snapshot
- `?autosave=900` saves v86 state ~900 s after launch and POSTs it to
  `/state`. Result: 436,392,292 bytes (about 416 MiB) at the Start screen.
- Restore test, chunking and R2 upload are next.

## Input
- Drivers present: i8042prt, kbdclass, mouclass(wp), kbdhid, mouhid, hidusb,
  TchHID, vmbushid. No USB host stack (no hub/controller drivers).
- i8042prt/kbdhid/mouhid/hidusb are demand-start (Start=3). `vmbus` is
  boot-start (Start=0); vmbushid is the Hyper-V synthetic HID path.
- PS/2 mouse/keys and a USB tablet via QMP had no visible effect.
- Likely fix: emulate minimal VMBus + synthetic keyboard/mouse (large), or
  modify the image (also large). Out of scope for Plan A (view-only).

## Browser constraints
- v86: supports PAE, NX (EFER.NXE) and SSE3; docs say Windows Vista+ needs ACPI
  and >= 512 MB. Single CPU only.
- Disk is 10 GB virtual / ~1.5 GB used and wasm32 is limited to 4 GB, so the disk
  must be fetched lazily (HTTP Range or chunked), not preloaded.
- QEMU-WASM: still to verify how it supplies block devices and whether this box
  has the toolchain.

## Next steps
1. Finish native boot with v86-like CPU flags and bake first-run setup into a copy.
2. Try the baked image in v86 with a Range-capable server for the disk.
3. Page posts `canvas.toDataURL()` to a local server so progress can be checked
   without a human watching the tab.
4. Save v86 state at the Start screen for an instant demo.
