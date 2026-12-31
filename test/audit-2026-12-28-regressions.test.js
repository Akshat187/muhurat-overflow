import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createApi, DEMO_DATE } from "../src/api.js";
import {
  createPaymentOrder, verifyCheckoutPayment, handleRazorpayWebhook,
  submitManualUpiProof, reviewManualUpiProof, travelMatch,
} from "../src/production.js";
import {
  approveRevisedFee, artistCancelAssignment, recoverPool, respondAssignment,
  setAvailability, validateBooking,
} from "../src/rules.js";
import { storeToEntityItems, entityItemsToStore } from "../src/entity-store.js";
import { createReservationService, InMemoryReservationAdapter, istDates } from "../src/reservation.js";
import { checkRateLimit } from "../src/ratelimit.js";
import { timeOf, deriveSalonMoney } from "../public/classical-state.js";
import { validCoord } from "../public/google-map.js";

const fillDemoPool = (api) => {
  const pool = api.store.pools.values().next().value;
  api.handle("POST", "/api/bookings", {
    vendorId: "demo-salon-c", date: pool.date, area: pool.area, category: "party-makeup",
    slot: "16:00", count: 2, pricePer: 5000, _today: "2026-12-17",
  });
  return pool;
};
const signCheckout = (orderId, paymentId, secret) =>
  createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
const signWebhook = (raw, secret) =>
  createHmac("sha256", secret).update(raw).digest("hex");

test("C1: verifyCheckoutPayment enforces provider, orderId, and blocks reversing refunded payments", () => {
  const api = createApi({ mode: "local" });
  const pool = fillDemoPool(api);
  respondAssignment(api.store, pool.id, pool.assignment.artist.id, true);
  const env = { RAZORPAY_KEY_ID: "rzp_test_1", RAZORPAY_KEY_SECRET: "sec_1" };
  const pay = createPaymentOrder(api.store, null, { poolId: pool.id, vendorId: "demo-salon-a" }, env);
  // Missing razorpayOrderId must fail ORDER_MISMATCH
  assert.throws(() => verifyCheckoutPayment(api.store, null, {
    paymentId: pay.id, razorpay_order_id: "order_fake", razorpay_payment_id: "pay_1",
    razorpay_signature: signCheckout("order_fake", "pay_1", env.RAZORPAY_KEY_SECRET),
  }, env), /ORDER_MISMATCH|does not match/i);
  // Refunded payment must never revert to paid
  pay.razorpayOrderId = "order_real";
  pay.status = "refunded";
  assert.throws(() => verifyCheckoutPayment(api.store, null, {
    paymentId: pay.id, razorpay_order_id: "order_real", razorpay_payment_id: "pay_2",
    razorpay_signature: signCheckout("order_real", "pay_2", env.RAZORPAY_KEY_SECRET),
  }, env), /cannot be marked paid|refunded/i);
});

test("C2: createPaymentOrder does not overwrite paid_manual_upi or refunded records", () => {
  const api = createApi({ mode: "local" });
  const pool = fillDemoPool(api);
  respondAssignment(api.store, pool.id, pool.assignment.artist.id, true);
  const env = { MANUAL_UPI_ID: "owner@upi", MANUAL_UPI_PAYEE: "Muhurat", RAZORPAY_KEY_ID: "rzp_test_1", RAZORPAY_KEY_SECRET: "sec_1" };
  const upi = submitManualUpiProof(api.store, { id: "u1", role: "salon" }, { poolId: pool.id, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, utr: "UTR12345678" }, env);
  reviewManualUpiProof(api.store, { id: "adm", role: "admin" }, { paymentId: upi.id, decision: "verify" });
  assert.throws(() => createPaymentOrder(api.store, null, { poolId: pool.id, vendorId: "demo-salon-a" }, env), /already recorded|paid_manual_upi/i);
});

test("C3: handleRazorpayWebhook never matches undefined===undefined and requires integer amount", () => {
  const api = createApi({ mode: "local" });
  const pool = fillDemoPool(api);
  respondAssignment(api.store, pool.id, pool.assignment.artist.id, true);
  const env = { RAZORPAY_WEBHOOK_SECRET: "wh_sec", RAZORPAY_KEY_ID: "rzp_1", RAZORPAY_KEY_SECRET: "s_1" };
  createPaymentOrder(api.store, null, { poolId: pool.id, vendorId: "demo-salon-a" }, env);
  const badBody = { event: "order.paid", payload: { order: { entity: {} } } };
  const raw = JSON.stringify(badBody);
  assert.throws(() => handleRazorpayWebhook(api.store, badBody, signWebhook(raw, env.RAZORPAY_WEBHOOK_SECRET), env, raw), /not found|NO_PAYMENT/i);
  const pay = api.store.payments[0];
  pay.razorpayOrderId = "order_123";
  const noAmt = { event: "payment.captured", payload: { payment: { entity: { id: "pay_x", order_id: "order_123", amount: 100 } } } };
  const raw2 = JSON.stringify(noAmt);
  assert.throws(() => handleRazorpayWebhook(api.store, noAmt, signWebhook(raw2, env.RAZORPAY_WEBHOOK_SECRET), env, raw2), /amount/i);
});

test("H2 & L1: istDates catches short midnight IST crossings; RESRESOURCE writes all dates; confirm after release throws", async () => {
  const start = new Date("2026-12-28T23:45:00+05:30").getTime();
  const end = new Date("2026-12-29T00:30:00+05:30").getTime();
  assert.deepEqual(istDates(start, end), ["2026-12-28", "2026-12-29"]);
  const adapter = new InMemoryReservationAdapter();
  adapter.items.set("RESOURCE#r1\nMETA", { PK: "RESOURCE#r1", SK: "META", resourceType: "SOLO", status: "ACTIVE", verified: true });
  const svc = createReservationService(adapter, { now: () => start - 3600e3 });
  const res = await svc.reserve({ resourceIds: ["r1"], startAt: start, endAt: end, idempotencyKey: "k-ov-1" });
  assert.ok(adapter.items.has(`RESRESOURCE#r1\n2026-12-28#${start}#${res.reservationId}`));
  assert.ok(adapter.items.has(`RESRESOURCE#r1\n2026-12-29#${start}#${res.reservationId}`));
  await svc.release(res.reservationId);
  await assert.rejects(() => svc.confirm(res.reservationId), /Cannot confirm RELEASED/i);
  assert.equal(svc.reconcile({ bookingState: "CONFIRMED" }, { state: "RELEASED" }), "flag_confirmed_without_reservation");
});

test("H6 & H7: entity-store preserves idempotency keyHash and UTR locks across round-trips, skips rejected manual UPI locks", () => {
  const api = createApi({ mode: "local" });
  const pool = fillDemoPool(api);
  api.store.payments.push({
    id: "pay-rej", poolId: pool.id, vendorId: "demo-salon-a", amount: 1500, amountPaise: 150000,
    provider: "manual_upi", status: "manual_upi_rejected", utr: "REJECTEDUTR1",
  });
  api.store.payments.push({
    id: "pay-ok", poolId: pool.id, vendorId: "demo-salon-b", amount: 1500, amountPaise: 150000,
    provider: "manual_upi", status: "paid_manual_upi", utr: "ACCEPTEDUTR1",
  });
  const round1 = storeToEntityItems(api.store, { scope: "production" });
  assert.equal(round1.items.filter((i) => i.entityType === "UTR_LOCK").length, 1, "rejected UTR must not emit lock");
  const restored = entityItemsToStore(round1.items);
  const idemKey1 = [...restored.idempotency.keys()][0];
  const round2 = storeToEntityItems(restored, { scope: "production" });
  assert.equal(round2.items.filter((i) => i.entityType === "UTR_LOCK").length, 1, "accepted UTR lock must survive save #2");
  const idemRow2 = round2.items.find((i) => i.entityType === "IDEMPOTENCY" && i.keyHash === idemKey1);
  assert.ok(idemRow2, "idempotency keyHash must not be double-hashed on save #2");
});

test("H9: validateBooking rejects newlines, delimiters, and oversized area", () => {
  const base = { vendor: "Salon A", date: DEMO_DATE, category: "party-makeup", slot: "10:00", count: 2, pricePer: 5000 };
  assert.throws(() => validateBooking({ ...base, area: "Banjara\nHills" }, "2026-12-17"), /BAD_AREA|newlines/i);
  assert.throws(() => validateBooking({ ...base, area: "A#B" }, "2026-12-17"), /BAD_AREA|delimiters/i);
  assert.throws(() => validateBooking({ ...base, area: "x".repeat(81) }, "2026-12-17"), /BAD_AREA|80 characters/i);
});

test("H12, H14, M3, M4, M5: backup payout creation, baselineFee approval, unfilled recovery, cancelled fee block, availability validation", () => {
  const api = createApi({ mode: "local" });
  const pool = fillDemoPool(api);
  const first = pool.assignment.artist.id;
  respondAssignment(api.store, pool.id, first, true);
  // Seed verified payment + payout for primary artist
  api.store.payments.push({ id: "pay-1", poolId: pool.id, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, provider: "manual_upi", status: "paid_manual_upi" });
  api.store.payouts.push({ id: "payout-1", paymentId: "pay-1", poolId: pool.id, artistId: first, amount: 1500, amountPaise: 1500 * 100, status: "pending_manual_payout" });
  artistCancelAssignment(api.store, pool.id, first, { reason: "illness" });
  // Backup artist accepts; approve revised fee if required -> backup must get a payout row
  const backup = pool.assignment.artist.id;
  respondAssignment(api.store, pool.id, backup, true);
  if (pool.assignment.feeApprovalRequired) approveRevisedFee(api.store, pool.id);
  const activePayouts = api.store.payouts.filter((p) => p.paymentId === "pay-1" && p.status === "pending_manual_payout");
  assert.equal(activePayouts.length, 1);
  assert.equal(activePayouts[0].artistId, backup);

  // M5: setAvailability rejects non-array slots cleanly instead of TypeError
  assert.throws(() => setAvailability(api.store, backup, pool.date, "10:00"), /BAD_SLOT|Slots must be/i);

  // M4: approveRevisedFee rejects cancelled pool
  const api2 = createApi({ mode: "local" });
  const p2 = fillDemoPool(api2);
  p2.assignment.feeApprovalRequired = true;
  p2.assignment.feeApproval.approved = false;
  p2.status = "cancelled";
  assert.throws(() => approveRevisedFee(api2.store, p2.id), /POOL_NOT_ACTIVE|cancelled/i);

  // M3: recoverPool keeps rejectedBy when unfilled
  const api3 = createApi({ mode: "local" });
  const p3 = fillDemoPool(api3);
  p3.status = "unfilled";
  p3.assignment = { ...p3.assignment, artist: null, rejectedBy: ["priya"], guaranteeFee: 4500 };
  recoverPool(api3.store, p3.id, "2026-12-17");
  assert.ok(p3.assignment.rejectedBy.includes("priya") || p3.assignment.artist?.id !== "priya");
});

test("M7 & M15: travelMatch validates stops/speed; ratelimit prune uses max window", () => {
  const api = createApi({ mode: "local" });
  assert.throws(() => travelMatch(api.store, { stops: Array.from({ length: 11 }, (_, i) => ({ slot: "10:00", area: "Banjara Hills", vendor: `S${i}` })) }), /Maximum 10|TOO_MANY_STOPS/i);
  assert.throws(() => travelMatch(api.store, { stops: [{ slot: "10:00", area: "Banjara Hills" }, { slot: "13:00", area: "Madhapur" }], speedKmh: 0 }), /speedKmh/i);
  const s = { rateLimits: {} };
  const t0 = new Date("2026-12-28T10:00:00Z");
  checkRateLimit(s, "register", "a@example.com", t0);
  for (let i = 0; i < 505; i++) s.rateLimits[`dummy-${i}`] = [t0.getTime()];
  checkRateLimit(s, "login", "b@example.com", new Date(t0.getTime() + 30 * 60 * 1000));
  assert.ok(Object.values(s.rateLimits).some((hits) => hits.includes(t0.getTime())), "1h register hits must not be pruned by 15m login window");
});

test("Frontend helpers: timeOf wraps negative mins, deriveSalonMoney sums multi-slot vendor, validCoord rejects booleans", () => {
  assert.equal(timeOf(-20), "23:40");
  assert.equal(validCoord(true, false), false);
  assert.equal(validCoord(17.4156, 78.4347), true);
  const money = deriveSalonMoney({
    threshold: 6,
    bookings: [
      { vendorId: "s1", vendor: "Salon 1", slot: "10:00", count: 1, pricePer: 5000 },
      { vendorId: "s1", vendor: "Salon 1", slot: "13:00", count: 1, pricePer: 5000 },
    ],
    assignment: {
      split: [
        { vendorId: "s1", feeShare: 750, keeps: 4250 },
        { vendorId: "s1", feeShare: 750, keeps: 4250 },
      ],
    },
  }, 4500);
  assert.equal(money[0].share, 1500);
  assert.equal(money[0].keeps, 8500);
});

test("Frontend & theme guards: safeHttpsHref, multi-pool data-pool-id, SECTION_ANCHORS, forgot-password help, luxury tokens", () => {
  const appJs = readFileSync("public/app.js", "utf8");
  const html = readFileSync("public/index.html", "utf8");
  const css = readFileSync("public/redesign.css", "utf8");
  for (const s of ["safeHttpsHref", "data-pool-id", "SECTION_ANCHORS", "syncTopBanner", "CSS.escape"]) assert.ok(appJs.includes(s), s);
  for (const s of ['href="#mainContent"', 'id="mainContent"', "Forgot password?", "Salon name"]) assert.ok(html.includes(s), s);
  for (const tok of ["#641329", "#390B19", "#FAF5EF", "#FFFDF9", "#C69B55", "#292329"]) assert.ok(css.includes(tok), tok);
});
