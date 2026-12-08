# Touch Input via Emulated Hyper-V

Taps work by emulating just enough of Hyper-V for the image's own synthetic input driver. This page records how, including the dead ends, because most of the work was finding out why each layer refused to start.

## Why PS/2 was not enough

v86 offers a relative PS/2 mouse. Windows Phone draws no cursor, so its pointer drifts away from the real mouse.

- **Drags scroll the Start screen.**
- **Clicks do not tap.** Pinning the pointer to a corner, then moving by known counts and clicking, produced no tile press either.

## The path the image expects

The SYSTEM hive's driver database binds this chain:

```
ACPI\VMBus  -> vmbus.sys (boot start)
VMBUS\{CFA8B69E-5B4A-4cc0-B98B-8BA1A1F3F95A}  -> VMBusHID.sys (HID miniport)
HID mouse/touch collection -> mouhid / TchHID -> mouclasswp (mouse becomes touch)
```

The SDK emulator (XDE) drives this as Hyper-V's synthetic mouse (`Msvm_SyntheticMouse`), with absolute coordinates.

The image also contains `HyperVideo.sys` (synthetic video) but no 3D paravirtual GPU driver. Rendering in XDE was software too (BasicRender/WARP).

## What was built

### v86 fork

`v86-patches/0001-wpx-hyperv-hooks.patch` adds hooks to v86. Build it with `tools/build_v86.sh`; the output is vendored in `web/vendor/v86`.

- **Hyper-V CPUID leaves** 0x40000000-6: "Microsoft Hv", "Hv#1", privileges set by the page.
- **MSRs** 0x40000000-0x400000FF and **VMCALL** forwarded to JavaScript.
- **`apic_inject(vector, auto_eoi)`**: SynIC interrupts with auto-EOI.
- **Debugging aids:**
  - a block-entry tracer for a guest address range;
  - a CPU exception log;
  - a one-address breakpoint that captures stack arguments (used on `KeBugCheckEx`).

### web/hyperv.js

- **SynIC:** SIMP/SIEFP pages, SINTs, EOM, HvPostMessage/HvSignalEvent, and synthetic timers. The timers are implemented but not advertised (see below).
- **VMBus host:** INITIATE_CONTACT (accepts up to 3.0), offers, GPADLs, OPENCHANNEL and ring buffers.
- **Synthetic HID device:** the `hid-hyperv` protocol, pipe-wrapped, with Hyper-V's absolute mouse report descriptor (5 buttons, X/Y 0..0x7FFF). It is offered in **named-pipe mode**.
- **ACPI:** an SSDT with QEMU's `VMBS` device, plus an `_STA` I/O-port probe. SeaBIOS's ACPI 1.0 FADT is upgraded to revision 4.
- **In-memory driver patches** for checks this platform cannot satisfy. They are applied while each driver loads; files on disk are untouched, and x86 has no PatchGuard.

## The blockers, in the order they were hit

Each was found with the tracer, the exception log or the bugcheck breakpoint.

1. **The ACPI device was evaluated but the driver never started.**
   - **Cause:** IRQ 7 belongs to the LPT port, and IRQs 5/9/10/11 are the PCI routing pool. `vmbus.sys` connects its vector *exclusive and edge*, so a shared PCI IRQ fails too.
   - **Fix:** IRQ 13 (no FPU device node exists).
2. **The interrupt resource was replaced.**
   - **Cause:** `vmbus.sys`'s KMDF resource filter drops the line IRQ and asks for per-CPU *message* interrupts (MSI tokens), which this platform never grants.
   - **Fix:** patch `xor esi,esi; inc esi` to `xor esi,esi; nop`, which keeps the line IRQ and adds no MSIs.
3. **Bugcheck 0x7E: access violation in `winhv.sys`.**
   - **Cause:** its init failed silently and freed its per-VP tables. The trace showed the feature check `0x11720` requires CPUID 0x40000003 EAX bits 0-6, including AccessSyntheticTimerRegs.
4. **Bugcheck 0x5C (HAL_INITIALIZATION_FAILED) once bit 3 was advertised.**
   - **Cause:** the kernel moved its clock tick to synthetic timer 0 on SINT3 and never wrote SCONTROL.
   - **First fix:** SCONTROL now resets to enabled, as in KVM.
   - **Remaining problem:** a browser main loop cannot deliver a 64 Hz synthetic tick reliably, and the guest clock ran about 6x slow.
   - **Final fix:** bit 3 is not advertised (the HAL stays on the LAPIC/PIT), and `winhv.sys`'s check for it is patched instead.
5. **`VMBusHID` never opened the channel.**
   - **Cause:** it talks to its device with read/write IRPs, which is `vmbus.sys`'s named-pipe mode.
   - **Fix:** offer the channel with `chn_flags = 0x10` and pipe mode 4 (message).

After these fixes the guest negotiates VMBus 3.0, opens the channel and completes the synthhid handshake about 70 s into a cold boot.

## Proof

All runs were headless Edge driven over the DevTools protocol (`tools/cdp_run.py`), restoring a snapshot made in Hyper-V mode.

- **Taps through the real page:** browser mouse events become pointer handlers, then absolute HID reports.
  - A tap on the Calendar tile presses exactly that tile, then plays the app-launch turnstile.
  - A tap on the Phone tile presses the Phone tile.
- **Drags scroll the Start screen.**

## Coordinates

The page sends fractions of the whole guest screen (`canvas_x / canvas_width`, `canvas_y / canvas_height`).

This was checked with the process watcher (`EPROCESS` list walk):

- **Whole-screen fractions:** a tap at canvas (130, 600) of 1024x768 starts `Calendar.exe`.
- **480x800 scaling** (as `GraphicsDrivers\SoftGPU` suggested): the same tap started `KidZoneConfiguration`, the tile to the right.

## Live

The Hyper-V snapshot is on the live site (uploaded with `wrangler r2 object put`). Verified on
https://wpx.chinmaykabi.com with real page mouse events: a drag scrolls the Start screen, and a tap on the Calendar
tile starts `Calendar.exe` in the guest (process watcher over DevTools).

## Why apps quit (findings so far)

- **The Execution Manager kills slow launches.** `execmanserver.dll` (in `svchost`) runs a threadpool wait with a timeout. When it expires it files a WER hang report (`WerReportAddDump`, `WerReportSubmit`), then calls `TerminateProcess(app, 0x8004020E)`. This was found with a breakpoint on `ntdll!NtTerminateProcess` and an EBP stack walk.
- **Calendar quits on its own.** With that kill patched out in memory, `Calendar.exe` still exits with code 1 after about 12 s of guest time. Calendar is a CoreCLR/XAML app.
- **It is waiting, not computing.** Process-level CPU sampling shows it busy for about 20 s, then the guest 97-100% halted. Breakpoints on ntdll's wait syscalls, filtered to Calendar's CR3, show where it waits:
  - the UI thread sits in its message loop (`minuser`), right after an ALPC/COM call from `Windows.UI.Xaml` through `twinapi.appcore`;
  - the CLR worker threads wait on events.
- **So the activation or first-frame handshake with the shell never completes.**
- **Next steps:**
  - identify the COM server that call goes to;
  - identify what it waits for, likely a compositor or display callback that BasicDisplay/BasicRender never fires.

## Open problems

- **Apps start, then quit on their own.**
  - The process watcher shows the tapped app's process starting (for example `Calendar.exe`), then exiting by itself with code 1 after about 13 s.
  - The shell then replaces its Start host: `starthost.exe` exits with `0x8004020E` and a new one starts.
  - Input and app activation therefore work; something inside the app makes it give up.
  - Guest time dilation (`?timescale=0.25`) does not change this.
  - A 480x800 framebuffer (a VGA BIOS offering only 480x800 modes at 15 bpp and up) makes the shell draw nothing, with or without Hyper-V.
- **Hardware buttons** (Back, Start, Search, Power) are not wired up. A second synthetic HID device with consumer-control usages is the obvious route.
