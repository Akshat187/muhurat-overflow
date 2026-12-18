import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore, seedDemoVendors, addBooking, respondAssignment, checkCutoff, parseChat } from "../src/rules.js";
const base = { date: "2026-12-25", area: "Sector 12", category: "party-makeup", pricePer: 5000, _today: "2026-12-17" };
const seed4 = (s) => {
  seedDemoVendors(s);
  addBooking(s, { ...base, vendorId: "demo-salon-a", vendor: "Salon A (demo)", slot: "10:00", count: 2 }, "a");
  addBooking(s, { ...base, vendorId: "demo-salon-b", vendor: "Salon B (demo)", slot: "13:00", count: 2 }, "b");
};
const salonC = { ...base, vendorId: "demo-salon-c", vendor: "Salon C (demo)", slot: "16:00", count: 2 };
test("6/6 staggered trigger fires exactly once, split proportional", () => {
  const s = createStore(); seed4(s);
  const r = addBooking(s, salonC, "c");
  assert.equal(r.triggered, true); assert.equal(r.pool.counter, 6); assert.equal(r.pool.triggerCount, 1);
  assert.deepEqual(r.pool.assignment.route.map(x => x.slot), ["10:00", "13:00", "16:00"]);
  assert.deepEqual(r.pool.assignment.split.map(x => x.feeShare), [1500, 1500, 1500]);
  assert.deepEqual(r.pool.assignment.split.map(x => x.keeps), [8500, 8500, 8500]);
  assert.throws(() => addBooking(s, { ...base, vendor: "Salon D", slot: "10:00", count: 1 }, "d"), /POOL_CLOSED|Pool is/);
});
test("idempotency: double tap does not double count", () => {
  const s = createStore();
  const b = { ...base, vendor: "Salon A", slot: "10:00", count: 2 };
  addBooking(s, b, "same-key");
  const dup = addBooking(s, b, "same-key");
  assert.equal(dup.duplicate, true); assert.equal(dup.pool.counter, 2);
});
test("slot clash: one artist cannot be in two salons at 10 AM", () => {
  const s = createStore(); seed4(s);
  assert.throws(() => addBooking(s, { ...salonC, slot: "10:00", count: 1 }, "c"), /SLOT_FULL|slot full/);
});
test("reject -> backup artist auto-reassigned; both reject -> unfilled", () => {
  const s = createStore(); seed4(s);
  const r = addBooking(s, salonC, "c");
  const p2 = respondAssignment(s, r.pool.id, "priya", false);
  assert.equal(p2.assignment.artist.id, "neha"); assert.equal(p2.assignment.status, "awaiting_accept");
  const p3 = respondAssignment(s, r.pool.id, "neha", false);
  assert.equal(p3.status, "unfilled");
});
test("accept confirms pool", () => {
  const s = createStore(); seed4(s);
  const r = addBooking(s, salonC, "c");
  assert.equal(respondAssignment(s, r.pool.id, "priya", true).status, "confirmed");
});
test("cut-off: incomplete pool released 48h before date", () => {
  const s = createStore(); seed4(s);
  assert.deepEqual(checkCutoff(s, new Date("2026-12-22T00:00:00Z")), []);
  assert.equal(checkCutoff(s, new Date("2026-12-23T00:00:01Z")).length, 1);
});
test("validation: past date, bad slot, config-only category", () => {
  const s = createStore();
  assert.throws(() => addBooking(s, { ...base, vendor: "X", slot: "10:00", count: 1, date: "2026-12-01" }, "1"), /BAD_DATE|today or later/);
  assert.throws(() => addBooking(s, { ...base, vendor: "X", slot: "11:00", count: 1 }, "2"), /BAD_SLOT|Slot must/);
  assert.throws(() => addBooking(s, { ...base, vendor: "X", slot: "09:00", count: 1, category: "mehndi" }, "3"), /CATEGORY_NOT_LIVE|config-only/);
});
test("Hinglish chat parser fills form fields", () => {
  assert.deepEqual(parseChat("25 Dec 2 extra makeup Sector 12 4pm 5000 each", 2026),
    { date: "2026-12-25", category: "party-makeup", count: 2, slot: "16:00", area: "Sector 12", pricePer: 5000 });
});
