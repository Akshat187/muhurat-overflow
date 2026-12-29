import test from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../src/api.js";
import { publicPool, findVendors, INTERNAL_VIEWER } from "../src/rules.js";

const auth = (token) => ({ authorization: `Bearer ${token}` });

function seedRealPool(api, ownerUserId) {
  api.store.vendors.set("vendor-real-salon", {
    id: "vendor-real-salon", shopName: "Real Salon", area: "Madhapur", city: "Hyderabad",
    type: "salon", workType: "party-makeup", dayRate: 9000, proofLink: "https://instagram.com/realsalon",
    status: "approved", demo: false, ownerUserId, phone: "9812345678", lat: 17.44, lng: 78.39,
  });
  api.store.vendors.set("vendor-real-artist", {
    id: "vendor-real-artist", shopName: "Real Artist", area: "Madhapur", city: "Hyderabad",
    type: "artist", workType: "party-makeup", dayRate: 4500, proofLink: "https://instagram.com/realartist",
    status: "approved", demo: false, ownerUserId: "artist-user-secret", phone: "9812345679", lat: 17.44, lng: 78.39,
  });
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
  assert.ok(body.availability.priya);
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
  assert.ok(demo.assignment === null || demo.counter === 4);
  const found = findVendors([...api.store.vendors.values()], { budget: 20000 });
  assert.ok(found.every((v) => v.ownerUserId === null));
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
    demo: false, slot: "13:00", startTime: "13:00", endTime: "14:00", count: 2, pricePer: 7777,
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
