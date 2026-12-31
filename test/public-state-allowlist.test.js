import test from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../src/api.js";
import { publicPool, publicVendor, findVendors, isDemoPool, INTERNAL_VIEWER } from "../src/rules.js";
import { travelMatch } from "../src/production.js";

const auth = (token) => ({ authorization: `Bearer ${token}` });

function seedRealPool(api, ownerUserId) {
  api.store.vendors.set("vendor-real-salon", {
    id: "vendor-real-salon", shopName: "Real Salon", area: "Madhapur", city: "Hyderabad",
    type: "salon", workType: "party-makeup", dayRate: 9000, proofLink: "https://instagram.com/realsalon",
    status: "approved", demo: false, ownerUserId, phone: "9812345678", lat: 17.44, lng: 78.39, appliedAt: "2026-11-30T00:00:00Z", listingConsent: true, listingConsentAt: "2026-12-01T00:00:00Z", listingConsentVersion: "listing-consent-v1", verification: { state: "approved_for_listing", identityVerifiedAt: "2026-12-01T00:00:00Z", identityMethod: "video call", identityEvidenceRef: "identity-check-1", proofVerifiedAt: "2026-12-01T00:00:00Z", proofEvidenceRef: "https://instagram.com/realsalon", termsAcceptedAt: "2026-12-01T00:00:00Z", termsVersion: "vendor-terms-v1", decidedBy: "admin-1", decidedAt: "2026-12-01T00:00:00Z", history: [{action:"verify_identity",actorRole:"admin",evidenceRef:"identity-check-1"},{action:"verify_proof",actorRole:"admin",evidenceRef:"https://instagram.com/realsalon"},{action:"approve_listing",actorRole:"admin"}] },
  });
  api.store.vendors.set("vendor-real-artist", {
    id: "vendor-real-artist", shopName: "Real Artist", area: "Madhapur", city: "Hyderabad",
    type: "artist", workType: "party-makeup", dayRate: 4500, proofLink: "https://instagram.com/realartist",
    status: "approved", demo: false, ownerUserId: "artist-user-secret", phone: "9812345679", lat: 17.44, lng: 78.39, appliedAt: "2026-11-30T00:00:00Z", listingConsent: true, listingConsentAt: "2026-12-01T00:00:00Z", listingConsentVersion: "listing-consent-v1", verification: { state: "approved_for_listing", identityVerifiedAt: "2026-12-01T00:00:00Z", identityMethod: "video call", identityEvidenceRef: "identity-check-1", proofVerifiedAt: "2026-12-01T00:00:00Z", proofEvidenceRef: "https://instagram.com/realartist", termsAcceptedAt: "2026-12-01T00:00:00Z", termsVersion: "vendor-terms-v1", decidedBy: "admin-1", decidedAt: "2026-12-01T00:00:00Z", history: [{action:"verify_identity",actorRole:"admin",evidenceRef:"identity-check-1"},{action:"verify_proof",actorRole:"admin",evidenceRef:"https://instagram.com/realartist"},{action:"approve_listing",actorRole:"admin"}] },
  });
  // Server-written verification evidence (PR28 trust boundary).
  api.store.verificationEvidence ||= {};
  for (const id of ["vendor-real-salon", "vendor-real-artist"])
    api.store.verificationEvidence[id] = { status: "approved", vendorId: id, artistId: id,
      reviewerId: "admin-1", proofRefs: ["https://instagram.com/x"],
      consentAt: "2026-12-01T00:00:00Z", decidedAt: new Date().toISOString() };
  const pool = {
    id: "2099-01-01|madhapur|party-makeup", date: "2099-01-01", area: "Madhapur",
    category: "party-makeup", status: "confirmed", triggerCount: 1,
    bookings: [{
      vendor: "Real Salon", vendorId: "vendor-real-salon", ownerUserId, demo: false,
      slot: "10:00", startTime: "10:00", endTime: "11:00", count: 2, pricePer: 5000,
      durationMins: 60, bufferMins: 15, lat: 17.44, lng: 78.39, area: "Madhapur",
      customerConsent: true, customerConsentAt: "2098-12-01T00:00:00Z",
      customerConsentVersion: "customer-consent-v1", ownerCustomerId: "customer-secret",
      detail: { customerName: "Secret Customer" }, routeTravelLegs: [],
    }],
    commitments: ["vendor-real-salon"],
    ledger: [{ id: "led-1", type: "payment_simulation", vendorId: "vendor-real-salon", amount: 1500, status: "PAID_SIMULATION", internalNote: "secret" }],
    notices: [{ id: "n1", type: "pool_confirmed", message: "Confirmed", at: "2098-12-01T00:00:00Z", poolId: "x", channel: "in_app" }],
    unfilledDetails: { expiredUnverifiedPaymentIds: ["pay-secret"] },
    cancellation: { reason: "x", actorId: "admin-secret", actorRole: "admin", feePolicy: "pre_lock_free" },
    assignment: {
      status: "accepted", phase: "CONFIRMED", guaranteeFee: 4500, feeApprovalRequired: false,
      artist: { id: "artist-user-secret", userId: "artist-user-secret", vendorId: "vendor-real-artist", name: "Real Artist", area: "Madhapur", guaranteeFee: 4500 },
      route: [{ slot: "10:00", vendor: "Real Salon", vendorId: "vendor-real-salon", count: 2, lat: 17.44, lng: 78.39 }],
      split: [{ vendor: "Real Salon", vendorId: "vendor-real-salon", slot: "10:00", count: 2, revenue: 10000, feeShare: 1500, keeps: 8500 }],
      payments: [{ vendor: "Real Salon", vendorId: "vendor-real-salon", amount: 1500, status: "PENDING_SIMULATION", simulation: true }],
      feeApproval: { required: false, approved: true, previousFee: null, newFee: 4500, previousSplit: [], approvedBy: ["vendor-real-salon"] },
      rejectedBy: ["rejected-artist-secret"], timedOutBy: [],
    },
  };
  api.store.pools.set(pool.id, pool);
  api.store.availability["artist-user-secret"] = { "2099-01-01": ["10:00"] };
  api.store.trace.push({ seq: 99, at: "2098-12-01T00:00:00Z", event: "artist_accepted", tag: "rules", service: "Lambda", pool: pool.id, artist: "artist-user-secret" });
  return pool;
}

test("anonymous /api/state: real pool is aggregate-only allowlist", () => {
  const api = createApi();
  seedRealPool(api, "salon-user-secret");
  const body = api.handle("GET", "/api/state").body;
  const pool = body.pools.find((p) => p.area === "Madhapur");
  assert.equal(pool.counter, 2);
  assert.equal(pool.bookings[0].vendor, "Real Salon");
  assert.equal(pool.bookings[0].pricePer, null);
  assert.deepEqual(pool.commitments, []);
  assert.deepEqual(pool.ledger, []);
  assert.deepEqual(pool.assignment.split, []);
  assert.deepEqual(pool.assignment.payments, []);
  assert.equal(pool.assignment.artist.id, null);
  assert.equal(pool.assignment.artist.name, "Real Artist");
  assert.equal(pool.unfilledDetails, null);
  assert.equal(pool.cancellation.actorId, undefined);
  const json = JSON.stringify(body);
  for (const secret of ["salon-user-secret", "artist-user-secret", "customer-secret",
    "Secret Customer", "pay-secret", "admin-secret", "rejected-artist-secret", "9812345678"])
    assert.equal(json.includes(secret), false, `anonymous state leaked ${secret}`);
  // vendors + artists + availability + trace are allowlisted too
  assert.equal(body.vendors.find((v) => v.id === "vendor-real-salon").ownerUserId, null);
  const artist = body.artists.find((a) => a.vendorId === "vendor-real-artist");
  assert.equal(artist.id, "vendor-real-artist");
  assert.equal(artist.userId, undefined);
  assert.equal(body.availability["artist-user-secret"], undefined);
  // Explicit, non-vacuous: demo artist availability is present with slots.
  assert.deepEqual(Object.values(body.availability.priya), [["10:00", "13:00", "16:00"]]);
  const trace = body.trace.find((x) => x.seq === 99);
  assert.equal(trace.artist, undefined);
  assert.equal(trace.pool, undefined);
});

test("participant salon and admin still get full pool detail", () => {
  const api = createApi();
  const salon = api.handle("POST", "/api/auth/register", {
    role: "salon", name: "Salon Owner", email: "salon@test.in", phone: "9811111112",
    area: "Madhapur", password: "password1234",
    shopName: "Real Salon", proofLink: "https://instagram.com/realsalon2",
  }).body;
  seedRealPool(api, salon.user.id);
  const mine = api.handle("GET", "/api/state", {}, auth(salon.token)).body
    .pools.find((p) => p.area === "Madhapur");
  assert.equal(mine.bookings[0].pricePer, 5000);
  assert.equal(mine.assignment.split[0].feeShare, 1500);
  assert.deepEqual(mine.commitments, ["vendor-real-salon"]);
  assert.equal(mine.ledger.length, 1);
  assert.equal(mine.ledger[0].internalNote, undefined);
  // owner ids / customer ids are stripped even for participants
  assert.equal(JSON.stringify(mine).includes("ownerUserId"), false);
  assert.equal(JSON.stringify(mine).includes("customer-secret"), false);

  const admin = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "Admin", email: "admin2@test.in", phone: "9811111113",
    area: "Madhapur", password: "password1234",
  }).body;
  const adminPool = api.handle("GET", "/api/state", {}, auth(admin.token)).body
    .pools.find((p) => p.area === "Madhapur");
  assert.equal(adminPool.bookings[0].pricePer, 5000);
  assert.equal(adminPool.unfilledDetails.expiredUnverifiedPaymentIds[0], "pay-secret");
});

test("demo pool stays fully visible and findVendors hides ownerUserId", () => {
  const api = createApi();
  const demo = api.handle("GET", "/api/state").body.pools[0];
  assert.equal(demo.bookings[0].pricePer, 5000);
  assert.equal(demo.counter, 4);
  assert.equal(demo.bookings.length, 2);
  assert.equal(demo.assignment, null);
  const found = findVendors([...api.store.vendors.values()], { budget: 20000 });
  assert.ok(found.length > 0, "findVendors returned no vendors to check");
  for (const v of found) assert.equal(v.ownerUserId, null, `findVendors leaked ownerUserId for ${v.id}`);
  // explicit internal viewer keeps full detail; omitted viewer is anonymous
  const pool = seedRealPool(api, "salon-user-secret");
  assert.equal(publicPool(pool, undefined, INTERNAL_VIEWER).bookings[0].pricePer, 5000);
  assert.equal(publicPool(pool).bookings[0].pricePer, null);
  assert.equal(JSON.stringify(publicPool(pool, undefined, INTERNAL_VIEWER)).includes("salon-user-secret"), false);
});

test("fail-closed defaults and participant sees fee shares, not other revenue", () => {
  const api = createApi();
  const salon = api.handle("POST", "/api/auth/register", {
    role: "salon", name: "Salon Owner", email: "own@test.in", phone: "9811111114",
    area: "Madhapur", password: "password1234",
    shopName: "Real Salon", proofLink: "https://instagram.com/realsalon3",
  }).body;
  const pool = seedRealPool(api, salon.user.id);
  pool.bookings.push({ vendor: "Other Salon", vendorId: "vendor-other", ownerUserId: "other-secret",
    demo: false, slot: "13:00", startTime: "13:00", endTime: "15:00", count: 2, pricePer: 7777, durationMins: 60,
    area: "Madhapur", customerConsent: true, detail: { customerName: "Other Secret" } });
  pool.assignment.split.push({ vendor: "Other Salon", vendorId: "vendor-other", slot: "13:00", count: 2, revenue: 15554, feeShare: 1500, keeps: 14054 });
  pool.assignment.payments.push({ vendor: "Other Salon", vendorId: "vendor-other", amount: 1500, status: "PENDING_SIMULATION", simulation: true });
  pool.ledger.push({ id: "led-2", type: "payment_simulation", vendorId: "vendor-other", amount: 1500, status: "PAID_SIMULATION" });

  // Omitted viewer is anonymous, never trusted-full.
  const anon = publicPool(pool);
  assert.equal(anon.bookings[0].pricePer, null);
  assert.equal(anon.assignment.guaranteeFee, null);
  assert.deepEqual(anon.assignment.split, []);

  const mine = api.handle("GET", "/api/state", {}, auth(salon.token)).body
    .pools.find((p) => p.area === "Madhapur");
  assert.equal(mine.bookings[0].pricePer, 5000); // own booking full
  assert.equal(mine.bookings[1].pricePer, null); // other salon aggregate
  assert.equal(mine.assignment.split.length, 2); // feeShare transparency
  assert.equal(mine.assignment.split[0].revenue, 10000); // own revenue
  assert.equal(mine.assignment.split[1].revenue, undefined); // other revenue hidden
  assert.equal(mine.assignment.split[1].feeShare, 1500);
  assert.equal(JSON.stringify(mine).includes("Other Secret"), false);
  assert.equal(JSON.stringify(mine).includes("7777"), false);

  // Assigned artist: route detail, no salon price/consent/revenue.
  const artistView = publicPool(pool, undefined, { id: "artist-user-secret", role: "artist" });
  assert.equal(artistView.bookings[0].pricePer, null);
  assert.equal(artistView.bookings[0].lat, 17.44);
  assert.equal(artistView.assignment.split[0].revenue, undefined);
  assert.equal(artistView.assignment.guaranteeFee, 4500);

  pool.status = "open";
  // Mutation response is re-serialized for the actor, not internal-full.
  const committed = api.handle("POST", "/api/commit-share",
    { poolId: pool.id, vendorId: "vendor-real-salon", customerConsent: true }, auth(salon.token)).body;
  assert.equal(committed.bookings[1].pricePer, null);
  assert.equal(committed.assignment.split[1].revenue, undefined);
});

test("coordinates: exact only for owner/admin, hidden anonymously (demo too) and in findVendors", () => {
  const api = createApi();
  const salon = api.handle("POST", "/api/auth/register", {
    role: "salon", name: "Salon Owner", email: "coord@test.in", phone: "9811111115",
    area: "Madhapur", password: "password1234",
    shopName: "Real Salon", proofLink: "https://instagram.com/realsalon4",
  }).body;
  seedRealPool(api, salon.user.id);
  api.store.vendors.get("vendor-real-artist").artistProfile = {
    category: "party-makeup", guestMinutes: 60, secretField: "profile-secret",
    verifiedBadges: ["proof-checked", { bad: true }],
  };
  // Give the demo pool a real assignment route with exact coordinates, so
  // the route assertion below cannot pass vacuously on an empty route.
  const demoStorePool = [...api.store.pools.values()]
    .find((pl) => pl.bookings.length && pl.bookings.every((b) => b.demo));
  assert.notEqual(demoStorePool, undefined, "no demo pool seeded");
  demoStorePool.assignment = {
    status: "accepted", phase: "CONFIRMED", guaranteeFee: 4500, feeApprovalRequired: false,
    artist: null, split: [], payments: [], feeApproval: null, rejectedBy: [], timedOutBy: [],
    route: demoStorePool.bookings.map((b) => ({ slot: b.slot, vendor: b.vendor,
      vendorId: b.vendorId, count: b.count, lat: 17.4483, lng: 78.3915 })),
  };

  const anon = api.handle("GET", "/api/state").body;
  const anonVendor = anon.vendors.find((v) => v.id === "vendor-real-salon");
  assert.notEqual(anonVendor, undefined, "real salon missing from anonymous state");
  assert.equal(anonVendor.lat, null);
  assert.equal(anonVendor.lng, null);
  assert.equal(JSON.stringify(anon).includes("profile-secret"), false);
  const anonArtist = anon.vendors.find((v) => v.id === "vendor-real-artist");
  assert.equal(anonArtist.artistProfile.guestMinutes, 60);
  assert.deepEqual(anonArtist.artistProfile.verifiedBadges, ["proof-checked"]);
  assert.equal(anonArtist.artistProfile.secretField, undefined);
  // Demo flag is not a coordinate bypass: demo vendors/pools hide exact
  // coordinates anonymously too (area + server-side distance only).
  // Explicit per-item assertions with non-empty guards — no vacuous every().
  const demoVendors = anon.vendors.filter((v) => v.demo);
  assert.ok(demoVendors.length > 0, "no demo vendors in anonymous state to check");
  for (const v of demoVendors) {
    assert.equal(v.lat, null, `demo vendor ${v.id} leaked lat anonymously`);
    assert.equal(v.lng, null, `demo vendor ${v.id} leaked lng anonymously`);
  }
  const demoPool = anon.pools.find((pl) => pl.bookings.length && pl.bookings.every((b) => b.demo));
  assert.notEqual(demoPool, undefined, "demo pool missing from anonymous state");
  assert.ok(demoPool.bookings.length > 0, "demo pool has no bookings to check");
  for (const b of demoPool.bookings) {
    assert.equal(b.lat, null, `demo booking ${b.vendorId} leaked lat anonymously`);
    assert.equal(b.lng, null, `demo booking ${b.vendorId} leaked lng anonymously`);
  }
  assert.notEqual(demoPool.assignment, null, "demo pool assignment missing");
  assert.ok(demoPool.assignment.route.length > 0, "demo pool route is empty; assertion would be vacuous");
  assert.equal(demoPool.assignment.route.length, demoPool.bookings.length);
  for (const r of demoPool.assignment.route) {
    assert.equal(r.lat, null, `demo route stop ${r.vendorId} leaked lat anonymously`);
    assert.equal(r.lng, null, `demo route stop ${r.vendorId} leaked lng anonymously`);
  }
  // Real pool route anonymously: stops present, coordinates absent.
  const realPool = anon.pools.find((p) => p.area === "Madhapur");
  assert.notEqual(realPool, undefined, "real pool missing from anonymous state");
  assert.ok(realPool.assignment.route.length > 0, "real pool route is empty; assertion would be vacuous");
  for (const r of realPool.assignment.route) {
    assert.equal(r.lat, undefined, `real route stop ${r.vendorId} leaked lat anonymously`);
    assert.equal(r.lng, undefined, `real route stop ${r.vendorId} leaked lng anonymously`);
  }

  const found = findVendors([...api.store.vendors.values()],
    { budget: 20000, lat: 17.44, lng: 78.39 });
  const foundReal = found.find((v) => v.id === "vendor-real-salon");
  assert.equal(foundReal.lat, null);
  assert.equal(foundReal.lng, null);
  assert.equal(typeof foundReal.distanceKm, "number"); // server-side distance still works

  const mine = api.handle("GET", "/api/state", {}, auth(salon.token)).body;
  assert.equal(mine.vendors.find((v) => v.id === "vendor-real-salon").lat, 17.44); // owner
  assert.equal(mine.vendors.find((v) => v.id === "vendor-real-artist").lat, null); // not owner

  const admin = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "Admin", email: "coord-admin@test.in", phone: "9811111116",
    area: "Madhapur", password: "password1234",
  }).body;
  const adminState = api.handle("GET", "/api/state", {}, auth(admin.token)).body;
  assert.equal(adminState.vendors.find((v) => v.id === "vendor-real-salon").lat, 17.44);

  // omitted viewer is anonymous for vendors too
  assert.equal(publicVendor(api.store.vendors.get("vendor-real-salon")).lat, null);
});

test("trace: empty-bookings real pool is not demo; counter/source stripped for real pools", () => {
  const api = createApi();
  seedRealPool(api, "salon-user-secret");
  const emptyPool = {
    id: "2099-02-02|madhapur|party-makeup", date: "2099-02-02", area: "Madhapur",
    category: "party-makeup", status: "open", triggerCount: 0, bookings: [],
    commitments: [], ledger: [], notices: [], assignment: null,
  };
  api.store.pools.set(emptyPool.id, emptyPool);
  assert.equal(isDemoPool(emptyPool), false);
  assert.equal(isDemoPool(null), false);
  assert.equal(isDemoPool({ bookings: [{ demo: true }] }), true);
  assert.equal(isDemoPool({ bookings: [{ demo: true }, { demo: false }] }), false);
  api.store.trace.push(
    { seq: 100, at: "2098-12-01T00:00:00Z", event: "pool_opened", pool: emptyPool.id,
      artist: "artist-user-secret", vendor: "vendor-real-salon", counter: 0, source: "real-source" },
    { seq: 101, at: "2098-12-01T00:00:00Z", event: "artist_accepted",
      pool: "2099-01-01|madhapur|party-makeup", artist: "artist-user-secret",
      counter: 2, source: "real-source" },
  );
  const anon = api.handle("GET", "/api/state").body;
  for (const seq of [100, 101]) {
    const t = anon.trace.find((x) => x.seq === seq);
    assert.equal(t.pool, undefined, `trace ${seq} leaked pool`);
    assert.equal(t.artist, undefined);
    assert.equal(t.vendor, undefined);
    assert.equal(t.counter, undefined);
    assert.equal(t.source, undefined);
  }
  assert.equal(JSON.stringify(anon).includes("real-source"), false);

  const admin = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "Admin", email: "trace-admin@test.in", phone: "9811111117",
    area: "Madhapur", password: "password1234",
  }).body;
  const adminTrace = api.handle("GET", "/api/state", {}, auth(admin.token)).body.trace;
  const entry = adminTrace.find((x) => x.seq === 100);
  assert.equal(entry.pool, emptyPool.id); // admin still sees full trace
  entry.pool = "mutated";
  assert.equal(api.store.trace.find((x) => x.seq === 100).pool, emptyPool.id); // copy, not reference
});

test("financial isolation at API level: salon own rows only, artist none, non-participant aggregate", () => {
  const api = createApi();
  const salon = api.handle("POST", "/api/auth/register", {
    role: "salon", name: "Salon Owner", email: "fin@test.in", phone: "9811111118",
    area: "Madhapur", password: "password1234",
    shopName: "Real Salon", proofLink: "https://instagram.com/realsalon5",
  }).body;
  const artist = api.handle("POST", "/api/auth/register", {
    role: "artist", name: "Real Artist", email: "fin-artist@test.in", phone: "9811111119",
    area: "Madhapur", password: "password1234",
    shopName: "Real Artist", proofLink: "https://instagram.com/realartist5", dayRate: 4500,
  }).body;
  const pool = seedRealPool(api, salon.user.id);
  pool.assignment.artist.id = artist.user.id;
  pool.bookings[0].routeTravelLegs = [{ fromVendorId: "vendor-real-salon", toVendorId: "vendor-other",
    distanceKm: 3.2, travelMins: 12, source: "osrm-road-no-traffic", secretLegField: "leg-secret" }];
  pool.bookings.push({ vendor: "Other Salon", vendorId: "vendor-other", ownerUserId: "other-secret",
    demo: false, slot: "13:00", startTime: "13:00", endTime: "15:00", count: 2, pricePer: 7777, durationMins: 60,
    area: "Madhapur", customerConsent: true });
  pool.commitments.push("vendor-other");
  pool.assignment.split.push({ vendor: "Other Salon", vendorId: "vendor-other", slot: "13:00", count: 2, revenue: 15554, feeShare: 1500, keeps: 14054 });
  pool.assignment.payments.push({ vendor: "Other Salon", vendorId: "vendor-other", amount: 1500, status: "PENDING_SIMULATION", simulation: true });
  pool.ledger.push({ id: "led-2", type: "payment_simulation", vendorId: "vendor-other", amount: 1500, status: "PAID_SIMULATION" });

  const mine = api.handle("GET", "/api/state", {}, auth(salon.token)).body
    .pools.find((p) => p.area === "Madhapur");
  assert.deepEqual(mine.assignment.payments.map((p) => p.vendorId), ["vendor-real-salon"]);
  assert.deepEqual(mine.ledger.map((l) => l.vendorId), ["vendor-real-salon"]);
  assert.deepEqual(mine.commitments, ["vendor-real-salon"]);
  assert.equal(mine.commitmentsCount, 2);
  assert.equal(mine.bookings[0].routeTravelLegs[0].travelMins, 12);
  assert.equal(mine.bookings[0].routeTravelLegs[0].secretLegField, undefined);
  assert.equal(JSON.stringify(mine).includes("leg-secret"), false);

  const artistView = api.handle("GET", "/api/state", {}, auth(artist.token)).body
    .pools.find((p) => p.area === "Madhapur");
  assert.deepEqual(artistView.assignment.payments, []);
  assert.deepEqual(artistView.ledger, []);
  assert.deepEqual(artistView.commitments, []);
  assert.equal(artistView.commitmentsCount, 2);
  assert.equal(artistView.bookings[0].pricePer, null);
  assert.equal(artistView.bookings[0].lat, 17.44); // route detail for assigned artist
  assert.equal(artistView.assignment.guaranteeFee, 4500);
  assert.equal(artistView.assignment.split[0].revenue, undefined);

  const outsider = api.handle("POST", "/api/auth/register", {
    role: "salon", name: "Outsider", email: "fin-out@test.in", phone: "9811111120",
    area: "Kondapur", password: "password1234",
    shopName: "Outsider Salon", proofLink: "https://instagram.com/outsider5",
  }).body;
  const outView = api.handle("GET", "/api/state", {}, auth(outsider.token)).body
    .pools.find((p) => p.area === "Madhapur");
  assert.deepEqual(outView.assignment.payments, []);
  assert.deepEqual(outView.ledger, []);
  assert.deepEqual(outView.commitments, []);
  assert.deepEqual(outView.assignment.split, []);
  assert.equal(outView.bookings[0].pricePer, null);

  // Mutation response isolation (commit-share re-serialized for actor).
  pool.status = "open";
  const committed = api.handle("POST", "/api/commit-share",
    { poolId: pool.id, vendorId: "vendor-real-salon", customerConsent: true }, auth(salon.token)).body;
  assert.deepEqual(committed.assignment.payments.map((p) => p.vendorId), ["vendor-real-salon"]);
  assert.deepEqual(committed.ledger.map((l) => l.vendorId), ["vendor-real-salon"]);
  assert.deepEqual(committed.commitments, ["vendor-real-salon"]);
});

test("travelMatch returns vendor id, never artist account id", () => {
  const api = createApi();
  seedRealPool(api, "salon-user-secret");
  const r = travelMatch(api.store, { stops: [
    { slot: "10:00", area: "Madhapur", vendor: "Real Salon", vendorId: "vendor-real-salon" },
    { slot: "13:00", area: "Madhapur", vendor: "Other", vendorId: "vendor-other" },
  ] });
  const match = r.artists.find((a) => a.vendorId === "vendor-real-artist");
  assert.notEqual(match, undefined, "travelMatch returned no match for vendor-real-artist");
  assert.equal(match.artistId, "vendor-real-artist");
  assert.equal(JSON.stringify(r).includes("artist-user-secret"), false);
});

test("mutation responses are re-serialized: bookings, pay-simulation, cancel, vendor join, accept, reject", () => {
  const api = createApi();
  const salon = api.handle("POST", "/api/auth/register", {
    role: "salon", name: "Salon Owner", email: "mut@test.in", phone: "9811111121",
    area: "Madhapur", password: "password1234",
    shopName: "Real Salon", proofLink: "https://instagram.com/realsalon6",
  }).body;
  const pool = seedRealPool(api, salon.user.id);
  pool.bookings.push({ vendor: "Other Salon", vendorId: "vendor-other", ownerUserId: "other-secret",
    ownerCustomerId: "other-customer-secret",
    demo: false, slot: "13:00", startTime: "13:00", endTime: "15:00", count: 2, pricePer: 7777, durationMins: 60,
    area: "Madhapur", customerConsent: true, customerConsentAt: "2098-12-02T00:00:00Z",
    customerConsentVersion: "customer-consent-v1",
    detail: { customerName: "Other Secret" } });
  pool.assignment.split.push({ vendor: "Other Salon", vendorId: "vendor-other", slot: "13:00", count: 2, revenue: 15554, feeShare: 1500, keeps: 14054 });
  pool.assignment.payments.push({ vendor: "Other Salon", vendorId: "vendor-other", amount: 1500, status: "PENDING_SIMULATION", simulation: true });
  pool.ledger.push({ id: "led-2", type: "payment_simulation", vendorId: "vendor-other", amount: 1500, status: "PAID_SIMULATION" });
  const noLeak = (body, label) => {
    const json = JSON.stringify(body);
    for (const secret of ["other-secret", "other-customer-secret", "Other Secret", "7777", "15554", "customer-secret"])
      assert.equal(json.includes(secret), false, `${label} leaked ${secret}`);
  };
  // Explicit field-level redaction (ChatGPT round 4): a renamed or newly
  // added leaking field must fail by name, not slip past string-absence
  // checks. Every sensitive field on a non-own booking is absent/null.
  const assertBookingRedacted = (booking, label) => {
    assert.notEqual(booking, undefined, `${label}: booking missing, assertions would be vacuous`);
    assert.equal(booking.ownerUserId, undefined, `${label}: ownerUserId present`);
    assert.equal(booking.ownerCustomerId, undefined, `${label}: ownerCustomerId present`);
    assert.equal(booking.detail, undefined, `${label}: detail present`);
    assert.equal(booking.customerConsent, undefined, `${label}: customerConsent present`);
    assert.equal(booking.customerConsentAt, undefined, `${label}: customerConsentAt present`);
    assert.equal(booking.customerConsentVersion, undefined, `${label}: customerConsentVersion present`);
    assert.equal(booking.pricePer, null, `${label}: pricePer not null`);
    assert.equal(booking.consentSlipText, null, `${label}: consentSlipText not null`);
  };
  // Other salon's money rows: split keeps only the fairness feeShare (for
  // participants) with revenue/keeps absent; payment/ledger rows for the
  // other salon are absent entirely (own rows only, artist: none).
  const assertOtherMoneyHidden = (poolView, label, { ownVendorId = null } = {}) => {
    assert.notEqual(poolView, undefined, `${label}: pool view missing`);
    const otherSplit = (poolView.assignment?.split || [])
      .find((x) => x.vendorId === "vendor-other");
    if (otherSplit) {
      assert.equal(otherSplit.revenue, undefined, `${label}: other revenue present`);
      assert.equal(otherSplit.keeps, undefined, `${label}: other keeps present`);
      assert.equal(otherSplit.feeShare, 1500, `${label}: other feeShare should stay visible`);
    }
    // Every payment/ledger row present belongs to the viewer (or none).
    for (const [kind, rows] of [["payment", poolView.assignment?.payments || []],
      ["ledger", poolView.ledger || []]])
      for (const row of rows)
        assert.equal(row.vendorId, ownVendorId,
          `${label}: ${kind} row for ${row.vendorId} leaked`);
  };

  // pay-simulation mutation: own payment row only
  const paid = api.handle("POST", "/api/pay-simulation",
    { poolId: pool.id, vendorId: "vendor-real-salon" }, auth(salon.token)).body;
  assert.deepEqual(paid.assignment.payments.map((x) => x.vendorId), ["vendor-real-salon"]);
  assertBookingRedacted(paid.bookings.find((b) => b.vendorId === "vendor-other"), "pay-simulation other");
  assertOtherMoneyHidden(paid, "pay-simulation", { ownVendorId: "vendor-real-salon" });
  // Own booking: price/consent visible to its owner, ids/detail never.
  const ownPaid = paid.bookings.find((b) => b.vendorId === "vendor-real-salon");
  assert.equal(ownPaid.pricePer, 5000);
  assert.equal(ownPaid.customerConsent, true);
  assert.equal(ownPaid.ownerUserId, undefined);
  assert.equal(ownPaid.ownerCustomerId, undefined);
  assert.equal(ownPaid.detail, undefined);
  noLeak(paid, "pay-simulation");

  // bookings mutation into a fresh open pool containing another salon
  const open = { id: "2099-03-03|madhapur|party-makeup", date: "2099-03-03", area: "Madhapur",
    category: "party-makeup", status: "open", triggerCount: 0,
    // Money/commitment rows for BOTH salons so the bookings + cancel
    // assertions below are non-vacuous: other-salon rows exist in the
    // fixture and must be filtered out of every mutation response.
    commitments: ["vendor-real-salon", "vendor-other"],
    ledger: [
      { id: "led-open-own", type: "payment_simulation", vendorId: "vendor-real-salon", amount: 1500, status: "PAID_SIMULATION" },
      { id: "led-open-other", type: "payment_simulation", vendorId: "vendor-other", amount: 1500, status: "PAID_SIMULATION" },
    ],
    notices: [],
    assignment: { status: "awaiting_accept", guaranteeFee: 4500, baselineFee: 4500,
      artist: { id: "artist-secret-id", name: "Artist", area: "Madhapur", guaranteeFee: 4500 },
      route: [],
      split: [
        { vendor: "Real Salon", vendorId: "vendor-real-salon", slot: "10:00", count: 2, revenue: 10000, feeShare: 1500, keeps: 8500 },
        { vendor: "Other Salon", vendorId: "vendor-other", slot: "13:00", count: 2, revenue: 15554, feeShare: 1500, keeps: 14054 },
      ],
      payments: [
        { vendor: "Real Salon", vendorId: "vendor-real-salon", amount: 1500, status: "PENDING_SIMULATION", simulation: true },
        { vendor: "Other Salon", vendorId: "vendor-other", amount: 1500, status: "PENDING_SIMULATION", simulation: true },
      ] },
    bookings: [{ vendor: "Other Salon", vendorId: "vendor-other", ownerUserId: "other-secret",
      ownerCustomerId: "other-customer-secret",
      demo: false, slot: "13:00", startTime: "13:00", endTime: "15:00", count: 2, pricePer: 7777, durationMins: 60,
      area: "Madhapur", customerConsent: true, customerConsentAt: "2098-12-02T00:00:00Z",
      customerConsentVersion: "customer-consent-v1",
      detail: { customerName: "Other Secret" } }] };
  api.store.pools.set(open.id, open);
  api.store.vendors.get("vendor-real-salon").ownerUserId = salon.user.id;
  const booked = api.handle("POST", "/api/bookings", {
    vendorId: "vendor-real-salon", date: "2099-03-03", area: "Madhapur", category: "party-makeup", slot: "10:00",
    count: 2, pricePer: 5000, customerConsent: true,
  }, auth(salon.token));
  assert.equal(booked.status, 201);
  const other = booked.body.pool.bookings.find((b) => b.vendorId === "vendor-other");
  assertBookingRedacted(other, "bookings other");
  assertOtherMoneyHidden(booked.body.pool, "bookings", { ownVendorId: "vendor-real-salon" });
  // Non-vacuous: fixture had own+other rows; only own payment/ledger and
  // own commitment survive, other split row keeps feeShare only.
  assert.deepEqual(booked.body.pool.assignment.payments.map((x) => x.vendorId), ["vendor-real-salon"]);
  assert.deepEqual(booked.body.pool.ledger.map((x) => x.vendorId), ["vendor-real-salon"]);
  assert.deepEqual(booked.body.pool.commitments, ["vendor-real-salon"]);
  assert.equal(booked.body.pool.commitmentsCount, 2);
  assert.notEqual(booked.body.pool.assignment.split.find((x) => x.vendorId === "vendor-other"), undefined);
  noLeak(booked.body, "bookings");

  // cancel-booking mutation response: explicit field-level assertions on
  // the remaining other-salon booking in both pool and embedded state.
  const cancelled = api.handle("POST", "/api/bookings/cancel",
    { poolId: open.id, vendorId: "vendor-real-salon" }, auth(salon.token)).body;
  assertBookingRedacted(
    cancelled.pool.bookings.find((b) => b.vendorId === "vendor-other"), "bookings/cancel other");
  assertOtherMoneyHidden(cancelled.pool, "bookings/cancel");
  // After cancelling its only booking the salon is no longer a
  // participant: fixture money rows must all disappear (not merely be
  // absent from an empty fixture), split rows and artist fee included.
  assert.deepEqual(cancelled.pool.assignment.payments, []);
  assert.deepEqual(cancelled.pool.ledger, []);
  assert.deepEqual(cancelled.pool.assignment.split, []);
  assert.deepEqual(cancelled.pool.commitments, []);
  // Own commitment removed by cancel; other salon's stays counted, hidden.
  assert.equal(cancelled.pool.commitmentsCount, 1);
  assert.equal(cancelled.pool.assignment.guaranteeFee, null);
  assert.equal(cancelled.pool.assignment.artist.id, null);
  const cancelledStatePool = cancelled.state.pools.find((p) => p.id === open.id);
  assertBookingRedacted(
    cancelledStatePool.bookings.find((b) => b.vendorId === "vendor-other"),
    "bookings/cancel state other");
  noLeak(cancelled, "bookings/cancel");

  // anonymous vendor-join mutation: no owner id, no exact coordinates echoed
  const joined = api.handle("POST", "/api/vendors", {
    shopName: "Anon Salon", ownerName: "Anon Owner", area: "Madhapur", phone: "9811111122",
    type: "salon", workType: "party-makeup", proofLink: "https://instagram.com/anonsalon",
    lat: 17.44, lng: 78.39,
  });
  assert.equal(joined.status, 201);
  assert.equal(joined.body.vendor.ownerUserId, null);
  assert.equal(joined.body.vendor.lat, null);
  assert.equal(joined.body.vendor.lng, null);

  // artist reject mutation: re-serialized, no salon price/revenue, backup id hidden
  const artist = api.handle("POST", "/api/auth/register", {
    role: "artist", name: "Real Artist", email: "mut-artist@test.in", phone: "9811111123",
    area: "Madhapur", password: "password1234",
    shopName: "Real Artist", proofLink: "https://instagram.com/realartist6", dayRate: 4500,
    artistProfile: { maxGuestsPerDay: 6, guestsPerHour: 1, guestMinutes: 60, bridalMinutes: 180, teamSize: 1 },
  }).body;
  pool.status = "assigned";
  pool.assignment.status = "awaiting_accept";
  pool.assignment.artist.id = artist.user.id;
  api.store.availability[artist.user.id] = { [pool.date]: ["10:00", "13:00"] };
  // artist accept mutation: real /api/accept, re-serialized for the artist
  const accepted = api.handle("POST", "/api/accept",
    { poolId: pool.id, artistId: artist.user.id }, auth(artist.token));
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.status, "confirmed");
  assert.equal(accepted.body.assignment.status, "accepted");
  // Artist view: EVERY salon booking field-redacted by name, no money rows.
  assert.ok(accepted.body.bookings.length >= 2, "accept: bookings missing");
  for (const b of accepted.body.bookings)
    assertBookingRedacted(b, `accept ${b.vendorId}`);
  assertOtherMoneyHidden(accepted.body, "accept");
  noLeak(accepted.body, "accept");

  // artist reject mutation (reset to awaiting): backup id hidden, no leaks
  pool.status = "assigned";
  pool.assignment.status = "awaiting_accept";
  const rejected = api.handle("POST", "/api/reject",
    { poolId: pool.id, artistId: artist.user.id }, auth(artist.token));
  assert.equal(rejected.status, 200);
  assert.ok(rejected.body.bookings.length >= 2, "reject: bookings missing");
  for (const b of rejected.body.bookings)
    assertBookingRedacted(b, `reject ${b.vendorId}`);
  assertOtherMoneyHidden(rejected.body, "reject");
  noLeak(rejected.body, "reject");
});
