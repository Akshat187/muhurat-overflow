// PR #14 production atomicity evidence: the manual-UPI deadline review is
// exercised through the real Lambda handler + conditional persistence, not
// only as synchronous domain calls. Invariants proven against the PERSISTED
// state (what a fresh Lambda instance would load):
//  1. A late review returns 409 AND its expiry mutation is persisted
//     (error-path state is not lost), exactly one refund, no payout.
//  2. Two concurrent Lambda handlers verifying one proof: one 200, one 409,
//     exactly one payout/audit/metric in persisted state (conditional-save
//     loser reloads and loses, never double-pays).
//  3. A conditional-save conflict on the first attempt is retried from a
//     fresh load: the discarded in-memory mutation cannot double-count
//     (one payout / one refund / one expiry audit after retry).
//  4. Same exactly-one-payout invariant in STORAGE_MODE=entity.
import test from "node:test";
import assert from "node:assert/strict";
import { createApi, DEMO_DATE } from "../src/api.js";
import { createHandler } from "../src/lambda.js";
import { submitManualUpiProof } from "../src/production.js";
import { approveRevisedFee, commitShare, addBooking, respondAssignment } from "../src/rules.js";
import { storeToEntityItems, entityItemsToStore } from "../src/entity-store.js";

const env = { MANUAL_UPI_ID: "test-pilot@upi", MANUAL_UPI_PAYEE_NAME: "Test Only" };
const admin = { id: "admin-atomicity", role: "admin" };
const dayMs = 24 * 3600e3;
const submitAt = new Date(new Date(DEMO_DATE + "T00:00:00Z").getTime() - 10 * dayMs);

// Confirmed pool + pending manual-UPI proof + a real admin session, seeded
// exactly as production state would be loaded by a fresh Lambda instance.
function seededState({ expired = false } = {}) {
  const api = createApi();
  const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
  commitShare(api.store, poolId, "demo-salon-a", { customerConsent: true });
  addBooking(api.store, {
    vendorId: "demo-salon-c", vendor: "Salon C (demo)", date: DEMO_DATE,
    area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000,
  }, "atomicity-c");
  respondAssignment(api.store, poolId, "priya", false);
  for (const v of ["demo-salon-a", "demo-salon-b", "demo-salon-c"])
    approveRevisedFee(api.store, poolId, v);
  respondAssignment(api.store, poolId, "neha", true);
  const pool = api.store.pools.get(poolId);
  assert.equal(pool.status, "confirmed");
  const share = pool.assignment.split.find((x) => x.vendorId === "demo-salon-a");
  const payment = submitManualUpiProof(api.store, admin, {
    poolId, vendorId: "demo-salon-a", amount: share.feeShare, amountPaise: share.feeShare * 100, utr: "ATOMICUTR123456",
  }, env, submitAt);
  if (expired) payment.verificationDeadlineAt = new Date(Date.now() - 3600e3).toISOString();
  const adminUser = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "Admin", email: "atomicity-admin@test.in", phone: "9811111140",
    area: "Madhapur", password: "password1234",
  }).body;
  assert.ok(adminUser.token);
  return { api, pool, payment, auth: { authorization: `Bearer ${adminUser.token}` } };
}

// Conditional persistence with DynamoDB semantics: save only succeeds when
// expectedVersion matches the stored version, else ConditionalCheckFailed.
// `conflictFirstSave` simulates losing the race to another writer whose
// write is not visible to us: our first save is rejected, nothing written.
function conditionalPersistence(seedPayload, { conflictFirstSave = false } = {}) {
  let saved = { payload: seedPayload, version: 1 };
  let saves = 0;
  return {
    get saved() { return saved; },
    get saves() { return saves; },
    async load() { return saved; },
    async save(payload, expected) {
      saves++;
      if (conflictFirstSave && saves === 1) {
        const e = new Error("conditional"); e.name = "ConditionalCheckFailedException"; throw e;
      }
      if (expected !== saved.version) {
        const e = new Error("conditional"); e.name = "ConditionalCheckFailedException"; throw e;
      }
      saved = { payload, version: saved.version + 1 };
    },
  };
}
const persisted = (persistence) => JSON.parse(persistence.saved.payload);
const review = (handler, paymentId, auth, decision = "verify") => handler({
  rawPath: "/api/payments/manual-upi/review",
  requestContext: { http: { method: "POST", sourceIp: "127.0.0.1" } },
  headers: auth, body: JSON.stringify({ paymentId, decision }),
}).then((r) => ({ status: r.statusCode, body: JSON.parse(r.body) }));

test("production: late review 409 expiry is persisted, one refund, no payout", async () => {
  const { api, pool, payment, auth } = seededState({ expired: true });
  const persistence = conditionalPersistence(api.snapshot());
  const handler = createHandler({ persistence, invokeBedrock: null, env });
  const res = await review(handler, payment.id, auth);
  assert.equal(res.status, 409);
  assert.equal(res.body.error, "VERIFICATION_DEADLINE_PASSED");
  // Persisted state (fresh-instance view), not just in-memory mutation:
  const state = persisted(persistence);
  const savedPayment = state.payments.find((p) => p.id === payment.id);
  assert.equal(savedPayment.status, "refund_pending");
  assert.equal(savedPayment.seatStatus, "released_refund_pending");
  assert.equal(new Map(state.pools).get(pool.id).status, "unfilled");
  assert.equal(state.refunds.filter((r) => r.paymentId === payment.id).length, 1);
  assert.equal(state.payouts.filter((x) => x.paymentId === payment.id).length, 0);
  assert.equal(state.audit.filter((a) => a.action === "manual_upi_verification_expired").length, 1);
  // Fresh handler: proof already closed, still exactly one refund/audit.
  const fresh = createHandler({ persistence, invokeBedrock: null, env });
  const again = await review(fresh, payment.id, auth);
  assert.equal(again.status, 409);
  assert.equal(again.body.error, "NOT_PENDING");
  const after = persisted(persistence);
  assert.equal(after.refunds.filter((r) => r.paymentId === payment.id).length, 1);
  assert.equal(after.audit.filter((a) => a.action === "manual_upi_verification_expired").length, 1);
  assert.equal(after.payouts.length, 0);
});

test("production: concurrent Lambda handlers verify once, exactly one payout persisted", async () => {
  const { api, payment, auth } = seededState();
  const persistence = conditionalPersistence(api.snapshot());
  // Two independent handler instances (two warm Lambdas) race the review.
  const h1 = createHandler({ persistence, invokeBedrock: null, env });
  const h2 = createHandler({ persistence, invokeBedrock: null, env });
  const results = await Promise.all([
    review(h1, payment.id, auth), review(h2, payment.id, auth),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(results.find((r) => r.status === 409).body.error, "NOT_PENDING");
  const state = persisted(persistence);
  assert.equal(state.payments.find((p) => p.id === payment.id).status, "paid_manual_upi");
  assert.equal(state.payouts.filter((x) => x.paymentId === payment.id).length, 1);
  assert.equal(state.audit.filter((a) => a.action === "manual_upi_verified").length, 1);
  assert.equal(state.metrics.manualUpiVerified, 1);
  assert.equal(state.refunds.length, 0);
});

test("production: conditional-save conflict retry cannot double-pay or double-expire", async () => {
  // Verify path: first save loses the race, handler reloads and retries;
  // the discarded first in-memory verify must not double-count.
  const ok = seededState();
  const p1 = conditionalPersistence(ok.api.snapshot(), { conflictFirstSave: true });
  const res1 = await review(createHandler({ persistence: p1, invokeBedrock: null, env }),
    ok.payment.id, ok.auth);
  assert.equal(res1.status, 200);
  assert.ok(p1.saves >= 2, "conflict was retried");
  const s1 = persisted(p1);
  assert.equal(s1.payouts.filter((x) => x.paymentId === ok.payment.id).length, 1);
  assert.equal(s1.metrics.manualUpiVerified, 1);
  assert.equal(s1.audit.filter((a) => a.action === "manual_upi_verified").length, 1);

  // Expiry path: same conflict on a late review; exactly one refund/audit.
  const late = seededState({ expired: true });
  const p2 = conditionalPersistence(late.api.snapshot(), { conflictFirstSave: true });
  const res2 = await review(createHandler({ persistence: p2, invokeBedrock: null, env }),
    late.payment.id, late.auth);
  assert.equal(res2.status, 409);
  assert.equal(res2.body.error, "VERIFICATION_DEADLINE_PASSED");
  assert.ok(p2.saves >= 2, "conflict was retried");
  const s2 = persisted(p2);
  assert.equal(s2.payments.find((p) => p.id === late.payment.id).status, "refund_pending");
  assert.equal(s2.refunds.filter((r) => r.paymentId === late.payment.id).length, 1);
  assert.equal(s2.audit.filter((a) => a.action === "manual_upi_verification_expired").length, 1);
  assert.equal(s2.payouts.length, 0);
});

test("production entity mode: concurrent verify persists exactly one payout", async () => {
  const { api, payment, auth } = seededState();
  const { items } = storeToEntityItems(api.store, { scope: "production" });
  let saved = { items, version: 1 };
  const persistence = {
    async load() { return null; },
    async save() { throw new Error("snapshot save must not run in entity mode"); },
    async loadEntities() { return saved; },
    async saveEntities(nextItems, expected) {
      if (expected !== saved.version) {
        const e = new Error("conditional"); e.name = "ConditionalCheckFailedException"; throw e;
      }
      saved = { items: nextItems, version: saved.version + 1 };
    },
  };
  const entityEnv = { ...env, STORAGE_MODE: "entity" };
  const h1 = createHandler({ persistence, invokeBedrock: null, env: entityEnv });
  const h2 = createHandler({ persistence, invokeBedrock: null, env: entityEnv });
  const results = await Promise.all([
    review(h1, payment.id, auth), review(h2, payment.id, auth),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const store = entityItemsToStore(saved.items);
  assert.equal(store.payments.find((p) => p.id === payment.id).status, "paid_manual_upi");
  assert.equal(store.payouts.filter((x) => x.paymentId === payment.id).length, 1);
  assert.equal(store.audit.filter((a) => a.action === "manual_upi_verified").length, 1);
});
