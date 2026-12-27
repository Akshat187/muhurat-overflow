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
    poolId, vendorId: "demo-salon-a", amount: 1500, utr: "PAYUTR112233",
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
    poolId: api3.poolId, vendorId: "demo-salon-b", amount: 1500, utr: "PENDUTR445566",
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
