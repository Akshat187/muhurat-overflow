import test from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../src/api.js";
import { serializeStore, restoreStore } from "../src/persistence.js";
import { storeToEntityItems, entityItemsToStore } from "../src/entity-store.js";
import { chooseSnapshotScope, isMutating } from "../src/lambda.js";
import { bpsOf, cityStatus } from "../src/city-pricing-commission.js";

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

  const mkQuote = () => {
    const q = api.handle("POST", "/api/quotes",
      { artistVendorId: vid, guests: 4, date: "2027-02-14", city: "Hyderabad", addonIds: ["lashes"] },
      auth(salon.token));
    assert.equal(q.status, 201, JSON.stringify(q.body));
    const a = api.handle("POST", "/api/quotes/accept", { quoteId: q.body.quote.id }, auth(salon.token));
    assert.equal(a.status, 200, JSON.stringify(a.body));
    return q.body.quote.id;
  };
  for (let i = 1; i <= 3; i++) {
    const r = api.handle("POST", "/api/admin/commission/record",
      { bookingRef: `booking-${i}`, quoteId: mkQuote(), serviceSubtotalPaise: 1, rateBps: 1000 },
      auth(admin.token));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.entry.rateBps, 0);
    assert.equal(r.body.entry.commissionPaise, 0);
    assert.equal(r.body.entry.serviceSubtotalPaise, 600000); // caller amount ignored
    assert.equal(r.body.entry.excludedPaise, 80000); // addons+travel excluded
  }
  assert.equal(api.store.foundingEntitlements[0].freeBookingsUsed, 3);
  const fourth = api.handle("POST", "/api/admin/commission/record",
    { bookingRef: "booking-4", quoteId: mkQuote() }, auth(admin.token));
  assert.equal(fourth.body.entry.rateBps, 1000);
  assert.equal(fourth.body.entry.commissionPaise, 60000);
  assert.equal(fourth.body.entry.artistNetServicePaise, 540000);
  // Idempotent retry: same bookingRef, no double entry / founding count.
  const retry = api.handle("POST", "/api/admin/commission/record",
    { bookingRef: "booking-4", quoteId: mkQuote() }, auth(admin.token));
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

test("PR9 founding: 10-slot cap, Hyderabad/verified/terms eligibility", () => {
  const api = createApi({ env: ON });
  const admin = register(api, "admin", "admin10@test.in", "9811111124");
  // Non-Hyderabad verified artist is not eligible.
  const pune = pricedArtist(api, admin, "pune10@test.in", "9811111125", { city: "Pune", area: "Baner" });
  const r = api.handle("POST", "/api/admin/founding/assign", { artistVendorId: pune.vid }, auth(admin.token));
  assert.equal(r.status, 422); assert.equal(r.body.error, "FOUNDING_NOT_ELIGIBLE");
  // Fill 10 slots directly, 11th eligible artist refused.
  for (let i = 0; i < 10; i++)
    api.store.foundingEntitlements.push({ id: `f${i}`, artistVendorId: `other-${i}`, slot: i + 1,
      assignedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400e3).toISOString(),
      freeBookingsTotal: 3, freeBookingsUsed: 0, status: "active" });
  const hyd = pricedArtist(api, admin, "hyd10@test.in", "9811111126");
  const full = api.handle("POST", "/api/admin/founding/assign", { artistVendorId: hyd.vid }, auth(admin.token));
  assert.equal(full.status, 422); assert.equal(full.body.error, "FOUNDING_FULL");
});

test("PR7-9 persistence: snapshot + entity round-trip, lambda scope/mutating", () => {
  const api = createApi({ env: ON });
  const admin = register(api, "admin", "adminp@test.in", "9811111127");
  const { vid } = pricedArtist(api, admin, "artistp@test.in", "9811111128");
  api.handle("POST", "/api/enquiries", { city: "Kochi", email: "e@test.in", consent: true });
  api.handle("POST", "/api/admin/founding/assign", { artistVendorId: vid }, auth(admin.token));
  const restored = restoreStore(serializeStore(api.store));
  assert.equal(restored.enquiries.length, 1);
  assert.equal(restored.foundingEntitlements.length, 1);
  const { items } = storeToEntityItems(api.store, { scope: "production" });
  const entityStore = entityItemsToStore(items);
  assert.equal(entityStore.enquiries.length, 1);
  assert.equal(entityStore.foundingEntitlements.length, 1);
  assert.equal(entityStore.vendors.get(vid).pricing.perGuestPricePaise, 150000);
  for (const p of ["/api/enquiries", "/api/city-waitlist", "/api/quotes", "/api/quotes/accept",
      "/api/profile/pricing", "/api/admin/commission/record", "/api/admin/founding/assign"])
    assert.equal(isMutating("POST", p), true, p);
  assert.equal(chooseSnapshotScope("POST", "/api/enquiries", { "x-demo-session": "x" }, {}), "production");
  assert.equal(chooseSnapshotScope("POST", "/api/quotes", { "x-demo-session": "x" }, {}), "production");
});
