import test from "node:test";
import assert from "node:assert/strict";
import { createStore, seedDemoVendors, addBooking, respondAssignment,
  approveRevisedFee, routeConflict, artistCommittedElsewhere } from "../src/rules.js";

const base = { date: "2026-12-25", category: "party-makeup", count: 2, pricePer: 5000, _today: "2026-12-20" };
function seeded() { const s = createStore(); seedDemoVendors(s); return s; }
function fillPool(s, area) {
  for (const [vendorId, slot] of [["demo-salon-a", "10:00"], ["demo-salon-b", "13:00"], ["demo-salon-c", "16:00"]])
    addBooking(s, { ...base, area, vendorId, slot });
  return [...s.pools.values()].find((p) => p.area === area);
}

test("T22 zero gap: work ending exactly at next slot start is blocked", () => {
  // 2 makeups x 90 min from 10:00 ends 13:00, next stop starts 13:00:
  // 0 min for travel + buffer, so it must never be accepted.
  const bookings = [
    { slot: "10:00", count: 2, durationMins: 90, travelMins: 0, vendor: "Salon A", vendorId: "demo-salon-a", area: "Sector 12", lat: 17.4156, lng: 78.4347 },
    { slot: "13:00", count: 2, durationMins: 90, travelMins: 0, vendor: "Salon B", vendorId: "demo-salon-b", area: "Sector 12", lat: 17.4156, lng: 78.4347 },
    { slot: "16:00", count: 2, durationMins: 90, travelMins: 0, vendor: "Salon C", vendorId: "demo-salon-c", area: "Sector 12", lat: 17.4156, lng: 78.4347 }];
  const c = routeConflict(bookings);
  assert.ok(c); assert.equal(c.fromSlot, "10:00"); assert.equal(c.slackMins, -16); // 1 min automatic travel + 15 buffer, zero gap
  // Even with zero travel declared, the 15 min buffer alone blocks zero gap.
  const s = seeded();
  addBooking(s, { ...base, area: "Sector 12", vendorId: "demo-salon-a", slot: "10:00", durationMins: 90, travelMins: 0 });
  assert.throws(
    () => addBooking(s, { ...base, area: "Sector 12", vendorId: "demo-salon-b", slot: "13:00", durationMins: 60, travelMins: 0 }),
    /Route too tight.*10:00–13:00.*earliest possible start/);
});

test("T22 occupancy: accepted-pending-fee artist cannot accept a second pool same date", () => {
  const s = seeded();
  const p1 = fillPool(s, "Sector 12");
  const p2 = fillPool(s, "Jubilee Hills");
  assert.equal(p1.assignment.artist.id, "priya");
  // Second pool invited the same artist while she was only invited (no claim yet).
  assert.equal(p2.assignment.artist.id, "priya");
  // Priya rejects pool 1 -> backup Neha (higher fee) -> Neha accepts,
  // waiting for salon fee approval. That accept claims her date.
  respondAssignment(s, p1.id, "priya", false);
  assert.equal(p1.assignment.artist.id, "neha");
  respondAssignment(s, p1.id, "neha", true);
  assert.equal(p1.assignment.status, "accepted_pending_fee_approval");
  assert.ok(artistCommittedElsewhere(s, p2, "neha"));
  // Pool 2: Priya rejects, backup would be Neha — she must NOT be invited.
  respondAssignment(s, p2.id, "priya", false);
  assert.notEqual(p2.assignment.artist?.id, "neha");
  assert.equal(p2.status, "unfilled");
  // Fee approval then confirms pool 1 only.
  approveRevisedFee(s, p1.id);
  assert.equal(p1.status, "confirmed");
});

test("T22 occupancy: fee approval cannot confirm over a committed artist", () => {
  const s = seeded();
  const p1 = fillPool(s, "Sector 12");
  const p2 = fillPool(s, "Jubilee Hills");
  respondAssignment(s, p1.id, "priya", false);          // Neha invited, fee approval needed
  respondAssignment(s, p1.id, "neha", true);            // accepted_pending_fee_approval
  // Legacy/race state: Neha somehow also confirmed on pool 2.
  p2.assignment.artist = { id: "neha", name: "Neha" };
  p2.assignment.status = "accepted"; p2.status = "confirmed";
  assert.throws(() => approveRevisedFee(s, p1.id), /ARTIST_DOUBLE_BOOKED|double-booking blocked/);
  assert.equal(p1.status, "assigned");
  assert.equal(p1.assignment.feeApproval.approved, false);
});
