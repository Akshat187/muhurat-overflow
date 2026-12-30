// Step 3 (ChatGPT strict review): OSRM provisional travel.
// Without an OSRM road route, travel must be a conservative provisional
// estimate — never the old straight-line 25 km/h underestimate presented as
// confirmed feasible.
import test from "node:test"; import assert from "node:assert/strict";
import { createStore, seedDemoVendors, addBooking, respondAssignment, routeLegs,
  routeIsProvisional, assertRouteFeasible, provisionalTravelEstimate, normalizeTravelLeg,
  publicPool, INTERNAL_VIEWER } from "../src/rules.js";
import { automaticRouteTravelLegs, travelMatch, travelMatchAsync, providerStatus } from "../src/production.js";
import { createApi, DEMO_DATE } from "../src/api.js";

const seeded = () => { const s = createStore(); seedDemoVendors(s); return s; };

test("provisional estimate: road factor, 20 km/h cap, area uncertainty", () => {
  const salon = provisionalTravelEstimate(10, { areaFallback: false });
  assert.equal(salon.distanceKm, 13.5);            // 10 straight km -> 13.5 road km
  assert.equal(salon.straightLineKm, 10);
  assert.equal(salon.travelMins, 41);              // ceil(13.5/20*60)=41, old was 24
  assert.equal(salon.optimisticTravelMins, 24);
  assert.equal(salon.provisional, true);
  assert.equal(salon.travelConfidence, "provisional-fallback");
  const area = provisionalTravelEstimate(10, { areaFallback: true });
  assert.equal(area.travelMins, 51);               // +10 centroid uncertainty
  // Same area centroid, different salons: not 1 minute apart.
  assert.equal(provisionalTravelEstimate(0, { areaFallback: true }).travelMins, 10);
  // A caller cannot shrink the estimate with a fast planning speed.
  assert.equal(provisionalTravelEstimate(10, { speedKmh: 100 }).travelMins, 41);
});

test("routeLegs fallback legs are provisional and conservative", () => {
  const legs = routeLegs([
    { vendor: "A", vendorId: "a", area: "Banjara Hills", slot: "10:00", count: 2, durationMins: 60 },
    { vendor: "B", vendorId: "b", area: "Gachibowli", slot: "13:00", count: 2, durationMins: 60 }]);
  assert.equal(legs[0].travelSource, "area-coordinates-fallback");
  assert.equal(legs[0].provisional, true);
  assert.ok(legs[0].travelMins > legs[0].optimisticTravelMins);
  assert.ok(legs[0].distanceKm > legs[0].straightLineKm);
  assert.equal(routeIsProvisional([
    { vendor: "A", vendorId: "a", area: "Banjara Hills", slot: "10:00", count: 2, durationMins: 60 },
    { vendor: "B", vendorId: "b", area: "Gachibowli", slot: "13:00", count: 2, durationMins: 60 }]), true);
});

test("old stored fallback legs are re-inflated, new ones are not double-counted", () => {
  const old = normalizeTravelLeg({ fromVendorId: "a", toVendorId: "b", distanceKm: 10, travelMins: 24, source: "coordinates-estimate-no-live-traffic" });
  assert.equal(old.travelMins, 41);
  assert.equal(old.provisional, true);
  const fresh = provisionalTravelEstimate(10, {});
  const again = normalizeTravelLeg({ ...fresh, source: "coordinates-estimate-no-live-traffic" });
  assert.equal(again.travelMins, 41);
  const osrm = normalizeTravelLeg({ distanceKm: 5.2, travelMins: 20, source: "osrm-road-no-traffic" });
  assert.equal(osrm.travelMins, 20);
  assert.equal(osrm.provisional, false);
});

test("automatic legs: OSRM leg not provisional, OSRM-down leg provisional", async () => {
  const s = seeded();
  const bookings = [
    { vendorId: "demo-salon-a", slot: "10:00", startTime: "10:00", lat: 17.4156, lng: 78.4347, area: "Sector 12" },
    { vendorId: "demo-salon-b", slot: "13:00", startTime: "13:00", lat: 17.4239, lng: 78.4738, area: "Sector 12" }];
  const okFetch = async () => ({ ok: true, json: async () => ({ code: "Ok", routes: [{ distance: 5200, duration: 1200 }] }) });
  const osrmLegs = await automaticRouteTravelLegs(s, bookings, {}, okFetch);
  assert.equal(osrmLegs[0].source, "osrm-road-no-traffic");
  assert.equal(osrmLegs[0].provisional, false);
  assert.equal(osrmLegs[0].travelMins, 20);
  const downLegs = await automaticRouteTravelLegs(s, bookings, {}, async () => { throw new Error("down"); });
  assert.equal(downLegs[0].provisional, true);
  assert.ok(downLegs[0].travelMins > 11); // old straight-line estimate was 11 min
});

test("provisional-tight booking collects but cannot confirm at artist accept", () => {
  const s = seeded();
  const base = { date: DEMO_DATE, area: "Sector 12", category: "party-makeup", count: 2, pricePer: 5000, durationMins: 60, _today: "2026-12-20" };
  addBooking(s, { ...base, vendorId: "demo-salon-a", slot: "10:00" });
  addBooking(s, { ...base, vendorId: "demo-salon-b", slot: "13:00" });
  // Salon C at 16:00 with 30 min buffer only fits the old underestimate.
  addBooking(s, { ...base, vendorId: "demo-salon-c", slot: "16:00", bufferMins: 30 });
  const pool = [...s.pools.values()][0];
  const legs = routeLegs(pool.bookings);
  assert.ok(legs.some((l) => l.needsRouteVerification));
  assert.equal(pool.bookings.reduce((n,b)=>n+b.count,0), 6);
  assert.ok(pool.assignment?.artist?.id, "artist invited at 6/6");
  assert.throws(() => respondAssignment(s, pool.id, pool.assignment.artist.id, true),
    /ROUTE_PROVISIONAL_TOO_TIGHT|provisional conservative estimate/);
  assert.notEqual(pool.status, "confirmed");
});

test("definitely impossible provisional route is still rejected at booking", () => {
  const bookings = [
    { vendor: "A", vendorId: "a", area: "Gachibowli", slot: "10:00", count: 2, durationMins: 60 },
    { vendor: "B", vendorId: "b", area: "LB Nagar", slot: "13:00", count: 2, durationMins: 80, startTime: "12:30" }];
  assert.throws(() => assertRouteFeasible(bookings), /Route too tight/);
});

test("travelMatch is provisional; fast speedKmh cannot shrink travel", () => {
  const s = seeded();
  const stops = [
    { slot: "10:00", area: "Banjara Hills", count: 2 },
    { slot: "13:00", area: "Jubilee Hills", count: 2 }];
  const normal = travelMatch(s, { stops });
  const fast = travelMatch(s, { stops, speedKmh: 100 });
  assert.equal(normal.provisional, true);
  assert.equal(normal.feasibilityBasis, "provisional-fallback");
  assert.equal(normal.summary.provisionalLegs, 1);
  assert.equal(fast.legs[0].travelMins, normal.legs[0].travelMins);
  assert.match(normal.estimateLabel, /Provisional/);
});

test("travelMatchAsync: mixed OSRM + fallback is labelled mixed, not OSRM", async () => {
  const s = seeded();
  let call = 0;
  const fetchImpl = async () => {
    call++;
    if (call === 1) return { ok: true, json: async () => ({ code: "Ok", routes: [{ distance: 5200, duration: 1200 }] }) };
    throw new Error("osrm down for second leg");
  };
  const r = await travelMatchAsync(s, { stops: [
    { slot: "10:00", area: "Banjara Hills", count: 2 },
    { slot: "13:00", area: "Jubilee Hills", count: 2 },
    { slot: "16:00", area: "Madhapur", count: 2 }] }, {}, fetchImpl);
  assert.equal(r.legs[0].provisional, false);
  assert.equal(r.legs[1].provisional, true);
  assert.equal(r.provisional, true);
  assert.equal(r.manualEstimate, true);
  assert.equal(r.routingSource, "mixed-osrm-and-provisional-fallback");
  assert.equal(r.summary.provisionalLegs, 1);
});

test("travelMatchAsync: all-OSRM route is not provisional", async () => {
  const s = seeded();
  const fetchImpl = async () => ({ ok: true, json: async () => ({ code: "Ok", routes: [{ distance: 5200, duration: 1200 }] }) });
  const r = await travelMatchAsync(s, { stops: [
    { slot: "10:00", area: "Banjara Hills", count: 2 },
    { slot: "13:00", area: "Jubilee Hills", count: 2 }] }, {}, fetchImpl);
  assert.equal(r.provisional, false);
  assert.equal(r.routingSource, "osrm-road-no-traffic");
});

test("public serializer exposes provisional flag on stored legs", async () => {
  const api = createApi({ fetch: async () => { throw new Error("down"); } });
  const r = await api.handleAsync("POST", "/api/bookings",
    { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000, durationMins: 60, bufferMins: 30 }, {});
  assert.equal(r.status, 201);
  const stored = r.body.pool.bookings.at(-1).routeTravelLegs;
  assert.ok(stored.length >= 1);
  assert.ok(stored.every((l) => l.provisional === true));
  const pool = [...api.store.pools.values()][0];
  const pub = publicPool(pool, undefined, INTERNAL_VIEWER);
  assert.ok(pub.routeLegs.every((l) => l.provisional === true));
});

test("provider status labels the fallback provisional", () => {
  const status = providerStatus({});
  assert.equal(status.routing.provisionalFallback, true);
  assert.match(status.routing.label, /provisional/);
});
