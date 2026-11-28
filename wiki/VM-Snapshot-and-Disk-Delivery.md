# VM Snapshot and Disk Delivery

Two things have to reach the browser: the **VM snapshot** (so it starts in seconds) and the **disk** (10 GB virtual, about 1.5 GB used).

## The snapshot

v86 can save and restore the whole machine state: `emulator.save_state()` returns an `ArrayBuffer`, restored through `initial_state`.

- Created by cold-booting with `?autosave=900` and posting the result to the dev server (`/state`).
- Size: **436,392,292 bytes** (about 416 MiB). It is mostly emulated RAM.
- Restoring it brings the Start screen up in seconds instead of about 8.5 minutes.

### Compression

Each 64 MiB piece is gzip-compressed (`tools/upload_state.py`):

| Part | Raw | Gzip | Ratio |
|---|---|---|---|
| 000 | 64 MiB | 3.4 MB | 5% |
| 001 | 64 MiB | 26.0 MB | 39% |
| 002 | 64 MiB | 23.3 MB | 35% |
| 003 | 64 MiB | 21.4 MB | 32% |
| 004 | 64 MiB | 23.8 MB | 36% |
| 005 | 64 MiB | 12.1 MB | 18% |
| 006 | 32.2 MiB | 7.4 MB | 22% |
| **Total** | **436,392,292** | **117,374,897** | **27%** |

The page fetches all parts in parallel, pipes each through `DecompressionStream("gzip")` into a pre-allocated `Uint8Array`, and drives the progress line from the compressed bytes received. `manifest.json` lists each part's key, raw size and compressed size.

### What went wrong first

The first design stored uncompressed parts and had the Worker stitch them into a single `/state.bin` response with a custom `ReadableStream`. Over HTTP the response **was truncated at 94,473,216 bytes** of 436,392,292 even though `Content-Length` promised the full size. The data in R2 was verified intact (part sizes added up exactly), so the Worker's streaming concatenation was the culprit. The browser then silently failed to restore, and v86 reported `running: false` with 0 instructions executed. Fix: serve each part as an ordinary file and assemble in the browser. A one-shot 436 MB download was also too slow.

### A bug the check caught

A snapshot downloaded from the live site was compared byte for byte (MD5) with the local file, which is how the truncation was found. Always compare the served bytes, not just the headers.

## The disk

`tools/upload.py` slices the disk into **256 KiB chunks** and uploads only the non-zero ones:

- 40,960 chunks scanned, **6,793 non-zero** chunks uploaded (about 1.7 GB).
- v86 requests `/disk/disk-<start>-<end>.img`. The Worker serves the stored chunk from R2, or a block of zeros if the chunk was never uploaded.
- Chunks are cacheable forever (`Cache-Control: public, max-age=31536000, immutable`).
- Only what the phone actually reads is downloaded, not the whole image.

## Consistency

The snapshot, the disk chunks and `baked.raw` must all come from the same baked disk. A snapshot restored against a different disk image would corrupt state. If the disk is ever rebuilt, retake the snapshot and re-upload both.
