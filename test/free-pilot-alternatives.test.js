// Free pilot alternatives: email OTP (Brevo/SMTP, key-gated), manual UPI
// proof + admin verify (not a gateway), SNS checklist steps, snapshot
// size guard + migration plan. Mocks only — no real email/money/AWS.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createApi } from "../src/api.js";
import { createHandler, isMutating } from "../src/lambda.js";
import { emailOtpConfig, sendOtpEmail } from "../src/providers.js";
import { monitoring, providerSetupChecklist, providerStatus } from "../src/production.js";
import { SNAPSHOT_MIGRATION_PLAN, SnapshotTooLargeError, assertSnapshotWithinLimit, snapshotSizeInfo } from "../src/persistence.js";

const mockFetch = (handler) => async (url, opts) => {
  const r = handler(url, opts);
  return { ok: r.status < 300, status: r.status, json: async () => r.body };
};
const BREVO_ENV = { EMAIL_OTP_PROVIDER: "brevo", BREVO_API_KEY: "mock-brevo-key", EMAIL_FROM: "owner@example.com" };
const UPI_ENV = { MANUAL_UPI_ID: "owner@okhdfcbank", MANUAL_UPI_PAYEE_NAME: "Muhurat Pilot" };

function confirmedApi(options = {}) {
  const api = createApi(options);
  const pool = api.handle("GET", "/api/state").body.pools[0];
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: pool.date, area: pool.area,
    category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000, _today: "2026-12-17" });
  api.handle("POST", "/api/accept", { poolId: pool.id, artistId: "priya" });
  return { api, pool };
}
const registerAdmin = (api, email = "admin@example.com", phone = "9811111111") =>
  api.handle("POST", "/api/auth/register",
    { role: "admin", name: "Admin", email, phone, area: "Hyderabad", password: "password123" }).body;

test("email OTP disabled without owner key: nothing sent, honest label", async () => {
  assert.equal(emailOtpConfig({}).configured, false);
  assert.equal(emailOtpConfig({ EMAIL_OTP_PROVIDER: "brevo", EMAIL_FROM: "o@x.in" }).configured, false);
  assert.equal(providerStatus({}).otp.emailConfigured, false);
  assert.match(providerStatus({}).otp.label, /owner email\/SMS keys pending/);
  const api = createApi({ env: {} });
  const r = await api.handleAsync("POST", "/api/auth/otp/request", { channel: "email", email: "a@x.in", purpose: "login" });
  assert.equal(r.body.sent, false);
  assert.equal(r.body.delivery, "provider_not_configured");
  assert.match(r.body.message, /no email was sent/);
});

test("Brevo email OTP: mock send, login once, reuse fails, metrics", async () => {
  let seen;
  const fetchImpl = mockFetch((url, opts) => { seen = { url, opts };
    return { status: 201, body: { messageId: "msg-1" } }; });
  const api = createApi({ env: { ...BREVO_ENV, OTP_DEV_CODE_ENABLED: "1" }, fetch: fetchImpl });
  const user = api.handle("POST", "/api/auth/register",
    { role: "salon", name: "Salon", email: "salon@example.com", phone: "9812222222",
      area: "Banjara Hills", shopName: "Glow", proofLink: "https://example.com/glow", password: "password123" }).body;
  assert.ok(user.token);
  const req = await api.handleAsync("POST", "/api/auth/otp/request",
    { channel: "email", email: "salon@example.com", purpose: "login" });
  assert.equal(req.body.sent, true);
  assert.equal(req.body.delivery, "brevo_email_sent");
  assert.match(seen.url, /api\.brevo\.com\/v3\/smtp\/email/);
  assert.equal(seen.opts.headers["api-key"], "mock-brevo-key");
  const sentBody = JSON.parse(seen.opts.body);
  assert.equal(sentBody.sender.email, "owner@example.com");
  assert.equal(sentBody.to[0].email, "salon@example.com");
  assert.match(sentBody.textContent, new RegExp(req.body.devCode));
  assert.equal(api.store.metrics.emailOtpSent, 1);
  const login = api.handle("POST", "/api/auth/otp/login",
    { channel: "email", email: "salon@example.com", code: req.body.devCode });
  assert.equal(login.status, 200);
  assert.ok(login.body.token);
  const reuse = api.handle("POST", "/api/auth/otp/login",
    { channel: "email", email: "salon@example.com", code: req.body.devCode });
  assert.equal(reuse.status, 401);
});

test("SMTP email OTP via injected transport; failure invalidates code", async () => {
  const env = { EMAIL_OTP_PROVIDER: "smtp", SMTP_HOST: "smtp.example.com", SMTP_PORT: "587",
    SMTP_USER: "owner@example.com", SMTP_PASS: "mock-pass", EMAIL_FROM: "owner@example.com",
    OTP_DEV_CODE_ENABLED: "1" };
  assert.equal(emailOtpConfig(env).configured, true);
  let sentMail;
  const api = createApi({ env, smtpSend: async (mail) => { sentMail = mail; return { ok: true, ref: "smtp-1" }; } });
  api.handle("POST", "/api/auth/register",
    { role: "artist", name: "Artist", email: "artist@example.com", phone: "9813333333",
      area: "Madhapur", shopName: "Artist", dayRate: 7000, proofLink: "https://example.com/artist", password: "password123" });
  const req = await api.handleAsync("POST", "/api/auth/otp/request",
    { channel: "email", email: "artist@example.com", purpose: "login" });
  assert.equal(req.body.delivery, "smtp_email_sent");
  assert.equal(sentMail.to, "artist@example.com");
  assert.match(sentMail.text, new RegExp(req.body.devCode));
  // Provider failure: code must not stay usable.
  const failing = createApi({ env, smtpSend: async () => ({ ok: false }) });
  failing.handle("POST", "/api/auth/register",
    { role: "artist", name: "Artist", email: "artist@example.com", phone: "9813333333",
      area: "Madhapur", shopName: "Artist", dayRate: 7000, proofLink: "https://example.com/artist", password: "password123" });
  const bad = await failing.handleAsync("POST", "/api/auth/otp/request",
    { channel: "email", email: "artist@example.com", purpose: "login" });
  assert.equal(bad.body.sent, false);
  assert.equal(failing.store.metrics.emailOtpFailed, 1);
  const login = failing.handle("POST", "/api/auth/otp/login",
    { channel: "email", email: "artist@example.com", code: bad.body.devCode });
  assert.equal(login.status, 401);
  assert.equal((await sendOtpEmail({ email: "a@x.in", code: "123456", env: {} })).delivery,
    "email_provider_not_configured");
});

test("manual UPI disabled without owner UPI ID; status labelled not gateway", () => {
  const { api, pool } = confirmedApi({ env: {} });
  const admin = registerAdmin(api);
  assert.equal(providerStatus({}).manualUpi.configured, false);
  const r = api.handle("POST", "/api/payments/manual-upi/submit",
    { poolId: pool.id, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, utr: "UTR123456789" },
    { authorization: `Bearer ${admin.token}` });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "MANUAL_UPI_DISABLED");
  assert.match(providerStatus(UPI_ENV).manualUpi.label, /not a payment gateway/);
});

test("manual UPI proof: exact amount, duplicate UTR blocked, admin verify creates payout", () => {
  const { api, pool } = confirmedApi({ env: UPI_ENV });
  const admin = registerAdmin(api);
  const auth = { authorization: `Bearer ${admin.token}` };
  const wrong = api.handle("POST", "/api/payments/manual-upi/submit",
    { poolId: pool.id, vendorId: "demo-salon-a", amount: 1400, amountPaise: 1400 * 100, utr: "UTR123456789" }, auth);
  assert.equal(wrong.body.error, "AMOUNT_MISMATCH");
  const badProof = api.handle("POST", "/api/payments/manual-upi/submit",
    { poolId: pool.id, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, utr: "UTR123456789", proofLink: "http://x" }, auth);
  assert.equal(badProof.body.error, "BAD_PROOF_LINK");
  const sub = api.handle("POST", "/api/payments/manual-upi/submit",
    { poolId: pool.id, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, utr: "utr-1234 56789",
      proofLink: "https://example.com/proof" }, auth);
  assert.equal(sub.status, 201);
  assert.equal(sub.body.payment.status, "manual_upi_pending_verification");
  assert.equal(sub.body.payment.provider, "manual_upi");
  assert.match(sub.body.payment.message, /not a payment gateway/);
  const dup = api.handle("POST", "/api/payments/manual-upi/submit",
    { poolId: pool.id, vendorId: "demo-salon-b", amount: 1500, amountPaise: 1500 * 100, utr: "UTR123456789" }, auth);
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error, "DUPLICATE_UTR");
  // Non-admin cannot review.
  const salon = api.handle("POST", "/api/auth/register",
    { role: "salon", name: "Salon S", email: "s@example.com", phone: "9814444444",
      area: "Banjara Hills", shopName: "Salon S", proofLink: "https://example.com/s", password: "password123" }).body;
  const forbidden = api.handle("POST", "/api/payments/manual-upi/review",
    { paymentId: sub.body.payment.id, decision: "verify" },
    { authorization: `Bearer ${salon.token}` });
  assert.equal(forbidden.status, 403);
  const verified = api.handle("POST", "/api/payments/manual-upi/review",
    { paymentId: sub.body.payment.id, decision: "verify", note: "Seen in bank app" }, auth);
  assert.equal(verified.body.payment.status, "paid_manual_upi");
  assert.equal(verified.body.payment.paidVia, "manual_upi_admin_verified");
  assert.equal(api.store.payouts.length, 1);
  assert.equal(api.store.payouts[0].status, "pending_manual_payout");
  assert.equal(api.store.metrics.manualUpiVerified, 1);
  // Re-review blocked.
  assert.equal(api.handle("POST", "/api/payments/manual-upi/review",
    { paymentId: sub.body.payment.id, decision: "verify" }, auth).status, 409);
});

test("manual UPI reject allows corrected resubmission, no payout", () => {
  const { api, pool } = confirmedApi({ env: UPI_ENV });
  const admin = registerAdmin(api);
  const auth = { authorization: `Bearer ${admin.token}` };
  const sub = api.handle("POST", "/api/payments/manual-upi/submit",
    { poolId: pool.id, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, utr: "WRONGUTR123" }, auth).body.payment;
  const rejected = api.handle("POST", "/api/payments/manual-upi/review",
    { paymentId: sub.id, decision: "reject", note: "UTR not found" }, auth);
  assert.equal(rejected.body.payment.status, "manual_upi_rejected");
  assert.equal(api.store.payouts.length, 0);
  const again = api.handle("POST", "/api/payments/manual-upi/submit",
    { poolId: pool.id, vendorId: "demo-salon-a", amount: 1500, amountPaise: 1500 * 100, utr: "RIGHTUTR456" }, auth);
  assert.equal(again.status, 201);
  assert.equal(again.body.payment.id, sub.id);
  assert.equal(again.body.payment.status, "manual_upi_pending_verification");
});

test("SNS checklist has exact owner steps; free alternatives listed first", () => {
  const checklist = providerSetupChecklist({});
  assert.deepEqual(checklist.slice(0, 3).map((x) => x.key), ["email-otp", "otp", "manual-upi"]);
  const alerts = checklist.find((x) => x.key === "alerts");
  assert.equal(alerts.status, "owner_pending");
  const steps = alerts.steps.join("\n");
  assert.match(steps, /ap-southeast-2/);
  assert.match(steps, /Confirm subscription/);
  for (const name of ["MuhuratOverflow-Lambda-Errors", "MuhuratOverflow-APIGateway-5xx",
    "MuhuratOverflow-DynamoDB-ThrottledRequests"]) assert.ok(steps.includes(name), name);
  assert.match(steps, /Set alarm state to ALARM/);
  assert.match(steps, /Only after the test email arrives/);
  assert.ok(!JSON.stringify(checklist).includes("mock-brevo-key"));
});

test("snapshot size guard: levels, hard refusal, monitoring + migration plan", () => {
  const { api } = confirmedApi();
  const info = snapshotSizeInfo(api.store, {});
  assert.equal(info.level, "ok");
  assert.ok(info.bytes > 0 && info.percentOfDynamoLimit < 100);
  assert.ok(info.largest.length > 0);
  const warn = snapshotSizeInfo(api.store, { SNAPSHOT_WARN_BYTES: "10", SNAPSHOT_MAX_BYTES: "10000000" });
  assert.equal(warn.level, "warn");
  assert.throws(() => assertSnapshotWithinLimit(api.snapshot(), { SNAPSHOT_MAX_BYTES: "10" }),
    (e) => e instanceof SnapshotTooLargeError && e.status === 507 && e.code === "SNAPSHOT_TOO_LARGE");
  const mon = monitoring(api.store, {});
  assert.equal(mon.snapshot.level, "ok");
  assert.equal(mon.health.checks.snapshot.bytes, mon.snapshot.bytes);
  assert.ok(SNAPSHOT_MIGRATION_PLAN.some((x) => /Dual-write/.test(x)));
  assert.ok(SNAPSHOT_MIGRATION_PLAN.some((x) => /Backfill/.test(x)));
  assert.ok(SNAPSHOT_MIGRATION_PLAN.some((x) => /rollback/.test(x)));
});

test("Lambda refuses oversized snapshot save with 507 and does not persist", async () => {
  let saves = 0;
  const persistence = { async load() { return null; }, async save() { saves++; } };
  const handler = createHandler({ persistence, invokeBedrock: null,
    env: { SNAPSHOT_MAX_BYTES: "10" } });
  const r = await handler({ rawPath: "/api/state",
    requestContext: { http: { method: "GET", sourceIp: "127.0.0.1" } }, headers: {} });
  assert.equal(r.statusCode, 507);
  assert.equal(JSON.parse(r.body).error, "SNAPSHOT_TOO_LARGE");
  assert.equal(saves, 0);
  assert.equal(isMutating("POST", "/api/payments/manual-upi/submit"), true);
  assert.equal(isMutating("POST", "/api/payments/manual-upi/review"), true);
});

test("UI: email OTP fields, manual UPI form/admin verify, snapshot card, checklist steps", () => {
  const html = fs.readFileSync("public/index.html", "utf8");
  const js = fs.readFileSync("public/app.js", "utf8");
  const css = fs.readFileSync("public/style.css", "utf8");
  for (const id of ["otpEmail", "otpEmailWrap", "otpChannelNote"]) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /Email verification will appear here when available/);
  assert.match(js, /emailConfigured/);
  assert.match(js, /data-manual-upi-submit/);
  assert.match(js, /data-upi-verify/);
  assert.match(js, /Manual UPI \(not a gateway\)/);
  assert.match(js, /Snapshot size/);
  assert.match(js, /checklist-steps/);
  assert.match(css, /\.manual-upi/);
  // Consensus fixes: live/pending strip, judge path, simulated point-of-use labels.
  const i18n = fs.readFileSync("public/i18n.js", "utf8");
  assert.match(html, /class="status-strip"/);
  assert.match(html, /data-judge-demo/);
  assert.match(html, /id="judgeDemoPath"/);
  assert.match(html, /data-i18n="poolNotFill"/);
  assert.match(i18n, /Supervised Hyderabad pilot — limited and approval-based, not open production/);
  assert.match(i18n, /Check provider status/);
  assert.match(i18n, /48-hour cut-off, it is released: no artist is confirmed and no pool fee is due/);
  assert.match(i18n, /Artist invited — not confirmed until they accept/);
  assert.doesNotMatch(i18n, /Artist booked/);
  assert.match(i18n, /SIMULATED — no money moved, no gateway, no settlement/);
  assert.match(js, /SIMULATED — no money moved \/ no gateway \/ no settlement/);
  assert.match(js, /Simulation ledger/);
  assert.match(js, /receipt-simulated/);
  assert.match(js, /data-judge-demo/);
  assert.match(css, /\.status-strip/);
  assert.match(css, /\.status-badge\.simulated/);
  const doc = fs.readFileSync("docs/free-pilot-alternatives.md", "utf8");
  assert.match(doc, /Brevo/);
  assert.match(doc, /not a payment gateway/);
  assert.match(doc, /400 KiB/);
});
