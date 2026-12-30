import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deriveSalonNextAction, SALON_JOURNEY_STEPS } from "../public/journey-state.js";
import { STRINGS } from "../public/i18n.js";

const pool = (over = {}) => ({ status: "open", counter: 4, threshold: 6,
  bookings: [{ vendorId: "s1", count: 2 }], commitments: [], assignment: null, ...over });

test("step5: one clear next action per salon state", () => {
  assert.equal(deriveSalonNextAction({ vendorStatus: "pending" }).key, "await_admin_approval");
  assert.equal(deriveSalonNextAction({ pool: null, salonId: "s1" }).key, "add_bookings");
  assert.equal(deriveSalonNextAction({ pool: pool(), salonId: "s1" }).key, "commit_share");
  assert.equal(deriveSalonNextAction({ pool: pool({ commitments: ["s1"] }), salonId: "s1" }).key, "wait_pool_fill");
  assert.equal(deriveSalonNextAction({ pool: pool({ status: "assigned", counter: 6,
    assignment: { status: "awaiting_accept", feeApprovalRequired: false } }), salonId: "s1" }).key, "wait_artist_accept");
  assert.equal(deriveSalonNextAction({ pool: pool({ status: "assigned", counter: 6,
    assignment: { status: "accepted_pending_fee_approval", feeApprovalRequired: true,
      feeApproval: { approved: false, approvedBy: [] } } }), salonId: "s1" }).key, "approve_backup_fee");
  assert.equal(deriveSalonNextAction({ pool: pool({ status: "confirmed", counter: 6 }), salonId: "s1" }).key, "pay_share");
  assert.equal(deriveSalonNextAction({ pool: pool({ status: "confirmed", counter: 6 }), salonId: "s1", paid: true }).key, "done_confirmed");
  assert.equal(deriveSalonNextAction({ pool: pool({ status: "unfilled" }), salonId: "s1" }).key, "pool_not_completed");
  assert.ok(SALON_JOURNEY_STEPS.length >= 5);
});

test("step5: EN+HI labels for every next action; form fields preserved, advanced collapsed", () => {
  const keys = ["await_admin_approval","account_rejected","add_bookings","pool_not_completed","commit_share",
    "wait_pool_fill","approve_backup_fee","wait_fee_approval_others","wait_artist_accept","pay_share","done_confirmed"];
  for (const lang of ["en", "hi"]) for (const k of keys) assert.ok(STRINGS[lang].salonNextAction[k], `${lang}.${k}`);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /id="salonNextStep"/);
  assert.match(html, /details class="advanced-timing"/);
  for (const field of ["vendorId","date","area","slot","count","pricePer","startTime","durationMins","bufferMins","lat","lng","customerConsent"])
    assert.match(html, new RegExp(`name="${field}"`), field);
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(js, /deriveSalonNextAction/);
});
