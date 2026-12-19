// Audit: Razorpay async provider wiring through the Lambda handler with
// mock fetch + injected env (no real keys/money), webhook idempotency via
// x-razorpay-event-id, provider-call retry safety, OTP failure/reuse.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createApi } from "../src/api.js";
import { createHandler } from "../src/lambda.js";
import { createPaymentOrder, createPaymentOrderAsync, requestOtpAsync, verifyOtp } from "../src/production.js";

const ENV = { RAZORPAY_KEY_ID: "rzp_test_mock", RAZORPAY_KEY_SECRET: "mock-secret",
  RAZORPAY_WEBHOOK_SECRET: "mock-whsec", ADMIN_BOOTSTRAP_SECRET: "boot-secret-123" };
const mockFetch = (handler) => async (url, opts) => {
  const r = handler(url, opts);
  return { ok: r.status < 300, status: r.status, json: async () => r.body };
};
function stubPersistence() {
  let saved = null;
  return { get saved() { return saved; },
    seed(payload) { saved = { payload, version: 1 }; },
    async load() { return saved; },
    async save(payload, expected) { saved = { payload, version: expected === null ? 1 : expected + 1 }; } };
}
const call = (handler, path, body, headers = {}) => handler({
  rawPath: path, requestContext: { http: { method: "POST", sourceIp: "127.0.0.1" } },
  headers, body: typeof body === "string" ? body : JSON.stringify(body),
}).then((r) => ({ status: r.statusCode, body: JSON.parse(r.body) }));

// Seed a confirmed pool + admin in a production snapshot.
function seedConfirmed(env = ENV) {
  const seed = createApi({ scope: "production", env });
  const pool = seed.handle("GET", "/api/state").body.pools[0];
  seed.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: pool.date, area: pool.area,
    category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000, _today: "2026-12-17" });
  seed.handle("POST", "/api/accept", { poolId: pool.id, artistId: "priya" });
  const admin = seed.handle("POST", "/api/admin/recover-production",
    { name: "Owner", email: "owner@example.com", phone: "9812345678", area: "Banjara Hills",
      password: "owner-password-123", bootstrapSecret: env.ADMIN_BOOTSTRAP_SECRET }).body;
  return { seed, pool, admin };
}

test("Lambda: mock Razorpay order + webhook duplicate (event-id header) = one payout, persisted", async () => {
  const { seed, pool, admin } = seedConfirmed();
  const persistence = stubPersistence(); persistence.seed(seed.snapshot());
  let orderCalls = 0;
  const fetchImpl = mockFetch(() => { orderCalls++;
    return { status: 200, body: { id: "order_mock1", amount: 150000, currency: "INR" } }; });
  const auth = { authorization: `Bearer ${admin.token}` };
  const h1 = createHandler({ persistence, invokeBedrock: null, env: ENV, fetch: fetchImpl });
  const order = await call(h1, "/api/payments/order", { poolId: pool.id, vendorId: "demo-salon-a" }, auth);
  assert.equal(order.status, 201);
  assert.equal(order.body.payment.status, "order_created");
  assert.equal(order.body.payment.razorpayOrderId, "order_mock1");
  assert.equal(orderCalls, 1);
  // Repeat order request: existing record, no second provider call.
  const again = await call(h1, "/api/payments/order", { poolId: pool.id, vendorId: "demo-salon-a" }, auth);
  assert.equal(again.body.payment.id, order.body.payment.id);
  assert.equal(orderCalls, 1, "no duplicate Razorpay order");

  const evt = { event: "payment.captured", created_at: 1766000000,
    payload: { payment: { entity: { id: "pay_mock1", order_id: "order_mock1",
      amount: 150000, currency: "INR", status: "captured",
      notes: { paymentId: order.body.payment.id } } } } };
  const raw = JSON.stringify(evt);
  const sig = createHmac("sha256", ENV.RAZORPAY_WEBHOOK_SECRET).update(raw).digest("hex");
  const wh = { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_mock_1" };
  const paid = await call(h1, "/api/payments/webhook", raw, wh);
  assert.equal(paid.status, 200); assert.equal(paid.body.payment.status, "paid");
  // Duplicate delivery to a FRESH handler (persisted dedupe), same event id.
  const h2 = createHandler({ persistence, invokeBedrock: null, env: ENV, fetch: fetchImpl });
  const dup = await call(h2, "/api/payments/webhook", raw, wh);
  assert.equal(dup.status, 200); assert.equal(dup.body.payment.duplicate, true);
  const snap = JSON.parse(persistence.saved.payload);
  assert.equal(snap.payouts.length, 1, "exactly one payout after duplicate webhook");
  assert.equal(snap.webhookEvents.length, 1);
  // Amount mismatch is rejected before any state change.
  const bad = { ...evt, payload: { payment: { entity: { ...evt.payload.payment.entity, amount: 100 } } } };
  const badRaw = JSON.stringify(bad);
  const badSig = createHmac("sha256", ENV.RAZORPAY_WEBHOOK_SECRET).update(badRaw).digest("hex");
  const rejected = await call(h2, "/api/payments/webhook", badRaw,
    { "x-razorpay-signature": badSig, "x-razorpay-event-id": "evt_mock_2" });
  assert.equal(rejected.status, 422);
  assert.equal(rejected.body.error, "AMOUNT_MISMATCH");
  // Out-of-order payment.failed must not downgrade the paid payment.
  const failedEvt = { event: "payment.failed", created_at: 1766000100,
    payload: { payment: { entity: { id: "pay_mock1", order_id: "order_mock1",
      amount: 150000, currency: "INR", status: "failed",
      notes: { paymentId: order.body.payment.id } } } } };
  const fRaw = JSON.stringify(failedEvt);
  const fSig = createHmac("sha256", ENV.RAZORPAY_WEBHOOK_SECRET).update(fRaw).digest("hex");
  const afterFail = await call(h2, "/api/payments/webhook", fRaw,
    { "x-razorpay-signature": fSig, "x-razorpay-event-id": "evt_mock_3" });
  assert.equal(afterFail.body.payment.status, "paid");
});

test("Lambda: snapshot conflict after provider call does not repeat Razorpay order", async () => {
  const { seed, pool, admin } = seedConfirmed();
  let saved = { payload: seed.snapshot(), version: 1 };
  let saveAttempts = 0;
  const persistence = { async load() { return saved; },
    async save() { saveAttempts++;
      const e = new Error("conflict"); e.name = "ConditionalCheckFailedException"; throw e; } };
  let orderCalls = 0;
  const fetchImpl = mockFetch(() => { orderCalls++;
    return { status: 200, body: { id: "order_mock2", amount: 150000, currency: "INR" } }; });
  const h = createHandler({ persistence, invokeBedrock: null, env: ENV, fetch: fetchImpl });
  const r = await call(h, "/api/payments/order", { poolId: pool.id, vendorId: "demo-salon-a" },
    { authorization: `Bearer ${admin.token}` });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "STATE_CONFLICT_PROVIDER_RECONCILE");
  assert.equal(orderCalls, 1, "provider called once, never retried");
  assert.equal(saveAttempts, 1);
});

test("order created while keys absent revives when keys arrive (no null receipt crash)", async () => {
  const { seed, pool } = seedConfirmed({});
  const disabled = createPaymentOrder(seed.store, null, { poolId: pool.id, vendorId: "demo-salon-a" }, {});
  assert.equal(disabled.status, "provider_disabled");
  assert.equal(disabled.razorpayOrder, null);
  const fetchImpl = mockFetch(() => ({ status: 200,
    body: { id: "order_mock3", amount: 150000, currency: "INR" } }));
  const revived = await createPaymentOrderAsync(seed.store, null,
    { poolId: pool.id, vendorId: "demo-salon-a" }, ENV, fetchImpl);
  assert.equal(revived.id, disabled.id);
  assert.equal(revived.status, "order_created");
  assert.equal(revived.razorpayOrderId, "order_mock3");
  // Invalid provider response (wrong amount) is never claimed as created.
  const { seed: seed2, pool: pool2 } = seedConfirmed();
  const badFetch = mockFetch(() => ({ status: 200,
    body: { id: "order_mock4", amount: 100, currency: "INR" } }));
  const bad = await createPaymentOrderAsync(seed2.store, null,
    { poolId: pool2.id, vendorId: "demo-salon-a" }, ENV, badFetch);
  assert.equal(bad.status, "provider_error");
  assert.equal(bad.razorpayOrderId, undefined);
});

test("OTP: provider failure invalidates code; successful verify cannot be reused", async () => {
  const api = createApi({ env: { OTP_PROVIDER: "msg91", OTP_API_KEY: "k", OTP_TEMPLATE_ID: "t",
    OTP_DEV_CODE_ENABLED: "1" } });
  let code = null;
  const failFetch = mockFetch(() => ({ status: 500, body: { type: "error" } }));
  const r = await requestOtpAsync(api.store, { phone: "9811111111", purpose: "login" },
    { OTP_PROVIDER: "msg91", OTP_API_KEY: "k", OTP_TEMPLATE_ID: "t", OTP_DEV_CODE_ENABLED: "1" },
    new Date(), failFetch);
  assert.equal(r.sent, false);
  code = r.devCode; assert.ok(code);
  assert.throws(() => verifyOtp(api.store, { phone: "9811111111", purpose: "login", code }),
    /Request a new OTP/);
  // Fresh request after failure is allowed immediately (cooldown cleared).
  const okFetch = mockFetch(() => ({ status: 200, body: { type: "success", request_id: "r9" } }));
  const r2 = await requestOtpAsync(api.store, { phone: "9811111111", purpose: "login" },
    { OTP_PROVIDER: "msg91", OTP_API_KEY: "k", OTP_TEMPLATE_ID: "t", OTP_DEV_CODE_ENABLED: "1" },
    new Date(), okFetch);
  assert.equal(r2.sent, true);
  assert.equal(verifyOtp(api.store, { phone: "9811111111", purpose: "login", code: r2.devCode }).verified, true);
  assert.throws(() => verifyOtp(api.store, { phone: "9811111111", purpose: "login", code: r2.devCode }),
    /Request a new OTP/, "consumed OTP cannot be reused");
});
