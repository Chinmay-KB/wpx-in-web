# Hosting on Cloudflare

Domain: **wpx.chinmaykabi.com**. One Worker plus one R2 bucket, no origin server.

## Pieces

| Piece | Name | Notes |
|---|---|---|
| R2 bucket | `wpx-in-web` | created for this project; other buckets on the account are untouched |
| Worker | `wpx-in-web` | source in `cloudflare/worker.js`; binding `BUCKET` to the R2 bucket |
| Custom domain | `wpx.chinmaykabi.com` | attached to the Worker; the zone `chinmaykabi.com` was already on Cloudflare |

R2 was chosen because **egress is free**, which matters for a 117 MB snapshot plus lazily fetched disk chunks.

## R2 layout

```
site/index.html, libv86.js, v86.wasm, seabios.bin, vgabios.bin
state/manifest.json
state/part-000.gz ... part-006.gz
disk/disk-<start>-<end>.img        (256 KiB each, non-zero chunks only)
```

## Worker routes

| Route | Behaviour |
|---|---|
| `/` and other static paths | `site/<path>` from R2 (`index.html` is `no-cache`) |
| `/state/manifest.json`, `/state/part-NNN.gz` | snapshot parts, plain files, cacheable for an hour |
| `/disk/disk-<a>-<b>.img` | the chunk from R2, or zeros if missing; immutable cache headers |
| `/robots.txt` | disallow all |
| `PUT /_u/<key>` | temporary upload route, header `x-upload-token` |

Every response carries `X-Robots-Tag: noindex, nofollow`.

## Uploading

The Worker has a token-protected upload route so large uploads can run in parallel over plain HTTPS without creating R2 S3 credentials. `tools/upload.py` uploads the site files, then the disk chunks (16 parallel connections); `tools/upload_state.py` uploads the gzip snapshot parts and manifest. The token is a Worker secret binding (`UPLOAD_TOKEN`) and is never committed. The route should be **removed** (redeploy the Worker without the secret) once an upload is finished.

Worker uploads are limited by request size, so the snapshot is split into 64 MiB parts.

## Deploying without Wrangler

The Worker was deployed through the Cloudflare API (multipart upload of the module plus bindings, then `PUT /accounts/{id}/workers/domains` to attach the hostname). `wrangler deploy` with an equivalent `wrangler.toml` (R2 binding named `BUCKET`) also works.

## Problems met

- **Python's default user agent is blocked** by Cloudflare (error 1010, HTTP 403), even with a valid token. Send a custom `User-Agent`.
- **Streaming several R2 objects through one Worker response got truncated** at about 90 MB. Serve objects individually. See [VM Snapshot and Disk Delivery](VM-Snapshot-and-Disk-Delivery).
- **Large single downloads were slow.** Compression (to 27%) and parallel part downloads fixed the first-load time.

## Costs

Storage is a few GB at most on R2. Reads are class B operations (a boot needs on the order of thousands of small disk chunk reads, well inside the free tier for light traffic). No egress charges.
