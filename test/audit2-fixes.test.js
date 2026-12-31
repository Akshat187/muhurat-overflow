import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createApi } from "../src/api.js";
import { createHandler, chooseSnapshotScope } from "../src/lambda.js";
import { createRazorpayRefund } from "../src/providers.js";

const exec = promisify(execFile);
const auth = (t) => ({ authorization: `Bearer ${t}` });
const register = (api, role, email, phone) => api.handle("POST", "/api/auth/register",
  { role, name: `${role} user`, email, phone, area: "Banjara Hills", password: "password1234", dayRate: 4500, proofLink: 'https://maps.example.com/salon' }).body;
const mockFetch = (handler) => async (url, opts) => {
  const r = handler(url, opts);
  return { ok: r.status < 300, status: r.status, json: async () => r.body };
};
function realPoolApi(options = {}) {
  const api = createApi(options);
  const admin = register(api, "admin", "admin@x.in", "9811111101");
  const salon = register(api, "salon", "salon@x.in", "9811111102");
  const other = register(api, "salon", "other@x.in", "9811111103");
  // Approve salon vendor, add a real booking so the pool is non-demo.
  const vendorId = [...api.store.users.values()].find((u) => u.email === "salon@x.in").vendorId;
  api.handle("POST", `/api/vendors/${vendorId}/terms/accept`, { accept: true }, auth(salon.token));
  for (const [action, body] of [["request_identity", {}], ["verify_identity", { method: "video call", identityEvidenceRef: "id-check-test" }], ["verify_proof", { proofEvidenceRef: "https://instagram.com/testproof" }]])
    assert.equal(api.handle("POST", `/api/admin/vendors/${vendorId}/verification`, { action, ...body }, auth(admin.token)).status, 200);
  api.handle("POST", `/api/vendors/${vendorId}/approve`, {}, auth(admin.token));
  const pool = api.handle("GET", "/api/state").body.pools[0];
  const booked = api.handle("POST", "/api/bookings",
    { vendorId, date: "2026-12-26", area: "Banjara Hills", category: "party-makeup", slot: "10:00", count: 2, pricePer: 5000, customerConsent: true, _today: "2026-12-17" },
    auth(salon.token));
  assert.equal(booked.status, 201, JSON.stringify(booked.body));
  const realPool = booked.body.pool;
  // Second stop from another approved salon for a route.
  const salon2 = register(api, "salon", "salon2@x.in", "9811111104");
  const vendor2 = [...api.store.users.values()].find((u) => u.email === "salon2@x.in").vendorId;
  api.handle("POST", `/api/vendors/${vendor2}/terms/accept`, { accept: true }, auth(salon2.token));
  for (const [action, body] of [["request_identity", {}], ["verify_identity", { method: "video call", identityEvidenceRef: "id-check-test" }], ["verify_proof", { proofEvidenceRef: "https://instagram.com/testproof" }]])
    assert.equal(api.handle("POST", `/api/admin/vendors/${vendor2}/verification`, { action, ...body }, auth(admin.token)).status, 200);
  api.handle("POST", `/api/vendors/${vendor2}/approve`, {}, auth(admin.token));
  const booked2 = api.handle("POST", "/api/bookings",
    { vendorId: vendor2, date: "2026-12-26", area: "Banjara Hills", category: "party-makeup", slot: "13:00", count: 2, pricePer: 5000, customerConsent: true, _today: "2026-12-17" },
    auth(salon2.token));
  assert.equal(booked2.status, 201, JSON.stringify(booked2.body));
  return { api, admin, salon, other, pool: realPool, demoPool: pool };
}

test("travel API: unauthenticated real pool 401, other salon 403, participant/admin 200, demo session only demo", async () => {
  const { api, admin, salon, other, pool, demoPool } = realPoolApi({ env: { OSRM_ENABLED: "0" } });
  assert.equal((await api.handleAsync("POST", "/api/travel/match", { poolId: pool.id })).status, 401);
  assert.equal(api.handle("POST", "/api/travel/match", { poolId: pool.id }).status, 401);
  assert.equal((await api.handleAsync("POST", "/api/travel/match", { poolId: pool.id }, auth(other.token))).status, 403);
  assert.equal((await api.handleAsync("POST", "/api/travel/match", { poolId: pool.id }, auth(salon.token))).status, 200);
  assert.equal((await api.handleAsync("POST", "/api/travel/match", { poolId: pool.id }, auth(admin.token))).status, 200);
  assert.equal((await api.handleAsync("POST", "/api/travel/match", { poolId: "missing" }, auth(admin.token))).status, 404);
  // Demo pool: no session 401, isolated demo session 200, real pool with only demo header still 401.
  assert.equal((await api.handleAsync("POST", "/api/travel/match", { poolId: demoPool.id })).status, 401);
  assert.equal((await api.handleAsync("POST", "/api/travel/match", { poolId: demoPool.id }, { "x-demo-session": "d1" })).status, 200);
  assert.equal((await api.handleAsync("POST", "/api/travel/match", { poolId: pool.id }, { "x-demo-session": "d1" })).status, 401);
  // Caller-supplied stops need login or demo session.
  const stops = [{ slot: "10:00", area: "Banjara Hills" }, { slot: "13:00", area: "Madhapur" }];
  assert.equal((await api.handleAsync("POST", "/api/travel/match", { stops })).status, 401);
  assert.equal((await api.handleAsync("POST", "/api/travel/match", { stops }, auth(salon.token))).status, 200);
  // Lambda routing: no demo header => production snapshot, demo header => demo.
  assert.equal(chooseSnapshotScope("POST", "/api/travel/match", {}, { poolId: pool.id }), "production");
  assert.equal(chooseSnapshotScope("POST", "/api/travel/match", { "x-demo-session": "x" }, { poolId: demoPool.id }), "demo");
});

async function paidApi(env, fetchImpl) {
  const api = createApi({ env, fetch: fetchImpl });
  const admin = register(api, "admin", "admin@x.in", "9811111111");
  const pool = api.handle("GET", "/api/state").body.pools[0];
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: pool.date, area: pool.area, category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000, _today: "2026-12-17" });
  api.handle("POST", "/api/accept", { poolId: pool.id, artistId: "priya" });
  const order = (await api.handleAsync("POST", "/api/payments/order",
    { poolId: pool.id, vendorId: "demo-salon-a" }, auth(admin.token))).body.payment;
  const payment = api.store.payments.find((p) => p.id === order.id);
  payment.status = "paid"; payment.razorpayPaymentId = "pay_123"; payment.paidAt = new Date().toISOString();
  return { api, admin, payment };
}

test("Razorpay refund API real call, response validated, duplicate idempotent", async () => {
  let seen;
  const fetchImpl = mockFetch((url, opts) => {
    seen = { url, opts };
    if (url.includes("/orders")) return { status: 200, body: { id: "order_1", amount: 150000, currency: "INR" } };
    return { status: 200, body: { id: "rfnd_123", payment_id: "pay_123", amount: 150000, currency: "INR", status: "pending", created_at: 1 } };
  });
  const env = { RAZORPAY_KEY_ID: "rzp_test_x", RAZORPAY_KEY_SECRET: "sec" };
  const { api, admin, payment } = await paidApi(env, fetchImpl);
  const r = await api.handleAsync("POST", "/api/payments/refund", { paymentId: payment.id }, auth(admin.token));
  assert.equal(r.status, 201);
  assert.equal(r.body.refund.status, "pending");
  assert.equal(r.body.refund.razorpayRefundId, "rfnd_123");
  assert.match(seen.url, /\/v1\/payments\/pay_123\/refund$/);
  assert.equal(JSON.parse(seen.opts.body).amount, 150000);
  assert.equal(JSON.parse(seen.opts.body).notes.refundId, r.body.refund.id);
  assert.equal(api.store.payments[0].status, "refund_pending");
  const dup = await api.handleAsync("POST", "/api/payments/refund", { paymentId: payment.id }, auth(admin.token));
  assert.equal(dup.body.refund.id, r.body.refund.id);
  assert.equal(api.store.refunds.length, 1);
  assert.equal(api.store.metrics.refundsCreated, 1);
});

test("Razorpay refund invalid/provider response never claimed; disabled honest", async () => {
  const badFetch = mockFetch((url) => url.includes("/orders")
    ? { status: 200, body: { id: "order_1", amount: 150000, currency: "INR" } }
    : { status: 200, body: { id: "rfnd_bad", payment_id: "pay_other", amount: 1, currency: "INR", status: "processed" } });
  const env = { RAZORPAY_KEY_ID: "k", RAZORPAY_KEY_SECRET: "s" };
  const { api, admin, payment } = await paidApi(env, badFetch);
  const r = await api.handleAsync("POST", "/api/payments/refund", { paymentId: payment.id, amount: 100 }, auth(admin.token));
  assert.equal(r.body.refund.status, "provider_error");
  assert.match(r.body.refund.message, /No refund is claimed/);
  assert.equal(api.store.payments[0].status, "paid");
  const direct = await createRazorpayRefund({ razorpayPaymentId: "pay_1", amountPaise: 100, env: {}, fetchImpl: badFetch });
  assert.equal(direct.status, "provider_disabled");
});

test("refund webhook reconciles existing record, processed/failed, no duplicate", async () => {
  const fetchImpl = mockFetch((url) => url.includes("/orders")
    ? { status: 200, body: { id: "order_1", amount: 150000, currency: "INR" } }
    : { status: 200, body: { id: "rfnd_123", payment_id: "pay_123", amount: 150000, currency: "INR", status: "pending" } });
  const env = { RAZORPAY_KEY_ID: "k", RAZORPAY_KEY_SECRET: "s" };
  const { api, admin, payment } = await paidApi(env, fetchImpl);
  await api.handleAsync("POST", "/api/payments/refund", { paymentId: payment.id }, auth(admin.token));
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec";
  try {
    const body = { id: "evt_refund_1", event: "refund.processed",
      payload: { refund: { entity: { id: "rfnd_123", payment_id: "pay_123", amount: 150000, currency: "INR", status: "processed", notes: { paymentId: payment.id } } } } };
    const raw = JSON.stringify(body);
    const sig = createHmac("sha256", "whsec").update(raw).digest("hex");
    const r = api.handle("POST", "/api/payments/webhook", body, { "x-razorpay-signature": sig }, raw);
    assert.equal(r.status, 200);
    assert.equal(api.store.refunds.length, 1);
    assert.equal(api.store.refunds[0].status, "processed");
    assert.equal(api.store.payments[0].status, "refunded");
    const dup = api.handle("POST", "/api/payments/webhook", body, { "x-razorpay-signature": sig }, raw);
    assert.equal(dup.body.payment.duplicate, true);
    assert.equal(api.store.refunds.length, 1);
  } finally { delete process.env.RAZORPAY_WEBHOOK_SECRET; }
});

test("infra CORS restricted to frontend with Lambda-consistent headers; alarms in template", async () => {
  const yaml = await readFile(new URL("../infra/template.yaml", import.meta.url), "utf8");
  assert.doesNotMatch(yaml, /AllowOrigins: \['\*'\]/);
  assert.match(yaml, /AllowOrigins: \['https:\/\/muhurat\.amplify\.app'\]/);
  assert.match(yaml, /AllowHeaders: \[content-type, idempotency-key, x-demo-session, authorization, x-razorpay-signature\]/);
  assert.match(yaml, /ALLOWED_ORIGIN: https:\/\/muhurat\.amplify\.app/);
  for (const name of ["MuhuratOverflow-Lambda-Errors", "MuhuratOverflow-APIGateway-5xx", "MuhuratOverflow-DynamoDB-ThrottledRequests"])
    assert.match(yaml, new RegExp(name));
  assert.match(yaml, /MuhuratBackupBucket/);
  assert.match(yaml, /ExpirationInDays: 30/);
});

test("independent backup artifact: separate Lambda storage, body has no snapshot, restore-check passes", async () => {
  let savedSnapshot = null, savedBackup = null;
  const persistence = {
    async load() { return savedSnapshot ? { payload: savedSnapshot, version: 1 } : null; },
    async save(payload) { savedSnapshot = payload; },
    async saveBackup(artifact) { savedBackup = artifact; return `dynamodb://MuhuratOverflow/BACKUP#production/${artifact.fileName}`; },
  };
  const handler = createHandler({ persistenceFor: () => persistence, env: {} });
  const res = await handler({ source: "muhurat.scheduler", "detail-type": "Scheduled Event", time: "2026-12-19T00:00:00Z" });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.backup.independent, true);
  assert.equal(body.backup.independentStored, true);
  assert.match(body.backup.storage, /^dynamodb:\/\/MuhuratOverflow\/BACKUP#production\//);
  assert.equal(body.backup.snapshot, undefined);
  assert.ok(savedBackup?.content.includes("muhurat-overflow-backup-v1"));
  assert.ok(!savedSnapshot.includes(savedBackup.content.slice(0, 80)) || savedSnapshot.length < savedBackup.content.length + 5000);
  // Restore drill on the exact independent artifact file.
  const dir = await mkdtemp(join(tmpdir(), "muhurat-backup-"));
  const file = join(dir, savedBackup.fileName);
  await writeFile(file, savedBackup.content);
  const { stdout } = await exec(process.execPath,
    [fileURLToPath(new URL("../scripts/restore-backup-check.mjs", import.meta.url)), file]);
  const out = JSON.parse(stdout);
  assert.equal(out.ok, true);
  assert.equal(out.isolated, true);
  assert.equal(out.counts.pools, body.backup.counts.pools);
});
