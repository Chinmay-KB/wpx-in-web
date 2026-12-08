# Open Problems and Next Steps

In rough priority order.

## 1. Input (blocks "open an app")

Taps do nothing; dragging scrolls. Most likely cause: a relative PS/2 mouse with no visible cursor. Try, in order:

1. Absolute pointing emulated on relative motion: clamp the guest pointer to a corner, move by a calibrated number of counts, then click.
2. A minimal VMBus plus synthetic HID device.
3. Disk modifications to enable another input path.

Details in [Input](Input-Why-Taps-Do-Not-Work).

## 2. Frame rate

About 1.3-1.6 screen updates per second while scrolling. The guest draws its UI in software, and about 40% of host CPU goes into v86's slow emulation of SSE vector instructions. Options, without changing what the phone shows:

- inline WebAssembly SIMD for SSE in a v86 fork (about 1.5-2x);
- warming the JIT behind the loading screen;
- longer term, a WebGPU-backed virtual GPU.

Details in [Performance and Frame Rate](Performance-and-Frame-Rate).

## 3. Smaller improvements

- The loading screen waits for the first non-black frame; add a clear error state if the snapshot download fails.
- Show real progress for the disk chunks used after the snapshot loads.
- Verify behaviour in Safari and Firefox (the page uses `DecompressionStream`, available in Chrome 80+, Safari 16.4+, Firefox 113+).
- Remove the temporary upload route from the Worker when uploads are done.
- Retake the snapshot after any change to the disk image, and re-upload both.
- Scale or crop the 1024x768 emulated screen to the phone area more precisely (the page shows the left 480 pixels).

## 4. Other versions

- **Windows Phone 7.8:** the SDK update adds 7.8 emulator images (512 MB and 256 MB, build 8858). It needs SDK 7.1 or 8.0 installed first. Not pursued because 8.1 was available. See [Background](Background-iOS-and-WP7).
- **Windows Phone 8.0:** not tried.

## 5. Housekeeping

- Everything in this wiki's measurements came from one test machine and headless Edge. Re-measure in real browsers on a few machines.
- The bake and snapshot steps are manual; a script would make them repeatable.
