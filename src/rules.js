// Muhurat Overflow Trimmed V2 — deterministic rules engine.
// Rules decide money and assignment. AI (Bedrock) only parses language.
import { createHash } from "node:crypto";
import { pushTrace } from "./trace.js";
import { deriveRouteState, stampRouteState, derivePaymentState, stampPaymentState, stampBookingState, deriveBookingState } from "./lifecycle.js";
export { deriveRouteState, BOOKING_STATES, BOOKING_TRANSITIONS, canBookingTransition, deriveBookingState } from "./lifecycle.js";
export const MAX_BOOKINGS_PER_POOL = 6;
export const MAX_SALONS_PER_POOL = 3;
import { CATEGORY_REGISTRY, typedBooking, vendorCategories } from "./categories.js";
import { validateRouteCapacity, ARTIST_CAPACITY_ERROR_CODES } from "./route-validator.js";
export { validateRouteCapacity } from "./route-validator.js";
export const CATEGORIES = CATEGORY_REGISTRY;
export const ARTISTS = [
  { id: "priya", name: "Priya (demo artist)", area: "Sector 12", guaranteeFee: 4500 },
  { id: "neha", name: "Neha (demo backup)", area: "Sector 12", guaranteeFee: 4800 },
];
export const DEMO_SLOTS = ["10:00", "13:00", "16:00"];
export const ARTIST_INVITE_TIMEOUT_HOURS = 12;
export const CUSTOMER_CONSENT_VERSION = "customer-consent-v1";
export const CUSTOMER_CONSENT_TEXT = "Customer consent: I confirm my customer agreed that a verified pooled artist may do this makeup at my salon; my salon remains responsible for the customer booking.";
export const poolCutoffAt = (pool) => new Date(new Date(pool.date + "T00:00:00Z").getTime() - 48 * 3600e3);
export function consentSlipText(pool, booking) {
  return [
    "Muhurat Overflow — customer consent slip",
    CUSTOMER_CONSENT_TEXT,
    `Salon: ${booking.vendor}`,
    `Pool: ${pool.date} · ${pool.area} · ${booking.slot} · ${booking.count} party makeup booking(s)`,
    `Consent recorded: ${booking.customerConsentAt || "not recorded"}`,
    "No customer name or phone is stored in this slip.",
  ].join("\n");
}
export function addPoolNotice(store, pool, type, message, now = new Date()) {
  pool.notices ||= [];
  const notice = { id: `${pool.id}:${type}:${pool.notices.length + 1}`, type, message,
    at: now.toISOString(), poolId: pool.id, channel: "in_app" };
  let changed = false;
  if (!pool.notices.some((x) => x.type === type && x.message === message)) { pool.notices.push(notice); changed = true; }
  // Real salon owners also get an in-app notification record. This is not
  // WhatsApp/SMS and needs no opt-in because it stays inside their account.
  store.notifications ||= [];
  for (const booking of pool.bookings || []) {
    if (!booking.ownerUserId) continue;
    const id = `inapp-${pool.id}-${type}-${booking.ownerUserId}`;
    if (!store.notifications.some((x) => x.id === id)) {
      changed = true;
      store.notifications.push({ id, userId: booking.ownerUserId, role: "salon",
        channel: "in_app", template: type, message, target: pool.id,
        status: "in_app_unread", attempts: 0, maxAttempts: 0,
        createdAt: now.toISOString(), sentAt: null });
    }
  }
  if (changed) touchPool(pool);
  return notice;
}
export function markPaymentsRefundPending(store, pool, reason, now = new Date()) {
  const before = JSON.stringify([pool.assignment?.payments || [],
    (store.payments || []).filter((x) => x.poolId === pool.id),
    (store.refunds || []).filter((x) => x.poolId === pool.id),
    (store.payouts || []).filter((x) => x.poolId === pool.id)]);
  const at = now.toISOString();
  const refundPaymentIds = new Set();
  for (const payment of pool.assignment?.payments || []) {
    if (["PAID_SIMULATION", "PENDING_SIMULATION"].includes(payment.status)) {
      const simFrom = derivePaymentState(payment);
      payment.previousStatus = payment.status;
      payment.status = payment.status === "PAID_SIMULATION" ? "REFUND_PENDING_SIMULATION" : "REFUND_PENDING";
      payment.refundPendingAt = at; payment.refundReason = reason;
      stampPaymentState(payment, "refund_pending", { from: simFrom, reason, now });
    }
  }
  for (const payment of store.payments || []) {
    if (payment.poolId !== pool.id) continue;
    if (["paid_manual_upi", "manual_upi_pending_verification", "paid", "captured"].includes(payment.status)) {
      const wasUnverified = payment.status === "manual_upi_pending_verification";
      payment.previousStatus = payment.status;
      payment.status = "refund_pending";
      stampPaymentState(payment, "refund_pending",
        { from: derivePaymentState({ status: payment.previousStatus }), reason, now });
      payment.seatStatus = "released_refund_pending";
      payment.verificationState = wasUnverified ? "unverified_check_statement_before_refund" : "verified_owed_refund";
      payment.refundPendingAt = at; payment.refundReason = reason;
      payment.message = wasUnverified
        ? "Pool could not be completed while proof was pending verification. Admin must confirm on the bank/UPI statement whether funds arrived before refunding."
        : "Pool could not be completed. This payment is refund-pending; admin must refund manually to the original payer and record the refund UTR.";
      refundPaymentIds.add(payment.id);
      store.refunds ||= [];
      // Regression guard: a partial refund already processed for this
      // payment must reduce the new refund-pending amount, never be
      // re-pended at full amount (over-refund). Completed records are
      // summed, not reused as the pending record.
      const alreadyRefunded = store.refunds
        .filter((x) => x.paymentId === payment.id &&
          ["refunded_manual", "processed"].includes(x.status))
        .reduce((s, x) => s + (Number(x.amount) || 0), 0);
      const remaining = Math.max(0, (Number(payment.amount) || 0) - alreadyRefunded);
      const remainingPaise = payment.amount > 0 && payment.amountPaise != null
        ? Math.round(payment.amountPaise * remaining / payment.amount)
        : remaining * 100;
      if (remaining <= 0) { payment.status = "refunded";
        stampPaymentState(payment, "refunded", { from: derivePaymentState({ status: payment.previousStatus }), reason, now });
        continue; }
      // One pending refund record per payment: reuse/reactivate an existing
      // non-completed record (e.g. a failed/provider_error attempt with the
      // same deterministic id) instead of pushing a duplicate id
      // mark-refunded could match wrongly.
      // A stale record may carry this payment's deterministic id but a
      // mismatched paymentId (corrupt/legacy row): match by id first and
      // reconcile paymentId below, never push a duplicate id that
      // mark-refunded could match wrongly.
      const existingRefund = store.refunds.find((x) => x.id === `refund-${payment.id}` &&
        !["refunded_manual", "processed"].includes(x.status)) ||
        store.refunds.find((x) => x.paymentId === payment.id &&
          !["refunded_manual", "processed"].includes(x.status) &&
          x.status === "refund_pending");
      if (!existingRefund) {
        // Deterministic id may be held by a completed record: suffix it.
        let refundId = `refund-${payment.id}`;
        for (let n = 2; store.refunds.some((x) => x.id === refundId); n++)
          refundId = `refund-${payment.id}-${n}`;
        store.refunds.push({ id: refundId, paymentId: payment.id,
          poolId: pool.id, vendorId: payment.vendorId,
          source: payment.provider || "manual_upi",
          verificationState: payment.verificationState,
          amount: remaining,
          amountPaise: remainingPaise,
          status: "refund_pending", reason, createdAt: at });
      } else {
        // Reconcile a stale record (failed attempt, wrong amount/references
        // from an earlier state) to this payment before it can be paid out:
        // mark-refunded must never refund a different amount or salon.
        // Completed refunds are left untouched (no duplicate payout).
        if (existingRefund.status !== "refund_pending")
          existingRefund.reactivatedAt = at;
        existingRefund.status = "refund_pending";
        existingRefund.paymentId = payment.id;
        existingRefund.poolId = pool.id;
        existingRefund.vendorId = payment.vendorId;
        existingRefund.source = payment.provider || "manual_upi";
        existingRefund.amount = remaining;
        existingRefund.amountPaise = remainingPaise;
        existingRefund.reason = reason;
        existingRefund.verificationState = payment.verificationState;
      }
    }
  }
  // Never allow artist payouts linked to a cancelled/unfilled or refund-pending pool/payment.
  for (const payout of store.payouts || []) {
    if ((payout.poolId === pool.id || refundPaymentIds.has(payout.paymentId)) &&
        payout.status === "pending_manual_payout") {
      payout.previousStatus = payout.status;
      payout.status = "blocked_refund_pending";
      payout.blockedAt = at;
      payout.blockedReason = reason;
    }
  }
  const after = JSON.stringify([pool.assignment?.payments || [],
    (store.payments || []).filter((x) => x.poolId === pool.id),
    (store.refunds || []).filter((x) => x.poolId === pool.id),
    (store.payouts || []).filter((x) => x.poolId === pool.id)]);
  if (after !== before) touchPool(pool);
}
export function markPoolUnfilled(store, pool, reason, now = new Date()) {
  const routeFrom = deriveRouteState(pool);
  const previous = pool.assignment || {};
  pool.status = "unfilled";
  pool.releasedAt = now.toISOString();
  pool.unfilledReason = reason;
  pool.assignment = { ...previous,
    artist: null,
    lastArtist: previous.artist || previous.lastArtist || null,
    status: "unfilled", phase: "UNFILLED",
    rejectedBy: [...(previous.rejectedBy || [])],
    split: previous.split || [], payments: previous.payments || [],
    guaranteeFee: previous.guaranteeFee ?? null,
    feeApprovalRequired: false,
    feeApproval: previous.feeApproval || { required: false, approved: true, previousFee: null,
      newFee: previous.guaranteeFee ?? null, previousSplit: [], approvedBy: [] },
    unfilledReason: reason, unfilledAt: now.toISOString() };
  stampRouteState(pool, "unfilled", { from: routeFrom, reason, now });
  stampPoolBookings(pool, "cancelled", { reason, now });
  markPaymentsRefundPending(store, pool, reason, now);
  addPoolNotice(store, pool, "pool_unfilled",
    "No artist could take this pool. The pool is unfilled/released, not confirmed. Any submitted payment is refund-pending; arrange customer cover or join another pool.", now);
  touchPool(pool);
  pushTrace(store, "pool_unfilled", { pool: pool.id, reason });
  return pool.assignment;
}
export function demoDate(now = new Date()) {
  // India-local calendar date (Asia/Kolkata), independent of server TZ:
  // around midnight IST the UTC date is still yesterday, which would shift
  // the demo date one day back. Backend and browser must agree.
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t) => Number(parts.find((x) => x.type === t).value);
  const d = new Date(Date.UTC(get("year"), get("month") - 1, get("day") + 14));
  const future = d.toISOString().slice(0, 10);
  return future > "2026-12-25" ? future : "2026-12-25";
}
export function defaultAvailability() {
  const date = demoDate();
  return { priya: { [date]: [...DEMO_SLOTS] }, neha: { [date]: [...DEMO_SLOTS] } };
}
export class RuleError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

export function createStore() {
  return { pools: new Map(), idempotency: new Map(), trace: [], vendors: new Map(), vendorSeq: 0, availability: defaultAvailability(), users: new Map(), sessions: new Map(), audit: [], userSeq: 0 };
}
const key = (b) => `${b.date}|${b.area.trim().toLowerCase()}|${b.category}`;

// PR10 pooling concurrency: every pool carries a monotonic version.
// Mutations bump it exactly once per accepted change; clients may pass
// expectedPoolVersion to fail instead of acting on a stale pool view.
// The Lambda conditional snapshot/manifest write remains the cross-
// process arbiter (replay re-runs these checks on the winner's state).
export function touchPool(pool) {
  pool.version = (Number.isInteger(pool.version) ? pool.version : 1) + 1;
  return pool.version;
}
export function assertPoolVersion(pool, expectedPoolVersion) {
  if (expectedPoolVersion == null) return;
  const version = Number.isInteger(pool?.version) ? pool.version : 1;
  if (!Number.isInteger(expectedPoolVersion) || expectedPoolVersion !== version) {
    const e = new RuleError("POOL_VERSION_CONFLICT",
      `Pool version is ${version}, not ${expectedPoolVersion}. Reload the pool and retry.`);
    e.status = 409; throw e;
  }
}
// Fail-closed pool invariants, checked before and after a booking joins:
// capacity, slot capacity, salon limit and exactly-once trigger can never
// be exceeded, even if a stored pool row was corrupted or hand-edited.
export function assertPoolInvariants(pool, cfg = CATEGORIES[pool?.category]) {
  const fail = (message) => { const e = new RuleError("POOL_INVARIANT_VIOLATION", message); e.status = 409; throw e; };
  if (!pool || !cfg) fail("Pool or category is missing; pooling is blocked until admin reconciles it");
  const bookings = pool.bookings || [];
  const total = bookings.reduce((sum, x) => sum + (Number(x.count) || 0), 0);
  if (bookings.some((x) => !Number.isInteger(x.count) || x.count < 1))
    fail("Pool contains a booking with an invalid guest count");
  if (total > cfg.threshold) fail(`Pool has ${total}/${cfg.threshold} bookings — over capacity`);
  const salons = new Set(bookings.map((x) => x.vendorId || x.vendor));
  if (salons.size > MAX_SALONS_PER_POOL) fail(`Pool has ${salons.size} salons — over the ${MAX_SALONS_PER_POOL}-salon limit`);
  for (const slot of cfg.slots) {
    const used = bookings.filter((x) => x.slot === slot).reduce((sum, x) => sum + x.count, 0);
    if (used > cfg.slotCapacity) fail(`Pool slot ${slot} has ${used}/${cfg.slotCapacity} bookings — over capacity`);
  }
  if (!Number.isInteger(pool.triggerCount || 0) || (pool.triggerCount || 0) < 0 || (pool.triggerCount || 0) > 1)
    fail("Pool trigger count is invalid; the 6/6 trigger must fire exactly once");
  return { total, salonCount: salons.size, version: Number.isInteger(pool.version) ? pool.version : 1 };
}
function stampPoolBookings(pool, to, options = {}) {
  for (const booking of pool.bookings || []) {
    const from = deriveBookingState(booking, pool);
    if (from === to) { stampBookingState(booking, to, { ...options, from }); continue; }
    // Terminal rows stay terminal unless this is explicit pool recovery.
    if (["completed", "cancelled", "no_show"].includes(from) && !options.allowRecovery) continue;
    stampBookingState(booking, to, { ...options, from });
  }
}
// Keep every pool booking row's explicit lifecycleState in step with the
// pool/assignment state after any mutation (legacy rows without a stamp
// are initialised here instead of relying on derivation at read time).
export function syncPoolBookingLifecycle(pool, reason = "pool_mutation", options = {}) {
  if (!pool) return pool;
  const to = pool.status === "confirmed" && pool.assignment?.status === "accepted" ? "confirmed"
    : ["cancelled", "released", "unfilled"].includes(pool.status) ? "cancelled" : "held";
  stampPoolBookings(pool, to, { reason, ...options });
  return pool;
}


// ---- Vendor verification (Level 2 hackathon build) ----
// Join -> Pending -> admin Approve/Reject -> Verified badge. Only approved
// (or clearly-labelled demo) vendors can add bookings. Phone stays masked in
// every public view; OTP/photo/location checks are real-launch steps, not claimed here.
export const DEMO_VENDORS = [
  { id: "demo-salon-a", shopName: "Salon A (demo)", area: "Sector 12", type: "salon", dayRate: 9000, lat: 17.4156, lng: 78.4347 },
  { id: "demo-salon-b", shopName: "Salon B (demo)", area: "Sector 12", type: "salon", dayRate: 11000, lat: 17.4239, lng: 78.4738 },
  { id: "demo-salon-c", shopName: "Salon C (demo)", area: "Sector 12", type: "salon", dayRate: 14000, lat: 17.4483, lng: 78.3915 },
];
export function seedDemoVendors(store) {
  for (const v of DEMO_VENDORS)
    store.vendors.set(v.id, { ...v, ownerName: "Demo", phone: "", workType: "party-makeup", dayRate: v.dayRate || 0, proofLink: "", status: "demo", demo: true });
  // One labelled sample application so the admin approve flow is demoable.
  store.vendors.set("sample-glow", { id: "sample-glow", shopName: "Glow Studio (sample application)", ownerName: "Sample Owner", area: "Sector 12", phone: "9800000001", type: "salon", workType: "party-makeup", dayRate: 6000, proofLink: "https://www.instagram.com/", status: "pending", demo: true });
  return store;
}
export function maskPhone(phone) {
  const d = String(phone || "").replace(/\D/g, "");
  return d.length >= 4 ? "••••••" + d.slice(-4) : "—";
}
export const normalizeProofLink = (link) => {
  try { const u = new URL(String(link || "").trim());
    return (u.hostname.toLowerCase().replace(/^www\./, "") + u.pathname.replace(/\/+$/, "").toLowerCase());
  } catch { return String(link || "").trim().toLowerCase().replace(/\/+$/, ""); }
};
// Fail-closed serializers: viewer null/omitted = anonymous aggregate only.
// INTERNAL_VIEWER is only for domain-internal returns; the API boundary
// re-serializes every mutation result with the real actor before responding.
export const INTERNAL_VIEWER = Object.freeze({ role: "internal" });
// Shared fail-closed demo check: an empty bookings array is NOT a demo pool
// (every() on [] is vacuously true). Used by publicPool and API trace.
export function isDemoPool(pool) {
  return Array.isArray(pool?.bookings) && pool.bookings.length > 0 &&
    pool.bookings.every((b) => b.demo === true);
}
const ARTIST_PROFILE_KEYS = ["category", "guestMinutes", "bridalMinutes", "guestsPerHour",
  "maxGuestsPerDay", "teamSize", "perGuestPrice", "bridalPrice", "areas", "experienceYears",
  "languages", "specialisations", "workingHoursPerDay", "declared"];
export function publicArtistProfile(ap) {
  if (!ap || typeof ap !== "object") return null;
  const out = {};
  for (const k of ARTIST_PROFILE_KEYS) if (ap[k] !== undefined) out[k] = ap[k];
  out.verifiedBadges = Array.isArray(ap.verifiedBadges)
    ? ap.verifiedBadges.filter((x) => typeof x === "string").slice(0, 20) : [];
  return out;
}
export function publicVendor(v, store = null, viewer = null) {
  const proofKey = normalizeProofLink(v.proofLink);
  const duplicateProof = !!(store && proofKey && [...store.vendors.values()].some((x) =>
    x.id !== v.id && x.status !== "rejected" && normalizeProofLink(x.proofLink) === proofKey));
  const privileged = viewer === INTERNAL_VIEWER || viewer?.role === "admin" || (!!viewer && v.ownerUserId === viewer.id);
  // Exact coordinates only for owner/admin/internal — demo vendors too:
  // a demo flag must never be a coordinate-disclosure bypass if seed data
  // is ever replaced by a real vendor. Everyone else gets area only
  // (distance is computed server-side in findVendors before serialization).
  const coordsVisible = privileged;
  return { id: v.id, shopName: v.shopName, area: v.area, city: v.city || "Hyderabad", type: v.type, workType: v.workType,
    dayRate: v.dayRate, proofLink: v.proofLink, status: v.status, demo: !!v.demo,
    ownerUserId: privileged ? (v.ownerUserId || null) : null, duplicateProof: privileged ? duplicateProof : false,
    verified: v.status === "approved",
    verifiedLabel: v.status === "approved" ? "Verified (manual pilot)" : null,
    artistProfile: publicArtistProfile(v.artistProfile), categories: vendorCategories(v),
    lat: coordsVisible ? (v.lat ?? null) : null, lng: coordsVisible ? (v.lng ?? null) : null,
    phoneMasked: v.phone ? maskPhone(v.phone) : (v.phoneMasked || "—"),
    ...(privileged ? { appliedAt: v.appliedAt || null, listingConsent: v.listingConsent === true,
      listingConsentAt: v.listingConsent === true ? (v.listingConsentAt || null) : null,
      listingConsentVersion: v.listingConsent === true ? (v.listingConsentVersion || null) : null,
      verificationState: v.verification?.state || (v.status === "approved" ? "approved_for_listing" : v.status === "rejected" ? "rejected" : "application_received"),
      termsAcceptedAt: v.verification?.termsAcceptedAt || null } : {}) };
}
export function joinVendor(store, input) {
  const shopName = String(input.shopName || "").trim();
  const ownerName = String(input.ownerName || "").trim();
  const area = String(input.area || "").trim();
  const phone = String(input.phone || "").replace(/[\s-]/g, "");
  const type = input.type === "artist" ? "artist" : "salon";
  const workType = String(input.workType || "party-makeup").trim();
  const dayRate = input.dayRate==null||input.dayRate===""?null:Number(input.dayRate);
  const proofLink = String(input.proofLink || "").trim();
  const lat = input.lat === "" || input.lat == null ? null : Number(input.lat);
  const lng = input.lng === "" || input.lng == null ? null : Number(input.lng);
  if ((lat === null) !== (lng === null) || (lat !== null && (!(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180))))
    throw new RuleError("BAD_COORDS", "Salon coordinates must be a valid latitude/longitude pair");
  if (shopName.length < 2 || shopName.length > 80) throw new RuleError("BAD_SHOP", "Shop / artist name required (2–80 characters)");
  if (ownerName.length < 2) throw new RuleError("BAD_OWNER", "Owner name required");
  if (!area) throw new RuleError("BAD_AREA", "Area required");
  if (!/^[6-9]\d{9}$/.test(phone)) throw new RuleError("BAD_PHONE", "Enter a valid 10-digit Indian mobile number");
  let proofUrl = null;
  try { proofUrl = new URL(proofLink); } catch { /* handled below */ }
  if (!proofUrl || proofUrl.protocol !== "https:" || !proofUrl.hostname.includes("."))
    throw new RuleError("BAD_PROOF", "Add a Google Maps or Instagram link (https://…)");
  if (type==="artist" && (!(dayRate > 0) || dayRate > 1000000)) throw new RuleError("BAD_RATE", "Artist must enter own positive day rate");
  if (type!=="artist" && dayRate!==null && (!(dayRate > 0) || dayRate > 1000000)) throw new RuleError("BAD_RATE", "Day rate must be positive if provided");
  for (const v of store.vendors.values())
    if ((v.phone === phone || (v.phoneHash && v.phoneHash === createHash("sha256").update(phone).digest("hex"))) && v.status !== "rejected")
      throw new RuleError("DUPLICATE_VENDOR", "This phone number has already applied");
  const id = "vendor-" + (++store.vendorSeq);
  const ap = input.artistProfile && typeof input.artistProfile === "object" ? input.artistProfile : {};
  const num = (x,max) => { const n=Number(x); return Number.isFinite(n)&&n>0&&n<=max ? n : null; };
  const artistProfile = type === "artist" ? {
    category: ["party-makeup","mehndi"].includes(ap.category) ? ap.category : workType,
    guestMinutes: num(ap.guestMinutes,600), bridalMinutes: num(ap.bridalMinutes,1440),
    guestsPerHour: num(ap.guestsPerHour,50), maxGuestsPerDay: num(ap.maxGuestsPerDay,500),
    teamSize: num(ap.teamSize,50), perGuestPrice: num(ap.perGuestPrice,1000000),
    bridalPrice: num(ap.bridalPrice,1000000), areas: String(ap.areas||area).slice(0,200),
    experienceYears: num(ap.experienceYears,60), languages: String(ap.languages||"").slice(0,120),
    specialisations: String(ap.specialisations||"").slice(0,200),
    declared: true, verifiedBadges: []
  } : null;
  if (artistProfile) {
    const {guestMinutes,bridalMinutes,guestsPerHour,maxGuestsPerDay,teamSize}=artistProfile;
    const workingHours=num(ap.workingHoursPerDay,16);
    artistProfile.workingHoursPerDay=workingHours;
    if (teamSize!==null && (!Number.isInteger(teamSize)||teamSize<1)) throw new RuleError("BAD_CAPACITY","Team size must be at least 1");
    if (guestMinutes && guestsPerHour && guestMinutes*guestsPerHour > 60*(teamSize||1)) throw new RuleError("BAD_CAPACITY","Guests per hour is impossible for guest minutes and team size");
    if (bridalMinutes && bridalMinutes > (workingHours||16)*60) throw new RuleError("BAD_CAPACITY","Bridal minutes exceed working window");
    if (guestMinutes && maxGuestsPerDay) {
      const usable=Math.max(0,(workingHours||10)*60-60); // setup+breaks
      const maxPossible=Math.floor(usable/guestMinutes)*(teamSize||1);
      if (maxGuestsPerDay>maxPossible) throw new RuleError("BAD_CAPACITY","Max guests per day exceeds working hours capacity");
    }
  }
  const appliedAt = new Date().toISOString();
  // Explicit listing consent is separate from applying: only a literal
  // true from the vendor checkbox/API field records consent. Applying,
  // proofLink, or admin approval alone never implies it.
  const listingConsent = input.listingConsent === true;
  const listingConsentAt = listingConsent ? new Date().toISOString() : null;
  const city = String(input.city || "Hyderabad").trim().slice(0, 60) || "Hyderabad";
  const serviceAreas = Array.isArray(input.serviceAreas) ? input.serviceAreas.map((x) => String(x).trim().slice(0, 80)).filter(Boolean).slice(0, 20) : [];
  const travelRadiusKm = input.travelRadiusKm == null || input.travelRadiusKm === "" ? null : Number(input.travelRadiusKm);
  if (travelRadiusKm !== null && (!Number.isFinite(travelRadiusKm) || travelRadiusKm < 0 || travelRadiusKm > 500))
    throw new RuleError("BAD_TRAVEL_RADIUS", "Travel radius must be between 0 and 500 km");
  const vendor = { id, shopName, ownerName, area, city, serviceAreas, travelRadiusKm, phone, type, workType, categories: vendorCategories({workType,categories:input.categories}), dayRate, proofLink, lat, lng, status: "pending", demo: false, ownerUserId: input.ownerUserId || null, artistProfile, contactVault: input.contactVault||null, appliedAt, listingConsent, listingConsentAt, listingConsentVersion: listingConsent ? "listing-consent-v1" : null,
    verification: { state: input.invitedByAdmin ? "invited" : "application_received", identityVerifiedAt: null, identityMethod: null,
      proofVerifiedAt: null, termsAcceptedAt: null, termsVersion: null, decidedBy: null, decidedAt: null,
      history: [{ state: input.invitedByAdmin ? "invited" : "application_received", action: input.invitedByAdmin ? "invite" : "submit_application", actorRole: input.invitedByAdmin ? "admin" : "owner", at: appliedAt }] } };
  store.vendors.set(id, vendor);
  pushTrace(store, "vendor_applied_pending", { vendor: id });
  return publicVendor(vendor, store, INTERNAL_VIEWER);
}
export function reviewVendor(store, vendorId, approve) {
  const v = store.vendors.get(vendorId);
  if (!v) throw new RuleError("NO_VENDOR", "Vendor not found");
  if (v.status !== "pending") throw new RuleError("ALREADY_REVIEWED", `Vendor is already ${v.status}`);
  v.status = approve ? "approved" : "rejected";
  pushTrace(store, approve ? "vendor_approved_verified" : "vendor_rejected", { vendor: vendorId });
  return publicVendor(v, store, INTERNAL_VIEWER);
}
export function requireBookableVendor(store, vendorId) {
  const v = store.vendors.get(vendorId);
  if (!v) throw new RuleError("NO_VENDOR", "Vendor not found — join and get verified first");
  if (v.status === "pending") throw new RuleError("VENDOR_PENDING", "Vendor is pending admin approval and cannot add bookings yet");
  if (v.status === "rejected") throw new RuleError("VENDOR_REJECTED", "Vendor application was rejected and cannot add bookings");
  if (v.status === "suspended") throw new RuleError("VENDOR_SUSPENDED", "Vendor is suspended and cannot add bookings");
  return v; // approved (verified) or demo (labelled sample)
}

export function validateBooking(b, today = new Date().toISOString().slice(0, 10)) {
  const cfg = CATEGORIES[b.category];
  if (!cfg) throw new RuleError("BAD_CATEGORY", "Unknown category");
  if (!cfg.live || cfg.placeholder) { const e=new RuleError("CATEGORY_NOT_LIVE", `${cfg.label} is not live yet (CATEGORY_NOT_LIVE) — join the waitlist`); e.status=403; throw e; }
  if (!b.vendor?.trim()) throw new RuleError("BAD_VENDOR", "Vendor name required");
  const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(b.date || "") ? new Date(b.date + "T00:00:00Z") : null;
  if (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== b.date || b.date < today)
    throw new RuleError("BAD_DATE", "Date must be a real date, today or later (YYYY-MM-DD)");
  if (!b.area?.trim()) throw new RuleError("BAD_AREA", "Area required");
  if (String(b.area).trim().length > 80 || /[\r\n\0#|]/.test(String(b.area)))
    throw new RuleError("BAD_AREA", "Area must be 80 characters or fewer without newlines or special delimiters");
  if (!cfg.slots.includes(b.slot)) throw new RuleError("BAD_SLOT", `Slot must be one of ${cfg.slots.join(", ")}`);
  if (!Number.isInteger(b.count) || b.count < 1 || b.count > cfg.slotCapacity)
    throw new RuleError("BAD_COUNT", `Count must be 1–${cfg.slotCapacity} per slot`);
  if (!(b.pricePer > 0) || b.pricePer > 100000) throw new RuleError("BAD_PRICE", "Price per booking must be positive");
  const bridalRaw = b.bridalCount ?? b.detail?.bridalCount;
  if (bridalRaw !== undefined && bridalRaw !== null &&
      (!Number.isInteger(Number(bridalRaw)) || Number(bridalRaw) < 0 || Number(bridalRaw) > b.count))
    throw new RuleError("BAD_BRIDAL_COUNT", "Bridal count must be a whole number between 0 and the booking count");
  if (b.durationMins !== undefined && (!Number.isFinite(Number(b.durationMins)) || Number(b.durationMins) < 15 || Number(b.durationMins) > 180))
    throw new RuleError("BAD_DURATION", "Makeup duration must be 15–180 minutes per booking");
  // travelMins from a client is IGNORED: travel is calculated automatically
  // from salon coordinates via OSRM (area-coordinate fallback), never guessed.
  if (b.startTime !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.startTime))
    throw new RuleError("BAD_START_TIME", "Appointment start time must be HH:MM (24-hour)");
  if (b.bufferMins !== undefined && (!Number.isFinite(Number(b.bufferMins)) || Number(b.bufferMins) < 15 || Number(b.bufferMins) > 90))
    throw new RuleError("BAD_BUFFER", "Safety buffer must be 15–90 minutes");
  const hasLat = b.lat !== undefined && b.lat !== null && b.lat !== "", hasLng = b.lng !== undefined && b.lng !== null && b.lng !== "";
  if (hasLat !== hasLng || (hasLat && (!(Number(b.lat) >= -90 && Number(b.lat) <= 90) || !(Number(b.lng) >= -180 && Number(b.lng) <= 180))))
    throw new RuleError("BAD_COORDS", "Salon coordinates must be a valid latitude/longitude pair");
  return cfg;
}

// ChatGPT P0: real appointment intervals are enforced, not advisory.
// Each stop: startTime + count*durationMins = endTime. Next stop must start
// at/after prevEnd + travel + safety buffer. Travel uses an OSRM road
// route when available. Step 3 (ChatGPT strict review): when OSRM is
// unavailable the straight-line fallback is PROVISIONAL and conservative —
// road distance is longer than straight-line and Hyderabad traffic is
// slower than the old 25 km/h straight-line estimate, which understated
// travel and could call an impossible route feasible. Zero-gap and overlaps
// at different salons are rejected at booking add AND artist accept.
export const AREA_COORDS = {
  "banjara hills":[17.4156,78.4347],"jubilee hills":[17.4239,78.4738],"madhapur":[17.4483,78.3915],
  "hitech city":[17.4435,78.3772],"gachibowli":[17.4401,78.3489],"kondapur":[17.4622,78.3568],
  "kukatpally":[17.4948,78.3996],"secunderabad":[17.4399,78.4983],"begumpet":[17.4447,78.4664],
  "ameerpet":[17.4375,78.4483],"dilsukhnagar":[17.3688,78.5247],"lb nagar":[17.3457,78.5522],
  "sector 12":[17.4156,78.4347],"hyderabad":[17.3850,78.4867],
};
export function coordsFor(area, lat, lng) {
  if (lat!==null&&lat!==undefined&&lat!==""&&lng!==null&&lng!==undefined&&lng!==""&&Number.isFinite(Number(lat))&&Number.isFinite(Number(lng)))
    return { lat:Number(lat), lng:Number(lng), source:"salon-coordinates" };
  const c=AREA_COORDS[String(area||"").trim().toLowerCase()];
  if(!c) return { lat:null, lng:null, source:"unknown-location" };
  return { lat:c[0], lng:c[1], source:"area-coordinates-fallback" };
}
export const timeMins = (t) => Number(String(t).slice(0,2))*60 + Number(String(t).slice(3,5)||0);
export const minsTime = (m) => `${String(Math.floor(m/60)).padStart(2,"0")}:${String(m%60).padStart(2,"0")}`;
export function appointmentInterval(b) {
  const startTime = b.startTime || b.slot;
  const startMins = timeMins(startTime);
  const workMins = b.count * Number(b.durationMins || 60);
  return { startTime, startMins, workMins, endMins: startMins + workMins, endTime: minsTime(startMins + workMins) };
}
// Provisional fallback constants: estimated road km = straight-line km x
// 1.35, planned at 20 km/h, plus 10 min uncertainty when either end is only
// an area centroid (two salons in one area are not 1 minute apart).
export const PROVISIONAL_ROAD_FACTOR = 1.35;
export const PROVISIONAL_PLANNING_SPEED_KMH = 20;
export const PROVISIONAL_AREA_UNCERTAINTY_MINS = 10;
export function provisionalTravelEstimate(straightLineKm, { areaFallback = false, speedKmh = PROVISIONAL_PLANNING_SPEED_KMH } = {}) {
  const km = Math.max(0, Number(straightLineKm) || 0);
  const speed = Math.min(Math.max(Number(speedKmh) || PROVISIONAL_PLANNING_SPEED_KMH, 1), PROVISIONAL_PLANNING_SPEED_KMH);
  const uncertaintyMins = areaFallback ? PROVISIONAL_AREA_UNCERTAINTY_MINS : 0;
  return { distanceKm: Math.round(km * PROVISIONAL_ROAD_FACTOR * 10) / 10,
    straightLineKm: Math.round(km * 10) / 10,
    travelMins: Math.max(1, Math.ceil(km * PROVISIONAL_ROAD_FACTOR / speed * 60) + uncertaintyMins),
    // Optimistic bound (old straight-line estimate): if even this does not
    // fit, the route is definitely impossible, not merely provisional.
    optimisticTravelMins: Math.max(1, Math.ceil(km / 25 * 60)),
    provisional: true, travelConfidence: "provisional-fallback", conservativeEstimate: true,
    roadFactor: PROVISIONAL_ROAD_FACTOR, planningSpeedKmh: speed, uncertaintyMins };
}
// Normalise a stored leg: OSRM/same-salon legs are road-based; fallback
// legs written before Step 3 stored the understated straight-line estimate,
// so they are re-inflated conservatively at read/feasibility time instead of
// being trusted. New fallback legs carry conservativeEstimate and pass as-is.
export function normalizeTravelLeg(leg) {
  if (!leg || typeof leg !== "object") return leg;
  const source = leg.source || leg.travelSource;
  if (source === "osrm-road-no-traffic" || source === "same-salon")
    return { ...leg, provisional: false, travelConfidence: source === "same-salon" ? "same-salon" : "road-route-no-traffic" };
  if (source === "unknown-location" || leg.travelMins === null || leg.travelMins === undefined)
    return { ...leg, provisional: true, travelConfidence: "unknown-location", needsManualVerification: true };
  if (leg.conservativeEstimate) return { ...leg, provisional: true, travelConfidence: "provisional-fallback" };
  const areaFallback = source === "area-coordinates-fallback";
  if (Number.isFinite(Number(leg.distanceKm)))
    return { ...leg, ...provisionalTravelEstimate(Number(leg.distanceKm), { areaFallback }), source };
  const uncertaintyMins = areaFallback ? PROVISIONAL_AREA_UNCERTAINTY_MINS : 0;
  return { ...leg, travelMins: Math.max(1, Math.ceil(Number(leg.travelMins) * PROVISIONAL_ROAD_FACTOR * 25 / PROVISIONAL_PLANNING_SPEED_KMH) + uncertaintyMins),
    provisional: true, travelConfidence: "provisional-fallback", conservativeEstimate: true, uncertaintyMins };
}
function coordTravelMins(a,b) {
  if((a.vendorId&&a.vendorId===b.vendorId)||(!a.vendorId&&a.vendor&&a.vendor===b.vendor))
    return { travelMins:0, distanceKm:0, source:"same-salon", provisional:false, travelConfidence:"same-salon" };
  if(a.coordSource==="unknown-location"||b.coordSource==="unknown-location")
    return { travelMins:null, distanceKm:null, source:"unknown-location", needsManualVerification:true };
  const ca=coordsFor(a.coordArea||a.area,a.lat,a.lng), cb=coordsFor(b.coordArea||b.area,b.lat,b.lng);
  if(ca.lat===null||cb.lat===null)
    return { travelMins:null, distanceKm:null, source:"unknown-location", needsManualVerification:true };
  const rad=d=>d*Math.PI/180, dLat=rad(cb.lat-ca.lat), dLng=rad(cb.lng-ca.lng);
  const h=Math.sin(dLat/2)**2+Math.cos(rad(ca.lat))*Math.cos(rad(cb.lat))*Math.sin(dLng/2)**2;
  const km=6371*2*Math.asin(Math.sqrt(h));
  const fallback=ca.source!=="salon-coordinates"||cb.source!=="salon-coordinates";
  return { ...provisionalTravelEstimate(km, { areaFallback: fallback }),
    source: fallback?"area-coordinates-fallback":"coordinates-estimate-no-live-traffic" };
}
export function routeLegs(bookings) {
  const stops=[...bookings].map(b=>({...b,...appointmentInterval(b)})).sort((a,b)=>a.startMins-b.startMins);
  const overrides=new Map();
  for(const b of bookings) for(const l of (b.routeTravelLegs||[])) overrides.set(`${l.fromVendorId}|${l.toVendorId}`,l);
  const legs=[];
  for(let i=0;i<stops.length-1;i++){
    const a=stops[i], b=stops[i+1];
    const auto=normalizeTravelLeg(overrides.get(`${a.vendorId}|${b.vendorId}`)||coordTravelMins(a,b));
    const travelMins=auto.travelMins;
    const bufferMins=Math.max(Number(a.bufferMins??15),Number(b.bufferMins??15),15);
    const unknown=travelMins===null||travelMins===undefined;
    const earliestStartMins=unknown?null:a.endMins+travelMins+bufferMins;
    legs.push({fromSlot:a.slot,toSlot:b.slot,fromVendor:a.vendor,toVendor:b.vendor,fromVendorId:a.vendorId||null,toVendorId:b.vendorId||null,
      startTime:a.startTime,endTime:a.endTime,nextStartTime:b.startTime,workMins:a.workMins,
      travelMins:unknown?null:travelMins,bufferMins,gapMins:b.startMins-a.startMins,
      slackMins:unknown?null:b.startMins-earliestStartMins,
      earliestStartTime:unknown?null:minsTime(earliestStartMins),
      latestDepartureTime:unknown?null:minsTime(b.startMins-travelMins-bufferMins),
      needsManualVerification:unknown,distanceKm:auto.distanceKm??null,
      straightLineKm:auto.straightLineKm??null,
      provisional:auto.provisional===true,travelConfidence:auto.travelConfidence||null,
      optimisticTravelMins:auto.optimisticTravelMins??(unknown?null:travelMins),
      definiteSlackMins:unknown?null:(b.startMins-earliestStartMins)+Math.max(0,travelMins-(auto.optimisticTravelMins??travelMins)),
      provisionalTight:auto.provisional===true&&!unknown&&(b.startMins-earliestStartMins)<0,
      needsRouteVerification:auto.provisional===true&&!unknown&&(b.startMins-earliestStartMins)<0,
      travelSource:auto.source,durationMins:Number(a.durationMins||60)});
  }
  return legs;
}
export function routeIsProvisional(bookings) {
  return routeLegs(bookings).some(l=>l.provisional);
}
export function routeConflict(bookings) {
  return routeLegs(bookings).find(l=>l.slackMins<0)||null;
}
export function assertRouteFeasible(bookings, { stage = "booking" } = {}) {
  const legs = routeLegs(bookings);
  const unknown=legs.find(l=>l.needsManualVerification);
  if(unknown) throw new RuleError("ROUTE_LOCATION_UNKNOWN",
    `Route needs manual verification — salon location unknown for ${unknown.fromVendor} → ${unknown.toVendor}. Add salon coordinates or a recognised Hyderabad area; travel is not guessed from a default city centre, so this route cannot be confirmed yet.`);
  // Step 3: a provisional (non-OSRM) leg that only fails the conservative
  // estimate may still collect bookings, flagged needsRouteVerification —
  // booking acceptance must not depend on the public OSRM server being up.
  // But it can never CONFIRM a route (artist accept): confirmation needs an
  // OSRM road route or a slot change. A leg that fails even the optimistic
  // bound is definitely impossible and is rejected at booking too.
  const c=legs.find(l=>l.slackMins<0 && (!l.provisional || l.definiteSlackMins<0 || stage==="confirm"));
  if(c && c.provisional && c.definiteSlackMins>=0) throw new RuleError("ROUTE_PROVISIONAL_TOO_TIGHT",
    `Route cannot be confirmed yet — ${c.fromVendor} → ${c.toVendor} travel is a provisional conservative estimate (${c.travelMins} min + ${c.bufferMins} min buffer, earliest possible start ${c.earliestStartTime}, next starts ${c.nextStartTime}) with no OSRM road route to verify it. Retry when the road route can be checked, or move the appointment later / reduce makeup duration.`);
  if(c) throw new RuleError("ROUTE_TOO_TIGHT",
    `Route too tight — impossible route ${c.startTime}–${c.endTime} at ${c.fromVendor} → next starts ${c.nextStartTime} at ${c.toVendor}: need ${c.travelMins} min travel + ${c.bufferMins} min buffer, earliest possible start ${c.earliestStartTime} (short by ${-c.slackMins} min). Move the appointment later or reduce makeup duration. Travel was calculated automatically (${c.travelSource}${c.provisional ? ", provisional conservative estimate — road route not confirmed" : ""}), not guessed.`);
  return true;
}
// ChatGPT Priority 1: unified route feasibility + capacity gate. Throws the
// first validator error with its stable code; returns the full report
// (metrics + warnings) when feasible.
export function assertRouteCapacity(bookings, { artistProfile = null, stage = "booking", cfg = null, otherBookings = [] } = {}) {
  // Cross-pool travel: legs are computed over this pool + the artist's
  // other committed stops together, so travel between pools (not only
  // within this pool) can block an impossible confirmation.
  const report = validateRouteCapacity({ bookings, legs: routeLegs([...bookings, ...otherBookings]), artistProfile, stage, otherBookings,
    threshold: cfg?.threshold ?? null, slotCapacity: cfg?.slotCapacity ?? null, maxSalons: MAX_SALONS_PER_POOL });
  if (!report.ok) throw new RuleError(report.errors[0].code, report.errors[0].message);
  return report;
}
const bookingFingerprint = (b) => JSON.stringify({
  vendorId: b.vendorId || null, vendor: b.vendor || null, date: b.date, area: b.area,
  category: b.category, slot: b.slot, count: b.count, pricePer: b.pricePer,
  durationMins: Number(b.durationMins || 60), startTime:b.startTime||b.slot, bufferMins:Number(b.bufferMins??15), lat:b.lat??null,lng:b.lng??null,
  customerConsent: b.customerConsent === true,
  bridalCount: b.bridalCount ?? b.detail?.bridalCount ?? null,
  serviceType: b.serviceType ?? b.detail?.serviceType ?? null,
});
function addBookingInner(store, b, idempotencyKey) {
  const fingerprint = bookingFingerprint(b);
  // Entity V3 stores idempotency keys hashed; check raw (snapshot) and
  // hashed (migrated) forms so replay protection survives cutover.
  const hashedKey = idempotencyKey
    ? createHash("sha256").update(String(idempotencyKey)).digest("hex") : null;
  if (idempotencyKey && (store.idempotency.has(idempotencyKey) || store.idempotency.has(hashedKey))) {
    const prior = store.idempotency.get(idempotencyKey) || store.idempotency.get(hashedKey);
    // Backwards-compatible with any in-memory result saved by older code.
    if (prior.fingerprint && prior.fingerprint !== fingerprint)
      throw new RuleError("IDEMPOTENCY_CONFLICT", "Same idempotency key was used for a different booking");
    return { ...(prior.result || prior), duplicate: true };
  }
  const vendorRecord = b.vendorId ? requireBookableVendor(store, b.vendorId) : null;
  // Real salons must confirm customer consent before a booking enters a
  // pool. Labelled demo seed bookings are sample data with no customer.
  if (vendorRecord && !vendorRecord.demo && b.customerConsent !== true)
    throw new RuleError("CUSTOMER_CONSENT_REQUIRED",
      "Customer consent is required: confirm your customer agreed that a verified pooled artist may do this makeup at your salon.");
  if (vendorRecord) b = { ...b, vendor: vendorRecord.shopName, area: b.area || vendorRecord.area,
    lat: b.lat ?? vendorRecord.lat ?? null, lng: b.lng ?? vendorRecord.lng ?? null,
    coordArea: vendorRecord.area };
  const cfg = validateBooking(b, b._today);
  const coords=coordsFor(b.coordArea||b.area,b.lat,b.lng);
  b = { ...b, startTime: b.startTime || b.slot, durationMins: Number(b.durationMins || 60),
    travelMins: null, travelSource: "automatic-osrm-or-area-fallback", bufferMins: Number(b.bufferMins ?? 15),
    lat: coords.lat, lng: coords.lng, coordSource: coords.source, routeTravelLegs: Array.isArray(b.routeTravelLegs)?b.routeTravelLegs:[],
    customerConsent: b.customerConsent === true,
    customerConsentAt: b.customerConsent === true ? (b.customerConsentAt || new Date().toISOString()) : null,
    customerConsentVersion: b.customerConsent === true ? CUSTOMER_CONSENT_VERSION : null };
  b.endTime = appointmentInterval(b).endTime;
  const k = key(b);
  let pool = store.pools.get(k);
  if (!pool) {
    pool = { id: k, date: b.date, area: b.area.trim(), category: b.category, bookings: [], commitments: [], ledger: [], notices: [], status: "open", assignment: null, triggerCount: 0, version: 1 };
    store.pools.set(k, pool);
  }
  pool.version = Number.isInteger(pool.version) ? pool.version : 1;
  assertPoolVersion(pool, b.expectedPoolVersion);
  assertPoolInvariants(pool, cfg);
  if (pool.status !== "open") throw new RuleError("POOL_CLOSED", `Pool is ${pool.status}`);
  const salonIds = new Set(pool.bookings.map((x) => x.vendorId || x.vendor));
  if (!salonIds.has(b.vendorId || b.vendor.trim()) && salonIds.size >= MAX_SALONS_PER_POOL)
    throw new RuleError("POOL_SALON_LIMIT", `Only ${MAX_SALONS_PER_POOL} salons per pool — one artist route covers 3 nearby salons. Start a new pool for another area/date.`);
  const slotUsed = pool.bookings.filter(x => x.slot === b.slot).reduce((s, x) => s + x.count, 0);
  if (slotUsed + b.count > cfg.slotCapacity)
    throw new RuleError("SLOT_FULL", `${b.slot} slot full (${slotUsed}/${cfg.slotCapacity}). Pick another slot — one artist cannot be in two salons at once.`);
  const total = pool.bookings.reduce((s, x) => s + x.count, 0);
  if (total + b.count > cfg.threshold)
    throw new RuleError("OVER_THRESHOLD", `Only ${cfg.threshold - total} places left in this pool`);
  assertRouteFeasible([...pool.bookings, b]);
  assertRouteCapacity([...pool.bookings, b], { cfg });
  pool.bookings.push({ vendor: b.vendor.trim(), vendorId: b.vendorId || null, ownerUserId: b.ownerUserId || store.vendors.get(b.vendorId)?.ownerUserId || null, demo: !!store.vendors.get(b.vendorId)?.demo, slot: b.slot, startTime:b.startTime, endTime:b.endTime, count: b.count, pricePer: b.pricePer, durationMins: b.durationMins, travelMins: null, travelSource:b.travelSource, bufferMins:b.bufferMins, lat:b.lat, lng:b.lng, coordSource:b.coordSource, coordArea:b.coordArea||b.area, area:b.area, routeTravelLegs:b.routeTravelLegs,
    ...typedBooking(b), customerConsent: b.customerConsent, customerConsentAt: b.customerConsentAt,
    customerConsentVersion: b.customerConsentVersion,
    lifecycleState: "held", lifecycleVersion: 1,
    lifecycleHistory: [{ from: null, to: "held", reason: "booking_joined_pool",
      actorId: b.ownerUserId || null, at: new Date().toISOString(), version: 1 }] });
  const newTotal = total + b.count;
  pushTrace(store, "booking_added", { pool: k, counter: `${newTotal}/${cfg.threshold}` });
  let triggered = false;
  if (newTotal === cfg.threshold && pool.triggerCount === 0) { // atomic trigger: exactly once (DynamoDB conditional write on Day 2)
    pool.triggerCount++; triggered = true;
    assignArtist(store, pool);
    pushTrace(store, "threshold_triggered_once", { pool: k, artist: pool.assignment.artist?.id || "unfilled" });
  }
  assertPoolInvariants(pool, cfg);
  touchPool(pool);
  const result = { pool: publicPool(pool, cfg, INTERNAL_VIEWER), triggered, poolVersion: pool.version };
  if (idempotencyKey) store.idempotency.set(idempotencyKey, { fingerprint, result });
  return result;
}

// Transactional booking join: if assignment/route validation fails after
// the booking row was pushed, restore the exact prior pool, idempotency
// and trace state. A failed join never leaves a half-added booking, a
// consumed idempotency key, or a fired trigger behind.
export function addBooking(store, b, idempotencyKey) {
  const poolKey = b?.date && b?.area && b?.category
    ? `${b.date}|${String(b.area).trim().toLowerCase()}|${b.category}` : null;
  // Vendor area may replace caller area inside the inner function; snapshot
  // every pool that could be touched by date/category as a safety net.
  const priorPools = new Map([...store.pools.entries()].map(([id, pool]) => [id, structuredClone(pool)]));
  const priorIdempotency = new Map([...store.idempotency.entries()].map(([id, v]) => [id, structuredClone(v)]));
  const priorTraceLength = store.trace.length;
  const priorNotifications = structuredClone(store.notifications || []);
  try {
    return addBookingInner(store, b, idempotencyKey);
  } catch (error) {
    store.pools = priorPools;
    store.idempotency = priorIdempotency;
    store.trace.length = priorTraceLength;
    if (store.notifications) store.notifications = priorNotifications;
    throw error;
  }
}

// Fee split by number of bookings, not equally by salon and not by revenue:
// ₹4,500 / 6 bookings = ₹750 per booking, so 2 bookings pay ₹1,500.
// Largest-remainder rounding (ties: earlier salon first) makes shares sum
// exactly to the fee, e.g. ₹4,700 over 2+2+2 -> 1567 / 1567 / 1566.
// Works for a partial pool too: 5 bookings -> ₹900 each, 2+2+1 -> 1800/1800/900.
export function splitFee(bookings, guaranteeFee) {
  const total = bookings.reduce((s, x) => s + x.count, 0);
  if (!total) return bookings.map(() => 0);
  const exact = bookings.map((x) => guaranteeFee * x.count / total);
  const shares = exact.map(Math.floor);
  let remainder = guaranteeFee - shares.reduce((s, n) => s + n, 0);
  const order = bookings.map((_, i) => i)
    .sort((a, b) => (exact[b] - shares[b]) - (exact[a] - shares[a]) || a - b);
  for (const i of order) { if (remainder <= 0) break; shares[i]++; remainder--; }
  return shares;
}


// Artist occupancy claim (T22): an artist who has ACCEPTED a route for a
// date — confirmed, or accepted while salons approve a higher backup fee —
// is committed for that date. Invited-only is not a claim yet; the first
// accept claims the date, and no second pool may invite/accept/confirm them.
export function artistCommittedElsewhere(store, pool, artistId) {
  return [...store.pools.values()].find((other) =>
    other.id !== pool.id && other.date === pool.date &&
    other.assignment?.artist?.id === artistId &&
    (other.status === "confirmed" ||
     ["accepted", "accepted_pending_fee_approval"].includes(other.assignment?.status))) || null;
}
// Cross-pool capacity: bookings from other pools this artist already
// committed to on the same date. Invited-only pools are not a claim (T22),
// but a committed route's guests/hours must count against capacity.
export function otherCommittedBookings(store, pool, artistId) {
  return [...store.pools.values()]
    .filter((other) => other.id !== pool.id && other.date === pool.date &&
      other.assignment?.artist?.id === artistId &&
      (other.status === "confirmed" ||
       ["accepted", "accepted_pending_fee_approval"].includes(other.assignment?.status)))
    .flatMap((other) => other.bookings || []);
}
export function artistVendorFor(store, artistId) {
  return [...store.vendors.values()].find((v) => v.type === "artist" && v.ownerUserId === artistId) || null;
}
// Real artists must have a fully declared capacity profile to be invited /
// confirmed (validator fails closed). Only the labelled demo artists
// (priya/neha, no vendor record) are exempt — a real vendor with a missing
// profile is never silently treated as unlimited.
export function capacityProfileFor(store, artistId) {
  const vendor = artistVendorFor(store, artistId);
  if (vendor) return vendor.artistProfile || null;
  return ARTISTS.some((a) => a.id === artistId)
    ? { maxGuestsPerDay: MAX_BOOKINGS_PER_POOL, guestsPerHour: 2, guestMinutes: 30, bridalMinutes: 180, workingHoursPerDay: 12, teamSize: 1 }
    : null;
}
export function eligibleArtists(store, pool, rejectedBy = []) {
  const demoPool = pool.bookings.length > 0 && pool.bookings.every((x) => x.demo || String(x.vendorId || "").startsWith("demo-"));
  if (demoPool) return ARTISTS.filter((a) => !rejectedBy.includes(a.id) &&
      !artistCommittedElsewhere(store, pool, a.id));
  const routeSlots = [...new Set(pool.bookings.map((x) => x.slot))];
  const poolOwnerIds = new Set(pool.bookings.map((x) => x.ownerUserId).filter(Boolean));
  const poolSalons = pool.bookings.map((x) => store.vendors.get(x.vendorId)).filter(Boolean);
  const poolPhones = new Set(poolSalons.map((x) => x.phone).filter(Boolean));
  const phoneHash = (v) => {
    const p = String(v || "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
    return p ? createHash("sha256").update(p).digest("hex") : null;
  };
  const poolPhoneHashes = new Set(poolSalons.map((x) => x.phoneHash || phoneHash(x.phone)).filter(Boolean));
  // Generic placeholder links (instagram.com/example) are not identity;
  // only a specific proof link counts for the self-dealing block.
  const specificProof = (link) => { const k = normalizeProofLink(link);
    const last = k.split("/").pop();
    return k.includes("/") && last.length >= 3 && !["example", "yourshop", "your-shop", "shop", "salon", "artist"].includes(last) ? k : null; };
  const poolProofs = new Set(poolSalons.map((x) => specificProof(x.proofLink)).filter(Boolean));
  const poolRouteLegs = routeLegs(pool.bookings); // per-artist legs below add cross-pool stops
  return [...store.vendors.values()]
    .filter((v) => v.type === "artist" && v.status === "approved" && v.ownerUserId && !rejectedBy.includes(v.ownerUserId))
    // Admin trust SOP: same person cannot be salon + artist in same pool
    // (self-dealing / fake pool), matched by owner id, phone/phoneHash, or proof link.
    .filter((v) => {
      const vPhoneHash = v.phoneHash || phoneHash(v.phone);
      return !poolOwnerIds.has(v.ownerUserId) &&
        !(v.phone && poolPhones.has(v.phone)) &&
        !(vPhoneHash && poolPhoneHashes.has(vPhoneHash)) &&
        !poolProofs.has(specificProof(v.proofLink));
    })
    .filter((v) => {
      const slots = store.availability?.[v.ownerUserId]?.[pool.date];
      return Array.isArray(slots) && routeSlots.every((slot) => slots.includes(slot));
    })
    .filter((v) => !artistCommittedElsewhere(store, pool, v.ownerUserId))
    // Declared artist capacity is enforced at invitation, not discovered
    // on the day: an over-capacity artist is skipped for the next backup.
    // Only artist-capacity errors filter an artist — a route defect
    // (overlap/unknown location/pool cap) must surface as itself at
    // booking/confirm, not silently as "no eligible artist".
    .filter((v) => {
      const other = otherCommittedBookings(store, pool, v.ownerUserId);
      return !validateRouteCapacity({ bookings: pool.bookings,
        legs: other.length ? routeLegs([...pool.bookings, ...other]) : poolRouteLegs,
        artistProfile: v.artistProfile, stage: "invite", otherBookings: other,
        threshold: CATEGORIES[pool.category]?.threshold ?? null,
        slotCapacity: CATEGORIES[pool.category]?.slotCapacity ?? null,
        maxSalons: MAX_SALONS_PER_POOL }).errors
        // Cross-pool travel/overlap is artist-specific (their committed
        // route), so it filters this artist; a defect inside this pool
        // alone still surfaces as itself, not as "no eligible artist".
        .some((e) => ARTIST_CAPACITY_ERROR_CODES.has(e.code) ||
          (other.length > 0 && ["ROUTE_TOO_TIGHT", "ROUTE_PROVISIONAL_TOO_TIGHT",
            "ROUTE_LOCATION_UNKNOWN", "ROUTE_OVERLAP"].includes(e.code)));
    })
    .sort((a, b) => a.dayRate - b.dayRate || a.shopName.localeCompare(b.shopName))
    .map((v) => ({ id: v.ownerUserId, userId: v.ownerUserId, vendorId: v.id, name: v.shopName, area: v.area, guaranteeFee: v.dayRate }));
}
export function assignArtist(store, pool, previous = null) {
  const cfg = CATEGORIES[pool.category];
  const rejectedBy = previous?.rejectedBy || [];
  const artist = eligibleArtists(store, pool, rejectedBy)[0];
  if (!artist) {
    pool.assignment = { ...(previous || {}), artist: null, rejectedBy,
      route: [...pool.bookings].sort((a,b)=>a.slot.localeCompare(b.slot)).map(x=>({slot:x.slot,vendor:x.vendor,vendorId:x.vendorId||null,count:x.count})),
      split: previous?.split || [], guaranteeFee: previous?.guaranteeFee ?? null,
      payments: previous?.payments || [] };
    return markPoolUnfilled(store, pool, "no_eligible_artist");
  }
  const routeFrom = deriveRouteState(pool);
  pool.status = "assigned";
  syncPoolBookingLifecycle(pool, "artist_invited");
  pool.assignment = buildAssignment(pool, cfg, artist, previous);
  pool.assignment.rejectedBy = rejectedBy;
  stampRouteState(pool, rejectedBy.length || pool.assignment.feeApprovalRequired
    ? "backup_invited" : "invited", { from: routeFrom, reason: "artist_invited" });
  return pool.assignment;
}
export function cancellationFeePolicy(pool, now = new Date()) {
  if (!pool) return "unknown";
  if (pool.status === "open") return "pre_lock_free";
  const eventAt = new Date(pool.date + "T00:00:00Z").getTime();
  const hoursBefore = (eventAt - now.getTime()) / 3600e3;
  if (hoursBefore >= 48) return "post_lock_over_48h_admin_review";
  if (hoursBefore >= 24) return "post_lock_48_24h_refill_or_one_slot_share";
  return "under_24h_50pct_artist_share";
}
export function cancelPool(store, poolId, options = {}) {
  const pool = store.pools.get(poolId);
  if (pool) assertPoolVersion(pool, options.expectedPoolVersion);
  if (!pool) throw new RuleError("NO_POOL", "Pool not found");
  const actor = options.actor || null;
  const now = options.now ? new Date(options.now) : new Date();
  if (["cancelled", "released", "unfilled"].includes(pool.status)) {
    const e = new RuleError("POOL_NOT_CANCELLABLE", `A ${pool.status} pool cannot be cancelled here`);
    e.status = 409; throw e;
  }
  if (pool.status === "confirmed" && actor?.role !== "admin") {
    const e = new RuleError("POOL_NOT_CANCELLABLE", "A confirmed pool can only be cancelled by an admin after contacting all parties");
    e.status = 403; throw e;
  }
  const reason = String(options.reason || "pool_cancelled").trim().slice(0, 200) || "pool_cancelled";
  const feePolicy = cancellationFeePolicy(pool, now);
  const routeFrom = deriveRouteState(pool);
  pool.previousStatus = pool.status;
  pool.status = "cancelled";
  pool.cancelledAt = now.toISOString();
  pool.cancellation = {
    reason,
    actorId: actor?.id || null,
    actorRole: actor?.role || "demo",
    previousStatus: pool.previousStatus,
    feePolicy,
    feeNote: "Pilot manual-mediation policy — no automatic charge.",
    cancelledAt: pool.cancelledAt,
  };
  if (pool.assignment) { pool.assignment.status = "cancelled"; pool.assignment.phase = "CANCELLED";
    stampRouteState(pool, "cancelled", { from: routeFrom, reason, now }); }
  stampPoolBookings(pool, "cancelled", { reason, now, actorId: actor?.id || null });
  touchPool(pool);
  markPaymentsRefundPending(store, pool, reason, now);
  addPoolNotice(store, pool, "pool_cancelled",
    `This pool was cancelled (${reason}). Policy: ${feePolicy}. Any verified payment is refund-pending (manual UPI refund with UTR to original payer); linked payouts are blocked.`, now);
  touchPool(pool);
  pushTrace(store, "pool_cancelled", { pool: poolId, feePolicy, previousStatus: pool.previousStatus });
  return publicPool(pool, CATEGORIES[pool.category], INTERNAL_VIEWER);
}
export function recoverPool(store, poolId, today = new Date().toISOString().slice(0, 10), options = {}) {
  const pool = store.pools.get(poolId);
  if (pool) assertPoolVersion(pool, options.expectedPoolVersion);
  if (!pool) throw new RuleError("NO_POOL", "Pool not found");
  if (!["cancelled", "released", "unfilled"].includes(pool.status))
    throw new RuleError("POOL_NOT_RECOVERABLE", `A ${pool.status} pool does not need recovery`);
  if (pool.date < today) throw new RuleError("POOL_EXPIRED", "Pool date has passed and cannot be recovered");
  const hasRefundState = (store.payments || []).some((p) =>
    p.poolId === pool.id && ["refund_pending", "refunded", "partially_refunded"].includes(p.status));
  if (hasRefundState && !options.allowWithPendingRefund) {
    const e = new RuleError("REFUND_IN_PROGRESS",
      "Pool has refund-pending or refunded payments. Admin must reconcile those payments before recovering the pool.");
    e.status = 409; throw e;
  }
  const total = pool.bookings.reduce((sum, x) => sum + x.count, 0);
  pool.cancelledAt = null;
  pool.releasedAt = null;
  pool.unfilledReason = null;
  pool.cancellation = null;
  stampPoolBookings(pool, "held", { reason: "pool_recovered", allowRecovery: true });
  if (total >= CATEGORIES[pool.category].threshold) {
    pool.triggerCount = Math.max(1, pool.triggerCount || 0);
    const previous = pool.assignment || null;
    assignArtist(store, pool, previous);
  } else {
    pool.status = "open"; pool.assignment = null; pool.triggerCount = 0;
  }
  touchPool(pool);
  pushTrace(store, "pool_recovered", { pool: poolId });
  return publicPool(pool, CATEGORIES[pool.category], INTERNAL_VIEWER);
}
export function buildAssignment(pool, cfg, artist, previous = null) {
  const route = [...pool.bookings].sort((a, b) => a.slot.localeCompare(b.slot))
    .map(x => ({ slot: x.slot, startTime:x.startTime||x.slot, endTime:x.endTime||appointmentInterval(x).endTime, vendor: x.vendor, vendorId: x.vendorId || null, count: x.count, durationMins: x.durationMins || 60, travelMins: null, travelSource:"automatic-osrm-or-area-fallback", bufferMins:x.bufferMins??15, lat:x.lat??null, lng:x.lng??null, coordSource:x.coordSource||null, coordArea:x.coordArea||x.area }));
  // Step 8: pilot is free and no platform fee is fixed. The amount comes
  // only from the artist's own profile day rate (runtime), a labelled demo
  // example, or an amount an admin supplies at runtime. A real artist with
  // no rate gets 0/pending — never a hardcoded category fee.
  const isDemoArtist = artist.demo || ["priya", "neha"].includes(artist.id);
  const guaranteeFee = Number(artist.guaranteeFee) > 0 ? Number(artist.guaranteeFee)
    : 0; // demo fee only from labelled demo artist record, never category
  const shares = splitFee(pool.bookings, guaranteeFee);
  // Split is frozen at lock: a later cancel is blocked (POOL_CLOSED) and the
  // committed share stays owed unless the waitlist refills the seat.
  const split = Object.freeze(pool.bookings.map((x, i) => {
    const revenue = x.count * x.pricePer;
    return Object.freeze({ vendor: x.vendor, vendorId: x.vendorId || null, slot: x.slot, count: x.count, revenue, feeShare: shares[i], keeps: revenue - shares[i], lowMargin: revenue - shares[i] <= 0 });
  }));
  // Backup artist may cost more (Priya ₹4,500 -> Neha ₹4,800). Salons agreed
  // the old share, so a higher fee needs their explicit approval before the
  // assignment can be CONFIRMED. Artist accept alone is not enough.
  const baselineFee = previous ? (previous.baselineFee ?? previous.guaranteeFee) : guaranteeFee;
  const previousFee = previous ? baselineFee : null;
  const amountPending = !(guaranteeFee > 0);
  const feeApprovalRequired = amountPending ||
    (previousFee !== null && guaranteeFee > previousFee);
  const invitedAt = new Date();
  const inviteExpiresAt = new Date(Math.min(
    invitedAt.getTime() + ARTIST_INVITE_TIMEOUT_HOURS * 3600e3,
    Math.max(invitedAt.getTime() + 3600e3, new Date(pool.date + "T00:00:00+05:30").getTime() - 12 * 3600e3)));
  return { artist, status: "awaiting_accept", phase: "INVITED", route, split, splitFrozen: true, guaranteeFee, baselineFee, rejectedBy: [],
    invitedAt: invitedAt.toISOString(), inviteExpiresAt: inviteExpiresAt.toISOString(),
    inviteTimeoutHours: ARTIST_INVITE_TIMEOUT_HOURS,
    artistRateSource: isDemoArtist ? "demo_example_only"
      : amountPending ? "amount_pending_admin_supply" : "artist_profile_day_rate",
    // TEST payment simulation only: no real money, no gateway, no settlement.
    payments: split.map((x) => ({ vendor: x.vendor, vendorId: x.vendorId, amount: x.feeShare, status: "PENDING_SIMULATION", simulation: true })),
    feeApprovalRequired,
    feeApproval: { required: feeApprovalRequired, approved: !feeApprovalRequired,
      previousFee, newFee: guaranteeFee,
      proposedAmount: guaranteeFee > 0 ? guaranteeFee : null,
      amountSource: isDemoArtist ? "demo_example_only"
        : amountPending ? "amount_pending_admin_supply" : "artist_profile_day_rate",
      amountPending,
      // Real pools need BOTH every salon and an admin; labelled demo
      // pools keep the salon-only demo flow.
      adminApprovalRequired: !isDemoArtist,
      adminApprovedBy: null, proposedBy: null,
      pilotNote: "Pilot is free; no platform fee is fixed. Amount is artist-set or admin-supplied at runtime and needs salon + admin approval.",
      previousSplit: previous ? previous.split.map((x) => ({ vendor: x.vendor, vendorId: x.vendorId || null, feeShare: x.feeShare, keeps: x.keeps })) : [],
      approvedBy: [] } };
}

// Salon commitment tap, before lock: "I commit my share." A real recorded
// action, not a payment — payment is not handled in this prototype.
export function commitShare(store, poolId, vendorId, options = {}) {
  const pool = store.pools.get(poolId);
  if (pool) assertPoolVersion(pool, options.expectedPoolVersion);
  if (!pool) throw new RuleError("NO_POOL", "Pool not found");
  if (pool.status !== "open") throw new RuleError("POOL_CLOSED", "Pool already locked — commitment is taken before lock");
  const mine = pool.bookings.filter((x) => (x.vendorId || x.vendor) === vendorId);
  if (!mine.length)
    throw new RuleError("NOT_IN_POOL", "Only a salon in this pool can commit its share");
  const alreadyConsented = mine.every((x) => x.customerConsent === true);
  if (!alreadyConsented && options.customerConsent !== true)
    throw new RuleError("CUSTOMER_CONSENT_REQUIRED",
      "Customer consent is required before committing: confirm your customer agreed that a verified pooled artist may do this makeup at your salon.");
  if (!alreadyConsented) {
    const at = options.now ? new Date(options.now).toISOString() : new Date().toISOString();
    for (const booking of mine) {
      booking.customerConsent = true;
      booking.customerConsentAt = at;
      booking.customerConsentVersion = CUSTOMER_CONSENT_VERSION;
    }
  }
  syncPoolBookingLifecycle(pool, "share_committed");
  pool.commitments = pool.commitments || [];
  if (!pool.commitments.includes(vendorId)) {
    pool.commitments.push(vendorId);
    touchPool(pool);
    pushTrace(store, "salon_committed_share", { pool: poolId, vendor: vendorId });
  }
  return publicPool(pool, CATEGORIES[pool.category], INTERNAL_VIEWER);
}

// A salon can leave while the pool is still open (before 6/6). After the
// artist is assigned, leaving would break the route, so it is blocked.
export function cancelBooking(store, poolId, vendorId, options = {}) {
  const pool = store.pools.get(poolId);
  if (pool) assertPoolVersion(pool, options.expectedPoolVersion);
  if (!pool) throw new RuleError("NO_POOL", "Pool not found");
  if (pool.status !== "open") throw new RuleError("POOL_CLOSED", "Pool already reached 6/6 — bookings cannot be removed now");
  const idx = pool.bookings.findIndex((x) => x.vendorId === vendorId);
  if (idx < 0) throw new RuleError("NO_BOOKING", "No booking from this vendor in the pool");
  for (const b of pool.bookings) if (b.vendorId === vendorId && (options.all || b === pool.bookings[idx]))
    stampBookingState(b, "cancelled", { reason: "booking_cancelled_by_salon", from: deriveBookingState(b, pool) });
  let removedCount = 0;
  if (options.all) {
    const keep = [];
    for (const b of pool.bookings) {
      if (b.vendorId === vendorId) removedCount += b.count;
      else keep.push(b);
    }
    pool.bookings = keep;
  } else {
    const [removed] = pool.bookings.splice(idx, 1);
    removedCount = removed.count;
  }
  if (Array.isArray(pool.commitments) && !pool.bookings.some((x) => (x.vendorId || x.vendor) === vendorId)) {
    pool.commitments = pool.commitments.filter((id) => id !== vendorId);
  }
  touchPool(pool);
  pushTrace(store, "booking_removed", { pool: poolId, vendor: vendorId, count: removedCount });
  return publicPool(pool, CATEGORIES[pool.category], INTERNAL_VIEWER);
}

// Post-accept / post-confirmation artist cancellation (pilot policy).
// Tries a backup artist first (preserving fee-approval gate when costlier);
// if none is eligible, marks pool unfilled, blocks payouts, and flags
// verified payments refund-pending to original payer.
export function artistCancelAssignment(store, poolId, artistId, { reason = "artist_cancelled", now = new Date(), expectedPoolVersion = null } = {}) {
  const pool = store.pools.get(poolId);
  if (pool) assertPoolVersion(pool, expectedPoolVersion);
  if (!pool?.assignment) throw new RuleError("NO_ASSIGNMENT", "No assignment for this pool");
  if (!["assigned", "confirmed"].includes(pool.status)) {
    const e = new RuleError("POOL_NOT_ACTIVE", `Pool is ${pool.status} and cannot be cancelled by artist`);
    e.status = 409; throw e;
  }
  const a = pool.assignment;
  if (a.artist?.id !== artistId) throw new RuleError("WRONG_ARTIST", "Only the assigned artist can cancel this route");
  const cleanReason = String(reason || "artist_cancelled").trim().slice(0, 200) || "artist_cancelled";
  a.rejectedBy = [...new Set([...(a.rejectedBy || []), artistId])];
  a.cancelledBy = [...new Set([...(a.cancelledBy || []), { artistId, reason: cleanReason, at: now.toISOString() }])];
  for (const payout of store.payouts || []) {
    if (payout.poolId === pool.id && payout.artistId === artistId && payout.status === "pending_manual_payout") {
      payout.previousStatus = payout.status;
      payout.status = "cancelled_artist_withdrew";
      payout.blockedAt = now.toISOString();
      payout.blockedReason = cleanReason;
    }
  }
  pushTrace(store, "artist_cancelled_post_accept", { pool: poolId, artist: artistId, reason: cleanReason });
  const backup = eligibleArtists(store, pool, a.rejectedBy)[0];
  if (backup) {
    stampPoolBookings(pool, "held", { reason: cleanReason, now });
    assignArtist(store, pool, a);
    pool.assignment.cancelledBy = a.cancelledBy;
    pushTrace(store, "backup_reassigned", { pool: poolId, artist: backup.id });
    if (pool.assignment.feeApprovalRequired)
      pushTrace(store, "fee_approval_required", { pool: poolId, artist: backup.id });
    addPoolNotice(store, pool, "artist_cancelled_backup_invited",
      `The assigned artist cancelled (${cleanReason}). Backup artist ${backup.name} has been invited — not confirmed until accepted${pool.assignment.feeApprovalRequired ? " and revised fee is approved" : ""}.`, now);
    touchPool(pool);
  } else {
    markPoolUnfilled(store, pool, "artist_cancelled_no_backup", now);
  }
  return publicPool(pool, CATEGORIES[pool.category], INTERNAL_VIEWER);
}

// INVITED -> ACCEPTED -> CONFIRMED. Invitation is never confirmation.
// With a costlier backup, ACCEPTED waits for salon fee approval, then CONFIRMED.
export function respondAssignment(store, poolId, artistId, accept, options = {}) {
  const pool = store.pools.get(poolId);
  if (pool) assertPoolVersion(pool, options.expectedPoolVersion);
  if (!pool?.assignment) throw new RuleError("NO_ASSIGNMENT", "No assignment for this pool");
  if (pool.assignment.artist?.id !== artistId) throw new RuleError("WRONG_ARTIST", "Only the assigned artist can respond");
  const a = pool.assignment;
  if (accept && (a.status === "accepted" || a.status === "accepted_pending_fee_approval"))
    return publicPool(pool, CATEGORIES[pool.category], INTERNAL_VIEWER); // duplicate accept: idempotent, no second assignment
  if (a.status !== "awaiting_accept") throw new RuleError("ALREADY_DECIDED", "Assignment already decided");
  if (accept) {
    if (pool.bookings.some((x) => x.ownerUserId && x.ownerUserId === artistId))
      throw new RuleError("SELF_DEALING_BLOCKED", "Same person cannot be salon and artist in the same pool (manual pilot trust rule)");
    assertArtistCanAccept(store, pool, artistId);
    assertRouteFeasible(pool.bookings, { stage: "confirm" });
    assertRouteCapacity(pool.bookings, { stage: "confirm", cfg: CATEGORIES[pool.category],
      artistProfile: capacityProfileFor(store, artistId),
      otherBookings: otherCommittedBookings(store, pool, artistId) });
    pushTrace(store, "artist_accepted", { pool: poolId, artist: artistId });
    if (a.feeApprovalRequired && !a.feeApproval.approved) {
      a.status = "accepted_pending_fee_approval"; a.phase = "ACCEPTED"; pool.status = "assigned";
      stampRouteState(pool, "accepted_pending_fee_approval", { reason: "artist_accepted_fee_pending" });
      pushTrace(store, "accepted_pending_fee_approval", { pool: poolId, artist: artistId });
    } else {
      a.status = "accepted"; a.phase = "CONFIRMED"; pool.status = "confirmed";
      stampRouteState(pool, "confirmed", { reason: "artist_accepted" });
      stampPoolBookings(pool, "confirmed", { reason: "artist_accepted" });
      ensureBackupPayouts(store, pool, a);
      pushTrace(store, "assignment_confirmed", { pool: poolId, artist: artistId });
    }
    touchPool(pool);
  } else {
    a.rejectedBy.push(artistId); pushTrace(store, "artist_rejected", { pool: poolId, artist: artistId });
    const backup = eligibleArtists(store, pool, a.rejectedBy)[0];
    if (backup) {
      assignArtist(store, pool, a);
      touchPool(pool);
      pushTrace(store, "backup_reassigned", { pool: poolId, artist: backup.id });
      if (pool.assignment.feeApprovalRequired)
        pushTrace(store, "fee_approval_required", { pool: poolId, artist: backup.id });
    } else {
      markPoolUnfilled(store, pool, "all_artists_rejected");
    }
  }
  return publicPool(pool, CATEGORIES[pool.category], INTERNAL_VIEWER);
}

// Salons approve the revised (higher) backup fee. No vendorId = approve for
// all pool salons (demo/admin action); with vendorId, that salon only, and
// approval completes when every pool salon has approved. Idempotent.
export function ensureBackupPayouts(store, pool, assignment) {
  if (!store?.payments || !store?.payouts || !assignment?.artist?.id) return;
  const nowIso = new Date().toISOString();
  for (const payment of store.payments) {
    if (payment.poolId !== pool.id || !["paid", "paid_manual_upi"].includes(payment.status)) continue;
    if (payment.recipientType === "artist_direct") continue; // artist already paid directly
    const hasActive = store.payouts.some((x) => x.paymentId === payment.id &&
      ["pending_manual_payout", "paid_manual"].includes(x.status));
    if (!hasActive) {
      store.productionSeq = (store.productionSeq || 0) + 1;
      store.payouts.push({ id: `payout-${store.productionSeq}`, paymentId: payment.id, poolId: pool.id,
        artistId: assignment.artist.id, artistName: assignment.artist.name || null,
        amount: payment.amount, status: "pending_manual_payout", createdAt: nowIso });
    }
  }
}
// Revalidate at fee-approval / fee-proposal time: bookings, the artist's
// declared capacity, cross-pool commitments and the fee split may all have
// changed since invitation/accept. Confirmation must never ride on stale
// checks. Throws before any approval is recorded.
export function revalidateAssignmentForFee(store, pool, { confirming = false } = {}) {
  const a = pool.assignment;
  const fee = Number(a.guaranteeFee);
  const splitSum = (a.split || []).reduce((sum, x) => sum + Number(x.feeShare || 0), 0);
  const proposed = a.feeApproval?.proposedAmount ?? a.feeApproval?.newFee ?? null;
  if (!Number.isInteger(fee) || fee <= 0 || !Array.isArray(a.split) ||
      a.split.length !== pool.bookings.length || splitSum !== fee ||
      (proposed !== null && Number(proposed) !== fee) ||
      a.split.some((x) => !Number.isInteger(x.feeShare) || x.feeShare < 0))
    throw new RuleError("FEE_SPLIT_INVALID",
      `Fee split does not add up to the artist fee (split ${splitSum} vs fee ${a.guaranteeFee}) — fee approval blocked until admin fixes the amount`);
  if (confirming) assertRouteFeasible(pool.bookings, { stage: "confirm" });
  assertRouteCapacity(pool.bookings, {
    stage: confirming ? "confirm" : "invite", cfg: CATEGORIES[pool.category],
    artistProfile: capacityProfileFor(store, a.artist.id),
    otherBookings: otherCommittedBookings(store, pool, a.artist.id) });
}
export function approveRevisedFee(store, poolId, vendorId = null, options = {}) {
  const pool = store.pools.get(poolId);
  if (pool) assertPoolVersion(pool, options.expectedPoolVersion);
  if (!pool?.assignment) throw new RuleError("NO_ASSIGNMENT", "No assignment for this pool");
  const a = pool.assignment;
  if (!a.feeApprovalRequired) throw new RuleError("NO_FEE_APPROVAL", "No revised fee approval is needed for this assignment");
  if (a.feeApproval.approved) return publicPool(pool, CATEGORIES[pool.category], INTERNAL_VIEWER);
  if (pool.status !== "assigned")
    throw new RuleError("POOL_NOT_ACTIVE", `Pool is ${pool.status}; revised fee cannot be approved now`);
  if (!["awaiting_accept", "accepted_pending_fee_approval"].includes(a.status))
    throw new RuleError("ALREADY_DECIDED", "Assignment is no longer awaiting approval");
  syncPoolBookingLifecycle(pool, "backup_fee_approval");
  const salonIds = [...new Set(pool.bookings.map((x) => x.vendorId || x.vendor))];
  if (vendorId && !salonIds.includes(vendorId))
    throw new RuleError("NOT_IN_POOL", "Only a salon in this pool can approve the revised fee");
  // Occupancy re-check at confirmation time: fee approval must never
  // confirm an artist already committed to another pool that date.
  if (a.status === "accepted_pending_fee_approval" && artistCommittedElsewhere(store, pool, a.artist.id))
    throw new RuleError("ARTIST_DOUBLE_BOOKED", "Artist already accepted another pool on this date — double-booking blocked, fee approval not recorded");
  // Capacity/fee may have changed since accept — revalidate before recording
  // any approval; the completing approval confirms, so it gets confirm stage.
  if (!a.feeApproval.amountPending)
    revalidateAssignmentForFee(store, pool, { confirming: a.status === "accepted_pending_fee_approval" });
  if (options.adminId) {
    a.feeApproval.adminApprovedBy = options.adminId;
    pushTrace(store, "backup_fee_admin_approved", { pool: poolId, artist: a.artist.id });
  }
  // No vendorId + no admin = labelled demo action approving for all salons.
  // An admin approving alone does NOT approve on behalf of salons.
  const salonApprovals = vendorId ? [vendorId] : options.adminId ? [] : salonIds;
  for (const id of salonApprovals)
    if (!a.feeApproval.approvedBy.includes(id)) a.feeApproval.approvedBy.push(id);
  const salonsDone = salonIds.every((id) => a.feeApproval.approvedBy.includes(id));
  const adminDone = !a.feeApproval.adminApprovalRequired || Boolean(a.feeApproval.adminApprovedBy);
  if (salonsDone && adminDone && !a.feeApproval.amountPending) {
    a.feeApproval.approved = true;
    pushTrace(store, "revised_fee_approved", { pool: poolId, artist: a.artist.id });
    if (a.status === "accepted_pending_fee_approval") {
      a.status = "accepted"; a.phase = "CONFIRMED"; pool.status = "confirmed";
      stampRouteState(pool, "confirmed", { reason: "backup_fee_approved" });
      stampPoolBookings(pool, "confirmed", { reason: "backup_fee_approved" });
      ensureBackupPayouts(store, pool, a);
      pushTrace(store, "assignment_confirmed", { pool: poolId, artist: a.artist.id });
    }
  }
  syncPoolBookingLifecycle(pool, "backup_fee_approval");
  touchPool(pool);
  return publicPool(pool, CATEGORIES[pool.category], INTERNAL_VIEWER);
}

// Step 8: admin supplies the backup-artist amount at runtime (pilot free,
// no fixed platform fee, nothing hardcoded). Salons must still approve the
// new split; the proposing admin counts as the admin approval. Recomputes
// the split + simulation ledger rows; real payments are untouched.
export function proposeBackupFee(store, poolId, amount, options = {}) {
  const pool = store.pools.get(poolId);
  if (pool) assertPoolVersion(pool, options.expectedPoolVersion);
  if (!pool?.assignment?.artist) throw new RuleError("NO_ASSIGNMENT", "No assignment for this pool");
  if (!options.adminId) { const e = new RuleError("FORBIDDEN", "Only an admin can supply the backup fee amount"); e.status = 403; throw e; }
  const value = Number(amount);
  if (!Number.isInteger(value) || value <= 0 || value > 1000000)
    throw new RuleError("BAD_AMOUNT", "Supply the backup artist amount in whole rupees (positive amount agreed at runtime)");
  const a = pool.assignment;
  if (pool.status !== "assigned" || !["awaiting_accept", "accepted_pending_fee_approval"].includes(a.status))
    throw new RuleError("POOL_NOT_ACTIVE", `Pool is ${pool.status}; backup fee cannot be proposed now`);
  assertRouteCapacity(pool.bookings, { stage: "invite", cfg: CATEGORIES[pool.category],
    artistProfile: capacityProfileFor(store, a.artist.id),
    otherBookings: otherCommittedBookings(store, pool, a.artist.id) });
  const previousSplit = (a.split || []).map((x) => ({ vendor: x.vendor, vendorId: x.vendorId || null, feeShare: x.feeShare, keeps: x.keeps }));
  const shares = splitFee(pool.bookings, value);
  a.split = Object.freeze(pool.bookings.map((x, i) => {
    const revenue = x.count * x.pricePer;
    return Object.freeze({ vendor: x.vendor, vendorId: x.vendorId || null, slot: x.slot, count: x.count,
      revenue, feeShare: shares[i], keeps: revenue - shares[i], lowMargin: revenue - shares[i] <= 0 });
  }));
  a.guaranteeFee = value;
  a.payments = a.split.map((x) => ({ vendor: x.vendor, vendorId: x.vendorId, amount: x.feeShare,
    status: "PENDING_SIMULATION", simulation: true, lifecycleState: "simulation_pending" }));
  a.feeApprovalRequired = true;
  a.feeApproval = { required: true, approved: false,
    previousFee: a.feeApproval?.previousFee ?? a.baselineFee ?? null,
    newFee: value, proposedAmount: value, amountSource: "admin_supplied_runtime",
    amountPending: false, adminApprovalRequired: true,
    adminApprovedBy: options.adminId, proposedBy: options.adminId,
    proposedAt: new Date().toISOString(),
    pilotNote: "Pilot is free; no platform fee is fixed. Amount supplied by admin at runtime; every salon must approve.",
    previousSplit, approvedBy: [] };
  if (a.status === "accepted" ) { a.status = "accepted_pending_fee_approval"; a.phase = "ACCEPTED"; }
  syncPoolBookingLifecycle(pool, "backup_fee_proposed");
  touchPool(pool);
  pushTrace(store, "backup_fee_proposed", { pool: poolId, artist: a.artist.id, amount: value });
  pushTrace(store, "fee_approval_required", { pool: poolId, artist: a.artist.id });
  return publicPool(pool, CATEGORIES[pool.category], INTERNAL_VIEWER);
}

// ---- Judge demo: availability, payment simulation, calculators ----
// Availability calendar (demo): artist toggles date/slots. Accept is blocked
// if a route slot is unavailable or artist already CONFIRMED same date.
export function setAvailability(store, artistId, date, slots) {
  const realArtist = [...store.vendors.values()].some((v) => v.type === "artist" && v.ownerUserId === artistId);
  if (!ARTISTS.some((a) => a.id === artistId) && !realArtist) throw new RuleError("NO_ARTIST", "Artist not found");
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date || "") ? new Date(date + "T00:00:00Z") : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date)
    throw new RuleError("BAD_DATE", "Date must be a real YYYY-MM-DD date");
  if (!Array.isArray(slots) || slots.some((x) => !DEMO_SLOTS.includes(x)))
    throw new RuleError("BAD_SLOT", `Slots must be from ${DEMO_SLOTS.join(", ")}`);
  // TC-08: reserved (invited/accepted-pending) slots are protected too,
  // not only CONFIRMED — removing one silently broke the pending accept.
  const conflict = [...store.pools.values()].find((pool) => pool.date === date &&
    ["assigned", "confirmed"].includes(pool.status) &&
    (pool.status === "confirmed" || ["awaiting_accept", "accepted_pending_fee_approval", "accepted"].includes(pool.assignment?.status)) &&
    pool.assignment?.artist?.id === artistId && pool.assignment.route.some((r) => !slots.includes(r.slot)));
  if (conflict) throw new RuleError(conflict.status === "confirmed" ? "ARTIST_DOUBLE_BOOKED" : "RESERVED_SLOT_LOCKED",
    `Reserved route slot cannot be removed: you are ${conflict.assignment.status === "accepted" ? "CONFIRMED" : "invited/reserved"} for ${conflict.area} on ${date}. Reject the route first if you cannot do it.`);
  store.availability = store.availability || defaultAvailability();
  store.availability[artistId] = store.availability[artistId] || {};
  store.availability[artistId][date] = [...new Set(slots)].sort();
  pushTrace(store, "artist_availability_updated", { artist: artistId });
  return { artistId, date, slots: store.availability[artistId][date] };
}
export function assertArtistCanAccept(store, pool, artistId) {
  const avail = store.availability?.[artistId]?.[pool.date];
  if (!ARTISTS.some((a) => a.id === artistId) && !avail)
    throw new RuleError("ARTIST_UNAVAILABLE", `Artist has not opened availability on ${pool.date}`);
  if (avail) {
    const missing = pool.assignment.route.map((r) => r.slot).filter((slot) => !avail.includes(slot));
    if (missing.length) throw new RuleError("ARTIST_UNAVAILABLE", `Artist unavailable at ${missing.join(", ")} on ${pool.date} — reject to invite backup`);
  }
  const committed = artistCommittedElsewhere(store, pool, artistId);
  if (committed)
    throw new RuleError("ARTIST_DOUBLE_BOOKED",
      `Artist already ${committed.status === "confirmed" ? "CONFIRMED" : "accepted (waiting for salon fee approval)"} for another pool on this date — double-booking blocked`);
}
// TEST payment simulation: records a ledger entry only. No gateway, no real
// money, no settlement. Idempotent per salon.
export function payShareSimulation(store, poolId, vendorId, options = {}) {
  const pool = store.pools.get(poolId);
  if (pool) assertPoolVersion(pool, options.expectedPoolVersion);
  if (!pool?.assignment) throw new RuleError("NO_ASSIGNMENT", "No assignment for this pool");
  if (pool.status !== "confirmed" || pool.assignment.phase !== "CONFIRMED")
    throw new RuleError("NOT_CONFIRMED", "Payment simulation opens only after assignment is CONFIRMED");
  const payment = (pool.assignment.payments || []).find((x) => x.vendorId === vendorId);
  if (!payment) throw new RuleError("NOT_IN_POOL", "Only a salon in this pool can pay its share (simulation)");
  if (payment.status === "PAID_SIMULATION") return publicPool(pool, CATEGORIES[pool.category], INTERNAL_VIEWER);
  const simPayFrom = derivePaymentState(payment);
  payment.status = "PAID_SIMULATION"; payment.paidAt = new Date().toISOString();
  stampPaymentState(payment, "simulation_paid", { from: simPayFrom, reason: "payment_simulation_only" });
  pool.ledger = pool.ledger || [];
  pool.ledger.push({ id: `sim-${pool.ledger.length + 1}`, type: "payment_simulation", simulation: true,
    vendorId, vendor: payment.vendor, amount: payment.amount, status: "PAID_SIMULATION", at: payment.paidAt });
  touchPool(pool);
  pushTrace(store, "payment_simulation_paid", { pool: poolId, vendor: vendorId });
  return publicPool(pool, CATEGORIES[pool.category], INTERNAL_VIEWER);
}
// Route feasibility with MANUAL estimates only (no maps): work + travel + buffer vs slot gap.
export function routeFeasibility({ counts = [2, 2, 2], durationMins = 60, distancesKm = [3, 3], speedKmh = 25, bufferMins = 15, gapMins = 180 } = {}) {
  const nums = [...counts, durationMins, ...distancesKm, speedKmh, bufferMins, gapMins];
  if (nums.some((n) => !(Number(n) >= 0)) || !(speedKmh > 0) || !(durationMins > 0))
    throw new RuleError("BAD_ROUTE_INPUT", "Route inputs must be positive numbers");
  const legs = distancesKm.map((km, i) => {
    const workMins = counts[i] * durationMins;
    const travelMins = Math.ceil(km / speedKmh * 60);
    const slackMins = gapMins - workMins - travelMins - bufferMins;
    return { from: DEMO_SLOTS[i], to: DEMO_SLOTS[i + 1], workMins, travelMins, bufferMins, gapMins, slackMins, feasible: slackMins >= 0, provisional: true };
  });
  return { feasible: legs.every((l) => l.feasible), legs, manualEstimate: true, provisional: true,
    feasibilityBasis: "provisional-manual-estimate" };
}
// Savings calculator: alone (full fee / reject) vs pool share.
export function savingsCalculator({ bookings, pricePer, artistFeeAlone, poolFee, poolBookings = 6 } = {}) {
  if ([bookings, pricePer, artistFeeAlone, poolFee, poolBookings].some((n) => !(Number(n) > 0)) || bookings > poolBookings)
    throw new RuleError("BAD_CALC_INPUT", "Calculator inputs must be positive and bookings within pool");
  const revenue = bookings * pricePer;
  const poolShare = Math.round(poolFee * bookings / poolBookings);
  return { revenue, aloneFee: artistFeeAlone, aloneAfterFee: revenue - artistFeeAlone,
    rejectAfter: 0, poolShare, poolAfterFee: revenue - poolShare,
    savingVsAlone: (revenue - poolShare) - (revenue - artistFeeAlone) };
}

// EventBridge Scheduler job on Day 2; pure function here for tests.
export function checkCutoff(store, now = new Date()) {
  const released = [];
  for (const pool of store.pools.values()) {
    if (pool.status !== "open") continue;
    const cutoff = new Date(pool.date + "T00:00:00Z"); cutoff.setUTCHours(cutoff.getUTCHours() - 48);
    if (now >= cutoff) { pool.status = "released"; stampPoolBookings(pool, "cancelled", { reason: "pool_released_48h", now }); touchPool(pool); released.push(pool.id); }
  }
  return released;
}

// EventBridge Scheduler calls this on AWS; /api/jobs/run calls it locally.
// 48h: release an incomplete pool. Artist invite: 12h response window, then
// backup is invited; if the backup chain is exhausted the pool is unfilled,
// salons get an in-app notice and submitted payments become refund-pending.
// Manual UPI: seat is held while pending until admin decision or the pool
// verification cut-off (48h before pool date; if submitted after that, the
// deadline is pool-date midnight), then released/refund-pending.
// 24h: one reminder for an assigned/confirmed route (in-app only).
export function runScheduledJobs(store, now = new Date()) {
  const jobs = [];
  for (const pool of store.pools.values()) {
    const eventAt = new Date(pool.date + "T00:00:00Z");
    const cutoffAt = poolCutoffAt(pool);
    const reminderAt = new Date(eventAt.getTime() - 24 * 3600e3);

    // Manual-UPI verification deadline first: an unverified payment must not
    // silently keep a confirmed seat past the cut-off.
    const expiredPayments = (store.payments || []).filter((x) =>
      x.poolId === pool.id && x.provider === "manual_upi" &&
      x.status === "manual_upi_pending_verification" &&
      x.verificationDeadlineAt && now >= new Date(x.verificationDeadlineAt));
    if (expiredPayments.length && pool.status === "confirmed") {
      const affectedVerifiedPaymentIds = (store.payments || [])
        .filter((x) => x.poolId === pool.id && ["paid_manual_upi", "paid", "captured"].includes(x.status))
        .map((x) => x.id);
      for (const payment of expiredPayments) {
        payment.seatStatus = "released_refund_pending";
        payment.verificationExpiredAt = now.toISOString();
      }
      markPoolUnfilled(store, pool, "manual_upi_verification_cutoff", now);
      pool.unfilledDetails = {
        expiredUnverifiedPaymentIds: expiredPayments.map((x) => x.id),
        affectedVerifiedPaymentIds,
      };
      if (affectedVerifiedPaymentIds.length) {
        addPoolNotice(store, pool, "verified_payments_priority_refund",
          `${affectedVerifiedPaymentIds.length} already-verified salon payment(s) require priority manual refund to the original payer; payouts are blocked.`, now);
      }
      touchPool(pool);
      const job = { type: "manual_upi_verification_expired", pool: pool.id, at: now.toISOString(),
        payments: expiredPayments.map((x) => x.id),
        affectedVerifiedPaymentIds };
      jobs.push(job); pushTrace(store, job.type, { pool: job.pool, affectedVerifiedCount: affectedVerifiedPaymentIds.length });
      continue;
    }

    if (pool.status === "open" && now >= cutoffAt) {
      pool.status = "released";
      pool.releasedAt = now.toISOString();
      stampPoolBookings(pool, "cancelled", { reason: "pool_released_48h", now });
      touchPool(pool);
      addPoolNotice(store, pool, "pool_released_48h",
        "This pool did not reach 6/6 by the 48-hour cut-off, so it is released. No artist is confirmed and no pool fee is due.", now);
      const job = { type: "pool_released_48h", pool: pool.id, at: now.toISOString() };
      jobs.push(job); pushTrace(store, job.type, { pool: job.pool });
      continue;
    }

    const a = pool.assignment;
    if (pool.status === "assigned" && a?.status === "awaiting_accept" && a.artist &&
        a.inviteExpiresAt && now >= new Date(a.inviteExpiresAt)) {
      const timedOutArtist = a.artist.id;
      a.rejectedBy = [...new Set([...(a.rejectedBy || []), timedOutArtist])];
      a.timedOutBy = [...new Set([...(a.timedOutBy || []), timedOutArtist])];
      pushTrace(store, "artist_invite_timeout", { pool: pool.id, artist: timedOutArtist });
      const backup = eligibleArtists(store, pool, a.rejectedBy)[0];
      if (backup) {
        assignArtist(store, pool, a);
        pool.assignment.timedOutBy = a.timedOutBy;
        pushTrace(store, "backup_reassigned", { pool: pool.id, artist: backup.id });
        if (pool.assignment.feeApprovalRequired)
          pushTrace(store, "fee_approval_required", { pool: pool.id, artist: backup.id });
        addPoolNotice(store, pool, "artist_invite_timeout",
          "The invited artist did not respond in time, so the next backup artist was invited. The pool is not confirmed until an artist accepts.", now);
        touchPool(pool);
        jobs.push({ type: "artist_invite_timeout_backup", pool: pool.id,
          artist: timedOutArtist, backup: backup.id, at: now.toISOString() });
      } else {
        markPoolUnfilled(store, pool, "all_artists_rejected_or_timed_out", now);
        jobs.push({ type: "pool_unfilled_artist_timeout", pool: pool.id,
          artist: timedOutArtist, at: now.toISOString() });
      }
      continue;
    }

    if ((pool.status === "assigned" || pool.status === "confirmed") && now >= reminderAt && !pool.reminderSentAt) {
      pool.reminderSentAt = now.toISOString();
      touchPool(pool);
      const job = { type: "route_reminder_24h", pool: pool.id, artist: pool.assignment?.artist?.id || null, at: now.toISOString() };
      jobs.push(job); pushTrace(store, job.type, { pool: job.pool, ...(job.artist ? { artist: job.artist } : {}) });
    }
  }
  return jobs;
}

// Step 1 (ChatGPT strict review P1): explicit allowlist serializers for
// pool data. viewer: null/omitted = anonymous (fail-closed); object =
// logged-in actor; INTERNAL_VIEWER = domain-internal return only.
// Full detail only for labelled demo pools and admins. A participant salon
// sees full detail for its OWN booking/split/payment/ledger rows only; the
// assigned artist sees route/timing, never salon prices/consent. Everyone else gets
// aggregate pool progress only — no ownerUserId, customer/consent data,
// prices, exact coordinates, money split, ledger or payment ids.
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, obj[k]]));
export function isPoolParticipant(pool, viewer) {
  if (!viewer) return false;
  if (viewer.role === "admin") return true;
  return pool.bookings.some((b) => b.ownerUserId && b.ownerUserId === viewer.id) ||
    pool.assignment?.artist?.id === viewer.id;
}
const publicRouteTravelLegs = (legs) => (Array.isArray(legs) ? legs : []).map((l) =>
  pick(normalizeTravelLeg(l), ["fromVendorId", "toVendorId", "distanceKm", "travelMins", "source", "needsManualVerification", "provisional", "travelConfidence"]));
const publicBooking = (pool, b, level, coordsVisible = true) => ({
  ...pick(b, ["vendor", "vendorId", "demo", "slot", "startTime", "endTime", "count", "area", "categoryId"]),
  lifecycleState: deriveBookingState(b, pool),
  lifecycleVersion: Number.isInteger(b.lifecycleVersion) ? b.lifecycleVersion : 1,
  ...(level === "full" ? { lifecycleHistory: b.lifecycleHistory || [] } : {}),
  ...(level === "full" ? {
    ...pick(b, ["pricePer", "durationMins", "bufferMins", "travelMins", "travelSource",
      "lat", "lng", "coordSource", "coordArea", "schemaVersion",
      "customerConsent", "customerConsentAt", "customerConsentVersion"]),
    routeTravelLegs: publicRouteTravelLegs(b.routeTravelLegs),
    ...(coordsVisible ? {} : { lat: null, lng: null }),
    consentSlipText: b.customerConsent ? consentSlipText(pool, b) : null,
  } : level === "route" ? {
    // Assigned artist: route/timing only, never salon price or consent data.
    ...pick(b, ["durationMins", "bufferMins", "travelMins", "travelSource",
      "lat", "lng", "coordSource", "coordArea"]),
    routeTravelLegs: publicRouteTravelLegs(b.routeTravelLegs),
    pricePer: null, consentSlipText: null,
  } : { pricePer: null, consentSlipText: null }),
});
const publicAssignment = (a, ctx) => {
  if (!a) return null;
  const { full, participant, artistSelf, ownVendorIds, coordsFull } = ctx;
  const money = full || participant;
  // Split transparency: participants see every feeShare (fairness check),
  // but revenue/keeps only for their own salon (or full/admin/demo).
  const splitRow = (x) => full || ownVendorIds.has(x.vendorId)
    ? pick(x, ["vendor", "vendorId", "slot", "count", "revenue", "feeShare", "keeps", "lowMargin"])
    : participant ? pick(x, ["vendor", "vendorId", "slot", "count", "feeShare"]) : null;
  const artist = a.artist ? {
    ...pick(a.artist, ["name", "area", "vendorId"]),
    guaranteeFee: money ? (a.artist.guaranteeFee ?? null) : null,
    id: full || participant ? (a.artist.id ?? null) : null,
    ...(full ? pick(a.artist, ["userId"]) : {}),
  } : null;
  return {
    ...pick(a, ["status", "phase", "splitFrozen", "feeApprovalRequired", "inviteExpiresAt", "artistRateSource", "unfilledReason", "unfilledAt"]),
    routeState: a.routeState || null,
    routeHistory: full ? (a.routeHistory || []) : [],
    guaranteeFee: money ? (a.guaranteeFee ?? null) : null,
    baselineFee: money ? (a.baselineFee ?? null) : null,
    artist,
    lastArtist: full && a.lastArtist ? { ...pick(a.lastArtist, ["name", "area", "guaranteeFee", "vendorId"]), id: a.lastArtist.id ?? null } : null,
    route: (a.route || []).map((x) => full || artistSelf || ownVendorIds.has(x.vendorId)
      ? { ...pick(x, ["slot", "startTime", "endTime", "vendor", "vendorId", "count", "durationMins", "travelMins", "travelSource", "bufferMins", "lat", "lng", "coordSource", "coordArea"]),
          ...(coordsFull || artistSelf || ownVendorIds.has(x.vendorId) ? {} : { lat: null, lng: null }) }
      : participant ? pick(x, ["slot", "startTime", "endTime", "vendor", "vendorId", "count"])
      : pick(x, ["slot", "vendor", "vendorId", "count"])),
    split: Object.freeze((a.split || []).map(splitRow).filter(Boolean).map((x) => Object.freeze(x))),
    // Financial isolation: a salon sees only its own payment rows; the
    // assigned artist sees none (fee total above is the permitted fee info).
    payments: (a.payments || [])
      .filter((p) => full || ownVendorIds.has(p.vendorId))
      .map((p) => ({ ...pick(p, ["vendor", "vendorId", "amount", "status", "simulation", "previousStatus", "refundPendingAt", "refundReason"]), lifecycleState: derivePaymentState(p) })),
    feeApproval: a.feeApproval ? {
      ...pick(a.feeApproval, ["required", "approved", "amountSource", "amountPending",
        "adminApprovalRequired", "pilotNote"]),
      proposedAmount: money ? (a.feeApproval.proposedAmount ?? null) : null,
      adminApproved: Boolean(a.feeApproval.adminApprovedBy),
      proposedBy: full ? (a.feeApproval.proposedBy || null) : null,
      previousFee: money ? (a.feeApproval.previousFee ?? null) : null,
      newFee: money ? (a.feeApproval.newFee ?? null) : null,
      previousSplit: (a.feeApproval.previousSplit || []).map(splitRow).filter(Boolean),
      approvedBy: full ? (a.feeApproval.approvedBy || []) : [],
    } : null,
    rejectedBy: full ? (a.rejectedBy || []) : [],
    timedOutBy: full ? (a.timedOutBy || []) : [],
  };
};
export function publicPool(pool, cfg = CATEGORIES[pool.category], viewer = null) {
  const total = pool.bookings.reduce((s, x) => s + x.count, 0);
  const cutoff = new Date(pool.date + "T00:00:00Z"); cutoff.setUTCHours(cutoff.getUTCHours() - 48);
  const openSlots = cfg.slots.filter((s) => pool.bookings.filter((x) => x.slot === s).reduce((n, x) => n + x.count, 0) < cfg.slotCapacity);
  const expired = pool.date < demoDate();
  const demoPool = isDemoPool(pool);
  const full = viewer === INTERNAL_VIEWER || viewer?.role === "admin" || demoPool;
  const ownVendorIds = new Set(viewer && !full
    ? pool.bookings.filter((b) => b.ownerUserId && b.ownerUserId === viewer.id).map((b) => b.vendorId) : []);
  const artistSelf = !!viewer && !full && pool.assignment?.artist?.id === viewer.id;
  const participant = ownVendorIds.size > 0 || artistSelf;
  const coordsFull = viewer === INTERNAL_VIEWER || viewer?.role === "admin";
  const ctx = { full, participant, artistSelf, ownVendorIds, coordsFull };
  return { id: pool.id, date: pool.date, area: pool.area, category: pool.category, status: pool.status, demo: demoPool,
    version: Number.isInteger(pool.version) ? pool.version : 1,
    expired, displayStatus: expired && ["open","released","unfilled"].includes(pool.status) ? "expired" : pool.status,
    counter: total, threshold: cfg.threshold,
    bookings: pool.bookings.map((b) => publicBooking(pool, b,
      full || ownVendorIds.has(b.vendorId) ? "full" : artistSelf ? "route" : "aggregate",
      coordsFull || artistSelf || ownVendorIds.has(b.vendorId))),
    // Own commitment only (artist/anonymous: none); count keeps UI honest.
    commitments: full ? [...(pool.commitments || [])]
      : (pool.commitments || []).filter((id) => ownVendorIds.has(id)),
    commitmentsCount: (pool.commitments || []).length,
    ledger: (pool.ledger || [])
      .filter((l) => full || ownVendorIds.has(l.vendorId))
      .map((l) => pick(l, ["id", "type", "simulation", "vendor", "vendorId", "amount", "status", "at"])),
    notices: (pool.notices || []).map((n) => pick(n, ["id", "type", "message", "at", "poolId", "channel"])),
    releasedAt: pool.releasedAt || null, unfilledReason: pool.unfilledReason || null,
    unfilledDetails: full ? (pool.unfilledDetails || null) : null,
    cancellation: pool.cancellation ? {
      ...pick(pool.cancellation, ["reason", "actorRole", "previousStatus", "feePolicy", "feeNote", "cancelledAt"]),
      ...(full ? pick(pool.cancellation, ["actorId"]) : {}),
    } : null,
    assignment: publicAssignment(pool.assignment, ctx), routeState: deriveRouteState(pool), triggerCount: pool.triggerCount,
    seatsLeft: Math.max(0, cfg.threshold - total), openSlots, cutoffAt: cutoff.toISOString(),
    routeLegs: full || artistSelf ? routeLegs(pool.bookings) : [],
    timeline: ["open", "assigned", "confirmed"] };
}
// Local Hinglish parser (Day 1). Day 2: Bedrock Nova Micro returns same JSON shape; form is fallback.
export function parseChat(text, year = new Date().getFullYear()) {
  const t = " " + text.toLowerCase() + " ";
  const months = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };
  const dm = t.match(/(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/);
  const count = t.match(/(\d+)\s*(extra|booking|makeup|client)/);
  const slot = t.match(/(10|1|4)\s*(am|pm|:00)?/) ;
  const price = t.match(/(\d{3,5})\s*(each|rs|₹|\/-)?\s*$/);
  const area = text.match(/sector\s*\d+/i);
  let slotVal = null;
  if (/\b10\s*(am|:00)?\b/.test(t)) slotVal = "10:00";
  else if (/\b1\s*(pm|:00)?\b/.test(t) || /\b13:00\b/.test(t)) slotVal = "13:00";
  else if (/\b4\s*(pm|:00)?\b/.test(t) || /\b16:00\b/.test(t)) slotVal = "16:00";
  return {
    date: dm ? `${year}-${String(months[dm[2]]).padStart(2,"0")}-${String(dm[1]).padStart(2,"0")}` : null,
    category: /makeup/.test(t) ? "party-makeup" : null,
    count: count ? Number(count[1]) : null,
    slot: slotVal,
    area: area ? area[0].replace(/\s+/g, " ").replace(/sector/i, "Sector") : null,
    pricePer: price ? Number(price[1]) : null,
  };
}

// Test/sample/rejected/pending vendors must never appear publicly, even if
// a test record was accidentally approved (e.g. "TEST DELETE Vault").
export const isTestOrSampleVendor = (v) =>
  /\b(test|delete|sample|dummy|fake)\b/i.test(String(v?.shopName || "")) && !v?.demo;
export const isPublicVendor = (v, actor = null) =>
  actor?.role === "admin" || (actor && v.ownerUserId === actor.id) ||
  ((v.status === "approved" || v.status === "demo") && !isTestOrSampleVendor(v));

// ---- Find a vendor (support page, pool stays the hero) ----
// Only verified or clearly-labelled demo vendors, inside budget, cheapest first.
// Pending/rejected never appear. No phone number is exposed here.
export function findVendors(vendors, { budget = 0, area = "", lat = null, lng = null, viewerAuthenticated = false } = {}) {
  const want = String(area || "").trim().toLowerCase();
  const hasUserCoords = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && lat !== null && lng !== null && lat !== "" && lng !== "";
  const dist = (v) => {
    if (!hasUserCoords) return null;
    const c = coordsFor(v.area, v.lat, v.lng);
    if (c.lat === null) return null;
    const rad = d => d * Math.PI / 180, dLat = rad(c.lat - Number(lat)), dLng = rad(c.lng - Number(lng));
    const h = Math.sin(dLat/2)**2 + Math.cos(rad(Number(lat))) * Math.cos(rad(c.lat)) * Math.sin(dLng/2)**2;
    return Math.round(6371 * 2 * Math.asin(Math.sqrt(h)) * 10) / 10;
  };
  return vendors
    .filter((v) => (v.status === "approved" || v.status === "demo") && !isTestOrSampleVendor(v))
    .filter((v) => v.dayRate > 0 && (!budget || v.dayRate <= budget))
    .filter((v) => hasUserCoords || !want || v.area.toLowerCase().includes(want) || want.includes(v.area.toLowerCase()))
    .map((v) => ({ v, distanceKm: dist(v) }))
    .sort((a, b) => hasUserCoords
      ? ((a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9) || a.v.dayRate - b.v.dayRate)
      : a.v.dayRate - b.v.dayRate)
    .map(({ v, distanceKm }) => {
      const phone = String(v.phone || "").replace(/\D/g, "");
      const contactable = viewerAuthenticated && v.status === "approved" && !v.demo && /^[6-9]\d{9}$/.test(phone);
      return { ...publicVendor(v, null, null), distanceKm,
        contactAvailable: contactable,
        ...(contactable ? { callHref: `tel:+91${phone}`, whatsappHref: `https://wa.me/91${phone}` } : {}) };
    });
}

export function updateArtistDayRate(store, artistUserId, dayRate) {
  const vendor = [...store.vendors.values()].find((v) =>
    v.type === "artist" && v.ownerUserId === artistUserId);
  if (!vendor) throw new RuleError("NO_ARTIST_PROFILE", "Artist profile not found");
  const rate = Number(dayRate);
  if (!Number.isInteger(rate) || rate <= 0 || rate > 1000000)
    throw new RuleError("BAD_RATE", "Set your own day rate in whole rupees (positive amount)");
  vendor.dayRate = rate;
  vendor.dayRateUpdatedAt = new Date().toISOString();
  pushTrace(store, "artist_day_rate_updated", { vendor: vendor.id, artist: artistUserId });
  return publicVendor(vendor, store, INTERNAL_VIEWER);
}
