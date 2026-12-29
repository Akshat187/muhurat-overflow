import test from "node:test";
import assert from "node:assert/strict";
import { createApi, DEMO_DATE } from "../src/api.js";
import { submitManualUpiProof, reviewManualUpiProof } from "../src/production.js";
import { approveRevisedFee, commitShare, addBooking, respondAssignment } from "../src/rules.js";

// Step 2 (ChatGPT strict review P1): reviewManualUpiProof must enforce the
// verification deadline itself, not rely on the scheduler having run.
const env = { MANUAL_UPI_ID: "test-pilot@upi", MANUAL_UPI_PAYEE_NAME: "Test Only" };
const admin = { id: "admin-step2", role: "admin" };
const dayMs = 24 * 3600e3;
const submitAt = new Date(new Date(DEMO_DATE + "T00:00:00Z").getTime() - 10 * dayMs);

function confirmedPoolWithProof() {
  const api = createApi();
  const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
  commitShare(api.store, poolId, "demo-salon-a", { customerConsent: true });
  addBooking(api.store, {
    vendorId: "demo-salon-c", vendor: "Salon C (demo)", date: DEMO_DATE,
    area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000,
  }, "step2-c");
  respondAssignment(api.store, poolId, "priya", false);
  approveRevisedFee(api.store, poolId, "demo-salon-a");
  approveRevisedFee(api.store, poolId, "demo-salon-b");
  approveRevisedFee(api.store, poolId, "demo-salon-c");
  respondAssignment(api.store, poolId, "neha", true);
  const pool = api.store.pools.get(poolId);
  assert.equal(pool.status, "confirmed");
  const share = pool.assignment.split.find((x) => x.vendorId === "demo-salon-a");
  const payment = submitManualUpiProof(api.store, admin, {
    poolId, vendorId: "demo-salon-a", amount: share.feeShare, utr: "STEP2UTR123456",
  }, env, submitAt);
  assert.equal(payment.status, "manual_upi_pending_verification");
  return { api, pool, payment };
}

test("before deadline: approve verifies once; double approval refused, one payout", () => {
  const { api, payment } = confirmedPoolWithProof();
  const before = new Date(new Date(payment.verificationDeadlineAt).getTime() - 3600e3);
  const reviewed = reviewManualUpiProof(api.store, admin,
    { paymentId: payment.id, decision: "verify" }, before);
  assert.equal(reviewed.status, "paid_manual_upi");
  assert.equal(reviewed.seatStatus, "verified");
  assert.equal(api.store.payouts.filter((x) => x.paymentId === payment.id).length, 1);
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, before),
    (e) => e.code === "NOT_PENDING");
  assert.equal(api.store.payouts.filter((x) => x.paymentId === payment.id).length, 1);
});

test("after deadline, scheduler not run: approve refused, seat released, no payout", () => {
  const { api, pool, payment } = confirmedPoolWithProof();
  const after = new Date(new Date(payment.verificationDeadlineAt).getTime() + 3600e3);
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, after),
    (e) => e.code === "VERIFICATION_DEADLINE_PASSED");
  assert.notEqual(payment.status, "paid_manual_upi");
  assert.equal(payment.status, "refund_pending");
  assert.equal(payment.seatStatus, "released_refund_pending");
  assert.ok(payment.verificationExpiredAt);
  assert.equal(pool.status, "unfilled");
  assert.deepEqual(pool.unfilledDetails.expiredUnverifiedPaymentIds, [payment.id]);
  assert.equal(api.store.payouts.filter((x) => x.paymentId === payment.id).length, 0);
  assert.equal(api.store.refunds.some((x) => x.paymentId === payment.id && x.status === "refund_pending"), true);
});

test("after deadline: reject also expires instead of a misleading resubmit state", () => {
  const { api, payment } = confirmedPoolWithProof();
  const after = new Date(new Date(payment.verificationDeadlineAt).getTime() + 60e3);
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "reject" }, after),
    (e) => e.code === "VERIFICATION_DEADLINE_PASSED");
  assert.equal(payment.seatStatus, "released_refund_pending");
  assert.equal(api.store.payouts.length, 0);
});

test("cancelled/unfilled pool: approve refused before deadline, no payout", () => {
  for (const status of ["cancelled", "unfilled", "released"]) {
    const { api, pool, payment } = confirmedPoolWithProof();
    pool.status = status;
    assert.throws(
      () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, submitAt),
      (e) => e.code === "POOL_NOT_CONFIRMED", status);
    assert.equal(payment.status, "manual_upi_pending_verification");
    assert.equal(api.store.payouts.length, 0);
  }
});

test("share mismatch: approve refused when pool share no longer matches amount", () => {
  const { api, pool, payment } = confirmedPoolWithProof();
  pool.assignment.split = pool.assignment.split.map((x) => x.vendorId === "demo-salon-a" ? { ...x, feeShare: x.feeShare + 100 } : x);
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, submitAt),
    (e) => e.code === "SHARE_MISMATCH");
  assert.equal(payment.status, "manual_upi_pending_verification");
  assert.equal(api.store.payouts.length, 0);
});

test("edge: exact deadline instant is already expired", () => {
  const { api, payment } = confirmedPoolWithProof();
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" },
      new Date(payment.verificationDeadlineAt)),
    (e) => e.code === "VERIFICATION_DEADLINE_PASSED");
  assert.equal(api.store.payouts.length, 0);
});

test("edge: missing/invalid deadline fails closed for approve, reject still works", () => {
  for (const bad of [null, "not-a-date"]) {
    const { api, payment } = confirmedPoolWithProof();
    payment.verificationDeadlineAt = bad;
    assert.throws(
      () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, submitAt),
      (e) => e.code === "VERIFICATION_DEADLINE_MISSING", String(bad));
    assert.equal(payment.status, "manual_upi_pending_verification");
    assert.equal(api.store.payouts.length, 0);
    const rejected = reviewManualUpiProof(api.store, admin,
      { paymentId: payment.id, decision: "reject" }, submitAt);
    assert.equal(rejected.status, "manual_upi_rejected");
  }
});

test("edge: conflicting verify+reject decision refused, proof untouched", () => {
  const { api, payment } = confirmedPoolWithProof();
  assert.throws(
    () => reviewManualUpiProof(api.store, admin,
      { paymentId: payment.id, approve: true, decision: "reject" }, submitAt),
    (e) => e.code === "BAD_DECISION");
  assert.equal(payment.status, "manual_upi_pending_verification");
  assert.equal(api.store.payouts.length, 0);
});

test("edge: late review expires all overdue proofs; gone pool closes proof", () => {
  const { api, pool, payment } = confirmedPoolWithProof();
  const shareB = pool.assignment.split.find((x) => x.vendorId === "demo-salon-b");
  const other = submitManualUpiProof(api.store, admin, {
    poolId: pool.id, vendorId: "demo-salon-b", amount: shareB.feeShare, utr: "STEP2UTR654321",
  }, env, submitAt);
  const after = new Date(new Date(payment.verificationDeadlineAt).getTime() + 3600e3);
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, after),
    (e) => e.code === "VERIFICATION_DEADLINE_PASSED");
  assert.deepEqual([...pool.unfilledDetails.expiredUnverifiedPaymentIds].sort(),
    [payment.id, other.id].sort());
  assert.equal(other.seatStatus, "released_refund_pending");

  const gone = confirmedPoolWithProof();
  gone.pool.status = "cancelled";
  const late = new Date(new Date(gone.payment.verificationDeadlineAt).getTime() + 3600e3);
  assert.throws(
    () => reviewManualUpiProof(gone.api.store, admin,
      { paymentId: gone.payment.id, decision: "verify" }, late),
    (e) => e.code === "VERIFICATION_DEADLINE_PASSED");
  assert.equal(gone.payment.status, "refund_pending");
  assert.throws(
    () => reviewManualUpiProof(gone.api.store, admin,
      { paymentId: gone.payment.id, decision: "verify" }, late),
    (e) => e.code === "NOT_PENDING");
});
