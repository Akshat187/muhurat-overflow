import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { derivePoolStage, deriveFee, deriveSalonMoney, deriveNextAppointment, deriveArtistBlocks, deriveLedger } from "../public/classical-state.js";
import { createDemoApi } from "../public/demo-engine.js";
import { STRINGS } from "../public/i18n.js";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

const seededState = () => {
  const api = createDemoApi();
  api.handle("POST", "/api/seed", {});
  return api.handle("GET", "/api/state", {}).body;
};

test("classical V2 markers: ivory/maroon/gold/sage, pastel blocks, all surfaces", () => {
  for (const id of ["authLivePool", "salonAgenda", "artistClassical", "salonLedger", "adminLedger"])
    assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /data-classical="v2"/);
  for (const x of ["--cl-maroon:#651D32", "--cl-gold:#C49A55", "--cl-sage:#7B8972", "--cl-ivory:#FBF6EC",
    ".pastel-sage", ".pastel-rose", ".pastel-lilac", "Playfair Display", "classical-agenda-grid",
    "classical-stat-grid", "classical-steps", "classical-map-frame", "env(safe-area-inset-bottom"])
    assert.ok(css.includes(x), x);
  for (const fn of ["classicalAgendaHtml", "classicalArtistHtml", "classicalLedgerHtml", "bindClassical", "derivePoolStage"])
    assert.ok(js.includes(fn), fn);
  // EN/Hindi classical strings exist in both languages
  for (const k of ["classicalAgenda", "classicalNext", "classicalDayNumbers", "classicalLedger", "classicalCollecting", "classicalNotDue", "classicalSteps"]) {
    assert.ok(STRINGS.en[k], `en ${k}`); assert.ok(STRINGS.hi[k], `hi ${k}`);
  }
  assert.equal(STRINGS.en.classicalSteps.length, 5);
  assert.equal(STRINGS.hi.classicalSteps.length, 5);
});

test("same state 4/6: artist not invited/confirmed and payment not due everywhere", () => {
  const state = seededState();
  const pool = state.pools[0];
  assert.equal(pool.counter, 4); assert.equal(pool.threshold, 6);
  const stage = derivePoolStage(pool);
  assert.equal(stage.collecting, true);
  assert.equal(stage.artistState, "not-invited");
  assert.equal(stage.confirmed, false);
  assert.equal(stage.paymentDue, false);
  assert.equal(stage.paymentState, "not-due-collecting");
  assert.equal(stage.seatsLeft, 2);
  const fee = deriveFee(state, pool);
  assert.equal(fee, 4500); // from state artists, labelled example in UI
  const money = deriveSalonMoney(pool, fee);
  assert.equal(money.length, 2); // only real bookings, no invented Salon C row
  assert.ok(money.every((r) => r.projected), "collecting shares are projected/example");
  const ledger = deriveLedger(state, pool, fee);
  assert.equal(ledger.stage.paymentDue, false);
  assert.ok(ledger.rows.every((r) => r.status === "not_due"));
  assert.equal(ledger.verifiedTotal, 0);
  // UI copy wires the same derivation into every surface
  assert.match(js, /classicalCollecting\(stage\.counter, stage\.threshold\)/);
  assert.match(js, /authLivePool/);
  assert.match(js, /classicalLivePool\(lp\.counter, lp\.threshold/);
});

test("6/6 invited is not confirmed and not due; only confirmed is due", () => {
  const base = { counter: 6, threshold: 6, status: "assigned", bookings: [],
    assignment: { status: "awaiting_accept", artist: { id: "priya", name: "Priya" }, guaranteeFee: 4500, route: [], split: [] } };
  let stage = derivePoolStage(base);
  assert.equal(stage.artistState, "invited"); assert.equal(stage.paymentDue, false);
  stage = derivePoolStage({ ...base, assignment: { ...base.assignment, status: "accepted_pending_fee_approval" } });
  assert.equal(stage.artistState, "accepted-pending-fee"); assert.equal(stage.paymentDue, false);
  stage = derivePoolStage({ ...base, status: "confirmed", assignment: { ...base.assignment, status: "accepted" } });
  assert.equal(stage.artistState, "confirmed"); assert.equal(stage.paymentDue, true);
});

test("next appointment contact gating: login + real approved vendor only", () => {
  const pool = { area: "Sector 12", counter: 2, threshold: 6, bookings: [
    { vendorId: "real-1", vendor: "Glow Studio", slot: "10:00", startTime: "10:00", endTime: "12:00", count: 2, pricePer: 5000, area: "Banjara Hills" }] };
  const real = [{ id: "real-1", shopName: "Glow Studio", area: "Banjara Hills", status: "approved", demo: false,
    callHref: "tel:+919812345678", whatsappHref: "https://wa.me/919812345678" }];
  // Logged out: no contact even though hrefs exist in the vendor record
  let next = deriveNextAppointment(pool, real, null);
  assert.equal(next.contact, null); assert.equal(next.contactGate, "login"); assert.equal(next.area, "Banjara Hills");
  // Logged in + real approved: contact opens
  next = deriveNextAppointment(pool, real, { role: "salon" });
  assert.equal(next.contact.callHref, "tel:+919812345678");
  assert.equal(next.contact.whatsappHref, "https://wa.me/919812345678");
  // Demo vendor never contactable, even logged in with hrefs present
  next = deriveNextAppointment(pool, [{ ...real[0], demo: true, status: "demo" }], { role: "salon" });
  assert.equal(next.contact, null); assert.equal(next.contactGate, "demo");
  // Pending vendor never contactable
  next = deriveNextAppointment(pool, [{ ...real[0], status: "pending" }], { role: "admin" });
  assert.equal(next.contact, null);
});

test("artist blocks: appointment/travel/buffer from real legs; unknown stays unknown", () => {
  const state = seededState();
  const blocks = deriveArtistBlocks(state.pools[0]);
  assert.deepEqual(blocks.map((b) => b.kind), ["appointment", "travel", "appointment"]);
  const travel = blocks[1];
  assert.equal(travel.unknown, false);
  assert.ok(travel.travelMins > 0); assert.ok(travel.distanceKm > 0);
  assert.match(travel.latestDeparture, /^\d{2}:\d{2}$/);
  const unknownPool = { ...state.pools[0], routeLegs: [{ travelMins: null, distanceKm: null, needsManualVerification: true, latestDepartureTime: null }] };
  const ub = deriveArtistBlocks(unknownPool).find((b) => b.kind === "travel");
  assert.equal(ub.unknown, true); assert.equal(ub.travelMins, null); assert.equal(ub.latestDeparture, null);
  assert.match(js, /classicalTravelUncertain/);
});

test("payment ledger: clickable status expands real history/proof; labels honest", () => {
  assert.match(js, /data-pay-history/);
  assert.match(js, /aria-expanded/);
  assert.match(js, /classical-history-row/);
  assert.match(js, /Manual UPI \(not a gateway\)/);
  assert.match(js, /SIMULATED only — no money moved/);
  assert.match(js, /Screenshot is not proof/);
  const pool = { id: "p1", area: "Sector 12", date: "2026-12-25", counter: 6, threshold: 6, status: "confirmed",
    bookings: [{ vendorId: "a", vendor: "Salon A", slot: "10:00", count: 2, pricePer: 5000 }],
    assignment: { status: "accepted", artist: { id: "priya", name: "Priya" }, guaranteeFee: 4500, route: [],
      split: [{ vendorId: "a", vendor: "Salon A", feeShare: 1500, keeps: 8500, revenue: 10000 }], payments: [] } };
  const state = { payments: [{ id: "pay1", poolId: "p1", vendorId: "a", amount: 1500, provider: "manual_upi",
      status: "paid_manual_upi", utr: "123456789012", paymentReference: "POOL-P1-A", proofLink: "https://example.com/proof" }],
    payouts: [{ id: "po1", poolId: "p1", amount: 4500, status: "pending" }], refunds: [] };
  const ledger = deriveLedger(state, pool, 4500);
  assert.equal(ledger.verifiedTotal, 1500); assert.equal(ledger.verifiedCount, 1);
  assert.equal(ledger.rows[0].payment.utr, "123456789012");
  assert.equal(ledger.payout.status, "pending");
});
