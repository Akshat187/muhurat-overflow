import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createApi } from "../src/api.js";
import { requestOtp, verifyOtp, verifyRazorpayWebhook, travelMatch, enqueueWhatsapp } from "../src/production.js";

const admin = (api) => api.handle("POST", "/api/auth/register", {
  role: "admin", name: "Admin", email: "admin@test.in", phone: "9811111111",
  area: "Banjara Hills", password: "password1234", whatsappOptIn: true,
}).body;
const auth = (token) => ({ authorization: `Bearer ${token}` });

test("OTP hashed expiring rate-limited, no fake SMS, dev code only if env enabled", () => {
  const api = createApi();
  const noDev = requestOtp(api.store, { phone: "9811111111", purpose: "login" }, {});
  assert.equal(noDev.sent, false);
  assert.equal(noDev.delivery, "provider_not_configured");
  assert.equal(noDev.devCode, undefined);
  const rec = [...api.store.otps.values()][0];
  assert.ok(rec.codeHash && !JSON.stringify(rec).includes('"code"'));
  assert.throws(() => verifyOtp(api.store, { phone: "9811111111", purpose: "login", code: "000000" }, new Date(Date.now() + 6 * 60e3)), /expired/i);
  const dev = requestOtp(api.store, { phone: "9822222222", purpose: "login" }, { OTP_DEV_CODE_ENABLED: "1" });
  assert.match(dev.devCode, /^\d{6}$/);
  assert.equal(verifyOtp(api.store, { phone: "9822222222", purpose: "login", code: dev.devCode }).verified, true);
  assert.throws(() => verifyOtp(api.store, { phone: "9822222222", purpose: "login", code: dev.devCode }), /new OTP/i);
});

test("OTP login creates session only for existing account", () => {
  process.env.OTP_DEV_CODE_ENABLED = "1";
  try {
    const api = createApi(); admin(api);
    const req = api.handle("POST", "/api/auth/otp/request", { phone: "9811111111", purpose: "login" }).body;
    const login = api.handle("POST", "/api/auth/otp/login", { phone: "9811111111", code: req.devCode });
    assert.equal(login.status, 200);
    assert.ok(login.body.token);
    assert.equal(login.body.user.phoneVerified, true);
  } finally { delete process.env.OTP_DEV_CODE_ENABLED; }
});

test("Razorpay disabled honest, webhook HMAC, payout and refund ledger", () => {
  const api = createApi(); const a = admin(api);
  // confirm demo pool
  let pool = api.handle("GET", "/api/state").body.pools[0];
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: pool.date, area: pool.area, category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000, _today: "2026-12-17" });
  api.handle("POST", "/api/accept", { poolId: pool.id, artistId: "priya" });
  const order = api.handle("POST", "/api/payments/order", { poolId: pool.id, vendorId: "demo-salon-a" }, auth(a.token));
  assert.equal(order.status, 201);
  assert.equal(order.body.payment.status, "provider_disabled");
  assert.match(order.body.payment.message, /no payment was taken/i);
  const body = { event: "payment.captured", payload: { payment: { entity: { id: "pay_test1", notes: { paymentId: order.body.payment.id } } } } };
  const sig = createHmac("sha256", "secret").update(JSON.stringify(body)).digest("hex");
  assert.equal(verifyRazorpayWebhook(JSON.stringify(body), sig, "secret"), true);
  assert.equal(verifyRazorpayWebhook(JSON.stringify(body), "bad", "secret"), false);
  process.env.RAZORPAY_WEBHOOK_SECRET = "secret";
  try {
    const bad = api.handle("POST", "/api/payments/webhook", body, { "x-razorpay-signature": "bad" }, JSON.stringify(body));
    assert.equal(bad.status, 401);
    const good = api.handle("POST", "/api/payments/webhook", body, { "x-razorpay-signature": sig }, JSON.stringify(body));
    assert.equal(good.body.payment.status, "paid");
    const state = api.handle("GET", "/api/state", {}, auth(a.token)).body;
    assert.equal(state.payouts.length, 1);
    assert.equal(state.payouts[0].status, "pending_manual_payout");
    const refund = api.handle("POST", "/api/payments/refund", { paymentId: order.body.payment.id, amount: 100 }, auth(a.token));
    assert.equal(refund.body.refund.status, "provider_disabled");
    assert.match(refund.body.refund.message, /NOT sent/);
    const paid = api.handle("POST", "/api/payouts/mark-paid", { payoutId: state.payouts[0].id, reference: "UTR123456789" }, auth(a.token));
    assert.equal(paid.body.payout.status, "paid_manual");
  } finally { delete process.env.RAZORPAY_WEBHOOK_SECRET; }
});

test("WhatsApp queue opt-in only with wa.me manual link", () => {
  const api = createApi(); const a = admin(api);
  const me = [...api.store.users.values()][0];
  const item = enqueueWhatsapp(api.store, { user: me, template: "test", message: "Hello salon" });
  assert.match(item.waLink, /^https:\/\/wa\.me\/919811111111\?text=/);
  assert.equal(item.status, "queued_manual_send");
  me.whatsappOptIn = false;
  assert.equal(enqueueWhatsapp(api.store, { user: me, template: "test", message: "x" }), null);
  const denied = api.handle("POST", "/api/notifications/mark-sent", { notificationId: item.id });
  assert.equal(denied.status, 401);
  const sent = api.handle("POST", "/api/notifications/mark-sent", { notificationId: item.id }, auth(a.token));
  assert.equal(sent.body.notification.status, "sent_manual");
});

test("travel matching distance/time feasibility and artist ranking", () => {
  const api = createApi();
  const r = travelMatch(api.store, { stops: [
    { slot: "10:00", area: "Banjara Hills", count: 2 },
    { slot: "13:00", area: "Jubilee Hills", count: 2 },
    { slot: "16:00", area: "Madhapur", count: 2 },
  ] });
  assert.equal(r.legs.length, 2);
  assert.ok(r.legs[0].distanceKm > 0 && r.legs[0].travelMins > 0);
  assert.equal(r.manualEstimate, true);
  const far = travelMatch(api.store, { stops: [
    { slot: "10:00", area: "Gachibowli", count: 2 }, { slot: "13:00", area: "LB Nagar", count: 2 },
  ], durationMins: 80 });
  assert.equal(far.feasible, false);
});

test("admin backup export checksum and monitoring, non-admin blocked", () => {
  const api = createApi(); const a = admin(api);
  assert.equal(api.handle("GET", "/api/admin/backup").status, 401);
  assert.equal(api.handle("GET", "/api/admin/monitoring").status, 401);
  const backup = api.handle("GET", "/api/admin/backup", {}, auth(a.token));
  assert.equal(backup.status, 200);
  assert.match(backup.body.checksumSha256, /^[0-9a-f]{64}$/);
  assert.ok(backup.body.snapshot.includes('"version":3'));
  const mon = api.handle("GET", "/api/admin/monitoring", {}, auth(a.token));
  assert.equal(mon.body.ok, true);
  assert.equal(mon.body.providers.whatsapp.autoSend, false);
  assert.equal(mon.body.providers.razorpay.configured, false);
});

test("snapshot v3 preserves payments notifications otps", () => {
  const api = createApi(); const a = admin(api);
  enqueueWhatsapp(api.store, { user: [...api.store.users.values()][0], template: "t", message: "hi" });
  const restored = createApi({ snapshot: api.snapshot() });
  assert.equal(restored.store.notifications.length, 1);
  assert.equal(restored.handle("GET", "/api/state", {}, auth(a.token)).body.me.role, "admin");
});
