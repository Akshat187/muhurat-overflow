import test from "node:test";
import assert from "node:assert/strict";
import { createApi, DEMO_DATE } from "../src/api.js";
import { submitManualUpiProof, reviewManualUpiProof, markManualRefundPaid } from "../src/production.js";
import { addBooking, respondAssignment, cancelPool } from "../src/rules.js";
import { PAYMENT_STATES, canPaymentTransition, assertPaymentTransition,
  derivePaymentState, paymentReconciliation } from "../src/lifecycle.js";
import { STRINGS } from "../public/i18n.js";

const env = { MANUAL_UPI_ID: "test-pilot@upi", MANUAL_UPI_PAYEE_NAME: "Test Only" };
const admin = { id: "admin-step7", role: "admin" };
const submitAt = new Date(new Date(DEMO_DATE + "T00:00:00Z").getTime() - 10 * 24 * 3600e3);

function confirmedWithProof() {
  const api = createApi();
  const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
  addBooking(api.store, { vendorId: "demo-salon-c", vendor: "Salon C (demo)", date: DEMO_DATE,
    area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 }, "step7-c");
  respondAssignment(api.store, poolId, "priya", true);
  const pool = api.store.pools.get(poolId);
  assert.equal(pool.status, "confirmed");
  const share = pool.assignment.split.find((x) => x.vendorId === "demo-salon-a");
  const payment = submitManualUpiProof(api.store, admin,
    { poolId, vendorId: "demo-salon-a", amount: share.feeShare, amountPaise: share.feeShare * 100, utr: "STEP7UTR123456" }, env, submitAt);
  return { api, pool, poolId, payment };
}

test("step7: proof_pending -> verified_paid, history + reconciliation", () => {
  const { api, payment } = confirmedWithProof();
  assert.equal(payment.lifecycleState, "proof_pending_verification");
  let rec = paymentReconciliation({ payments: api.store.payments, refunds: api.store.refunds, payouts: api.store.payouts });
  assert.equal(rec.proofPendingAmount, payment.amount);
  assert.ok(rec.needsAttention.some((x) => /verification/.test(x)));
  const before = new Date(new Date(payment.verificationDeadlineAt).getTime() - 3600e3);
  reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, before);
  assert.equal(payment.lifecycleState, "verified_paid");
  assert.deepEqual(payment.lifecycleHistory.map((x) => x.to),
    ["proof_pending_verification", "verified_paid"]);
  rec = paymentReconciliation({ payments: api.store.payments, refunds: api.store.refunds, payouts: api.store.payouts });
  assert.equal(rec.verifiedAmount, payment.amount);
  assert.equal(rec.payoutPendingAmount, payment.amount);
  assert.match(rec.realMoneyNote, /Manual UPI only/);
});

test("step7: verified -> refund_pending -> refunded (manual, original payer)", () => {
  const { api, poolId, payment } = confirmedWithProof();
  const before = new Date(new Date(payment.verificationDeadlineAt).getTime() - 3600e3);
  reviewManualUpiProof(api.store, admin, { paymentId: payment.id, decision: "verify" }, before);
  cancelPool(api.store, poolId, { actor: admin, reason: "step7_test_cancel" });
  assert.equal(payment.status, "refund_pending");
  assert.equal(payment.lifecycleState, "refund_pending");
  const refund = api.store.refunds.find((r) => r.paymentId === payment.id);
  assert.ok(refund);
  markManualRefundPaid(api.store, admin,
    { refundId: refund.id, utr: "STEP7REFUND123", originalPayerConfirmed: true });
  assert.equal(payment.lifecycleState, "refunded");
  const rec = paymentReconciliation({ payments: api.store.payments, refunds: api.store.refunds, payouts: api.store.payouts });
  assert.equal(rec.refundedAmount, payment.amount);
  assert.equal(rec.refundPendingAmount, 0);
});

test("step7: illegal transitions rejected; simulation never counts as verified", () => {
  assert.equal(canPaymentTransition("refunded", "verified_paid"), false);
  assert.equal(canPaymentTransition("proof_pending_verification", "verified_paid"), true);
  assert.throws(() => assertPaymentTransition("refunded", "awaiting_proof"),
    (e) => e.code === "INVALID_PAYMENT_TRANSITION");
  assert.equal(derivePaymentState({ status: "PAID_SIMULATION" }), "simulation_paid");
  const rec = paymentReconciliation({ payments: [{ status: "PAID_SIMULATION", amount: 1500, poolId: "p" }] });
  assert.equal(rec.verifiedAmount, 0);
  assert.equal(rec.simulationPaidAmount, 1500);
  for (const lang of ["en", "hi"])
    for (const st of PAYMENT_STATES) assert.ok(STRINGS[lang].paymentStates[st], `${lang}.${st}`);
});
