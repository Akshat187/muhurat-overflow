// Local HTTP server. API behaviour lives in src/api.js so Lambda matches it.
import http from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi } from "./api.js";
import { RuleError } from "./rules.js";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "public");
const api = createApi();
const send = (res, code, body, type = "application/json", extra = {}) => {
  res.writeHead(code, {
    "content-type": type, "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer", "cache-control": "no-store",
    "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src https://www.google.com https://maps.google.com; connect-src 'self' https://www.google.com; base-uri 'none'; frame-ancestors 'none'",
    "x-frame-options": "DENY", ...extra,
  });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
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
      const result = await api.handleAsync(req.method, url.pathname, body, { ...req.headers, "x-source-ip": req.socket?.remoteAddress || "local" }, rawBody);
      if (result.backupArtifact && result.body?.backup) {
        // Independent local backup file, separate from in-memory state.
        const dir = process.env.BACKUP_DIR || join(root, "..", "backups");
        await mkdir(dir, { recursive: true });
        const file = join(dir, result.backupArtifact.fileName);
        await writeFile(file, result.backupArtifact.content);
        result.body.backup.storage = file;
        result.body.backup.independentStored = true;
      }
      return send(res, result.status, result.body, "application/json", result.headers || {});
    }
    if (req.method !== "GET") return send(res, 405, { error: "METHOD_NOT_ALLOWED", message: "Use GET" }, "application/json", { allow: "GET" });
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    if (file.includes("..")) return send(res, 400, "bad path", "text/plain");
    const data = await readFile(join(root, file));
    send(res, 200, data, { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".webp": "image/webp", ".png": "image/png" }[extname(file)] || "text/plain");
  } catch (e) {
    if (e instanceof RuleError) return send(res, 422, { error: e.code, message: e.message });
    if (e.code === "ENOENT") return send(res, 404, "not found", "text/plain");
    send(res, 500, { error: "INTERNAL", message: "Internal error" });
  }
});
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = process.env.PORT || 4173;
  server.listen(port, () => console.log(`Muhurat Overflow local: http://localhost:${port}`));
}
