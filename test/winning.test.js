import test from "node:test";
import { DEMO_DATE } from "../src/api.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApi } from "../src/api.js";
import { createDemoApi, backendLooksUnreachable } from "../public/demo-engine.js";

test("backend trace: seq + user-facing activity label on every event, accept traced", () => {
  const api = createApi({ mode: "aws" });
  const r = api.handle("POST", "/api/bookings",
    { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 }, { "x-demo-session": "11111111-1111-4111-8111-111111111111" });
  assert.equal(r.body.triggered, true);
  api.handle("POST", "/api/accept", { poolId: r.body.pool.id, artistId: "priya" }, {});
  const st = api.handle("GET", "/api/state").body;
  assert.equal(st.backend.mode, "aws");
  assert.ok(st.backend.services.includes("DynamoDB"));
  assert.ok(st.trace.length >= 4);
  st.trace.forEach((x, i) => { assert.equal(x.seq, i + 1); assert.ok(x.service); assert.ok(x.at); });
  const events = st.trace.map((x) => x.event);
  assert.ok(events.includes("threshold_triggered_once"));
  assert.ok(events.includes("artist_accepted"));
  assert.match(st.trace.find((x) => x.event === "threshold_triggered_once").service, /Pool locked once at 6\/6/);
});

test("chat parse is traced as language-only", () => {
  const api = createApi();
  const r = api.handle("POST", "/api/parse", { text: "25 Dec 2 extra makeup Sector 12 4pm 5000 each" }, {});
  assert.equal(r.body.slot, "16:00");
  const ev = api.handle("GET", "/api/state").body.trace.find((x) => x.event === "chat_parsed");
  assert.ok(ev); assert.match(ev.service, /Message understood — local parser, rules decide/); assert.doesNotMatch(ev.service, /Bedrock|Brevo|Razorpay/i);
});

test("in-browser demo engine: judges can finish 4/6 -> 6/6 -> reject -> backup", () => {
  const demo = createDemoApi();
  let st = demo.handle("GET", "/api/state").body;
  assert.equal(st.backend.mode, "demo-browser");
  assert.equal(st.pools[0].counter, 4);
  const parsed = demo.handle("POST", "/api/parse", { text: "25 Dec 2 extra makeup Sector 12 4pm 5000 each" }).body;
  assert.equal(parsed.slot, "16:00"); assert.equal(parsed.count, 2);
  const r = demo.handle("POST", "/api/bookings",
    { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", slot: "16:00", count: 2, pricePer: 5000, idempotencyKey: "k1" }).body;
  assert.equal(r.triggered, true);
  assert.equal(r.pool.counter, 6);
  assert.deepEqual(r.pool.assignment.split.map((s) => s.feeShare), [1500, 1500, 1500]);
  assert.deepEqual(r.pool.assignment.split.map((s) => s.keeps), [8500, 8500, 8500]);
  const dup = demo.handle("POST", "/api/bookings",
    { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", slot: "16:00", count: 2, pricePer: 5000, idempotencyKey: "k1" }).body;
  assert.equal(dup.duplicate, true);
  demo.handle("POST", "/api/reject", { poolId: r.pool.id, artistId: "priya" });
  st = demo.handle("GET", "/api/state").body;
  assert.equal(st.pools[0].assignment.artist.id, "neha");
  assert.deepEqual(st.pools[0].assignment.split.map((s) => s.feeShare), [1600, 1600, 1600]);
  const events = st.trace.map((x) => x.event);
  for (const e of ["booking_added", "chat_parsed", "threshold_triggered_once", "artist_rejected", "backup_reassigned"])
    assert.ok(events.includes(e), e);
  // honest labelling: demo trace never claims live DynamoDB
  assert.ok(st.trace.every((x) => !/^DynamoDB/.test(x.service)));
});

test("demo engine vendor gate: pending blocked and approval needs real admin login", () => {
  const demo = createDemoApi();
  const joined = demo.handle("POST", "/api/vendors",
    { shopName: "Glow 2", ownerName: "Riya", area: "Sector 12", phone: "9812345678", type: "salon", dayRate: 6000, proofLink: "https://www.instagram.com/x" }).body;
  assert.equal(joined.vendor.status, "pending");
  assert.equal(joined.vendor.phoneMasked, "••••••5678");
  const blocked = demo.handle("POST", "/api/bookings",
    { vendorId: joined.vendor.id, date: DEMO_DATE, area: "Sector 12", slot: "16:00", count: 2, pricePer: 5000 });
  assert.equal(blocked.status, 422);
  assert.equal(demo.handle("POST", `/api/vendors/${joined.vendor.id}/approve`, {}).status, 401);
  assert.equal(demo.handle("POST", "/api/auth/login", { email: "x@example.com", password: "password-123" }).status, 503);
  const stillBlocked = demo.handle("POST", "/api/bookings",
    { vendorId: joined.vendor.id, date: DEMO_DATE, area: "Sector 12", slot: "16:00", count: 2, pricePer: 5000 });
  assert.equal(stillBlocked.status, 422);
});

test("submission package docs exist with honest limits + AI disclosure", () => {
  for (const f of ["docs/submission-writeup.md", "docs/demo-video-script.md", "docs/judge-checklist.md"]) {
    const s = readFileSync(new URL("../" + f, import.meta.url), "utf8");
    assert.ok(s.length > 400, f);
  }
  const w = readFileSync(new URL("../docs/submission-writeup.md", import.meta.url), "utf8");
  assert.match(w, /muhurat\.amplify\.app/);
  assert.match(w, /AI coding assistant/);
  assert.match(w, /Honest limits/);
});

test("demo fallback trigger: static-host answers switch, real domain errors do not", () => {
  // Amplify zip hosting with no backend: /api/state 404 (verified live),
  // other static hosts 403/405, SPA fallback 200 + HTML (body null here).
  for (const status of [403, 404, 405, 500, 503])
    assert.equal(backendLooksUnreachable("/api/state", status, null), true, String(status));
  assert.equal(backendLooksUnreachable("/api/state", 200, null), true);
  assert.equal(backendLooksUnreachable("/api/state", 200, { pools: [], vendors: [] }), false);
  // Real API domain errors must surface, not silently become demo mode.
  for (const status of [400, 409, 422])
    assert.equal(backendLooksUnreachable("/api/bookings", status, { error: "SLOT_FULL" }), false, String(status));
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /backendLooksUnreachable\(p, r\.status, d\)/);
  assert.match(app, /return demoCall\(p, body\);/); // first click replays in demo mode
});
