import test from "node:test";
import assert from "node:assert/strict";
import { createApi, DEMO_DATE } from "../src/api.js";
import { submitManualUpiProof, reviewManualUpiProof, markManualRefundPaid } from "../src/production.js";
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

test("refund lifecycle: gone pool closes all proofs, refund records completable, payout blocked", () => {
  const { api, pool, payment } = confirmedPoolWithProof();
  // Verified co-payment with a pending payout, plus a second pending proof.
  const shareB = pool.assignment.split.find((x) => x.vendorId === "demo-salon-b");
  const verified = submitManualUpiProof(api.store, admin, {
    poolId: pool.id, vendorId: "demo-salon-b", amount: shareB.feeShare, utr: "STEP2UTR111222",
  }, env, submitAt);
  reviewManualUpiProof(api.store, admin, { paymentId: verified.id, decision: "verify" }, submitAt);
  assert.equal(verified.status, "paid_manual_upi");
  assert.equal(api.store.payouts.filter((x) => x.paymentId === verified.id &&
    x.status === "pending_manual_payout").length, 1);
  const shareC = pool.assignment.split.find((x) => x.vendorId === "demo-salon-c");
  const otherPending = submitManualUpiProof(api.store, admin, {
    poolId: pool.id, vendorId: "demo-salon-c", amount: shareC.feeShare, utr: "STEP2UTR333444",
  }, env, submitAt);

  pool.status = "cancelled";
  const late = new Date(new Date(payment.verificationDeadlineAt).getTime() + 3600e3);
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, late),
    (e) => e.code === "VERIFICATION_DEADLINE_PASSED");
  // Every payment is refund-pending WITH a refund record (no NO_REFUND dead
  // end), including the non-reviewed pending proof and the verified one.
  for (const p of [payment, otherPending, verified]) {
    assert.equal(p.status, "refund_pending", p.id);
    assert.equal(p.seatStatus, "released_refund_pending", p.id);
    const records = api.store.refunds.filter((r) => r.paymentId === p.id);
    assert.equal(records.length, 1, `exactly one refund record for ${p.id}`);
    assert.equal(records[0].status, "refund_pending");
    assert.equal(records[0].amount, p.amount);
  }
  assert.equal(payment.verificationState, "unverified_check_statement_before_refund");
  assert.equal(verified.verificationState, "verified_owed_refund");
  assert.equal(api.store.payouts.find((x) => x.paymentId === verified.id).status,
    "blocked_refund_pending");

  // Lifecycle completes: admin records the manual refund UTR.
  const refund = api.store.refunds.find((r) => r.paymentId === payment.id);
  const done = markManualRefundPaid(api.store, admin,
    { refundId: refund.id, utr: "REFUNDUTR987654", originalPayerConfirmed: true }, late);
  assert.equal(done.status, "refunded_manual");
  assert.equal(payment.status, "refunded");
  assert.equal(payment.seatStatus, "refunded_manual");
  // Idempotent repeat with same UTR; no duplicate records on re-review.
  assert.equal(markManualRefundPaid(api.store, admin,
    { refundId: refund.id, utr: "REFUNDUTR987654", originalPayerConfirmed: true }, late), done);
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: otherPending.id, decision: "verify" }, late),
    (e) => e.code === "NOT_PENDING");
  assert.equal(api.store.refunds.filter((r) => r.paymentId === otherPending.id).length, 1);
});

test("refund lifecycle: missing pool row still creates a completable refund record", () => {
  const { api, pool, payment } = confirmedPoolWithProof();
  api.store.pools.delete(pool.id);
  const late = new Date(new Date(payment.verificationDeadlineAt).getTime() + 3600e3);
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "reject" }, late),
    (e) => e.code === "VERIFICATION_DEADLINE_PASSED");
  assert.equal(payment.status, "refund_pending");
  const records = api.store.refunds.filter((r) => r.paymentId === payment.id);
  assert.equal(records.length, 1);
  assert.equal(records[0].status, "refund_pending");
  assert.equal(records[0].poolId, pool.id);
});

test("refund lifecycle: non-terminal pool closes only overdue proofs, verified untouched", () => {
  const { api, pool, payment } = confirmedPoolWithProof();
  const shareB = pool.assignment.split.find((x) => x.vendorId === "demo-salon-b");
  const verified = submitManualUpiProof(api.store, admin, {
    poolId: pool.id, vendorId: "demo-salon-b", amount: shareB.feeShare, utr: "STEP2UTR555666",
  }, env, submitAt);
  reviewManualUpiProof(api.store, admin, { paymentId: verified.id, decision: "verify" }, submitAt);
  pool.status = "assigned"; // backup artist pending, outcome not known yet
  const late = new Date(new Date(payment.verificationDeadlineAt).getTime() + 3600e3);
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, late),
    (e) => e.code === "VERIFICATION_DEADLINE_PASSED");
  assert.equal(payment.status, "refund_pending");
  assert.equal(api.store.refunds.filter((r) => r.paymentId === payment.id &&
    r.status === "refund_pending").length, 1);
  assert.equal(verified.status, "paid_manual_upi");
  assert.equal(api.store.refunds.filter((r) => r.paymentId === verified.id).length, 0);
  assert.equal(api.store.payouts.find((x) => x.paymentId === verified.id).status,
    "pending_manual_payout");
});
