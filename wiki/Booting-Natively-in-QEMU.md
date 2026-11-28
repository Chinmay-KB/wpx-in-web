# Booting Natively in QEMU

Before touching the browser, the image was booted in a normal desktop QEMU to see whether generic PC hardware is enough. It is.

## Setup

- QEMU for Windows build `20260811` from qemu.weilnetz.de (system emulators `qemu-system-x86_64` and `qemu-system-i386`).
- No hypervisor acceleration (it needs admin rights), so everything ran under TCG (software emulation).
- Headless: `-display none`, with screenshots taken over **QMP** (`screendump`) and read from disk.

```
qemu-system-x86_64 -machine pc -cpu Nehalem -smp 2 -m 1024 -accel tcg,thread=multi
  -drive file=flash.raw,format=raw,if=ide,snapshot=on  -vga std  -display none
  -qmp tcp:127.0.0.1:4455,server=on,wait=off
```

`snapshot=on` sends writes to a temporary overlay so the image stays untouched.

## What happens

1. About 45 s: the Windows boot logo.
2. First boot only: a Data Sense screen, then "A few more apps still need to finish installing".
3. The real Windows Phone 8.1 Start screen: Phone ("Fake GSM Network"), Messaging, Internet Explorer, Mail, Store, Music, Xbox, Office, OneNote, People, Calendar, Kid's Corner.

The screen is **1024x768**: the phone UI occupies the left 480 pixels, the rest is black.

No Hyper-V device emulation was needed for any of this: emulated IDE, standard VGA and a generic CPU were enough.

## Baking first-run setup into the disk

First-run setup takes minutes, and with `snapshot=on` it repeats on every boot. So it was run once on a **copy** of the image without `snapshot=on` (`baked.raw`), then used as the disk for everything after.

- The first-run setup **completed with `-smp 2`**.
- With `-smp 1` the first run sat on the Data Sense step for 10+ minutes with the guest apparently idle. It is not certain whether that was a real hang or just idle; the bake was simply done with 2 CPUs.
- The baked image then boots to the Start screen on 1 CPU in under 4 minutes.

## Matching v86's limits

v86 has no SMP, no SSSE3/SSE4, no HPET. The baked image was tested with `-smp 1 -cpu Nehalem,-ssse3,-sse4.1,-sse4.2,-popcnt,-x2apic,-aes,-pclmulqdq,-xsave,-avx -machine pc,hpet=off` and boots to the Start screen. So those limits do **not** block v86.

## Screenshots can mislead

Many early conclusions came from a single screenshot. An unchanging screen turned out to mean an **idle guest**, not a frozen one. See [Dead Ends and Corrections](Dead-Ends-and-Corrections). Use frame hashes over time and the instruction counter instead.
