// Step 5 — simplified salon journey (single source of truth).
// One clear next action for a salon, derived only from real pool state.
// Pure module: used by the browser UI and by node tests. It never invents
// bookings, prices or confirmations; unknown state falls back to "add
// bookings" only when the salon has nothing in the pool yet.

export const SALON_JOURNEY_STEPS = [
  "add_bookings",
  "commit_share",
  "wait_pool_fill",
  "approve_backup_fee",
  "pay_share",
  "done_confirmed",
];

export function deriveSalonNextAction({ pool = null, salonId = null, vendorStatus = null, paid = false } = {}) {
  const totalSteps = 4; // 1 add · 2 commit/wait · 3 artist confirms · 4 pay/done
  if (vendorStatus === "pending")
    return { key: "await_admin_approval", step: 1, totalSteps, action: "wait", view: "salon" };
  if (vendorStatus === "rejected")
    return { key: "account_rejected", step: 1, totalSteps, action: "contact_admin", view: "salon" };
  const mine = (pool?.bookings || []).filter((b) => b.vendorId === salonId);
  if (!pool || !mine.length)
    return { key: "add_bookings", step: 1, totalSteps, action: "add_booking", view: "pool" };
  if (["unfilled", "released", "cancelled", "expired"].includes(pool.status))
    return { key: "pool_not_completed", step: 1, totalSteps, action: "add_booking", view: "pool" };
  const a = pool.assignment || null;
  if (a?.feeApprovalRequired && !a.feeApproval?.approved &&
      !(a.feeApproval?.approvedBy || []).includes(salonId))
    return { key: "approve_backup_fee", step: 3, totalSteps, action: "approve_fee", view: "salon" };
  if (pool.status === "open") {
    if (!(pool.commitments || []).includes(salonId))
      return { key: "commit_share", step: 2, totalSteps, action: "commit_share", view: "salon" };
    return { key: "wait_pool_fill", step: 2, totalSteps, action: "wait",
      view: "salon", seatsLeft: Math.max(0, (pool.threshold ?? 6) - (pool.counter ?? 0)) };
  }
  if (pool.status === "assigned")
    return { key: a?.status === "accepted_pending_fee_approval"
      ? "wait_fee_approval_others" : "wait_artist_accept",
      step: 3, totalSteps, action: "wait", view: "salon" };
  if (pool.status === "confirmed") {
    if (!paid)
      return { key: "pay_share", step: 4, totalSteps, action: "pay_share", view: "salon" };
    return { key: "done_confirmed", step: 4, totalSteps, action: "none", view: "salon" };
  }
  return { key: "wait_pool_fill", step: 2, totalSteps, action: "wait", view: "salon" };
}
