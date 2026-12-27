// Regression: demo availability must be keyed by the computed DEMO_DATE,
// not the literal string "DEMO_DATE" (PR #1 review bug).
import test from "node:test";
import assert from "node:assert/strict";
import { createDemoApi } from "../public/demo-engine.js";
import { createApi, DEMO_DATE } from "../src/api.js";

const SLOTS = ["10:00", "13:00", "16:00"];

test("demo engine seeds priya/neha availability under actual DEMO_DATE with 3 slots", () => {
  const state = createDemoApi().state();
  assert.equal(state.demoDate, DEMO_DATE);
  for (const artist of ["priya", "neha"]) {
    assert.deepEqual(state.availability[artist][DEMO_DATE], SLOTS, artist);
    assert.equal(state.availability[artist].DEMO_DATE, undefined, `${artist} must not have literal DEMO_DATE key`);
  }
  // Calendar reads state.availability[artist][date]; seeded date shows all slots.
  const calendarSlots = state.availability.priya[state.demoDate] || [];
  assert.deepEqual(calendarSlots, SLOTS);
});

test("demo engine accept works from seeded availability without an availability POST", () => {
  const demo = createDemoApi();
  demo.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", slot: "16:00", count: 2, pricePer: 5000 });
  const accepted = demo.handle("POST", "/api/accept", { poolId: `${DEMO_DATE}|sector 12|party-makeup`, artistId: "priya" });
  assert.equal(accepted.status, 200);
});

test("production API availability matches demo engine shape", () => {
  const state = createApi({ mode: "aws" }).state();
  for (const artist of ["priya", "neha"]) {
    assert.deepEqual(state.availability[artist][DEMO_DATE], SLOTS, artist);
    assert.equal(state.availability[artist].DEMO_DATE, undefined, artist);
  }
});
