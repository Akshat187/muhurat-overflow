// Regression tests for P0-3 cancellation/refund/backup, security hardening,
// entity V3 refund reconciliation, and Windows/frontend bug fixes.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createApi, DEMO_DATE } from "../src/api.js";
import { createHandler, isMutating } from "../src/lambda.js";
import { reconcileRefundsAndPayouts, storeToEntityItems, entityItemsToStore } from "../src/entity-store.js";
import { submitManualUpiProof, reviewManualUpiProof, handleRazorpayWebhook } from "../src/production.js";
import { cancelPool, cancelBooking, recoverPool, artistCancelAssignment, commitShare } from "../src/rules.js";

const exec = promisify(execFile);
const auth = (token) => ({ authorization: `Bearer ${token}` });
const reg = (api, role, email, phone, extra = {}) =>
  api.handle("POST", "/api/auth/register", {
    role, name: `${role} user`, email, phone, area: "Sector 12",
    password: "password1234", shopName: `${role} studio`, dayRate: 4500,
    proofLink: `https://www.instagram.com/${role}-${phone.slice(-4)}`, ...extra,
  }).body;

function confirmedManualUpiApi() {
  const env = { MANUAL_UPI_ID: "owner@okhdfcbank" };
  const api = createApi({ env, scope: "production" });
  const admin = reg(api, "admin", "admin@p03.test", "9810000001");
  const salonA = reg(api, "salon", "salona@p03.test", "9810000002");
  const artist1 = reg(api, "artist", "artist1@p03.test", "9810000003", { dayRate: 4500 });
  const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
  api.handle("POST", "/api/bookings", {
    vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12",
    category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000, customerConsent: true,
  });
  api.handle("POST", "/api/accept", { poolId, artistId: "priya" });
  const payment = submitManualUpiProof(api.store, admin.user, {
    poolId, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, utr: "PAYUTR112233",
  }, env, new Date("2026-12-20T00:00:00Z"));
  reviewManualUpiProof(api.store, admin.user, { paymentId: payment.id, decision: "verify" });
  const payout = api.store.payouts.find((p) => p.paymentId === payment.id);
  return { api, admin, salonA, artist1, poolId, payment, payout, env };
}

test("security: anonymous client cannot spoof x-scheduler header on Lambda or api", async () => {
  const handler = createHandler({ env: { DISABLE_DYNAMODB: "1" } });
  const res = await handler({
    rawPath: "/api/jobs/run",
    requestContext: { http: { method: "POST", sourceIp: "1.2.3.4" } },
    headers: { "x-scheduler": "muhurat" },
    body: "{}",
  });
  assert.equal(res.statusCode, 401);
  assert.equal(JSON.parse(res.body).error, "AUTH_REQUIRED");
  assert.equal(res.headers["strict-transport-security"], "max-age=31536000; includeSubDomains");
  assert.equal(res.headers["permissions-policy"], "camera=(), microphone=(), geolocation=()");
  assert.equal(res.headers["content-security-policy"], "default-src 'none'; frame-ancestors 'none'");
  assert.equal(res.headers.vary, "Origin");
});

test("security: isMutating matches contact reveal so audit & rate limits persist", () => {
  assert.equal(isMutating("POST", "/api/admin/vendors/vendor-1/contact/reveal"), true);
  assert.equal(isMutating("POST", "/api/assignments/artist-cancel"), true);
  assert.equal(isMutating("POST", "/api/refunds/mark-refunded"), true);
  assert.equal(isMutating("GET", "/api/admin/vendors/vendor-1/contact/reveal"), false);
});

test("P0-3: admin cancels confirmed pool -> refunds pending, payouts blocked, notices added", () => {
  const { api, admin, poolId, payment, payout } = confirmedManualUpiApi();
  // Non-admin cannot cancel a confirmed pool.
  assert.throws(() => cancelPool(api.store, poolId, { actor: { id: "u-s", role: "salon" }, reason: "test" }), /admin/i);
  const cancelled = cancelPool(api.store, poolId, { actor: admin.user, reason: "artist_emergency" });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.cancellation.reason, "artist_emergency");
  assert.ok(cancelled.cancellation.feePolicy);
  assert.equal(payment.status, "refund_pending");
  assert.equal(payment.verificationState, "verified_owed_refund");
  assert.equal(payout.status, "blocked_refund_pending");
  assert.ok(cancelled.notices.some((n) => n.type === "pool_cancelled"));

  // Cancelling an already cancelled pool is rejected with 409.
  const again = api.handle("POST", "/api/pools/cancel", { poolId }, auth(admin.token));
  assert.equal(again.status, 409);

  // Payout cannot be marked paid once blocked / refund-pending.
  const payAttempt = api.handle("POST", "/api/payouts/mark-paid", { payoutId: payout.id, utr: "PAYOUT998877" }, auth(admin.token));
  assert.equal(payAttempt.status, 409);
  assert.equal(payAttempt.body.error, "PAYOUT_BLOCKED_REFUND");

  // Recover pool is blocked while refund_pending exists.
  assert.throws(() => recoverPool(api.store, poolId, DEMO_DATE), /refund-pending/i);
});

test("P0-3: manual UPI refund workflow validates UTR, original payer, duplicates, and entity V3", () => {
  const { api, admin, poolId, payment } = confirmedManualUpiApi();
  cancelPool(api.store, poolId, { actor: admin.user, reason: "weather" });
  const refund = api.store.refunds.find((r) => r.paymentId === payment.id);
  assert.ok(refund);

  // Razorpay refund endpoint must reject manual UPI payments.
  const rzAttempt = api.handle("POST", "/api/payments/refund", { paymentId: payment.id }, auth(admin.token));
  assert.equal(rzAttempt.status, 422);
  assert.equal(rzAttempt.body.error, "USE_MANUAL_REFUND");

  // Manual refund requires real UTR and original payer confirmation.
  const noUtr = api.handle("POST", "/api/refunds/mark-refunded", { refundId: refund.id, utr: "MANUAL", originalPayerConfirmed: true }, auth(admin.token));
  assert.equal(noUtr.status, 422);
  const noConfirm = api.handle("POST", "/api/refunds/mark-refunded", { refundId: refund.id, utr: "REFUND123456" }, auth(admin.token));
  assert.equal(noConfirm.status, 422);
  const dupPaymentUtr = api.handle("POST", "/api/refunds/mark-refunded", { refundId: refund.id, utr: "PAYUTR112233", originalPayerConfirmed: true }, auth(admin.token));
  assert.equal(dupPaymentUtr.status, 409);

  // Valid manual refund marks payment refunded and is idempotent on same UTR.
  const done = api.handle("POST", "/api/refunds/mark-refunded", { refundId: refund.id, utr: "REFUND123456", originalPayerConfirmed: true }, auth(admin.token));
  assert.equal(done.status, 200);
  assert.equal(done.body.refund.status, "refunded_manual");
  assert.equal(payment.status, "refunded");
  const repeat = api.handle("POST", "/api/refunds/mark-refunded", { refundId: refund.id, utr: "REFUND123456", originalPayerConfirmed: true }, auth(admin.token));
  assert.equal(repeat.status, 200);
  const diffUtr = api.handle("POST", "/api/refunds/mark-refunded", { refundId: refund.id, utr: "OTHER99887766", originalPayerConfirmed: true }, auth(admin.token));
  assert.equal(diffUtr.status, 409);

  // Entity V3 rows contain utrHash + utrLast4 only, never plain refund UTR.
  const { items } = storeToEntityItems(api.store);
  assert.ok(!JSON.stringify(items).includes("REFUND123456"));
  const report = reconcileRefundsAndPayouts(api.store, items);
  assert.equal(report.ok, true, JSON.stringify(report.checks));
  const rebuilt = entityItemsToStore(items);
  assert.equal(rebuilt.refunds[0].utrLast4, "3456");
  assert.equal(rebuilt.refunds[0].reference, null);
});

test("P0-3: artist post-accept cancellation falls back to backup, then unfilled + refund_pending", () => {
  const { api, poolId, payment, payout } = confirmedManualUpiApi();
  // First cancel: Priya -> Neha (backup, fee approval required because ₹4,800 > ₹4,500).
  const afterPriya = artistCancelAssignment(api.store, poolId, "priya", { reason: "sick" });
  assert.equal(afterPriya.status, "assigned");
  assert.equal(afterPriya.assignment.artist.id, "neha");
  assert.equal(afterPriya.assignment.feeApprovalRequired, true);
  assert.equal(payout.status, "cancelled_artist_withdrew");
  assert.ok(afterPriya.notices.some((n) => n.type === "artist_cancelled_backup_invited"));

  // Second cancel: Neha -> no backup left -> unfilled + refund_pending.
  const afterNeha = artistCancelAssignment(api.store, poolId, "neha", { reason: "travel_issue" });
  assert.equal(afterNeha.status, "unfilled");
  assert.equal(payment.status, "refund_pending");
});

test("P0-3: cancelBooking removes vendor from pool.commitments", () => {
  const api = createApi();
  const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
  commitShare(api.store, poolId, "demo-salon-a", { customerConsent: true });
  assert.ok(api.store.pools.get(poolId).commitments.includes("demo-salon-a"));
  cancelBooking(api.store, poolId, "demo-salon-a");
  assert.ok(!api.store.pools.get(poolId).commitments.includes("demo-salon-a"));
});

test("P0-3: createRefundRecord rejects duplicate refund_pending and refund.failed preserves partially_refunded", () => {
  const env = { RAZORPAY_KEY_ID: "k", RAZORPAY_KEY_SECRET: "s", RAZORPAY_WEBHOOK_SECRET: "wh" };
  const api = createApi({ env });
  const admin = reg(api, "admin", "adm@rz.test", "9810000099");
  api.store.payments.push({
    id: "pay-rz", poolId: "p1", vendorId: "demo-salon-a", amount: 1500,
    amountPaise: 150000, currency: "INR", provider: "razorpay",
    status: "partially_refunded", razorpayPaymentId: "pay_rz1",
  });
  api.store.refunds.push({
    id: "refund-pay-rz-1", paymentId: "pay-rz", amount: 500, amountPaise: 50000,
    status: "processed", razorpayRefundId: "rfnd_ok",
  });
  api.store.refunds.push({
    id: "refund-pay-rz-2", paymentId: "pay-rz", amount: 1000, amountPaise: 100000,
    status: "refund_pending", previousPaymentStatus: "partially_refunded",
  });
  const dup = api.handle("POST", "/api/payments/refund", { paymentId: "pay-rz", amount: 1000 }, auth(admin.token));
  assert.equal(dup.body.refund.id, "refund-pay-rz-2");
  assert.equal(api.store.refunds.length, 2);

  // Simulate refund.failed on a separate pending refund; status must revert to partially_refunded, not paid.
  api.store.refunds[1].status = "pending";
  const body = { id: "evt_fail_1", event: "refund.failed", payload: { refund: { entity: { id: "rfnd_fail", payment_id: "pay_rz1", amount: 100000, currency: "INR", status: "failed", notes: { refundId: "refund-pay-rz-2", paymentId: "pay-rz" } } } } };
  const raw = JSON.stringify(body);
  const sig = createHmac("sha256", "wh").update(raw).digest("hex");
  handleRazorpayWebhook(api.store, body, sig, env, raw);
  assert.equal(api.store.payments[0].status, "partially_refunded");
});

test("P0-3: Lambda saves state before backup, tolerates backup failure, and sweeps orphans in dual mode", async () => {
  const order = [];
  let saved = null, swept = 0;
  const persistence = {
    async load() { return saved; },
    async loadEntities() { return null; },
    async save(payload, expected) { order.push("save"); saved = { payload, version: expected === null ? 1 : expected + 1 }; },
    async saveEntities() { order.push("saveEntities"); },
    async saveBackup() { order.push("saveBackup"); throw new Error("s3 down"); },
    async sweepOrphanGenerations() { swept++; return { scanned: 1, deleted: 0 }; },
  };
  const handler = createHandler({ persistenceFor: () => persistence, env: { STORAGE_MODE: "dual" } });
  const res = await handler({ source: "muhurat.scheduler", "detail-type": "Scheduled Event", time: "2026-12-20T00:00:00Z" });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.backup.independentStored, false);
  assert.equal(body.backup.storage, "backup-write-failed");
  assert.equal(order[0], "save");
  assert.ok(order.indexOf("saveBackup") > order.indexOf("save"));
  assert.equal(swept, 1);
  assert.ok(saved, "job state must still persist when backup write fails");
});

test("P0-3: restore-backup-check verifies refunds and notifications counts", async () => {
  const api = createApi();
  const backup = api.handle("POST", "/api/jobs/run", { now: "2026-12-20T00:00:00Z" }, { "x-scheduler": "muhurat" });
  assert.equal(backup.status, 200);
  const dir = await mkdtemp(join(tmpdir(), "muhurat-restore-"));
  const file = join(dir, "b.json");
  const { createIndependentBackup } = await import("../src/production.js");
  const { serializeStore } = await import("../src/persistence.js");
  const art = createIndependentBackup(api.store, serializeStore, new Date("2026-12-20T00:00:00Z"));
  await writeFile(file, art.content);
  const script = fileURLToPath(new URL("../scripts/restore-backup-check.mjs", import.meta.url));
  const { stdout } = await exec(process.execPath, [script, file]);
  const out = JSON.parse(stdout);
  assert.equal(out.ok, true);
  assert.equal(out.counts.refunds, 0);
  assert.equal(out.counts.notifications, 0);
});

test("static guards: poolLink uses lastState, register draft cleared on submit, customHttp.yml present", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /pool\?\.date \|\| state\?\.demoDate/);
  assert.match(app, /pool\?\.date \|\| lastState\?\.demoDate/);
  assert.match(app, /localStorage\.removeItem\("muhurat-register-draft"\)/);
  assert.doesNotMatch(app, /\|\| "2026-12-27"/);
  assert.match(app, /encodeURIComponent\(b\.dataset\.reveal\)/);
  assert.match(app, /data-refund-paid/);
  const httpYml = readFileSync(new URL("../customHttp.yml", import.meta.url), "utf8");
  assert.match(httpYml, /Strict-Transport-Security/);
  assert.match(httpYml, /Permissions-Policy/);
  assert.match(httpYml, /Content-Security-Policy/);
  assert.match(httpYml, /https:\/\/1eopxtx3pi\.execute-api\.ap-southeast-2\.amazonaws\.com/);
});

test("P0-3 polish: redacted backup export strips PII/sessions/OTPs while default stays restorable", () => {
  const { api, admin } = confirmedManualUpiApi();
  const full = api.handle("GET", "/api/admin/backup", {}, auth(admin.token));
  assert.equal(full.status, 200);
  assert.equal(full.body.format, "muhurat-overflow-backup-v1");
  assert.ok(full.body.snapshot.includes("PAYUTR112233"));

  const red = api.handle("GET", "/api/admin/backup?redact=1", {}, auth(admin.token));
  assert.equal(red.status, 200);
  assert.equal(red.body.redacted, true);
  assert.equal(red.body.format, "muhurat-overflow-backup-redacted-v1");
  assert.ok(!red.body.snapshot.includes("PAYUTR112233"));
  assert.ok(!red.body.snapshot.includes("9810000001"));
  const parsed = JSON.parse(red.body.snapshot);
  assert.deepEqual(parsed.sessions, []);
  assert.deepEqual(parsed.otps, []);
  assert.deepEqual(parsed.rateLimits, {});
});

test("P0-3 polish: backupArtifacts increments only after saveBackup succeeds; dualWrite drift surfaces in monitoring", async () => {
  let saved = null;
  const failPersistence = {
    async load() { return saved; },
    async loadEntities() { return null; },
    async save(payload, expected) { saved = { payload, version: expected === null ? 1 : expected + 1 }; },
    async saveEntities() { throw new Error("entity write boom"); },
    async saveBackup() { throw new Error("s3 down"); },
    async sweepOrphanGenerations() { return { scanned: 0, deleted: 0 }; },
  };
  const hFail = createHandler({ persistenceFor: () => failPersistence, env: { STORAGE_MODE: "dual" } });
  const rFail = await hFail({ source: "muhurat.scheduler", "detail-type": "Scheduled Event", time: "2026-12-20T00:00:00Z" });
  assert.equal(rFail.statusCode, 200);
  const bFail = JSON.parse(rFail.body);
  assert.equal(bFail.backup.independentStored, false);
  assert.equal(bFail.backup.storage, "backup-write-failed");
  assert.equal(bFail.state?.production?.metrics?.backupArtifacts || 0, 0);

  const okPersistence = {
    async load() { return saved; },
    async loadEntities() { return null; },
    async save(payload, expected) { saved = { payload, version: expected === null ? 1 : expected + 1 }; },
    async saveEntities() {},
    async saveBackup() { return "s3://bucket/b.json"; },
    async sweepOrphanGenerations() { return { scanned: 0, deleted: 0 }; },
  };
  const { monitoring } = await import("../src/production.js");
  assert.equal(monitoring(createApi().store).dualWrite.ok, false);
  const hOk = createHandler({ persistenceFor: () => okPersistence, env: { STORAGE_MODE: "dual" } });
  const rOk = await hOk({ source: "muhurat.scheduler", "detail-type": "Scheduled Event", time: "2026-12-20T01:00:00Z" });
  assert.equal(JSON.parse(rOk.body).backup.independentStored, true);
  assert.equal(monitoring(createApi().store).dualWrite.ok, true);
});

test("P0-3 polish: cancelBooking { all: true }, cancelPool feeNote, verified priority refund notice, UI wiring", async () => {
  const { api, admin, poolId } = confirmedManualUpiApi();
  const c = cancelPool(api.store, poolId, { actor: admin.user, reason: "venue_issue" });
  assert.match(c.cancellation.feeNote, /manual-mediation/i);

  const api2 = createApi();
  const pid2 = `${DEMO_DATE}|sector 12|party-makeup`;
  commitShare(api2.store, pid2, "demo-salon-a", { customerConsent: true });
  cancelBooking(api2.store, pid2, "demo-salon-a", { all: true });
  assert.ok(!api2.store.pools.get(pid2).bookings.some((b) => b.vendorId === "demo-salon-a"));
  assert.ok(!api2.store.pools.get(pid2).commitments.includes("demo-salon-a"));

  // Priority refund notice when verified salon payment is impacted by another salon's expired UPI.
  const api3 = confirmedManualUpiApi();
  const pB = submitManualUpiProof(api3.api.store, api3.admin.user, {
    poolId: api3.poolId, vendorId: "demo-salon-b", amount: 1500, amountPaise: 1500 * 100, utr: "PENDUTR445566",
  }, api3.env, new Date("2026-12-20T00:00:00Z"));
  const { runScheduledJobs, poolCutoffAt } = await import("../src/rules.js");
  const cutoff = poolCutoffAt(api3.api.store.pools.get(api3.poolId));
  runScheduledJobs(api3.api.store, new Date(cutoff.getTime() + 1000));
  const pool3 = api3.api.store.pools.get(api3.poolId);
  assert.ok(pool3.unfilledDetails.affectedVerifiedPaymentIds.includes(api3.payment.id));
  assert.ok(pool3.unfilledDetails.expiredUnverifiedPaymentIds.includes(pB.id));
  assert.ok(pool3.notices.some((n) => n.type === "verified_payments_priority_refund"));

  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(app, /data-artist-cancel/);
  assert.match(app, /data-admin-pool-cancel/);
  assert.match(app, /adminBackupRedactedBtn/);
  assert.match(app, /import\("\.\/demo-engine\.js"\)/);
  assert.match(app, /heroImg\.style\.setProperty\("--par"/);
  assert.match(html, /id="adminBackupRedactedBtn"/);
  assert.match(html, /data-i18n="heroTitle">Pool\. Plan\. Prosper\.</);
});

test("redacted backup scrubs ALL collections (waitlist, audit, trace, pool bookings, idempotency, notifications, payments)", async () => {
  const { redactSnapshot } = await import("../src/production.js");
  const raw = JSON.stringify({
    version: 3,
    users: [["u1", { id: "u1", name: "Owner", email: "owner@secret.in", phone: "9876501234", password: { salt: "s1", digest: "d1" } }]],
    vendors: [["v1", { id: "v1", shopName: "Glow", phone: "9876505678", contactVault: { ct: "cipher" }, proofLink: "https://instagram.com/glow" }]],
    pools: [["p1", {
      id: "p1", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", status: "cancelled",
      bookings: [{ vendorId: "v1", vendor: "Glow", slot: "10:00", count: 2, customerPhone: "9876509999", note: "call +919876501234 or wa.me/919876501234 UTRSECRET9988" }],
      notices: [{ type: "pool_cancelled", message: "Contact 9876501234 ref PAYOUTREF7766" }],
      ledger: [{ id: "l1", note: "REFUNDREF5544" }],
    }]],
    idempotency: [["secret-idem-key", { fingerprint: "9876501234", result: { ok: true, utr: "UTRSECRET9988" } }]],
    trace: [{ seq: 1, event: "test", note: "9876505678 UTRSECRET9988", phone: "9876505678" }],
    audit: [{ seq: 1, action: "manual_refund_paid", details: { utr: "REFUNDREF5544", phone: "9876501234", email: "owner@secret.in", note: "9876509999 PAYOUTREF7766" } }],
    waitlist: [{ id: "w1", categoryId: "mehndi", email: "lead@secret.in", phone: "9876504321", phoneHash: "deadbeefhash", name: "Lead" }],
    payments: [{ id: "pay-1", provider: "manual_upi", status: "refunded", utr: "UTRSECRET9988", payerNote: "from 9876501234" }],
    payouts: [{ id: "po-1", status: "blocked_refund_pending", reference: "PAYOUTREF7766" }],
    refunds: [{ id: "rf-1", status: "refunded_manual", reference: "REFUNDREF5544", note: "sent to 9876501234" }],
    notifications: [{ id: "n1", waLink: "https://wa.me/919876501234?text=hi", message: "Call 9876501234 UTRSECRET9988" }],
    webhookEvents: [{ id: "wh-1", event: "refund.processed", note: "UTRSECRET9988 9876501234" }],
    backupRecords: [{ id: "br-1", note: "PAYOUTREF7766" }],
    sessions: [["tokhash", { userId: "u1" }]],
    otps: [["9876501234|login", { codeHash: "abc", devCode: "123456" }]],
    rateLimits: { "iphash": [1, 2, 3] },
    metrics: { backups: 1 },
  });
  const redactedStr = redactSnapshot(raw);
  for (const forbidden of [
    "9876501234", "9876505678", "9876509999", "9876504321",
    "UTRSECRET9988", "PAYOUTREF7766", "REFUNDREF5544",
    "wa.me/919876501234", "owner@secret.in", "lead@secret.in",
    "deadbeefhash", "secret-idem-key", "tokhash", "123456", "d1",
  ]) {
    assert.ok(!redactedStr.includes(forbidden), `redacted backup leaked: ${forbidden}`);
  }
  const parsed = JSON.parse(redactedStr);
  assert.equal(parsed.redacted, true);
  assert.deepEqual(parsed.sessions, []);
  assert.deepEqual(parsed.otps, []);
  assert.deepEqual(parsed.rateLimits, {});
  assert.deepEqual(parsed.idempotency, []);
  assert.equal(parsed.users[0][1].password, null);
  assert.equal(parsed.vendors[0][1].contactVault, "[redacted]");
  assert.equal(parsed.notifications[0].waLink, "[redacted]");
  assert.equal(parsed.payments[0].utr, "••••9988");
});

test("focused P0-3 HTTP API: artist cancel auth/failover, admin cancel, refund notices, restore rejects redacted", async () => {
  const { api, admin, salonA, poolId, payment, payout } = confirmedManualUpiApi();
  // Unauthenticated and non-admin salon blocked from cancelling confirmed pool.
  assert.equal(api.handle("POST", "/api/pools/cancel", { poolId, reason: "nope" }).status, 401);
  assert.equal(api.handle("POST", "/api/pools/cancel", { poolId, reason: "nope" }, auth(salonA.token)).status, 403);
  // Wrong artist blocked from artist-cancel (demo artist uses priya; salonA cannot cancel).
  assert.equal(api.handle("POST", "/api/assignments/artist-cancel", { poolId, artistId: "priya", reason: "x" }, auth(salonA.token)).status, 403);
  // Admin can invoke artist-cancel -> backup Neha invited with feeApprovalRequired, payout blocked.
  const ac1 = api.handle("POST", "/api/assignments/artist-cancel", { poolId, artistId: "priya", reason: "emergency" }, auth(admin.token));
  assert.equal(ac1.status, 200);
  assert.equal(ac1.body.pool.assignment.artist.id, "neha");
  assert.equal(ac1.body.pool.assignment.feeApprovalRequired, true);
  assert.equal(payout.status, "cancelled_artist_withdrew");
  assert.ok(ac1.body.pool.notices.some((n) => n.type === "artist_cancelled_backup_invited"));
  // Admin cancels the assigned pool -> unfilled/cancelled notice + verified refund_pending + redacted backup rejected by restore script.
  const c = api.handle("POST", "/api/pools/cancel", { poolId, reason: "admin_override" }, auth(admin.token));
  assert.equal(c.status, 200);
  assert.equal(payment.status, "refund_pending");
  assert.equal(payment.verificationState, "verified_owed_refund");
  assert.ok(c.body.pool.notices.some((n) => n.type === "pool_cancelled"));
  assert.equal(api.handle("POST", "/api/assignments/artist-cancel", { poolId, artistId: "neha", reason: "late" }, auth(admin.token)).status, 409);

  // Restore drill MUST reject redacted backup format.
  const red = api.handle("GET", "/api/admin/backup?redact=1", {}, auth(admin.token));
  const dir = await mkdtemp(join(tmpdir(), "muhurat-red-"));
  const file = join(dir, "redacted.json");
  await writeFile(file, JSON.stringify(red.body));
  const script = fileURLToPath(new URL("../scripts/restore-backup-check.mjs", import.meta.url));
  await assert.rejects(() => exec(process.execPath, [script, file]), /Unknown backup format/);
});

test("remaining fixes: favicon assets, meta CSP without frame-ancestors, map fallback width/height", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const redesign = readFileSync(new URL("../public/redesign.js", import.meta.url), "utf8");
  const serverSrc = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  const svg = readFileSync(new URL("../public/favicon.svg", import.meta.url), "utf8");
  const ico = readFileSync(new URL("../public/favicon.ico", import.meta.url));
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  const cspMatch = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  assert.ok(cspMatch, "index.html must include meta CSP for Amplify Gen 3");
  assert.doesNotMatch(cspMatch[1], /frame-ancestors/, "meta CSP must omit frame-ancestors");
  for (const origin of [
    "https://sentineltrace.4.188.117.135.sslip.io",
    "https://checkout.razorpay.com",
    "https://api.razorpay.com",
    "https://www.google.com",
    "https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com",
  ]) {
    assert.ok(cspMatch[1].includes(origin), `meta CSP missing ${origin}`);
  }
  assert.match(html, /rel="icon" type="image\/svg\+xml" href="favicon\.svg"/);
  assert.match(html, /rel="icon" href="favicon\.ico"/);
  assert.match(svg, /<svg/);
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 1);
  assert.match(serverSrc, /"\.ico": "image\/x-icon"/);
  assert.match(redesign, /fb\.width=800;fb\.height=600;fb\.src="assets\/route-map-real\.png"/);
  assert.match(redesign, /fb\.className = "map-fallback"; fb\.loading = "lazy"; fb\.width = 840; fb\.height = 520;/);
});

test("remaining fixes: dual-write health persists across cold starts in dual mode and makes 0 calls in snapshot mode", async () => {
  const { getDualWriteStatus, hydrateDualWriteStatus, monitoring } = await import("../src/production.js");
  // Reset cleanly for this test.
  hydrateDualWriteStatus({ ok: true, failures: 0, lastError: null, lastErrorAt: null, lastOkAt: null, persisted: false, storage: "in-memory" });
  let savedSnap = null;
  let savedHealth = null;
  let healthReads = 0;
  let healthWrites = 0;

  const makeStore = (shouldFail) => ({
    async load() { return savedSnap; },
    async loadEntities() { return null; },
    async save(payload, expected) { savedSnap = { payload, version: expected === null ? 1 : expected + 1 }; },
    async saveEntities() { if (shouldFail) { const e = new Error("throttle"); e.name = "ProvisionedThroughputExceededException"; throw e; } },
    async saveBackup() { return "s3://bucket/b.json"; },
    async sweepOrphanGenerations() { return { scanned: 0, deleted: 0 }; },
    async loadDualWriteStatus() { healthReads++; return savedHealth ? { ...savedHealth } : null; },
    async saveDualWriteStatus(st) { healthWrites++; savedHealth = { ...st, persisted: true, storage: "dynamodb-health-item" }; return { ...savedHealth }; },
  });

  // Snapshot mode: 0 extra health reads/writes ($0/mo).
  const hSnap = createHandler({ persistenceFor: () => makeStore(false), env: { STORAGE_MODE: "snapshot" } });
  const rSnap = await hSnap({ source: "muhurat.scheduler", "detail-type": "Scheduled Event", time: "2026-12-20T00:00:00Z" });
  assert.equal(rSnap.statusCode, 200);
  assert.equal(healthReads, 0);
  assert.equal(healthWrites, 0);

  // Dual mode failure persists across simulated cold start.
  const h1 = createHandler({ persistenceFor: () => makeStore(true), env: { STORAGE_MODE: "dual" } });
  await h1({ source: "muhurat.scheduler", "detail-type": "Scheduled Event", time: "2026-12-20T01:00:00Z" });
  assert.equal(savedHealth.ok, false);
  assert.equal(savedHealth.failures, 1);
  assert.equal(savedHealth.lastError, "ProvisionedThroughputExceededException");
  assert.equal(savedHealth.persisted, true);

  // Simulate cold start resetting in-memory state, then second failure accumulates count from DynamoDB.
  hydrateDualWriteStatus({ ok: true, failures: 0, lastError: null, lastErrorAt: null, lastOkAt: null, persisted: false, storage: "in-memory" });
  const h2 = createHandler({ persistenceFor: () => makeStore(true), env: { STORAGE_MODE: "dual" } });
  await h2({ source: "muhurat.scheduler", "detail-type": "Scheduled Event", time: "2026-12-20T02:00:00Z" });
  assert.equal(savedHealth.ok, false);
  assert.equal(savedHealth.failures, 2);
  assert.equal(monitoring(createApi().store).health.checks.dualWritePersisted, true);

  // Simulate cold start then recovery on scheduled tick.
  hydrateDualWriteStatus({ ok: true, failures: 0, lastError: null, lastErrorAt: null, lastOkAt: null, persisted: false, storage: "in-memory" });
  const h3 = createHandler({ persistenceFor: () => makeStore(false), env: { STORAGE_MODE: "dual" } });
  await h3({ source: "muhurat.scheduler", "detail-type": "Scheduled Event", time: "2026-12-20T03:00:00Z" });
  assert.equal(savedHealth.ok, true);
  assert.equal(savedHealth.failures, 2);
  assert.equal(getDualWriteStatus().persisted, true);
});
