// wpx-in-web Worker: serves the site, disk chunks and VM snapshot from one R2 bucket.
//
// R2 layout (binding BUCKET):
//   site/<path>                       static files (index.html, libv86.js, v86.wasm, ...)
//   disk/disk-<start>-<end>.img       fixed-size disk chunks; missing chunks are all zeros
//   state/manifest.json               {"size": N, "parts": ["state/part-000", ...]}
//   state/part-NNN                    snapshot split into parts (Worker upload limit)
//
// Temporary upload route (only while UPLOAD_TOKEN is bound):
//   PUT /_u/<key>   header x-upload-token: <token>
//
// All responses carry X-Robots-Tag: noindex.

const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  wasm: "application/wasm",
  json: "application/json",
  bin: "application/octet-stream",
  png: "image/png",
  txt: "text/plain; charset=utf-8",
  css: "text/css; charset=utf-8",
};

function withHeaders(res, extra = {}) {
  const h = new Headers(res.headers);
  h.set("X-Robots-Tag", "noindex, nofollow");
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}

function text(status, body) {
  return withHeaders(new Response(body, { status }), { "Content-Type": TYPES.txt });
}

function streamParts(env, parts) {
  let i = 0;
  let reader = null;
  return new ReadableStream({
    async pull(controller) {
      for (;;) {
        if (!reader) {
          if (i >= parts.length) return controller.close();
          const obj = await env.BUCKET.get(parts[i++]);
          if (!obj) return controller.error(new Error("missing part " + parts[i - 1]));
          reader = obj.body.getReader();
        }
        const { done, value } = await reader.read();
        if (done) { reader = null; continue; }
        return controller.enqueue(value);
      }
    },
    cancel() { if (reader) reader.cancel(); },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname);

    // --- temporary upload route ---
    if (path.startsWith("/_u/")) {
      if (!env.UPLOAD_TOKEN || request.headers.get("x-upload-token") !== env.UPLOAD_TOKEN) {
        return text(403, "forbidden");
      }
      if (request.method !== "PUT") return text(405, "method not allowed");
      const key = path.slice(4);
      if (!/^(site|disk|state)\/[A-Za-z0-9._\/-]+$/.test(key) || key.includes("..")) {
        return text(400, "bad key");
      }
      await env.BUCKET.put(key, request.body, {
        httpMetadata: { contentType: TYPES[key.split(".").pop()] || TYPES.bin },
      });
      return text(200, "ok " + key);
    }

    if (request.method !== "GET" && request.method !== "HEAD") return text(405, "method not allowed");

    if (path === "/robots.txt") return text(200, "User-agent: *\nDisallow: /\n");

    // --- VM snapshot parts, served as plain files (the page assembles them) ---
    const sm = path.match(/^\/state\/(manifest\.json|part-\d{3}(?:\.gz)?)$/);
    if (sm) {
      const obj = await env.BUCKET.get("state/" + sm[1]);
      if (!obj) return text(404, "not found");
      return withHeaders(new Response(request.method === "HEAD" ? null : obj.body, {
        headers: {
          "Content-Type": sm[1].endsWith(".json") ? TYPES.json : TYPES.bin,
          "Content-Length": String(obj.size),
          "Cache-Control": "public, max-age=3600",
        },
      }));
    }

    // --- VM snapshot (streamed from parts; truncates on large bodies, kept for reference) ---
    if (path === "/state.bin") {
      const m = await env.BUCKET.get("state/manifest.json");
      if (!m) return text(404, "no snapshot");
      const { size, parts } = await m.json();
      return withHeaders(
        new Response(request.method === "HEAD" ? null : streamParts(env, parts), {
          headers: { "Content-Type": TYPES.bin, "Content-Length": String(size), "Cache-Control": "public, max-age=3600" },
        })
      );
    }

    // --- disk chunks; missing chunks are zeros ---
    const dm = path.match(/^\/disk\/disk-(\d+)-(\d+)\.img$/);
    if (dm) {
      const len = Number(dm[2]) - Number(dm[1]);
      if (!(len > 0 && len <= 4 * 1024 * 1024 && len % 512 === 0)) return text(400, "bad chunk");
      const obj = await env.BUCKET.get(path.slice(1));
      const headers = { "Content-Type": TYPES.bin, "Cache-Control": "public, max-age=31536000, immutable" };
      if (obj) return withHeaders(new Response(request.method === "HEAD" ? null : obj.body, { headers: { ...headers, "Content-Length": String(obj.size) } }));
      return withHeaders(new Response(request.method === "HEAD" ? null : new Uint8Array(len), { headers: { ...headers, "Content-Length": String(len) } }));
    }

    // --- static site ---
    const rel = path === "/" ? "index.html" : path.slice(1);
    if (rel.includes("..") || !/^[A-Za-z0-9._\/-]+$/.test(rel)) return text(404, "not found");
    const obj = await env.BUCKET.get("site/" + rel);
    if (!obj) return text(404, "not found");
    const ext = rel.split(".").pop();
    return withHeaders(new Response(request.method === "HEAD" ? null : obj.body, {
      headers: {
        "Content-Type": TYPES[ext] || TYPES.bin,
        "Content-Length": String(obj.size),
        "Cache-Control": ext === "html" ? "no-cache" : "public, max-age=3600",
      },
    }));
  },
};
