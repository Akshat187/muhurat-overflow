// Local HTTP server. API behaviour lives in src/api.js so Lambda matches it.
import http from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createApi } from "./api.js";
import { RuleError } from "./rules.js";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "public");
const api = createApi();
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' https://sentineltrace.4.188.117.135.sslip.io https://checkout.razorpay.com; frame-src https://www.google.com https://maps.google.com https://api.razorpay.com https://checkout.razorpay.com; connect-src 'self' https://www.google.com https://sentineltrace.4.188.117.135.sslip.io https://api.razorpay.com https://lumberjack.razorpay.com; object-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
};
const STATIC_CACHE = new Set([".css", ".js", ".webp", ".png", ".svg", ".ico", ".woff2"]);
const send = (res, code, body, type = "application/json; charset=utf-8", extra = {}, cache = "no-store") => {
  res.writeHead(code, {
    "content-type": type, "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer", "cache-control": cache,
    "permissions-policy": "camera=(), microphone=(), geolocation=(self)",
    "content-security-policy": CSP,
    "x-frame-options": "DENY", ...extra,
  });
  res.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
};

export const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/healthz" || url.pathname.startsWith("/api/")) {
      let body = {}, rawBody = null;
      if (req.method === "POST") {
        const chunks = []; let size = 0;
        for await (const c of req) { chunks.push(c); size += c.length; if (size > 20000) throw new RuleError("TOO_BIG", "Body too large"); }
        rawBody = Buffer.concat(chunks);
        try { body = rawBody.length ? JSON.parse(rawBody.toString("utf8")) : {}; }
        catch { return send(res, 400, { error: "BAD_JSON", message: "Request was not valid JSON" }); }
      }
      const reqHeaders = { ...req.headers, "x-source-ip": req.socket?.remoteAddress || "local" };
      delete reqHeaders["x-scheduler"]; // never trust client-supplied scheduler header
      const apiPath = url.pathname === "/api/admin/backup" ? url.pathname + url.search : url.pathname;
      const result = await api.handleAsync(req.method, apiPath, body, reqHeaders, rawBody);
      if (result.backupArtifact && result.body?.backup) {
        // Independent local backup file, separate from in-memory state.
        const dir = process.env.BACKUP_DIR || join(root, "..", "backups");
        await mkdir(dir, { recursive: true });
        const file = join(dir, result.backupArtifact.fileName);
        await writeFile(file, result.backupArtifact.content);
        result.body.backup.storage = file;
        result.body.backup.independentStored = true;
      }
      return send(res, result.status, result.body, "application/json; charset=utf-8", result.headers || {}, "no-store");
    }
    if (req.method !== "GET") return send(res, 405, { error: "METHOD_NOT_ALLOWED", message: "Use GET" }, "application/json; charset=utf-8", { allow: "GET" });
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const full = resolve(root, file);
    if (file.includes("..") || (full !== root && !full.startsWith(root + sep)))
      return send(res, 400, "bad path", "text/plain; charset=utf-8");
    const ext = extname(file);
    const data = await readFile(full);
    const cache = STATIC_CACHE.has(ext) ? "public, max-age=3600" : "no-store";
    send(res, 200, data, MIME[ext] || "text/plain; charset=utf-8", {}, cache);
  } catch (e) {
    if (e instanceof RuleError) return send(res, 422, { error: e.code, message: e.message });
    if (e.code === "ENOENT") return send(res, 404, "not found", "text/plain; charset=utf-8");
    send(res, 500, { error: "INTERNAL", message: "Internal error" });
  }
});
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = process.env.PORT || 4173;
  server.listen(port, () => console.log(`Muhurat Overflow local: http://localhost:${port}`));
}
