import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStore, seedDemoVendors, addBooking, cancelBooking, publicPool } from "../src/rules.js";

const base = { date: "2026-12-25", area: "Sector 12", category: "party-makeup", _today: "2026-12-17" };
function seeded() {
  const s = seedDemoVendors(createStore());
  addBooking(s, { ...base, vendorId: "demo-salon-a", vendor: "A", slot: "10:00", count: 2, pricePer: 5000 }, "a");
  addBooking(s, { ...base, vendorId: "demo-salon-b", vendor: "B", slot: "13:00", count: 2, pricePer: 5000 }, "b");
  return s;
}

test("split by bookings, not revenue, still sums to guarantee", () => {
  const s = seeded();
  const r = addBooking(s, { ...base, vendorId: "demo-salon-c", vendor: "C", slot: "16:00", count: 2, pricePer: 10000 }, "c");
  const split = r.pool.assignment.split;
  assert.equal(split.reduce((n, x) => n + x.feeShare, 0), 4500);
  assert.deepEqual(split.map((x) => x.feeShare), [1500, 1500, 1500], "₹750/booking even if one salon charges more");
  assert.equal(split[0].feeShare, split[1].feeShare);
});

test("leave pool before 6/6 frees seats; after 6/6 blocked", () => {
  const s = seeded();
  const poolId = [...s.pools.keys()][0];
  const after = cancelBooking(s, poolId, "demo-salon-a");
  assert.equal(after.counter, 2);
  assert.equal(after.seatsLeft, 4);
  assert.ok(after.openSlots.includes("10:00"));
  assert.throws(() => cancelBooking(s, poolId, "demo-salon-a"), /No booking/);
  const s2 = seeded();
  addBooking(s2, { ...base, vendorId: "demo-salon-c", vendor: "C", slot: "16:00", count: 2, pricePer: 5000 }, "c");
  assert.throws(() => cancelBooking(s2, [...s2.pools.keys()][0], "demo-salon-a"), /already reached 6\/6/);
});

test("public pool exposes cutoff, open slots, timeline", () => {
  const s = seeded();
  const p = publicPool([...s.pools.values()][0]);
  assert.equal(p.cutoffAt.slice(0, 10), "2026-12-23");
  assert.deepEqual(p.openSlots, ["16:00"]);
  assert.deepEqual(p.timeline, ["open", "assigned", "confirmed"]);
});

test("UI: timeline, share invite, leave, shortlist compare, health", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  for (const id of ["timeline", "cutoffNote", "shareBtn", "leaveBtn", "compareBox", "shareShortlistBtn"])
    assert.ok(html.includes(id), id);
  assert.ok(js.includes("inviteText") && js.includes("data-shortlist") && js.includes("/api/bookings/cancel"));
  assert.ok(server.includes("/healthz") && server.includes("content-security-policy") && server.includes("BAD_JSON"));
});
