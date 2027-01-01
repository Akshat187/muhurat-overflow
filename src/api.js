// Shared API core: local HTTP server and AWS Lambda use exactly these handlers.
// Production accounts + Hyderabad pilot ownership rules live here, while the
// clearly labelled demo seed keeps the judge pool flow working.
import { createHash } from "node:crypto";
import {
  CATEGORIES, RuleError, addBooking, artistCancelAssignment, cancelBooking, cancelPool, createStore, findVendors,
  approveRevisedFee, proposeBackupFee, commitShare, payShareSimulation, recoverPool, setAvailability, joinVendor, parseChat, publicPool, publicVendor, respondAssignment,
  reviewVendor, runScheduledJobs, seedDemoVendors, demoDate, updateArtistDayRate, isPublicVendor, isDemoPool, assertPoolVersion,
} from "./rules.js";
import { audit, authenticate, completeMfaLogin, createSession, ensureAuthStore, loginUser, logoutUser, publicUser, recoverProductionAdmin, registerUser, requireOwnership, requireRole, requireUser, revokeUserSessions, setUserStatus } from "./auth.js";
import { confirmMfaEnrolment, disableMfa, mfaEnabled, startMfaEnrolment } from "./mfa.js";
import { acceptTerms, ensureVerification, legacyReviewVerification, publicVerification, transitionVerification, validVerificationRecord } from "./verification.js";
import { parseWithFallback } from "./aws-plan.js";
import { restoreStore, serializeStore } from "./persistence.js";
import { pushTrace } from "./trace.js";
import { publicCategories } from "./categories.js";
import { validateWaitlist, publicWaitlistLead, adminWaitlistLead, WAITLIST_STATUSES } from "./waitlist.js";
import { REVEAL_PURPOSES, decryptContactKms, encryptContactKms } from "./contact-vault.js";
import { RATE_LIMITS, checkRateLimit, ensureRateLimitStore, requestIdentity } from "./ratelimit.js";
import { derivePaymentState, paymentReconciliation } from "./lifecycle.js";
import { demoEnabled, featureEnabled, legacyPilot, publicConfig, realPoolingEnabled } from "./config.js";
import { ENQUIRY_STATUSES, acceptCommissionTerms, acceptQuote, adminEnquiry, adjustCommission, assignFounding, completeBooking, createCompletionConfirmation, createEnquiry, createQuote, ensureCityPricingStore, publicCities, publicCompletedBooking, publicCompletionConfirmation, publicEnquiry, publicEntitlement, publicLedgerEntry, publicQuote, recordCommission, serviceability, setArtistPricing, transitionBookingLifecycle } from "./city-pricing-commission.js";
import { classifyRecord, createTrustVerifier, isPublicRealRecord } from "./schema.js";
import { backupExport, createPaymentOrder, createPaymentOrderAsync, createRefundAsync, createRefundRecord, enqueueWhatsapp, ensureProductionStore,
  handleRazorpayWebhook, loginWithOtp, markManualRefundPaid, markNotificationFailed, markNotificationSent, markPayoutPaid, monitoring, retryNotification,
  automaticRouteTravelLegs, providerStatus, requestOtp, requestOtpAsync, reviewManualUpiProof, scheduledBackupRecord, setWhatsappOptIn, submitManualUpiProof, setArtistPayoutUpi, confirmManualUpiReceipt, travelMatch, travelMatchAsync, verifyCheckoutPayment, verifyOtp } from "./production.js";
import { addSupportMessage, communicationState, communicationStop, communicationSummary, createSupportTicket, ensureOpsStore, listSupportTickets, recordCommunicationConsent, setSupportStatus, verifyBackupArtifact } from "./ops.js";

export const DEMO_DATE = demoDate();
const POST_ROUTES = new Set([
  "/api/auth/register", "/api/auth/login", "/api/auth/logout", "/api/auth/mfa/verify", "/api/auth/mfa/enrol", "/api/auth/mfa/confirm", "/api/auth/mfa/disable", "/api/auth/sessions/revoke-all",
  "/api/auth/otp/request", "/api/auth/otp/login", "/api/auth/otp/verify", "/api/auth/whatsapp-opt-in",
  "/api/payments/order", "/api/payments/checkout-verify", "/api/payments/webhook", "/api/payments/refund", "/api/refunds/mark-refunded", "/api/payments/manual-upi/submit", "/api/payments/manual-upi/review", "/api/payouts/mark-paid",
  "/api/notifications/mark-sent", "/api/notifications/mark-failed", "/api/notifications/retry", "/api/travel/match", "/api/admin/recover-production",
  "/api/bookings", "/api/bookings/cancel", "/api/pools/cancel", "/api/pools/recover", "/api/assignments/artist-cancel", "/api/seed", "/api/reset",
  "/api/vendors", "/api/vendors/find", "/api/profile/day-rate", "/api/parse", "/api/accept", "/api/reject", "/api/approve-fee", "/api/commit-share", "/api/pay-simulation", "/api/availability", "/api/admin/backup-fee/propose",
  "/api/jobs/run", "/api/waitlist", "/api/admin/waitlist/status", "/api/admin/waitlist/delete", "/api/admin/waitlist/export",
  "/api/serviceability", "/api/enquiries", "/api/city-waitlist", "/api/admin/enquiries/status", "/api/profile/pricing", "/api/profile/commission-terms", "/api/quotes", "/api/quotes/accept", "/api/admin/founding/assign", "/api/admin/commission/record", "/api/admin/commission/adjust", "/api/admin/bookings/complete", "/api/bookings/completion-confirmation", "/api/bookings/lifecycle", "/api/profile/payout-upi", "/api/payments/manual-upi/artist-confirm", "/api/communications/consent", "/api/communications/stop", "/api/support/tickets", "/api/admin/backup/verify",
]);

export function createApi(options = {}) {
  const envOfEarly = () => ({ ...process.env, ...(options.env || {}) });
  let store;
  function seed() {
    const prior = store ? ensureAuthStore(store) : null;
    const users = prior?.users, sessions = prior?.sessions, challenges = prior?.mfaChallenges, auditLog = prior?.audit, userSeq = prior?.userSeq, evidence = prior?.verificationEvidence;
    const prod = prior ? { enquiries: prior.enquiries, quotes: prior.quotes, commissionLedger: prior.commissionLedger, foundingEntitlements: prior.foundingEntitlements, completedBookings: prior.completedBookings, completionConfirmations: prior.completionConfirmations, receiptArtefacts: prior.receiptArtefacts, rateLimits: prior.rateLimits, otps: prior.otps, payments: prior.payments, payouts: prior.payouts, refunds: prior.refunds, notifications: prior.notifications, productionSeq: prior.productionSeq, webhookEvents: prior.webhookEvents, backupRecords: prior.backupRecords, metrics: prior.metrics, supportTickets: prior.supportTickets, communicationConsents: prior.communicationConsents, communicationSuppressions: prior.communicationSuppressions, opsSeq: prior.opsSeq } : null;
    store = seedDemoVendors(createStore());
    if (users) { store.users = users; store.sessions = sessions; store.mfaChallenges = challenges || new Map(); store.audit = auditLog; store.userSeq = userSeq; store.verificationEvidence = evidence || {}; Object.assign(store, prod); }
    const base = { date: DEMO_DATE, area: "Sector 12", category: "party-makeup", pricePer: 5000 };
    addBooking(store, { ...base, vendorId: "demo-salon-a", vendor: "Salon A (demo)", slot: "10:00", count: 2 }, "seed-a");
    addBooking(store, { ...base, vendorId: "demo-salon-b", vendor: "Salon B (demo)", slot: "13:00", count: 2 }, "seed-b");
  }
  if (options.snapshot) store = restoreStore(options.snapshot);
  else if (options.store) store = options.store;
  else if (demoEnabled(envOfEarly())) seed();
  else store = createStore(); // unset/production env: no demo seed, fail closed
  ensureAuthStore(store); ensureProductionStore(store); ensureOpsStore(store); ensureRateLimitStore(store); ensureCityPricingStore(store);
  const envForConfig = () => ({ ...process.env, ...(options.env || {}) });
  // Bedrock: legacy pilot keeps USE_BEDROCK; named staging/production also
  // requires FEATURE_BEDROCK=1 (fail closed).
  const bedrockOn = options.bedrock ?? (envForConfig().USE_BEDROCK === "1" &&
    (legacyPilot(envForConfig()) || featureEnabled(envForConfig(), "bedrock")));
  // Injected env overrides process env key-by-key (Lambda passes its env
  // explicitly; tests inject mock provider keys). Never the reverse.
  const envOf = () => ({ ...process.env, ...(options.env || {}) });
  // PR28 trust boundary wired live: REAL_VERIFIED/public listing requires
  // server-loaded evidence. Evidence is written server-side on admin
  // approval (store.verificationEvidence, persisted in snapshot) or, for
  // legacy approvals, derived only from the server audit log + the
  // vendor's submitted proof link. Caller/vendor-supplied dataClass,
  // evidence, reviewedBy/verifiedAt fields are never read here.
  store.verificationEvidence ||= {};
  const loadEvidence = (subjectId) => {
    const vendor = store.vendors.get(subjectId);
    // Evidence is valid only with BOTH explicit vendor listing consent
    // (separate from appliedAt) and admin approval. No consent = hidden,
    // even if stored/legacy evidence exists.
    if (!vendor || vendor.demo || !vendor.proofLink || vendor.listingConsent !== true || !vendor.listingConsentAt ||
        !validVerificationRecord(vendor)) return null;
    const stored = store.verificationEvidence[subjectId];
    if (stored) return stored.consentAt === vendor.listingConsentAt ? stored : null;

    const entry = [...(store.audit || [])].reverse().find((a) =>
      a.action === "vendor_approved" && a.target === subjectId && a.actorRole === "admin" && a.actorId);
    if (!entry) return null;
    return { status: "approved", vendorId: subjectId, artistId: subjectId,
      reviewerId: entry.actorId, proofRefs: [vendor.proofLink],
      consentAt: vendor.listingConsentAt, decidedAt: entry.at };
  };
  const trustVerifier = createTrustVerifier({ source: "server_verification", actorRole: "system",
    lookup: loadEvidence, now: options.now || null });
  const trust = { verifier: trustVerifier };
  const publicReal = (v) => isPublicRealRecord(v, trust);
  const visibleVendor = (v, actor) => actor?.role === "admin" ||
    (!!actor && v.ownerUserId === actor.id) ||
    ((v.status === "demo" && v.demo) && !/\b(test|delete|sample|dummy|fake)\b/i.test(String(v.shopName || ""))) ||
    publicReal(v);

  // Step 1 allowlist: a real artist's account id is only exposed to that
  // artist and admins; everyone else sees the public vendor id.
  const artists = (actor = null) => [
    ...(demoEnabled(envOfEarly()) ? [
    { id: "priya", name: "Priya (demo artist)", guaranteeFee: 4500, demo: true, dataClass: "DEMO", rateLabel: "Demo example only — ₹4,500" },
    { id: "neha", name: "Neha (demo backup)", guaranteeFee: 4800, demo: true, dataClass: "DEMO", rateLabel: "Demo example only — ₹4,800" }] : []),
    ...[...store.vendors.values()]
      .filter((v) => v.type === "artist" && v.status === "approved" && v.ownerUserId && publicReal(v))
      .map((v) => {
        const own = actor?.role === "admin" || actor?.id === v.ownerUserId;
        return { id: own ? v.ownerUserId : v.id, ...(own ? { userId: v.ownerUserId } : {}),
          vendorId: v.id, name: v.shopName, area: v.area, guaranteeFee: v.dayRate, demo: false, dataClass: classifyRecord(v, trust), rateLabel: "Artist-set pilot day rate" };
      }),
  ];
  // Trace events carry pool/artist/vendor ids; non-admins only get the
  // allowlisted fields, and ids only for labelled demo pools/artists.
  const publicTrace = (actor = null) => store.trace.map((x) => {
    if (actor?.role === "admin") return { ...x };
    // Shared fail-closed check: empty-bookings real pool is not demo.
    const demoPool = x.pool ? isDemoPool(store.pools.get(x.pool)) : false;
    const out = { seq: x.seq, at: x.at, event: x.event, tag: x.tag, service: x.service };
    if (demoPool) {
      if (x.counter !== undefined) out.counter = x.counter;
      if (x.source !== undefined) out.source = x.source;
      if (x.pool) out.pool = x.pool; if (x.artist) out.artist = x.artist; if (x.vendor) out.vendor = x.vendor;
    }
    return out;
  });
  // Availability is keyed by artist account id: demo artists + own/admin only.
  const publicAvailability = (actor = null) => Object.fromEntries(
    Object.entries(store.availability || {}).filter(([id]) =>
      id === "priya" || id === "neha" || actor?.role === "admin" || actor?.id === id));
  const state = (actor = null) => ({
    mode: (options.mode || "local").startsWith("aws") ? "live-aws" : "demo",
    pools: [...store.pools.values()].map((p) => publicPool(p, undefined, actor)),
    vendors: [...store.vendors.values()].filter((v) => visibleVendor(v, actor)).map((v) => publicVendor(v, store, actor)),
    trace: publicTrace(actor),
    me: publicUser(actor, store),
    audit: actor?.role === "admin" ? store.audit.slice(-100).reverse() : [],
    pilot: { city: "Hyderabad", salons: "5-10", demoSeedLabelled: true },
    backend: {
      mode: options.mode || "local",
      bedrock: bedrockOn, auth: true, payments: providerStatus(envOf()).razorpay.configured, paymentSimulation: true, providers: providerStatus(envOf()),
      scope: options.scope || "production", config: publicConfig(envOf()), services: ["Amplify", "API Gateway", "Lambda", "DynamoDB",
        ...(bedrockOn ? ["Bedrock Nova Micro"] : []), "EventBridge Scheduler"],
    },
    production: actor?.role === "admin" ? monitoring(store, envOf()) : null,
    payments: actor ? store.payments.filter((x) => actor.role === "admin" || x.createdBy === actor.id ||
        x.artistId === actor.id ||
        (x.artistVendorId && store.vendors.get(x.artistVendorId)?.ownerUserId === actor.id))
      .map((x) => ({ ...x, idempotencyKeyHash: undefined, idempotencyFingerprint: undefined,
        lifecycleState: derivePaymentState(x),
        recipientType: x.recipientType || null, platformHeld: x.platformHeld === true,
        expectedAmountPaise: x.expectedAmountPaise ?? (x.expectedAmount ? x.expectedAmount * 100 : null),
        artistConfirmedAt: x.artistConfirmedAt || null })) : [],
    // Step 7: reconciliation visibility for admin only (money totals).
    paymentReconciliation: actor?.role === "admin"
      ? paymentReconciliation({ payments: store.payments, refunds: store.refunds, payouts: store.payouts, pools: [...store.pools.values()] }) : null,
    payouts: actor?.role === "admin" ? store.payouts : store.payouts.filter((x) => x.artistId === actor?.id),
    refunds: actor?.role === "admin" ? store.refunds : [],
    notifications: actor?.role === "admin" ? store.notifications.slice(-100).reverse() : store.notifications.filter((x) => x.userId === actor?.id),
    categories: CATEGORIES, categoryRegistry: publicCategories(), availability: publicAvailability(actor), artists: artists(actor),
    cities: publicCities(envOf()),
    quotes: actor ? (store.quotes || []).filter((q) => actor.role === "admin" || q.createdBy === actor.id ||
      store.vendors.get(q.artistVendorId)?.ownerUserId === actor.id).map(publicQuote) : [],
    commissionLedger: actor?.role === "admin" ? (store.commissionLedger || []).map(publicLedgerEntry)
      : actor ? (store.commissionLedger || []).filter((x) => store.vendors.get(x.artistVendorId)?.ownerUserId === actor.id).map(publicLedgerEntry) : [],
    foundingEntitlements: actor?.role === "admin" ? (store.foundingEntitlements || []).map(publicEntitlement)
      : actor ? (store.foundingEntitlements || []).filter((x) => store.vendors.get(x.artistVendorId)?.ownerUserId === actor.id).map(publicEntitlement) : [],
    completedBookings: actor ? (store.completedBookings || []).filter((b) => actor.role === "admin" ||
      store.vendors.get(b.artistVendorId)?.ownerUserId === actor.id ||
      store.quotes.find((q) => q.id === b.quoteId)?.createdBy === actor.id).map(publicCompletedBooking) : [],
    completionConfirmations: actor ? (store.completionConfirmations || []).filter((c) => actor.role === "admin" ||
      c.confirmedBy === actor.id ||
      store.vendors.get(c.artistVendorId)?.ownerUserId === actor.id).map(publicCompletionConfirmation) : [],
    demoDate: DEMO_DATE,
  });

  // API boundary: domain functions return INTERNAL_VIEWER detail; every
  // mutation response is re-serialized for the real actor (or anonymous).
  // Fail-closed fallbacks: never return the raw internal-detail object.
  // Re-serialize the passed object for the actor, or null if malformed.
  const poolFor = (pool, actor) => {
    try {
      if (pool?.id && store.pools.get(pool.id))
        return publicPool(store.pools.get(pool.id), undefined, actor);
      if (pool && Array.isArray(pool.bookings) && pool.category && pool.date)
        return publicPool(pool, undefined, actor);
    } catch { /* fall through to null */ }
    return null;
  };
  const vendorFor = (vendor, actor) => {
    try {
      if (vendor?.id && store.vendors.get(vendor.id))
        return publicVendor(store.vendors.get(vendor.id), store, actor);
      if (vendor && vendor.id && vendor.shopName)
        return publicVendor(vendor, store, actor);
    } catch { /* fall through to null */ }
    return null;
  };
  const forbidden = (message) => { const e = new RuleError("FORBIDDEN", message); e.status = 403; return e; };
  const isDemoVendor = (vendorId) => !!store.vendors.get(vendorId)?.demo;
  function assertSalonOwnership(actor, vendorId) {
    if (isDemoVendor(vendorId) && !actor) return; // labelled judge seed only
    requireRole(actor, ["salon", "admin"]);
    if (actor.role === "admin") return;
    const vendor = store.vendors.get(vendorId);
    if (!vendor || vendor.ownerUserId !== actor.id) throw forbidden("You can only act for your own salon");
  }
  function assertPoolSalon(actor, poolId, vendorId) {
    const pool = store.pools.get(poolId);
    if (pool && isDemoPool(pool) && !actor) return pool;
    if (vendorId) { assertSalonOwnership(actor, vendorId); return pool; }
    requireRole(actor, ["salon", "admin"]);
    if (actor.role !== "admin" && !pool?.bookings.some((b) => b.ownerUserId === actor.id))
      throw forbidden("You can only act on a pool containing your salon");
    return pool;
  }
  function assertArtistOwnership(actor, artistId, poolId = null) {
    if (poolId) {
      const pool = store.pools.get(poolId);
      if (pool?.assignment?.artist?.id && artistId && pool.assignment.artist.id !== artistId) {
        if (!actor && ["priya", "neha"].includes(artistId)) return; // demo test expects domain WRONG_ARTIST from respondAssignment
        throw new RuleError("WRONG_ARTIST", "Only the assigned artist can respond");
      }
    }
    if (["priya", "neha"].includes(artistId) && !actor) return; // demo artists
    requireRole(actor, ["artist", "admin"]);
    if (actor.role !== "admin" && actor.id !== artistId) throw forbidden("You can only act for your own artist account");
  }
  function assertPoolControl(actor, poolId, headers) {
    const pool = store.pools.get(poolId);
    if (pool && isDemoPool(pool) && headers["x-demo-session"]) return pool;
    requireUser(actor);
    if (actor.role === "admin") return pool;
    if (actor.role === "salon" && pool?.bookings.some((b) => b.ownerUserId === actor.id)) return pool;
    throw forbidden("Only an admin or a participating salon can cancel or recover this pool");
  }

  // PR10 forward-operation gate: in an explicit environment a real
  // (non-demo) pool may only move forward (commit/accept/fee/payment/
  // recover) when FEATURE_REAL_BOOKING + FEATURE_CITY_BOOKING +
  // FEATURE_REAL_POOLING are all exactly "1". Safety exits (cancel,
  // reject, artist-cancel, refunds) stay available while OFF.
  // expectedPoolVersion on ALL pool mutations (not only booking join):
  // strict integer, stale view -> 409 before any mutation runs.
  function assertExpectedPoolVersion(body, poolId) {
    if (!body || body.expectedPoolVersion == null) return null;
    if (!Number.isInteger(body.expectedPoolVersion))
      throw new RuleError("BAD_POOL_VERSION", "expectedPoolVersion must be a whole number");
    const pool = poolId ? store.pools.get(poolId) : null;
    if (pool) assertPoolVersion(pool, body.expectedPoolVersion);
    return pool;
  }
  const paymentPoolId = (body) => store.payments.find((x) => x.id === body?.paymentId)?.poolId || null;
  function assertRealPoolingForward(poolId) {
    const pool = store.pools.get(poolId);
    if (!pool || isDemoPool(pool) || realPoolingEnabled(envOf())) return pool;
    const e = new RuleError("REAL_POOLING_OFF",
      "Real pooling is OFF in this environment; this forward pool operation was refused."); e.status = 403; throw e;
  }
  function assertTravelAccess(actor, body, headers) {
    if (body?.poolId) {
      const pool = store.pools.get(body.poolId);
      if (!pool) { const e = new RuleError("NO_POOL", "Pool not found"); e.status = 404; throw e; }
      // Labelled demo pool only, inside its isolated demo session.
      if (isDemoPool(pool) && !actor && headers["x-demo-session"]) return pool;
      requireUser(actor);
      if (actor.role === "admin") return pool;
      if (actor.role === "salon" && pool.bookings.some((b) => b.ownerUserId === actor.id)) return pool;
      const artistId = pool.assignment?.artist?.id || pool.assignment?.artist?.userId;
      if (actor.role === "artist" && artistId === actor.id) return pool;
      throw forbidden("You can only view travel matching for your own pool");
    }
    // Caller-supplied stops contain no stored pool data, but still require a
    // real login or an isolated demo session so the route/OSRM cannot be
    // abused anonymously.
    if (!actor && !headers["x-demo-session"]) requireUser(actor);
    return null;
  }

  function handle(method = "GET", path = "/", body = {}, headers = {}, rawBody = null) {
    const verb = String(method).toUpperCase();
    const normalizedHeaders = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [String(k).toLowerCase(), v]));
    try {
      const actor = authenticate(store, normalizedHeaders);
      const ipScopedBuckets = new Set(["login", "register", "otpRequest", "waitlist", "vendorJoin", "enquiry"]);
      const ipLimitMap = (bucket) => {
        const ipKey = `${bucket}Ip`;
        const src = options.rateLimits || RATE_LIMITS;
        if (src[ipKey]) return options.rateLimits;
        const base = src[bucket];
        return base ? { ...src, [ipKey]: [base[0] * 3, base[1]] } : options.rateLimits;
      };
      const rateLimit = (bucket, extra = "") => {
        const now = options.now ? new Date(options.now) : new Date();
        const ip = requestIdentity(normalizedHeaders);
        try {
          checkRateLimit(store, bucket, requestIdentity(normalizedHeaders, extra), now, options.rateLimits);
          // Independent IP-only brake (3x headroom for shared salon Wi-Fi/NAT)
          // so rotating email/phone cannot bypass public endpoint limits.
          if (extra && ipScopedBuckets.has(bucket) && ip !== "unknown")
            checkRateLimit(store, `${bucket}Ip`, ip, now, ipLimitMap(bucket));
        } catch (e) { audit(store, actor, "rate_limited", null, { bucket }); throw e; }
      };
      if (path === "/healthz" || path === "/api/health") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        return ok(200, { ok: true, service: "muhurat-overflow", ...publicConfig(envOf()) });
      }
      if (path === "/api/state") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        return ok(200, state(actor));
      }
      if (path === "/api/catalog/categories") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        return ok(200, { categories: publicCategories() });
      }
      if (path === "/api/catalog/cities") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        return ok(200, { cities: publicCities(envOf()),
          note: "India-wide enquiries and artist applications; booking opens city-by-city, Hyderabad first." });
      }
      if (path === "/api/admin/enquiries") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        requireRole(actor, ["admin"]);
        return ok(200, { enquiries: (store.enquiries || []).map(adminEnquiry) });
      }
      if (path === "/api/admin/commission") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        requireRole(actor, ["admin"]);
        return ok(200, { ledger: (store.commissionLedger || []).map(publicLedgerEntry),
          foundingEntitlements: (store.foundingEntitlements || []).map(publicEntitlement) });
      }
      if (path === "/api/admin/waitlist") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        requireRole(actor, ["admin"]);
        return ok(200, { waitlist: (store.waitlist || []).map(adminWaitlistLead) });
      }
      if (path === "/api/auth/me") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        requireUser(actor);
        return ok(200, { user: publicUser(actor, store), state: state(actor) });
      }
      if (path === "/api/admin/backup" || path.startsWith("/api/admin/backup?")) {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        requireRole(actor, ["admin"]);
        const q = path.includes("?") ? new URLSearchParams(path.slice(path.indexOf("?") + 1)) : null;
        return ok(200, backupExport(store, actor, serializeStore, { redact: q?.get("redact") === "1" }));
      }
      if (path === "/api/admin/monitoring") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        requireRole(actor, ["admin"]);
        return ok(200, monitoring(store, envOf()));
      }
      if (path === "/api/communications/me") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        requireUser(actor);
        return ok(200, communicationState(store, actor.id));
      }
      if (path === "/api/admin/communications") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        requireRole(actor, ["admin"]);
        return ok(200, communicationSummary(store));
      }
      if (path === "/api/support/tickets" && verb === "GET") {
        requireUser(actor);
        return ok(200, { tickets: listSupportTickets(store, actor) });
      }
      if (path === "/api/admin/audit") {
        if (verb !== "GET") return methodNotAllowed(["GET"]);
        requireRole(actor, ["admin"]);
        return ok(200, { audit: store.audit.slice(-200).reverse() });
      }
      const vendorReview = path.match(/^\/api\/vendors\/([^/]+)\/(approve|reject)$/);
      const contactReveal = path.match(/^\/api\/admin\/vendors\/([^/]+)\/contact\/reveal$/);
      const verificationRoute = path.match(/^\/api\/admin\/vendors\/([^/]+)\/verification$/);
      const vendorTermsRoute = path.match(/^\/api\/vendors\/([^/]+)\/terms\/accept$/);
      const userStatusRoute = path.match(/^\/api\/admin\/users\/([^/]+)\/status$/);
      const supportMessageRoute = path.match(/^\/api\/support\/tickets\/([^/]+)\/message$/);
      const supportStatusRoute = path.match(/^\/api\/admin\/support\/tickets\/([^/]+)\/status$/);
      if (!POST_ROUTES.has(path) && !vendorReview && !contactReveal && !verificationRoute && !vendorTermsRoute && !userStatusRoute && !supportMessageRoute && !supportStatusRoute)
        return ok(404, { error: "NOT_FOUND", message: "Route not found" });
      if (verb !== "POST") return methodNotAllowed(["POST"]);

      if (path === "/api/auth/otp/request") { rateLimit("otpRequest", String(body.email || body.phone || "").toLowerCase()); return ok(200, requestOtp(store, body, envOf())); }
      if (path === "/api/auth/otp/verify") {
        const v = verifyOtp(store, body);
        const vPhoneDigits = v.phone ? String(v.phone).replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "") : "";
        const vPhoneHash = vPhoneDigits ? createHash("sha256").update(vPhoneDigits).digest("hex") : null;
        if (actor && v.phone && (actor.phone === v.phone || (actor.phoneHash && vPhoneHash && actor.phoneHash === vPhoneHash))) actor.phoneVerifiedAt = new Date().toISOString();
        if (actor && v.email && actor.email === v.email) actor.emailVerifiedAt = new Date().toISOString();
        return ok(200, { verified: true, purpose: v.purpose });
      }
      if (path === "/api/auth/otp/login") {
        const session = loginWithOtp(store, body);
        if (session.mfaRequired) return ok(200, { mfaRequired: true, mfaChallenge: session.mfaChallenge });
        return ok(200, { user: publicUser(session.user, store), token: session.token, expiresAt: session.expiresAt, state: state(session.user) });
      }
      if (path === "/api/auth/whatsapp-opt-in") {
        requireUser(actor);
        return ok(200, { ...setWhatsappOptIn(store, actor, body.optIn), state: state(actor) });
      }
      if (path === "/api/communications/consent") {
        requireUser(actor);
        return ok(200, recordCommunicationConsent(store, actor, body));
      }
      if (path === "/api/communications/stop") {
        requireUser(actor);
        return ok(200, communicationStop(store, actor, body));
      }
      if (path === "/api/support/tickets") {
        requireUser(actor); rateLimit("support", actor.id);
        const result = createSupportTicket(store, actor,
          { ...body, idempotencyKey: body.idempotencyKey ?? normalizedHeaders["idempotency-key"] }, envOf());
        return ok(result.duplicate ? 200 : 201, result);
      }
      if (supportMessageRoute) {
        requireUser(actor); rateLimit("supportMessage", actor.id);
        return ok(200, { ticket: addSupportMessage(store, actor, decodeURIComponent(supportMessageRoute[1]), body) });
      }
      if (supportStatusRoute) {
        requireRole(actor, ["admin"]); rateLimit("adminAction", actor.id);
        return ok(200, { ticket: setSupportStatus(store, actor, decodeURIComponent(supportStatusRoute[1]), body) });
      }
      if (path === "/api/admin/backup/verify") {
        requireRole(actor, ["admin"]); rateLimit("adminAction", actor.id);
        const result = verifyBackupArtifact(body?.backup ?? body, restoreStore);
        audit(store, actor, "backup_verify", null, { ok: result.ok, checksum: result.checksumPrefix });
        return ok(200, result);
      }
      if (path === "/api/payments/order") {
        assertPoolSalon(actor, body.poolId, body.vendorId);
        assertRealPoolingForward(body.poolId); assertExpectedPoolVersion(body, body.poolId);
        return ok(201, { payment: createPaymentOrder(store, actor, body, envOf()), state: state(actor) });
      }
      if (path === "/api/payments/checkout-verify") {
        requireUser(actor); assertExpectedPoolVersion(body, paymentPoolId(body));
        return ok(200, { payment: verifyCheckoutPayment(store, actor, body, envOf()), state: state(actor) });
      }
      if (path === "/api/payments/webhook") {
        const payment = handleRazorpayWebhook(store, body, normalizedHeaders["x-razorpay-signature"], envOf(), rawBody, normalizedHeaders["x-razorpay-event-id"]);
        return ok(200, { ok: true, payment });
      }
      if (path === "/api/payments/refund") {
        requireRole(actor, ["admin"]); assertExpectedPoolVersion(body, paymentPoolId(body));
        return ok(201, { refund: createRefundRecord(store, actor, body, envOf()), state: state(actor) });
      }
      if (path === "/api/payments/manual-upi/submit") {
        assertPoolSalon(actor, body.poolId, body.vendorId);
        assertRealPoolingForward(body.poolId); assertExpectedPoolVersion(body, body.poolId);
        return ok(201, { payment: submitManualUpiProof(store, actor, body, envOf()), state: state(actor) });
      }
      if (path === "/api/payments/manual-upi/artist-confirm") {
        requireUser(actor);
        assertRealPoolingForward(store.payments.find((x) => x.id === body.paymentId)?.poolId);
        assertExpectedPoolVersion(body, paymentPoolId(body));
        const payment = confirmManualUpiReceipt(store, actor, body);
        return ok(200, { payment: { ...payment, lifecycleState: derivePaymentState(payment) },
          state: state(actor) });
      }
      if (path === "/api/payments/manual-upi/review") {
        requireRole(actor, ["admin"]); assertExpectedPoolVersion(body, paymentPoolId(body));
        return ok(200, { payment: reviewManualUpiProof(store, actor, body), state: state(actor) });
      }
      if (path === "/api/payouts/mark-paid") {
        requireRole(actor, ["admin"]);
        assertExpectedPoolVersion(body, store.payouts.find((x) => x.id === body.payoutId)?.poolId);
        return ok(200, { payout: markPayoutPaid(store, actor, body), state: state(actor) });
      }
      if (path === "/api/refunds/mark-refunded") {
        requireRole(actor, ["admin"]);
        assertExpectedPoolVersion(body, store.refunds.find((x) => x.id === body.refundId)?.poolId || paymentPoolId(body));
        return ok(200, { refund: markManualRefundPaid(store, actor, body), state: state(actor) });
      }
      if (path === "/api/notifications/mark-sent") {
        requireRole(actor, ["admin"]);
        return ok(200, { notification: markNotificationSent(store, actor, body.notificationId), state: state(actor) });
      }
      if (path === "/api/notifications/mark-failed") {
        requireRole(actor, ["admin"]);
        return ok(200, { notification: markNotificationFailed(store, actor, body.notificationId, body.reason), state: state(actor) });
      }
      if (path === "/api/notifications/retry") {
        requireRole(actor, ["admin"]);
        return ok(200, { notification: retryNotification(store, actor, body.notificationId), state: state(actor) });
      }
      if (path === "/api/travel/match") { assertTravelAccess(actor, body, normalizedHeaders); return ok(200, travelMatch(store, body)); }
      if (path === "/api/auth/register") {
        rateLimit("register", String(body.email || "").toLowerCase());
        if ((envOf()).OTP_REQUIRED === "1") verifyOtp(store, { phone: body.phone, code: body.otpCode, purpose: "register" });
        const user = registerUser(store, body, actor, envOf());
        const session = loginUser(store, { email: body.email, password: body.password });
        return ok(201, { user: publicUser(user, store), token: session.token, expiresAt: session.expiresAt, state: state(user) });
      }
      if (path === "/api/admin/recover-production") {
        // Owner recovery only while production has NO admin; needs the
        // ADMIN_BOOTSTRAP_SECRET from Lambda env. See auth.js.
        const { user, recoveredExisting } = recoverProductionAdmin(store, body, envOf());
        const session = createSession(store, user);
        return ok(201, { recovered: true, recoveredExisting, user: publicUser(user, store), token: session.token, expiresAt: session.expiresAt, state: state(user) });
      }
      if (path === "/api/auth/login") {
        rateLimit("login", String(body.email || "").toLowerCase());
        const session = loginUser(store, body);
        if (session.mfaRequired) return ok(200, { mfaRequired: true, mfaChallenge: session.mfaChallenge });
        return ok(200, { user: publicUser(session.user, store), token: session.token, expiresAt: session.expiresAt, state: state(session.user) });
      }
      if (path === "/api/auth/logout") {
        requireUser(actor);
        return ok(200, { ...logoutUser(store, normalizedHeaders, actor), state: state(null) });
      }
      if (path === "/api/auth/mfa/verify") {
        rateLimit("mfa", String(body.mfaChallenge || "").slice(0, 16));
        const session = completeMfaLogin(store, body.mfaChallenge, body.code, new Date(), envOf());
        return ok(200, { user: publicUser(session.user, store), token: session.token, expiresAt: session.expiresAt, state: state(session.user) });
      }
      if (path === "/api/auth/mfa/enrol") {
        requireRole(actor, ["admin"]);
        if (mfaEnabled(actor)) throw new RuleError("MFA_ALREADY_ENABLED", "MFA is already enabled");
        const enrol = startMfaEnrolment(actor, envOf());
        audit(store, actor, "account_mfa_enrol_started", actor.id);
        return ok(200, enrol);
      }
      if (path === "/api/auth/mfa/confirm") {
        requireRole(actor, ["admin"]); rateLimit("mfa", actor.id);
        const result = confirmMfaEnrolment(actor, body.code, new Date(), envOf());
        audit(store, actor, "account_mfa_enabled", actor.id);
        return ok(200, { mfaEnabled: true, recoveryCodes: result.recoveryCodes });
      }
      if (path === "/api/auth/mfa/disable") {
        requireRole(actor, ["admin"]); rateLimit("mfa", actor.id);
        const result = disableMfa(actor, body.code, new Date(), envOf());
        audit(store, actor, "account_mfa_disabled", actor.id);
        return ok(200, result);
      }
      if (path === "/api/auth/sessions/revoke-all") {
        requireUser(actor);
        const revoked = revokeUserSessions(store, actor.id);
        audit(store, actor, "account_sessions_revoked", actor.id, { revoked });
        return ok(200, { revoked });
      }
      if (userStatusRoute) {
        requireRole(actor, ["admin"]); rateLimit("adminAction", actor.id);
        const user = setUserStatus(store, actor, decodeURIComponent(userStatusRoute[1]), body.status);
        return ok(200, { user: publicUser(user, store), state: state(actor) });
      }
      if (vendorTermsRoute) {
        requireUser(actor);
        const vendorId = decodeURIComponent(vendorTermsRoute[1]);
        const vendor = store.vendors.get(vendorId);
        if (!vendor) { const e = new RuleError("NO_VENDOR", "Vendor not found"); e.status = 404; throw e; }
        requireOwnership(actor, vendor.ownerUserId, "Only the vendor owner can accept terms");
        if (body.accept !== true) throw new RuleError("TERMS_NOT_ACCEPTED", "Explicit terms acceptance required");
        acceptTerms(vendor, { version: body.version });
        audit(store, actor, "vendor_terms_accepted", vendorId, { version: vendor.verification.termsVersion });
        return ok(200, { vendor: vendorFor(vendor, actor), verification: publicVerification(vendor, true), state: state(actor) });
      }
      if (verificationRoute) {
        requireRole(actor, ["admin"]); rateLimit("verificationReview", actor.id);
        const vendorId = decodeURIComponent(verificationRoute[1]);
        const vendor = store.vendors.get(vendorId);
        if (!vendor) { const e = new RuleError("NO_VENDOR", "Vendor not found"); e.status = 404; throw e; }
        const before = ensureVerification(vendor).state;
        const verification = transitionVerification(vendor, body.action, actor, body);
        audit(store, actor, "vendor_verification_transition", vendorId, { action: body.action, from: before, to: verification.state });
        if (verification.state === "approved_for_listing") {
          store.verificationEvidence[vendorId] = { status: "approved", vendorId, artistId: vendorId,
            reviewerId: actor.id, proofRefs: vendor.proofLink ? [vendor.proofLink] : [],
            consentAt: vendor.listingConsent === true ? (vendor.listingConsentAt || null) : null,
            decidedAt: new Date().toISOString() };
        }
        if (["suspended", "rejected"].includes(verification.state)) delete store.verificationEvidence[vendorId];
        return ok(200, { vendor: vendorFor(vendor, actor), verification: publicVerification(vendor, true), state: state(actor) });
      }
      if (path === "/api/bookings/cancel") {
        assertPoolSalon(actor, body.poolId, body.vendorId); assertExpectedPoolVersion(body, body.poolId);
        const pool = cancelBooking(store, body.poolId, body.vendorId, { all: body.all === true, expectedPoolVersion: body.expectedPoolVersion });
        audit(store, actor, "booking_cancelled", body.poolId, { vendorId: body.vendorId });
        return ok(200, { pool: poolFor(pool, actor), state: state(actor) });
      }
      if (path === "/api/pools/cancel") {
        assertPoolControl(actor, body.poolId, normalizedHeaders);
        assertExpectedPoolVersion(body, body.poolId);
        const pool = cancelPool(store, body.poolId, { reason: body.reason, actor, expectedPoolVersion: body.expectedPoolVersion });
        audit(store, actor, "pool_cancelled", body.poolId, { reason: pool.cancellation?.reason, feePolicy: pool.cancellation?.feePolicy });
        for (const b of store.pools.get(body.poolId)?.bookings || []) { const owner = store.users.get(b.ownerUserId);
          if (owner) enqueueWhatsapp(store, { user: owner, template: "pool_cancelled",
            message: `Muhurat Overflow pool ${pool.date} ${pool.area} cancelled (${pool.cancellation?.reason || "pool_cancelled"}). Policy: ${pool.cancellation?.feePolicy || "review"}.`, target: pool.id, env: envOf() }); }
        return ok(200, { pool: poolFor(pool, actor), state: state(actor) });
      }
      if (path === "/api/pools/recover") {
        assertPoolControl(actor, body.poolId, normalizedHeaders);
        assertRealPoolingForward(body.poolId);
        assertExpectedPoolVersion(body, body.poolId);
        const pool = recoverPool(store, body.poolId, body._today, { allowWithPendingRefund: actor?.role === "admin" && body.allowWithPendingRefund === true, expectedPoolVersion: body.expectedPoolVersion });
        audit(store, actor, "pool_recovered", body.poolId, { status: pool.status });
        return ok(200, { pool: poolFor(pool, actor), state: state(actor) });
      }
      if (path === "/api/assignments/artist-cancel") {
        assertArtistOwnership(actor, body.artistId, body.poolId);
        assertExpectedPoolVersion(body, body.poolId);
        const pool = artistCancelAssignment(store, body.poolId, body.artistId, { reason: body.reason, expectedPoolVersion: body.expectedPoolVersion });
        audit(store, actor, "artist_cancelled_post_accept", body.poolId, { artistId: body.artistId, status: pool.status });
        for (const b of store.pools.get(body.poolId)?.bookings || []) { const owner = store.users.get(b.ownerUserId);
          if (owner) enqueueWhatsapp(store, { user: owner, template: "assignment_update",
            message: `Muhurat Overflow pool ${pool.date} ${pool.area}: artist cancelled; status ${pool.status}.`, target: pool.id, env: envOf() }); }
        return ok(200, { pool: poolFor(pool, actor), state: state(actor) });
      }
      if (path === "/api/seed" || path === "/api/reset") {
        if (!demoEnabled(envOf())) { const e = new RuleError("DEMO_DISABLED", "Demo seed/reset is disabled in this environment"); e.status = 403; throw e; }
        // Demo seed is isolated by x-demo-session on Lambda. Production reset
        // without that demo session is admin-only and preserves accounts.
        if (!normalizedHeaders["x-demo-session"] || actor) requireRole(actor, ["admin"]);
        if (path === "/api/seed") seed();
        else {
          const users = store.users, sessions = store.sessions, challenges = store.mfaChallenges, auditLog = store.audit, userSeq = store.userSeq, evidence = store.verificationEvidence, prod = { enquiries: store.enquiries, quotes: store.quotes, commissionLedger: store.commissionLedger, foundingEntitlements: store.foundingEntitlements, completedBookings: store.completedBookings, completionConfirmations: store.completionConfirmations, receiptArtefacts: store.receiptArtefacts, otps: store.otps, payments: store.payments, payouts: store.payouts, refunds: store.refunds, notifications: store.notifications, productionSeq: store.productionSeq, webhookEvents: store.webhookEvents, backupRecords: store.backupRecords, metrics: store.metrics };
          store = seedDemoVendors(createStore());
          store.users = users; store.sessions = sessions; store.mfaChallenges = challenges || new Map(); store.audit = auditLog; store.userSeq = userSeq; store.verificationEvidence = evidence || {}; Object.assign(store, prod);
        }
        audit(store, actor, path === "/api/seed" ? "demo_seed_reset" : "demo_reset", null, { demo: true });
        return ok(200, state(actor));
      }
      if (path === "/api/bookings") {
        const cat = CATEGORIES[body.category || body.categoryId || "party-makeup"];
        if (!cat) throw new RuleError("BAD_CATEGORY", "Unknown category");
        if (!cat.live || cat.placeholder) { const e = new RuleError("CATEGORY_NOT_LIVE", `${cat.label} is not live yet (CATEGORY_NOT_LIVE) — join the waitlist`); e.status = 403; throw e; }
        // Booking auth: real vendors need their salon login (assert below);
        // labelled demo vendors need an isolated demo session on AWS so an
        // anonymous caller cannot write into shared production state.
        if (!actor && isDemoVendor(body.vendorId) &&
            (options.mode || "").startsWith("aws") && !normalizedHeaders["x-demo-session"])
          requireUser(actor);
        assertSalonOwnership(actor, body.vendorId);
        const vendor = store.vendors.get(body.vendorId);
        // PR10: explicit staging/production real pooling OFF unless
        // FEATURE_REAL_BOOKING + FEATURE_CITY_BOOKING + FEATURE_REAL_POOLING
        // are all exactly "1". Labelled demo vendors stay demo-isolated.
        if (!vendor?.demo && !realPoolingEnabled(envOf())) {
          const e = new RuleError("REAL_POOLING_OFF",
            "Real pooling is OFF in this environment; no booking was added."); e.status = 403; throw e;
        }
        const idempotencyKey = String(normalizedHeaders["idempotency-key"] || body.idempotencyKey || "").trim();
        if (!vendor?.demo && !legacyPilot(envOf()) && !idempotencyKey) {
          const e = new RuleError("IDEMPOTENCY_KEY_REQUIRED",
            "Real pooling bookings require an idempotency key so retries cannot double-book."); e.status = 422; throw e;
        }
        const expectedPoolVersion = body.expectedPoolVersion == null
          ? null : body.expectedPoolVersion;
        if (expectedPoolVersion !== null && !Number.isInteger(expectedPoolVersion))
          throw new RuleError("BAD_POOL_VERSION", "expectedPoolVersion must be a whole number");
        const result = addBooking(store, { ...body, expectedPoolVersion,
          ownerUserId: vendor?.ownerUserId || null }, idempotencyKey || body.idempotencyKey);
        audit(store, actor, "booking_added", result.pool.id, { vendorId: body.vendorId, counter: result.pool.counter });
        return ok(201, { ...result, ...(result.pool ? { pool: poolFor(result.pool, actor) } : {}), state: state(actor) });
      }
      if (path === "/api/serviceability") {
        return ok(200, serviceability(envOf(), body, RuleError));
      }
      if (path === "/api/enquiries" || path === "/api/city-waitlist") {
        rateLimit("enquiry", String(body.email || "").toLowerCase());
        const { enquiry, duplicate } = createEnquiry(store,
          { ...body, kind: path === "/api/city-waitlist" ? "waitlist" : body.kind }, RuleError);
        if (!duplicate) audit(store, actor, enquiry.kind === "waitlist" ? "city_waitlist_joined" : "enquiry_received",
          enquiry.cityId, { enquiryId: enquiry.id, categoryId: enquiry.categoryId });
        return ok(duplicate ? 200 : 201, publicEnquiry(enquiry, duplicate));
      }
      if (path === "/api/admin/enquiries/status") {
        requireRole(actor, ["admin"]); rateLimit("adminAction", actor.id);
        const enquiry = (store.enquiries || []).find((x) => x.id === body.id);
        if (!enquiry) { const e = new RuleError("ENQUIRY_NOT_FOUND", "Enquiry not found"); e.status = 404; throw e; }
        if (!ENQUIRY_STATUSES.has(body.status)) { const e = new RuleError("BAD_STATUS", "Status must be NEW, CONTACTED, QUOTED or CLOSED"); e.status = 422; throw e; }
        enquiry.status = body.status;
        audit(store, actor, "enquiry_status_updated", enquiry.cityId, { enquiryId: enquiry.id, status: enquiry.status });
        return ok(200, { enquiry: adminEnquiry(enquiry) });
      }
      if (path === "/api/profile/payout-upi") {
        requireRole(actor, ["artist"]);
        const vendor = [...store.vendors.values()].find((v) => v.ownerUserId === actor.id && v.type === "artist");
        if (!vendor) { const e = new RuleError("NO_VENDOR", "Artist profile not found"); e.status = 404; throw e; }
        const payout = setArtistPayoutUpi(vendor, body);
        audit(store, actor, "artist_payout_upi_set", vendor.id, { masked: payout.payoutUpiMasked });
        return ok(200, { payout });
      }
      if (path === "/api/profile/pricing") {
        requireRole(actor, ["artist"]);
        const vendor = [...store.vendors.values()].find((v) => v.ownerUserId === actor.id && v.type === "artist");
        if (!vendor) { const e = new RuleError("NO_VENDOR", "Artist profile not found"); e.status = 404; throw e; }
        const pricing = setArtistPricing(vendor, body, RuleError);
        audit(store, actor, "artist_pricing_updated", vendor.id, { perGuestPricePaise: pricing.perGuestPricePaise });
        return ok(200, { pricing });
      }
      if (path === "/api/profile/commission-terms") {
        requireRole(actor, ["artist"]);
        const vendor = [...store.vendors.values()].find((v) => v.ownerUserId === actor.id && v.type === "artist");
        if (!vendor) { const e = new RuleError("NO_VENDOR", "Artist profile not found"); e.status = 404; throw e; }
        const commissionTerms = acceptCommissionTerms(vendor, body, RuleError);
        audit(store, actor, "commission_terms_accepted", vendor.id, { version: commissionTerms.version });
        return ok(200, { commissionTerms });
      }
      if (path === "/api/quotes") {
        requireRole(actor, ["salon", "artist", "admin"]);
        const quote = createQuote(store, body, actor, RuleError);
        audit(store, actor, "quote_issued", quote.artistVendorId, { quoteId: quote.id, totalPaise: quote.totalPaise });
        return ok(201, { quote: publicQuote(quote) });
      }
      if (path === "/api/quotes/accept") {
        requireUser(actor);
        const quote = acceptQuote(store, body.quoteId, actor, envOf(), RuleError);
        audit(store, actor, "quote_accepted", quote.artistVendorId, { quoteId: quote.id });
        return ok(200, { quote: publicQuote(quote) });
      }
      if (path === "/api/bookings/lifecycle") {
        requireUser(actor);
        const result = transitionBookingLifecycle(store, body, actor, RuleError);
        if (!result.duplicate) audit(store, actor, "booking_lifecycle_" + result.lifecycle.state,
          result.quote.id, { action: body.action, version: result.lifecycle.version });
        return ok(200, { quote: publicQuote(result.quote),
          lifecycle: result.lifecycle, duplicate: result.duplicate });
      }
      if (path === "/api/bookings/completion-confirmation") {
        requireUser(actor);
        const { confirmation, duplicate } = createCompletionConfirmation(store, body, actor, envOf(), RuleError);
        if (!duplicate) audit(store, actor, "booking_completion_confirmed", confirmation.artistVendorId,
          { confirmationId: confirmation.id, quoteId: confirmation.quoteId, receiptArtefactId: confirmation.receiptArtefactId, receiptSha256: confirmation.receiptSha256, receiptSizeBytes: confirmation.receiptSizeBytes });
        return ok(duplicate ? 200 : 201, { confirmation: publicCompletionConfirmation(confirmation), duplicate });
      }
      if (path === "/api/admin/bookings/complete") {
        requireRole(actor, ["admin"]); rateLimit("adminAction", actor.id);
        const { booking, duplicate } = completeBooking(store, body, actor, envOf(), RuleError);
        if (!duplicate) audit(store, actor, "booking_completed", booking.artistVendorId,
          { bookingId: booking.id, quoteId: booking.quoteId, guests: booking.guests });
        return ok(duplicate ? 200 : 201, { booking: publicCompletedBooking(booking), duplicate });
      }
      if (path === "/api/admin/founding/assign") {
        requireRole(actor, ["admin"]); rateLimit("adminAction", actor.id);
        const { entitlement, duplicate } = assignFounding(store, body, envOf(), RuleError);
        if (!duplicate) audit(store, actor, "founding_slot_assigned", entitlement.artistVendorId, { slot: entitlement.slot });
        return ok(duplicate ? 200 : 201, { entitlement: publicEntitlement(entitlement), duplicate });
      }
      if (path === "/api/admin/commission/record") {
        requireRole(actor, ["admin"]); rateLimit("adminAction", actor.id);
        const { entry, duplicate } = recordCommission(store, body, envOf(), RuleError);
        if (!duplicate) audit(store, actor, "commission_recorded", entry.artistVendorId,
          { bookingRef: entry.bookingRef, commissionPaise: entry.commissionPaise, rateBps: entry.rateBps });
        return ok(duplicate ? 200 : 201, { entry: publicLedgerEntry(entry), duplicate });
      }
      if (path === "/api/admin/commission/adjust") {
        requireRole(actor, ["admin"]); rateLimit("adminAction", actor.id);
        const entry = adjustCommission(store, body, envOf(), RuleError);
        audit(store, actor, "commission_adjusted", entry.artistVendorId,
          { bookingRef: entry.bookingRef, commissionPaise: entry.commissionPaise });
        return ok(201, { entry: publicLedgerEntry(entry) });
      }
      if (path === "/api/waitlist") {
        rateLimit("waitlist", String(body.email || "").toLowerCase());
        const lead = validateWaitlist(body, RuleError);
        store.waitlist ||= [];
        if (store.waitlist.some(x => x.categoryId === lead.categoryId && x.email === lead.email))
          return ok(200, { ...publicWaitlistLead(lead), duplicate: true, message: "Already on the waitlist for this category." });
        store.waitlist.push(lead);
        audit(store, actor, "waitlist_joined", lead.categoryId, { leadId: lead.id });
        return ok(201, publicWaitlistLead(lead));
      }
      if (path === "/api/admin/waitlist/status" || path === "/api/admin/waitlist/delete" || path === "/api/admin/waitlist/export") {
        requireRole(actor, ["admin"]);
        store.waitlist ||= [];
        if (path.endsWith("/export")) {
          audit(store, actor, "waitlist_exported", null, { count: store.waitlist.length });
          return ok(200, { exported: store.waitlist.length, audited: true });
        }
        const lead = store.waitlist.find(x => x.id === body.id && x.categoryId === body.categoryId);
        if (!lead) { const e = new RuleError("WAITLIST_LEAD_NOT_FOUND", "Waitlist lead not found"); e.status = 404; throw e; }
        if (path.endsWith("/delete")) {
          store.waitlist = store.waitlist.filter(x => x !== lead);
          audit(store, actor, "waitlist_lead_deleted", lead.categoryId, { leadId: lead.id });
          return ok(200, { deleted: true, id: lead.id });
        }
        if (!WAITLIST_STATUSES.has(body.status)) { const e = new RuleError("BAD_STATUS", "Status must be NEW, CONTACTED or CLOSED"); e.status = 422; throw e; }
        lead.status = body.status; lead.statusUpdatedAt = new Date().toISOString(); lead.statusUpdatedBy = actor.id;
        audit(store, actor, "waitlist_status_updated", lead.categoryId, { leadId: lead.id, status: lead.status });
        return ok(200, { lead: adminWaitlistLead(lead) });
      }
      if (path === "/api/vendors/find")
        return ok(200, { vendors: findVendors([...store.vendors.values()].filter((v) => visibleVendor(v, null)), { budget: Number(body.budget) || 0, area: body.area || "", lat: body.lat ?? null, lng: body.lng ?? null, viewerAuthenticated: !!actor }) });
      if (path === "/api/vendors") {
        rateLimit("vendorJoin", actor ? actor.id : String(body.phone || "").replace(/\D/g, ""));
        let ownerUserId = null;
        let payload = body;
        if (actor) {
          requireRole(actor, ["salon", "artist"]);
          if (body.type && body.type !== actor.role) throw forbidden("Vendor type must match your account role");
          payload = { ...body, type: body.type || actor.role };
          ownerUserId = actor.id;
        }
        const vendor = joinVendor(store, { ...payload, ownerUserId });
        if (actor && !actor.vendorId) actor.vendorId = vendor.id;
        audit(store, actor, "vendor_applied", vendor.id, { type: vendor.type });
        return ok(201, { vendor: vendorFor(vendor, actor), state: state(actor) });
      }
      if (vendorReview) {
        requireRole(actor, ["admin"]);
        const vendorId = decodeURIComponent(vendorReview[1]);
        const rawVendor = store.vendors.get(vendorId);
        if (!rawVendor) { const e = new RuleError("NO_VENDOR", "Vendor not found"); e.status = 404; throw e; }
        if (rawVendor.status !== "pending" && !(vendorReview[2] === "reject" && rawVendor.status === "approved"))
          throw new RuleError("ALREADY_REVIEWED", `Vendor is already ${rawVendor.status}`);
        // Legacy endpoint delegates to verification workflow (no bypass).
        const verification = legacyReviewVerification(rawVendor, vendorReview[2] === "approve", actor, body);
        const vendor = publicVendor(rawVendor, store, actor);
        audit(store, actor, vendorReview[2] === "approve" ? "vendor_approved" : "vendor_rejected", vendorId,
          { verificationState: verification.state, via: "legacy_delegate" });
        if (vendorReview[2] === "approve" && verification.state === "approved_for_listing") {
          const raw = store.vendors.get(vendorId);
          // Server-written evidence only after owner terms + explicit
          // consent + admin listing approval (fail closed otherwise).
          store.verificationEvidence[vendorId] = { status: "approved", vendorId, artistId: vendorId,
            reviewerId: actor.id, proofRefs: raw?.proofLink ? [raw.proofLink] : [],
            consentAt: raw.listingConsentAt,
            decidedAt: new Date().toISOString() };
        } else delete store.verificationEvidence[vendorId];
        const owner = [...store.users.values()].find((u) => u.vendorId === vendorId);
        if (owner) enqueueWhatsapp(store, { user: owner, template: "vendor_review",
          message: `Muhurat Overflow: your ${vendor.type} profile is ${vendor.status}. Open https://muhurat.amplify.app`, target: vendorId, env: envOf() });
        return ok(200, { vendor: vendorFor(vendor, actor), state: state(actor) });
      }
      if (path === "/api/parse") {
        rateLimit("parse", normalizedHeaders["x-demo-session"] || actor?.id || "");
        const parsed = parseWithFallback(body.text || "", body.modelOutput, parseChat);
        pushTrace(store, "chat_parsed", { source: parsed.source || "local-parser", slot: parsed.slot || null, count: parsed.count ?? null });
        return ok(200, parsed);
      }
      if (path === "/api/profile/day-rate") {
        requireRole(actor, ["artist"]);
        const vendor = updateArtistDayRate(store, actor.id, body.dayRate);
        audit(store, actor, "artist_day_rate_updated", vendor.id, { dayRate: vendor.dayRate });
        return ok(200, { vendor: vendorFor(vendor, actor), state: state(actor) });
      }
      if (path === "/api/commit-share") {
        assertPoolSalon(actor, body.poolId, body.vendorId);
        assertRealPoolingForward(body.poolId);
        assertExpectedPoolVersion(body, body.poolId);
        const pool = commitShare(store, body.poolId, body.vendorId,
          { customerConsent: body.customerConsent === true, expectedPoolVersion: body.expectedPoolVersion });
        audit(store, actor, "share_committed", body.poolId, { vendorId: body.vendorId });
        return ok(200, poolFor(pool, actor));
      }
      if (path === "/api/pay-simulation") {
        assertPoolSalon(actor, body.poolId, body.vendorId);
        assertRealPoolingForward(body.poolId);
        assertExpectedPoolVersion(body, body.poolId);
        const pool = payShareSimulation(store, body.poolId, body.vendorId, { expectedPoolVersion: body.expectedPoolVersion });
        audit(store, actor, "payment_simulation", body.poolId, { vendorId: body.vendorId, simulation: true });
        return ok(200, poolFor(pool, actor));
      }
      if (path === "/api/availability") {
        assertArtistOwnership(actor, body.artistId);
        const result = setAvailability(store, body.artistId, body.date, body.slots);
        audit(store, actor, "artist_availability_updated", body.artistId, { date: body.date, slots: body.slots });
        return ok(200, { ...result, state: state(actor) });
      }
      if (path === "/api/approve-fee") {
        const pool = store.pools.get(body.poolId);
        if (!body.vendorId && !(pool && isDemoPool(pool) && !actor)) requireRole(actor, ["admin"]);
        else if (body.vendorId) assertPoolSalon(actor, body.poolId, body.vendorId);
        assertRealPoolingForward(body.poolId);
        assertExpectedPoolVersion(body, body.poolId);
        const result = approveRevisedFee(store, body.poolId, body.vendorId || null,
          { adminId: actor?.role === "admin" && !body.vendorId ? actor.id : null, expectedPoolVersion: body.expectedPoolVersion });
        audit(store, actor, "revised_fee_approved", body.poolId, { vendorId: body.vendorId || null });
        return ok(200, poolFor(result, actor));
      }
      if (path === "/api/admin/backup-fee/propose") {
        requireRole(actor, ["admin"]);
        assertRealPoolingForward(body.poolId);
        assertExpectedPoolVersion(body, body.poolId);
        const result = proposeBackupFee(store, body.poolId, body.amount, { adminId: actor.id, expectedPoolVersion: body.expectedPoolVersion });
        audit(store, actor, "backup_fee_proposed", body.poolId, { amount: Number(body.amount) });
        return ok(200, poolFor(result, actor));
      }
      if (path === "/api/accept" || path === "/api/reject") {
        assertArtistOwnership(actor, body.artistId, body.poolId);
        if (path === "/api/accept") assertRealPoolingForward(body.poolId);
        assertExpectedPoolVersion(body, body.poolId);
        const pool = respondAssignment(store, body.poolId, body.artistId, path === "/api/accept", { expectedPoolVersion: body.expectedPoolVersion });
        audit(store, actor, path === "/api/accept" ? "artist_accepted" : "artist_rejected", body.poolId, { artistId: body.artistId, status: pool.status });
        for (const b of store.pools.get(body.poolId)?.bookings || []) { const owner = store.users.get(b.ownerUserId);
          if (owner) enqueueWhatsapp(store, { user: owner, template: "assignment_update",
            message: `Muhurat Overflow pool ${pool.date} ${pool.area}: artist ${pool.assignment?.artist?.name || "pending"}, status ${pool.status}.`, target: pool.id, env: envOf() }); }
        return ok(200, poolFor(pool, actor));
      }
      if (path === "/api/jobs/run") {
        if (normalizedHeaders["x-scheduler"] !== "muhurat" && (!normalizedHeaders["x-demo-session"] || actor)) requireRole(actor, ["admin"]);
        const now = body.now ? new Date(body.now) : new Date();
        if (Number.isNaN(now.getTime())) throw new RuleError("BAD_TIME", "now must be a valid ISO date-time");
        const jobs = runScheduledJobs(store, now);
        const backup = scheduledBackupRecord(store, serializeStore, now);
        audit(store, actor, "scheduled_jobs_run", null, { count: jobs.length });
        const result = ok(200, { jobs, backup, state: state(actor) });
        result.backupArtifact = backup.artifact; // storage layer only, not in body
        return result;
      }
      return ok(404, { error: "NOT_FOUND", message: "Route not found" });
    } catch (e) {
      if (e instanceof RuleError || (e?.code && Number.isInteger(e?.status))) {
        const r = ok(e.status || (e.code === "IDEMPOTENCY_CONFLICT" ? 409 : 422), { error: e.code, message: e.message });
        if (e.retryAfterSeconds) r.headers = { "retry-after": String(e.retryAfterSeconds) };
        return r;
      }
      throw e;
    }
  }
  async function handleAsync(method = "GET", path = "/", body = {}, headers = {}, rawBody = null) {
    const verb = String(method).toUpperCase();
    const normalizedHeaders = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [String(k).toLowerCase(), v]));
    try {
      const revealMatch=path.match(/^\/api\/admin\/vendors\/([^/]+)\/contact\/reveal$/);
      if (verb==="POST" && revealMatch) {
        const actor=authenticate(store,normalizedHeaders); const vendorId=decodeURIComponent(revealMatch[1]);
        try{requireRole(actor,["admin"])}catch(e){audit(store,actor,"contact_reveal_denied",vendorId,{reason:"forbidden"});throw e}
        if(!REVEAL_PURPOSES.includes(body.purpose)){audit(store,actor,"contact_reveal_denied",vendorId,{reason:"bad_purpose"});throw new RuleError("BAD_PURPOSE","Valid purpose required")}
        try{checkRateLimit(store,"contactReveal",actor.id,new Date(),options.rateLimits)}catch(e){audit(store,actor,"contact_reveal_denied",vendorId,{reason:"rate_limited",purpose:body.purpose});throw e}
        const vendor=store.vendors.get(vendorId);
        if(!vendor?.contactVault){audit(store,actor,"contact_reveal_denied",vendorId,{reason:"not_found"});const e=new RuleError("NO_CONTACT","Contact not available");e.status=404;throw e}
        try{const phone=await decryptContactKms(vendor.contactVault,{kms:options.kms});audit(store,actor,"contact_revealed",vendorId,{purpose:body.purpose});return ok(200,{phone,purpose:body.purpose})}
        catch{audit(store,actor,"contact_reveal_denied",vendorId,{reason:"decrypt_failed"});throw new RuleError("CONTACT_UNAVAILABLE","Contact unavailable")}
      }
      if (verb==="POST" && path==="/api/auth/register" && options.kms && body.phone && body.role !== "admin") {
        // Check both identity and IP-only rate limits before invoking paid KMS operations.
        const nowMs = (options.now ? new Date(options.now) : new Date()).getTime();
        const idKey = requestIdentity(normalizedHeaders, String(body.email || "").toLowerCase());
        const ip = requestIdentity(normalizedHeaders);
        const srcLimits = options.rateLimits || RATE_LIMITS;
        const [max, windowMs] = srcLimits.register || RATE_LIMITS.register;
        const [ipMax, ipWindowMs] = srcLimits.registerIp || [max * 3, windowMs];
        const peek = store.rateLimits?.[createHash("sha256").update(`register|${idKey}`).digest("hex")] || [];
        const ipPeek = ip !== "unknown"
          ? (store.rateLimits?.[createHash("sha256").update(`registerIp|${ip}`).digest("hex")] || [])
          : [];
        if (peek.filter((t) => t > nowMs - windowMs).length >= max ||
            ipPeek.filter((t) => t > nowMs - ipWindowMs).length >= ipMax)
          throw Object.assign(new RuleError("RATE_LIMITED", "Too many attempts. Please wait and try again."), { status: 429 });
        body={...body,contactVault:await encryptContactKms(String(body.phone).replace(/\D/g,""),{kms:options.kms,keyId:options.kmsKeyId||"alias/muhurat-contact-vault",hmacSecret:options.hmacSecret,hmacKeyId:options.hmacKeyId})};
      }
      if (verb === "POST" && path === "/api/auth/otp/request") {
        const actor = authenticate(store, normalizedHeaders);
        const now = options.now ? new Date(options.now) : new Date();
        const ip = requestIdentity(normalizedHeaders);
        const extra = String(body.email || body.phone || "").toLowerCase();
        const srcLimits = options.rateLimits || RATE_LIMITS;
        const ipLimits = srcLimits.otpRequestIp ? options.rateLimits
          : { ...srcLimits, otpRequestIp: [(srcLimits.otpRequest || RATE_LIMITS.otpRequest)[0] * 3, (srcLimits.otpRequest || RATE_LIMITS.otpRequest)[1]] };
        try {
          checkRateLimit(store, "otpRequest", requestIdentity(normalizedHeaders, extra), now, options.rateLimits);
          if (extra && ip !== "unknown") checkRateLimit(store, "otpRequestIp", ip, now, ipLimits);
        } catch (e) { audit(store, actor, "rate_limited", null, { bucket: "otpRequest" }); throw e; }
        return ok(200, await requestOtpAsync(store, body, envOf(), new Date(), options.fetch || globalThis.fetch, options.smtpSend || null));
      }
      if (verb === "POST" && path === "/api/payments/order") {
        const actor = authenticate(store, normalizedHeaders);
        assertPoolSalon(actor, body.poolId, body.vendorId);
        // Async path must not bypass the sync path's gates: 3-flag real
        // pooling forward gate + expectedPoolVersion, before any order.
        assertRealPoolingForward(body.poolId); assertExpectedPoolVersion(body, body.poolId);
        const payment = await createPaymentOrderAsync(store, actor, body, envOf(), options.fetch || globalThis.fetch);
        return ok(201, { payment, state: state(actor) });
      }
      if (verb === "POST" && path === "/api/payments/refund") {
        const actor = authenticate(store, normalizedHeaders);
        requireRole(actor, ["admin"]);
        const refund = await createRefundAsync(store, actor, body, envOf(), options.fetch || globalThis.fetch);
        return ok(201, { refund, state: state(actor) });
      }
      if (verb === "POST" && path === "/api/bookings") {
        const actor = authenticate(store, normalizedHeaders);
        assertSalonOwnership(actor, body.vendorId);
        const vendor = store.vendors.get(body.vendorId);
        const candidate = { ...body, vendor: vendor?.shopName, area: body.area || vendor?.area,
          lat: body.lat ?? vendor?.lat ?? null, lng: body.lng ?? vendor?.lng ?? null, coordArea: vendor?.area };
        delete candidate.travelMins; // never trust a guessed travel time
        const poolId = `${body.date}|${String(candidate.area||"").trim().toLowerCase()}|party-makeup`;
        const existing = store.pools.get(poolId)?.bookings || [];
        candidate.routeTravelLegs = await automaticRouteTravelLegs(store, [...existing, candidate], envOf(), options.fetch || globalThis.fetch);
        return handle(method, path, candidate, headers, rawBody);
      }
      if (verb === "POST" && path === "/api/accept") {
        const actor = authenticate(store, normalizedHeaders);
        assertArtistOwnership(actor, body.artistId, body.poolId);
        const pool = store.pools.get(body.poolId);
        if (pool?.assignment?.artist?.id === body.artistId && pool?.bookings?.length > 1) {
          const legs = await automaticRouteTravelLegs(store, pool.bookings, envOf(), options.fetch || globalThis.fetch);
          // Step 3: store the fresh legs BEFORE accept runs its route gate,
          // so confirmation is decided on the current OSRM/provisional legs,
          // not stale ones. A refused accept still keeps the fresher estimate.
          if (legs.length && pool.bookings.length)
            pool.bookings[pool.bookings.length - 1].routeTravelLegs = legs;
          return handle(method, path, body, headers, rawBody);
        }
        return handle(method, path, body, headers, rawBody);
      }
      if (verb === "POST" && path === "/api/travel/match") {
        const actor = authenticate(store, normalizedHeaders);
        assertTravelAccess(actor, body, normalizedHeaders);
        return ok(200, await travelMatchAsync(store, body, envOf(), options.fetch || globalThis.fetch));
      }
    } catch (e) {
      if (e instanceof RuleError || (e?.code && Number.isInteger(e?.status)))
        return ok(e.status || 422, { error: e.code, message: e.message });
      throw e;
    }
    return handle(method, path, body, headers, rawBody);
  }
  return {
    handle, handleAsync,
    state,
    seed,
    snapshot: () => serializeStore(store),
    restore: (snapshot) => { store = restoreStore(snapshot); ensureAuthStore(store); ensureProductionStore(store); ensureOpsStore(store); ensureRateLimitStore(store); ensureCityPricingStore(store); },
    get store() { return store; },
  };
}
const ok = (status, body) => ({ status, body });
const methodNotAllowed = (allow) => ({ status: 405, body: { error: "METHOD_NOT_ALLOWED", message: `Use ${allow.join(", ")}` }, headers: { allow: allow.join(", ") } });
