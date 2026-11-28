# Reproducing the Build

You need a Windows machine with the Windows Phone SDK 8.1 (for the image), Python 3.12, QEMU for Windows, Node.js (for the v86 npm package) and, for hosting, a Cloudflare account with R2.

## 1. Get the image

Copy `flash.vhd` from `C:\Program Files (x86)\Microsoft SDKs\Windows Phone\v8.1\Emulation\Images\`.

## 2. Convert to a raw disk

```
python tools/vhd2raw.py flash.vhd flash.raw
```

This writes a sparse 10 GB raw image. (`qemu-img` also works if it supports files over 2 GiB.)

## 3. Bake first-run setup (QEMU, once)

Work on a copy (`baked.raw`) and **do not** use `snapshot=on`, so the setup is saved:

```
qemu-system-i386 -machine pc,hpet=off -cpu Nehalem -smp 2 -m 1024 -accel tcg,thread=multi
  -drive file=baked.raw,format=raw,if=ide -vga std -display none
  -qmp tcp:127.0.0.1:4456,server=on,wait=off
```

Take screenshots with `tools/qmp.py`; wait until the Start screen (about 8 minutes). Shut down with the QMP `quit` command so the disk is flushed.

## 4. Create the snapshot

```
cd web && npm install v86 --ignore-scripts
set WPX_DISK=baked.raw & set WPX_OUT=out & python server.py
```

Open `http://127.0.0.1:8000/?autosave=900` in a browser (headless works). After 900 seconds the page saves the VM state and posts it to `out/state.bin` (about 436 MB). Check the log in `out/page.log` for `state saved`.

## 5. Test locally

Open `http://127.0.0.1:8000/` with a `state/manifest.json` present, or without one (the page falls back to `/state.bin`). The dev server serves the same `/disk/disk-<a>-<b>.img` URLs as the Worker.

## 6. Host

1. Create an R2 bucket.
2. Deploy `cloudflare/worker.js` with an R2 binding named `BUCKET` and a secret `UPLOAD_TOKEN`; attach your domain.
3. Stage the site files (`index.html`, `libv86.js`, `v86.wasm`, `seabios.bin`, `vgabios.bin`) in one folder.
4. Upload:
   ```
   python tools/upload.py https://your.domain token.txt baked.raw out/state.bin site-stage
   python tools/upload_state.py https://your.domain token.txt out/state.bin
   ```
   (`upload.py` also uploads the raw snapshot parts; the gzip parts from `upload_state.py` are what the page uses.)
5. Remove the `UPLOAD_TOKEN` binding (redeploy) when finished.

## 7. Check it like a user

```
msedge --headless=new --remote-debugging-port=9333 --window-size=1400,900 https://your.domain/
python tools/cdp_check.py 9333 shots 10,30,60 1400 900
python tools/cdp_perf.py 9333
```

Hash the screenshots over time and read `running` and the instruction counter; do not trust one frame.
