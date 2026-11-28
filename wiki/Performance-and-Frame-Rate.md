# Performance and Frame Rate

The demo is slow. This page records what was measured and why.

## Measurements

`tools/cdp_perf.py` attaches to headless Edge on the live page, counts how often the guest repaints the canvas (`putImageData` calls) and reads v86's instruction counter, first idle, then while dragging the Start screen with the mouse.

| State | Instructions per second | Screen updates per second |
|---|---|---|
| Idle | 2.6 M | 0 |
| Dragging | 89.4 M | 1.3 |
| Idle again | 147.9 M | 2.3 |

(The last row stayed high while the guest finished settling after the drag.)

## Reading the numbers

- **Idle is cheap:** about 3 M instructions per second and nothing drawn. This is why an unchanging screen is *not* a frozen guest.
- **Under load the emulator is flat out:** 90-150 M instructions per second is about the ceiling v86 reaches on the test machine.
- Yet it produces only **1-2 screen updates per second**, so one frame costs tens of millions of guest instructions.

## Why a frame is so expensive

There is no GPU in the emulated machine. Windows Phone composes and rasterizes its whole interface **in software**, at 1024x768 with 32-bit colour, and v86 has to emulate every instruction of that work. Page-level tweaks cannot change this; it is a property of emulating a modern UI stack without graphics hardware.

For comparison, native QEMU (TCG) took about 3-4 minutes to reach the Start screen versus about 8.5 minutes in v86, roughly 2-3x slower.

## Ideas, none tried yet

| Idea | Expected effect | Risk |
|---|---|---|
| Lower the guest display resolution (for example 480x800) by changing the display driver or registry settings in the baked disk | fewer pixels to draw, perhaps 2x | needs offline registry edits and a re-baked snapshot |
| Lower colour depth | fewer bytes per pixel | WP's driver may not offer it |
| Reduce animation work (fewer live tiles, transitions) | fewer frames needed | needs input to change settings, or offline edits |
| Run v86 in a Web Worker | keeps the page responsive | does not make the guest faster |
| A faster x86 emulator (QEMU-WASM with a better JIT) | maybe faster | a large build and integration effort |
| Streaming frames from a native emulator | smooth | no longer "running in the browser" |

## What to measure next time

Always record instructions per second **and** screen updates per second, idle and under load, plus the browser and machine used. The numbers above came from headless Edge on a single test machine.
