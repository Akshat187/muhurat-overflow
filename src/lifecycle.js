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
