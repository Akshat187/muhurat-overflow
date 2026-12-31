// Admin trust SOP (manual pilot): payout UTR required, duplicate proof
// flag, same-person salon+artist pool block, manual-pilot labels.
// No real money/KYC claimed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createApi } from "../src/api.js";
import { markPayoutPaid } from "../src/production.js";
import { createStore, eligibleArtists, joinVendor, normalizeProofLink, publicVendor, reviewVendor } from "../src/rules.js";

const admin = (api) => api.handle("POST", "/api/auth/register",
  { role: "admin", name: "Admin", email: "admin@example.com", phone: "9811111111",
    area: "Hyderabad", password: "password123" }).body;
const auth = (token) => ({ authorization: `Bearer ${token}` });

function apiWithPayout() {
  const api = createApi({ env: { MANUAL_UPI_ID: "owner@okhdfcbank" } });
  const a = admin(api);
  const pool = api.handle("GET", "/api/state").body.pools[0];
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: pool.date, area: pool.area,
    category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000, _today: "2026-12-17" });
  api.handle("POST", "/api/accept", { poolId: pool.id, artistId: "priya" });
  api.handle("POST", "/api/payments/manual-upi/submit",
    { poolId: pool.id, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, utr: "UTR123456789" }, auth(a.token));
  const payment = api.store.payments.find((x) => x.provider === "manual_upi");
  api.handle("POST", "/api/payments/manual-upi/review",
    { paymentId: payment.id, decision: "verify" }, auth(a.token));
  return { api, a, payout: api.store.payouts[0] };
}

test("payout cannot be marked paid without a real UTR", () => {
  const { api, a, payout } = apiWithPayout();
  for (const body of [{ payoutId: payout.id }, { payoutId: payout.id, reference: "manual" },
                      { payoutId: payout.id, utr: "short" }]) {
    const r = api.handle("POST", "/api/payouts/mark-paid", body, auth(a.token));
    assert.equal(r.status, 422, JSON.stringify(body));
    assert.equal(r.body.error, "PAYOUT_UTR_REQUIRED");
  }
  assert.equal(api.store.payouts[0].status, "pending_manual_payout");
});

test("payout with UTR: paid, audit last-4 only, idempotent, no UTR reuse/edit", () => {
  const { api, a, payout } = apiWithPayout();
  const paid = api.handle("POST", "/api/payouts/mark-paid",
    { payoutId: payout.id, utr: "utr-9876 543210" }, auth(a.token));
  assert.equal(paid.status, 200);
  assert.equal(paid.body.payout.status, "paid_manual");
  assert.equal(paid.body.payout.reference, "UTR9876543210");
  const entry = api.store.audit.find((x) => x.action === "payout_paid_manual");
  assert.equal(entry.details.utrLast4, "3210");
  assert.equal(JSON.stringify(entry.details).includes("UTR9876543210"), false);
  // repeat same UTR = idempotent; different UTR = append-only block
  assert.equal(api.handle("POST", "/api/payouts/mark-paid",
    { payoutId: payout.id, utr: "UTR9876543210" }, auth(a.token)).status, 200);
  const edit = api.handle("POST", "/api/payouts/mark-paid",
    { payoutId: payout.id, utr: "UTR111122223333" }, auth(a.token));
  assert.equal(edit.status, 409);
  // same UTR on another payout = duplicate block
  api.store.payouts.push({ id: "payout-99", amount: 1500, amountPaise: 1500 * 100, status: "pending_manual_payout" });
  assert.throws(() => markPayoutPaid(api.store, { id: a.user.id },
    { payoutId: "payout-99", utr: "UTR9876543210" }), /already used/);
});

test("duplicate proof link flagged for admin (normalized), rejected ignored", () => {
  const store = createStore();
  const one = joinVendor(store, { shopName: "Glow One", ownerName: "Asha", area: "Banjara Hills",
    phone: "9811111112", type: "salon", dayRate: 6000, proofLink: "https://www.instagram.com/Glow/" });
  assert.equal(one.duplicateProof, false);
  const two = joinVendor(store, { shopName: "Glow Two", ownerName: "Bina", area: "Madhapur",
    phone: "9811111113", type: "salon", dayRate: 6000, proofLink: "https://instagram.com/glow?utm=x" });
  assert.equal(two.duplicateProof, true);
  assert.equal(publicVendor(store.vendors.get(one.id), store, { role: "admin" }).duplicateProof, true);
  reviewVendor(store, two.id, false);
  assert.equal(publicVendor(store.vendors.get(one.id), store, { role: "admin" }).duplicateProof, false);
  assert.equal(normalizeProofLink("https://www.instagram.com/Glow/"), "instagram.com/glow");
});

test("verified label says manual pilot, never automated KYC", () => {
  const store = createStore();
  const v = joinVendor(store, { shopName: "Glow", ownerName: "Asha", area: "Banjara Hills",
    phone: "9811111114", type: "salon", dayRate: 6000, proofLink: "https://example.com/glow" });
  assert.equal(v.verifiedLabel, null);
  const approved = reviewVendor(store, v.id, true);
  assert.equal(approved.verified, true);
  assert.equal(approved.verifiedLabel, "Verified (manual pilot)");
});

test("same person cannot be salon + artist in same pool (owner/phone/proof)", () => {
  const store = createStore();
  const mk = (id, type, ownerUserId, phone, proofLink, dayRate = 4500) =>
    store.vendors.set(id, { id, shopName: id, ownerName: "X", area: "Banjara Hills", phone,
      type, workType: "party-makeup", dayRate, proofLink, status: "approved", demo: false, ownerUserId, artistProfile: { maxGuestsPerDay: 6, guestsPerHour: 1, guestMinutes: 60, bridalMinutes: 180, teamSize: 1 } });
  mk("salon-1", "salon", "user-1", "9811111115", "https://example.com/glowsalon");
  mk("artist-self", "artist", "user-1", "9811111116", "https://example.com/other");
  mk("artist-phone", "artist", "user-2", "9811111115", "https://example.com/other2");
  mk("artist-proof", "artist", "user-3", "9811111117", "https://www.example.com/glowsalon/");
  mk("artist-ok", "artist", "user-4", "9811111118", "https://example.com/artist-ok", 4600);
  store.availability = { "user-1": {}, "user-2": {}, "user-3": {}, "user-4": {} };
  for (const u of Object.keys(store.availability))
    store.availability[u]["2026-12-25"] = ["10:00", "13:00", "16:00"];
  const pool = { id: "p1", date: "2026-12-25", area: "Banjara Hills", category: "party-makeup",
    status: "assigned", bookings: [{ vendor: "salon-1", vendorId: "salon-1", ownerUserId: "user-1",
      slot: "10:00", count: 2, pricePer: 5000, durationMins: 60 }] };
  store.pools.set(pool.id, pool);
  assert.deepEqual(eligibleArtists(store, pool).map((x) => x.id), ["user-4"]);
});

test("admin UI: manual checklist, screenshot-not-proof, payout UTR input; docs SOP", () => {
  const js = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const i18n = fs.readFileSync(new URL("../public/i18n.js", import.meta.url), "utf8");
  const sop = fs.readFileSync(new URL("../docs/admin-trust-sop.md", import.meta.url), "utf8");
  assert.match(js, /Manual verification checklist \(pilot — not automated KYC\)/);
  assert.match(js, /Screenshot is NOT proof/);
  assert.match(js, /payoutUtr-/);
  assert.match(js, /Duplicate proof link/);
  assert.doesNotMatch(js, /reference:"manual"/);
  assert.match(i18n, /Verified \(manual pilot\)/);
  assert.match(sop, /bank\/UPI statement/);
  assert.match(sop, /penny-drop/);
  assert.match(sop, /not automated KYC/);
});
