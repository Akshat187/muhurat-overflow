import test from "node:test";
import assert from "node:assert/strict";
import { createApi, DEMO_DATE } from "../src/api.js";
import { buildAssignment, proposeBackupFee, approveRevisedFee, CATEGORIES } from "../src/rules.js";
import { STRINGS } from "../public/i18n.js";

const toBackup = (api) => {
  const poolId = api.state().pools[0].id;
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE,
    area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 });
  api.handle("POST", "/api/reject", { poolId, artistId: "priya" });
  return poolId;
};

test("step8: real artist with no rate gets amount pending, never a hardcoded fee", () => {
  const pool = { date: DEMO_DATE, area: "Hyderabad", category: "party-makeup",
    bookings: [{ vendor: "S1", vendorId: "s1", slot: "10:00", count: 2, pricePer: 5000, area: "Hyderabad" },
      { vendor: "S2", vendorId: "s2", slot: "13:00", count: 2, pricePer: 5000, area: "Hyderabad" },
      { vendor: "S3", vendorId: "s3", slot: "16:00", count: 2, pricePer: 5000, area: "Hyderabad" }] };
  const a = buildAssignment(pool, CATEGORIES["party-makeup"],
    { id: "real-artist-1", name: "Real Artist", area: "Hyderabad", guaranteeFee: 0 });
  assert.equal(a.guaranteeFee, 0);
  assert.equal(a.feeApproval.amountPending, true);
  assert.equal(a.feeApproval.proposedAmount, null);
  assert.equal(a.feeApproval.amountSource, "amount_pending_admin_supply");
  assert.equal(a.feeApproval.adminApprovalRequired, true);
  assert.equal(a.feeApprovalRequired, true);
  assert.match(a.feeApproval.pilotNote, /Pilot is free/);
});

test("step8: admin supplies amount at runtime; salons + admin must approve", () => {
  const api = createApi({ mode: "test" });
  const poolId = toBackup(api);
  // Non-admin cannot propose; bad amounts rejected; no hardcoded default.
  assert.throws(() => proposeBackupFee(api.store, poolId, 5100, {}),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => proposeBackupFee(api.store, poolId, 0, { adminId: "admin-1" }),
    (e) => e.code === "BAD_AMOUNT");
  let p = proposeBackupFee(api.store, poolId, 5100, { adminId: "admin-1" });
  assert.equal(p.assignment.guaranteeFee, 5100);
  assert.equal(p.assignment.feeApproval.amountSource, "admin_supplied_runtime");
  assert.equal(p.assignment.feeApproval.proposedAmount, 5100);
  assert.deepEqual(p.assignment.split.map((x) => x.feeShare), [1700, 1700, 1700]);
  // Simulate admin approval not yet recorded: salons alone cannot complete.
  api.store.pools.get(poolId).assignment.feeApproval.adminApprovedBy = null;
  for (const v of ["demo-salon-a", "demo-salon-b", "demo-salon-c"])
    p = approveRevisedFee(api.store, poolId, v);
  assert.equal(p.assignment.feeApproval.approved, false, "admin approval still pending");
  p = approveRevisedFee(api.store, poolId, null, { adminId: "admin-1" });
  assert.equal(p.assignment.feeApproval.approved, true);
  assert.equal(p.assignment.feeApproval.adminApproved, true);
  // Artist accept now confirms at the runtime-supplied amount.
  const r = api.handle("POST", "/api/accept", { poolId, artistId: "neha" });
  assert.equal(r.body.status, "confirmed");
  assert.equal(r.body.assignment.guaranteeFee, 5100);
});

test("step8: API propose route is admin-only; EN+HI pilot note present", () => {
  const api = createApi({ mode: "test" });
  const poolId = toBackup(api);
  const r = api.handle("POST", "/api/admin/backup-fee/propose", { poolId, amount: 5100 });
  assert.ok(r.status >= 400, `unauthenticated propose rejected (${r.status})`);
  for (const lang of ["en", "hi"]) {
    assert.match(STRINGS[lang].backupFeePilotNote, lang === "en" ? /Pilot is free/ : /पायलट/);
    assert.ok(STRINGS[lang].backupFeeAmountPending);
  }
  // Demo flow unchanged: labelled demo amount, salon approval confirms.
  const p = api.state().pools[0];
  assert.equal(p.assignment.feeApproval.amountSource, "demo_example_only");
  assert.equal(p.assignment.feeApproval.adminApprovalRequired, false);
});
