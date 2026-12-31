import test from "node:test";
import assert from "node:assert/strict";
import { createApi, DEMO_DATE } from "../src/api.js";
import { addBooking, cancelPool, createStore, respondAssignment, seedDemoVendors } from "../src/rules.js";
import { BOOKING_TRANSITIONS, canBookingTransition, paymentReconciliation } from "../src/lifecycle.js";
import { confirmManualUpiReceipt, createPaymentOrder, manualUpiConfig, markPayoutPaid,
  reviewManualUpiProof, setArtistPayoutUpi, submitManualUpiProof } from "../src/production.js";
import { serializeStore, restoreStore } from "../src/persistence.js";
import { storeToEntityItems, entityItemsToStore } from "../src/entity-store.js";
import { chooseSnapshotScope, isMutating } from "../src/lambda.js";

const auth = (t) => ({ authorization: `Bearer ${t}` });
const future = (days = 30) => new Date(Date.now() + days * 86400e3).toISOString().slice(0, 10);
function register(api, role, email, phone, extra = {}) {
  const r = api.handle("POST", "/api/auth/register",
    { role, name: "Test User", email, phone, password: "password-1234", area: "Madhapur",
      shopName: "Glow Studio", dayRate: 6000, proofLink: "https://instagram.com/glowtest",
      listingConsent: true, bootstrapSecret: "test-secret", ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
function verifiedArtist(api, admin, email, phone) {
  const artist = register(api, "artist", email, phone);
  const vid = artist.user.vendorId;
  const step = (action, body = {}) => api.handle("POST", `/api/admin/vendors/${vid}/verification`,
    { action, ...body }, auth(admin.token));
  assert.equal(step("request_identity").status, 200);
  assert.equal(step("verify_identity", { method: "video call", identityEvidenceRef: `id-${vid}` }).status, 200);
  assert.equal(step("verify_proof", { proofEvidenceRef: "https://instagram.com/glowtest" }).status, 200);
  assert.equal(api.handle("POST", `/api/vendors/${vid}/terms/accept`, { accept: true }, auth(artist.token)).status, 200);
  assert.equal(step("verify").status, 200);
  assert.equal(step("approve_listing").status, 200);
  assert.equal(api.handle("POST", "/api/profile/pricing",
    { perGuestPricePaise: 150000, travelFeePaise: 0, taxRateBps: 0 }, auth(artist.token)).status, 200);
  return { artist, vid };
}
const ON = { MUHURAT_ENV: "staging", FEATURE_CITY_BOOKING: "1", FEATURE_REAL_BOOKING: "1",
  FEATURE_REAL_POOLING: "1", ADMIN_BOOTSTRAP_SECRET: "test-secret" };

test("PR10 real pooling OFF in explicit env; ON needs idempotency key; version conflict fails", () => {
  const off = createApi({ env: { MUHURAT_ENV: "production", ADMIN_BOOTSTRAP_SECRET: "test-secret" } });
  const salonOff = register(off, "salon", "off@test.in", "9811111201");
  off.store.vendors.get(salonOff.user.vendorId).status = "approved";
  const blocked = off.handle("POST", "/api/bookings",
    { vendorId: salonOff.user.vendorId, date: future(), area: "Madhapur", category: "party-makeup",
      slot: "10:00", count: 2, pricePer: 5000, customerConsent: true, idempotencyKey: "k-off" },
    auth(salonOff.token));
  assert.equal(blocked.status, 403); assert.equal(blocked.body.error, "REAL_POOLING_OFF");
  assert.equal([...off.store.pools.values()].filter((p) => p.bookings.length).length, 0);

  const api = createApi({ env: ON });
  const salon = register(api, "salon", "pool@test.in", "9811111202");
  api.store.vendors.get(salon.user.vendorId).status = "approved";
  const base = { vendorId: salon.user.vendorId, date: future(), area: "Madhapur",
    category: "party-makeup", slot: "10:00", count: 2, pricePer: 5000, customerConsent: true };
  const noKey = api.handle("POST", "/api/bookings", base, auth(salon.token));
  assert.equal(noKey.status, 422); assert.equal(noKey.body.error, "IDEMPOTENCY_KEY_REQUIRED");
  const first = api.handle("POST", "/api/bookings", { ...base, idempotencyKey: "k1" }, auth(salon.token));
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.poolVersion, 2);
  assert.equal(first.body.pool.version, 2);
  assert.equal(first.body.pool.bookings[0].lifecycleState, "held");
  const dup = api.handle("POST", "/api/bookings", { ...base, idempotencyKey: "k1" }, auth(salon.token));
  assert.equal(dup.body.duplicate, true);
  const stale = api.handle("POST", "/api/bookings",
    { ...base, slot: "13:00", idempotencyKey: "k2", expectedPoolVersion: 1 }, auth(salon.token));
  assert.equal(stale.status, 409); assert.equal(stale.body.error, "POOL_VERSION_CONFLICT");
  const second = api.handle("POST", "/api/bookings",
    { ...base, slot: "13:00", idempotencyKey: "k2", expectedPoolVersion: 2 }, auth(salon.token));
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.equal(second.body.poolVersion, 3);
});

test("PR10 last seats: exactly one join reaches 6/6, trigger once, invariants block corrupt pool", () => {
  const store = seedDemoVendors(createStore());
  const date = future(40);
  const mk = (vendorId, slot, count, key) => addBooking(store,
    { vendorId, vendor: vendorId, date, area: "Sector 12", category: "party-makeup",
      slot, count, pricePer: 5000 }, key);
  mk("demo-salon-a", "10:00", 2, "a1");
  mk("demo-salon-b", "13:00", 2, "b1");
  const winner = mk("demo-salon-c", "16:00", 2, "c1");
  assert.equal(winner.triggered, true);
  const pool = [...store.pools.values()][0];
  assert.equal(pool.triggerCount, 1);
  assert.equal(pool.bookings.reduce((n, b) => n + b.count, 0), 6);
  assert.throws(() => mk("demo-salon-a", "10:00", 1, "late"),
    (e) => ["POOL_CLOSED", "OVER_THRESHOLD", "SLOT_FULL"].includes(e.code));
  assert.equal(pool.bookings.reduce((n, b) => n + b.count, 0), 6);
  assert.equal(pool.triggerCount, 1);
  // Corrupt over-capacity stored pool fails closed before any new join.
  const corrupt = seedDemoVendors(createStore());
  corrupt.pools.set(`${date}|sector 12|party-makeup`, { id: `${date}|sector 12|party-makeup`, date, area: "Sector 12", category: "party-makeup",
    status: "open", triggerCount: 0, version: 1, assignment: null, commitments: [], ledger: [], notices: [],
    bookings: [{ vendorId: "demo-salon-a", vendor: "A", slot: "10:00", count: 7, demo: true }] });
  assert.throws(() => addBooking(corrupt,
    { vendorId: "demo-salon-b", vendor: "B", date, area: "Sector 12", category: "party-makeup",
      slot: "13:00", count: 1, pricePer: 5000 }, "x1"),
    (e) => e.code === "POOL_INVARIANT_VIOLATION");
});

test("PR11 booking lifecycle transitions table + pool held/confirmed/cancelled stamps", () => {
  assert.equal(canBookingTransition("held", "confirmed"), true);
  assert.equal(canBookingTransition("confirmed", "completed"), true);
  assert.equal(canBookingTransition("completed", "cancelled"), false);
  assert.equal(canBookingTransition("cancelled", "held"), false);
  assert.equal(canBookingTransition("cancelled", "held", { allowRecovery: true }), true);
  assert.deepEqual(Object.keys(BOOKING_TRANSITIONS).sort(),
    ["cancelled", "completed", "confirmed", "disputed", "held", "no_show"]);
  const api = createApi();
  const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
  addBooking(api.store, { vendorId: "demo-salon-c", vendor: "Salon C (demo)", date: DEMO_DATE,
    area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 }, "lc-c");
  const pool = api.store.pools.get(poolId);
  assert.ok(pool.bookings.every((b) => b.lifecycleState === "held"));
  respondAssignment(api.store, poolId, "priya", true);
  // Demo fee approval may still be pending; lifecycle only confirms on
  // full confirmation, never on invite alone.
  if (pool.status === "confirmed")
    assert.ok(pool.bookings.every((b) => b.lifecycleState === "confirmed"));
  const versionBefore = pool.version;
  cancelPool(api.store, poolId, { reason: "test_cancel", actor: { id: "admin-lc", role: "admin" } });
  assert.ok(pool.bookings.every((b) => b.lifecycleState === "cancelled"));
  assert.ok(pool.version > versionBefore);
});

test("PR11 quote booking cancel/no-show/dispute/resolve, role+reason+version, completion blocked", () => {
  const api = createApi({ env: ON });
  const admin = register(api, "admin", "admin11@test.in", "9811111211");
  const { vid } = verifiedArtist(api, admin, "artist11@test.in", "9811111212");
  const salon = register(api, "salon", "salon11@test.in", "9811111213");
  const stranger = register(api, "salon", "stranger11@test.in", "9811111214");
  const mkAccepted = () => {
    const q = api.handle("POST", "/api/quotes",
      { artistVendorId: vid, guests: 2, date: future(10), city: "Hyderabad" }, auth(salon.token));
    assert.equal(q.status, 201, JSON.stringify(q.body));
    assert.equal(q.body.quote.bookingLifecycle.state, "held");
    const a = api.handle("POST", "/api/quotes/accept", { quoteId: q.body.quote.id }, auth(salon.token));
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.quote.bookingLifecycle.state, "confirmed");
    return q.body.quote.id;
  };
  const q1 = mkAccepted();
  const noReason = api.handle("POST", "/api/bookings/lifecycle",
    { quoteId: q1, action: "dispute" }, auth(salon.token));
  assert.equal(noReason.status, 422); assert.equal(noReason.body.error, "BOOKING_REASON_REQUIRED");
  const strangerTry = api.handle("POST", "/api/bookings/lifecycle",
    { quoteId: q1, action: "cancel", reason: "x" }, auth(stranger.token));
  assert.equal(strangerTry.status, 403);
  const disputed = api.handle("POST", "/api/bookings/lifecycle",
    { quoteId: q1, action: "dispute", reason: "artist late", expectedVersion: 2,
      idempotencyKey: "disp-1" }, auth(salon.token));
  assert.equal(disputed.status, 200, JSON.stringify(disputed.body));
  assert.equal(disputed.body.lifecycle.state, "disputed");
  const dupDispute = api.handle("POST", "/api/bookings/lifecycle",
    { quoteId: q1, action: "dispute", reason: "artist late", idempotencyKey: "disp-1" }, auth(salon.token));
  assert.equal(dupDispute.body.duplicate, true);
  const confirmBlocked = api.handle("POST", "/api/bookings/completion-confirmation",
    { quoteId: q1, serviceCompleted: true,
      receiptArtefact: { fileName: "r.txt", contentType: "text/plain",
        dataBase64: Buffer.from("receipt").toString("base64") } }, auth(salon.token));
  assert.equal(confirmBlocked.status, 422);
  const salonResolve = api.handle("POST", "/api/bookings/lifecycle",
    { quoteId: q1, action: "resolve_dispute", reason: "ok" }, auth(salon.token));
  assert.equal(salonResolve.status, 403);
  const resolved = api.handle("POST", "/api/bookings/lifecycle",
    { quoteId: q1, action: "resolve_dispute", reason: "admin resolved" }, auth(admin.token));
  assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
  assert.equal(resolved.body.lifecycle.state, "confirmed");
  const staleCancel = api.handle("POST", "/api/bookings/lifecycle",
    { quoteId: q1, action: "cancel", reason: "changed", expectedVersion: 2 }, auth(salon.token));
  assert.equal(staleCancel.status, 409); assert.equal(staleCancel.body.error, "BOOKING_VERSION_CONFLICT");
  const cancelled = api.handle("POST", "/api/bookings/lifecycle",
    { quoteId: q1, action: "cancel", reason: "customer cancelled",
      expectedVersion: resolved.body.lifecycle.version }, auth(salon.token));
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.quote.status, "cancelled");
  const q2 = mkAccepted();
  const noShow = api.handle("POST", "/api/bookings/lifecycle",
    { quoteId: q2, action: "no_show", reason: "customer did not arrive" }, auth(salon.token));
  assert.equal(noShow.status, 200, JSON.stringify(noShow.body));
  assert.equal(noShow.body.lifecycle.state, "no_show");
});

function artistDirectFixture() {
  const store = createStore();
  store.vendors.set("salon-1", { id: "salon-1", type: "salon", shopName: "Salon One",
    area: "Madhapur", status: "approved", demo: false, ownerUserId: "salon-user" });
  store.vendors.set("artist-1", { id: "artist-1", type: "artist", shopName: "Artist One",
    area: "Madhapur", status: "approved", demo: false, ownerUserId: "artist-user", dayRate: 4500 });
  const pool = { id: "pool-1", date: future(20), area: "Madhapur", category: "party-makeup",
    status: "confirmed", version: 5, triggerCount: 1, commitments: [], ledger: [], notices: [],
    bookings: [{ vendorId: "salon-1", vendor: "Salon One", slot: "10:00", count: 6, demo: false,
      lifecycleState: "confirmed", lifecycleVersion: 2, lifecycleHistory: [] }],
    assignment: { status: "accepted", phase: "CONFIRMED",
      artist: { id: "artist-user", vendorId: "artist-1", name: "Artist One", guaranteeFee: 4500 },
      guaranteeFee: 4500, split: [{ vendorId: "salon-1", vendor: "Salon One", slot: "10:00",
        count: 6, revenue: 30000, feeShare: 4500, keeps: 25500 }], payments: [] } };
  store.pools.set(pool.id, pool);
  return { store, pool };
}
const salonActor = { id: "salon-user", role: "salon" };
const artistActor = { id: "artist-user", role: "artist" };
const adminActor = { id: "admin-1", role: "admin" };
const explicitOn = { MUHURAT_ENV: "production", FEATURE_MANUAL_UPI: "1",
  MANUAL_UPI_ID: "platform-should-not-be-used@upi" };

test("PR12 manual UPI OFF explicit; artist-direct payee only; artist confirms; no platform payout", () => {
  const { store, pool } = artistDirectFixture();
  assert.equal(manualUpiConfig({ MUHURAT_ENV: "production", MANUAL_UPI_ID: "x@upi" }).configured, false);
  assert.equal(manualUpiConfig(explicitOn).upiId, null);
  assert.throws(() => submitManualUpiProof(store, salonActor,
    { poolId: pool.id, vendorId: "salon-1", amount: 4500, amountPaise: 4500 * 100, utr: "UTR123456789" },
    { MUHURAT_ENV: "production", MANUAL_UPI_ID: "platform@upi" }),
    (e) => e.code === "MANUAL_UPI_DISABLED");
  // Artist has not set payout UPI: fail closed, never fall back to platform.
  assert.throws(() => submitManualUpiProof(store, salonActor,
    { poolId: pool.id, vendorId: "salon-1", amount: 4500, amountPaise: 4500 * 100, utr: "UTR123456789" }, explicitOn),
    (e) => e.code === "ARTIST_PAYOUT_UPI_MISSING");
  assert.throws(() => setArtistPayoutUpi(store.vendors.get("artist-1"),
    { upiId: "artistone@okbank" }), (e) => e.code === "PAYOUT_UPI_CONSENT_REQUIRED");
  setArtistPayoutUpi(store.vendors.get("artist-1"),
    { upiId: "artistone@okbank", payeeName: "Artist One", consent: true });
  const payment = submitManualUpiProof(store, salonActor,
    { poolId: pool.id, vendorId: "salon-1", amount: 4500, amountPaise: 4500 * 100, utr: "UTR123456789",
      idempotencyKey: "pay-1" }, explicitOn);
  assert.equal(payment.payeeUpiId, "artistone@okbank");
  assert.equal(payment.recipientType, "artist_direct");
  assert.equal(payment.platformHeld, false);
  assert.equal(payment.expectedAmountPaise, 450000);
  const dup = submitManualUpiProof(store, salonActor,
    { poolId: pool.id, vendorId: "salon-1", amount: 4500, amountPaise: 4500 * 100, utr: "UTR123456789",
      idempotencyKey: "pay-1" }, explicitOn);
  assert.equal(dup.id, payment.id);
  assert.throws(() => submitManualUpiProof(store, salonActor,
    { poolId: pool.id, vendorId: "salon-1", amount: 4500, amountPaise: 4500 * 100, utr: "UTR999999999",
      idempotencyKey: "pay-1" }, explicitOn), (e) => e.code === "IDEMPOTENCY_CONFLICT");
  // Admin cannot verify money Muhurat never held.
  assert.throws(() => reviewManualUpiProof(store, adminActor,
    { paymentId: payment.id, decision: "verify" }), (e) => e.code === "ARTIST_RECEIPT_REQUIRED");
  assert.throws(() => confirmManualUpiReceipt(store, salonActor,
    { paymentId: payment.id, utr: "UTR123456789", amountPaise: 450000 }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => confirmManualUpiReceipt(store, artistActor,
    { paymentId: payment.id, utr: "WRONGUTR1234", amountPaise: 450000 }),
    (e) => e.code === "UTR_MISMATCH");
  assert.throws(() => confirmManualUpiReceipt(store, artistActor,
    { paymentId: payment.id, utr: "UTR123456789", amountPaise: 449900 }),
    (e) => e.code === "AMOUNT_MISMATCH");
  const confirmed = confirmManualUpiReceipt(store, artistActor,
    { paymentId: payment.id, utr: "UTR123456789", amountPaise: 450000 });
  assert.equal(confirmed.status, "paid_manual_upi");
  assert.ok(confirmed.artistConfirmedAt);
  assert.equal(store.payouts.filter((x) => x.paymentId === payment.id).length, 0);
  // Even a manually-created linked payout cannot be marked paid.
  store.payouts.push({ id: "payout-x", paymentId: payment.id, poolId: pool.id,
    artistId: "artist-user", amount: 4500, amountPaise: 4500 * 100, status: "payout_pending" });
  assert.throws(() => markPayoutPaid(store, adminActor,
    { payoutId: "payout-x", payoutReference: "REF123" }),
    (e) => e.code === "ARTIST_DIRECT_NO_PAYOUT");
});

test("PR12 reconciliation: expected vs received, outstanding, unmatched, mismatch, duplicate UTR", () => {
  const { pool } = artistDirectFixture();
  const payments = [
    { id: "p1", provider: "manual_upi", poolId: pool.id, vendorId: "salon-1", amount: 4500, amountPaise: 4500 * 100,
      status: "paid_manual_upi", recipientType: "artist_direct", utr: "UTR111111111" },
    { id: "p2", provider: "manual_upi", poolId: "unknown-pool", vendorId: "salon-9", amount: 100, amountPaise: 100 * 100,
      status: "manual_upi_pending_verification", recipientType: "platform_pilot", utr: "UTR111111111" },
    { id: "p3", provider: "manual_upi", poolId: pool.id, vendorId: "salon-1", amount: 4000, amountPaise: 4000 * 100,
      status: "manual_upi_pending_verification", recipientType: "artist_direct", utr: "UTR222222222" },
  ];
  const r = paymentReconciliation({ payments, refunds: [], payouts: [], pools: [pool] });
  assert.equal(r.expectedSharesPaise, 450000);
  assert.equal(r.verifiedArtistDirectPaise, 450000);
  assert.equal(r.verifiedPlatformHeldPaise, 0);
  assert.equal(r.outstandingShares.length, 0);
  assert.equal(r.unmatchedPayments.length, 1);
  assert.equal(r.amountMismatches.length, 1);
  assert.equal(r.duplicateUtrGroups.length, 1);
  assert.ok(r.needsAttention.length >= 3);
  const empty = paymentReconciliation({ payments: [], refunds: [], payouts: [], pools: [pool] });
  assert.equal(empty.outstandingShares.length, 1);
  assert.equal(empty.outstandingPaise, 450000);
});

test("PR10-12 persistence + entity round-trip; lambda mutating/scope; payout UPI not public", () => {
  const { store, pool } = artistDirectFixture();
  setArtistPayoutUpi(store.vendors.get("artist-1"),
    { upiId: "artistone@okbank", payeeName: "Artist One", consent: true });
  const payment = submitManualUpiProof(store, salonActor,
    { poolId: pool.id, vendorId: "salon-1", amount: 4500, amountPaise: 4500 * 100, utr: "UTR123456789",
      idempotencyKey: "pay-rt" }, explicitOn);
  const restored = restoreStore(serializeStore(store));
  assert.equal(restored.pools.get(pool.id).version, 6); // payment submit bumps pool version
  assert.equal(restored.pools.get(pool.id).bookings[0].lifecycleState, "confirmed");
  assert.equal(restored.vendors.get("artist-1").payoutUpiId, "artistone@okbank");
  assert.equal(restored.payments.find((x) => x.id === payment.id).recipientType, "artist_direct");
  const entityRestored = entityItemsToStore(storeToEntityItems(store).items);
  assert.equal(entityRestored.pools.get(pool.id).version, 6);
  assert.equal(entityRestored.vendors.get("artist-1").payoutUpiId, "artistone@okbank");
  assert.equal(entityRestored.payments.find((x) => x.id === payment.id).expectedAmountPaise, 450000);
  for (const path of ["/api/bookings/lifecycle", "/api/profile/payout-upi",
      "/api/payments/manual-upi/artist-confirm"]) {
    assert.equal(isMutating("POST", path), true, path);
    assert.equal(chooseSnapshotScope("POST", path, { "x-demo-session":
      "123e4567-e89b-12d3-a456-426614174000" }, {}), "production", path);
  }
  const api = createApi({ env: ON });
  const admin = register(api, "admin", "admin12@test.in", "9811111221");
  const { artist, vid } = verifiedArtist(api, admin, "artist12@test.in", "9811111222");
  const set = api.handle("POST", "/api/profile/payout-upi",
    { upiId: "artistone@okbank", payeeName: "Artist One", consent: true }, auth(artist.token));
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const anonState = api.handle("GET", "/api/state").body;
  assert.ok(!JSON.stringify(anonState).includes("artistone@okbank"));
  assert.equal(api.store.vendors.get(vid).payoutUpiId, "artistone@okbank");
});

test("PR12 exact amountPaise required on submit and artist-confirm", () => {
  const { store, pool } = artistDirectFixture();
  setArtistPayoutUpi(store.vendors.get("artist-1"),
    { upiId: "artistone@okbank", payeeName: "Artist One", consent: true });
  for (const bad of [undefined, null, "450000", 450000.5, 449999]) {
    assert.throws(() => submitManualUpiProof(store, salonActor,
      { poolId: pool.id, vendorId: "salon-1", amount: 4500, amountPaise: bad,
        utr: "UTR123456789" }, explicitOn),
      (e) => ["AMOUNT_PAISE_REQUIRED", "AMOUNT_MISMATCH"].includes(e.code), String(bad));
  }
  assert.equal(store.payments.length, 0);
  const payment = submitManualUpiProof(store, salonActor,
    { poolId: pool.id, vendorId: "salon-1", amountPaise: 450000,
      utr: "UTR123456789" }, explicitOn);
  for (const bad of [undefined, null, "450000", 450000.5]) {
    assert.throws(() => confirmManualUpiReceipt(store, artistActor,
      { paymentId: payment.id, utr: "UTR123456789", amountPaise: bad }),
      (e) => e.code === "AMOUNT_PAISE_REQUIRED", String(bad));
  }
  assert.throws(() => confirmManualUpiReceipt(store, artistActor,
    { paymentId: payment.id, utr: "UTR123456789", amount: 4500 }),
    (e) => e.code === "AMOUNT_PAISE_REQUIRED");
  assert.equal(payment.status, "manual_upi_pending_verification");
});

test("PR10 3-flag gate blocks forward pool ops OFF/partial, exits stay open", () => {
  const api = createApi({ env: ON });
  const admin = register(api, "admin", "gate-admin@test.in", "9811111231");
  const salon = register(api, "salon", "gate-salon@test.in", "9811111232");
  const artist = register(api, "artist", "gate-artist@test.in", "9811111233");
  const salonVid = salon.user.vendorId, artistVid = artist.user.vendorId;
  api.store.vendors.get(salonVid).status = "approved";
  Object.assign(api.store.vendors.get(artistVid), { status: "approved",
    payoutUpiId: "gateartist@okbank", payoutPayeeName: "Gate Artist",
    payoutUpiConsentAt: new Date().toISOString() });
  const poolId = "gate-pool";
  api.store.pools.set(poolId, { id: poolId, date: future(20), area: "Madhapur",
    category: "party-makeup", status: "assigned", version: 7, triggerCount: 1,
    commitments: [], ledger: [], notices: [],
    bookings: [{ vendorId: salonVid, vendor: "Glow Studio", ownerUserId: salon.user.id,
      slot: "10:00", count: 6, demo: false, pricePer: 5000, lifecycleState: "held",
      lifecycleVersion: 1, lifecycleHistory: [] }],
    assignment: { status: "awaiting_accept", phase: "INVITED",
      artist: { id: artist.user.id, vendorId: artistVid, name: "Gate Artist", guaranteeFee: 4500 },
      guaranteeFee: 4500, feeApprovalRequired: true,
      feeApproval: { required: true, approved: false, approvedBy: [], adminApprovalRequired: true },
      rejectedBy: [],
      split: [{ vendorId: salonVid, vendor: "Glow Studio", slot: "10:00", count: 6,
        revenue: 30000, feeShare: 4500, keeps: 25500 }],
      payments: [{ vendorId: salonVid, vendor: "Glow Studio", amount: 4500,
        status: "PENDING_SIMULATION", simulation: true }], route: [] } });
  const forward = [
    ["/api/commit-share", { poolId, vendorId: salonVid, customerConsent: true }, salon.token],
    ["/api/accept", { poolId, artistId: artist.user.id }, artist.token],
    ["/api/approve-fee", { poolId, vendorId: salonVid }, salon.token],
    ["/api/admin/backup-fee/propose", { poolId, amount: 4800 }, admin.token],
    ["/api/pay-simulation", { poolId, vendorId: salonVid }, salon.token],
    ["/api/payments/manual-upi/submit", { poolId, vendorId: salonVid,
      amountPaise: 450000, utr: "GATEUTR12345" }, salon.token],
    ["/api/payments/order", { poolId, vendorId: salonVid }, salon.token],
  ];
  for (const env of [
    { MUHURAT_ENV: "production", FEATURE_MANUAL_UPI: "1", ADMIN_BOOTSTRAP_SECRET: "test-secret" },
    { MUHURAT_ENV: "staging", FEATURE_REAL_BOOKING: "1", FEATURE_CITY_BOOKING: "1",
      FEATURE_MANUAL_UPI: "1", ADMIN_BOOTSTRAP_SECRET: "test-secret" },
    { MUHURAT_ENV: "staging", FEATURE_REAL_BOOKING: "1", FEATURE_REAL_POOLING: "1",
      FEATURE_MANUAL_UPI: "1", ADMIN_BOOTSTRAP_SECRET: "test-secret" },
    { MUHURAT_ENV: "staging", FEATURE_CITY_BOOKING: "1", FEATURE_REAL_POOLING: "1",
      FEATURE_MANUAL_UPI: "1", ADMIN_BOOTSTRAP_SECRET: "test-secret" },
  ]) {
    const off = createApi({ env, store: api.store });
    for (const [path, body, token] of forward) {
      const r = off.handle("POST", path, body, auth(token));
      assert.equal(r.status, 403, `${path} ${JSON.stringify(r.body)}`);
      assert.equal(r.body.error, "REAL_POOLING_OFF", path);
    }
    assert.equal(api.store.pools.get(poolId).version, 7, "forward ops must not mutate");
  }
  // Safety exit still works while OFF: artist reject is not gated.
  const off = createApi({ env: { MUHURAT_ENV: "production",
    ADMIN_BOOTSTRAP_SECRET: "test-secret" }, store: api.store });
  const rejected = off.handle("POST", "/api/reject",
    { poolId, artistId: artist.user.id }, auth(artist.token));
  assert.notEqual(rejected.body.error, "REAL_POOLING_OFF", JSON.stringify(rejected.body));
});

test("PR10 pool version bumps on notice/simulation/reminder/unfilled mutations", async () => {
  const { addPoolNotice, markPoolUnfilled, payShareSimulation, runScheduledJobs } =
    await import("../src/rules.js");
  const { store, pool } = artistDirectFixture();
  pool.assignment.payments = [{ vendorId: "salon-1", vendor: "Salon One",
    amount: 4500, status: "PENDING_SIMULATION", simulation: true }];
  let v = pool.version;
  addPoolNotice(store, pool, "test_notice", "hello");
  assert.ok(pool.version > v); v = pool.version;
  addPoolNotice(store, pool, "test_notice", "hello");
  assert.equal(pool.version, v, "duplicate notice is not a mutation");
  payShareSimulation(store, pool.id, "salon-1");
  assert.ok(pool.version > v); v = pool.version;
  pool.date = new Date(Date.now() + 12 * 3600e3).toISOString().slice(0, 10);
  runScheduledJobs(store, new Date());
  assert.ok(pool.reminderSentAt);
  assert.ok(pool.version > v); v = pool.version;
  markPoolUnfilled(store, pool, "test_unfilled");
  assert.ok(pool.version > v);
});

test("PR10 expectedPoolVersion honoured on ALL pool mutations, stale = 409 no mutation", () => {
  const api = createApi({ env: { ...ON, FEATURE_MANUAL_UPI: "1" } });
  const admin = register(api, "admin", "ver-admin@test.in", "9811111241");
  const salon = register(api, "salon", "ver-salon@test.in", "9811111242");
  const artist = register(api, "artist", "ver-artist@test.in", "9811111243");
  const salonVid = salon.user.vendorId, artistVid = artist.user.vendorId;
  api.store.vendors.get(salonVid).status = "approved";
  Object.assign(api.store.vendors.get(artistVid), { status: "approved",
    payoutUpiId: "verartist@okbank", payoutPayeeName: "Ver Artist",
    payoutUpiConsentAt: new Date().toISOString() });
  const poolId = "version-pool";
  api.store.pools.set(poolId, { id: poolId, date: future(20), area: "Madhapur",
    category: "party-makeup", status: "assigned", version: 7, triggerCount: 1,
    commitments: [], ledger: [], notices: [],
    bookings: [{ vendorId: salonVid, vendor: "Glow Studio", ownerUserId: salon.user.id,
      slot: "10:00", count: 6, demo: false, pricePer: 5000 }],
    assignment: { status: "awaiting_accept", phase: "INVITED",
      artist: { id: artist.user.id, vendorId: artistVid, name: "Ver Artist", guaranteeFee: 4500 },
      guaranteeFee: 4500, feeApprovalRequired: true,
      feeApproval: { required: true, approved: false, approvedBy: [], adminApprovalRequired: true },
      rejectedBy: [], split: [{ vendorId: salonVid, vendor: "Glow Studio", slot: "10:00",
        count: 6, revenue: 30000, feeShare: 4500, keeps: 25500 }],
      payments: [{ vendorId: salonVid, vendor: "Glow Studio", amount: 4500,
        status: "PENDING_SIMULATION", simulation: true }], route: [] } });
  api.store.payments.push({ id: "pay-ver", poolId, vendorId: salonVid, provider: "manual_upi",
    amount: 4500, amountPaise: 450000, status: "manual_upi_pending_verification",
    recipientType: "artist_direct", artistVendorId: artistVid, artistId: artist.user.id,
    utr: "VERUTR123456", expectedAmountPaise: 450000,
    verificationDeadlineAt: new Date(Date.now() + 86400e3).toISOString() });
  api.store.payouts.push({ id: "payout-ver", poolId, paymentId: "pay-other",
    artistId: artist.user.id, amount: 4500, status: "pending_manual_payout" });
  api.store.refunds.push({ id: "refund-ver", poolId, paymentId: "pay-ver",
    amount: 4500, status: "refund_pending", source: "manual_upi" });
  const stale = 6; // pool version is 7
  const mutations = [
    ["/api/commit-share", { poolId, vendorId: salonVid, customerConsent: true }, salon.token],
    ["/api/bookings/cancel", { poolId, vendorId: salonVid }, salon.token],
    ["/api/pools/cancel", { poolId, reason: "x" }, admin.token],
    ["/api/pools/recover", { poolId }, admin.token],
    ["/api/assignments/artist-cancel", { poolId, artistId: artist.user.id }, artist.token],
    ["/api/accept", { poolId, artistId: artist.user.id }, artist.token],
    ["/api/reject", { poolId, artistId: artist.user.id }, artist.token],
    ["/api/approve-fee", { poolId, vendorId: salonVid }, salon.token],
    ["/api/admin/backup-fee/propose", { poolId, amount: 4800 }, admin.token],
    ["/api/pay-simulation", { poolId, vendorId: salonVid }, salon.token],
    ["/api/payments/order", { poolId, vendorId: salonVid }, salon.token],
    ["/api/payments/manual-upi/submit", { poolId, vendorId: salonVid, amountPaise: 450000, utr: "VERUTR999999" }, salon.token],
    ["/api/payments/manual-upi/artist-confirm", { paymentId: "pay-ver", utr: "VERUTR123456", amountPaise: 450000 }, artist.token],
    ["/api/payments/manual-upi/review", { paymentId: "pay-ver", decision: "reject" }, admin.token],
    ["/api/payments/checkout-verify", { paymentId: "pay-ver" }, admin.token],
    ["/api/payments/refund", { paymentId: "pay-ver" }, admin.token],
    ["/api/payouts/mark-paid", { payoutId: "payout-ver", utr: "VERPAY123456" }, admin.token],
    ["/api/refunds/mark-refunded", { refundId: "refund-ver", utr: "VERREF123456", originalPayerConfirmed: true }, admin.token],
  ];
  for (const [path, body, token] of mutations) {
    const r = api.handle("POST", path, { ...body, expectedPoolVersion: stale }, auth(token));
    assert.equal(r.status, 409, `${path} ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, "POOL_VERSION_CONFLICT", path);
    assert.equal(api.store.pools.get(poolId).version, 7, `${path} must not mutate`);
  }
  for (const bad of ["7", 7.5, true]) {
    const r = api.handle("POST", "/api/commit-share",
      { poolId, vendorId: salonVid, customerConsent: true, expectedPoolVersion: bad }, auth(salon.token));
    assert.equal(r.body.error, "BAD_POOL_VERSION", String(bad));
  }
  // Correct version passes the version gate (domain may still refuse for
  // other reasons, but never POOL_VERSION_CONFLICT).
  const okVersion = api.handle("POST", "/api/approve-fee",
    { poolId, vendorId: salonVid, expectedPoolVersion: 7 }, auth(salon.token));
  assert.notEqual(okVersion.body.error, "POOL_VERSION_CONFLICT", JSON.stringify(okVersion.body));
  // Legacy booking row without a stamp got an explicit lifecycleState.
  assert.equal(api.store.pools.get(poolId).bookings[0].lifecycleState, "held");
});

test("PR10 3-flag gate direct: every partial/non-1 combo OFF, all-1 ON", () => {
  const flags = ["FEATURE_REAL_BOOKING", "FEATURE_CITY_BOOKING", "FEATURE_REAL_POOLING"];
  for (let mask = 0; mask < 8; mask++) {
    const env = { MUHURAT_ENV: "staging", ADMIN_BOOTSTRAP_SECRET: "test-secret" };
    flags.forEach((f, i) => { if (mask & (1 << i)) env[f] = "1"; });
    const api = createApi({ env });
    const salon = register(api, "salon", `flag${mask}@test.in`, `981111125${mask}`);
    api.store.vendors.get(salon.user.vendorId).status = "approved";
    const r = api.handle("POST", "/api/bookings",
      { vendorId: salon.user.vendorId, date: future(), area: "Madhapur",
        category: "party-makeup", slot: "10:00", count: 2, pricePer: 5000,
        customerConsent: true, idempotencyKey: `flag-${mask}` }, auth(salon.token));
    if (mask === 7) assert.equal(r.status, 201, JSON.stringify(r.body));
    else { assert.equal(r.status, 403, `mask ${mask}`); assert.equal(r.body.error, "REAL_POOLING_OFF"); }
  }
  for (const value of ["true", "0", "yes", " 1", ""]) {
    const api = createApi({ env: { MUHURAT_ENV: "production", ADMIN_BOOTSTRAP_SECRET: "test-secret",
      FEATURE_REAL_BOOKING: "1", FEATURE_CITY_BOOKING: "1", FEATURE_REAL_POOLING: value } });
    const salon = register(api, "salon", `flagv${value.length}${value.charCodeAt(0) || 0}@test.in`,
      `981111126${value.length}`);
    api.store.vendors.get(salon.user.vendorId).status = "approved";
    const r = api.handle("POST", "/api/bookings",
      { vendorId: salon.user.vendorId, date: future(), area: "Madhapur",
        category: "party-makeup", slot: "10:00", count: 2, pricePer: 5000,
        customerConsent: true, idempotencyKey: "flag-value" }, auth(salon.token));
    assert.equal(r.body.error, "REAL_POOLING_OFF", JSON.stringify(value));
  }
});

test("PR11 lifecycle state sync: expired quote cancelled, stale duplicate conflicts, payment state mirrors status", () => {
  const api = createApi({ env: ON });
  const admin = register(api, "admin", "lc2-admin@test.in", "9811111271");
  const { vid } = verifiedArtist(api, admin, "lc2-artist@test.in", "9811111272");
  const salon = register(api, "salon", "lc2-salon@test.in", "9811111273");
  const q = api.handle("POST", "/api/quotes",
    { artistVendorId: vid, guests: 2, date: future(10), city: "Hyderabad" }, auth(salon.token));
  const quote = api.store.quotes.find((x) => x.id === q.body.quote.id);
  quote.expiresAt = new Date(Date.now() - 1000).toISOString();
  const expired = api.handle("POST", "/api/quotes/accept", { quoteId: quote.id }, auth(salon.token));
  assert.equal(expired.body.error, "QUOTE_EXPIRED");
  assert.equal(quote.bookingLifecycle.state, "cancelled");
  assert.equal(quote.bookingLifecycle.history.at(-1).reason, "quote_expired");
  // Payment lifecycleState mirrors status on order creation (provider OFF).
  const { store, pool } = artistDirectFixture();
  const order = createPaymentOrder(store, salonActor,
    { poolId: pool.id, vendorId: "salon-1", expectedPoolVersion: pool.version }, {});
  assert.equal(order.status, "provider_disabled");
  assert.equal(order.lifecycleState, "awaiting_proof");
  assert.equal(pool.version, 6);
  assert.throws(() => createPaymentOrder(store, salonActor,
    { poolId: pool.id, vendorId: "salon-1", expectedPoolVersion: 5 }, {}),
    (e) => e.code === "POOL_VERSION_CONFLICT");
  assert.equal(pool.bookings[0].lifecycleState, "confirmed");
});

test("PR10 async payment order: 3-flag + expectedPoolVersion gate direct (handleAsync)", async () => {
  // The Lambda/async route must enforce the same gates as the sync route:
  // partial 3-flag combos refuse before any order, stale version 409s,
  // all-flags-ON + correct version creates the (provider-OFF) order.
  const setup = (env) => {
    const api = createApi({ env });
    const salon = register(api, "salon", `async-${Math.random()}@test.in`, "9811111281");
    const salonVid = salon.user.vendorId;
    api.store.vendors.get(salonVid).status = "approved";
    const poolId = "async-order-pool";
    api.store.pools.set(poolId, { id: poolId, date: future(20), area: "Madhapur",
      category: "party-makeup", status: "confirmed", version: 7, triggerCount: 1,
      commitments: [], ledger: [], notices: [],
      bookings: [{ vendorId: salonVid, vendor: "Glow Studio", ownerUserId: salon.user.id,
        slot: "10:00", count: 6, demo: false, pricePer: 5000, lifecycleState: "confirmed",
        lifecycleVersion: 2, lifecycleHistory: [] }],
      assignment: { status: "accepted", phase: "CONFIRMED",
        artist: { id: "artist-async", vendorId: "vendor-async", name: "Async Artist", guaranteeFee: 4500 },
        guaranteeFee: 4500, rejectedBy: [],
        split: [{ vendorId: salonVid, vendor: "Glow Studio", slot: "10:00", count: 6,
          revenue: 30000, feeShare: 4500, keeps: 25500 }],
        payments: [], route: [] } });
    return { api, salon, salonVid, poolId };
  };
  const flags = ["FEATURE_REAL_BOOKING", "FEATURE_CITY_BOOKING", "FEATURE_REAL_POOLING"];
  for (let mask = 0; mask < 7; mask++) {
    const env = { MUHURAT_ENV: "staging", ADMIN_BOOTSTRAP_SECRET: "test-secret" };
    flags.forEach((f, i) => { if (mask & (1 << i)) env[f] = "1"; });
    const { api, salon, salonVid, poolId } = setup(env);
    const r = await api.handleAsync("POST", "/api/payments/order",
      { poolId, vendorId: salonVid, expectedPoolVersion: 7 }, auth(salon.token));
    assert.equal(r.status, 403, `mask ${mask} ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, "REAL_POOLING_OFF", `mask ${mask}`);
    assert.equal(api.store.payments.length, 0, `mask ${mask} must not create order`);
    assert.equal(api.store.pools.get(poolId).version, 7);
  }
  const { api, salon, salonVid, poolId } = setup(ON);
  const stale = await api.handleAsync("POST", "/api/payments/order",
    { poolId, vendorId: salonVid, expectedPoolVersion: 6 }, auth(salon.token));
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.equal(stale.body.error, "POOL_VERSION_CONFLICT");
  assert.equal(api.store.payments.length, 0, "stale version must not create order");
  const bad = await api.handleAsync("POST", "/api/payments/order",
    { poolId, vendorId: salonVid, expectedPoolVersion: "7" }, auth(salon.token));
  assert.equal(bad.body.error, "BAD_POOL_VERSION");
  assert.equal(api.store.payments.length, 0);
  const okOrder = await api.handleAsync("POST", "/api/payments/order",
    { poolId, vendorId: salonVid, expectedPoolVersion: 7 }, auth(salon.token));
  assert.equal(okOrder.status, 201, JSON.stringify(okOrder.body));
  assert.equal(okOrder.body.payment.status, "provider_disabled");
  assert.equal(api.store.payments.length, 1);
});
