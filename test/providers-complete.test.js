import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createApi } from "../src/api.js";
import { sendOtpSms, createRazorpayOrder, verifyCheckoutSignature, osrmRoute } from "../src/providers.js";
import { restoreStore } from "../src/persistence.js";

const mockFetch = (handler) => async (url, opts) => {
  const r = handler(url, opts);
  return { ok: r.status < 300, status: r.status, json: async () => r.body };
};
const confirmedApi = (options = {}) => {
  const api = createApi(options);
  const pool = api.handle("GET", "/api/state").body.pools[0];
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: pool.date, area: pool.area, category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000, _today: "2026-12-17" });
  api.handle("POST", "/api/accept", { poolId: pool.id, artistId: "priya" });
  return { api, pool };
};

test("MSG91 adapter posts template+mobile+otp, delivery status", async () => {
  let seen;
  const fetchImpl = mockFetch((url, opts) => { seen = { url, opts }; return { status: 200, body: { type: "success", request_id: "r1" } }; });
  const r = await sendOtpSms({ phone: "9811111111", code: "123456",
    env: { OTP_PROVIDER: "msg91", OTP_API_KEY: "k", OTP_TEMPLATE_ID: "t1" }, fetchImpl });
  assert.equal(r.sent, true); assert.equal(r.delivery, "msg91_sent");
  assert.match(seen.url, /msg91/); assert.equal(seen.opts.headers.authkey, "k");
  assert.deepEqual(JSON.parse(seen.opts.body), { template_id: "t1", mobile: "919811111111", otp: "123456" });
});

test("Twilio adapter basic auth + form body; missing config honest", async () => {
  let seen;
  const fetchImpl = mockFetch((url, opts) => { seen = { url, opts }; return { status: 201, body: { sid: "SM1", status: "queued" } }; });
  const r = await sendOtpSms({ phone: "9811111111", code: "123456",
    env: { OTP_PROVIDER: "twilio", OTP_API_KEY: "secret", OTP_ACCOUNT_SID: "AC1", OTP_FROM: "+123" }, fetchImpl });
  assert.equal(r.delivery, "twilio_sent"); assert.equal(r.providerStatus, "queued");
  assert.match(seen.opts.body, /To=%2B919811111111/);
  assert.equal((await sendOtpSms({ phone: "9811111111", code: "1", env: {}, fetchImpl })).delivery, "provider_not_configured");
});

test("OTP async API sends via mock provider and records metrics", async () => {
  const fetchImpl = mockFetch(() => ({ status: 200, body: { type: "success", request_id: "r2" } }));
  const api = createApi({ env: { OTP_PROVIDER: "msg91", OTP_API_KEY: "k", OTP_TEMPLATE_ID: "t" }, fetch: fetchImpl });
  const r = await api.handleAsync("POST", "/api/auth/otp/request", { phone: "9811111111", purpose: "login" });
  assert.equal(r.body.sent, true); assert.equal(r.body.delivery, "msg91_sent");
  assert.equal(api.store.metrics.otpSent, 1);
});

test("Razorpay Orders API create + checkout verify signature", async () => {
  let seen;
  const fetchImpl = mockFetch((url, opts) => { seen = { url, opts }; return { status: 200, body: { id: "order_123", amount: 150000, currency: "INR" } }; });
  const env = { RAZORPAY_KEY_ID: "rzp_test_x", RAZORPAY_KEY_SECRET: "sec" };
  const { api, pool } = confirmedApi({ env, fetch: fetchImpl });
  const admin = api.handle("POST", "/api/auth/register", { role: "admin", name: "Admin", email: "a@x.in", phone: "9811111112", area: "Hyderabad", password: "password123" }).body;
  const order = await api.handleAsync("POST", "/api/payments/order", { poolId: pool.id, vendorId: "demo-salon-a" }, { authorization: `Bearer ${admin.token}` });
  assert.equal(order.body.payment.status, "order_created");
  assert.equal(order.body.payment.razorpayOrderId, "order_123");
  assert.equal(JSON.parse(seen.opts.body).amount, 150000);
  const sig = createHmac("sha256", "sec").update("order_123|pay_9").digest("hex");
  assert.equal(verifyCheckoutSignature({ orderId: "order_123", paymentId: "pay_9", signature: sig, secret: "sec" }), true);
  const paid = api.handle("POST", "/api/payments/checkout-verify",
    { paymentId: order.body.payment.id, razorpay_order_id: "order_123", razorpay_payment_id: "pay_9", razorpay_signature: sig },
    { authorization: `Bearer ${admin.token}` });
  assert.equal(paid.body.payment.status, "paid");
  assert.equal(api.store.payouts.length, 1);
  // repeat verify idempotent payout
  api.handle("POST", "/api/payments/checkout-verify",
    { paymentId: order.body.payment.id, razorpay_order_id: "order_123", razorpay_payment_id: "pay_9", razorpay_signature: sig },
    { authorization: `Bearer ${admin.token}` });
  assert.equal(api.store.payouts.length, 1);
});

test("Razorpay order provider error honest, no fake paid", async () => {
  const fetchImpl = mockFetch(() => ({ status: 400, body: { error: { description: "bad" } } }));
  const r = await createRazorpayOrder({ amountPaise: 100, receipt: "r", notes: {},
    env: { RAZORPAY_KEY_ID: "k", RAZORPAY_KEY_SECRET: "s" }, fetchImpl });
  assert.equal(r.ok, false); assert.equal(r.status, "provider_error");
});

test("webhook idempotency: duplicate event ignored, one payout", async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec";
  try {
    const { api, pool } = confirmedApi();
    const admin = api.handle("POST", "/api/auth/register", { role: "admin", name: "Admin", email: "a@x.in", phone: "9811111113", area: "Hyderabad", password: "password123" }).body;
    const order = api.handle("POST", "/api/payments/order", { poolId: pool.id, vendorId: "demo-salon-a" }, { authorization: `Bearer ${admin.token}` }).body.payment;
    const body = { id: "evt_1", event: "payment.captured", payload: { payment: { entity: { id: "pay_1", notes: { paymentId: order.id } } } } };
    const raw = JSON.stringify(body);
    const sig = createHmac("sha256", "whsec").update(raw).digest("hex");
    const h = { "x-razorpay-signature": sig };
    assert.equal(api.handle("POST", "/api/payments/webhook", body, h, raw).body.payment.status, "paid");
    const dup = api.handle("POST", "/api/payments/webhook", body, h, raw);
    assert.equal(dup.body.payment.duplicate, true);
    assert.equal(api.store.payouts.length, 1);
    assert.equal(api.store.metrics.webhookDuplicates, 1);
  } finally { delete process.env.RAZORPAY_WEBHOOK_SECRET; }
});

test("OSRM road route used, fallback haversine labelled on failure", async () => {
  const okFetch = mockFetch(() => ({ status: 200, body: { code: "Ok", routes: [{ distance: 5200, duration: 900 }] } }));
  const route = await osrmRoute({ from: [17.41, 78.43], to: [17.44, 78.39], env: {}, fetchImpl: okFetch });
  assert.deepEqual(route, { distanceKm: 5.2, travelMins: 15, source: "osrm-road-no-traffic" });
  const { api, pool } = confirmedApi({ fetch: okFetch });
  const match = await api.handleAsync("POST", "/api/travel/match", { poolId: pool.id }, { "x-demo-session": "demo-test" });
  assert.equal(match.body.routingSource, "osrm-road-no-traffic");
  assert.equal(match.body.legs[0].source, "osrm-road-no-traffic");
  const bad = confirmedApi({ fetch: async () => { throw new Error("down"); } });
  const fb = await bad.api.handleAsync("POST", "/api/travel/match", { poolId: bad.pool.id }, { "x-demo-session": "demo-test" });
  assert.equal(fb.body.routingSource, "coordinates-estimate-no-live-traffic");
  assert.match(fb.body.note, /estimate/);
});

test("scheduled job records backup checksum + monitoring metrics, persists", () => {
  const api = createApi();
  const r = api.handle("POST", "/api/jobs/run", { now: "2026-12-19T00:00:00Z" }, { "x-scheduler": "muhurat" });
  assert.equal(r.status, 200);
  assert.match(r.body.backup.checksumSha256, /^[0-9a-f]{64}$/);
  assert.equal(r.body.backup.scheduled, true);
  const restored = restoreStore(api.snapshot());
  assert.equal(restored.backupRecords.length, 1);
  const admin = api.handle("POST", "/api/auth/register", { role: "admin", name: "Admin", email: "a@x.in", phone: "9811111114", area: "Hyderabad", password: "password123" }).body;
  const mon = api.handle("GET", "/api/admin/monitoring", {}, { authorization: `Bearer ${admin.token}` }).body;
  assert.equal(mon.metrics.backups, 1);
  assert.equal(mon.lastBackup.id, r.body.backup.id);
  assert.equal(mon.health.ok, true);
});
