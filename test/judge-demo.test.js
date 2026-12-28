// Judge demo features: TEST payment simulation, availability calendar,
// route feasibility, savings calculator, wow strip. No real money/maps/auth.
import test from "node:test";
import { DEMO_DATE } from "../src/api.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApi } from "../src/api.js";
import { routeFeasibility, savingsCalculator } from "../src/rules.js";
import { createDemoApi } from "../public/demo-engine.js";
import { STRINGS } from "../public/i18n.js";

const POOL = `${DEMO_DATE}|sector 12|party-makeup`;
function confirmedApi() {
  const api = createApi({ mode: "aws" });
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 }, { "x-demo-session": "11111111-1111-4111-8111-111111111111" });
  api.handle("POST", "/api/accept", { poolId: POOL, artistId: "priya" });
  return api;
}

test("payment simulation: only after CONFIRMED, PAID_SIMULATION, ledger, idempotent", () => {
  const api = createApi({ mode: "aws" });
  const early = api.handle("POST", "/api/pay-simulation", { poolId: POOL, vendorId: "demo-salon-a" });
  assert.equal(early.status, 422);
  const api2 = confirmedApi();
  assert.equal(api2.state().pools[0].status, "confirmed");
  assert.equal(api2.state().backend.payments, false);
  assert.equal(api2.state().backend.paymentSimulation, true);
  const paid = api2.handle("POST", "/api/pay-simulation", { poolId: POOL, vendorId: "demo-salon-a" });
  assert.equal(paid.status, 200);
  const payment = paid.body.assignment.payments.find((x) => x.vendorId === "demo-salon-a");
  assert.equal(payment.status, "PAID_SIMULATION");
  assert.equal(payment.amount, 1500);
  assert.equal(payment.simulation, true);
  assert.equal(paid.body.ledger.length, 1);
  assert.equal(paid.body.ledger[0].type, "payment_simulation");
  const again = api2.handle("POST", "/api/pay-simulation", { poolId: POOL, vendorId: "demo-salon-a" });
  assert.equal(again.body.ledger.length, 1, "idempotent: no second ledger entry");
  assert.ok(api2.state().trace.some((x) => x.event === "payment_simulation_paid"));
  const outsider = api2.handle("POST", "/api/pay-simulation", { poolId: POOL, vendorId: "demo-salon-x" });
  assert.equal(outsider.status, 422);
});

test("availability calendar: slot off blocks accept, backup path works", () => {
  const api = createApi({ mode: "aws" });
  const saved = api.handle("POST", "/api/availability", { artistId: "priya", date: DEMO_DATE, slots: ["10:00", "13:00"] });
  assert.equal(saved.status, 200);
  assert.deepEqual(api.state().availability.priya[DEMO_DATE], ["10:00", "13:00"]);
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 }, { "x-demo-session": "11111111-1111-4111-8111-111111111111" });
  const blocked = api.handle("POST", "/api/accept", { poolId: POOL, artistId: "priya" });
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.error, "ARTIST_UNAVAILABLE");
  const rejected = api.handle("POST", "/api/reject", { poolId: POOL, artistId: "priya" });
  assert.equal(rejected.body.assignment.artist.id, "neha");
  assert.equal(rejected.body.assignment.phase, "INVITED");
});

test("double-booking: artist CONFIRMED same date cannot accept second pool", () => {
  const api = confirmedApi();
  // Second pool same date, different area, fill to 6/6 -> confirmed Priya is
  // excluded by eligibility, backup Neha is invited instead.
  const base = { date: DEMO_DATE, area: "Sector 99", category: "party-makeup", pricePer: 5000 };
  api.handle("POST", "/api/bookings", { ...base, vendorId: "demo-salon-a", slot: "10:00", count: 2 }, { "x-demo-session": "11111111-1111-4111-8111-111111111111" });
  api.handle("POST", "/api/bookings", { ...base, vendorId: "demo-salon-b", slot: "13:00", count: 2 }, { "x-demo-session": "11111111-1111-4111-8111-111111111111" });
  api.handle("POST", "/api/bookings", { ...base, vendorId: "demo-salon-c", slot: "16:00", count: 2 }, { "x-demo-session": "11111111-1111-4111-8111-111111111111" });
  const blocked = api.handle("POST", "/api/accept", { poolId: `${DEMO_DATE}|sector 99|party-makeup`, artistId: "priya" });
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.error, "WRONG_ARTIST");
  const second = api.handle("GET", "/api/state").body.pools.find((x) => x.area === "Sector 99");
  assert.equal(second.assignment.artist.id, "neha");
});

test("route feasibility: manual estimate, feasible and too-tight cases", () => {
  const ok = routeFeasibility({ counts: [2, 2, 2], durationMins: 60, distancesKm: [3, 3] });
  assert.equal(ok.feasible, true);
  assert.equal(ok.manualEstimate, true);
  assert.equal(ok.legs[0].workMins, 120);
  assert.equal(ok.legs[0].travelMins, 8);
  assert.equal(ok.legs[0].slackMins, 37);
  const tight = routeFeasibility({ counts: [2, 2, 2], durationMins: 90, distancesKm: [10, 10] });
  assert.equal(tight.feasible, false);
  assert.ok(tight.legs[0].slackMins < 0);
});

test("savings calculator: alone vs pool numbers", () => {
  const r = savingsCalculator({ bookings: 2, pricePer: 5000, artistFeeAlone: 4500, poolFee: 4500 });
  assert.deepEqual(r, { revenue: 10000, aloneFee: 4500, aloneAfterFee: 5500, rejectAfter: 0, poolShare: 1500, poolAfterFee: 8500, savingVsAlone: 3000 });
});

test("demo engine parity: availability block + payment simulation", () => {
  const demo = createDemoApi();
  demo.handle("POST", "/api/availability", { artistId: "priya", date: DEMO_DATE, slots: ["10:00", "13:00"] });
  demo.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", slot: "16:00", count: 2, pricePer: 5000 }, { "x-demo-session": "11111111-1111-4111-8111-111111111111" });
  const blocked = demo.handle("POST", "/api/accept", { poolId: POOL, artistId: "priya" });
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.error, "ARTIST_UNAVAILABLE");
  demo.handle("POST", "/api/reject", { poolId: POOL, artistId: "priya" });
  demo.handle("POST", "/api/accept", { poolId: POOL, artistId: "neha" });
  demo.handle("POST", "/api/approve-fee", { poolId: POOL });
  const paid = demo.handle("POST", "/api/pay-simulation", { poolId: POOL, vendorId: "demo-salon-a" });
  assert.equal(paid.status, 200);
  assert.equal(paid.body.assignment.payments[0].status, "PAID_SIMULATION");
  assert.equal(paid.body.assignment.payments[0].amount, 1600);
  assert.equal(paid.body.ledger.length, 1);
});

test("wow strip + calculators + EN/HI strings present", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const id of ["wow-strip", "calcBtn", "routeBtn", "salonPaySim", "artistAvailability"])
    assert.ok(html.includes(id), id);
  for (const lang of ["en", "hi"])
    for (const key of ["wow1", "wow5", "paySimTitle", "availTitle", "routeCalcTitle", "savingsTitle"])
      assert.ok(STRINGS[lang][key], `${lang}.${key}`);
  assert.match(STRINGS.en.paySimNote, /No gateway, no real payment/);
  assert.equal(STRINGS.en.heroTitle, "Pool. Plan. Prosper.");
  for (const key of ["featPooling", "featVerified", "featMatching", "featPricing", "stepCompleted"])
    assert.ok(STRINGS.en[key] && STRINGS.hi[key], key);
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.match(css, /position:fixed;left:0/);
  assert.ok(html.includes("lotus") && html.includes("feature-cards"));
});
