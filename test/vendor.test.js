import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore, seedDemoVendors, joinVendor, reviewVendor, addBooking, publicVendor, maskPhone } from "../src/rules.js";
const app = { shopName: "Glow Studio", ownerName: "Riya", area: "Sector 12", phone: "9812345678", type: "salon", workType: "party-makeup", dayRate: 6000, proofLink: "https://www.instagram.com/glow" };
const booking = { date: "2026-12-25", area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000, customerConsent: true, _today: "2026-12-17" };
test("join vendor starts pending, phone masked, no verified badge", () => {
  const s = seedDemoVendors(createStore());
  const v = joinVendor(s, app);
  assert.equal(v.status, "pending"); assert.equal(v.verified, false);
  assert.equal(v.phoneMasked, "••••••5678"); assert.ok(!JSON.stringify(v).includes("9812345678"));
  assert.equal(maskPhone("9812345678"), "••••••5678");
});
test("pending vendor cannot add bookings; approved verified vendor can", () => {
  const s = seedDemoVendors(createStore());
  const v = joinVendor(s, app);
  assert.throws(() => addBooking(s, { ...booking, vendorId: v.id, vendor: "x" }, "k1"), /VENDOR_PENDING|pending/);
  const approved = reviewVendor(s, v.id, true);
  assert.equal(approved.status, "approved"); assert.equal(approved.verified, true);
  assert.throws(() => addBooking(s, { ...booking, vendorId: "nope" }, "kx"), /NO_VENDOR|not found/);
  const r = addBooking(s, { ...booking, vendorId: v.id }, "k2"); // no vendor name needed
  assert.equal(r.pool.bookings[0].vendor, "Glow Studio"); // name from record, not client
});
test("rejected vendor blocked; double review blocked; duplicate phone blocked", () => {
  const s = seedDemoVendors(createStore());
  const v = joinVendor(s, app);
  assert.throws(() => joinVendor(s, app), /DUPLICATE_VENDOR|already applied/);
  reviewVendor(s, v.id, false);
  assert.throws(() => addBooking(s, { ...booking, vendorId: v.id, vendor: "x" }, "k3"), /VENDOR_REJECTED|rejected/);
  assert.throws(() => reviewVendor(s, v.id, true), /ALREADY_REVIEWED|already/);
});
test("demo vendors labelled demo, never verified; join validation", () => {
  const s = seedDemoVendors(createStore());
  const demo = publicVendor(s.vendors.get("demo-salon-a"));
  assert.equal(demo.demo, true); assert.equal(demo.verified, false); assert.equal(demo.status, "demo");
  assert.throws(() => joinVendor(s, { ...app, phone: "123" }), /BAD_PHONE|10-digit/);
  assert.throws(() => joinVendor(s, { ...app, phone: "9812345679", proofLink: "instagram.com" }), /BAD_PROOF|https/);
});
