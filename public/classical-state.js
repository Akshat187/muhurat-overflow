// Classical dashboard V2 — single-source derivations.
// Every dashboard surface (auth pill, salon agenda, artist schedule,
// admin, travel route, payment ledger) derives from the SAME pool object
// in the SAME state, so screens can never disagree: a collecting pool
// (e.g. 4/6) means the artist is not invited/confirmed and no payment
// is due, everywhere. No mock or hardcoded pool numbers live here.

export const minsOf = (hhmm) => {
  const [h, m] = String(hhmm || "0:0").split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};
export const timeOf = (mins) => {
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

export function derivePoolStage(pool) {
  const counter = pool?.counter ?? 0;
  const threshold = pool?.threshold ?? 6;
  const a = pool?.assignment || null;
  const full = Boolean(pool) && counter >= threshold;
  const collecting = Boolean(pool) && !full;
  // Artist is only invited once the pool is actually full and an
  // assignment exists; confirmed only after accept (+ fee approval).
  const artistState = !pool || collecting || !a ? "not-invited"
    : a.status === "accepted" ? "confirmed"
    : a.status === "accepted_pending_fee_approval" ? "accepted-pending-fee"
    : a.status === "unfilled" || !a.artist ? "unfilled"
    : "invited";
  const confirmed = pool?.status === "confirmed" && artistState === "confirmed";
  return {
    counter, threshold, full, collecting, confirmed, artistState,
    seatsLeft: Math.max(0, threshold - counter),
    // Money is due only for a confirmed pool. Collecting / invited /
    // pending-fee pools show projected (example) figures, never due.
    paymentDue: confirmed,
    paymentState: !pool ? "no-pool" : confirmed ? "due" : collecting ? "not-due-collecting" : "not-due-unconfirmed",
  };
}

// Fee from real state only: assignment, then the artist's own profile
// rate, then the demo artist list / category config carried in state.
export function deriveFee(state, pool, artistVendor = null) {
  return pool?.assignment?.guaranteeFee
    ?? artistVendor?.dayRate
    ?? state?.artists?.[0]?.guaranteeFee
    ?? state?.categories?.["party-makeup"]?.guaranteeFee
    ?? null;
}

// Per-salon money rows from the same pool. At 6/6 the assignment split
// is authoritative; while collecting, shares are a proportional
// projection of the fee over the full threshold and MUST be labelled
// example/projected by the caller (stage.paymentDue is false).
export function deriveSalonMoney(pool, fee) {
  const bookings = pool?.bookings || [];
  const byVendor = new Map();
  for (const b of bookings) {
    const row = byVendor.get(b.vendorId) || { vendorId: b.vendorId, vendor: b.vendor, count: 0, gross: 0, slots: [] };
    row.count += b.count; row.gross += b.count * b.pricePer; row.slots.push(b.slot);
    byVendor.set(b.vendorId, row);
  }
  const split = pool?.assignment?.split || [];
  return [...byVendor.values()].map((row) => {
    const matches = split.filter((x) => x.vendorId === row.vendorId);
    const share = matches.length ? matches.reduce((n, x) => n + x.feeShare, 0)
      : fee != null && pool?.threshold ? Math.round(fee * row.count / pool.threshold) : null;
    const keeps = matches.length ? matches.reduce((n, x) => n + x.keeps, 0)
      : share != null ? row.gross - share : null;
    return { ...row, share, keeps, projected: !matches.length };
  });
}

export function sortedBookings(pool) {
  return [...(pool?.bookings || [])].sort((x, y) =>
    minsOf(x.startTime || x.slot) - minsOf(y.startTime || y.slot));
}

// Next appointment = earliest booking in the selected pool. Contact
// links are exposed ONLY for a logged-in viewer and a real, approved,
// non-demo vendor whose state actually carries tel:/wa.me hrefs
// (the find API's rule). Demo/sample vendors never expose contact.
export function deriveNextAppointment(pool, vendors = [], currentUser = null) {
  const booking = sortedBookings(pool)[0] || null;
  if (!booking) return null;
  const vendor = vendors.find((v) => v.id === booking.vendorId) || null;
  const realVendor = Boolean(vendor) && !vendor.demo && vendor.status === "approved";
  const contact = currentUser && realVendor && (vendor.callHref || vendor.whatsappHref)
    ? { callHref: vendor.callHref || null, whatsappHref: vendor.whatsappHref || null }
    : null;
  return {
    booking, vendor,
    area: vendor?.area || booking.area || pool.area || "",
    start: booking.startTime || booking.slot,
    end: booking.endTime || timeOf(minsOf(booking.startTime || booking.slot) + booking.count * (booking.durationMins || 60)),
    contact,
    contactGate: contact ? "open" : !currentUser ? "login" : vendor?.demo ? "demo" : "unavailable",
  };
}

// Artist day blocks: appointment / travel / buffer, from real bookings
// and real route legs only. Unknown travel stays unknown (warning),
// never an invented minute count.
export function deriveArtistBlocks(pool) {
  const stops = pool?.assignment?.route?.length
    ? [...pool.assignment.route].sort((x, y) => minsOf(x.startTime || x.slot) - minsOf(y.startTime || y.slot))
    : sortedBookings(pool);
  const blocks = [];
  stops.forEach((r, i) => {
    const start = r.startTime || r.slot;
    const workMins = r.count * (r.durationMins || 60);
    const end = r.endTime || timeOf(minsOf(start) + workMins);
    if (i > 0) {
      const leg = (pool.routeLegs || [])[i - 1] || null;
      const unknown = !leg || leg.needsManualVerification || leg.travelMins == null;
      const bufferMins = r.bufferMins ?? leg?.bufferMins ?? 15;
      blocks.push({
        kind: "travel", from: stops[i - 1].vendor, to: r.vendor,
        travelMins: unknown ? null : leg.travelMins,
        distanceKm: unknown ? null : leg.distanceKm ?? null,
        slackMins: unknown ? null : leg.slackMins ?? null,
        latestDeparture: unknown ? null
          : leg.latestDepartureTime || timeOf(minsOf(start) - leg.travelMins - bufferMins),
        bufferMins, unknown, provisional: !unknown && leg.provisional === true,
        start: blocks.length ? blocks[blocks.length - 1].end : null, end: start,
      });
    }
    blocks.push({ kind: "appointment", vendor: r.vendor, vendorId: r.vendorId, count: r.count, start, end, workMins, area: r.area || pool.area || "" });
  });
  return blocks;
}

// Payment ledger rows + reconciliation totals from state payments /
// payouts / refunds for this pool. Status history is the real record
// fields; nothing is fabricated when no payment exists yet.
export function deriveLedger(state, pool, fee) {
  const stage = derivePoolStage(pool);
  const money = deriveSalonMoney(pool, fee);
  const payments = (state?.payments || []).filter((x) => x.poolId === pool?.id);
  const assignmentPayments = pool?.assignment?.payments || [];
  const rows = money.map((row) => {
    const payment = payments.find((x) => x.vendorId === row.vendorId)
      || assignmentPayments.find((x) => x.vendorId === row.vendorId) || null;
    const refund = (state?.refunds || []).find((x) =>
      x.paymentId === payment?.id || (x.poolId === pool?.id && x.vendorId === row.vendorId)) || null;
    return { ...row, payment, refund, expected: payment?.amount ?? row.share,
      status: payment?.status || (stage.paymentDue ? "awaiting_payment" : "not_due") };
  });
  const isVerified = (s) => ["paid_manual_upi", "paid", "PAID"].includes(s);
  const isPending = (s) => ["manual_upi_pending_verification", "pending", "created"].includes(s);
  const payout = (state?.payouts || []).find((x) => x.poolId === pool?.id) || null;
  return {
    stage, rows, payout,
    expectedTotal: rows.reduce((n, r) => n + (r.expected || 0), 0),
    verifiedTotal: rows.filter((r) => isVerified(r.status)).reduce((n, r) => n + (r.expected || 0), 0),
    verifiedCount: rows.filter((r) => isVerified(r.status)).length,
    pendingTotal: rows.filter((r) => isPending(r.status)).reduce((n, r) => n + (r.expected || 0), 0),
    pendingCount: rows.filter((r) => isPending(r.status)).length,
    simulatedCount: rows.filter((r) => r.status === "PAID_SIMULATION").length,
  };
}

// Pool-source label depends ONLY on the pool's own origin flag, never on
// who is viewing: an anonymous visitor seeing a genuine backend pool must
// not be told it is demo, and a signed-in user seeing a demo pool must.
// No pool is its own state, neither demo nor real.
export function poolSourceKey(pool) {
  if (!pool) return "poolSourceNone";
  return pool.demo ? "poolSourceDemo" : "poolSourceReal";
}
