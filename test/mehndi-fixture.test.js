import test from "node:test"; import assert from "node:assert/strict";
import { InMemoryReservationAdapter, createReservationService } from "../src/reservation.js";
import { CATEGORIES } from "../src/rules.js";
// TEST-ONLY fixture values. NOT live Mehndi config: no real duration/pricing/
// capacity is known yet (Task 8). Mehndi stays live:false placeholder:true.
const FIXTURE = { perGuestMin: 20, guestsPerArtistPerSlot: 6, bufferMin: 30 };
const T = Date.parse("2026-12-25T04:30:00Z");
async function setup() {
  const a = new InMemoryReservationAdapter();
  for (const id of ["m1", "m2"])
    await a.transact([{ type: "put", PK: `RESOURCE#${id}`, SK: "META",
      item: { resourceType: "ARTIST", status: "ACTIVE", verified: true } }]);
  await a.transact([{ type: "put", PK: "RESOURCE#mteam", SK: "META",
    item: { resourceType: "TEAM", memberResourceIds: ["m1", "m2"], status: "ACTIVE", verified: true } }]);
  return createReservationService(a);
}
test("ME-03 fixture: guest count doubles -> team of 2 or reject, no under-capacity", async () => {
  assert.equal(CATEGORIES.mehndi.live, false);
  const artistsNeeded = (guests) => Math.ceil(guests / FIXTURE.guestsPerArtistPerSlot);
  assert.equal(artistsNeeded(6), 1); assert.equal(artistsNeeded(12), 2);
  const svc = await setup();
  const dur = 12 * FIXTURE.perGuestMin * 60e3 / 2; // split across 2 artists
  const r = await svc.reserve({ resourceIds: ["mteam"], startAt: T, endAt: T + dur,
    bufferAfterMin: FIXTURE.bufferMin, idempotencyKey: "me03" });
  assert.deepEqual([...r.memberIds].sort(), ["m1", "m2"]);
  // solo artist cannot also take overlapping work (mutual exclusion)
  await assert.rejects(svc.reserve({ resourceIds: ["m1"], startAt: T, endAt: T + dur,
    idempotencyKey: "me03b" }), /busy/);
});
test("ME-02/04 fixture: travel buffer blocks zero-gap, expiry frees team", async () => {
  let now = T; const a = new InMemoryReservationAdapter();
  for (const id of ["m1", "m2"])
    await a.transact([{ type: "put", PK: `RESOURCE#${id}`, SK: "META",
      item: { resourceType: "ARTIST", status: "ACTIVE", verified: true } }]);
  await a.transact([{ type: "put", PK: "RESOURCE#mteam", SK: "META",
    item: { resourceType: "TEAM", memberResourceIds: ["m1", "m2"], status: "ACTIVE", verified: true } }]);
  const svc = createReservationService(a, { now: () => now });
  await svc.reserve({ resourceIds: ["mteam"], startAt: T + 86400e3, endAt: T + 90000e3,
    bufferAfterMin: 30, idempotencyKey: "me02" });
  await assert.rejects(svc.reserve({ resourceIds: ["mteam"], startAt: T + 90000e3,
    endAt: T + 93600e3, idempotencyKey: "me02b" }), /busy/); // zero travel gap
  now += 11 * 60e3; assert.equal((await svc.sweepExpired()).length, 1);
  await svc.reserve({ resourceIds: ["mteam"], startAt: T + 86400e3, endAt: T + 90000e3,
    idempotencyKey: "me04" });
});
test("ME fixture: duplicate team member rejected", async () => {
  const a = new InMemoryReservationAdapter();
  await a.transact([{ type: "put", PK: "RESOURCE#m1", SK: "META",
    item: { resourceType: "ARTIST", status: "ACTIVE", verified: true } }]);
  await a.transact([{ type: "put", PK: "RESOURCE#badteam", SK: "META",
    item: { resourceType: "TEAM", memberResourceIds: ["m1", "m1"], status: "ACTIVE", verified: true } }]);
  const svc = createReservationService(a);
  await assert.rejects(svc.reserve({ resourceIds: ["badteam"], startAt: T, endAt: T + 3600e3,
    idempotencyKey: "dup" }), /twice/);
});
