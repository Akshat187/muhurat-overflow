import test from "node:test";
import { DEMO_DATE } from "../src/api.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStore, seedDemoVendors, addBooking, respondAssignment, setAvailability, routeConflict } from "../src/rules.js";
import { createDemoApi } from "../public/demo-engine.js";

const base = { date: DEMO_DATE, area: "Sector 12", category: "party-makeup", count: 2, pricePer: 5000, _today: "2026-12-20" };
function seeded() { const s = createStore(); seedDemoVendors(s); return s; }
function pool46(s, extra = {}) {
  addBooking(s, { ...base, vendorId: "demo-salon-a", slot: "10:00", ...extra });
  addBooking(s, { ...base, vendorId: "demo-salon-b", slot: "13:00", ...extra });
}

test("TC-05 add booking enforces travel + buffer (90 min makeup blocked)", () => {
  const s = seeded(); pool46(s);
  assert.throws(() => addBooking(s, { ...base, vendorId: "demo-salon-c", slot: "16:00", startTime: "15:30", durationMins: 90, travelMins: 8 }),
    /Route too tight.*earliest possible start.*short by/);
  assert.equal([...s.pools.values()][0].bookings.length, 2);
  const ok = addBooking(s, { ...base, vendorId: "demo-salon-c", slot: "16:00", durationMins: 60, travelMins: 8 });
  assert.equal(ok.pool.counter, 6);
  assert.equal(routeConflict(ok.pool.bookings), null);
});

test("TC-05/09 accept re-checks route and throws a clear conflict", () => {
  const s = seeded(); pool46(s);
  addBooking(s, { ...base, vendorId: "demo-salon-c", slot: "16:00" });
  const pool = [...s.pools.values()][0];
  pool.bookings[0].durationMins = 90; // assumptions changed after invite
  assert.throws(() => respondAssignment(s, pool.id, "priya", true), /Route too tight/);
  assert.equal(pool.assignment.status, "awaiting_accept");
});

test("TC-08 reserved availability slot cannot be removed silently", () => {
  const s = seeded(); pool46(s);
  addBooking(s, { ...base, vendorId: "demo-salon-c", slot: "16:00" });
  assert.throws(() => setAvailability(s, "priya", DEMO_DATE, ["10:00", "16:00"]),
    /Reserved route slot cannot be removed.*Reject the route first/);
  assert.deepEqual(s.availability.priya[DEMO_DATE], ["10:00", "13:00", "16:00"]);
});

test("TC-05/08 demo engine mirrors route + reserved guards", () => {
  const demo = createDemoApi();
  const tight = demo.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", slot: "16:00", startTime: "15:30", count: 2, pricePer: 5000, date: DEMO_DATE, area: "Sector 12", durationMins: 90, travelMins: 8 });
  assert.equal(tight.status, 422); assert.match(tight.body.message, /Route too tight/);
  assert.equal(demo.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", slot: "16:00", count: 2, pricePer: 5000, date: DEMO_DATE, area: "Sector 12" }).status, 201);
  const blocked = demo.handle("POST", "/api/availability", { artistId: "priya", date: DEMO_DATE, slots: ["10:00", "16:00"] });
  assert.equal(blocked.status, 422); assert.equal(blocked.body.error, "RESERVED_SLOT_LOCKED");
});

test("TC-06/07/09/10 UI: pending guidance, role lock, error banner, human parser, reject contrast", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.match(html, /id="vendorGuidance"/);
  assert.match(app, /pending admin approval \(manual pilot verification\)\. You cannot add bookings yet/);
  assert.match(app, /No approved salon available yet/);
  assert.match(app, /function canActAsArtist/);
  assert.match(app, /Artist actions are locked: only/);
  assert.match(app, /🔒 Artist only/);
  assert.match(html, /id="artistError" role="alert"/);
  assert.match(app, /Could not accept route/);
  assert.match(app, /Read your message:/);
  assert.doesNotMatch(app, /chatRead\(JSON\.stringify/);
  assert.match(css, /button\.danger\{background:#8c2b1f;color:#fff/);
  assert.match(html, /name="durationMins"/);
  assert.doesNotMatch(html, /name="travelMins"/); assert.match(html, /Travel time: automatic/);
  assert.match(html, /Route check is enforced/);
});
