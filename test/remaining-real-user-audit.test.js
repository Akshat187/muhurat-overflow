import test from "node:test";
import { DEMO_DATE } from "../src/api.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApi } from "../src/api.js";
import { createStore, seedDemoVendors, addBooking, commitShare, joinVendor,
  reviewVendor, respondAssignment, runScheduledJobs, consentSlipText } from "../src/rules.js";
import { manualUpiReference, manualUpiPaymentLink, providerStatus,
  submitManualUpiProof } from "../src/production.js";
import { storeToEntityItems, entityItemsToStore } from "../src/entity-store.js";
import { createDemoApi } from "../public/demo-engine.js";
import { STRINGS } from "../public/i18n.js";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const appJs = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const cutoff = new Date(new Date(DEMO_DATE+"T00:00:00Z").getTime()-48*3600e3);
const base = { date: DEMO_DATE, area: "Sector 12", category: "party-makeup",
  count: 2, pricePer: 5000, _today: "2026-12-20" };
const seeded = () => { const s = createStore(); seedDemoVendors(s); return s; };
const auth = (r) => ({ authorization: `Bearer ${r.body.token}` });
function register(api, role, n, dayRate = 6000) {
  const r = api.handle("POST", "/api/auth/register", {
    role, name: `${role} ${n}`, email: `${role}${n}@audit.in`,
    phone: `98100000${String(n).padStart(2, "0")}`, password: "password1234",
    area: "Banjara Hills", shopName: `${role} ${n}`, dayRate,
    proofLink: `https://www.instagram.com/audit${role}${n}`, artistProfile: { maxGuestsPerDay: 6, guestsPerHour: 1, guestMinutes: 60, bridalMinutes: 180, teamSize: 1 },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r;
}

test("customer consent: real booking and commit require it, slip has no customer PII", () => {
  const s = seeded();
  const v = joinVendor(s, { shopName: "Real Salon", ownerName: "Owner", area: "Banjara Hills",
    phone: "9812345678", type: "salon", dayRate: 9000,
    proofLink: "https://www.instagram.com/real-salon-audit" });
  reviewVendor(s, v.id, true);
  assert.throws(() => addBooking(s, { ...base, vendorId: v.id, slot: "10:00" }),
    (e) => e.code === "CUSTOMER_CONSENT_REQUIRED");
  const r = addBooking(s, { ...base, vendorId: v.id, slot: "10:00", customerConsent: true });
  const booking = r.pool.bookings[0];
  assert.equal(booking.customerConsent, true);
  assert.ok(booking.customerConsentAt);
  assert.match(booking.consentSlipText, /customer consent slip/i);
  assert.match(booking.consentSlipText, /No customer name or phone/);
  assert.ok(!booking.consentSlipText.includes("9812345678"));
  assert.equal(consentSlipText(r.pool, booking), booking.consentSlipText);

  const s2 = seeded();
  addBooking(s2, { ...base, vendorId: "demo-salon-a", slot: "10:00" });
  const pool = [...s2.pools.values()][0];
  assert.throws(() => commitShare(s2, pool.id, "demo-salon-a"),
    (e) => e.code === "CUSTOMER_CONSENT_REQUIRED");
  const committed = commitShare(s2, pool.id, "demo-salon-a", { customerConsent: true });
  assert.equal(committed.bookings[0].customerConsent, true);
  assert.ok(committed.bookings[0].consentSlipText);
});

test("manual UPI: exact amount, POOL reference, seat reserved, no fake QR", () => {
  const api = createApi({ env: { MANUAL_UPI_ID: "owner@okhdfcbank", MANUAL_UPI_PAYEE_NAME: "Pilot" } });
  const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE,
    area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2,
    pricePer: 5000, customerConsent: true });
  api.handle("POST", "/api/accept", { poolId, artistId: "priya" });
  const reference = manualUpiReference(poolId, "demo-salon-a");
  assert.equal(reference, `POOL-${DEMO_DATE}-SECTOR-12-PARTY-MAKEUP-DEMO-SALON-A`);
  assert.throws(() => submitManualUpiProof(api.store, null,
    { poolId, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, paymentReference: "POOL-WRONG",
      utr: "UTR12345678" }, { MANUAL_UPI_ID: "owner@okhdfcbank" }),
    (e) => e.code === "BAD_PAYMENT_REFERENCE");
  const payment = submitManualUpiProof(api.store, null,
    { poolId, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, paymentReference: reference,
      utr: "UTR12345678" }, { MANUAL_UPI_ID: "owner@okhdfcbank" },
    new Date("2026-12-20T00:00:00Z"));
  assert.equal(payment.paymentReference, reference);
  assert.equal(payment.exactAmount, 1500);
  assert.equal(payment.seatStatus, "reserved_pending_admin_verification");
  assert.equal(payment.verificationDeadlineAt, cutoff.toISOString());
  assert.match(payment.message, /Submitted — seat reserved pending admin verification/);
  assert.match(payment.message, /refund-pending/);
  assert.equal(providerStatus({}).manualUpi.qrAvailable, false);
  assert.match(providerStatus({}).manualUpi.qrLabel, /No QR is shown/);
  assert.equal(manualUpiPaymentLink({ upiId: null, amount: 1500, amountPaise: 1500 * 100, reference }), null);
  assert.match(manualUpiPaymentLink({ upiId: "owner@okhdfcbank", payeeName: "Pilot",
    amount: 1500, amountPaise: 1500 * 100, reference }), /^upi:\/\/pay\?.*am=1500\.00/);
});

test("manual UPI cut-off: pending seat released, pool unfilled, refund pending", () => {
  const api = createApi({ env: { MANUAL_UPI_ID: "owner@okhdfcbank" } });
  const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE,
    area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2,
    pricePer: 5000, customerConsent: true });
  api.handle("POST", "/api/accept", { poolId, artistId: "priya" });
  const payment = submitManualUpiProof(api.store, null,
    { poolId, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, utr: "UTR87654321" },
    { MANUAL_UPI_ID: "owner@okhdfcbank" }, new Date("2026-12-20T00:00:00Z"));
  const jobs = runScheduledJobs(api.store, new Date(cutoff.getTime()+1000));
  assert.deepEqual(jobs.map((j) => j.type), ["manual_upi_verification_expired"]);
  const pool = api.store.pools.get(poolId);
  assert.equal(pool.status, "unfilled");
  assert.equal(pool.assignment.phase, "UNFILLED");
  assert.equal(payment.status, "refund_pending");
  assert.equal(payment.seatStatus, "released_refund_pending");
  assert.ok(api.store.refunds.some((x) => x.paymentId === payment.id && x.status === "refund_pending"));
  assert.ok(pool.notices.some((x) => x.type === "pool_unfilled"));
});

test("backup exhausted by rejects: unfilled, in-app notice, refund pending, never confirmed", () => {
  const s = seeded();
  addBooking(s, { ...base, vendorId: "demo-salon-a", slot: "10:00" });
  addBooking(s, { ...base, vendorId: "demo-salon-b", slot: "13:00" });
  const r = addBooking(s, { ...base, vendorId: "demo-salon-c", slot: "16:00" });
  const pool = s.pools.get(r.pool.id);
  pool.bookings[0].ownerUserId = "salon-owner-1";
  respondAssignment(s, pool.id, "priya", false);
  const after = respondAssignment(s, pool.id, "neha", false);
  assert.equal(after.status, "unfilled");
  assert.equal(after.assignment.artist, null);
  assert.equal(after.assignment.phase, "UNFILLED");
  assert.ok(after.assignment.payments.every((x) => x.status === "REFUND_PENDING"));
  assert.ok(after.notices.some((x) => x.channel === "in_app" && /not confirmed/.test(x.message)));
  assert.ok(s.notifications.some((x) => x.channel === "in_app" && x.userId === "salon-owner-1"));
});

test("artist invite timeout: backup invited, then exhausted chain unfilled", () => {
  const s = seeded();
  addBooking(s, { ...base, vendorId: "demo-salon-a", slot: "10:00" });
  addBooking(s, { ...base, vendorId: "demo-salon-b", slot: "13:00" });
  const r = addBooking(s, { ...base, vendorId: "demo-salon-c", slot: "16:00" });
  const pool = s.pools.get(r.pool.id);
  assert.ok(pool.assignment.inviteExpiresAt);
  pool.assignment.inviteExpiresAt = "2026-12-20T12:00:00.000Z";
  let jobs = runScheduledJobs(s, new Date("2026-12-20T12:00:01Z"));
  assert.deepEqual(jobs.map((j) => j.type), ["artist_invite_timeout_backup"]);
  assert.equal(pool.assignment.artist.id, "neha");
  assert.equal(pool.status, "assigned");
  pool.assignment.inviteExpiresAt = "2026-12-21T00:00:00.000Z";
  jobs = runScheduledJobs(s, new Date("2026-12-21T00:00:01Z"));
  assert.deepEqual(jobs.map((j) => j.type), ["pool_unfilled_artist_timeout"]);
  assert.equal(pool.status, "unfilled");
  assert.equal(pool.assignment.artist, null);
  assert.ok(pool.notices.length >= 1);
});

test("artist day rate: own rate required, split uses it, profile update works", () => {
  const api = createApi();
  const missing = api.handle("POST", "/api/auth/register", {
    role: "artist", name: "No Rate", email: "norate@audit.in", phone: "9810000099",
    password: "password1234", area: "Banjara Hills", shopName: "No Rate",
    proofLink: "https://www.instagram.com/norate",
  });
  assert.equal(missing.status, 422);
  assert.equal(missing.body.error, "BAD_RATE");

  const admin = register(api, "admin", 1);
  const salons = [register(api, "salon", 2), register(api, "salon", 3), register(api, "salon", 4)];
  const artist = register(api, "artist", 5, 7000);
  for (const r of [...salons, artist]) {
    assert.equal(api.handle("POST", `/api/vendors/${r.body.user.vendorId}/terms/accept`, { accept: true }, auth(r)).status, 200);
    for (const [action, body] of [["request_identity", {}], ["verify_identity", { method: "video call", identityEvidenceRef: "id-check-test" }], ["verify_proof", { proofEvidenceRef: api.store.vendors.get(r.body.user.vendorId).proofLink }]])
      assert.equal(api.handle("POST", `/api/admin/vendors/${r.body.user.vendorId}/verification`, { action, ...body }, auth(admin)).status, 200);
    assert.equal(api.handle("POST", `/api/vendors/${r.body.user.vendorId}/approve`, {}, auth(admin)).status, 200);
  }
  assert.equal(api.handle("POST", "/api/availability",
    { artistId: artist.body.user.id, date: DEMO_DATE, slots: ["10:00", "13:00", "16:00"] },
    auth(artist)).status, 200);
  let result;
  ["10:00", "13:00", "16:00"].forEach((slot, i) => {
    result = api.handle("POST", "/api/bookings", {
      vendorId: salons[i].body.user.vendorId, date: DEMO_DATE, area: "Banjara Hills",
      category: "party-makeup", slot, count: 2, pricePer: 5000, customerConsent: true,
    }, auth(salons[i]));
    assert.equal(result.status, 201, JSON.stringify(result.body));
  });
  assert.equal(result.body.pool.assignment.guaranteeFee, 7000);
  assert.equal(result.body.pool.assignment.artistRateSource, "artist_profile_day_rate");
  assert.deepEqual(result.body.pool.assignment.split.map((x) => x.feeShare), [2334, 2333, 2333]);

  const updated = api.handle("POST", "/api/profile/day-rate", { dayRate: 7500 }, auth(artist));
  assert.equal(updated.status, 200);
  assert.equal(updated.body.vendor.dayRate, 7500);
  assert.equal(api.handle("POST", "/api/profile/day-rate", { dayRate: 8000 }, auth(salons[0])).status, 403);
  const demoArtist = api.state().artists.find((x) => x.id === "priya");
  assert.match(demoArtist.rateLabel, /Demo example only/);
});

test("UI: hero value prop, pilot rules, demo register, consent, session draft, EN/Hindi", () => {
  assert.match(html, /hero-value-prop[^>]*data-i18n="heroValueProp"/);
  assert.match(html, /id="pilotProtection"/);
  for (const key of ["pilotVerifyTitle", "pilotBackupTitle", "pilotCancelTitle",
    "pilotPaymentTitle", "pilotDisputeTitle"])
    assert.match(html, new RegExp(`data-i18n="${key}"`));
  assert.match(html, /id="customerConsent"[^>]*required/);
  assert.match(html, /id="demoRegisterBtn"[^>]*data-i18n="registerRealAccount"/);
  assert.match(html, /id="sessionExpiredBanner"/);
  assert.match(appJs, /Submit UPI reference for verification|manualUpiSubmit/);
  assert.equal(STRINGS.en.manualUpiSubmit, "Submit UPI reference for verification");
  assert.match(appJs, /sessionStorage\.setItem\(DRAFT_KEY/);
  assert.match(appJs, /handleSessionExpired\(\)/);
  assert.match(appJs, /restoreDraft\(false\)/);
  assert.match(appJs, /showView\(currentUser\.role === "admin" \? "admin" : currentUser\.role\)/);
  assert.match(appJs, /exitDemoToRegister/);
  assert.match(appJs, /artistRateDemoExample/);
  for (const key of ["heroValueProp", "pilotProtectionTitle", "consentCheckbox",
    "manualUpiSubmit", "manualUpiPending", "registerRealAccount",
    "sessionExpiredTitle", "artistRateOwn", "poolUnfilledNotice"]) {
    assert.ok(STRINGS.en[key], `en ${key}`);
    assert.ok(STRINGS.hi[key], `hi ${key}`);
  }
});

test("demo engine parity: consent commit, reject chain unfilled, timeout jobs", () => {
  const demo = createDemoApi();
  const poolId = demo.state().pools[0].id;
  assert.equal(demo.handle("POST", "/api/commit-share",
    { poolId, vendorId: "demo-salon-a" }).body.error, "CUSTOMER_CONSENT_REQUIRED");
  assert.equal(demo.handle("POST", "/api/commit-share",
    { poolId, vendorId: "demo-salon-a", customerConsent: true }).status, 200);
  demo.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", slot: "16:00",
    count: 2, pricePer: 5000, date: DEMO_DATE, area: "Sector 12", customerConsent: true });
  demo.handle("POST", "/api/reject", { poolId, artistId: "priya" });
  const after = demo.handle("POST", "/api/reject", { poolId, artistId: "neha" }).body;
  assert.equal(after.status, "unfilled");
  assert.equal(after.assignment.artist, null);
  assert.ok(after.notices.some((x) => x.type === "pool_unfilled"));

  const demo2 = createDemoApi();
  const pool2 = demo2.state().pools[0].id;
  demo2.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", slot: "16:00",
    count: 2, pricePer: 5000, date: DEMO_DATE, area: "Sector 12", customerConsent: true });
  const jobs = demo2.handle("POST", "/api/jobs/run", { now: "2027-03-01T00:00:00Z" }).body.jobs;
  assert.equal(jobs[0].type, "artist_invite_timeout_backup");
  assert.equal(demo2.state().pools[0].assignment.artist.id, "neha");
});

test("entity round-trip keeps consent, UPI reference/seat, notices and invite expiry", () => {
  const api = createApi({ env: { MANUAL_UPI_ID: "owner@okhdfcbank" } });
  const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE,
    area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2,
    pricePer: 5000, customerConsent: true });
  api.handle("POST", "/api/accept", { poolId, artistId: "priya" });
  submitManualUpiProof(api.store, null,
    { poolId, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, utr: "UTR11112222" },
    { MANUAL_UPI_ID: "owner@okhdfcbank" }, new Date("2026-12-20T00:00:00Z"));
  const pool = api.store.pools.get(poolId);
  pool.notices.push({ id: "n1", type: "test", channel: "in_app", message: "Notice",
    at: "2026-12-20T00:00:00.000Z", poolId });
  const { items, conflicts } = storeToEntityItems(api.store);
  assert.deepEqual(conflicts, []);
  const rebuilt = entityItemsToStore(items);
  const rebuiltPool = rebuilt.pools.get(poolId);
  assert.equal(rebuiltPool.bookings.find((b) => b.vendorId === "demo-salon-c").customerConsent, true);
  assert.equal(rebuiltPool.notices[0].message, "Notice");
  assert.ok(rebuiltPool.assignment.inviteExpiresAt);
  const payment = rebuilt.payments.find((x) => x.provider === "manual_upi");
  assert.equal(payment.paymentReference, manualUpiReference(poolId, "demo-salon-a"));
  assert.equal(payment.seatStatus, "reserved_pending_admin_verification");
  assert.equal(payment.verificationDeadlineAt, cutoff.toISOString());
});
