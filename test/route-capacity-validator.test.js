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

import { addBooking, respondAssignment, approveRevisedFee, seedDemoVendors } from "../src/rules.js";
const fullProfile = { maxGuestsPerDay: 6, guestsPerHour: 1, guestMinutes: 60, bridalMinutes: 180, workingHoursPerDay: 10, teamSize: 1 };

test("fail closed: undeclared/partial/invalid capacity blocks invite and confirm", () => {
  const base = { bookings: route, legs: routeLegs(route), ...cfg, maxSalons: 3 };
  for (const stage of ["invite", "confirm"]) {
    assert.ok(validateRouteCapacity({ ...base, stage }).errors
      .some((e) => e.code === "CAPACITY_UNDECLARED"), stage);
    assert.ok(validateRouteCapacity({ ...base, stage, artistProfile: { maxGuestsPerDay: 6 } }).errors
      .some((e) => e.code === "CAPACITY_PARTIALLY_DECLARED"), stage);
  }
  for (const bad of [{ ...fullProfile, maxGuestsPerDay: 0 }, { ...fullProfile, teamSize: 1.5 },
                     { ...fullProfile, guestsPerHour: "fast" }, { ...fullProfile, workingHoursPerDay: 99 }])
    assert.ok(validateRouteCapacity({ ...base, artistProfile: bad }).errors
      .some((e) => e.code === "CAPACITY_PROFILE_INVALID"), JSON.stringify(bad));
  // Core three declared (working hours not collected by older form) passes.
  const { workingHoursPerDay, ...core } = fullProfile;
  assert.equal(validateRouteCapacity({ ...base, stage: "confirm", artistProfile: core }).ok, true);
});

test("fail closed duration: missing/out-of-range/past-midnight never defaults to 60", () => {
  for (const bad of [{ vendor: "A", slot: "10:00", count: 2 },
                     { vendor: "A", slot: "10:00", count: 2, durationMins: null },
                     { vendor: "A", slot: "10:00", count: 2, durationMins: 10 },
                     { vendor: "A", slot: "10:00", count: 2, durationMins: 181 },
                     { vendor: "A", slot: "22:00", count: 2, durationMins: 90 }]) {
    const r = validateRouteCapacity({ bookings: [bad], legs: [] });
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(r.errors.some((e) => e.code === "INVALID_BOOKING"));
  }
  const leg = validateRouteCapacity({ bookings: route,
    legs: [{ fromVendor: "A", toVendor: "B", travelMins: -5, bufferMins: 15, slackMins: 10 }] });
  assert.ok(leg.errors.some((e) => e.code === "ROUTE_LEG_INVALID"));
});

test("bridal booking needs declared bridal minutes and enough duration", () => {
  const bridal = [{ ...stop("A", "10:00", 1, 60), detail: { serviceType: "bridal" } }];
  const noBridal = { ...fullProfile }; delete noBridal.bridalMinutes;
  assert.ok(validateRouteCapacity({ bookings: bridal, legs: [], stage: "confirm",
    artistProfile: noBridal, ...cfg, maxSalons: 3 }).errors
    .some((e) => e.code === "BRIDAL_CAPACITY_UNDECLARED"));
  assert.ok(validateRouteCapacity({ bookings: bridal, legs: [], stage: "confirm",
    artistProfile: fullProfile, ...cfg, maxSalons: 3 }).errors
    .some((e) => e.code === "ARTIST_BRIDAL_TIME_TOO_SHORT"));
  const okBridal = [{ ...stop("A", "10:00", 1, 180), bridalCount: 1 }];
  assert.equal(validateRouteCapacity({ bookings: okBridal, legs: [], stage: "confirm",
    artistProfile: fullProfile, ...cfg, maxSalons: 3 }).ok, true);
  assert.equal(validateRouteCapacity({ bookings: [{ ...stop("A", "10:00", 1, 180), bridalCount: 2 }],
    legs: [] }).ok, false);
});

test("cross-pool committed bookings count toward artist capacity and overlap", () => {
  const other = [stop("X", "10:00", 2), stop("Y", "13:00", 2)];
  const r = validateRouteCapacity({ bookings: route, legs: routeLegs(route),
    otherBookings: other, artistProfile: fullProfile, ...cfg, maxSalons: 3 });
  assert.equal(r.metrics.poolGuests, 6);
  assert.equal(r.metrics.otherGuests, 4);
  assert.ok(r.errors.some((e) => e.code === "ARTIST_CAPACITY_EXCEEDED"));
  assert.ok(r.errors.some((e) => e.code === "ROUTE_OVERLAP"));
  // Pool cap itself is not inflated by other pools.
  assert.ok(!r.errors.some((e) => e.code === "OVER_THRESHOLD"));
});

test("fee approval revalidates capacity and split before recording approval", () => {
  const s = createStore(); seedDemoVendors(s);
  const base = { date: "2026-12-25", area: "Sector 12", category: "party-makeup",
    count: 2, pricePer: 5000, _today: "2026-12-20" };
  for (const [vendorId, slot] of [["demo-salon-a", "10:00"], ["demo-salon-b", "13:00"], ["demo-salon-c", "16:00"]])
    addBooking(s, { ...base, vendorId, slot });
  const pool = [...s.pools.values()][0];
  respondAssignment(s, pool.id, "priya", false); // backup Neha, higher fee
  respondAssignment(s, pool.id, "neha", true);
  assert.equal(pool.assignment.status, "accepted_pending_fee_approval");
  // Split tampered after accept: approval must not confirm on stale split.
  const origSplit = pool.assignment.split;
  pool.assignment.split = origSplit.map((x, i) => i === 0 ? { ...x, feeShare: x.feeShare + 100 } : x);
  assert.throws(() => approveRevisedFee(s, pool.id), (e) => e.code === "FEE_SPLIT_INVALID");
  assert.equal(pool.assignment.feeApproval.approved, false);
  assert.equal(pool.status, "assigned");
  pool.assignment.split = origSplit;
  approveRevisedFee(s, pool.id);
  assert.equal(pool.status, "confirmed");
});

test("concurrency: last seats, double accept and fee approval settle exactly once", async () => {
  const s = createStore(); seedDemoVendors(s);
  const base = { date: "2026-12-25", area: "Sector 12", category: "party-makeup",
    count: 2, pricePer: 5000, _today: "2026-12-20" };
  addBooking(s, { ...base, vendorId: "demo-salon-a", slot: "10:00" });
  addBooking(s, { ...base, vendorId: "demo-salon-b", slot: "13:00" });
  // Two concurrent attempts for the final slot: exactly one lands, 6/6 once.
  const attempts = await Promise.allSettled([
    Promise.resolve().then(() => addBooking(s, { ...base, vendorId: "demo-salon-c", slot: "16:00" }, "race-1")),
    Promise.resolve().then(() => addBooking(s, { ...base, vendorId: "demo-salon-c", slot: "16:00" }, "race-2")),
  ]);
  assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 1);
  const pool = [...s.pools.values()][0];
  assert.equal(pool.bookings.reduce((n, b) => n + b.count, 0), 6);
  assert.equal(pool.triggerCount, 1);
  // Concurrent duplicate accepts are idempotent: one confirmation.
  const accepts = await Promise.allSettled([
    Promise.resolve().then(() => respondAssignment(s, pool.id, "priya", true)),
    Promise.resolve().then(() => respondAssignment(s, pool.id, "priya", true)),
  ]);
  assert.ok(accepts.every((a) => a.status === "fulfilled"));
  assert.equal(pool.status, "confirmed");
  assert.equal(s.trace.filter((t) => t.event === "assignment_confirmed").length, 1);
});

test("bridal workload survives booking storage; invalid bridal count rejected", () => {
  const s = createStore(); seedDemoVendors(s);
  addBooking(s, { vendorId: "demo-salon-a", date: "2026-12-25", area: "Sector 12",
    category: "party-makeup", slot: "10:00", count: 1, pricePer: 5000,
    durationMins: 180, bridalCount: 1, _today: "2026-12-20" });
  const stored = [...s.pools.values()][0].bookings[0];
  assert.equal(stored.detail.bridalCount, 1);
  const r = validateRouteCapacity({ bookings: [stored], legs: [], stage: "confirm",
    artistProfile: { ...fullProfile, bridalMinutes: 240 }, ...cfg, maxSalons: 3 });
  assert.equal(r.metrics.bridalGuests, 1);
  assert.equal(r.metrics.bridalWorkMins, 240); // required: 1 x declared 240, not allocated 180
  assert.ok(r.errors.some((e) => e.code === "ARTIST_BRIDAL_TIME_TOO_SHORT"));
  assert.throws(() => addBooking(s, { vendorId: "demo-salon-b", date: "2026-12-25",
    area: "Sector 12", category: "party-makeup", slot: "13:00", count: 1,
    pricePer: 5000, bridalCount: 2, _today: "2026-12-20" }),
    (e) => e.code === "BAD_BRIDAL_COUNT");
  // Mixed bridal+guest stop: guest segment still checked.
  const mixed = [{ ...stop("A", "10:00", 2, 30), bridalCount: 1 }];
  const mr = validateRouteCapacity({ bookings: mixed, legs: [], stage: "confirm",
    artistProfile: fullProfile, ...cfg, maxSalons: 3 });
  assert.ok(mr.errors.some((e) => e.code === "ARTIST_BRIDAL_TIME_TOO_SHORT"));
  assert.ok(mr.errors.some((e) => e.code === "ARTIST_GUEST_TIME_TOO_SHORT"));
});

test("cross-pool travel between pools blocks confirmation", () => {
  const poolStop = [stop("A", "10:00", 1, 60)];
  const farOther = [{ ...stop("X", "11:30", 1, 60), lat: 17.95, lng: 78.95 }];
  assert.throws(() => assertRouteCapacity(poolStop, { stage: "confirm",
    cfg, artistProfile: fullProfile, otherBookings: farOther }),
    (e) => ["ROUTE_TOO_TIGHT", "ROUTE_PROVISIONAL_TOO_TIGHT"].includes(e.code));
  // Same stop nearby with enough gap passes the travel gate.
  const nearOther = [stop("X", "13:00", 1, 60)];
  assert.equal(assertRouteCapacity(poolStop, { stage: "confirm",
    cfg, artistProfile: fullProfile, otherBookings: nearOther }).ok, true);
});

test("two-pool concurrency: same artist accepts two pools, exactly one confirms", async () => {
  const { createApi, DEMO_DATE } = await import("../src/api.js");
  const { createHandler } = await import("../src/lambda.js");
  const { commitShare } = await import("../src/rules.js");
  const api = createApi();
  const pool1 = `${DEMO_DATE}|sector 12|party-makeup`;
  commitShare(api.store, pool1, "demo-salon-a", { customerConsent: true });
  addBooking(api.store, { vendorId: "demo-salon-c", vendor: "Salon C (demo)",
    date: DEMO_DATE, area: "Sector 12", category: "party-makeup",
    slot: "16:00", count: 2, pricePer: 5000 }, "two-pool-c");
  for (const [vendorId, slot] of [["demo-salon-a", "10:00"], ["demo-salon-b", "13:00"], ["demo-salon-c", "16:00"]])
    addBooking(api.store, { vendorId, date: DEMO_DATE, area: "Madhapur",
      category: "party-makeup", slot, count: 2, pricePer: 5000 }, `two-pool2-${slot}`);
  const pool2 = `${DEMO_DATE}|madhapur|party-makeup`;
  assert.equal(api.store.pools.get(pool1).assignment.artist.id, "priya");
  assert.equal(api.store.pools.get(pool2).assignment.artist.id, "priya");
  let saved = { payload: api.snapshot(), version: 1 };
  const persistence = {
    async load() { return saved; },
    async save(payload, expected) {
      if (expected !== saved.version) {
        const e = new Error("conditional"); e.name = "ConditionalCheckFailedException"; throw e;
      }
      saved = { payload, version: saved.version + 1 };
    },
  };
  const accept = (handler, poolId) => handler({
    rawPath: "/api/accept",
    requestContext: { http: { method: "POST", sourceIp: "127.0.0.1" } },
    headers: {}, body: JSON.stringify({ poolId, artistId: "priya" }),
  }).then((r) => ({ status: r.statusCode, body: JSON.parse(r.body) }));
  const results = await Promise.all([
    accept(createHandler({ persistence, invokeBedrock: null, env: {} }), pool1),
    accept(createHandler({ persistence, invokeBedrock: null, env: {} }), pool2),
  ]);
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal(results.find((r) => r.status !== 200).body.error, "ARTIST_DOUBLE_BOOKED");
  const pools = new Map(JSON.parse(saved.payload).pools);
  const confirmed = [pool1, pool2].filter((id) => pools.get(id).status === "confirmed");
  assert.equal(confirmed.length, 1);
});

test("bridal workload formula: mixed stop total time, not per-guest duration", () => {
  // 6 guests x 90 min = 540 allocated; need 1x180 bridal + 5x60 guest = 480.
  const ok = [{ ...stop("A", "10:00", 6, 90), bridalCount: 1 }];
  assert.equal(validateRouteCapacity({ bookings: ok, legs: [], stage: "confirm",
    artistProfile: fullProfile, threshold: 6, slotCapacity: 6, maxSalons: 3 }).ok, true);
  // 6 x 60 = 360 allocated < 480 required: guest segment short.
  const short = [{ ...stop("A", "10:00", 6, 60), bridalCount: 1 }];
  const r = validateRouteCapacity({ bookings: short, legs: [], stage: "confirm",
    artistProfile: fullProfile, threshold: 6, slotCapacity: 6, maxSalons: 3 });
  assert.ok(r.errors.some((e) => e.code === "ARTIST_GUEST_TIME_TOO_SHORT"));
  assert.equal(r.metrics.bridalWorkMins, 180);
});

test("totalWorkMins includes bridal workload, not just allocated duration", () => {
  // 1 bride allocated 60 min but needs declared 180: total work is 180,
  // and a 2h working window is exceeded (60 alone would have passed).
  const bridal = [{ ...stop("A", "10:00", 1, 60), bridalCount: 1 }];
  const r = validateRouteCapacity({ bookings: bridal, legs: [], stage: "confirm",
    artistProfile: { ...fullProfile, workingHoursPerDay: 2 }, ...cfg, maxSalons: 3 });
  assert.equal(r.metrics.bridalWorkMins, 180);
  assert.equal(r.metrics.totalWorkMins, 180);
  assert.ok(r.errors.some((e) => e.code === "ARTIST_WORKING_HOURS_EXCEEDED"));
  // Mixed stop: 1x180 bridal + 5x60 guest = 480 required > 360 allocated.
  const mixed = [{ ...stop("A", "10:00", 6, 60), bridalCount: 1 }];
  const mr = validateRouteCapacity({ bookings: mixed, legs: [], stage: "confirm",
    artistProfile: fullProfile, threshold: 6, slotCapacity: 6, maxSalons: 3 });
  assert.equal(mr.metrics.totalWorkMins, 480);
  // Allocated larger than required stays allocated — bridal is included
  // once, never added on top of count*duration (540, not 540+180).
  const roomy = [{ ...stop("A", "10:00", 6, 90), bridalCount: 1 }];
  assert.equal(validateRouteCapacity({ bookings: roomy, legs: [], stage: "confirm",
    artistProfile: fullProfile, threshold: 6, slotCapacity: 6, maxSalons: 3 })
    .metrics.totalWorkMins, 540);
  // Team does not shorten one bride's elapsed time.
  assert.equal(validateRouteCapacity({ bookings: bridal, legs: [],
    artistProfile: { ...fullProfile, teamSize: 3 } }).metrics.totalWorkMins, 180);
  // Cross-pool bridal work counts too; no profile = allocated, no double count.
  const cross = validateRouteCapacity({ bookings: [stop("A", "10:00", 1, 60)], legs: [],
    otherBookings: [{ ...stop("X", "13:00", 1, 60), bridalCount: 1 }],
    artistProfile: fullProfile });
  assert.equal(cross.metrics.totalWorkMins, 60 + 180);
  assert.equal(validateRouteCapacity({ bookings: bridal, legs: [] })
    .metrics.totalWorkMins, 60);
});

test("bridal working hours: exactly at declared window passes", () => {
  // 1 bride, allocated 180 = declared bridal 180, window exactly 3h:
  // boundary is allowed (exceeded only when strictly greater).
  const bridal = [{ ...stop("A", "10:00", 1, 180), bridalCount: 1 }];
  const r = validateRouteCapacity({ bookings: bridal, legs: [], stage: "confirm",
    artistProfile: { ...fullProfile, workingHoursPerDay: 3 }, ...cfg, maxSalons: 3 });
  assert.equal(r.metrics.totalWorkMins, 180);
  assert.equal(r.errors.some((e) => e.code === "ARTIST_WORKING_HOURS_EXCEEDED"), false);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test("bridal working hours: travel+buffer on top of bridal work exceeds window", () => {
  // Same bride fits 3h alone, but 30 travel + 10 buffer makes
  // work+travel 220 > 180 window — bridal work must not hide travel.
  const bridal = [{ ...stop("A", "10:00", 1, 180), bridalCount: 1 }];
  const legs = [{ fromVendor: "A", toVendor: "B", travelMins: 30, bufferMins: 10, slackMins: 20 }];
  const r = validateRouteCapacity({ bookings: bridal, legs, stage: "confirm",
    artistProfile: { ...fullProfile, workingHoursPerDay: 3 }, ...cfg, maxSalons: 3 });
  assert.equal(r.metrics.totalWorkMins, 180);
  assert.equal(r.metrics.totalTravelMins, 40);
  assert.ok(r.errors.some((e) => e.code === "ARTIST_WORKING_HOURS_EXCEEDED"));
});
