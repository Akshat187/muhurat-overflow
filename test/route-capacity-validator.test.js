import test from "node:test";
import assert from "node:assert/strict";
import { validateRouteCapacity } from "../src/route-validator.js";
import { createStore, routeLegs, assertRouteCapacity, eligibleArtists } from "../src/rules.js";

const stop = (vendor, slot, count = 2, durationMins = 60) =>
  ({ vendor, vendorId: vendor, slot, startTime: slot, count, durationMins, area: "Madhapur", lat: 17.4483, lng: 78.3915, coordSource: "salon-coordinates" });
const route = [stop("A", "10:00"), stop("B", "13:00"), stop("C", "16:00")];
const cfg = { threshold: 6, slotCapacity: 2 };

test("feasible 2+2+2 route passes with metrics", () => {
  const r = validateRouteCapacity({ bookings: route, legs: routeLegs(route),
    artistProfile: { maxGuestsPerDay: 6, guestsPerHour: 1, guestMinutes: 60, workingHoursPerDay: 10, teamSize: 1 },
    ...cfg, maxSalons: 3 });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.metrics.totalGuests, 6);
  assert.equal(r.metrics.salonCount, 3);
});

test("pool, slot and salon caps enforced", () => {
  const over = [...route, stop("D", "16:00", 1)];
  const r = validateRouteCapacity({ bookings: over, legs: [], ...cfg, maxSalons: 3 });
  assert.ok(r.errors.some((e) => e.code === "OVER_THRESHOLD"));
  assert.ok(r.errors.some((e) => e.code === "SLOT_FULL"));
  assert.ok(r.errors.some((e) => e.code === "POOL_SALON_LIMIT"));
});

test("overlap and unknown location rejected", () => {
  const overlap = [stop("A", "10:00"), stop("B", "10:00", 1)];
  assert.ok(validateRouteCapacity({ bookings: overlap, legs: [] })
    .errors.some((e) => e.code === "ROUTE_OVERLAP"));
  const r = validateRouteCapacity({ bookings: route,
    legs: [{ fromVendor: "A", toVendor: "B", travelMins: null, needsManualVerification: true }] });
  assert.ok(r.errors.some((e) => e.code === "ROUTE_LOCATION_UNKNOWN"));
});

test("artist declared capacity enforced: guests, rate, guest time, hours", () => {
  const base = { bookings: route, legs: routeLegs(route), ...cfg, maxSalons: 3 };
  assert.ok(validateRouteCapacity({ ...base, artistProfile: { maxGuestsPerDay: 4 } })
    .errors.some((e) => e.code === "ARTIST_CAPACITY_EXCEEDED"));
  assert.ok(validateRouteCapacity({ ...base, artistProfile: { guestsPerHour: 0.5 } })
    .errors.some((e) => e.code === "ARTIST_RATE_EXCEEDED"));
  assert.ok(validateRouteCapacity({ ...base, artistProfile: { guestMinutes: 90, teamSize: 1 } })
    .errors.some((e) => e.code === "ARTIST_GUEST_TIME_TOO_SHORT"));
  assert.ok(validateRouteCapacity({ ...base, artistProfile: { workingHoursPerDay: 4 } })
    .errors.some((e) => e.code === "ARTIST_WORKING_HOURS_EXCEEDED"));
  assert.throws(() => assertRouteCapacity(route, { cfg, artistProfile: { maxGuestsPerDay: 4 } }),
    (e) => e.code === "ARTIST_CAPACITY_EXCEEDED");
});

test("undeclared capacity is a warning, never silent proof", () => {
  const r = validateRouteCapacity({ bookings: route, legs: routeLegs(route), ...cfg, maxSalons: 3 });
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => w.code === "CAPACITY_UNDECLARED"));
});

test("provisional tight leg: booking warns, confirm rejects", () => {
  const legs = [{ fromVendor: "A", toVendor: "B", travelMins: 50, bufferMins: 15,
    slackMins: -10, definiteSlackMins: 5, provisional: true }];
  assert.equal(validateRouteCapacity({ bookings: route, legs, stage: "booking" }).ok, true);
  assert.ok(validateRouteCapacity({ bookings: route, legs, stage: "confirm" })
    .errors.some((e) => e.code === "ROUTE_PROVISIONAL_TOO_TIGHT"));
});

test("eligibleArtists skips over-capacity artist for next backup", () => {
  const s = createStore();
  const mk = (id, owner, rate, max) => s.vendors.set(id, { id, shopName: id, ownerName: id,
    area: "Madhapur", phone: "981234567" + id.slice(-1), type: "artist", workType: "party-makeup",
    dayRate: rate, proofLink: "https://www.instagram.com/" + id, status: "approved",
    ownerUserId: owner, artistProfile: { maxGuestsPerDay: max, guestsPerHour: 1, guestMinutes: 60, workingHoursPerDay: 10, teamSize: 1 } });
  mk("artist-1", "user-1", 3000, 4); // cheaper but cannot do 6 guests
  mk("artist-2", "user-2", 4000, 6);
  s.availability = { "user-1": { "2027-01-10": ["10:00", "13:00", "16:00"] },
                     "user-2": { "2027-01-10": ["10:00", "13:00", "16:00"] } };
  const pool = { id: "p1", date: "2027-01-10", area: "Madhapur", category: "party-makeup",
    bookings: route.map((b) => ({ ...b, vendorId: "salon-" + b.vendor, demo: false })), status: "assigned" };
  const eligible = eligibleArtists(s, pool, []);
  assert.deepEqual(eligible.map((a) => a.id), ["user-2"]);
});

test("team size counts in guests/hour pace (joinVendor semantics)", () => {
  const base = { bookings: route, legs: routeLegs(route), ...cfg, maxSalons: 3 };
  // 60 min/guest with a 3-person team = 3 guests/hour: declared 3 passes,
  // declared 2 fails. Solo pace (1/hour) must not be assumed for a team.
  assert.equal(validateRouteCapacity({ ...base,
    artistProfile: { guestsPerHour: 3, teamSize: 3 } }).ok, true);
  assert.ok(validateRouteCapacity({ ...base,
    artistProfile: { guestsPerHour: 2, teamSize: 3 } })
    .errors.some((e) => e.code === "ARTIST_RATE_EXCEEDED"));
});

test("malformed bookings and legs fail closed, never feasible", () => {
  for (const bad of [
    [{ vendor: "A", slot: "25:99", count: 2, durationMins: 60 }],
    [{ vendor: "A", slot: "10:00", count: 0, durationMins: 60 }],
    [{ vendor: "A", slot: "10:00", count: 1.5, durationMins: 60 }],
    [{ vendor: "A", slot: "10:00", count: 2, durationMins: 0 }],
    [{ slot: "10:00", count: 2, durationMins: 60 }],
    [null],
  ]) {
    const r = validateRouteCapacity({ bookings: bad, legs: [] });
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(r.errors.some((e) => e.code === "INVALID_BOOKING"));
  }
  const leg = validateRouteCapacity({ bookings: route,
    legs: [{ fromVendor: "A", toVendor: "B", travelMins: "soon", slackMins: NaN }] });
  assert.ok(leg.errors.some((e) => e.code === "ROUTE_LEG_INVALID"));
  assert.equal(validateRouteCapacity({ bookings: "nope" }).ok, false);
});

test("partially declared capacity warns; working-hours error not duplicated", () => {
  const r = validateRouteCapacity({ bookings: route, legs: routeLegs(route),
    artistProfile: { maxGuestsPerDay: 6, workingHoursPerDay: 4 }, ...cfg, maxSalons: 3 });
  assert.ok(r.warnings.some((w) => w.code === "CAPACITY_PARTIALLY_DECLARED"));
  assert.equal(r.errors.filter((e) => e.code === "ARTIST_WORKING_HOURS_EXCEEDED").length, 1);
});

test("route defect does not silently filter every artist as ineligible", () => {
  const s = createStore();
  s.vendors.set("artist-1", { id: "artist-1", shopName: "artist-1", ownerName: "artist-1",
    area: "Madhapur", phone: "9812345671", type: "artist", workType: "party-makeup",
    dayRate: 3000, proofLink: "https://www.instagram.com/artist1", status: "approved",
    ownerUserId: "user-1",
    artistProfile: { maxGuestsPerDay: 6, guestsPerHour: 1, guestMinutes: 60, workingHoursPerDay: 10, teamSize: 1 } });
  s.availability = { "user-1": { "2027-01-10": ["10:00", "13:00", "16:00"] } };
  // Overlapping stops = route defect, not this artist's capacity defect.
  const overlapping = [stop("A", "10:00"), stop("B", "10:00", 1), stop("C", "16:00")];
  const pool = { id: "p2", date: "2027-01-10", area: "Madhapur", category: "party-makeup",
    bookings: overlapping.map((b) => ({ ...b, vendorId: "salon-" + b.vendor, demo: false })),
    status: "assigned" };
  assert.deepEqual(eligibleArtists(s, pool, []).map((a) => a.id), ["user-1"]);
  // …and the defect itself still surfaces from the validator.
  assert.ok(validateRouteCapacity({ bookings: pool.bookings, legs: routeLegs(pool.bookings) })
    .errors.some((e) => e.code === "ROUTE_OVERLAP"));
});
