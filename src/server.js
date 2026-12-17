// Day 1 local API. Same handlers map to API Gateway + Lambda on Day 2; store maps to DynamoDB.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createStore, addBooking, respondAssignment, parseChat, publicPool, RuleError, CATEGORIES, seedDemoVendors, joinVendor, reviewVendor, publicVendor } from "./rules.js";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "public");
let store = createStore();
const DEMO_DATE = "2026-12-25";
function seed() {
  store = seedDemoVendors(createStore());
  addBooking(store, { vendorId: "demo-salon-a", vendor: "Salon A (demo)", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", slot: "10:00", count: 2, pricePer: 5000, _today: "2026-12-17" }, "seed-a");
  addBooking(store, { vendorId: "demo-salon-b", vendor: "Salon B (demo)", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", slot: "13:00", count: 2, pricePer: 5000, _today: "2026-12-17" }, "seed-b");
}
seed();
const state = () => ({ pools: [...store.pools.values()].map(p => publicPool(p)), vendors: [...store.vendors.values()].map(publicVendor), trace: store.trace, categories: CATEGORIES, demoDate: DEMO_DATE });
const send = (res, code, body, type = "application/json") => { res.writeHead(code, { "content-type": type, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" }); res.end(type === "application/json" ? JSON.stringify(body) : body); };

export const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/api/")) {
      let body = {};
      if (req.method === "POST") { let raw = ""; for await (const c of req) { raw += c; if (raw.length > 20000) throw new RuleError("TOO_BIG", "Body too large"); } body = raw ? JSON.parse(raw) : {}; }
      if (url.pathname === "/api/state") return send(res, 200, state());
      if (url.pathname === "/api/seed") { seed(); return send(res, 200, state()); }
      if (url.pathname === "/api/reset") { store = seedDemoVendors(createStore()); return send(res, 200, state()); }
      if (url.pathname === "/api/bookings") return send(res, 201, addBooking(store, body, req.headers["idempotency-key"] || body.idempotencyKey));
      if (url.pathname === "/api/vendors" && req.method === "POST") return send(res, 201, { vendor: joinVendor(store, body), state: state() });
      const vm = url.pathname.match(/^\/api\/vendors\/([^/]+)\/(approve|reject)$/);
      if (vm && req.method === "POST") return send(res, 200, { vendor: reviewVendor(store, decodeURIComponent(vm[1]), vm[2] === "approve"), state: state() });
      if (url.pathname === "/api/parse") return send(res, 200, parseChat(body.text || ""));
      if (url.pathname === "/api/accept" || url.pathname === "/api/reject")
        return send(res, 200, respondAssignment(store, body.poolId, body.artistId, url.pathname === "/api/accept"));
      return send(res, 404, { error: "NOT_FOUND" });
    }
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    if (file.includes("..")) return send(res, 400, "bad path", "text/plain");
    const data = await readFile(join(root, file));
    send(res, 200, data, { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" }[extname(file)] || "text/plain");
  } catch (e) {
    if (e instanceof RuleError) return send(res, 422, { error: e.code, message: e.message });
    if (e.code === "ENOENT") return send(res, 404, "not found", "text/plain");
    send(res, 500, { error: "INTERNAL", message: String(e.message || e) });
  }
});
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = process.env.PORT || 4173;
  server.listen(port, () => console.log(`Muhurat Overflow local: http://localhost:${port}`));
}
