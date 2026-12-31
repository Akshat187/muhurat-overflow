import test from "node:test";
import { DEMO_DATE } from "../src/api.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApi } from "../src/api.js";
import { createHandler } from "../src/lambda.js";
import { createDemoApi } from "../public/demo-engine.js";
import { STRINGS } from "../public/i18n.js";

const fill = (api) => {
  const poolId = api.state().pools[0].id;
  api.handle("POST", "/api/bookings", {
    vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12",
    category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000,
  });
  return poolId;
};
const toBackup = (api) => {
  const poolId = fill(api);
  api.handle("POST", "/api/reject", { poolId, artistId: "priya" });
  return poolId;
};

test("backup invited INVITED not confirmed; fee approval required 4500->4800", () => {
  const api = createApi({ mode: "test" });
  const poolId = toBackup(api);
  const p = api.state().pools[0];
  assert.equal(p.id, poolId);
  assert.equal(p.assignment.artist.id, "neha");
  assert.equal(p.assignment.phase, "INVITED");
  assert.equal(p.assignment.status, "awaiting_accept");
  assert.notEqual(p.status, "confirmed");
  assert.equal(p.assignment.feeApprovalRequired, true);
  assert.equal(p.assignment.feeApproval.previousFee, 4500);
  assert.equal(p.assignment.feeApproval.newFee, 4800);
  assert.deepEqual(p.assignment.feeApproval.previousSplit.map((x) => x.feeShare), [1500, 1500, 1500]);
  assert.deepEqual(p.assignment.split.map((x) => x.feeShare), [1600, 1600, 1600]);
  assert.deepEqual(p.assignment.split.map((x) => x.keeps), [8400, 8400, 8400]);
  assert.ok(api.state().trace.some((x) => x.event === "fee_approval_required"));
});

test("backup accept before fee approval = ACCEPTED pending, not CONFIRMED; approve then confirmed", () => {
  const api = createApi({ mode: "test" });
  const poolId = toBackup(api);
  let r = api.handle("POST", "/api/accept", { poolId, artistId: "neha" });
  assert.equal(r.body.assignment.status, "accepted_pending_fee_approval");
  assert.equal(r.body.assignment.phase, "ACCEPTED");
  assert.notEqual(r.body.status, "confirmed");
  // Snapshot/refresh preserves the pending state, never upgrades it.
  const restored = createApi({ snapshot: api.snapshot(), mode: "test" });
  assert.equal(restored.state().pools[0].assignment.status, "accepted_pending_fee_approval");
  assert.notEqual(restored.state().pools[0].status, "confirmed");
  r = api.handle("POST", "/api/approve-fee", { poolId });
  assert.equal(r.body.assignment.feeApproval.approved, true);
  assert.equal(r.body.assignment.status, "accepted");
  assert.equal(r.body.assignment.phase, "CONFIRMED");
  assert.equal(r.body.status, "confirmed");
  const events = api.state().trace.map((x) => x.event);
  assert.ok(events.includes("revised_fee_approved") && events.includes("assignment_confirmed"));
});

test("fee approval first, then backup accept confirms; per-salon approval needs all salons", () => {
  const api = createApi({ mode: "test" });
  const poolId = toBackup(api);
  let r = api.handle("POST", "/api/approve-fee", { poolId, vendorId: "demo-salon-a" });
  assert.equal(r.body.assignment.feeApproval.approved, false);
  r = api.handle("POST", "/api/approve-fee", { poolId, vendorId: "demo-salon-b" });
  assert.equal(r.body.assignment.feeApproval.approved, false);
  r = api.handle("POST", "/api/approve-fee", { poolId, vendorId: "demo-salon-c" });
  assert.equal(r.body.assignment.feeApproval.approved, true);
  assert.notEqual(r.body.status, "confirmed", "artist has not accepted yet");
  r = api.handle("POST", "/api/accept", { poolId, artistId: "neha" });
  assert.equal(r.body.assignment.phase, "CONFIRMED");
  assert.equal(r.body.status, "confirmed");
  // Outsider salon cannot approve.
  const api2 = createApi({ mode: "test" });
  const pool2 = toBackup(api2);
  const bad = api2.handle("POST", "/api/approve-fee", { poolId: pool2, vendorId: "demo-salon-x" });
  assert.equal(bad.status, 422);
  assert.equal(bad.body.error, "NOT_IN_POOL");
});

test("primary accept unchanged: no fee approval, straight to CONFIRMED", () => {
  const api = createApi({ mode: "test" });
  const poolId = fill(api);
  assert.equal(api.state().pools[0].assignment.feeApprovalRequired, false);
  const bad = api.handle("POST", "/api/approve-fee", { poolId });
  assert.equal(bad.body.error, "NO_FEE_APPROVAL");
  const r = api.handle("POST", "/api/accept", { poolId, artistId: "priya" });
  assert.equal(r.body.assignment.phase, "CONFIRMED");
  assert.equal(r.body.status, "confirmed");
});

test("duplicate accept and duplicate fee approval are idempotent, one assignment", () => {
  const api = createApi({ mode: "test" });
  const poolId = toBackup(api);
  api.handle("POST", "/api/accept", { poolId, artistId: "neha" });
  const traceLen = api.state().trace.length;
  let r = api.handle("POST", "/api/accept", { poolId, artistId: "neha" });
  assert.equal(r.status, 200);
  assert.equal(r.body.assignment.status, "accepted_pending_fee_approval");
  assert.equal(api.state().trace.length, traceLen, "no duplicate trace/assignment");
  api.handle("POST", "/api/approve-fee", { poolId });
  r = api.handle("POST", "/api/approve-fee", { poolId });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "confirmed");
  r = api.handle("POST", "/api/accept", { poolId, artistId: "neha" });
  assert.equal(r.body.assignment.phase, "CONFIRMED");
  assert.equal(api.state().pools.length, 1);
  assert.equal(api.state().pools[0].triggerCount, 1);
});

test("fourth salon blocked; existing salon cannot exceed slot; idempotent retry", () => {
  const api = createApi({ mode: "test" });
  // Pool has A+B; add a third distinct salon at 16:00 count 1, then a fourth.
  const admin = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "Admin", email: "admin@example.com", phone: "9800000009",
    password: "admin-password-1", area: "Hyderabad",
  }).body;
  const adminHeaders = { authorization: `Bearer ${admin.token}` };
  const fourthAccount = api.handle("POST", "/api/auth/register", {
    role: "salon", name: "Fourth Owner", email: "fourth@example.com", phone: "9822222222",
    password: "salon-password-1", area: "Sector 12", shopName: "Fourth Salon",
    dayRate: 6000, proofLink: "https://www.instagram.com/x",
  }).body;
  const third = "demo-salon-c";
  const fourth = fourthAccount.user.vendorId;
  assert.equal(api.handle("POST", `/api/vendors/${fourth}/terms/accept`, { accept: true }, { authorization: `Bearer ${fourthAccount.token}` }).status, 200);
  for (const [action, body] of [["request_identity", {}], ["verify_identity", { method: "video call", identityEvidenceRef: "id-check-test" }], ["verify_proof", { proofEvidenceRef: "https://instagram.com/testproof" }]])
    assert.equal(api.handle("POST", `/api/admin/vendors/${fourth}/verification`, { action, ...body }, adminHeaders).status, 200);
  assert.equal(api.handle("POST", `/api/vendors/${fourth}/approve`, {}, adminHeaders).status, 200);
  const book = (vendorId, count, key, headers = {}) => api.handle("POST", "/api/bookings", {
    vendorId, date: DEMO_DATE, area: "Sector 12", category: "party-makeup",
    slot: "16:00", count, pricePer: 5000, customerConsent: true, idempotencyKey: key,
  }, headers);
  assert.equal(book(third, 1, "third-1").status, 201);
  const blocked = book(fourth, 1, "fourth-1", { authorization: `Bearer ${fourthAccount.token}` });
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.error, "POOL_SALON_LIMIT");
  assert.equal(api.state().pools[0].counter, 5);
  // Idempotent retry of the same request does not add again.
  const retry = book(third, 1, "third-1");
  assert.equal(retry.body.duplicate, true);
  assert.equal(api.state().pools[0].counter, 5);
});

test("concurrent last-seat requests: one version wins, capacity stays 6/6", async () => {
  let saved = null;
  const persistence = {
    async load() { return saved; },
    async save(payload, expectedVersion) {
      const current = saved ? saved.version : null;
      if (current !== expectedVersion) {
        const e = new Error("conflict"); e.name = "ConditionalCheckFailedException"; throw e;
      }
      saved = { payload, version: expectedVersion === null ? 1 : expectedVersion + 1 };
    },
  };
  const event = (body) => ({
    rawPath: "/api/bookings", requestContext: { http: { method: "POST" } },
    headers: { "x-demo-session": "11111111-1111-4111-8111-111111111111" }, body: JSON.stringify(body),
  });
  const booking = {
    vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12",
    category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000,
  };
  const h1 = createHandler({ persistence, invokeBedrock: null });
  const h2 = createHandler({ persistence, invokeBedrock: null });
  await h1({ rawPath: "/api/state", requestContext: { http: { method: "GET" } }, headers: {} });
  const [r1, r2] = await Promise.all([
    h1(event({ ...booking, idempotencyKey: "race-1" })),
    h2(event({ ...booking, idempotencyKey: "race-2" })),
  ]);
  const statuses = [r1.statusCode, r2.statusCode].sort();
  assert.equal(statuses[0], 201, "one request succeeds");
  assert.ok(statuses[1] >= 400, "the other fails cleanly, no double-fill");
  const fresh = createHandler({ persistence, invokeBedrock: null });
  const state = JSON.parse((await fresh({
    rawPath: "/api/state", requestContext: { http: { method: "GET" } }, headers: {},
  })).body);
  assert.equal(state.pools[0].counter, 6);
  assert.equal(state.pools[0].triggerCount, 1);
  assert.equal(new Set(state.pools[0].bookings.map((x) => x.vendorId)).size, 3);
});

test("demo engine parity: backup fee approval flow", () => {
  const demo = createDemoApi();
  const poolId = demo.state().pools[0].id;
  demo.handle("POST", "/api/bookings", {
    vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12",
    slot: "16:00", count: 2, pricePer: 5000,
  });
  demo.handle("POST", "/api/reject", { poolId, artistId: "priya" });
  let p = demo.state().pools[0];
  assert.equal(p.assignment.phase, "INVITED");
  assert.equal(p.assignment.feeApprovalRequired, true);
  demo.handle("POST", "/api/accept", { poolId, artistId: "neha" });
  p = demo.state().pools[0];
  assert.equal(p.assignment.status, "accepted_pending_fee_approval");
  assert.notEqual(p.status, "confirmed");
  demo.handle("POST", "/api/approve-fee", { poolId });
  p = demo.state().pools[0];
  assert.equal(p.assignment.phase, "CONFIRMED");
  assert.equal(p.status, "confirmed");
});

test("UI strings: phase labels, fee approval, pool explanation, money note EN+HI", () => {
  for (const lang of ["en", "hi"]) {
    const s = STRINGS[lang];
    assert.match(s.assignStatus.awaiting_accept, /INVITED/);
    assert.match(s.assignStatus.accepted_pending_fee_approval, /ACCEPTED/);
    assert.match(s.assignStatus.accepted, /CONFIRMED/);
    assert.ok(s.poolExplain && s.feeApprovalTitle && s.approveFeeBtn);
    assert.ok(s.salonMoneyNote && s.paymentNotCollected && s.artistOfferSummary(6, 3));
    assert.ok(s.eventLabels.fee_approval_required && s.eventLabels.assignment_confirmed);
  }
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /poolExplain/);
  assert.match(html, /salonFeeApproval/);
  assert.match(html, /adminFeeApproval/);
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(js, /\/api\/approve-fee/);
  assert.match(js, /accepted_pending_fee_approval/);
});
