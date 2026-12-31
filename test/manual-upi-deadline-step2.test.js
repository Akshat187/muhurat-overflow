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
    poolId, vendorId: "demo-salon-a", amount: share.feeShare, amountPaise: share.feeShare * 100, utr: "STEP2UTR123456",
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
    poolId: pool.id, vendorId: "demo-salon-b", amount: shareB.feeShare, amountPaise: shareB.feeShare * 100, utr: "STEP2UTR654321",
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
    poolId: pool.id, vendorId: "demo-salon-b", amount: shareB.feeShare, amountPaise: shareB.feeShare * 100, utr: "STEP2UTR111222",
  }, env, submitAt);
  reviewManualUpiProof(api.store, admin, { paymentId: verified.id, decision: "verify" }, submitAt);
  assert.equal(verified.status, "paid_manual_upi");
  assert.equal(api.store.payouts.filter((x) => x.paymentId === verified.id &&
    x.status === "pending_manual_payout").length, 1);
  const shareC = pool.assignment.split.find((x) => x.vendorId === "demo-salon-c");
  const otherPending = submitManualUpiProof(api.store, admin, {
    poolId: pool.id, vendorId: "demo-salon-c", amount: shareC.feeShare, amountPaise: shareC.feeShare * 100, utr: "STEP2UTR333444",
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
    poolId: pool.id, vendorId: "demo-salon-b", amount: shareB.feeShare, amountPaise: shareB.feeShare * 100, utr: "STEP2UTR555666",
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

test("confirmed pool expiry: verified co-payment priority refund, audit exactly once", () => {
  const { api, pool, payment } = confirmedPoolWithProof();
  const shareB = pool.assignment.split.find((x) => x.vendorId === "demo-salon-b");
  const verified = submitManualUpiProof(api.store, admin, {
    poolId: pool.id, vendorId: "demo-salon-b", amount: shareB.feeShare, amountPaise: shareB.feeShare * 100, utr: "STEP2UTR777888",
  }, env, submitAt);
  reviewManualUpiProof(api.store, admin, { paymentId: verified.id, decision: "verify" }, submitAt);
  const shareC = pool.assignment.split.find((x) => x.vendorId === "demo-salon-c");
  const otherPending = submitManualUpiProof(api.store, admin, {
    poolId: pool.id, vendorId: "demo-salon-c", amount: shareC.feeShare, amountPaise: shareC.feeShare * 100, utr: "STEP2UTR999000",
  }, env, submitAt);

  const late = new Date(new Date(payment.verificationDeadlineAt).getTime() + 3600e3);
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, late),
    (e) => e.code === "VERIFICATION_DEADLINE_PASSED");
  assert.equal(pool.status, "unfilled");
  assert.deepEqual([...pool.unfilledDetails.expiredUnverifiedPaymentIds].sort(),
    [payment.id, otherPending.id].sort());
  assert.deepEqual(pool.unfilledDetails.affectedVerifiedPaymentIds, [verified.id]);
  assert.equal(pool.notices.filter((n) => n.type === "verified_payments_priority_refund").length, 1);
  for (const p of [payment, otherPending, verified]) {
    assert.equal(p.status, "refund_pending", p.id);
    const records = api.store.refunds.filter((r) => r.paymentId === p.id);
    assert.equal(records.length, 1, `exactly one refund record for ${p.id}`);
    assert.equal(records[0].amount, p.amount);
    assert.equal(records[0].poolId, pool.id);
    assert.equal(records[0].vendorId, p.vendorId);
  }
  assert.equal(verified.verificationState, "verified_owed_refund");
  assert.equal(api.store.payouts.find((x) => x.paymentId === verified.id).status,
    "blocked_refund_pending");
  assert.equal(api.store.audit.filter((a) => a.action === "manual_upi_verification_expired").length, 1);

  // Repeated expiry/review is idempotent: no new audit, notice or records.
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, late),
    (e) => e.code === "NOT_PENDING");
  assert.equal(api.store.audit.filter((a) => a.action === "manual_upi_verification_expired").length, 1);
  assert.equal(pool.notices.filter((n) => n.type === "verified_payments_priority_refund").length, 1);
  assert.equal(api.store.refunds.length, 3);

  // Verified co-payment refund lifecycle completes with the correct amount.
  const refund = api.store.refunds.find((r) => r.paymentId === verified.id);
  const done = markManualRefundPaid(api.store, admin,
    { refundId: refund.id, utr: "REFUNDUTR112233", originalPayerConfirmed: true }, late);
  assert.equal(done.status, "refunded_manual");
  assert.equal(verified.status, "refunded");
});

test("stale refund record is reconciled to payment amount/references before payout", () => {
  // Terminal-pool path (markPaymentsRefundPending in rules.js).
  const gone = confirmedPoolWithProof();
  gone.api.store.refunds.push({ id: `refund-${gone.payment.id}`, paymentId: gone.payment.id,
    poolId: "wrong-pool", vendorId: "wrong-vendor", source: "razorpay",
    amount: 1, amountPaise: 100, status: "failed", reason: "old_attempt" });
  gone.pool.status = "cancelled";
  const late = new Date(new Date(gone.payment.verificationDeadlineAt).getTime() + 3600e3);
  assert.throws(
    () => reviewManualUpiProof(gone.api.store, admin,
      { paymentId: gone.payment.id, decision: "verify" }, late),
    (e) => e.code === "VERIFICATION_DEADLINE_PASSED");
  const records = gone.api.store.refunds.filter((r) => r.paymentId === gone.payment.id);
  assert.equal(records.length, 1, "no duplicate refund record");
  assert.equal(records[0].status, "refund_pending");
  assert.equal(records[0].amount, gone.payment.amount);
  assert.equal(records[0].amountPaise, gone.payment.amount * 100);
  assert.equal(records[0].poolId, gone.pool.id);
  assert.equal(records[0].vendorId, gone.payment.vendorId);
  assert.equal(records[0].source, "manual_upi");
  assert.ok(records[0].reactivatedAt);

  // Non-terminal path (production.js): already-pending record, wrong amount.
  const open = confirmedPoolWithProof();
  open.api.store.refunds.push({ id: `refund-${open.payment.id}`, paymentId: open.payment.id,
    poolId: "wrong-pool", vendorId: "wrong-vendor", source: "razorpay",
    amount: 2, amountPaise: 200, status: "refund_pending", reason: "old_attempt" });
  open.pool.status = "assigned";
  assert.throws(
    () => reviewManualUpiProof(open.api.store, admin,
      { paymentId: open.payment.id, decision: "verify" }, late),
    (e) => e.code === "VERIFICATION_DEADLINE_PASSED");
  const openRecords = open.api.store.refunds.filter((r) => r.paymentId === open.payment.id);
  assert.equal(openRecords.length, 1);
  assert.equal(openRecords[0].amount, open.payment.amount);
  assert.equal(openRecords[0].amountPaise, open.payment.amount * 100);
  assert.equal(openRecords[0].poolId, open.pool.id);
  assert.equal(openRecords[0].vendorId, open.payment.vendorId);
  assert.equal(openRecords[0].source, "manual_upi");
});

test("non-terminal pool: all overdue proofs close, verified untouched, idempotent", () => {
  const { api, pool, payment } = confirmedPoolWithProof();
  const shareB = pool.assignment.split.find((x) => x.vendorId === "demo-salon-b");
  const verified = submitManualUpiProof(api.store, admin, {
    poolId: pool.id, vendorId: "demo-salon-b", amount: shareB.feeShare, amountPaise: shareB.feeShare * 100, utr: "STEP2UTR121212",
  }, env, submitAt);
  reviewManualUpiProof(api.store, admin, { paymentId: verified.id, decision: "verify" }, submitAt);
  const shareC = pool.assignment.split.find((x) => x.vendorId === "demo-salon-c");
  const otherPending = submitManualUpiProof(api.store, admin, {
    poolId: pool.id, vendorId: "demo-salon-c", amount: shareC.feeShare, amountPaise: shareC.feeShare * 100, utr: "STEP2UTR343434",
  }, env, submitAt);
  pool.status = "assigned"; // backup artist pending
  const late = new Date(new Date(payment.verificationDeadlineAt).getTime() + 3600e3);
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, late),
    (e) => e.code === "VERIFICATION_DEADLINE_PASSED");
  for (const p of [payment, otherPending]) {
    assert.equal(p.status, "refund_pending", p.id);
    assert.equal(p.seatStatus, "released_refund_pending", p.id);
    assert.equal(api.store.refunds.filter((r) => r.paymentId === p.id &&
      r.status === "refund_pending" && r.amount === p.amount).length, 1, p.id);
  }
  assert.equal(verified.status, "paid_manual_upi");
  assert.equal(api.store.refunds.filter((r) => r.paymentId === verified.id).length, 0);
  assert.equal(api.store.payouts.find((x) => x.paymentId === verified.id).status,
    "pending_manual_payout");
  assert.equal(api.store.audit.filter((a) => a.action === "manual_upi_verification_expired").length, 1);
  assert.throws(
    () => reviewManualUpiProof(api.store, admin, { paymentId: otherPending.id, decision: "verify" }, late),
    (e) => e.code === "NOT_PENDING");
  assert.equal(api.store.audit.filter((a) => a.action === "manual_upi_verification_expired").length, 1);
  assert.equal(api.store.refunds.length, 2);
});

test("API review: client cannot override server time, deadline, status or amount", () => {
  const { api, payment } = confirmedPoolWithProof();
  const adminUser = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "Admin", email: "step2-admin@test.in", phone: "9811111130",
    area: "Madhapur", password: "password1234",
  }).body;
  // Deadline already passed by the SERVER clock, whatever the client claims.
  payment.verificationDeadlineAt = new Date(Date.now() - 3600e3).toISOString();
  const res = api.handle("POST", "/api/payments/manual-upi/review", {
    paymentId: payment.id, decision: "verify",
    now: new Date(Date.now() - 86400e3).toISOString(),
    verificationDeadlineAt: new Date(Date.now() + 86400e3).toISOString(),
    status: "paid_manual_upi", amount: 1, amountPaise: 1 * 100, seatStatus: "verified",
  }, { authorization: `Bearer ${adminUser.token}` });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, "VERIFICATION_DEADLINE_PASSED");
  assert.equal(payment.status, "refund_pending");
  assert.equal(payment.seatStatus, "released_refund_pending");
  assert.notEqual(payment.amount, 1);
  assert.equal(api.store.payouts.filter((x) => x.paymentId === payment.id).length, 0);
});

test("regression: partial refund already processed is not re-pended at full amount", async () => {
  const { markPaymentsRefundPending } = await import("../src/rules.js");
  const store = {
    payments: [
      { id: "pay-partial", poolId: "pool-x", vendorId: "salon-a", provider: "manual_upi",
        amount: 1500, amountPaise: 150000, status: "paid_manual_upi" },
      { id: "pay-full", poolId: "pool-x", vendorId: "salon-b", provider: "manual_upi",
        amount: 1500, amountPaise: 150000, status: "paid_manual_upi" },
    ],
    refunds: [
      { id: "refund-pay-partial-part1", paymentId: "pay-partial", poolId: "pool-x",
        vendorId: "salon-a", amount: 600, status: "processed" },
      { id: "refund-pay-full", paymentId: "pay-full", poolId: "pool-x",
        vendorId: "salon-b", amount: 1500, amountPaise: 1500 * 100, status: "refunded_manual" },
    ],
    payouts: [],
  };
  markPaymentsRefundPending(store, { id: "pool-x", assignment: null },
    "manual_upi_verification_cutoff", new Date());
  const pending = store.refunds.filter((r) => r.status === "refund_pending");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].paymentId, "pay-partial");
  assert.equal(pending[0].amount, 900);
  assert.equal(pending[0].amountPaise, 90000);
  assert.equal(store.payments.find((p) => p.id === "pay-partial").status, "refund_pending");
  // Fully refunded already: no new pending record, payment marked refunded.
  assert.equal(store.payments.find((p) => p.id === "pay-full").status, "refunded");
  // Idempotent repeat: still exactly one pending record, same amount.
  store.payments.find((p) => p.id === "pay-partial").status = "paid_manual_upi";
  markPaymentsRefundPending(store, { id: "pool-x", assignment: null },
    "manual_upi_verification_cutoff", new Date());
  const pending2 = store.refunds.filter((r) => r.status === "refund_pending");
  assert.equal(pending2.length, 1);
  assert.equal(pending2[0].amount, 900);
});

test("stale refund with mismatched paymentId is reconciled, no duplicate id", () => {
  // Terminal path (markPaymentsRefundPending) and non-terminal path
  // (production.js): record carries this payment's deterministic id but a
  // wrong paymentId. It must be reused with paymentId corrected, never
  // duplicated under the same id.
  for (const poolStatus of ["cancelled", "assigned"]) {
    const { api, pool, payment } = confirmedPoolWithProof();
    api.store.refunds.push({ id: `refund-${payment.id}`, paymentId: "pay-someone-else",
      poolId: "wrong-pool", vendorId: "wrong-vendor", source: "razorpay",
      amount: 3, amountPaise: 300, status: "failed", reason: "old_attempt" });
    pool.status = poolStatus;
    const late = new Date(new Date(payment.verificationDeadlineAt).getTime() + 3600e3);
    assert.throws(
      () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, late),
      (e) => e.code === "VERIFICATION_DEADLINE_PASSED", poolStatus);
    const sameId = api.store.refunds.filter((r) => r.id === `refund-${payment.id}`);
    assert.equal(sameId.length, 1, `${poolStatus}: exactly one record with deterministic id`);
    assert.equal(sameId[0].paymentId, payment.id, poolStatus);
    assert.equal(sameId[0].status, "refund_pending", poolStatus);
    assert.equal(sameId[0].amount, payment.amount, poolStatus);
    assert.equal(sameId[0].amountPaise, payment.amount * 100, poolStatus);
    assert.equal(sameId[0].poolId, pool.id, poolStatus);
    assert.equal(sameId[0].vendorId, payment.vendorId, poolStatus);
    assert.equal(api.store.refunds.filter((r) => r.paymentId === "pay-someone-else").length, 0,
      poolStatus);
  }
});

test("API review: screenshot timestamp metadata cannot beat server deadline", () => {
  const { api, payment } = confirmedPoolWithProof();
  const adminUser = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "Admin", email: "step2-shot@test.in", phone: "9811111131",
    area: "Madhapur", password: "password1234",
  }).body;
  // Server deadline already passed; client claims the screenshot/proof was
  // taken and submitted well before it. Metadata must be ignored.
  payment.verificationDeadlineAt = new Date(Date.now() - 3600e3).toISOString();
  const before = new Date(Date.now() - 86400e3).toISOString();
  const res = api.handle("POST", "/api/payments/manual-upi/review", {
    paymentId: payment.id, decision: "verify",
    screenshotTakenAt: before, screenshotTimestamp: before,
    proofTimestamp: before, paidAt: before, submittedAt: before,
    exifDateTimeOriginal: before,
  }, { authorization: `Bearer ${adminUser.token}` });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, "VERIFICATION_DEADLINE_PASSED");
  assert.equal(payment.status, "refund_pending");
  assert.notEqual(payment.paidAt, before);
  assert.equal(api.store.payouts.filter((x) => x.paymentId === payment.id).length, 0);
});

// ---- Concurrency: deadline/review races must have exactly one winner ----
// Domain functions are synchronous, so a "race" is modelled as interleaved
// async callers (two admins, scheduler vs admin, stale-clock retry) whose
// bodies run in either order; every order must keep the money invariants:
// one payout XOR one refund record, never paid + unfilled together.
const race = (...fns) => Promise.allSettled(
  fns.map(async (fn) => { await Promise.resolve(); return fn(); }));

test("concurrency: two admins verify same proof, exactly one payout", async () => {
  const { api, payment } = confirmedPoolWithProof();
  const before = new Date(new Date(payment.verificationDeadlineAt).getTime() - 3600e3);
  const admin2 = { id: "admin-step2-b", role: "admin" };
  const results = await race(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, before),
    () => reviewManualUpiProof(api.store, admin2, { paymentId: payment.id, decision: "verify" }, before),
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, before));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  for (const r of results.filter((r) => r.status === "rejected"))
    assert.equal(r.reason.code, "NOT_PENDING");
  assert.equal(payment.status, "paid_manual_upi");
  assert.equal(api.store.payouts.filter((x) => x.paymentId === payment.id).length, 1);
  assert.equal(api.store.metrics.manualUpiVerified, 1);
  assert.equal(api.store.audit.filter((a) => a.action === "manual_upi_verified").length, 1);
});

test("concurrency: verify vs reject race, exactly one decision sticks", async () => {
  for (const verifyFirst of [true, false]) {
    const { api, payment } = confirmedPoolWithProof();
    const before = new Date(new Date(payment.verificationDeadlineAt).getTime() - 3600e3);
    const verify = () => reviewManualUpiProof(api.store, admin,
      { paymentId: payment.id, decision: "verify" }, before);
    const reject = () => reviewManualUpiProof(api.store, admin,
      { paymentId: payment.id, decision: "reject" }, before);
    const results = await race(...(verifyFirst ? [verify, reject] : [reject, verify]));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, String(verifyFirst));
    assert.equal(results.find((r) => r.status === "rejected").reason.code, "NOT_PENDING");
    if (verifyFirst) {
      assert.equal(payment.status, "paid_manual_upi");
      assert.equal(api.store.payouts.filter((x) => x.paymentId === payment.id).length, 1);
      assert.equal(api.store.metrics.manualUpiRejected, 0);
    } else {
      assert.equal(payment.status, "manual_upi_rejected");
      assert.equal(api.store.payouts.length, 0);
      assert.equal(api.store.metrics.manualUpiVerified, 0);
    }
  }
});

test("concurrency: scheduler expiry vs late verify, one refund, no payout", async () => {
  const { runScheduledJobs } = await import("../src/rules.js");
  for (const schedulerFirst of [true, false]) {
    const { api, pool, payment } = confirmedPoolWithProof();
    const late = new Date(new Date(payment.verificationDeadlineAt).getTime() + 3600e3);
    const scheduler = () => runScheduledJobs(api.store, late);
    const verify = () => reviewManualUpiProof(api.store, admin,
      { paymentId: payment.id, decision: "verify" }, late);
    const results = await race(...(schedulerFirst ? [scheduler, verify] : [verify, scheduler]));
    const verifyResult = results[schedulerFirst ? 1 : 0];
    assert.equal(verifyResult.status, "rejected", String(schedulerFirst));
    assert.equal(verifyResult.reason.code,
      schedulerFirst ? "NOT_PENDING" : "VERIFICATION_DEADLINE_PASSED");
    assert.equal(pool.status, "unfilled");
    assert.equal(payment.status, "refund_pending");
    assert.equal(payment.seatStatus, "released_refund_pending");
    assert.equal(api.store.payouts.length, 0);
    const records = api.store.refunds.filter((r) => r.paymentId === payment.id);
    assert.equal(records.length, 1, "exactly one refund record");
    assert.equal(records[0].amount, payment.amount);
    assert.equal(records[0].amountPaise, payment.amount * 100);
    assert.deepEqual(pool.unfilledDetails.expiredUnverifiedPaymentIds, [payment.id]);
    assert.equal(pool.notices.filter((n) => n.type === "pool_unfilled").length, 1);
  }
});

test("concurrency: two late reviews of two overdue proofs expire pool once", async () => {
  const { api, pool, payment } = confirmedPoolWithProof();
  const shareB = pool.assignment.split.find((x) => x.vendorId === "demo-salon-b");
  const other = submitManualUpiProof(api.store, admin, {
    poolId: pool.id, vendorId: "demo-salon-b", amount: shareB.feeShare, amountPaise: shareB.feeShare * 100, utr: "STEP2UTR202020",
  }, env, submitAt);
  const late = new Date(new Date(payment.verificationDeadlineAt).getTime() + 3600e3);
  const results = await race(
    () => reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, late),
    () => reviewManualUpiProof(api.store, admin, { paymentId: other.id, decision: "reject" }, late));
  assert.ok(results.every((r) => r.status === "rejected"));
  assert.deepEqual(results.map((r) => r.reason.code).sort(),
    ["NOT_PENDING", "VERIFICATION_DEADLINE_PASSED"]);
  assert.equal(pool.status, "unfilled");
  assert.deepEqual([...pool.unfilledDetails.expiredUnverifiedPaymentIds].sort(),
    [payment.id, other.id].sort());
  for (const p of [payment, other]) {
    assert.equal(p.status, "refund_pending", p.id);
    assert.equal(api.store.refunds.filter((r) => r.paymentId === p.id).length, 1, p.id);
  }
  assert.equal(api.store.payouts.length, 0);
  assert.equal(api.store.audit.filter((a) => a.action === "manual_upi_verification_expired").length, 1);
  assert.equal(pool.notices.filter((n) => n.type === "pool_unfilled").length, 1);
});

test("concurrency: deadline boundary, verify-1ms vs scheduler, never paid+unfilled", async () => {
  const { runScheduledJobs } = await import("../src/rules.js");
  // Verify lands 1ms before deadline: scheduler at deadline must not expire it.
  const a = confirmedPoolWithProof();
  const deadlineA = new Date(a.payment.verificationDeadlineAt);
  const resultsA = await race(
    () => reviewManualUpiProof(a.api.store, admin,
      { paymentId: a.payment.id, decision: "verify" }, new Date(deadlineA.getTime() - 1)),
    () => runScheduledJobs(a.api.store, deadlineA));
  assert.ok(resultsA.every((r) => r.status === "fulfilled"));
  assert.equal(a.payment.status, "paid_manual_upi");
  assert.equal(a.pool.status, "confirmed");
  assert.equal(a.api.store.payouts.filter((x) => x.paymentId === a.payment.id).length, 1);
  assert.equal(a.api.store.refunds.length, 0);
  // Scheduler lands at deadline first: a stale-clock verify stamped 1ms
  // before the deadline must still lose, never resurrect the seat.
  const b = confirmedPoolWithProof();
  const deadlineB = new Date(b.payment.verificationDeadlineAt);
  const resultsB = await race(
    () => runScheduledJobs(b.api.store, deadlineB),
    () => reviewManualUpiProof(b.api.store, admin,
      { paymentId: b.payment.id, decision: "verify" }, new Date(deadlineB.getTime() - 1)));
  assert.equal(resultsB[1].status, "rejected");
  assert.equal(resultsB[1].reason.code, "NOT_PENDING");
  assert.equal(b.payment.status, "refund_pending");
  assert.equal(b.pool.status, "unfilled");
  assert.equal(b.api.store.payouts.length, 0);
  assert.equal(b.api.store.refunds.filter((r) => r.paymentId === b.payment.id).length, 1);
});

test("concurrency: API double-review race returns one 200, one 409, one payout", async () => {
  const { api, payment } = confirmedPoolWithProof();
  const adminUser = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "Admin", email: "step2-race@test.in", phone: "9811111132",
    area: "Madhapur", password: "password1234",
  }).body;
  const review = () => api.handle("POST", "/api/payments/manual-upi/review",
    { paymentId: payment.id, decision: "verify" },
    { authorization: `Bearer ${adminUser.token}` });
  const results = await race(review, review, review);
  const statuses = results.map((r) => r.value.status).sort();
  assert.deepEqual(statuses, [200, 409, 409]);
  assert.equal(payment.status, "paid_manual_upi");
  assert.equal(api.store.payouts.filter((x) => x.paymentId === payment.id).length, 1);
});
