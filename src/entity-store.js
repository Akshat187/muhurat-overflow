// Muhurat Overflow — DynamoDB proper-table storage (design V3, 20 Dec 2026).
//
// One physical table `MuhuratOverflow`, separate proper records (rows) per
// entity instead of one giant JSON snapshot item. This module is the
// storage layer only: it converts the in-memory store the rules engine
// already uses into V3 items and back, so rules/money logic is unchanged.
//
// Modes (env STORAGE_MODE, default "snapshot"):
//   snapshot — today's behaviour, unchanged. Source of truth.
//   dual     — snapshot stays source of truth; entity items are also
//              written every save so drift can be compared before cutover.
//   entity   — entity items are source of truth; snapshot is rollback only.
//
// Honest limits (see docs/entity-storage-v3.md):
// - Entity load currently reconstructs the whole store from the entity
//   item set (manifest + BatchGet in Lambda). GSI attributes are written
//   for the V3 access patterns, but per-query reads (GSI1-GSI5) are not
//   wired into the API yet; that needs the GSI/TTL table change + Akshat
//   approval before any AWS change. Nothing here deploys anything.
// - Plain phone / UTR are never written to entity items (hash + last-4
//   only, per V3). After an entity cutover the admin call/WhatsApp flow
//   therefore needs a phone re-collection or encrypted-phone decision;
//   duplicate checks compare hashes so they keep working.
import { createHash } from "node:crypto";
import { restoreStore, serializeStore } from "./persistence.js";
import { normalizeProofLink } from "./rules.js";

export const ENTITY_SCHEMA_VERSION = 3;
export const STORAGE_MODES = new Set(["snapshot", "dual", "entity"]);
export function storageMode(env = process.env) {
  const mode = String(env.STORAGE_MODE || "snapshot").trim().toLowerCase();
  if (!STORAGE_MODES.has(mode))
    throw new Error(`STORAGE_MODE must be snapshot|dual|entity, got "${mode}"`);
  return mode;
}

export const sha256 = (v) => createHash("sha256").update(String(v)).digest("hex");
export const normalizeUtr = (v) => String(v || "").replace(/[\s-]/g, "").toUpperCase();
export const utrHashOf = (v) => { const u = normalizeUtr(v); return u ? sha256(u) : null; };
export const phoneDigits = (v) => String(v || "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
export const phoneHashOf = (v) => { const p = phoneDigits(v); return p ? sha256(p) : null; };
export const maskPhone = (v) => { const p = phoneDigits(v); return p.length >= 4 ? "••••••" + p.slice(-4) : "—"; };
const last4 = (v) => { const s = String(v || ""); return s.length >= 4 ? s.slice(-4) : null; };
const epochSeconds = (isoOrMs) => {
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs || "");
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
// Fields that must never be copied into entity items in plain form.
const SENSITIVE_KEYS = new Set(["phone", "utr", "reference", "identity", "waLink", "token", "code", "mfaSecret", "mfaPendingSecret"]);
function scrubExtra(record, knownKeys) {
  const extra = {};
  for (const [k, v] of Object.entries(record || {})) {
    if (knownKeys.has(k) || SENSITIVE_KEYS.has(k) || v === undefined) continue;
    extra[k] = clone(v);
  }
  return Object.keys(extra).length ? extra : undefined;
}

function toStore(input) {
  if (typeof input === "string") return restoreStore(input);
  if (input && Array.isArray(input.pools) && Array.isArray(input.vendors)) return restoreStore(input);
  return input; // already a store object with Maps
}

// Verification checklist steps per V3. Penny-drop is artist-only.
export const VERIFICATION_STEPS = [
  { seq: "01", step: "call_video", sk: "STEP#01_CALL" },
  { seq: "02", step: "proof_link", sk: "STEP#02_PROOF" },
  { seq: "03", step: "duplicate_checks", sk: "STEP#03_DUPLICATES" },
  { seq: "04", step: "contact_ownership", sk: "STEP#04_CONTACT" },
  { seq: "05", step: "penny_drop", sk: "STEP#05_PENNY_DROP" },
];

// Convert a store (or snapshot payload) into V3 entity items.
// Returns { items, conflicts, skipped } — conflicts are data problems a
// human must resolve before cutover (duplicate email/phone/UTR locks,
// booking SK collisions); they are reported, never silently overwritten.
export function storeToEntityItems(input, { scope = "production", now = new Date() } = {}) {
  const store = toStore(input);
  const at = now.toISOString();
  const prefix = scope === "production" ? "" : "DEMO#";
  const items = [];
  const conflicts = [];
  const skipped = { expiredSessions: 0, expiredOtps: 0, expiredMfaChallenges: 0 };
  const seen = new Map();
  const put = (item) => {
    const key = `${item.PK}\n${item.SK}`;
    if (seen.has(key)) {
      conflicts.push({ type: "item_key_collision", pk: item.PK, sk: item.SK,
        entityType: item.entityType, firstEntityType: seen.get(key) });
      return false;
    }
    seen.set(key, item.entityType);
    items.push({ schemaVersion: ENTITY_SCHEMA_VERSION, version: 1,
      createdAt: at, updatedAt: at, ...item });
    return true;
  };
  const lock = (pk, fields, conflictType) => {
    if (!put({ PK: prefix + pk, SK: "LOCK", entityType: "LOCK", ...fields }))
      conflicts.push({ type: conflictType, pk: prefix + pk, ...fields });
  };

  // ---- Users + email/phone locks ----
  for (const user of store.users?.values() || []) {
    const email = String(user.email || "").trim().toLowerCase();
    const phoneHash = user.phoneHash || phoneHashOf(user.phone);
    put({ PK: `${prefix}USER#${user.id}`, SK: "PROFILE", entityType: "USER", id: user.id,
      name: user.name || null, email, emailHash: email ? sha256(email) : null,
      phoneHash, phoneMasked: user.phoneMasked || maskPhone(user.phone),
      role: user.role, area: user.area || null, city: user.city || "Hyderabad",
      vendorId: user.vendorId || null, password: clone(user.password) || null,
      whatsappOptIn: !!user.whatsappOptIn, whatsappOptInAt: user.whatsappOptInAt || null,
      phoneVerifiedAt: user.phoneVerifiedAt || null, emailVerifiedAt: user.emailVerifiedAt || null,
      createdAt: user.createdAt || at,
      extra: scrubExtra(user, new Set(["id","name","email","phoneHash","phoneMasked","role","area","city","vendorId","password","whatsappOptIn","whatsappOptInAt","phoneVerifiedAt","emailVerifiedAt","createdAt"])) });
    if (email) lock(`EMAIL#${email}`, { userId: user.id }, "duplicate_email_lock");
    if (phoneHash) lock(`PHONE#${phoneHash}`, { userId: user.id }, "duplicate_phone_lock");
  }

  // ---- Vendors + availability + verification cases ----
  for (const vendor of store.vendors?.values() || []) {
    const phoneHash = vendor.phoneHash || phoneHashOf(vendor.phone);
    const proofKey = vendor.proofKey || normalizeProofLink(vendor.proofLink) || null;
    const verificationId = vendor.demo ? null : `legacy-${vendor.id}`;
    put({ PK: `${prefix}VENDOR#${vendor.id}`, SK: "PROFILE", entityType: "VENDOR", id: vendor.id,
      ownerUserId: vendor.ownerUserId || null, type: vendor.type,
      shopName: vendor.shopName || null, ownerName: vendor.ownerName || null,
      area: vendor.area || null, city: vendor.city || "Hyderabad",
      phoneHash, phoneMasked: vendor.phoneMasked || maskPhone(vendor.phone),
      workType: vendor.workType || null, dayRateInr: vendor.dayRate ?? null,
      proofLink: vendor.proofLink || null, proofKey,
      lat: vendor.lat ?? null, lng: vendor.lng ?? null, coordSource: vendor.coordSource || null,
      status: vendor.status, demo: !!vendor.demo,
      verifiedLabel: vendor.status === "approved" ? "Verified (manual pilot)" : null,
      currentVerificationId: verificationId,
      verifiedAt: vendor.verifiedAt || null, reviewedBy: vendor.reviewedBy || null,
      reviewedAt: vendor.reviewedAt || null, appliedAt: vendor.appliedAt || null,
      listingConsent: vendor.listingConsent === true,
      listingConsentAt: vendor.listingConsent === true ? (vendor.listingConsentAt || null) : null,
      listingConsentVersion: vendor.listingConsent === true ? (vendor.listingConsentVersion || null) : null,
      GSI2PK: `${prefix}VENDOR_TYPE#${vendor.type}#${String(vendor.area || "").toLowerCase()}`,
      GSI2SK: `VENDOR#${vendor.id}`,
      ...(vendor.status === "pending" ? { GSI5PK: `${prefix}QUEUE#pending_vendor`, GSI5SK: `${at}#${vendor.id}` } : {}),
      extra: scrubExtra(vendor, new Set(["id","ownerUserId","type","shopName","ownerName","area","city","phoneHash","phoneMasked","workType","dayRate","proofLink","proofKey","lat","lng","coordSource","status","demo","verifiedAt","reviewedBy","reviewedAt","appliedAt","listingConsent","listingConsentAt","listingConsentVersion"])) });

    if (!vendor.demo) {
      // V3 verification pipeline rows. Migration honesty: the snapshot did
      // not store call/proof/penny-drop evidence, so approved vendors get a
      // legacy case with steps not_recorded — never fabricated passes.
      const caseStatus = vendor.status === "approved" ? "approved"
        : vendor.status === "rejected" ? "rejected" : "pending";
      const owner = vendor.ownerUserId ? store.users?.get(vendor.ownerUserId) : null;
      put({ PK: `${prefix}VERIFICATION#${verificationId}`, SK: "META",
        entityType: "VERIFICATION", id: verificationId, vendorId: vendor.id,
        ownerUserId: vendor.ownerUserId || null, vendorType: vendor.type,
        attemptNo: 1, previousVerificationId: null, trigger: "legacy_migration",
        status: caseStatus, checklistVersion: 1,
        requiredSteps: VERIFICATION_STEPS.filter((s) => s.step !== "penny_drop" || vendor.type === "artist").map((s) => s.step),
        assignedAdminId: null, submittedAt: vendor.createdAt || at,
        decidedBy: vendor.reviewedBy || null, decidedAt: vendor.reviewedAt || null,
        decisionReason: caseStatus === "pending" ? null : "legacy_migration_status_carried_over",
        vendorVisibleReason: null,
        verifiedLabel: caseStatus === "approved" ? "Verified (manual pilot)" : null,
        ...(caseStatus === "pending" ? { GSI5PK: `${prefix}QUEUE#pending_verification`, GSI5SK: `${at}#${verificationId}` } : {}) });
      for (const { step, sk } of VERIFICATION_STEPS) {
        const required = step !== "penny_drop" || vendor.type === "artist";
        put({ PK: `${prefix}VERIFICATION#${verificationId}`, SK: sk,
          entityType: "VERIFICATION_STEP", id: `${verificationId}:${step}`,
          verificationId, vendorId: vendor.id, step, required,
          status: !required ? "not_applicable"
            : caseStatus === "pending" ? "pending" : "not_recorded",
          checkedBy: null, checkedAt: null,
          evidence: step === "proof_link" ? { proofLink: vendor.proofLink || null, proofKey }
            : step === "call_video" ? { phoneLast4: last4(phoneDigits(vendor.phone)) || last4(String(vendor.phoneMasked || "").replace(/\D/g, "")) }
            : step === "contact_ownership" ? { emailVerifiedAt: owner?.emailVerifiedAt || null, phoneVerifiedAt: owner?.phoneVerifiedAt || null }
            : {} });
      }
    }
  }
  for (const [artistId, byDate] of Object.entries(store.availability || {})) {
    for (const [date, slots] of Object.entries(byDate || {})) {
      put({ PK: `${prefix}VENDOR#${artistId}`, SK: `AVAIL#${date}`,
        entityType: "AVAILABILITY", id: `${artistId}:${date}`, artistId, date,
        slots: [...(slots || [])], reservedSlots: [], confirmedSlots: [],
        GSI4PK: `${prefix}AVAIL_DATE#${date}`, GSI4SK: `VENDOR#${artistId}` });
    }
  }

  // ---- Pools, bookings, assignment, ledger, trace, artist claims ----
  const traceByPool = new Map();
  for (const entry of store.trace || []) {
    if (!entry.pool) continue;
    if (!traceByPool.has(entry.pool)) traceByPool.set(entry.pool, []);
    traceByPool.get(entry.pool).push(entry);
  }
  for (const pool of store.pools?.values() || []) {
    const poolPk = `${prefix}POOL#${pool.id}`;
    const totalBookings = (pool.bookings || []).reduce((s, b) => s + (b.count || 0), 0);
    put({ PK: poolPk, SK: "META", entityType: "POOL", id: pool.id,
      poolKey: pool.id, date: pool.date, area: pool.area, category: pool.category,
      status: pool.status, totalBookings,
      salonCount: new Set((pool.bookings || []).map((b) => b.vendorId || b.vendor)).size,
      threshold: 6, triggerCount: pool.triggerCount || 0,
      commitments: [...(pool.commitments || [])],
      routeLegs: clone(pool.routeLegs || pool.assignment?.route || []),
      cancelledAt: pool.cancelledAt || null, previousStatus: pool.previousStatus || null,
      GSI1PK: `${prefix}POOL_DATE#${pool.date}#${String(pool.area || "").toLowerCase()}`,
      GSI1SK: `POOL#${pool.id}`,
      extra: scrubExtra(pool, new Set(["id","date","area","category","status","bookings","commitments","ledger","assignment","triggerCount","routeLegs","cancelledAt","previousStatus"])) });
    lock(`POOLKEY#${pool.id}`, { poolId: pool.id }, "duplicate_poolkey_lock");

    for (const booking of pool.bookings || []) {
      const vendorId = booking.vendorId || booking.vendor;
      put({ PK: poolPk, SK: `BOOKING#${vendorId}#${booking.slot}`,
        entityType: "BOOKING", id: `${pool.id}:${vendorId}:${booking.slot}`,
        bookingId: booking.bookingId || `${pool.id}:${vendorId}:${booking.slot}`,
        poolId: pool.id, vendorId: booking.vendorId || null, vendorName: booking.vendor,
        ownerUserId: booking.ownerUserId || null, demo: !!booking.demo,
        date: pool.date, area: booking.area || pool.area, category: pool.category,
        slot: booking.slot, startTime: booking.startTime || booking.slot,
        endTime: booking.endTime || null, count: booking.count,
        pricePerInr: booking.pricePer, revenueInr: booking.count * booking.pricePer,
        durationMins: booking.durationMins ?? null, bufferMins: booking.bufferMins ?? null,
        travelSource: booking.travelSource || null,
        routeTravelLegs: clone(booking.routeTravelLegs || []),
        lat: booking.lat ?? null, lng: booking.lng ?? null, coordSource: booking.coordSource || null,
        status: "active",
        committedShare: (pool.commitments || []).includes(vendorId),
        GSI3PK: `${prefix}VENDOR#${vendorId}`, GSI3SK: `BOOKING#${pool.date}#${pool.id}#${booking.slot}`,
        extra: scrubExtra(booking, new Set(["bookingId","vendor","vendorId","ownerUserId","demo","slot","startTime","endTime","count","pricePer","durationMins","bufferMins","travelSource","routeTravelLegs","lat","lng","coordSource","area"])) });
    }

    if (pool.assignment) {
      const a = pool.assignment;
      put({ PK: poolPk, SK: "ASSIGNMENT", entityType: "ASSIGNMENT", id: `${pool.id}:assignment`,
        poolId: pool.id, artist: clone(a.artist) || null,
        artistUserId: a.artist?.id || null, phase: a.phase || null, status: a.status || null,
        guaranteeFeeInr: a.guaranteeFee ?? null, split: clone(a.split || []),
        splitFrozen: !!a.splitFrozen, route: clone(a.route || []),
        payments: clone(a.payments || []), rejectedBy: [...(a.rejectedBy || [])],
        feeApprovalRequired: !!a.feeApprovalRequired, feeApproval: clone(a.feeApproval || null),
        extra: scrubExtra(a, new Set(["artist","phase","status","guaranteeFee","split","splitFrozen","route","payments","rejectedBy","feeApprovalRequired","feeApproval"])) });
      // Frozen fee split -> LEDGER rows (immutable share per salon).
      for (const share of a.split || []) {
        const sim = (a.payments || []).find((p) => p.vendorId === share.vendorId);
        put({ PK: poolPk, SK: `LEDGER#${share.vendorId || share.vendor}`,
          entityType: "LEDGER", id: `${pool.id}:ledger:${share.vendorId || share.vendor}`,
          poolId: pool.id, vendorId: share.vendorId || null, vendorName: share.vendor,
          slot: share.slot, bookingsCount: share.count, revenueInr: share.revenue,
          feeShareInr: share.feeShare, keepsInr: share.keeps, lowMargin: !!share.lowMargin,
          paymentStatus: sim?.status || "PENDING", simulation: true });
      }
      // Artist date claim: accepted / accepted-pending-fee / confirmed only.
      // Invited-only does not claim (T22 occupancy rule).
      const claimStatus = pool.status === "confirmed" || a.status === "accepted" ? "confirmed"
        : a.status === "accepted_pending_fee_approval" ? "accepted_pending_fee_approval" : null;
      if (claimStatus && a.artist?.id)
        put({ PK: `${prefix}ARTISTCLAIM#${a.artist.id}#${pool.date}`, SK: "CLAIM",
          entityType: "ARTIST_CLAIM", id: `${a.artist.id}:${pool.date}`,
          artistUserId: a.artist.id, date: pool.date, poolId: pool.id, status: claimStatus });
    }
    // Simulation ledger entries recorded on the pool itself.
    for (const entry of pool.ledger || [])
      put({ PK: poolPk, SK: `LEDGERENTRY#${entry.id}`, entityType: "LEDGER_ENTRY",
        id: entry.id, poolId: pool.id, vendorId: entry.vendorId || null,
        vendorName: entry.vendor || null, amountInr: entry.amount ?? null,
        status: entry.status || null, simulation: !!entry.simulation, at: entry.at || null,
        extra: scrubExtra(entry, new Set(["id","vendorId","vendor","amount","status","simulation","at"])) });
    for (const entry of traceByPool.get(pool.id) || [])
      put({ PK: poolPk, SK: `TRACE#${String(entry.seq).padStart(8, "0")}`,
        entityType: "TRACE", id: `${pool.id}:trace:${entry.seq}`, poolId: pool.id,
        seq: entry.seq, at: entry.at, event: entry.event, tag: entry.tag,
        service: entry.service || null,
        details: scrubExtra(entry, new Set(["seq","at","event","tag","service","pool"])) || {} });
  }
  // Trace entries with no pool (vendor/admin events) stay queryable too.
  for (const entry of store.trace || [])
    if (!entry.pool)
      put({ PK: `${prefix}TRACE#global`, SK: `TRACE#${String(entry.seq).padStart(8, "0")}`,
        entityType: "TRACE", id: `global:trace:${entry.seq}`, poolId: null,
        seq: entry.seq, at: entry.at, event: entry.event, tag: entry.tag,
        service: entry.service || null,
        details: scrubExtra(entry, new Set(["seq","at","event","tag","service","pool"])) || {} });

  // ---- Payments, payouts, refunds, UTR locks ----
  const utrLock = (utr, fields) => {
    const hash = utrHashOf(utr);
    if (!hash) return null;
    if (!put({ PK: `${prefix}UTR#${hash}`, SK: "META", entityType: "UTR_LOCK",
      id: hash, utrHash: hash, utrLast4: last4(normalizeUtr(utr)), ...fields }))
      conflicts.push({ type: "duplicate_utr_lock", utrLast4: last4(normalizeUtr(utr)), ...fields });
    return hash;
  };
  const emitUtrHash = (hash, last4Val, fields) => {
    if (!hash) return null;
    if (!put({ PK: `${prefix}UTR#${hash}`, SK: "META", entityType: "UTR_LOCK",
      id: hash, utrHash: hash, utrLast4: last4Val || null, ...fields }))
      conflicts.push({ type: "duplicate_utr_lock", utrLast4: last4Val || null, ...fields });
    return hash;
  };
  for (const payment of store.payments || []) {
    const isRejected = payment.status === "manual_upi_rejected";
    const utrHash = isRejected ? (payment.utrHash || utrHashOf(payment.utr) || null)
      : (payment.utrHash ? emitUtrHash(payment.utrHash, payment.utrLast4 || last4(normalizeUtr(payment.utr)), { paymentId: payment.id, kind: "payment" })
        : utrLock(payment.utr, { paymentId: payment.id, kind: "payment" }));
    const pending = payment.status === "manual_upi_pending_verification";
    put({ PK: `${prefix}PAYMENT#${payment.id}`, SK: "META", entityType: "PAYMENT", id: payment.id,
      poolId: payment.poolId || null, vendorId: payment.vendorId || null,
      vendorName: payment.vendor || null, ownerUserId: payment.createdBy || null,
      expectedAmountInr: payment.amount ?? null, actualAmountInr: payment.amount ?? null,
      amountPaise: payment.amountPaise ?? null, currency: payment.currency || "INR",
      method: payment.provider || null, status: payment.status,
      utrHash: utrHash || null, utrLast4: payment.utrLast4 || last4(normalizeUtr(payment.utr)),
      proofLink: payment.proofLink || null,
      providerOrderId: payment.razorpayOrderId || null,
      providerPaymentId: payment.razorpayPaymentId || null,
      verifiedBy: payment.reviewedBy || null, verifiedAt: payment.reviewedAt || null,
      paidAt: payment.paidAt || null, simulation: !!payment.simulation,
      GSI3PK: payment.vendorId ? `${prefix}VENDOR#${payment.vendorId}` : undefined,
      GSI3SK: payment.vendorId ? `PAYMENT#${payment.createdAt || at}#${payment.id}` : undefined,
      ...(pending ? { GSI5PK: `${prefix}QUEUE#pending_payment`, GSI5SK: `${payment.submittedAt || payment.createdAt || at}#${payment.id}` } : {}),
      extra: scrubExtra(payment, new Set(["id","poolId","vendorId","vendor","createdBy","amount","amountPaise","currency","provider","status","utrHash","utrLast4","proofLink","razorpayOrderId","razorpayPaymentId","reviewedBy","reviewedAt","paidAt","simulation","keyId","checkout"])) });
  }
  for (const payout of store.payouts || []) {
    const utrHash = payout.utrHash
      ? emitUtrHash(payout.utrHash, payout.utrLast4 || last4(normalizeUtr(payout.reference)), { payoutId: payout.id, kind: "payout" })
      : utrLock(payout.reference, { payoutId: payout.id, kind: "payout" });
    const pending = payout.status === "pending_manual_payout";
    put({ PK: `${prefix}PAYOUT#${payout.id}`, SK: "META", entityType: "PAYOUT", id: payout.id,
      poolId: payout.poolId || null, paymentId: payout.paymentId || null,
      artistUserId: payout.artistId || null, artistName: payout.artistName || null,
      amountInr: payout.amount ?? null, status: payout.status,
      utrHash: utrHash || null, utrLast4: payout.utrLast4 || last4(normalizeUtr(payout.reference)),
      paidBy: payout.paidBy || null, paidAt: payout.paidAt || null,
      ...(pending ? { GSI5PK: `${prefix}QUEUE#pending_payout`, GSI5SK: `${payout.createdAt || at}#${payout.id}` } : {}),
      extra: scrubExtra(payout, new Set(["id","poolId","paymentId","artistId","artistName","amount","status","utrHash","utrLast4","paidBy","paidAt"])) });
  }
  for (const refund of store.refunds || []) {
    const utrHash = refund.utrHash
      ? emitUtrHash(refund.utrHash, refund.utrLast4 || last4(normalizeUtr(refund.reference)), { refundId: refund.id, kind: "refund" })
      : utrLock(refund.reference, { refundId: refund.id, kind: "refund" });
    const pending = ["refund_pending", "refund_requested", "pending"].includes(refund.status);
    put({ PK: `${prefix}REFUND#${refund.id}`, SK: "META", entityType: "REFUND", id: refund.id,
      paymentId: refund.paymentId || null, poolId: refund.poolId || null,
      vendorId: refund.vendorId || null, source: refund.source || null,
      reason: refund.reason || null, verificationState: refund.verificationState || null,
      amountInr: refund.amount ?? null, amountPaise: refund.amountPaise ?? null,
      status: refund.status, providerRefundId: refund.razorpayRefundId || null,
      utrHash: utrHash || null, utrLast4: refund.utrLast4 || last4(normalizeUtr(refund.reference)),
      originalPayerConfirmed: !!refund.originalPayerConfirmed,
      refundedBy: refund.refundedBy || null, refundedAt: refund.refundedAt || null,
      ...(pending ? { GSI5PK: `${prefix}QUEUE#pending_refund`, GSI5SK: `${refund.createdAt || at}#${refund.id}` } : {}),
      extra: scrubExtra(refund, new Set(["id","paymentId","poolId","vendorId","source","reason","verificationState","amount","amountPaise","status","razorpayRefundId","utrHash","utrLast4","originalPayerConfirmed","refundedBy","refundedAt"])) });
  }

  // ---- Sessions (hash keys only), OTPs (purpose in PK), idempotency ----
  for (const [tokenHash, session] of store.sessions || []) {
    if (epochSeconds(session.expiresAt) !== null && epochSeconds(session.expiresAt) * 1000 <= now.getTime()) {
      skipped.expiredSessions++; continue;
    }
    put({ PK: `${prefix}SESSION#${tokenHash}`, SK: "META", entityType: "SESSION",
      id: tokenHash, userId: session.userId, createdAt: session.createdAt || at,
      expiresAt: epochSeconds(session.expiresAt), expiresAtIso: session.expiresAt || null });
  }
  for (const [challengeHash, challenge] of store.mfaChallenges || []) {
    if (epochSeconds(challenge.expiresAt) !== null && epochSeconds(challenge.expiresAt) * 1000 <= now.getTime()) {
      skipped.expiredMfaChallenges++; continue;
    }
    put({ PK: `${prefix}MFACHALLENGE#${challengeHash}`, SK: "META", entityType: "MFA_CHALLENGE",
      id: challengeHash, userId: challenge.userId, attempts: challenge.attempts || 0,
      createdAt: challenge.createdAt || at, expiresAt: epochSeconds(challenge.expiresAt),
      expiresAtIso: challenge.expiresAt || null });
  }
  for (const [key, otp] of store.otps || []) {
    if (otp.expiresAt && otp.expiresAt <= now.getTime()) { skipped.expiredOtps++; continue; }
    const identity = otp.identity || otp.email || otp.phone || key;
    const identityHash = otp.identityHash || sha256(String(identity).toLowerCase());
    const purpose = otp.purpose || "login";
    const channel = otp.channel || (otp.email ? "email" : "sms");
    put({ PK: `${prefix}OTP#${channel}#${identityHash}#${purpose}`, SK: "CURRENT",
      entityType: "OTP", id: `${channel}:${identityHash}:${purpose}`,
      channel, purpose, identityHash, identityLast4: last4(phoneDigits(identity)) || last4(identity),
      salt: otp.salt, codeHash: otp.codeHash, attempts: otp.attempts || 0, maxAttempts: 5,
      sentAt: otp.sentAt || null, history: clone(otp.history || []),
      expiresAt: epochSeconds(otp.expiresAt), expiresAtMs: otp.expiresAt || null,
      used: !!otp.consumedAt, consumedAt: otp.consumedAt || null,
      delivery: otp.delivery || null });
  }
  for (const [key, record] of store.idempotency || []) {
    const keyHash = /^[0-9a-f]{64}$/.test(String(key)) ? String(key) : sha256(key);
    put({ PK: `${prefix}IDEMPOTENCY#${keyHash}`, SK: "RESULT",
      entityType: "IDEMPOTENCY", id: keyHash, keyHash,
      fingerprint: record.fingerprint || null,
      fingerprintHash: record.fingerprint ? sha256(record.fingerprint) : null,
      response: clone(record.result || null),
      expiresAt: record.expiresAt || epochSeconds(now.getTime() + 7 * 24 * 3600e3) });
  }

  // ---- Notifications, audit, rate limits, system rows ----
  for (const n of store.notifications || [])
    put({ PK: `${prefix}NOTIFICATION#${n.id}`, SK: "META", entityType: "NOTIFICATION", id: n.id,
      userId: n.userId || null, role: n.role || null, phoneMasked: n.phoneMasked || null,
      template: n.template || null, message: n.message || null, target: clone(n.target || null),
      status: n.status, attempts: n.attempts || 0, maxAttempts: n.maxAttempts || 3,
      nextRetryAt: n.nextRetryAt || null, failureReason: n.failureReason || null,
      createdAt: n.createdAt || at, sentAt: n.sentAt || null,
      extra: scrubExtra(n, new Set(["id","userId","role","phoneMasked","template","message","target","status","attempts","maxAttempts","nextRetryAt","failureReason","createdAt","sentAt"])) });
  for (const entry of store.audit || [])
    put({ PK: `${prefix}AUDIT#${String(entry.at || at).slice(0, 10)}`,
      SK: `${entry.at || at}#${String(entry.seq || 0).padStart(8, "0")}#audit-${entry.seq || 0}`,
      entityType: "AUDIT", id: `audit-${entry.seq}`, seq: entry.seq,
      at: entry.at, actorId: entry.actorId || null, actorRole: entry.actorRole || "anonymous",
      action: entry.action, targetType: null, targetId: entry.target || null,
      details: clone(entry.details || {}) });
  for (const [identityHash, hits] of Object.entries(store.rateLimits || {}))
    put({ PK: `${prefix}RATELIMIT#${identityHash}`, SK: "HITS", entityType: "RATE_LIMIT",
      id: identityHash, hits: [...(hits || [])],
      expiresAt: epochSeconds(now.getTime() + 3600e3) });
  for (const event of store.webhookEvents || [])
    put({ PK: `${prefix}WEBHOOK#${sha256(event.id)}`, SK: "META", entityType: "WEBHOOK_EVENT",
      id: event.id, event: event.event, paymentId: event.paymentId || null, at: event.at || null });
  for (const record of store.backupRecords || [])
    put({ PK: `${prefix}BACKUPRECORD#${record.id}`, SK: "META", entityType: "BACKUP_RECORD",
      id: record.id, at: record.at || null, fileName: record.fileName || null,
      checksumSha256: record.checksumSha256 || null, bytes: record.bytes || null,
      counts: clone(record.counts || {}), storage: record.storage || null,
      independentStored: !!record.independentStored,
      extra: scrubExtra(record, new Set(["id","at","fileName","checksumSha256","bytes","counts","storage","independentStored"])) });
  for (const [rows, type, pk] of [[store.enquiries, "ENQUIRY", "ENQUIRY"], [store.quotes, "QUOTE", "QUOTE"],
      [store.commissionLedger, "COMMISSION_LEDGER", "COMMISSION"], [store.foundingEntitlements, "FOUNDING_ENTITLEMENT", "FOUNDING"], [store.completedBookings, "COMPLETED_BOOKING", "COMPLETED_BOOKING"], [store.completionConfirmations, "COMPLETION_CONFIRMATION", "COMPLETION_CONFIRMATION"], [store.receiptArtefacts, "RECEIPT_ARTEFACT", "RECEIPT_ARTEFACT"], [store.supportTickets, "SUPPORT_TICKET", "SUPPORTTICKET"], [store.communicationSuppressions, "COMMUNICATION_SUPPRESSION", "COMMSUPPRESSION"], [Object.values(store.communicationConsents || {}).map((r) => ({ ...r, id: `${r.userId}|${r.channel}` })), "COMMUNICATION_CONSENT", "COMMCONSENT"]])
    for (const row of rows || [])
      put({ PK: `${prefix}${pk}#${row.id}`, SK: "META", entityType: type, id: row.id,
        status: row.status || null, createdAt: row.createdAt || at, extra: clone(row) });
  put({ PK: `${prefix}SYSTEM#${scope}`, SK: "COUNTERS", entityType: "SYSTEM", id: `${scope}:counters`,
    vendorSeq: store.vendorSeq || 0, userSeq: store.userSeq || 0,
    productionSeq: store.productionSeq || 0, opsSeq: store.opsSeq || 0, metrics: clone(store.metrics || null) });

  return { items, conflicts, skipped };
}

// Rebuild the in-memory store from V3 items. Plain phone/UTR do not come
// back (hash + last-4 only); duplicate checks compare hashes.
export function entityItemsToStore(items) {
  const store = { pools: new Map(), idempotency: new Map(), trace: [],
    vendors: new Map(), vendorSeq: 0, availability: {}, users: new Map(),
    sessions: new Map(), mfaChallenges: new Map(), audit: [], userSeq: 0, otps: new Map(), payments: [],
    payouts: [], refunds: [], notifications: [], productionSeq: 0,
    webhookEvents: [], backupRecords: [], metrics: undefined, rateLimits: {},
    enquiries: [], quotes: [], commissionLedger: [], foundingEntitlements: [], completedBookings: [], completionConfirmations: [], receiptArtefacts: [], supportTickets: [], communicationConsents: {}, communicationSuppressions: [], opsSeq: 0 };
  const byType = (type) => items.filter((i) => i.entityType === type);
  const merge = (base, item) => ({ ...clone(item.extra || {}), ...base });

  for (const item of byType("USER"))
    store.users.set(item.id, merge({ id: item.id, name: item.name, email: item.email,
      phone: null, phoneHash: item.phoneHash, phoneMasked: item.phoneMasked,
      role: item.role, area: item.area, city: item.city, vendorId: item.vendorId,
      password: clone(item.password), whatsappOptIn: item.whatsappOptIn,
      whatsappOptInAt: item.whatsappOptInAt, phoneVerifiedAt: item.phoneVerifiedAt,
      emailVerifiedAt: item.emailVerifiedAt, createdAt: item.createdAt }, item));
  for (const item of byType("VENDOR"))
    store.vendors.set(item.id, merge({ id: item.id, shopName: item.shopName,
      ownerName: item.ownerName, area: item.area, city: item.city, phone: "",
      phoneHash: item.phoneHash, phoneMasked: item.phoneMasked, type: item.type,
      workType: item.workType, dayRate: item.dayRateInr, proofLink: item.proofLink || "",
      proofKey: item.proofKey, lat: item.lat, lng: item.lng, status: item.status,
      demo: item.demo, ownerUserId: item.ownerUserId, verifiedAt: item.verifiedAt,
      reviewedBy: item.reviewedBy, reviewedAt: item.reviewedAt, appliedAt: item.appliedAt || null,
      listingConsent: item.listingConsent === true,
      listingConsentAt: item.listingConsent === true ? (item.listingConsentAt || null) : null,
      listingConsentVersion: item.listingConsent === true ? (item.listingConsentVersion || null) : null }, item));
  for (const item of byType("AVAILABILITY")) {
    store.availability[item.artistId] ||= {};
    store.availability[item.artistId][item.date] = [...(item.slots || [])];
  }
  const bookingsByPool = new Map(), assignmentByPool = new Map(), ledgerByPool = new Map();
  for (const item of byType("BOOKING")) {
    if (!bookingsByPool.has(item.poolId)) bookingsByPool.set(item.poolId, []);
    bookingsByPool.get(item.poolId).push(merge({ vendor: item.vendorName,
      vendorId: item.vendorId, ownerUserId: item.ownerUserId, demo: item.demo,
      slot: item.slot, startTime: item.startTime, endTime: item.endTime,
      count: item.count, pricePer: item.pricePerInr, durationMins: item.durationMins,
      travelMins: null, travelSource: item.travelSource, bufferMins: item.bufferMins,
      lat: item.lat, lng: item.lng, coordSource: item.coordSource, coordArea: item.extra?.coordArea || item.area, area: item.area,
      routeTravelLegs: clone(item.routeTravelLegs || []) }, item));
  }
  for (const item of byType("ASSIGNMENT"))
    assignmentByPool.set(item.poolId, merge({ artist: clone(item.artist),
      status: item.status, phase: item.phase, route: clone(item.route || []),
      split: clone(item.split || []), splitFrozen: item.splitFrozen,
      guaranteeFee: item.guaranteeFeeInr, rejectedBy: [...(item.rejectedBy || [])],
      payments: clone(item.payments || []), feeApprovalRequired: item.feeApprovalRequired,
      feeApproval: clone(item.feeApproval) }, item));
  for (const item of byType("LEDGER_ENTRY")) {
    if (!ledgerByPool.has(item.poolId)) ledgerByPool.set(item.poolId, []);
    ledgerByPool.get(item.poolId).push(merge({ id: item.id, type: "payment_simulation",
      simulation: item.simulation, vendorId: item.vendorId, vendor: item.vendorName,
      amount: item.amountInr, status: item.status, at: item.at }, item));
  }
  for (const item of byType("POOL"))
    store.pools.set(item.id, merge({ id: item.id, date: item.date, area: item.area,
      category: item.category, bookings: (bookingsByPool.get(item.id) || [])
        .sort((a, b) => a.slot.localeCompare(b.slot)),
      commitments: [...(item.commitments || [])], ledger: ledgerByPool.get(item.id) || [],
      status: item.status, assignment: assignmentByPool.get(item.id) || null,
      triggerCount: item.triggerCount || 0, cancelledAt: item.cancelledAt,
      previousStatus: item.previousStatus }, item));
  store.trace = byType("TRACE").sort((a, b) => a.seq - b.seq)
    .map((item) => ({ seq: item.seq, at: item.at, event: item.event, tag: item.tag,
      service: item.service, ...(item.poolId ? { pool: item.poolId } : {}),
      ...clone(item.details || {}) }));
  for (const item of byType("PAYMENT"))
    store.payments.push(merge({ id: item.id, poolId: item.poolId, vendorId: item.vendorId,
      vendor: item.vendorName, amount: item.expectedAmountInr, amountPaise: item.amountPaise,
      currency: item.currency, provider: item.method, status: item.status,
      utr: null, utrHash: item.utrHash, utrLast4: item.utrLast4,
      proofLink: item.proofLink, razorpayOrderId: item.providerOrderId,
      razorpayPaymentId: item.providerPaymentId, reviewedBy: item.verifiedBy,
      reviewedAt: item.verifiedAt, paidAt: item.paidAt, createdBy: item.ownerUserId,
      createdAt: item.createdAt }, item));
  for (const item of byType("PAYOUT"))
    store.payouts.push(merge({ id: item.id, paymentId: item.paymentId, poolId: item.poolId,
      artistId: item.artistUserId, artistName: item.artistName, amount: item.amountInr,
      status: item.status, reference: null, utrHash: item.utrHash, utrLast4: item.utrLast4,
      paidBy: item.paidBy, paidAt: item.paidAt, createdAt: item.createdAt }, item));
  for (const item of byType("REFUND"))
    store.refunds.push(merge({ id: item.id, paymentId: item.paymentId, poolId: item.poolId,
      vendorId: item.vendorId, source: item.source, reason: item.reason,
      verificationState: item.verificationState, amount: item.amountInr,
      amountPaise: item.amountPaise, status: item.status,
      razorpayRefundId: item.providerRefundId, reference: null,
      utrHash: item.utrHash, utrLast4: item.utrLast4,
      originalPayerConfirmed: item.originalPayerConfirmed,
      refundedBy: item.refundedBy, refundedAt: item.refundedAt, createdAt: item.createdAt }, item));
  for (const item of byType("SESSION"))
    store.sessions.set(item.id, { userId: item.userId, createdAt: item.createdAt,
      expiresAt: item.expiresAtIso });
  for (const item of byType("MFA_CHALLENGE"))
    store.mfaChallenges.set(item.id, { userId: item.userId, attempts: item.attempts || 0,
      createdAt: item.createdAt, expiresAt: item.expiresAtIso });
  for (const item of byType("OTP"))
    store.otps.set(`otp-v3|${item.channel}|${item.identityHash}|${item.purpose}`, {
      channel: item.channel, purpose: item.purpose, identity: null,
      identityHash: item.identityHash, salt: item.salt, codeHash: item.codeHash,
      sentAt: item.sentAt, expiresAt: item.expiresAtMs, attempts: item.attempts,
      consumedAt: item.consumedAt, history: clone(item.history || []),
      delivery: item.delivery });
  for (const item of byType("IDEMPOTENCY"))
    // Original key is hashed in V3; replay protection for pre-migration
    // keys ends at cutover (7-day TTL window), new keys are stored hashed
    // by the caller path that reads this map by key hash.
    store.idempotency.set(item.keyHash, { fingerprint: item.fingerprint, result: clone(item.response) });
  for (const item of byType("NOTIFICATION"))
    store.notifications.push(merge({ id: item.id, userId: item.userId, role: item.role,
      phoneMasked: item.phoneMasked, template: item.template, message: item.message,
      target: clone(item.target), status: item.status, attempts: item.attempts,
      maxAttempts: item.maxAttempts, nextRetryAt: item.nextRetryAt,
      failureReason: item.failureReason, createdAt: item.createdAt, sentAt: item.sentAt }, item));
  store.audit = byType("AUDIT").sort((a, b) => a.seq - b.seq)
    .map((item) => ({ seq: item.seq, at: item.at, actorId: item.actorId,
      actorRole: item.actorRole, action: item.action, target: item.targetId,
      details: clone(item.details || {}) }));
  for (const item of byType("RATE_LIMIT")) store.rateLimits[item.id] = [...(item.hits || [])];
  for (const item of byType("WEBHOOK_EVENT"))
    store.webhookEvents.push({ id: item.id, event: item.event, paymentId: item.paymentId, at: item.at });
  for (const item of byType("BACKUP_RECORD"))
    store.backupRecords.push(merge({ id: item.id, at: item.at, fileName: item.fileName,
      checksumSha256: item.checksumSha256, bytes: item.bytes, counts: clone(item.counts || {}),
      storage: item.storage, independentStored: item.independentStored }, item));
  for (const [type, key] of [["ENQUIRY", "enquiries"], ["QUOTE", "quotes"],
      ["COMMISSION_LEDGER", "commissionLedger"], ["FOUNDING_ENTITLEMENT", "foundingEntitlements"], ["COMPLETED_BOOKING", "completedBookings"], ["COMPLETION_CONFIRMATION", "completionConfirmations"], ["RECEIPT_ARTEFACT", "receiptArtefacts"], ["SUPPORT_TICKET", "supportTickets"], ["COMMUNICATION_SUPPRESSION", "communicationSuppressions"]])
    for (const item of byType(type)) store[key].push(clone(item.extra || { id: item.id }));
  for (const item of byType("COMMUNICATION_CONSENT")) {
    const rec = clone(item.extra || {});
    if (rec.userId && rec.channel) store.communicationConsents[`${rec.userId}|${rec.channel}`] = rec;
  }
  const system = byType("SYSTEM")[0];
  if (system) {
    store.vendorSeq = system.vendorSeq || 0; store.userSeq = system.userSeq || 0;
    store.productionSeq = system.productionSeq || 0; store.opsSeq = system.opsSeq || 0; store.metrics = clone(system.metrics || undefined);
  }
  return store;
}

// Reconciliation: every check the V3 migration plan requires before
// cutover. Returns { ok, checks: [{name, ok, detail}], counts }.
export function reconcileEntityMigration(input, items, { now = new Date() } = {}) {
  const store = toStore(input);
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const count = (type) => items.filter((i) => i.entityType === type).length;
  const bookings = [...store.pools.values()].reduce((s, p) => s + (p.bookings || []).length, 0);
  const bookingCount = [...store.pools.values()]
    .reduce((s, p) => s + (p.bookings || []).reduce((x, b) => x + b.count, 0), 0);

  check("users_row_count", count("USER") === (store.users?.size || 0),
    `${count("USER")} USER rows vs ${store.users?.size || 0} snapshot users`);
  check("vendors_row_count", count("VENDOR") === (store.vendors?.size || 0),
    `${count("VENDOR")} VENDOR rows vs ${store.vendors?.size || 0} snapshot vendors`);
  check("pools_row_count", count("POOL") === (store.pools?.size || 0),
    `${count("POOL")} POOL rows vs ${store.pools?.size || 0} snapshot pools`);
  check("booking_rows", count("BOOKING") === bookings,
    `${count("BOOKING")} BOOKING rows vs ${bookings} snapshot bookings (${bookingCount} clients)`);
  check("payments_row_count", count("PAYMENT") === (store.payments || []).length,
    `${count("PAYMENT")} PAYMENT rows vs ${(store.payments || []).length} snapshot payments`);
  check("payouts_row_count", count("PAYOUT") === (store.payouts || []).length,
    `${count("PAYOUT")} PAYOUT rows vs ${(store.payouts || []).length} snapshot payouts`);

  let poolCountersOk = true, capsOk = true, ledgerOk = true;
  for (const pool of store.pools?.values() || []) {
    const rows = items.filter((i) => i.entityType === "BOOKING" && i.poolId === pool.id);
    const meta = items.find((i) => i.entityType === "POOL" && i.id === pool.id);
    if (!meta || meta.totalBookings !== rows.reduce((s, r) => s + r.count, 0)) poolCountersOk = false;
    const salons = new Set(rows.map((r) => r.vendorId || r.vendorName)).size;
    const perSlot = {};
    for (const r of rows) perSlot[r.slot] = (perSlot[r.slot] || 0) + r.count;
    if (salons > 3 || Object.values(perSlot).some((n) => n > 2) || meta?.totalBookings > 6) capsOk = false;
    if (pool.assignment?.split?.length) {
      const ledgerSum = items.filter((i) => i.entityType === "LEDGER" && i.poolId === pool.id)
        .reduce((s, r) => s + r.feeShareInr, 0);
      if (ledgerSum !== pool.assignment.guaranteeFee) ledgerOk = false;
    }
  }
  check("pool_counter_equals_booking_rows", poolCountersOk, "each POOL totalBookings = sum of BOOKING counts");
  check("pool_caps", capsOk, "salonCount <= 3, per-slot <= 2, total <= 6 for every pool");
  check("ledger_shares_sum_to_guarantee", ledgerOk, "LEDGER fee shares sum to assignment guarantee fee");

  const paidSnapshot = (store.payments || []).filter((p) => String(p.status).startsWith("paid"))
    .reduce((s, p) => s + (p.amount || 0), 0);
  const paidRows = items.filter((i) => i.entityType === "PAYMENT" && String(i.status).startsWith("paid"))
    .reduce((s, i) => s + (i.expectedAmountInr || 0), 0);
  check("paid_payment_totals", paidSnapshot === paidRows, `paid totals snapshot ₹${paidSnapshot} vs rows ₹${paidRows}`);
  const payoutSnapshot = (store.payouts || []).reduce((s, p) => s + (p.amount || 0), 0);
  const payoutRows = items.filter((i) => i.entityType === "PAYOUT")
    .reduce((s, i) => s + (i.amountInr || 0), 0);
  check("payout_totals", payoutSnapshot === payoutRows, `payout totals snapshot ₹${payoutSnapshot} vs rows ₹${payoutRows}`);

  const lockPks = items.filter((i) => i.entityType === "LOCK" || i.entityType === "UTR_LOCK").map((i) => i.PK);
  check("no_duplicate_locks", new Set(lockPks).size === lockPks.length,
    `${lockPks.length} email/phone/poolkey/UTR lock rows, all unique`);
  const itemKeys = items.map((i) => `${i.PK}\n${i.SK}`);
  check("no_item_key_collisions", new Set(itemKeys).size === itemKeys.length,
    `${items.length} items, all PK/SK unique`);
  const plainLeaks = items.filter((i) => JSON.stringify(i).match(/"phone":"[6-9]\d{9}"/) ||
    (i.entityType === "PAYMENT" && i.utr) || (i.entityType === "PAYOUT" && i.reference));
  check("no_plain_phone_or_utr", plainLeaks.length === 0, "entity items carry phone/UTR hash + last-4 only");

  // Round-trip: rebuild and compare the numbers judges/admin rely on.
  const rebuilt = entityItemsToStore(items);
  const rebuiltBookings = [...rebuilt.pools.values()]
    .reduce((s, p) => s + p.bookings.reduce((x, b) => x + b.count, 0), 0);
  check("round_trip_counts", rebuilt.users.size === (store.users?.size || 0) &&
    rebuilt.vendors.size === (store.vendors?.size || 0) &&
    rebuilt.pools.size === (store.pools?.size || 0) && rebuiltBookings === bookingCount,
    `rebuilt users ${rebuilt.users.size}, vendors ${rebuilt.vendors.size}, pools ${rebuilt.pools.size}, booked clients ${rebuiltBookings}`);
  const verificationCases = count("VERIFICATION");
  const realVendors = [...(store.vendors?.values() || [])].filter((v) => !v.demo).length;
  check("verification_cases", verificationCases === realVendors,
    `${verificationCases} VERIFICATION cases for ${realVendors} real vendors (legacy, steps not_recorded)`);

  return { ok: checks.every((c) => c.ok), at: now.toISOString(), checks,
    counts: { items: items.length, users: count("USER"), vendors: count("VENDOR"),
      pools: count("POOL"), bookings: count("BOOKING"), payments: count("PAYMENT"),
      payouts: count("PAYOUT"), refunds: count("REFUND"), verificationCases, locks: lockPks.length } };
}

// Companion reconciliation for P0-3 refund/payout safety (kept separate from
// reconcileEntityMigration so the existing 16-check migration contract stays exact).
export function reconcileRefundsAndPayouts(input, items, { now = new Date() } = {}) {
  const store = toStore(input);
  const refundRows = items.filter((i) => i.entityType === "REFUND");
  const payoutRows = items.filter((i) => i.entityType === "PAYOUT");
  const paymentRows = items.filter((i) => i.entityType === "PAYMENT");
  const refundedPaymentIds = new Set(paymentRows
    .filter((p) => ["refund_pending", "refunded", "partially_refunded"].includes(p.status))
    .map((p) => p.id));
  const checks = [
    { name: "refunds_row_count", ok: refundRows.length === (store.refunds || []).length,
      detail: `${refundRows.length} REFUND rows vs ${(store.refunds || []).length} snapshot refunds` },
    { name: "refund_totals", ok: refundRows.reduce((s, r) => s + (r.amountInr || 0), 0) ===
        (store.refunds || []).reduce((s, r) => s + (r.amount || 0), 0),
      detail: "REFUND totals match snapshot" },
    { name: "no_payable_payout_for_refunded_payment",
      ok: !payoutRows.some((p) => p.paymentId && refundedPaymentIds.has(p.paymentId) && p.status === "pending_manual_payout"),
      detail: "no pending_manual_payout remains linked to refund_pending/refunded payment" },
    { name: "no_plain_refund_utr",
      ok: refundRows.every((r) => !r.reference),
      detail: "REFUND rows carry utrHash + utrLast4 only" },
  ];
  return { ok: checks.every((c) => c.ok), at: now.toISOString(), checks };
}

const canonicalValue = (v) => Array.isArray(v) ? v.map(canonicalValue)
  : (v && typeof v === "object")
    ? Object.fromEntries(Object.keys(v).sort()
        .filter((k) => v[k] !== undefined).map((k) => [k, canonicalValue(v[k])]))
    : v;
export function entityChecksum(items) {
  // Canonical key order: DynamoDB does not preserve attribute order, so a
  // plain JSON.stringify checksum differs after a real round-trip.
  const canonical = [...items]
    .sort((a, b) => `${a.PK}\n${a.SK}`.localeCompare(`${b.PK}\n${b.SK}`))
    .map((i) => JSON.stringify(canonicalValue(i))).join("\n");
  return sha256(canonical);
}

// ---- DynamoDB AttributeValue marshalling (no extra dependency) ----
export function marshall(value) {
  if (value === null || value === undefined) return { NULL: true };
  if (typeof value === "string") return { S: value };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Cannot marshall non-finite number");
    return { N: String(value) };
  }
  if (typeof value === "boolean") return { BOOL: value };
  if (Array.isArray(value)) return { L: value.map(marshall) };
  return { M: Object.fromEntries(Object.entries(value)
    .filter(([, v]) => v !== undefined).map(([k, v]) => [k, marshall(v)])) };
}
export function unmarshall(av) {
  if (!av || typeof av !== "object") return null;
  if ("S" in av) return av.S;
  if ("N" in av) return Number(av.N);
  if ("BOOL" in av) return av.BOOL;
  if ("NULL" in av) return null;
  if ("L" in av) return av.L.map(unmarshall);
  if ("M" in av) return Object.fromEntries(Object.entries(av.M).map(([k, v]) => [k, unmarshall(v)]));
  return null;
}
export const marshallItem = (item) => Object.fromEntries(Object.entries(item)
  .filter(([, v]) => v !== undefined).map(([k, v]) => [k, marshall(v)]));
export const unmarshallItem = (item) => Object.fromEntries(
  Object.entries(item || {}).map(([k, v]) => [k, unmarshall(v)]));

// Backup artifact for migration: verified snapshot + checksum + counts.
// The snapshot itself is the rollback source; keep it for 7 days after
// any cutover (V3 migration plan phase 3/4).
export function migrationBackup(input, { exportedBy = "entity-migration", now = new Date() } = {}) {
  const store = toStore(input);
  const snapshot = serializeStore(store);
  restoreStore(snapshot); // restore-check before anything else happens
  return { format: "muhurat-overflow-backup-v1", exportedAt: now.toISOString(),
    exportedBy, checksumSha256: sha256(snapshot),
    counts: { users: store.users?.size || 0, vendors: store.vendors?.size || 0,
      pools: store.pools?.size || 0, payments: (store.payments || []).length,
      payouts: (store.payouts || []).length, refunds: (store.refunds || []).length,
      notifications: (store.notifications || []).length, audit: (store.audit || []).length },
    snapshot };
}
export function verifyMigrationBackup(backup) {
  if (!backup?.snapshot || backup.checksumSha256 !== sha256(backup.snapshot))
    throw new Error("Backup checksum mismatch — do not migrate from this file");
  restoreStore(backup.snapshot);
  return true;
}
