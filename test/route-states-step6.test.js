import test from "node:test";
import assert from "node:assert/strict";
import { createApi, DEMO_DATE } from "../src/api.js";
import { createDemoApi } from "../public/demo-engine.js";
import { ROUTE_STATES, canRouteTransition, assertRouteTransition, deriveRouteState } from "../src/lifecycle.js";
import { STRINGS } from "../public/i18n.js";

const fill = (api) => api.handle("POST", "/api/bookings", {
  vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12",
  category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 });

test("step6: route lifecycle collecting -> invited -> backup -> pending fee -> confirmed", () => {
  const api = createApi({ mode: "test" });
  assert.equal(api.state().pools[0].routeState, "collecting");
  fill(api);
  let p = api.state().pools[0];
  assert.equal(p.routeState, "invited");
  assert.equal(p.assignment.routeState, "invited");
  api.handle("POST", "/api/reject", { poolId: p.id, artistId: "priya" });
  p = api.state().pools[0];
  assert.equal(p.routeState, "backup_invited");
  api.handle("POST", "/api/accept", { poolId: p.id, artistId: "neha" });
  p = api.state().pools[0];
  assert.equal(p.routeState, "accepted_pending_fee_approval");
  api.handle("POST", "/api/approve-fee", { poolId: p.id });
  p = api.state().pools[0];
  assert.equal(p.routeState, "confirmed");
  const hist = p.assignment.routeHistory.map((x) => x.to);
  assert.ok(hist.includes("backup_invited") && hist.at(-1) === "confirmed");
  // Snapshot restore keeps the state, never upgrades/downgrades it.
  const restored = createApi({ snapshot: api.snapshot(), mode: "test" });
  assert.equal(restored.state().pools[0].routeState, "confirmed");
});

test("step6: illegal transitions are rejected; terminal states explicit", () => {
  assert.equal(canRouteTransition("confirmed", "collecting"), false);
  assert.equal(canRouteTransition("collecting", "confirmed"), false);
  assert.throws(() => assertRouteTransition("confirmed", "invited"),
    (e) => e.code === "INVALID_ROUTE_TRANSITION");
  assert.equal(deriveRouteState({ status: "unfilled", assignment: null }), "unfilled");
  assert.equal(deriveRouteState({ status: "cancelled", assignment: null }), "cancelled");
  assert.equal(deriveRouteState({ status: "released", assignment: null }), "released");
  for (const lang of ["en", "hi"])
    for (const st of ROUTE_STATES) assert.ok(STRINGS[lang].routeStates[st], `${lang}.${st}`);
});

test("step6: demo engine mirrors routeState", () => {
  const demo = createDemoApi();
  assert.equal(demo.state().pools[0].routeState, "collecting");
  demo.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE,
    area: "Sector 12", slot: "16:00", count: 2, pricePer: 5000 });
  assert.equal(demo.state().pools[0].routeState, "invited");
  const poolId = demo.state().pools[0].id;
  demo.handle("POST", "/api/reject", { poolId, artistId: "priya" });
  assert.equal(demo.state().pools[0].routeState, "backup_invited");
});
