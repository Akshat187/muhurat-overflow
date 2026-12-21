import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStore, seedDemoVendors, addBooking, respondAssignment, cancelBooking,
  coordsFor, routeLegs, findVendors, joinVendor, reviewVendor } from "../src/rules.js";
import { travelMatch } from "../src/production.js";

const base = { date: "2026-12-25", category: "party-makeup", count: 2, pricePer: 5000, _today: "2026-12-20" };
const seeded = () => { const s = createStore(); seedDemoVendors(s); return s; };
const appJs = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

test("README: interval enforcement deployed 9g03ws5rdo, entity honest", () => {
  assert.match(readme, /ChatGPT P0 scheduling \(deployed 9g03ws5rdo\)/);
  assert.doesNotMatch(readme, /ChatGPT P0 scheduling \(local, not deployed\)/);
  assert.match(readme, /STORAGE_MODE=entity/); assert.match(readme, /GSI1-GSI5 and TTL/);
});

test("unknown area: no Hyderabad-centre guess, route blocked manual verification", () => {
  assert.deepEqual(coordsFor("Nowhere Nagar"), { lat: null, lng: null, source: "unknown-location" });
  assert.equal(coordsFor("Banjara Hills").source, "area-coordinates-fallback");
  const s = seeded();
  const v = joinVendor(s, { shopName: "Far Salon", ownerName: "Owner", area: "Nowhere Nagar",
    phone: "9812345678", type: "salon", dayRate: 9000, proofLink: "https://www.instagram.com/far" });
  reviewVendor(s, v.id, true);
  addBooking(s, { ...base, area: "Sector 12", vendorId: "demo-salon-a", slot: "10:00" });
  assert.throws(() => addBooking(s, { ...base, area: "Sector 12", vendorId: v.id, slot: "13:00", customerConsent: true }),
    /ROUTE_LOCATION_UNKNOWN|manual verification/);
  // With real coordinates the same salon can book.
  const s2 = seeded();
  const v2 = joinVendor(s2, { shopName: "Far Salon", ownerName: "Owner", area: "Nowhere Nagar",
    phone: "9812345679", type: "salon", dayRate: 9000, proofLink: "https://www.instagram.com/far2",
    lat: 17.4239, lng: 78.4738 });
  reviewVendor(s2, v2.id, true);
  addBooking(s2, { ...base, area: "Sector 12", vendorId: "demo-salon-a", slot: "10:00" });
  const r = addBooking(s2, { ...base, area: "Sector 12", vendorId: v2.id, slot: "13:00", customerConsent: true });
  assert.equal(r.pool.counter, 4);
  const tm = travelMatch(s, { stops: [
    { slot: "10:00", vendor: "A", area: "Sector 12", count: 2 },
    { slot: "13:00", vendor: "B", area: "Nowhere Nagar", count: 2 }] });
  assert.equal(tm.feasible, false); assert.equal(tm.legs[0].unknownDistance, true);
  assert.equal(tm.legs[0].travelMins, null); assert.equal(tm.summary.unknownLegs, 1);
});

test("route legs show latest departure time", () => {
  const legs = routeLegs([
    { slot: "10:00", count: 2, vendor: "A", vendorId: "a", area: "Banjara Hills" },
    { slot: "13:00", count: 2, vendor: "B", vendorId: "b", area: "Jubilee Hills" }]);
  assert.equal(legs[0].needsManualVerification, false);
  assert.match(legs[0].latestDepartureTime, /^\d{2}:\d{2}$/);
  assert.ok(legs[0].latestDepartureTime < "13:00");
  assert.match(appJs, /latestDepartureTime/);
});

test("find: distance sort + contact only verified real vendor for logged-in viewer", () => {
  const s = seeded();
  const v = joinVendor(s, { shopName: "Real Salon", ownerName: "Owner", area: "Banjara Hills",
    phone: "9812345678", type: "salon", dayRate: 20000, proofLink: "https://www.instagram.com/real" });
  reviewVendor(s, v.id, true);
  const anon = findVendors([...s.vendors.values()], { budget: 30000, lat: 17.4156, lng: 78.4347 });
  assert.ok(anon[0].distanceKm <= anon.at(-1).distanceKm);
  assert.ok(!JSON.stringify(anon).includes("9812345678"), "no phone publicly");
  assert.ok(anon.every((x) => !x.callHref && !x.whatsappHref));
  const logged = findVendors([...s.vendors.values()], { budget: 30000, viewerAuthenticated: true });
  const real = logged.find((x) => x.id === v.id);
  assert.equal(real.callHref, "tel:+919812345678");
  assert.equal(real.whatsappHref, "https://wa.me/919812345678");
  assert.ok(logged.filter((x) => x.demo).every((x) => !x.callHref), "demo never contactable");
  assert.match(appJs, /userCoords = \{ lat: pos\.coords\.latitude/);
  assert.match(appJs, /callHref/); assert.match(appJs, /kmAway/);
});

test("dashboard: own-pool selector + aggregates, not pools[0]", () => {
  assert.match(appJs, /selectedDashboardPoolId/);
  assert.match(appJs, /data-dashboard-pool/);
  assert.match(appJs, /salonPools\.flatMap/);
  assert.doesNotMatch(appJs, /const p = pools\[0\] \|\| null;\n  const card/);
});

test("api timeout: auth/payment 15s, loading + distinct errors", () => {
  assert.match(appJs, /longTimeout \? 25000 : 15000/);
  assert.match(appJs, /signingIn/); assert.match(appJs, /slowNetwork/);
  assert.match(appJs, /backendUnavailable/); assert.match(appJs, /invalidCredentials/);
});

test("concurrency: last seat once, duplicate idempotent, accept vs cancel", () => {
  const s = seeded();
  addBooking(s, { ...base, area: "Sector 12", vendorId: "demo-salon-a", slot: "10:00" }, "k-a");
  const dup = addBooking(s, { ...base, area: "Sector 12", vendorId: "demo-salon-a", slot: "10:00" }, "k-a");
  assert.equal(dup.duplicate, true); assert.equal(dup.pool.counter, 2);
  addBooking(s, { ...base, area: "Sector 12", vendorId: "demo-salon-b", slot: "13:00" }, "k-b");
  // Two salons race for the last 2 seats: first fills 6/6, second is rejected.
  const win = addBooking(s, { ...base, area: "Sector 12", vendorId: "demo-salon-c", slot: "16:00" }, "k-c");
  assert.equal(win.pool.counter, 6); assert.equal(win.triggered, true);
  assert.throws(() => addBooking(s, { ...base, area: "Sector 12", vendorId: "demo-salon-c", slot: "16:00" }, "k-c2"),
    /Pool is assigned|POOL_CLOSED|OVER_THRESHOLD|SLOT_FULL/);
  const pool = [...s.pools.values()][0];
  // Booking change after lock cannot break the route the artist accepts.
  assert.throws(() => cancelBooking(s, pool.id, "demo-salon-a"), /already reached 6\/6/);
  const accepted = respondAssignment(s, pool.id, "priya", true);
  assert.equal(accepted.status, "confirmed");
  const again = respondAssignment(s, pool.id, "priya", true); // duplicate accept idempotent
  assert.equal(again.status, "confirmed"); assert.equal(pool.triggerCount, 1);
});
