# Overview and Architecture

## What runs where

```
 Browser                                   Cloudflare (wpx.chinmaykabi.com)
 +--------------------------------+        +--------------------------------------+
 | index.html                     |  GET   | Worker "wpx-in-web"                  |
 |  - downloads snapshot parts    |------->|   /               site/index.html    |
 |    (gzip) and inflates them    |        |   /libv86.js ...  site/*             |
 |  - starts v86 (x86 -> WASM)    |        |   /state/*.gz     snapshot parts     |
 |  - v86 fetches disk chunks     |        |   /disk/disk-A-B.img  disk chunks    |
 |    on demand                   |        |          |                           |
 +--------------------------------+        |          v                           |
                                           |   R2 bucket "wpx-in-web"             |
                                           +--------------------------------------+
```

- **Emulator:** [v86](https://github.com/copy/v86) 0.5.494, an x86 emulator compiled to WebAssembly. It emulates a plain PC: BIOS, IDE disk, standard VGA, PS/2 input, ACPI.
- **Guest:** Windows Phone 8.1, a 32-bit **x86** build with the NT kernel (not ARM). It comes from the Windows Phone SDK emulator image.
- **Page:** one static `index.html` (no framework). A device frame around a 480x800 screen, a Windows Phone style loading animation, and a GitHub link.
- **Delivery:** the VM snapshot (RAM and device state) and the 10 GB disk are served from Cloudflare R2 by a small Worker.

## Why full-system emulation

The iOS 4.1 demo that inspired this project uses *userland* emulation: the open-source XNU kernel runs in WebAssembly and a small ARMv7 interpreter runs the iOS binaries, handing syscalls to that kernel. That is much lighter than booting a whole phone. It needs an open kernel. The Windows Phone NT kernel is closed, and the 8.1 userland is x86 with a large Win32 and graphics layer, so userland emulation is not practical here. Full-system emulation is. See [Background](Background-iOS-and-WP7).

## Repository layout

| Path | Purpose |
|---|---|
| `web/index.html` | The page |
| `web/server.py` | Local dev server (HTTP Range, same chunk URLs as the Worker) |
| `web/seabios.bin`, `web/vgabios.bin` | v86 BIOS files |
| `cloudflare/worker.js` | The Worker |
| `tools/` | VHD to raw conversion, partition parsing, QMP screenshots, upload scripts, DevTools-protocol checks |
| `docs/FINDINGS.md` | Original running notes (this wiki supersedes it) |

## Legal and hosting note

The Windows Phone image is Microsoft's software. The repo contains none of it (`.gitignore` blocks disk images). The hosted demo does serve it, over a `noindex` Worker. Treat the site as something that could be taken down.
