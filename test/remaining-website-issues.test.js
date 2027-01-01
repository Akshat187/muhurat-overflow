// Remaining website issues: WhatsApp retry queue, travel clarity,
// monitoring health/SNS label, provider checklist, disabled OTP/payment.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApi } from "../src/api.js";
import { enqueueWhatsapp, markNotificationFailed, markNotificationSent,
  monitoring, notificationQueueSummary, providerSetupChecklist, providerStatus,
  retryNotification, travelMatch } from "../src/production.js";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");

function adminApi() {
  const api = createApi({ env: { ADMIN_BOOTSTRAP_SECRET: "test-bootstrap-secret-123" } });
  const r = api.handle("POST", "/api/admin/recover-production",
    { name: "Owner", email: "owner@example.com", phone: "9812345678", area: "Banjara Hills",
      password: "password-12345", bootstrapSecret: "test-bootstrap-secret-123" }, {});
  assert.equal(r.status, 201);
  return { api, auth: { authorization: `Bearer ${r.body.token}` }, admin: api.store.users.get(r.body.user.id) };
}

test("WhatsApp retry queue: failed -> retry queued -> sent, stops at 3 attempts", () => {
  const { api, admin } = adminApi();
  const user = { id: "u1", role: "salon", phone: "9812345678", whatsappOptIn: true };
  const item = enqueueWhatsapp(api.store, { user, template: "vendor_review", message: "Profile approved" });
  assert.equal(item.status, "queued_manual_send");
  assert.equal(item.attempts, 0);
  assert.equal(item.maxAttempts, 3);

  const failed = markNotificationFailed(api.store, admin, item.id, "Number unreachable",
    new Date("2026-12-19T10:00:00Z"));
  assert.equal(failed.status, "retry_queued_manual_send");
  assert.equal(failed.attempts, 1);
  assert.equal(failed.nextRetryAt, "2026-12-19T10:15:00.000Z");
  assert.equal(failed.failureReason, "Number unreachable");

  const retry = retryNotification(api.store, admin, item.id, new Date("2026-12-19T10:16:00Z"));
  assert.equal(retry.status, "retry_queued_manual_send");
  assert.equal(api.store.metrics.notificationsRetried, 1);

  const sent = markNotificationSent(api.store, admin, item.id, new Date("2026-12-19T10:20:00Z"));
  assert.equal(sent.status, "sent_manual");
  assert.equal(sent.attempts, 2);
  assert.equal(markNotificationSent(api.store, admin, item.id).attempts, 2); // idempotent
  assert.deepEqual(notificationQueueSummary(api.store),
    { total: 1, queued: 0, retryQueued: 0, failed: 0, sent: 1, autoSend: false,
      label: "Manual opt-in queue only — nothing auto-sends" });

  const item2 = enqueueWhatsapp(api.store, { user, template: "assignment_update", message: "Pool update" });
  for (let i = 0; i < 3; i++) markNotificationFailed(api.store, admin, item2.id, "failed");
  assert.equal(item2.status, "failed_manual");
  assert.equal(item2.nextRetryAt, null);
  assert.throws(() => retryNotification(api.store, admin, item2.id), /retry limit/);
});

test("WhatsApp retry endpoints are admin-only", () => {
  const { api, auth } = adminApi();
  const item = enqueueWhatsapp(api.store,
    { user: { id: "u2", role: "artist", phone: "9812345679", whatsappOptIn: true },
      template: "assignment_update", message: "Route update" });
  assert.equal(api.handle("POST", "/api/notifications/mark-failed",
    { notificationId: item.id }, {}).status, 401);
  const failed = api.handle("POST", "/api/notifications/mark-failed",
    { notificationId: item.id, reason: "manual fail" }, auth);
  assert.equal(failed.status, 200);
  assert.equal(failed.body.notification.status, "retry_queued_manual_send");
  const retry = api.handle("POST", "/api/notifications/retry",
    { notificationId: item.id }, auth);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.state.production.whatsappQueue.retryQueued, 1);
});

test("travel estimate explains formula, risk, latest leave and assumptions", () => {
  const api = createApi();
  const pool = [...api.store.pools.values()][0];
  const r = travelMatch(api.store, { poolId: pool.id });
  assert.equal(r.estimateLabel, "Provisional travel estimate — road route not confirmed, not live traffic"); // Step 3: sync path has no OSRM route
  assert.match(r.note, /not live traffic/);
  assert.equal(r.legs.length, 1);
  const leg = r.legs[0];
  assert.equal(leg.source, "coordinates-estimate-no-live-traffic");
  assert.match(leg.formula, /180 min gap − 120 min makeup work − \d+ min travel estimate − 15 min buffer = -?\d+ min spare/);
  assert.match(leg.assumptions, /Provisional conservative estimate/);
  assert.match(leg.assumptions, /not live traffic/);
  assert.ok(["comfortable", "tight", "does_not_fit", "unknown"].includes(leg.risk));
  assert.match(leg.workEndsAt, /^\d{2}:\d{2}$/);
  assert.match(leg.latestLeaveAt, /^\d{2}:\d{2}$/);
  assert.equal(r.summary.unknownLegs, 0);
});

test("monitoring health labels SNS/email owner-pending and includes checklist", () => {
  const { api } = adminApi();
  const mon = monitoring(api.store, {});
  assert.equal(mon.health.checks.alerts.snsEmailConfigured, false);
  assert.equal(mon.health.checks.alerts.state, "owner_pending");
  assert.match(mon.health.checks.alerts.label, /SNS\/email notification owner-pending/);
  assert.equal(mon.whatsappQueue.autoSend, false);
  const checklist = mon.providerSetupChecklist;
  assert.deepEqual(checklist.map((x) => x.key), ["email-otp", "otp", "manual-upi", "razorpay", "whatsapp", "communications", "support", "alerts", "snapshot", "bedrock"]);
  assert.equal(checklist.find((x) => x.key === "otp").status, "owner_keys_pending");
  assert.equal(checklist.find((x) => x.key === "razorpay").status, "owner_keys_pending");
  assert.equal(checklist.find((x) => x.key === "alerts").status, "owner_pending");
  assert.ok(checklist.filter((x) => !["snapshot", "communications", "support"].includes(x.key)).every((x) => x.ownerActionRequired));
  assert.ok(!JSON.stringify(checklist).includes("test-bootstrap-secret"));
});

test("provider checklist flips only when owner env is present, names only", () => {
  const env = { OTP_PROVIDER: "msg91", OTP_API_KEY: "x", OTP_TEMPLATE_ID: "t",
    RAZORPAY_KEY_ID: "rzp_test_x", RAZORPAY_KEY_SECRET: "y", RAZORPAY_WEBHOOK_SECRET: "z",
    ALERT_SNS_TOPIC_ARN: "arn:aws:sns:example" };
  const checklist = providerSetupChecklist(env);
  assert.equal(checklist.find((x) => x.key === "otp").status, "configured");
  assert.equal(checklist.find((x) => x.key === "razorpay").status, "configured");
  assert.equal(checklist.find((x) => x.key === "alerts").status, "configured");
  assert.equal(checklist.find((x) => x.key === "whatsapp").status, "manual_only_owner_pending");
  const text = JSON.stringify(checklist);
  assert.ok(!text.includes("rzp_test_x") && !text.includes("arn:aws:sns:example"));
  assert.equal(providerStatus({}).otp.state, "disabled_owner_keys_pending");
  assert.equal(providerStatus({}).razorpay.state, "disabled_owner_keys_pending");
});

test("UI: disabled OTP/payment, retry queue, health panel, checklist, travel clarity", () => {
  assert.match(html, /OTP disabled/);
  assert.match(html, /Email verification is not available yet/);
  assert.match(html, /Provider setup checklist \(owner keys pending\)/);
  assert.match(html, /Monitoring health/);
  assert.match(html, /manual send \+ retry/);
  assert.match(app, /Gateway payment disabled — keys pending/);
  assert.match(app, /button type="button" disabled aria-disabled="true"/);
  assert.match(app, /data-wa-failed/);
  assert.match(app, /data-wa-retry/);
  assert.match(app, /Alarm email\/SNS/);
  assert.match(app, /Owner pending/);
  assert.match(app, /providerSetupChecklist/);
  assert.match(app, /Estimate only/);
  assert.match(app, /latest leave/);
  assert.match(app, /How to read: each appointment end/);
  assert.match(css, /\.status-badge\.pending/);
  assert.match(css, /button\[disabled\]/);
});
