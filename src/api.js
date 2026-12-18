// Shared API core: local HTTP server and AWS Lambda use exactly these handlers.
// Day 2 mapping: API Gateway -> Lambda -> DynamoDB. Local mapping: node:http -> memory.
import {
  CATEGORIES, RuleError, addBooking, cancelBooking, createStore, findVendors,
  approveRevisedFee, commitShare, payShareSimulation, setAvailability, joinVendor, parseChat, publicPool, publicVendor, respondAssignment,
  reviewVendor, runScheduledJobs, seedDemoVendors,
} from "./rules.js";
import { parseWithFallback } from "./aws-plan.js";
import { restoreStore, serializeStore } from "./persistence.js";
import { pushTrace } from "./trace.js";

export const DEMO_DATE = "2026-12-25";
const POST_ROUTES = new Set([
  "/api/bookings", "/api/bookings/cancel", "/api/seed", "/api/reset",
  "/api/vendors", "/api/vendors/find", "/api/parse", "/api/accept", "/api/reject", "/api/approve-fee", "/api/commit-share", "/api/pay-simulation", "/api/availability",
  "/api/jobs/run",
]);

export function createApi(options = {}) {
  let store;
  function seed() {
    store = seedDemoVendors(createStore());
    const base = { date: DEMO_DATE, area: "Sector 12", category: "party-makeup", pricePer: 5000, _today: "2026-12-17" };
    addBooking(store, { ...base, vendorId: "demo-salon-a", vendor: "Salon A (demo)", slot: "10:00", count: 2 }, "seed-a");
    addBooking(store, { ...base, vendorId: "demo-salon-b", vendor: "Salon B (demo)", slot: "13:00", count: 2 }, "seed-b");
  }
  if (options.snapshot) store = restoreStore(options.snapshot);
  else if (options.store) store = options.store;
  else seed();
  const bedrockOn = options.bedrock ?? process.env.USE_BEDROCK === "1";
  const state = () => ({
    mode: (options.mode || "local").startsWith("aws") ? "live-aws" : "demo",
    pools: [...store.pools.values()].map((p) => publicPool(p)),
    vendors: [...store.vendors.values()].map(publicVendor),
    trace: store.trace,
    backend: {
      mode: options.mode || "local",
      bedrock: bedrockOn, auth: false, payments: false, paymentSimulation: true,
      services: ["Amplify", "API Gateway", "Lambda", "DynamoDB",
        ...(bedrockOn ? ["Bedrock Nova Micro"] : []), "EventBridge Scheduler"],
    },
    categories: CATEGORIES, availability: store.availability || {}, artists: [{ id: "priya", name: "Priya (demo artist)", guaranteeFee: 4500 }, { id: "neha", name: "Neha (demo backup)", guaranteeFee: 4800 }],
    demoDate: DEMO_DATE,
  });

  function handle(method = "GET", path = "/", body = {}, headers = {}) {
    const verb = String(method).toUpperCase();
    try {
      if (path === "/healthz" || path === "/api/health") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        return ok(200, { ok: true, service: "muhurat-overflow" });
      }
      if (path === "/api/state") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        return ok(200, state());
      }
      const vendorReview = path.match(/^\/api\/vendors\/([^/]+)\/(approve|reject)$/);
      if (!POST_ROUTES.has(path) && !vendorReview)
        return ok(404, { error: "NOT_FOUND", message: "Route not found" });
      if (verb !== "POST") return methodNotAllowed(["POST"]);

      if (path === "/api/bookings/cancel")
        return ok(200, { pool: cancelBooking(store, body.poolId, body.vendorId), state: state() });
      if (path === "/api/seed") { seed(); return ok(200, state()); }
      if (path === "/api/reset") { store = seedDemoVendors(createStore()); return ok(200, state()); }
      if (path === "/api/bookings")
        return ok(201, addBooking(store, body, headers["idempotency-key"] || body.idempotencyKey));
      if (path === "/api/vendors/find")
        return ok(200, { vendors: findVendors([...store.vendors.values()], { budget: Number(body.budget) || 0, area: body.area || "" }) });
      if (path === "/api/vendors") return ok(201, { vendor: joinVendor(store, body), state: state() });
      if (vendorReview)
        return ok(200, { vendor: reviewVendor(store, decodeURIComponent(vendorReview[1]), vendorReview[2] === "approve"), state: state() });
      if (path === "/api/parse") {
        const parsed = parseWithFallback(body.text || "", body.modelOutput, parseChat);
        pushTrace(store, "chat_parsed", { source: parsed.source || "local-parser", slot: parsed.slot || null, count: parsed.count ?? null });
        return ok(200, parsed);
      }
      if (path === "/api/commit-share")
        return ok(200, commitShare(store, body.poolId, body.vendorId));
      if (path === "/api/pay-simulation")
        return ok(200, payShareSimulation(store, body.poolId, body.vendorId));
      if (path === "/api/availability")
        return ok(200, { ...setAvailability(store, body.artistId, body.date, body.slots), state: state() });
      if (path === "/api/approve-fee")
        return ok(200, approveRevisedFee(store, body.poolId, body.vendorId || null));
      if (path === "/api/accept" || path === "/api/reject")
        return ok(200, respondAssignment(store, body.poolId, body.artistId, path === "/api/accept"));
      if (path === "/api/jobs/run") {
        const now = body.now ? new Date(body.now) : new Date();
        if (Number.isNaN(now.getTime())) throw new RuleError("BAD_TIME", "now must be a valid ISO date-time");
        return ok(200, { jobs: runScheduledJobs(store, now), state: state() });
      }
      return ok(404, { error: "NOT_FOUND", message: "Route not found" });
    } catch (e) {
      if (e instanceof RuleError) return ok(e.code === "IDEMPOTENCY_CONFLICT" ? 409 : 422, { error: e.code, message: e.message });
      throw e;
    }
  }
  return {
    handle,
    state,
    seed,
    snapshot: () => serializeStore(store),
    restore: (snapshot) => { store = restoreStore(snapshot); },
    get store() { return store; },
  };
}
const ok = (status, body) => ({ status, body });
const methodNotAllowed = (allow) => ({ status: 405, body: { error: "METHOD_NOT_ALLOWED", message: `Use ${allow.join(", ")}` }, headers: { allow: allow.join(", ") } });
