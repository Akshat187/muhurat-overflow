import test from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../src/api.js";
import { serializeStore, restoreStore } from "../src/persistence.js";
import { storeToEntityItems, entityItemsToStore } from "../src/entity-store.js";
import { chooseSnapshotScope, isMutating } from "../src/lambda.js";
import { acceptQuote, assignFounding, bpsOf, cityStatus, completeBooking, completionReceiptRef, createCompletionConfirmation, foundingQueue, recordCommission } from "../src/city-pricing-commission.js";
import { RuleError } from "../src/rules.js";
import { createHash } from "node:crypto";

const auth = (t) => ({ authorization: `Bearer ${t}` });
const ON = { MUHURAT_ENV: "staging", FEATURE_CITY_BOOKING: "1", FEATURE_REAL_BOOKING: "1",
  FEATURE_COMMISSION: "1", FEATURE_FOUNDING_OFFER: "1", ADMIN_BOOTSTRAP_SECRET: "test-secret" };

function register(api, role, email, phone, extra = {}) {
  const r = api.handle("POST", "/api/auth/register",
    { role, name: "Test User", email, phone, password: "password-1234", area: "Madhapur",
      shopName: "Glow Studio", dayRate: 6000, proofLink: "https://instagram.com/glowtest",
      listingConsent: true, bootstrapSecret: "test-secret", ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
function verifiedArtist(api, admin, email, phone, extra = {}) {
  const artist = register(api, "artist", email, phone, extra);
  const vid = artist.user.vendorId;
  const step = (action, body = {}) => api.handle("POST", `/api/admin/vendors/${vid}/verification`,
    { action, ...body }, auth(admin.token));
  assert.equal(step("request_identity").status, 200);
  assert.equal(step("verify_identity", { method: "video call", identityEvidenceRef: `id-${vid}` }).status, 200);
  assert.equal(step("verify_proof", { proofEvidenceRef: "https://instagram.com/glowtest" }).status, 200);
  assert.equal(api.handle("POST", `/api/vendors/${vid}/terms/accept`, { accept: true }, auth(artist.token)).status, 200);
  assert.equal(step("verify").status, 200);
  assert.equal(step("approve_listing").status, 200);
  return { artist, vid };
}
function pricedArtist(api, admin, email, phone, extra = {}) {
  const { artist, vid } = verifiedArtist(api, admin, email, phone, extra);
  const r = api.handle("POST", "/api/profile/pricing",
    { perGuestPricePaise: 150000, travelFeePaise: 50000, taxRateBps: 0,
      addons: [{ id: "lashes", label: "Lashes", pricePaise: 30000 }] }, auth(artist.token));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(api.handle("POST", "/api/profile/commission-terms",
    { accept: true, termsVersion: "commission-terms-v1" }, auth(artist.token)).status, 200);
  return { artist, vid };
}

const today = () => new Date().toISOString().slice(0, 10);
function acceptedQuote(api, salon, vid, over = {}) {
  const q = api.handle("POST", "/api/quotes",
    { artistVendorId: vid, guests: 4, date: today(), city: "Hyderabad", addonIds: ["lashes"], ...over },
    auth(salon.token));
  assert.equal(q.status, 201, JSON.stringify(q.body));
  const a = api.handle("POST", "/api/quotes/accept", { quoteId: q.body.quote.id }, auth(salon.token));
  assert.equal(a.status, 200, JSON.stringify(a.body));
  return q.body.quote.id;
}
const receiptArtefact = (quoteId, text = "service received") => ({
  fileName: "receipt.pdf", contentType: "application/pdf",
  dataBase64: Buffer.from(`%PDF-1.4\nMuhurat receipt ${quoteId} ${text}\n%%EOF\n`).toString("base64") });
function confirmCompletion(api, salon, quoteId) {
  const r = api.handle("POST", "/api/bookings/completion-confirmation",
    { quoteId, serviceCompleted: true, receiptArtefact: receiptArtefact(quoteId) }, auth(salon.token));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.confirmation;
}
function completeViaLifecycle(api, admin, salon, quoteId, over = {}) {
  const confirmation = confirmCompletion(api, salon, quoteId);
  const r = api.handle("POST", "/api/admin/bookings/complete",
    { quoteId, serviceCompleted: true, evidenceId: confirmation.id, ...over }, auth(admin.token));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.booking.completionEvidenceId, confirmation.id);
  return r.body.booking;
}

test("PR7 cities: Hyderabad enquiry first, India enquiry/waitlist, flag cannot open other cities", () => {
  const api = createApi({ env: { MUHURAT_ENV: "production" } });
  const cities = api.handle("GET", "/api/catalog/cities");
  assert.equal(cities.status, 200);
  const hyd = cities.body.cities.find((c) => c.cityId === "hyderabad");
  assert.equal(hyd.status, "enquiry_open"); assert.equal(hyd.bookable, false);
  assert.ok(cities.body.cities.every((c) => !c.bookable));
  // Even with both booking flags ON, only Hyderabad can be bookable.
  assert.equal(cityStatus(ON, "Hyderabad").bookable, true);
  assert.equal(cityStatus(ON, "Mumbai").bookable, false);
  assert.equal(cityStatus(ON, "Mumbai").status, "waitlist_open");
  assert.equal(cityStatus({ ...ON, FEATURE_REAL_BOOKING: "0" }, "Hyderabad").bookable, false);
  const svc = api.handle("POST", "/api/serviceability", { city: "Indore", locality: "Vijay Nagar" });
  assert.equal(svc.status, 200); assert.equal(svc.body.bookable, false);
  assert.equal(svc.body.enquiryOpen, true); assert.equal(svc.body.artistApplicationsOpen, true);
  const mehndi = api.handle("POST", "/api/serviceability", { city: "Hyderabad", categoryId: "mehndi" });
  assert.equal(mehndi.body.bookable, false); assert.equal(mehndi.body.categoryLive, false);
});

test("PR7 enquiry + city waitlist: consent, dedupe, no booking/payment, admin status", () => {
  const api = createApi({ env: { MUHURAT_ENV: "staging", ADMIN_BOOTSTRAP_SECRET: "test-secret" } });
  const noConsent = api.handle("POST", "/api/enquiries",
    { city: "Pune", email: "c@test.in", categoryId: "party-makeup" });
  assert.equal(noConsent.status, 422); assert.equal(noConsent.body.error, "CONSENT_REQUIRED");
  const body = { city: "Pune", locality: "Baner", email: "c@test.in", name: "Customer",
    phone: "9812345678", preferredDate: "2027-02-14", guests: 4, consent: true };
  const first = api.handle("POST", "/api/enquiries", body);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.match(first.body.message, /not a booking/);
  assert.ok(!("phoneHash" in first.body) && !("email" in first.body));
  const dup = api.handle("POST", "/api/enquiries", body);
  assert.equal(dup.status, 200); assert.equal(dup.body.duplicate, true);
  assert.equal(api.store.enquiries.length, 1);
  assert.ok(api.store.enquiries[0].phoneHash && !api.store.enquiries[0].phone);
  const wait = api.handle("POST", "/api/city-waitlist",
    { city: "Jaipur", email: "w@test.in", consent: true });
  assert.equal(wait.status, 201); assert.equal(wait.body.kind, "waitlist");
  // Party Makeup city waitlist works even though category is pilot-live.
  assert.equal(api.handle("GET", "/api/admin/enquiries").status, 401);
  const admin = register(api, "admin", "admin7@test.in", "9811111113");
  const list = api.handle("GET", "/api/admin/enquiries", {}, auth(admin.token));
  assert.equal(list.body.enquiries.length, 2);
  assert.ok(!JSON.stringify(list.body).includes("phoneHash"));
  const upd = api.handle("POST", "/api/admin/enquiries/status",
    { id: first.body.id, status: "CONTACTED" }, auth(admin.token));
  assert.equal(upd.status, 200); assert.equal(upd.body.enquiry.status, "CONTACTED");
  // Artist application from another city keeps its city.
  const artist = register(api, "artist", "pune@test.in", "9811111114", { city: "Pune", area: "Baner" });
  assert.equal(api.store.vendors.get(artist.user.vendorId).city, "Pune");
  assert.equal(artist.user.city, "Pune");
});

test("PR8 quote snapshot: artist price paise, caller amounts ignored, immutable, accept gated OFF", () => {
  const api = createApi({ env: { MUHURAT_ENV: "staging", ADMIN_BOOTSTRAP_SECRET: "test-secret" } });
  const admin = register(api, "admin", "admin8@test.in", "9811111115");
  const { artist, vid } = pricedArtist(api, admin, "artist8@test.in", "9811111116");
  const salon = register(api, "salon", "salon8@test.in", "9811111117");
  // Unverified artist cannot be quoted.
  const pending = register(api, "artist", "pending8@test.in", "9811111118");
  const bad = api.handle("POST", "/api/quotes",
    { artistVendorId: pending.user.vendorId, guests: 2, date: "2027-02-14" }, auth(salon.token));
  assert.equal(bad.status, 422);
  // Float / non-paise pricing rejected.
  assert.equal(api.handle("POST", "/api/profile/pricing",
    { perGuestPricePaise: 1500.5 }, auth(artist.token)).status, 422);
  const q = api.handle("POST", "/api/quotes",
    { artistVendorId: vid, guests: 4, date: "2027-02-14", city: "Hyderabad",
      addonIds: ["lashes"], perGuestPricePaise: 1, totalPaise: 1, commissionRateBps: 0 },
    auth(salon.token));
  assert.equal(q.status, 201, JSON.stringify(q.body));
  assert.equal(q.body.quote.perGuestPricePaise, 150000);
  assert.equal(q.body.quote.serviceSubtotalPaise, 600000);
  assert.equal(q.body.quote.totalPaise, 600000 + 30000 + 50000);
  assert.equal(q.body.quote.priceSource, "artist_profile");
  // Later price change does not change issued snapshot.
  api.handle("POST", "/api/profile/pricing", { perGuestPricePaise: 200000 }, auth(artist.token));
  assert.equal(api.store.quotes[0].perGuestPricePaise, 150000);
  // Accept refuses while booking flags OFF (production env, no flags).
  const accept = api.handle("POST", "/api/quotes/accept", { quoteId: q.body.quote.id }, auth(salon.token));
  assert.equal(accept.status, 403); assert.equal(accept.body.error, "BOOKING_NOT_OPEN");
  // Anonymous cannot see quotes in state.
  assert.deepEqual(api.handle("GET", "/api/state").body.quotes, []);
  assert.equal(bpsOf(99995, 1000), 10000); // 9999.5 rounds half up
});

test("PR9 commission OFF by default; founding 0% x3 then 10%, idempotent, adjustment", () => {
  const off = createApi({ env: { MUHURAT_ENV: "staging", ADMIN_BOOTSTRAP_SECRET: "test-secret" } });
  const offAdmin = register(off, "admin", "admin9off@test.in", "9811111119");
  const { vid: offVid } = pricedArtist(off, offAdmin, "artist9off@test.in", "9811111120");
  assert.equal(off.handle("POST", "/api/admin/founding/assign",
    { artistVendorId: offVid }, auth(offAdmin.token)).body.error, "FOUNDING_OFFER_OFF");
  assert.equal(off.handle("POST", "/api/admin/commission/record",
    { bookingRef: "b1", quoteId: "x" }, auth(offAdmin.token)).body.error, "COMMISSION_OFF");
  assert.equal(off.store.commissionLedger.length, 0);

  const api = createApi({ env: ON });
  const admin = register(api, "admin", "admin9@test.in", "9811111121");
  const { vid } = pricedArtist(api, admin, "artist9@test.in", "9811111122");
  const salon = register(api, "salon", "salon9@test.in", "9811111123");
  const assign = api.handle("POST", "/api/admin/founding/assign", { artistVendorId: vid }, auth(admin.token));
  assert.equal(assign.status, 201, JSON.stringify(assign.body));
  assert.equal(assign.body.entitlement.slot, 1);
  const dupAssign = api.handle("POST", "/api/admin/founding/assign", { artistVendorId: vid }, auth(admin.token));
  assert.equal(dupAssign.body.duplicate, true);
  assert.equal(api.store.foundingEntitlements.length, 1);

  // Real lifecycle: accepted quote -> admin-attested completion creates
  // the authoritative completedBookings record (no hand-pushed fixture).
  const lifecycleBooking = () => {
    const quoteId = acceptedQuote(api, salon, vid);
    const booking = completeViaLifecycle(api, admin, salon, quoteId);
    assert.equal(booking.id, `booking-${quoteId}`);
    assert.equal(booking.status, "completed");
    assert.equal(booking.artistVendorId, vid); assert.equal(booking.guests, 4);
    assert.equal(booking.cityId, "hyderabad"); assert.equal(booking.demo, false);
    assert.ok(Date.parse(booking.completedAt) <= Date.now());
    assert.equal(api.store.quotes.find((q) => q.id === quoteId).status, "completed");
    // Duplicate completion is idempotent, no second record.
    const dup = api.handle("POST", "/api/admin/bookings/complete",
      { quoteId, serviceCompleted: true, evidenceId: booking.completionEvidenceId }, auth(admin.token));
    assert.equal(dup.status, 200); assert.equal(dup.body.duplicate, true);
    return { bookingRef: booking.id, quoteId };
  };
  for (let i = 1; i <= 3; i++) {
    const { bookingRef, quoteId } = lifecycleBooking();
    const r = api.handle("POST", "/api/admin/commission/record",
      { bookingRef, quoteId, serviceSubtotalPaise: 1, rateBps: 1000 }, auth(admin.token));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.entry.rateBps, 0);
    assert.equal(r.body.entry.commissionPaise, 0);
    assert.equal(r.body.entry.serviceSubtotalPaise, 600000); // caller amount ignored
    assert.equal(r.body.entry.excludedPaise, 80000); // addons+travel excluded
  }
  assert.equal(api.store.foundingEntitlements[0].freeBookingsUsed, 3);
  assert.equal(api.store.completedBookings.length, 3);
  const fourthBooking = lifecycleBooking();
  const fourthQuote = fourthBooking.quoteId;
  const fourth = api.handle("POST", "/api/admin/commission/record",
    { bookingRef: fourthBooking.bookingRef, quoteId: fourthQuote }, auth(admin.token));
  assert.equal(fourth.body.entry.rateBps, 1000);
  assert.equal(fourth.body.entry.commissionPaise, 60000);
  assert.equal(fourth.body.entry.artistNetServicePaise, 540000);
  // Idempotent retry: same bookingRef, no double entry / founding count.
  const retry = api.handle("POST", "/api/admin/commission/record",
    { bookingRef: fourthBooking.bookingRef, quoteId: fourthQuote }, auth(admin.token));
  assert.equal(retry.body.duplicate, true);
  assert.equal(api.store.commissionLedger.filter((x) => x.kind === "commission").length, 4);
  // Partial refund adjustment reduces commission proportionally, capped.
  const adj = api.handle("POST", "/api/admin/commission/adjust",
    { entryId: fourth.body.entry.id, refundedSubtotalPaise: 200000, reason: "2 guests cancelled" },
    auth(admin.token));
  assert.equal(adj.status, 201); assert.equal(adj.body.entry.commissionPaise, -20000);
  assert.equal(api.handle("POST", "/api/admin/commission/adjust",
    { entryId: fourth.body.entry.id, refundedSubtotalPaise: 500000 }, auth(admin.token)).status, 422);
  // Salon cannot record commission or read ledger.
  assert.equal(api.handle("POST", "/api/admin/commission/record",
    { bookingRef: "x", quoteId: "y" }, auth(salon.token)).status, 403);
  assert.deepEqual(api.handle("GET", "/api/state", {}, auth(salon.token)).body.commissionLedger, []);
});

test("PR9 founding: first-10 eligible order, atomic concurrent assign, 11th rejected (real lifecycle)", async () => {
  const api = createApi({ env: ON });
  const admin = register(api, "admin", "admin10@test.in", "9811111124");
  // Non-Hyderabad verified artist is not eligible.
  const pune = pricedArtist(api, admin, "pune10@test.in", "9811111125", { city: "Pune", area: "Baner" });
  const r = api.handle("POST", "/api/admin/founding/assign", { artistVendorId: pune.vid }, auth(admin.token));
  assert.equal(r.status, 422); assert.equal(r.body.error, "FOUNDING_NOT_ELIGIBLE");
  // Eleven genuinely verified + terms-accepted Hyderabad artists, in order.
  const artists = [];
  for (let i = 0; i < 11; i++)
    artists.push(pricedArtist(api, admin, `founding${i}@test.in`, `98122222${String(i).padStart(2, "0")}`).vid);
  assert.deepEqual(foundingQueue(api.store).map((x) => x.artistVendorId), artists);
  // Out-of-order assign (2nd before 1st) is refused; no slot consumed.
  const skip = api.handle("POST", "/api/admin/founding/assign", { artistVendorId: artists[1] }, auth(admin.token));
  assert.equal(skip.status, 422); assert.equal(skip.body.error, "FOUNDING_QUEUE_ORDER");
  assert.equal(api.store.foundingEntitlements.length, 0);
  // Concurrent assigns for all 11: exactly the first 10 win, slots 1..10
  // unique, the 11th is rejected.
  const results = await Promise.all(artists.map(async (vid) =>
    api.handle("POST", "/api/admin/founding/assign", { artistVendorId: vid }, auth(admin.token))));
  assert.deepEqual(results.slice(0, 10).map((x) => x.status), Array(10).fill(201));
  assert.deepEqual(results.slice(0, 10).map((x) => x.body.entitlement.slot),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(results[10].status, 422); assert.equal(results[10].body.error, "FOUNDING_FULL");
  assert.equal(api.store.foundingEntitlements.length, 10);
  assert.equal(new Set(api.store.foundingEntitlements.map((x) => x.slot)).size, 10);
  assert.equal(new Set(api.store.foundingEntitlements.map((x) => x.artistVendorId)).size, 10);
  // 11th again + concurrent duplicate assigns of a winner stay refused/idempotent.
  const again = await Promise.all([
    Promise.resolve(api.handle("POST", "/api/admin/founding/assign", { artistVendorId: artists[10] }, auth(admin.token))),
    Promise.resolve(api.handle("POST", "/api/admin/founding/assign", { artistVendorId: artists[0] }, auth(admin.token))),
    Promise.resolve(api.handle("POST", "/api/admin/founding/assign", { artistVendorId: artists[0] }, auth(admin.token)))]);
  assert.equal(again[0].body.error, "FOUNDING_FULL");
  assert.ok(again.slice(1).every((x) => x.status === 200 && x.body.duplicate));
  assert.equal(api.store.foundingEntitlements.length, 10);
});

test("PR8 expired quote: accept refused, never completable, no commission", () => {
  const api = createApi({ env: ON });
  const admin = register(api, "admin", "adminexp@test.in", "9813333301");
  const { vid } = pricedArtist(api, admin, "artistexp@test.in", "9813333302");
  const salon = register(api, "salon", "salonexp@test.in", "9813333303");
  const q = api.handle("POST", "/api/quotes",
    { artistVendorId: vid, guests: 4, date: today(), city: "Hyderabad" }, auth(salon.token));
  assert.equal(q.status, 201);
  const quoteId = q.body.quote.id;
  // Direct accept 49h later (past 48h TTL) expires it.
  assert.throws(() => acceptQuote(api.store, quoteId, { id: salon.user.id, role: "salon" }, ON,
    RuleError, new Date(Date.now() + 49 * 3600e3)), (e) => e.code === "QUOTE_EXPIRED");
  assert.equal(api.store.quotes[0].status, "expired");
  // API accept also refuses; completion cannot resurrect it.
  const accept = api.handle("POST", "/api/quotes/accept", { quoteId }, auth(salon.token));
  assert.equal(accept.status, 422);
  const complete = api.handle("POST", "/api/admin/bookings/complete",
    { quoteId, serviceCompleted: true, evidenceId: "fabricated-evidence" }, auth(admin.token));
  assert.equal(complete.status, 422); assert.equal(complete.body.error, "QUOTE_EXPIRED");
  assert.equal(api.store.completedBookings.length, 0);
  const record = api.handle("POST", "/api/admin/commission/record",
    { bookingRef: `booking-${quoteId}`, quoteId }, auth(admin.token));
  assert.equal(record.status, 404); assert.equal(api.store.commissionLedger.length, 0);
  // Future-dated accepted booking cannot be completed early; caller
  // completedAt / missing attestation / missing evidence all refused.
  const futureQuote = acceptedQuote(api, salon, vid, { date: "2999-01-01" });
  // Salon cannot confirm a future service; admin cannot complete it either.
  const earlyConfirm = api.handle("POST", "/api/bookings/completion-confirmation",
    { quoteId: futureQuote, serviceCompleted: true, receiptArtefact: receiptArtefact(futureQuote) }, auth(salon.token));
  assert.equal(earlyConfirm.body.error, "BOOKING_NOT_DUE");
  for (const [body, code] of [
    [{ quoteId: futureQuote, serviceCompleted: true, evidenceId: "fabricated" }, "COMPLETION_EVIDENCE_NOT_FOUND"],
    [{ quoteId: futureQuote, serviceCompleted: true, evidenceId: "fabricated", completedAt: new Date().toISOString() }, "COMPLETED_AT_SERVER_ONLY"],
    [{ quoteId: futureQuote, evidenceId: "fabricated" }, "SERVICE_COMPLETION_REQUIRED"],
    [{ quoteId: futureQuote, serviceCompleted: true }, "COMPLETION_EVIDENCE_REQUIRED"],
    [{ quoteId: futureQuote, serviceCompleted: true, evidenceRef: "salon said yes" }, "COMPLETION_EVIDENCE_MISMATCH"]]) {
    const r = api.handle("POST", "/api/admin/bookings/complete", body, auth(admin.token));
    assert.equal(r.body.error, code, JSON.stringify(r.body));
  }
  assert.equal(api.handle("POST", "/api/admin/bookings/complete",
    { quoteId: futureQuote, serviceCompleted: true, evidenceId: "fabricated" }, auth(salon.token)).status, 403);
  assert.equal(api.store.completedBookings.length, 0);
});

test("PR9 concurrent commission: same booking once, founding last free slot spent once", async () => {
  const api = createApi({ env: ON });
  const admin = register(api, "admin", "adminconc@test.in", "9814444401");
  const { vid } = pricedArtist(api, admin, "artistconc@test.in", "9814444402");
  const salon = register(api, "salon", "salonconc@test.in", "9814444403");
  assert.equal(api.handle("POST", "/api/admin/founding/assign", { artistVendorId: vid }, auth(admin.token)).status, 201);
  const lifecycle = () => {
    const quoteId = acceptedQuote(api, salon, vid);
    return { quoteId, bookingRef: completeViaLifecycle(api, admin, salon, quoteId).id };
  };
  const record = ({ bookingRef, quoteId }) => api.handle("POST", "/api/admin/commission/record",
    { bookingRef, quoteId }, auth(admin.token));
  // Spend 2 of 3 free bookings through the real lifecycle.
  assert.equal(record(lifecycle()).body.entry.rateBps, 0);
  assert.equal(record(lifecycle()).body.entry.rateBps, 0);
  // Two different completed bookings race for the last free slot:
  // exactly one 0%, the other 10%, counter ends at exactly 3.
  const race = await Promise.all([lifecycle(), lifecycle()].map(async (b) => record(b)));
  assert.deepEqual(race.map((x) => x.body.entry.rateBps).sort(), [0, 1000]);
  assert.equal(api.store.foundingEntitlements[0].freeBookingsUsed, 3);
  assert.equal(api.store.commissionLedger.filter((x) => x.foundingApplied).length, 3);
  // Same booking recorded concurrently: one entry, rest duplicates.
  const one = lifecycle();
  const dupes = await Promise.all(Array.from({ length: 5 }, async () => record(one)));
  assert.equal(dupes.filter((x) => x.status === 201).length, 1);
  assert.equal(dupes.filter((x) => x.status === 200 && x.body.duplicate).length, 4);
  assert.equal(new Set(dupes.map((x) => x.body.entry.id)).size, 1);
  assert.equal(api.store.commissionLedger.filter((x) => x.bookingRef === one.bookingRef).length, 1);
  assert.equal(api.store.completedBookings.length, 5);
});

test("PR9 commission: authoritative completed booking only, quote match, no reuse, founding window/atomic", () => {
  const api = createApi({ env: ON });
  const admin = register(api, "admin", "admin9b@test.in", "9811111131");
  const { vid } = pricedArtist(api, admin, "artist9b@test.in", "9811111132");
  const salon = register(api, "salon", "salon9b@test.in", "9811111133");
  assert.equal(api.handle("POST", "/api/admin/founding/assign", { artistVendorId: vid }, auth(admin.token)).status, 201);
  const ent = api.store.foundingEntitlements[0];
  const vendor = api.store.vendors.get(vid);
  const now = Date.now();
  vendor.commissionTerms.acceptedAt = new Date(now - 100 * 86400e3).toISOString();
  const mkQuote = () => {
    const q = api.handle("POST", "/api/quotes",
      { artistVendorId: vid, guests: 4, date: "2027-02-14", city: "Hyderabad" }, auth(salon.token));
    assert.equal(api.handle("POST", "/api/quotes/accept", { quoteId: q.body.quote.id }, auth(salon.token)).status, 200);
    api.store.quotes.find((x) => x.id === q.body.quote.id).acceptedAt = new Date(now - 100 * 86400e3).toISOString();
    return q.body.quote.id;
  };
  const book = (id, quoteId, over = {}) => {
    const completedAt = over.completedAt || new Date(now - 3600e3).toISOString();
    const quote = api.store.quotes.find((x) => x.id === quoteId);
    const receiptBytes = Buffer.from(`%PDF-1.4\nMuhurat receipt ${id} ${quoteId}\n%%EOF\n`);
    const artefact = { id: `artefact-${id}`, status: "stored", bookingId: id, quoteId,
      artistVendorId: vid, uploadedBy: salon.user.id, uploaderRole: "salon",
      fileName: "receipt.pdf", contentType: "application/pdf", sizeBytes: receiptBytes.length,
      sha256: createHash("sha256").update(receiptBytes).digest("hex"),
      dataBase64: receiptBytes.toString("base64"),
      uploadedAt: new Date(Math.min(Date.parse(completedAt), now) - 3600e3).toISOString() };
    const confirmation = { id: `confirmation-${id}`, status: "confirmed", serviceCompleted: true,
      bookingId: id, quoteId, artistVendorId: vid, cityId: "hyderabad", guests: 4, date: quote.date,
      categoryId: "party-makeup", confirmedBy: salon.user.id, confirmerRole: "salon",
      confirmedAt: artefact.uploadedAt,
      source: "quote_creator_confirmation", consumedByBookingId: id,
      receiptArtefactId: artefact.id, receiptSha256: artefact.sha256,
      receiptSizeBytes: artefact.sizeBytes, receiptContentType: artefact.contentType,
      receiptFileName: artefact.fileName };
    confirmation.receiptRef = completionReceiptRef(confirmation);
    api.store.receiptArtefacts.push(artefact);
    api.store.completionConfirmations.push(confirmation);
    api.store.completedBookings.push(
      { id, status: "completed", quoteId, artistVendorId: vid, cityId: "hyderabad", guests: 4,
        completedAt, completionEvidenceId: confirmation.id, receiptRef: confirmation.receiptRef,
        completionReceiptRef: confirmation.receiptRef, receiptArtefactId: artefact.id,
        receiptSha256: artefact.sha256, ...over });
  };
  const record = (bookingRef, quoteId, over = {}) => api.handle("POST", "/api/admin/commission/record",
    { bookingRef, quoteId, ...over }, auth(admin.token));
  // Invented reference / accepted quote alone is not a booking.
  let q = mkQuote();
  let r = record("invented-1", q);
  assert.equal(r.status, 404); assert.equal(r.body.error, "BOOKING_NOT_FOUND");
  // Not completed, cancelled, demo.
  for (const [id, over] of [["b-held", { status: "confirmed" }], ["b-cancelled", { status: "cancelled" }], ["b-demo", { demo: true }]]) {
    book(id, mkQuote(), over); r = record(id, api.store.completedBookings.at(-1).quoteId);
    assert.equal(r.status, 422, id); assert.equal(r.body.error, "BOOKING_NOT_COMPLETED");
  }
  // Quote / artist / guests / city mismatch, caller completedAt, future.
  q = mkQuote(); book("b-mismatch", q);
  r = record("b-mismatch", mkQuote()); assert.equal(r.body.error, "QUOTE_BOOKING_MISMATCH");
  r = record("b-mismatch", q, { completedAt: new Date(now).toISOString() }); assert.equal(r.body.error, "COMPLETED_AT_MISMATCH");
  let q2 = mkQuote(); book("b-artist", q2, { artistVendorId: "someone-else" });
  assert.equal(record("b-artist", q2).body.error, "QUOTE_ARTIST_MISMATCH");
  q2 = mkQuote(); book("b-guests", q2, { guests: 2 });
  assert.equal(record("b-guests", q2).body.error, "QUOTE_GUESTS_MISMATCH");
  q2 = mkQuote(); book("b-city", q2, { cityId: "pune" });
  assert.equal(record("b-city", q2).body.error, "QUOTE_CITY_MISMATCH");
  q2 = mkQuote(); book("b-future", q2, { completedAt: new Date(now + 86400e3).toISOString() });
  assert.equal(record("b-future", q2).body.error, "BOOKING_COMPLETED_IN_FUTURE");
  assert.equal(api.store.commissionLedger.length, 0);
  // Founding window assignedAt <= completedAt < expiresAt.
  const assigned = now - 10 * 86400e3;
  ent.assignedAt = new Date(assigned).toISOString();
  ent.expiresAt = new Date(now + 80 * 86400e3).toISOString();
  const at = (id, ms) => { const qq = mkQuote(); book(id, qq, { completedAt: new Date(ms).toISOString() }); return record(id, qq); };
  assert.equal(at("b-before-founding", assigned - 1).body.entry.rateBps, 1000); // before assignment: no retroactive free
  assert.equal(at("b-at-assigned", assigned).body.entry.rateBps, 0); // inclusive start
  ent.expiresAt = new Date(now - 86400e3).toISOString();
  assert.equal(at("b-at-expiry", now - 86400e3).body.entry.rateBps, 1000); // exclusive end
  assert.equal(at("b-before-expiry", now - 86400e3 - 1).body.entry.rateBps, 0);
  // Atomic/derived usage: tampering counter cannot mint more free bookings.
  ent.expiresAt = new Date(now + 80 * 86400e3).toISOString();
  ent.freeBookingsUsed = 0;
  assert.equal(at("b-third-free", now - 3600e3).body.entry.rateBps, 0);
  assert.equal(ent.freeBookingsUsed, 3);
  ent.freeBookingsUsed = 0;
  assert.equal(at("b-fourth", now - 3600e3).body.entry.rateBps, 1000);
  // One per booking, quote never reused, conflicting pairing refused.
  const usedQuote = api.store.commissionLedger.find((x) => x.bookingRef === "b-fourth").quoteId;
  book("b-reuse", usedQuote);
  r = record("b-reuse", usedQuote); assert.equal(r.status, 409); assert.equal(r.body.error, "QUOTE_ALREADY_USED");
  r = record("b-fourth", mkQuote()); assert.equal(r.status, 409); assert.equal(r.body.error, "COMMISSION_BOOKING_CONFLICT");
  r = record("b-fourth", usedQuote); assert.equal(r.body.duplicate, true);
  assert.equal(api.store.commissionLedger.filter((x) => x.foundingApplied).length, 3);
});

test("PR7-9 persistence: snapshot + entity round-trip, lambda scope/mutating", () => {
  const api = createApi({ env: ON });
  const admin = register(api, "admin", "adminp@test.in", "9811111127");
  const { vid } = pricedArtist(api, admin, "artistp@test.in", "9811111128");
  api.handle("POST", "/api/enquiries", { city: "Kochi", email: "e@test.in", consent: true });
  api.handle("POST", "/api/admin/founding/assign", { artistVendorId: vid }, auth(admin.token));
  const salonP = register(api, "salon", "salonp@test.in", "9811111129");
  completeViaLifecycle(api, admin, salonP, acceptedQuote(api, salonP, vid));
  const restored = restoreStore(serializeStore(api.store));
  assert.equal(restored.enquiries.length, 1);
  assert.equal(restored.foundingEntitlements.length, 1);
  assert.equal(restored.completedBookings.length, 1);
  assert.equal(restored.completionConfirmations.length, 1);
  assert.match(restored.completionConfirmations[0].receiptRef, /^sha256:[0-9a-f]{64}$/);
  assert.equal(restored.completionConfirmations[0].receiptRef,
    completionReceiptRef(restored.completionConfirmations[0]));
  assert.equal(restored.completedBookings[0].receiptRef, restored.completionConfirmations[0].receiptRef);
  assert.equal(restored.receiptArtefacts.length, 1);
  assert.equal(createHash("sha256").update(Buffer.from(restored.receiptArtefacts[0].dataBase64, "base64")).digest("hex"),
    restored.receiptArtefacts[0].sha256);
  assert.equal(restored.completionConfirmations[0].receiptArtefactId, restored.receiptArtefacts[0].id);
  assert.equal(restored.completionConfirmations[0].receiptSha256, restored.receiptArtefacts[0].sha256);
  const { items } = storeToEntityItems(api.store, { scope: "production" });
  const entityStore = entityItemsToStore(items);
  assert.equal(entityStore.enquiries.length, 1);
  assert.equal(entityStore.foundingEntitlements.length, 1);
  assert.equal(entityStore.completedBookings.length, 1);
  assert.equal(entityStore.completionConfirmations.length, 1);
  assert.equal(entityStore.completionConfirmations[0].receiptRef,
    completionReceiptRef(entityStore.completionConfirmations[0]));
  assert.equal(entityStore.completedBookings[0].receiptRef, entityStore.completionConfirmations[0].receiptRef);
  assert.equal(entityStore.receiptArtefacts.length, 1);
  assert.equal(entityStore.receiptArtefacts[0].dataBase64, api.store.receiptArtefacts[0].dataBase64);
  assert.equal(createHash("sha256").update(Buffer.from(entityStore.receiptArtefacts[0].dataBase64, "base64")).digest("hex"),
    entityStore.completionConfirmations[0].receiptSha256);
  assert.equal(entityStore.vendors.get(vid).pricing.perGuestPricePaise, 150000);
  for (const p of ["/api/enquiries", "/api/city-waitlist", "/api/quotes", "/api/quotes/accept",
      "/api/profile/pricing", "/api/admin/commission/record", "/api/admin/founding/assign", "/api/admin/bookings/complete", "/api/bookings/completion-confirmation"])
    assert.equal(isMutating("POST", p), true, p);
  assert.equal(chooseSnapshotScope("POST", "/api/enquiries", { "x-demo-session": "x" }, {}), "production");
  assert.equal(chooseSnapshotScope("POST", "/api/quotes", { "x-demo-session": "x" }, {}), "production");
});

test("PR9 completion evidence: server record only, fabricated/mismatch refused at completion + commission", () => {
  const api = createApi({ env: ON });
  const admin = register(api, "admin", "adminev@test.in", "9815555501");
  const { artist, vid } = pricedArtist(api, admin, "artistev@test.in", "9815555502");
  const salon = register(api, "salon", "salonev@test.in", "9815555503");
  const otherSalon = register(api, "salon", "othersalonev@test.in", "9815555504");
  const quoteId = acceptedQuote(api, salon, vid);
  const complete = (body) => api.handle("POST", "/api/admin/bookings/complete",
    { quoteId, serviceCompleted: true, ...body }, auth(admin.token));
  // Fabricated id and free-text reference are not evidence.
  assert.equal(complete({ evidenceId: "fabricated-evidence-id" }).body.error, "COMPLETION_EVIDENCE_NOT_FOUND");
  assert.equal(complete({ evidenceRef: "salon-confirmation-1" }).body.error, "COMPLETION_EVIDENCE_MISMATCH");
  assert.equal(complete({}).body.error, "COMPLETION_EVIDENCE_REQUIRED");
  // Artist, admin and another salon cannot mint the evidence record.
  for (const actor of [artist, admin, otherSalon]) {
    const r = api.handle("POST", "/api/bookings/completion-confirmation",
      { quoteId, serviceCompleted: true, receiptArtefact: receiptArtefact(quoteId) }, auth(actor.token));
    assert.equal(r.status, 403); assert.equal(r.body.error, "COMPLETION_CONFIRMER_FORBIDDEN");
  }
  assert.equal(api.store.completionConfirmations.length, 0);
  assert.equal(api.store.receiptArtefacts.length, 0);
  // Actual receipt bytes are mandatory: assertion-only, fabricated hash/id,
  // invalid base64, wrong magic/type and oversized uploads store nothing.
  const confirmWith = (receiptArtefact) => api.handle("POST", "/api/bookings/completion-confirmation",
    { quoteId, serviceCompleted: true, ...(receiptArtefact === undefined ? {} : { receiptArtefact }) },
    auth(salon.token));
  assert.equal(confirmWith(undefined).body.error, "RECEIPT_ARTEFACT_REQUIRED");
  assert.equal(confirmWith({ ...receiptArtefact(quoteId), sha256: "0".repeat(64) }).body.error,
    "RECEIPT_ARTEFACT_MISMATCH");
  assert.equal(confirmWith({ ...receiptArtefact(quoteId), id: "fabricated-artefact" }).body.error,
    "RECEIPT_ARTEFACT_MISMATCH");
  assert.equal(confirmWith({ fileName: "receipt.pdf", contentType: "application/pdf",
    dataBase64: "not canonical base64!" }).body.error, "RECEIPT_ARTEFACT_INVALID");
  assert.equal(confirmWith({ fileName: "receipt.pdf", contentType: "application/pdf",
    dataBase64: Buffer.from("plain assertion, not a PDF").toString("base64") }).body.error,
    "RECEIPT_ARTEFACT_INVALID");
  assert.equal(confirmWith({ fileName: "receipt.png", contentType: "application/pdf",
    dataBase64: receiptArtefact(quoteId).dataBase64 }).body.error, "RECEIPT_ARTEFACT_INVALID");
  const oversized = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(192 * 1024, 0x20)]);
  assert.equal(confirmWith({ fileName: "receipt.pdf", contentType: "application/pdf",
    dataBase64: oversized.toString("base64") }).body.error, "RECEIPT_ARTEFACT_TOO_LARGE");
  assert.equal(api.store.completionConfirmations.length, 0);
  assert.equal(api.store.receiptArtefacts.length, 0);
  // Another quote's genuine confirmation does not match this quote.
  const otherQuote = acceptedQuote(api, salon, vid);
  const otherConfirmation = confirmCompletion(api, salon, otherQuote);
  assert.equal(complete({ evidenceId: otherConfirmation.id }).body.error, "COMPLETION_EVIDENCE_MISMATCH");
  // Genuine salon confirmation: server-stamped from the quote snapshot.
  const confirmation = confirmCompletion(api, salon, quoteId);
  assert.equal(confirmation.quoteId, quoteId);
  assert.equal(confirmation.artistVendorId, vid);
  assert.equal(confirmation.guests, 4); assert.equal(confirmation.cityId, "hyderabad");
  assert.equal(confirmation.confirmedBy, salon.user.id);
  assert.equal(confirmation.source, "quote_creator_confirmation");
  assert.equal(confirmation.bookingId, `booking-${quoteId}`);
  assert.match(confirmation.receiptRef, /^sha256:[0-9a-f]{64}$/);
  assert.equal(confirmation.receiptRef, completionReceiptRef(confirmation));
  const genuineArtefact = api.store.receiptArtefacts.find((x) => x.id === confirmation.receiptArtefactId);
  assert.ok(genuineArtefact);
  assert.equal(genuineArtefact.bookingId, `booking-${quoteId}`);
  assert.equal(genuineArtefact.quoteId, quoteId);
  assert.equal(genuineArtefact.artistVendorId, vid);
  assert.equal(genuineArtefact.uploadedBy, salon.user.id);
  assert.equal(genuineArtefact.sha256, confirmation.receiptSha256);
  assert.equal(createHash("sha256").update(Buffer.from(genuineArtefact.dataBase64, "base64")).digest("hex"),
    confirmation.receiptSha256);
  assert.ok(!("dataBase64" in confirmation)); // bytes stay server-side/private
  // Re-confirming with different receipt bytes is a mismatch, not a replace.
  const differentReceipt = api.handle("POST", "/api/bookings/completion-confirmation",
    { quoteId, serviceCompleted: true, receiptArtefact: receiptArtefact(quoteId, "different receipt") },
    auth(salon.token));
  assert.equal(differentReceipt.body.error, "RECEIPT_ARTEFACT_MISMATCH");
  assert.equal(api.store.receiptArtefacts.filter((x) => x.quoteId === quoteId).length, 1);
  const dupConfirm = api.handle("POST", "/api/bookings/completion-confirmation",
    { quoteId, serviceCompleted: true, receiptArtefact: receiptArtefact(quoteId) }, auth(salon.token));
  assert.equal(dupConfirm.status, 200); assert.equal(dupConfirm.body.duplicate, true);
  assert.equal(dupConfirm.body.confirmation.id, confirmation.id);
  // Missing, altered-byte, altered-hash and mismatched-binding artefacts
  // all block completion; restoring the exact stored artefact succeeds.
  const artefactIndex = api.store.receiptArtefacts.indexOf(genuineArtefact);
  api.store.receiptArtefacts.splice(artefactIndex, 1);
  assert.equal(complete({ evidenceId: confirmation.id }).body.error, "RECEIPT_ARTEFACT_NOT_FOUND");
  api.store.receiptArtefacts.splice(artefactIndex, 0, genuineArtefact);
  const genuineBytes = genuineArtefact.dataBase64;
  genuineArtefact.dataBase64 = Buffer.from("%PDF-1.4\nAltered receipt bytes\n%%EOF\n").toString("base64");
  assert.equal(complete({ evidenceId: confirmation.id }).body.error, "RECEIPT_ARTEFACT_MISMATCH");
  genuineArtefact.dataBase64 = genuineBytes;
  const genuineSha = genuineArtefact.sha256;
  genuineArtefact.sha256 = "0".repeat(64);
  assert.equal(complete({ evidenceId: confirmation.id }).body.error, "RECEIPT_ARTEFACT_MISMATCH");
  genuineArtefact.sha256 = genuineSha;
  for (const [field, value] of [["bookingId", "booking-other"], ["quoteId", "other-quote"],
      ["artistVendorId", "someone-else"], ["uploadedBy", otherSalon.user.id]]) {
    const original = genuineArtefact[field]; genuineArtefact[field] = value;
    assert.equal(complete({ evidenceId: confirmation.id }).body.error, "RECEIPT_ARTEFACT_MISMATCH", field);
    genuineArtefact[field] = original;
  }
  assert.equal(api.store.completedBookings.length, 0);
  // Tampered server record (guest count) blocks completion.
  const stored = api.store.completionConfirmations.find((x) => x.id === confirmation.id);
  stored.guests = 99;
  assert.equal(complete({ evidenceId: confirmation.id }).body.error, "COMPLETION_EVIDENCE_MISMATCH");
  assert.equal(api.store.completedBookings.length, 0);
  stored.guests = 4;
  // Altered SHA-256 receiptRef fails recompute validation.
  const genuineReceiptRef = stored.receiptRef;
  stored.receiptRef = genuineReceiptRef.slice(0, -1) + (genuineReceiptRef.endsWith("0") ? "1" : "0");
  assert.equal(complete({ evidenceId: confirmation.id }).body.error, "COMPLETION_EVIDENCE_MISMATCH");
  assert.equal(api.store.completedBookings.length, 0);
  stored.receiptRef = genuineReceiptRef;
  // Altering a bound field (confirmedAt, still in-range) without updating
  // the digest also fails; the receipt binds booking/artist/quote.
  const genuineConfirmedAt = stored.confirmedAt;
  stored.confirmedAt = new Date(Date.parse(genuineConfirmedAt) + 1000).toISOString();
  assert.equal(complete({ evidenceId: confirmation.id }).body.error, "COMPLETION_EVIDENCE_MISMATCH");
  assert.equal(api.store.completedBookings.length, 0);
  stored.confirmedAt = genuineConfirmedAt;
  const done = complete({ evidenceId: confirmation.id });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.equal(done.body.booking.completionEvidenceId, confirmation.id);
  assert.equal(done.body.booking.receiptRef, genuineReceiptRef);
  assert.equal(done.body.booking.receiptArtefactId, genuineArtefact.id);
  assert.equal(done.body.booking.receiptSha256, genuineArtefact.sha256);
  assert.equal(done.body.booking.completionReceiptRef, genuineReceiptRef);
  assert.equal(stored.consumedByBookingId, done.body.booking.id);
  // Duplicate completion with fabricated/different evidence is refused.
  assert.equal(complete({ evidenceId: "fabricated" }).body.error, "COMPLETION_EVIDENCE_NOT_FOUND");
  assert.equal(complete({ evidenceId: otherConfirmation.id }).body.error, "COMPLETION_EVIDENCE_MISMATCH");
  // Commission re-verifies evidence: tampering after completion blocks accrual.
  stored.artistVendorId = "someone-else";
  const record = () => api.handle("POST", "/api/admin/commission/record",
    { bookingRef: done.body.booking.id, quoteId }, auth(admin.token));
  assert.equal(record().body.error, "COMPLETION_EVIDENCE_MISMATCH");
  assert.equal(api.store.commissionLedger.length, 0);
  stored.artistVendorId = vid;
  api.store.completedBookings[0].completionEvidenceId = "fabricated-evidence-id";
  assert.equal(record().body.error, "COMPLETION_EVIDENCE_NOT_FOUND");
  api.store.completedBookings[0].completionEvidenceId = confirmation.id;
  // Altered booking receiptRef / confirmation receiptRef block accrual.
  api.store.completedBookings[0].receiptRef = `sha256:${"0".repeat(64)}`;
  assert.equal(record().body.error, "COMPLETION_EVIDENCE_MISMATCH");
  api.store.completedBookings[0].receiptRef = genuineReceiptRef;
  stored.receiptRef = `sha256:${"f".repeat(64)}`;
  assert.equal(record().body.error, "COMPLETION_EVIDENCE_MISMATCH");
  stored.receiptRef = genuineReceiptRef;
  // Altered/deleted stored bytes after completion also block commission.
  genuineArtefact.dataBase64 = Buffer.from("%PDF-1.4\nTampered after completion\n%%EOF\n").toString("base64");
  assert.equal(record().body.error, "RECEIPT_ARTEFACT_MISMATCH");
  genuineArtefact.dataBase64 = genuineBytes;
  api.store.receiptArtefacts.splice(api.store.receiptArtefacts.indexOf(genuineArtefact), 1);
  assert.equal(record().body.error, "RECEIPT_ARTEFACT_NOT_FOUND");
  api.store.receiptArtefacts.push(genuineArtefact);
  assert.equal(api.store.commissionLedger.length, 0);
  const recorded = record();
  assert.equal(recorded.status, 201);
  assert.equal(recorded.body.entry.receiptRef, genuineReceiptRef);
  assert.equal(recorded.body.entry.receiptArtefactId, genuineArtefact.id);
  assert.equal(recorded.body.entry.receiptSha256, genuineArtefact.sha256);
  assert.equal(api.store.commissionLedger.length, 1);
  // Anonymous/other-salon state never exposes the confirmation record.
  assert.deepEqual(api.handle("GET", "/api/state").body.completionConfirmations, []);
  assert.deepEqual(api.handle("GET", "/api/state", {}, auth(otherSalon.token)).body.completionConfirmations, []);
  assert.ok(!JSON.stringify(api.handle("GET", "/api/state", {}, auth(admin.token)).body).includes("dataBase64"));
});

test("PR9 founding 90-day lifecycle boundaries: assignedAt inclusive, expiry exclusive, 3 free then 10%", () => {
  const DAY = 86400e3;
  const setup = (n) => { const suffix = String(n);
    const api = createApi({ env: ON });
    const admin = register(api, "admin", `admin90${suffix}@test.in`, `98166666${suffix}1`);
    const { vid } = pricedArtist(api, admin, `artist90${suffix}@test.in`, `98166666${suffix}2`);
    const salon = register(api, "salon", `salon90${suffix}@test.in`, `98166666${suffix}3`);
    return { api, admin, salon, vid };
  };
  const lifecycleAt = ({ api, admin, salon, vid }, when) => {
    const quoteId = acceptedQuote(api, salon, vid);
    const quote = api.store.quotes.find((q) => q.id === quoteId);
    quote.acceptedAt = new Date(when - 3600e3).toISOString();
    const { confirmation } = createCompletionConfirmation(api.store,
      { quoteId, serviceCompleted: true, receiptArtefact: receiptArtefact(quoteId) },
      { id: salon.user.id, role: "salon" }, ON, RuleError, new Date(when));
    const { booking } = completeBooking(api.store,
      { quoteId, serviceCompleted: true, evidenceId: confirmation.id },
      { id: admin.user.id, role: "admin" }, ON, RuleError, new Date(when));
    return recordCommission(api.store, { bookingRef: booking.id, quoteId }, ON, RuleError, new Date(when)).entry;
  };
  const assignAt = ({ api, vid }, assignedAt) => {
    api.store.vendors.get(vid).commissionTerms.acceptedAt = new Date(assignedAt - DAY).toISOString();
    const { entitlement } = assignFounding(api.store, { artistVendorId: vid }, ON, RuleError, new Date(assignedAt));
    assert.equal(Date.parse(entitlement.expiresAt) - Date.parse(entitlement.assignedAt), 90 * DAY);
    return entitlement;
  };
  const base = Date.now();
  // Day 89: three free bookings through the real lifecycle; day 90
  // exactly (expiry instant) the fourth charges 10%.
  {
    const ctx = setup(1); assignAt(ctx, base);
    for (let i = 0; i < 3; i++)
      assert.equal(lifecycleAt(ctx, base + 89 * DAY).rateBps, 0, `free booking ${i + 1} at day 89`);
    const fourth = lifecycleAt(ctx, base + 90 * DAY);
    assert.equal(fourth.rateBps, 1000); assert.equal(fourth.foundingApplied, false);
    assert.equal(ctx.api.store.commissionLedger.filter((x) => x.foundingApplied).length, 3);
  }
  // Exactly at assignedAt: free (inclusive start).
  {
    const ctx = setup(2); assignAt(ctx, base);
    assert.equal(lifecycleAt(ctx, base).rateBps, 0);
  }
  // 1ms before expiry: still free.
  {
    const ctx = setup(3); const ent = assignAt(ctx, base - 90 * DAY + 1);
    assert.equal(Date.parse(ent.expiresAt), base + 1);
    assert.equal(lifecycleAt(ctx, base).rateBps, 0);
  }
  // 1ms after expiry: charges 10%, no founding applied.
  {
    const ctx = setup(5); const ent = assignAt(ctx, base);
    const entry = lifecycleAt(ctx, Date.parse(ent.expiresAt) + 1);
    assert.equal(entry.rateBps, 1000); assert.equal(entry.foundingApplied, false);
  }
  // 1ms before assignment: no retroactive free booking.
  {
    const ctx = setup(4); assignAt(ctx, base + 1);
    const entry = lifecycleAt(ctx, base);
    assert.equal(entry.rateBps, 1000); assert.equal(entry.foundingApplied, false);
  }
});
