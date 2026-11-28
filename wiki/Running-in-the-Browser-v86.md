# Running in the Browser (v86)

[v86](https://github.com/copy/v86) is an x86 emulator that translates guest code to WebAssembly at runtime. Its own docs say Windows Vista and newer need ACPI and at least 512 MB, and the source supports PAE, NX (EFER.NXE) and SSE3, which Windows Phone's NT kernel needs.

## Configuration that works

```js
new V86({
  wasm_path: "v86.wasm",
  memory_size: 1024 * 1024 * 1024,
  vga_memory_size: 32 * 1024 * 1024,
  screen_container: document.getElementById("screen_container"),
  bios: { url: "seabios.bin" },
  vga_bios: { url: "vgabios.bin" },
  hda: { url: "/disk/disk.img", async: true, size: 10737418240,
         fixed_chunk_size: 262144, use_parts: true },
  initial_state: { buffer: snapshotArrayBuffer },   // omitted for a cold boot
  acpi: true,
  autostart: true,
});
```

- The npm package `v86` ships prebuilt `libv86.js` and `v86.wasm`; no Rust or Emscripten toolchain is needed.
- `use_parts: true` with `fixed_chunk_size` makes v86 fetch the disk as files named `disk-<start>-<end>.img` (here 256 KiB each). See [VM Snapshot and Disk Delivery](VM-Snapshot-and-Disk-Delivery).

## Cold boot timeline (headless Edge)

| Time | What is on screen |
|---|---|
| about 40 s | Windows boot logo |
| 40-500 s | black gaps and boot progress (frames change) |
| about 520 s | the Start screen; after this the screen is static because the guest is idle |

Measured by hashing a screenshot every 20 s. A cold boot is roughly 8.5 minutes, which is why a snapshot matters.

## Page behaviour

- By default the page downloads the snapshot, then starts v86 with `initial_state`. `?cold=1` forces a cold boot. `?autosave=N` cold-boots and saves a snapshot after N seconds (used to create the snapshot). `?debug=1` posts screenshots/logs back to a dev server.
- The loading screen hides itself when the guest draws its first non-black frame. A hidden probe canvas samples the screen for lit pixels.
- The page scales the 512x832 device to the window with a CSS variable and `transform: scale()`.

## Testing without a human

The live site cannot post screenshots back, so `tools/cdp_check.py` drives headless Edge through the DevTools protocol (`--remote-debugging-port`), captures screenshots on a schedule and reads `window.emulator` (`is_running()`, `get_instruction_counter()`). `tools/cdp_perf.py` measures speed while dragging. Both need `pip install websocket-client`.

## Gotchas hit along the way

- Headless `--screenshot` with a live emulator never finishes if `--virtual-time-budget` is used; use the DevTools protocol instead.
- `Invoke-WebRequest` cannot set a `Range` header in Windows PowerShell 5.1; use `curl.exe`.
- Cloudflare blocks Python's default `Python-urllib` user agent with **error 1010** (HTTP 403). Upload scripts send a custom `User-Agent`.
