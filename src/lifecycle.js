// Explicit lifecycle state machines (Steps 6-8). Pure and dependency-free
// so rules, production payments and tests share one transition table.
// States are derived from existing pool/assignment/payment records; this
// module never invents a confirmation, payment or fee.

export const ROUTE_STATES = [
  "collecting", "invited", "backup_invited", "accepted_pending_fee_approval",
  "confirmed", "unfilled", "cancelled", "released",
];

// Allowed route transitions. Terminal: unfilled/cancelled/released
// (admin recovery re-opens via collecting/invited, handled separately).
export const ROUTE_TRANSITIONS = {
  collecting: ["collecting", "invited", "cancelled", "released", "unfilled"],
  invited: ["invited", "backup_invited", "accepted_pending_fee_approval",
    "confirmed", "unfilled", "cancelled", "released"],
  backup_invited: ["backup_invited", "accepted_pending_fee_approval",
    "confirmed", "unfilled", "cancelled", "released"],
  accepted_pending_fee_approval: ["accepted_pending_fee_approval",
    "backup_invited", "confirmed", "unfilled", "cancelled"],
  confirmed: ["confirmed", "backup_invited", "cancelled", "unfilled"],
  unfilled: ["collecting", "invited", "backup_invited"],
  cancelled: ["collecting", "invited", "backup_invited"],
  released: ["collecting", "invited", "backup_invited"],
};

export function canRouteTransition(from, to) {
  return Boolean(ROUTE_TRANSITIONS[from]?.includes(to));
}

export class LifecycleError extends Error {
  constructor(code, message) { super(message); this.code = code; this.status = 409; }
}

export function assertRouteTransition(from, to) {
  if (!canRouteTransition(from, to))
    throw new LifecycleError("INVALID_ROUTE_TRANSITION",
      `Route cannot move from ${from} to ${to}.`);
  return to;
}

// Derive the explicit route state from a pool (internal or public shape).
export function deriveRouteState(pool) {
  if (!pool) return "collecting";
  if (pool.status === "cancelled") return "cancelled";
  if (pool.status === "released" || pool.status === "expired") return "released";
  if (pool.status === "unfilled" || pool.assignment?.status === "unfilled") return "unfilled";
  const a = pool.assignment || null;
  if (!a?.artist) return "collecting";
  if (pool.status === "confirmed" && a.status === "accepted") return "confirmed";
  if (a.status === "accepted_pending_fee_approval") return "accepted_pending_fee_approval";
  if (a.status === "awaiting_accept")
    return (a.rejectedBy || []).length || a.feeApproval?.required ? "backup_invited" : "invited";
  if (a.status === "cancelled") return "cancelled";
  return "collecting";
}

// Stamp a route-state change on the assignment with an audit history.
// Idempotent for same-state stamps. Throws on an illegal transition so a
// confirmed route can never silently fall back to collecting, etc.
export function stampRouteState(pool, to, { reason = null, now = new Date(), from: fromOverride = null } = {}) {
  const from = fromOverride || pool.assignment?.routeState || deriveRouteState(pool);
  assertRouteTransition(from, to);
  if (!pool.assignment) pool.assignment = {};
  pool.assignment.routeState = to;
  pool.assignment.routeHistory ||= [];
  if (from !== to || !pool.assignment.routeHistory.length)
    pool.assignment.routeHistory.push({ from, to, reason, at: now.toISOString() });
  return to;
}


// ---- Booking lifecycle (PR11) ----
// One explicit state machine for quote bookings and pool booking rows.
// held = reserved in an open/invited pool or issued quote; confirmed =
// accepted quote / confirmed pool. Terminal states cannot be silently
// rewritten; pool recovery is the only cancelled -> held path and must
// be requested explicitly by the recovery code.
export const BOOKING_STATES = ["held", "confirmed", "completed", "cancelled", "no_show", "disputed"];
export const BOOKING_TRANSITIONS = {
  held: ["held", "confirmed", "cancelled", "disputed"],
  confirmed: ["confirmed", "held", "completed", "cancelled", "no_show", "disputed"],
  disputed: ["disputed", "confirmed", "completed", "cancelled", "no_show"],
  completed: ["completed"],
  cancelled: ["cancelled"],
  no_show: ["no_show"],
};
export function canBookingTransition(from, to, { allowRecovery = false } = {}) {
  if (allowRecovery && from === "cancelled" && to === "held") return true;
  return Boolean(BOOKING_TRANSITIONS[from]?.includes(to));
}
export function assertBookingTransition(from, to, options = {}) {
  if (!canBookingTransition(from, to, options))
    throw new LifecycleError("INVALID_BOOKING_TRANSITION",
      `Booking cannot move from ${from} to ${to}.`);
  return to;
}
export function deriveBookingState(record, pool = null) {
  const explicit = record?.bookingLifecycle?.state || record?.lifecycleState;
  if (BOOKING_STATES.includes(explicit)) return explicit;
  const status = String(record?.status || "").toLowerCase();
  if (BOOKING_STATES.includes(status)) return status;
  if (status === "accepted") return "confirmed";
  if (["cancelled", "released", "unfilled"].includes(status)) return "cancelled";
  if (pool?.status === "confirmed") return "confirmed";
  if (["cancelled", "released", "unfilled"].includes(pool?.status)) return "cancelled";
  return "held";
}
// Stamp a booking row (pool booking or completed-booking record).
// Idempotent for a repeated same-state stamp; version only moves on a
// real transition, which is what optimistic-concurrency checks compare.
export function stampBookingState(record, to, { reason = null, now = new Date(),
  actorId = null, expectedVersion = null, allowRecovery = false, from: fromOverride = null } = {}) {
  const from = fromOverride || deriveBookingState(record);
  const version = Number.isInteger(record.lifecycleVersion) ? record.lifecycleVersion : 1;
  if (expectedVersion != null && expectedVersion !== version) {
    const e = new LifecycleError("BOOKING_VERSION_CONFLICT",
      `Booking version is ${version}, not ${expectedVersion}. Reload and retry.`);
    throw e;
  }
  assertBookingTransition(from, to, { allowRecovery });
  record.lifecycleState = to;
  record.lifecycleVersion = from === to ? version : version + 1;
  record.lifecycleHistory ||= [];
  if (from !== to || !record.lifecycleHistory.length)
    record.lifecycleHistory.push({ from, to, reason, actorId, at: now.toISOString(),
      version: record.lifecycleVersion });
  return to;
}
// Quote bookings carry the lifecycle in a nested record so quote status
// (issued/accepted/expired/...) stays the pricing snapshot's own field.
export function ensureQuoteBookingLifecycle(quote, now = new Date()) {
  if (!quote.bookingLifecycle || !BOOKING_STATES.includes(quote.bookingLifecycle.state)) {
    const state = quote.status === "completed" ? "completed"
      : quote.status === "accepted" ? "confirmed" : "held";
    quote.bookingLifecycle = { state, version: 1,
      history: [{ from: null, to: state, reason: "lifecycle_initialised",
        actorId: null, at: now.toISOString(), version: 1 }] };
  }
  return quote.bookingLifecycle;
}
export function transitionQuoteBooking(quote, to, { reason = null, now = new Date(),
  actorId = null, expectedVersion = null, idempotencyKey = null } = {}) {
  const lifecycle = ensureQuoteBookingLifecycle(quote, now);
  const from = lifecycle.state;
  if (expectedVersion != null && expectedVersion !== lifecycle.version)
    throw new LifecycleError("BOOKING_VERSION_CONFLICT",
      `Booking version is ${lifecycle.version}, not ${expectedVersion}. Reload and retry.`);
  if (from === to) return { lifecycle, duplicate: true };
  assertBookingTransition(from, to);
  lifecycle.state = to;
  lifecycle.version += 1;
  lifecycle.history.push({ from, to, reason, actorId,
    idempotencyKey: idempotencyKey || null, at: now.toISOString(), version: lifecycle.version });
  return { lifecycle, duplicate: false };
}

// ---- Payment lifecycle (Step 7) ----
// Canonical states over the existing record statuses. Manual UPI is the
// pilot path; Razorpay stays OFF unless configured; simulation is labelled
// and never counts as real money in reconciliation.
export const PAYMENT_STATES = [
  "not_due", "awaiting_proof", "proof_pending_verification", "verified_paid",
  "proof_rejected", "refund_pending", "partially_refunded", "refunded",
  "simulation_pending", "simulation_paid", "provider_pending", "provider_failed",
];

const PAYMENT_STATUS_MAP = {
  PENDING_SIMULATION: "simulation_pending",
  PAID_SIMULATION: "simulation_paid",
  REFUND_PENDING_SIMULATION: "refund_pending",
  REFUND_PENDING: "refund_pending",
  manual_upi_pending_verification: "proof_pending_verification",
  paid_manual_upi: "verified_paid",
  manual_upi_rejected: "proof_rejected",
  refund_pending: "refund_pending",
  partially_refunded: "partially_refunded",
  refunded: "refunded",
  paid: "verified_paid",
  captured: "verified_paid",
  created: "provider_pending",
  order_created: "provider_pending",
  order_ready: "provider_pending",
  provider_error: "provider_failed",
  failed: "provider_failed",
  awaiting_payment: "awaiting_proof",
  not_due: "not_due",
};

export function derivePaymentState(payment) {
  if (!payment) return "not_due";
  return payment.lifecycleState && PAYMENT_STATES.includes(payment.lifecycleState)
    && PAYMENT_STATUS_MAP[payment.status] === payment.lifecycleState
    ? payment.lifecycleState
    : (PAYMENT_STATUS_MAP[payment.status] || "awaiting_proof");
}

export const PAYMENT_TRANSITIONS = {
  not_due: ["not_due", "awaiting_proof", "simulation_pending"],
  awaiting_proof: ["awaiting_proof", "proof_pending_verification", "provider_pending", "not_due"],
  proof_pending_verification: ["proof_pending_verification", "verified_paid",
    "proof_rejected", "refund_pending", "refunded"],
  proof_rejected: ["proof_rejected", "proof_pending_verification", "refund_pending"],
  verified_paid: ["verified_paid", "refund_pending", "partially_refunded", "refunded"],
  refund_pending: ["refund_pending", "partially_refunded", "refunded"],
  partially_refunded: ["partially_refunded", "refund_pending", "refunded"],
  refunded: ["refunded"],
  simulation_pending: ["simulation_pending", "simulation_paid", "refund_pending"],
  simulation_paid: ["simulation_paid", "refund_pending"],
  provider_pending: ["provider_pending", "verified_paid", "provider_failed", "refund_pending"],
  provider_failed: ["provider_failed", "provider_pending", "awaiting_proof"],
};

export function canPaymentTransition(from, to) {
  return Boolean(PAYMENT_TRANSITIONS[from]?.includes(to));
}

export function assertPaymentTransition(from, to) {
  if (!canPaymentTransition(from, to))
    throw new LifecycleError("INVALID_PAYMENT_TRANSITION",
      `Payment cannot move from ${from} to ${to}.`);
  return to;
}

export function stampPaymentState(payment, to, { reason = null, now = new Date(), from: fromOverride = null } = {}) {
  const from = fromOverride || derivePaymentState(payment);
  assertPaymentTransition(from, to);
  payment.lifecycleState = to;
  payment.lifecycleHistory ||= [];
  if (from !== to || !payment.lifecycleHistory.length)
    payment.lifecycleHistory.push({ from, to, reason, at: now.toISOString() });
  return to;
}

// Reconciliation visibility: totals per canonical state plus what still
// needs admin action. Simulation money is reported separately and never
// added to verified/refund totals.
export function paymentReconciliation({ payments = [], refunds = [], payouts = [], pools = [], poolId = null } = {}) {
  const inPool = (x) => !poolId || x.poolId === poolId;
  const rows = payments.filter(inPool);
  const byState = {};
  for (const p of rows) {
    const st = derivePaymentState(p);
    byState[st] ||= { count: 0, amount: 0 };
    byState[st].count++; byState[st].amount += Number(p.amount) || 0;
  }
  const refundRows = refunds.filter(inPool);
  const payoutRows = payouts.filter(inPool);
  const sum = (list, pred) => list.filter(pred).reduce((n, x) => n + (Number(x.amount) || 0), 0);
  const refundPendingAmount = sum(refundRows, (r) => r.status === "refund_pending");
  const refundedAmount = sum(refundRows, (r) => ["refunded_manual", "processed"].includes(r.status));
  const payoutPendingAmount = sum(payoutRows, (r) => r.status === "pending_manual_payout");
  const payoutPaidAmount = sum(payoutRows, (r) => r.status === "paid_manual");
  const payoutBlockedAmount = sum(payoutRows, (r) => String(r.status).startsWith("blocked"));
  const needsAttention = [];
  if (byState.proof_pending_verification?.count)
    needsAttention.push(`${byState.proof_pending_verification.count} UPI proof(s) waiting for admin verification`);
  if (refundPendingAmount > 0)
    needsAttention.push(`₹${refundPendingAmount} refund pending — refund to original payer and record UTR`);
  if (payoutPendingAmount > 0)
    needsAttention.push(`₹${payoutPendingAmount} artist payout pending manual payment`);
  if (payoutBlockedAmount > 0)
    needsAttention.push(`₹${payoutBlockedAmount} payout blocked (refund/cancel) — do not pay`);
  // PR12 manual reconciliation: expected shares (frozen split) vs the
  // payments actually recorded, per pool/salon. Artist-direct verified
  // money never sat with the platform; platform-pilot verified money did
  // and still needs payout/refund reconciliation.
  const poolRows = (pools || []).filter((p) => !poolId || p.id === poolId);
  const expectedShares = poolRows.flatMap((p) => (p.assignment?.split || []).map((share) => ({
    poolId: p.id, vendorId: share.vendorId || null, expectedAmount: Number(share.feeShare) || 0,
    expectedAmountPaise: (Number(share.feeShare) || 0) * 100 })));
  const shareKey = (poolIdValue, vendorId) => `${poolIdValue}|${vendorId || ""}`;
  const expectedKeys = new Set(expectedShares.map((x) => shareKey(x.poolId, x.vendorId)));
  const manualRows = rows.filter((p) => p.provider === "manual_upi");
  const unmatchedPayments = manualRows
    .filter((p) => expectedShares.length && !expectedKeys.has(shareKey(p.poolId, p.vendorId)))
    .map((p) => ({ paymentId: p.id, poolId: p.poolId, vendorId: p.vendorId, amount: Number(p.amount) || 0, status: p.status }));
  const amountMismatches = manualRows.flatMap((p) => {
    const share = expectedShares.find((x) => x.poolId === p.poolId && x.vendorId === p.vendorId);
    return share && Number(p.amount) !== share.expectedAmount
      ? [{ paymentId: p.id, poolId: p.poolId, vendorId: p.vendorId,
          expectedAmount: share.expectedAmount, actualAmount: Number(p.amount) || 0 }] : [];
  });
  const utrGroups = new Map();
  for (const p of manualRows) {
    if (p.status === "manual_upi_rejected") continue;
    const key = p.utrHash || (p.utr ? `plain:${String(p.utr).replace(/[\s-]/g, "").toUpperCase()}` : null);
    if (!key) continue;
    if (!utrGroups.has(key)) utrGroups.set(key, []);
    utrGroups.get(key).push(p.id);
  }
  const duplicateUtrs = [...utrGroups.entries()].filter(([, ids]) => ids.length > 1)
    .map(([, paymentIds]) => ({ paymentIds, utrLast4: manualRows.find((p) => p.id === paymentIds[0])?.utrLast4 || null }));
  const verifiedManual = manualRows.filter((p) => p.status === "paid_manual_upi");
  const artistDirectVerifiedAmount = verifiedManual
    .filter((p) => p.recipientType === "artist_direct")
    .reduce((n, p) => n + (Number(p.amount) || 0), 0);
  const platformHeldVerifiedAmount = verifiedManual
    .filter((p) => p.recipientType !== "artist_direct")
    .reduce((n, p) => n + (Number(p.amount) || 0), 0);
  const expectedAmount = expectedShares.reduce((n, x) => n + x.expectedAmount, 0);
  const outstandingShares = expectedShares.filter((share) => !manualRows.some((p) =>
    p.poolId === share.poolId && p.vendorId === share.vendorId &&
    ["paid_manual_upi", "manual_upi_pending_verification"].includes(p.status)));
  if (unmatchedPayments.length)
    needsAttention.push(`${unmatchedPayments.length} manual payment(s) do not match any frozen pool share`);
  if (amountMismatches.length)
    needsAttention.push(`${amountMismatches.length} manual payment amount(s) differ from the frozen share`);
  if (duplicateUtrs.length)
    needsAttention.push(`${duplicateUtrs.length} duplicate UTR group(s) need admin reconciliation`);
  return {
    poolId, byState, expectedShares, expectedAmount,
    expectedSharesPaise: expectedAmount * 100, expectedAmountPaise: expectedAmount * 100,
    outstandingShares, outstandingPaise: outstandingShares.reduce((n, x) => n + x.expectedAmountPaise, 0),
    unmatchedPayments, amountMismatches, duplicateUtrs, duplicateUtrGroups: duplicateUtrs,
    artistDirectVerifiedAmount, platformHeldVerifiedAmount,
    verifiedArtistDirectPaise: artistDirectVerifiedAmount * 100,
    verifiedPlatformHeldPaise: platformHeldVerifiedAmount * 100,
    platformHeldNote: "Artist-direct verified payments were paid to the artist, not held by Muhurat; no platform payout is created for them.",
    verifiedAmount: byState.verified_paid?.amount || 0,
    proofPendingAmount: byState.proof_pending_verification?.amount || 0,
    refundPendingAmount, refundedAmount,
    payoutPendingAmount, payoutPaidAmount, payoutBlockedAmount,
    simulationPaidAmount: byState.simulation_paid?.amount || 0,
    simulationNote: "Simulation amounts are test ledger only — no real money moved.",
    realMoneyNote: "Manual UPI only in pilot; Razorpay/SMS/WhatsApp providers OFF unless configured. Verified means admin checked the UPI/bank statement.",
    needsAttention,
  };
}
