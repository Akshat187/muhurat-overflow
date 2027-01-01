import test from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../src/api.js";
import { providerStatus, backupExport, enqueueWhatsapp, markNotificationSent, monitoring } from "../src/production.js";
import { canCommunicate, operationalHealth, razorpayProviderMode, verifyBackupArtifact } from "../src/ops.js";
import { serializeStore, restoreStore } from "../src/persistence.js";
import { storeToEntityItems, entityItemsToStore } from "../src/entity-store.js";
import { chooseSnapshotScope, isMutating } from "../src/lambda.js";
import { resolveFlags } from "../src/config.js";

const auth = (t) => ({ authorization: `Bearer ${t}` });
function register(api, role, email, phone) {
  const r = api.handle("POST", "/api/auth/register",
    { role, name: "Test User", email, phone, password: "password-1234", area: "Madhapur",
      shopName: "Glow Studio", dayRate: 6000, proofLink: "https://instagram.com/glowtest",
      listingConsent: true, bootstrapSecret: "test-secret" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

test("PR13 sandbox: test keys only outside production, live keys only in production", () => {
  const testKeys = { RAZORPAY_KEY_ID: "rzp_test_x", RAZORPAY_KEY_SECRET: "s" };
  const liveKeys = { RAZORPAY_KEY_ID: "rzp_live_x", RAZORPAY_KEY_SECRET: "s" };
  // staging sandbox ON
  let m = razorpayProviderMode({ MUHURAT_ENV: "staging", FEATURE_PROVIDER_SANDBOX: "1", ...testKeys });
  assert.equal(m.mode, "sandbox"); assert.equal(m.configured, true); assert.equal(m.live, false);
  // staging flag OFF / live key / live flag all fail closed
  assert.equal(razorpayProviderMode({ MUHURAT_ENV: "staging", ...testKeys }).configured, false);
  assert.equal(razorpayProviderMode({ MUHURAT_ENV: "staging", FEATURE_PROVIDER_SANDBOX: "1", ...liveKeys }).mode, "blocked");
  assert.equal(razorpayProviderMode({ MUHURAT_ENV: "staging", FEATURE_LIVE_PAYMENTS: "1", ...liveKeys }).mode, "blocked");
  assert.equal(razorpayProviderMode({ MUHURAT_ENV: "development", FEATURE_PROVIDER_SANDBOX: "true", ...testKeys }).configured, false);
  // production: test key blocked even with live flag; sandbox flag blocked; live+flag ok
  assert.equal(razorpayProviderMode({ MUHURAT_ENV: "production", FEATURE_LIVE_PAYMENTS: "1", ...testKeys }).mode, "blocked");
  assert.equal(razorpayProviderMode({ MUHURAT_ENV: "production", FEATURE_PROVIDER_SANDBOX: "1", ...testKeys }).mode, "blocked");
  assert.equal(razorpayProviderMode({ MUHURAT_ENV: "production", ...liveKeys }).configured, false);
  m = razorpayProviderMode({ MUHURAT_ENV: "production", FEATURE_LIVE_PAYMENTS: "1", ...liveKeys });
  assert.equal(m.mode, "live"); assert.equal(m.configured, true);
  // both flags blocked; unknown key blocked in explicit env
  assert.equal(razorpayProviderMode({ MUHURAT_ENV: "staging", FEATURE_PROVIDER_SANDBOX: "1",
    FEATURE_LIVE_PAYMENTS: "1", ...testKeys }).mode, "blocked");
  assert.equal(razorpayProviderMode({ MUHURAT_ENV: "staging", FEATURE_PROVIDER_SANDBOX: "1",
    RAZORPAY_KEY_ID: "k", RAZORPAY_KEY_SECRET: "s" }).mode, "blocked");
  // providerStatus labels sandbox, never claims live
  const st = providerStatus({ MUHURAT_ENV: "staging", FEATURE_PROVIDER_SANDBOX: "1", ...testKeys });
  assert.equal(st.razorpay.state, "sandbox_configured");
  assert.match(st.razorpay.label, /SANDBOX.*no real money/);
  assert.equal(providerStatus({ MUHURAT_ENV: "production", FEATURE_LIVE_PAYMENTS: "1", ...testKeys })
    .razorpay.state, "blocked_key_environment_mismatch");
  // new flags default OFF
  const flags = resolveFlags({});
  assert.equal(flags.providerSandbox, false);
  assert.equal(flags.emailTransactional, false);
  assert.equal(flags.support, false);
});

test("PR14 consent/STOP: per-channel, flag+consent, STOP cancels queued, opt-in clears only that channel", () => {
  const env = { MUHURAT_ENV: "staging", FEATURE_WHATSAPP: "1", ADMIN_BOOTSTRAP_SECRET: "test-secret" };
  const api = createApi({ env });
  const user = register(api, "salon", "comms@test.in", "9811111301");
  const me = () => api.store.users.get(user.user.id);
  // no consent -> cannot queue even with flag ON
  assert.equal(enqueueWhatsapp(api.store, { user: me(), template: "t", message: "hi", env }), null);
  assert.equal(canCommunicate(api.store, me(), "whatsapp", env).reason, "no_consent");
  // explicit consent
  let r = api.handle("POST", "/api/communications/consent",
    { channel: "whatsapp", consent: true }, auth(user.token));
  assert.equal(r.status, 200); assert.equal(r.body.channels.whatsapp.consent, true);
  const queued = enqueueWhatsapp(api.store, { user: me(), template: "t", message: "hi", env });
  assert.ok(queued);
  // flag OFF in explicit env blocks new queueing despite consent
  assert.equal(enqueueWhatsapp(api.store, { user: me(), template: "t", message: "hi",
    env: { MUHURAT_ENV: "staging" } }), null);
  // marketing consent does not imply whatsapp/sms/transactional
  api.handle("POST", "/api/communications/consent", { channel: "email_marketing", consent: true }, auth(user.token));
  assert.equal(canCommunicate(api.store, me(), "sms",
    { MUHURAT_ENV: "staging", FEATURE_SMS: "1" }).allowed, false);
  // STOP is channel-scoped: queued sms/email items survive a whatsapp STOP
  api.store.notifications.push(
    { id: "n-sms", channel: "sms", userId: user.user.id, status: "queued_manual_send" },
    { id: "n-email", channel: "email_marketing", userId: user.user.id, status: "queued_manual_send" });
  // STOP whatsapp: cancels queued, blocks mark-sent, other channel untouched
  r = api.handle("POST", "/api/communications/stop", { channel: "whatsapp" }, auth(user.token));
  assert.equal(r.status, 200); assert.equal(r.body.cancelledQueued, 1);
  assert.equal(api.store.notifications.find((n) => n.id === queued.id).status, "cancelled_opt_out");
  assert.equal(api.store.notifications.find((n) => n.id === "n-sms").status, "queued_manual_send");
  assert.equal(api.store.notifications.find((n) => n.id === "n-email").status, "queued_manual_send");
  assert.equal(r.body.channels.whatsapp.suppressed, true);
  assert.equal(r.body.channels.email_marketing.consent, true);
  assert.throws(() => markNotificationSent(api.store, { id: "admin-1" }, queued.id),
    (e) => e.code === "OPTED_OUT");
  // STOP is idempotent; fresh opt-in clears suppression
  r = api.handle("POST", "/api/communications/stop", { channel: "whatsapp" }, auth(user.token));
  assert.equal(r.body.cancelledQueued, 0);
  r = api.handle("POST", "/api/communications/consent",
    { channel: "whatsapp", consent: true }, auth(user.token));
  assert.equal(r.body.channels.whatsapp.suppressed, false);
  assert.equal(r.body.channels.whatsapp.consent, true);
  // missing channel never silently stops all; sms STOP leaves email queued;
  // legacy channel-less rows scope to whatsapp only; explicit all stops rest
  assert.equal(api.handle("POST", "/api/communications/stop", {}, auth(user.token)).status, 422);
  api.store.notifications.push(
    { id: "n-legacy", userId: user.user.id, status: "queued_manual_send" });
  r = api.handle("POST", "/api/communications/stop", { channel: "sms" }, auth(user.token));
  assert.equal(r.body.cancelledQueued, 1);
  assert.equal(api.store.notifications.find((n) => n.id === "n-email").status, "queued_manual_send");
  assert.equal(api.store.notifications.find((n) => n.id === "n-legacy").status, "queued_manual_send");
  r = api.handle("POST", "/api/communications/stop", { channel: "whatsapp" }, auth(user.token));
  assert.equal(r.body.cancelledQueued, 1); // legacy whatsapp row only
  r = api.handle("POST", "/api/communications/stop", { channel: "all" }, auth(user.token));
  assert.equal(r.body.cancelledQueued, 1); // email row
  assert.equal(api.store.notifications.find((n) => n.id === "n-email").status, "cancelled_opt_out");
  // consent must be explicit boolean; bad channel rejected; anonymous rejected
  assert.equal(api.handle("POST", "/api/communications/consent",
    { channel: "whatsapp", consent: "yes" }, auth(user.token)).status, 422);
  assert.equal(api.handle("POST", "/api/communications/consent",
    { channel: "pigeon", consent: true }, auth(user.token)).status, 422);
  assert.equal(api.handle("POST", "/api/communications/stop", { channel: "all" }).status, 401);
  // transactional email OTP needs its own flag in explicit env
  const emailEnv = { MUHURAT_ENV: "staging", EMAIL_OTP_PROVIDER: "brevo",
    BREVO_API_KEY: "k", EMAIL_FROM: "a@b.in", FEATURE_EMAIL_MARKETING: "1" };
  assert.equal(providerStatus(emailEnv).otp.emailConfigured, false);
  assert.equal(providerStatus({ ...emailEnv, FEATURE_EMAIL_TRANSACTIONAL: "1" }).otp.emailConfigured, true);
});

test("PR15 support: flag gate, ownership, idempotency, internal notes hidden, versioned admin status", () => {
  const off = createApi({ env: { MUHURAT_ENV: "production", ADMIN_BOOTSTRAP_SECRET: "test-secret" } });
  const offUser = register(off, "salon", "supoff@test.in", "9811111302");
  const blocked = off.handle("POST", "/api/support/tickets",
    { category: "booking", subject: "Help needed", body: "My booking needs help please" },
    auth(offUser.token));
  assert.equal(blocked.status, 403); assert.equal(blocked.body.error, "SUPPORT_OFF");

  const env = { MUHURAT_ENV: "staging", FEATURE_SUPPORT: "1", ADMIN_BOOTSTRAP_SECRET: "test-secret" };
  const api = createApi({ env });
  const admin = register(api, "admin", "supadmin@test.in", "9811111303");
  const user = register(api, "salon", "sup@test.in", "9811111304");
  const other = register(api, "salon", "sup2@test.in", "9811111305");
  // idempotency key is mandatory: missing/blank/non-string/oversized refuse
  for (const bad of [undefined, "", "   ", 42, "x".repeat(121)]) {
    const r0 = api.handle("POST", "/api/support/tickets",
      { category: "payment", subject: "Payment issue",
        body: "My payment proof is pending since yesterday", idempotencyKey: bad },
      auth(user.token));
    assert.equal(r0.status, 422, String(bad)); assert.equal(r0.body.error, "IDEMPOTENCY_REQUIRED");
  }
  assert.equal(api.store.supportTickets.length, 0);
  const payload = { category: "payment", subject: "Payment issue",
    body: "My payment proof is pending since yesterday", idempotencyKey: "ticket-k1" };
  const created = api.handle("POST", "/api/support/tickets", payload, auth(user.token));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const ticketId = created.body.ticket.id;
  assert.equal(created.body.ticket.userId, undefined); // owner view hides internal ids
  const dup = api.handle("POST", "/api/support/tickets", payload, auth(user.token));
  assert.equal(dup.status, 200); assert.equal(dup.body.duplicate, true);
  assert.equal(api.store.supportTickets.length, 1);
  const conflict = api.handle("POST", "/api/support/tickets",
    { ...payload, body: "A completely different issue description" }, auth(user.token));
  assert.equal(conflict.status, 409);
  // same key with different priority is a different ticket -> conflict
  assert.equal(api.handle("POST", "/api/support/tickets",
    { ...payload, priority: "high" }, auth(user.token)).status, 409);
  // Idempotency-Key header also satisfies the mandatory key, and dedupes
  const headerPayload = { category: "account", subject: "Login issue",
    body: "I cannot sign in to my account today" };
  const h1 = api.handle("POST", "/api/support/tickets", headerPayload,
    { ...auth(other.token), "idempotency-key": "header-k1" });
  assert.equal(h1.status, 201, JSON.stringify(h1.body));
  const h2 = api.handle("POST", "/api/support/tickets", headerPayload,
    { ...auth(other.token), "idempotency-key": "header-k1" });
  assert.equal(h2.status, 200); assert.equal(h2.body.duplicate, true);
  // other user cannot see or message it
  assert.equal(api.handle("GET", "/api/support/tickets", {}, auth(other.token)).body.tickets
    .some((t) => t.id === ticketId), false);
  assert.equal(api.handle("POST", `/api/support/tickets/${ticketId}/message`,
    { body: "hello there" }, auth(other.token)).status, 403);
  // expectedVersion is mandatory on messages: missing/string/stale refuse
  assert.equal(api.handle("POST", `/api/support/tickets/${ticketId}/message`,
    { body: "internal fraud check", visibility: "internal" }, auth(admin.token)).status, 422);
  assert.equal(api.handle("POST", `/api/support/tickets/${ticketId}/message`,
    { body: "internal fraud check", visibility: "internal", expectedVersion: "1" },
    auth(admin.token)).status, 422);
  assert.equal(api.handle("POST", `/api/support/tickets/${ticketId}/message`,
    { body: "internal fraud check", visibility: "internal", expectedVersion: 99 },
    auth(admin.token)).status, 409);
  // admin internal note hidden from user, public reply waits on user
  let r = api.handle("POST", `/api/support/tickets/${ticketId}/message`,
    { body: "internal fraud check", visibility: "internal", expectedVersion: 1 }, auth(admin.token));
  assert.equal(r.status, 200);
  r = api.handle("POST", `/api/support/tickets/${ticketId}/message`,
    { body: "We are checking your proof.", expectedVersion: 2 }, auth(admin.token));
  assert.equal(r.body.ticket.status, "waiting_user");
  assert.ok(r.body.ticket.firstResponseAt);
  const userView = api.handle("GET", "/api/support/tickets", {}, auth(user.token)).body.tickets[0];
  assert.equal(userView.messages.some((m) => m.body.includes("internal")), false);
  // user reply reopens to in_progress
  assert.equal(api.handle("POST", `/api/support/tickets/${ticketId}/message`,
    { body: "Here is more detail for you" }, auth(user.token)).status, 422);
  r = api.handle("POST", `/api/support/tickets/${ticketId}/message`,
    { body: "Here is more detail for you", expectedVersion: 3 }, auth(user.token));
  assert.equal(r.body.ticket.status, "in_progress");
  // stale version + missing resolution note + bad transition fail closed
  const version = r.body.ticket.version;
  // expectedVersion mandatory on status too (missing/string refuse, no change)
  const noVersion = api.handle("POST", `/api/admin/support/tickets/${ticketId}/status`,
    { status: "resolved", note: "verified proof" }, auth(admin.token));
  assert.equal(noVersion.status, 422); assert.equal(noVersion.body.error, "EXPECTED_VERSION_REQUIRED");
  assert.equal(api.handle("POST", `/api/admin/support/tickets/${ticketId}/status`,
    { status: "resolved", note: "verified proof", expectedVersion: String(version) },
    auth(admin.token)).status, 422);
  assert.equal(api.store.supportTickets.find((t) => t.id === ticketId).status, "in_progress");
  assert.equal(api.handle("POST", `/api/admin/support/tickets/${ticketId}/status`,
    { status: "resolved", note: "verified proof", expectedVersion: version - 1 },
    auth(admin.token)).status, 409);
  assert.equal(api.handle("POST", `/api/admin/support/tickets/${ticketId}/status`,
    { status: "resolved", expectedVersion: version }, auth(admin.token)).status, 422);
  assert.equal(api.handle("POST", `/api/admin/support/tickets/${ticketId}/status`,
    { status: "open", expectedVersion: version }, auth(admin.token)).status, 409);
  r = api.handle("POST", `/api/admin/support/tickets/${ticketId}/status`,
    { status: "resolved", note: "proof verified manually", expectedVersion: version },
    auth(admin.token));
  assert.equal(r.status, 200); assert.equal(r.body.ticket.status, "resolved");
  assert.ok(api.store.audit.some((a) => a.action === "support_ticket_status"));
  // non-admin cannot set status
  assert.equal(api.handle("POST", `/api/admin/support/tickets/${ticketId}/status`,
    { status: "closed", note: "done" }, auth(user.token)).status, 403);
});

test("PR16 monitoring/backup: health levels, backup verify, tamper + redacted rejected", () => {
  const env = { MUHURAT_ENV: "staging", FEATURE_SUPPORT: "1", ADMIN_BOOTSTRAP_SECRET: "test-secret" };
  const api = createApi({ env });
  const admin = register(api, "admin", "opsadmin@test.in", "9811111306");
  const adminUser = api.store.users.get(admin.user.id);
  // no backup yet -> warn, not ok
  let health = operationalHealth(api.store, env);
  assert.equal(health.level, "warn");
  assert.equal(health.checks.find((c) => c.name === "backup").level, "warn");
  // blocked provider mode -> critical
  health = operationalHealth(api.store, { MUHURAT_ENV: "production",
    FEATURE_LIVE_PAYMENTS: "1", RAZORPAY_KEY_ID: "rzp_test_x", RAZORPAY_KEY_SECRET: "s" });
  assert.equal(health.level, "critical");
  // backup verify: good passes, tampered checksum fails, redacted fails
  const backup = backupExport(api.store, adminUser, serializeStore);
  assert.equal(verifyBackupArtifact(backup, restoreStore).ok, true);
  const tampered = { ...backup, snapshot: backup.snapshot.replace("opsadmin", "attacker") };
  assert.equal(verifyBackupArtifact(tampered, restoreStore).ok, false);
  const redacted = backupExport(api.store, adminUser, serializeStore, { redact: true });
  assert.equal(verifyBackupArtifact(redacted, restoreStore).ok, false);
  // counts are mandatory + exact: missing/partial/extra/float/wrong all fail
  const noCounts = { ...backup }; delete noCounts.counts;
  let v = verifyBackupArtifact(noCounts, restoreStore);
  assert.equal(v.ok, false);
  assert.equal(v.checks.find((c) => c.name === "counts_present").ok, false);
  const partial = { ...backup, counts: { ...backup.counts } }; delete partial.counts.waitlist;
  assert.equal(verifyBackupArtifact(partial, restoreStore).ok, false);
  assert.equal(verifyBackupArtifact(
    { ...backup, counts: { ...backup.counts, extra: 1 } }, restoreStore).ok, false);
  assert.equal(verifyBackupArtifact(
    { ...backup, counts: { ...backup.counts, users: backup.counts.users + 0.5 } },
    restoreStore).ok, false);
  assert.equal(verifyBackupArtifact(
    { ...backup, counts: { ...backup.counts, users: backup.counts.users + 1 } },
    restoreStore).ok, false);
  assert.equal(verifyBackupArtifact(
    { ...backup, counts: { ...backup.counts, waitlist: backup.counts.waitlist + 1 } },
    restoreStore).ok, false);
  // admin route verifies without echoing snapshot; non-admin refused
  const r = api.handle("POST", "/api/admin/backup/verify", { backup }, auth(admin.token));
  assert.equal(r.status, 200); assert.equal(r.body.ok, true);
  assert.equal(JSON.stringify(r.body).includes("opsadmin"), false);
  const user = register(api, "salon", "opsuser@test.in", "9811111307");
  assert.equal(api.handle("POST", "/api/admin/backup/verify", { backup }, auth(user.token)).status, 403);
  // monitoring carries ops summaries, no secrets
  const mon = monitoring(api.store, env);
  assert.ok(mon.operationalHealth);
  assert.ok(mon.support); assert.ok(mon.communications);
  assert.equal(mon.communications.autoSend, false);
});

test("PR13-16 persistence: snapshot + entity round-trip, lambda routing", () => {
  const env = { MUHURAT_ENV: "staging", FEATURE_SUPPORT: "1", FEATURE_WHATSAPP: "1",
    ADMIN_BOOTSTRAP_SECRET: "test-secret" };
  const api = createApi({ env });
  const user = register(api, "salon", "persist@test.in", "9811111308");
  api.handle("POST", "/api/communications/consent", { channel: "whatsapp", consent: true }, auth(user.token));
  api.handle("POST", "/api/support/tickets",
    { category: "other", subject: "Question here", body: "I have a question about pooling",
      idempotencyKey: "persist-k1" },
    auth(user.token));
  api.handle("POST", "/api/communications/stop", { channel: "sms" }, auth(user.token));
  const restored = restoreStore(serializeStore(api.store));
  assert.equal(restored.supportTickets.length, 1);
  assert.equal(restored.communicationSuppressions.length, 1);
  assert.equal(restored.communicationConsents[`${user.user.id}|whatsapp`].consent, true);
  const { items } = storeToEntityItems(api.store, { scope: "production" });
  const rebuilt = entityItemsToStore(items);
  assert.equal(rebuilt.supportTickets.length, 1);
  assert.equal(rebuilt.communicationSuppressions.length, 1);
  assert.equal(rebuilt.communicationConsents[`${user.user.id}|whatsapp`].consent, true);
  assert.ok(rebuilt.opsSeq >= 2);
  for (const path of ["/api/communications/consent", "/api/communications/stop",
      "/api/support/tickets", "/api/admin/backup/verify",
      "/api/support/tickets/ticket-1/message", "/api/admin/support/tickets/ticket-1/status"]) {
    assert.equal(isMutating("POST", path), true, path);
    assert.equal(chooseSnapshotScope("POST", path, {}, {}), "production", path);
  }
});
