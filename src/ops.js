// PR13-PR16 operations layer: provider sandbox guard, communication
// consent/STOP, support tickets, operational health + backup verification.
//
// Safety contract: every new capability is OFF in an explicitly named
// environment unless its FEATURE_* flag is exactly "1". Legacy pilot
// (MUHURAT_ENV unset) keeps existing supervised behaviour. Nothing here
// sends a message, takes money, or enables a provider by itself.
import { createHash } from "node:crypto";
import { RuleError } from "./rules.js";
import { audit } from "./auth.js";
import { featureEnabled, legacyPilot, resolveEnvironment } from "./config.js";

const err = (code, msg, status = 422) => { const e = new RuleError(code, msg); e.status = status; return e; };
const sha = (v) => createHash("sha256").update(String(v)).digest("hex");
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").trim().slice(0, max);

export function ensureOpsStore(store) {
  store.supportTickets ||= [];
  store.communicationConsents ||= {};
  store.communicationSuppressions ||= [];
  store.opsSeq ||= 0;
  return store;
}
const nextId = (store, p) => `${p}-${++store.opsSeq}`;

// ---- PR13: provider sandbox / live-key separation ----
// Explicit dev/staging may use ONLY Razorpay test keys and only with
// FEATURE_PROVIDER_SANDBOX=1. Explicit production may use ONLY live keys
// and only with FEATURE_LIVE_PAYMENTS=1. A live key outside production,
// a test key in production, or both flags together all fail closed.
export function razorpayProviderMode(env = process.env) {
  const keyId = String(env.RAZORPAY_KEY_ID || "");
  const hasSecret = !!env.RAZORPAY_KEY_SECRET;
  const keyKind = keyId.startsWith("rzp_test_") ? "test"
    : keyId.startsWith("rzp_live_") ? "live" : keyId ? "unknown" : "none";
  const base = { keyKind, sandbox: false, live: false, configured: false };
  if (legacyPilot(env)) {
    const configured = !!(keyId && hasSecret);
    return { ...base, mode: configured ? "legacy_pilot" : "off", configured,
      sandbox: keyKind === "test", live: keyKind === "live",
      reason: configured ? "legacy_pilot_keys_present" : "keys_absent" };
  }
  const environment = resolveEnvironment(env);
  if (!environment.valid) return { ...base, mode: "off", reason: "invalid_environment" };
  const sandboxFlag = featureEnabled(env, "providerSandbox");
  const liveFlag = featureEnabled(env, "livePayments");
  if (sandboxFlag && liveFlag)
    return { ...base, mode: "blocked", reason: "sandbox_and_live_flags_both_on" };
  if (environment.name === "production") {
    if (sandboxFlag) return { ...base, mode: "blocked", reason: "sandbox_flag_in_production" };
    if (!liveFlag) return { ...base, mode: "off", reason: "live_payments_flag_off" };
    if (keyKind !== "live" || !hasSecret)
      return { ...base, mode: "blocked", reason: "production_requires_live_key" };
    return { ...base, mode: "live", configured: true, live: true, reason: "production_live_key_and_flag" };
  }
  // development / staging: sandbox only, never live money.
  if (liveFlag) return { ...base, mode: "blocked", reason: "live_payments_flag_outside_production" };
  if (!sandboxFlag) return { ...base, mode: "off", reason: "provider_sandbox_flag_off" };
  if (keyKind !== "test" || !hasSecret)
    return { ...base, mode: "blocked", reason: "sandbox_requires_test_key" };
  return { ...base, mode: "sandbox", configured: true, sandbox: true, reason: "sandbox_test_key_and_flag" };
}

// ---- PR14: communication consent + STOP suppression ----
// Channels are independent: consent for one never implies another, and
// transactional email OTP is not marketing consent.
export const COMMUNICATION_CHANNELS = Object.freeze({
  sms: "sms", whatsapp: "whatsapp",
  email_marketing: "emailMarketing", email_transactional: "emailTransactional",
});
export const CONSENT_VERSION = "communications-consent-v1";

function channelOrThrow(channel) {
  const c = String(channel || "").trim().toLowerCase();
  if (!Object.hasOwn(COMMUNICATION_CHANNELS, c))
    throw err("BAD_CHANNEL", "Channel must be sms, whatsapp, email_marketing or email_transactional");
  return c;
}
const consentKey = (userId, channel) => `${userId}|${channel}`;
export function communicationState(store, userId) {
  ensureOpsStore(store);
  const channels = {};
  for (const channel of Object.keys(COMMUNICATION_CHANNELS)) {
    const rec = store.communicationConsents[consentKey(userId, channel)] || null;
    const suppressed = store.communicationSuppressions.some(
      (s) => s.userId === userId && s.channel === channel && !s.clearedAt);
    channels[channel] = { consent: rec?.consent === true && !suppressed,
      suppressed, version: rec?.version || null, updatedAt: rec?.updatedAt || null,
      source: rec?.source || null };
  }
  return { userId, version: CONSENT_VERSION, channels };
}
// May this channel be used at all in this environment, for this user?
// Explicit env: channel flag exactly "1" AND recorded consent AND not
// suppressed. Legacy WhatsApp manual queue keeps its existing opt-in
// field, but a STOP suppression always wins.
export function canCommunicate(store, user, channel, env = process.env) {
  ensureOpsStore(store);
  const c = channelOrThrow(channel);
  if (!user?.id) return { allowed: false, reason: "no_user" };
  const state = communicationState(store, user.id).channels[c];
  if (state.suppressed) return { allowed: false, reason: "suppressed_stop" };
  if (!legacyPilot(env) && !featureEnabled(env, COMMUNICATION_CHANNELS[c]))
    return { allowed: false, reason: "channel_flag_off" };
  const consented = state.consent || (c === "whatsapp" && legacyPilot(env) && user.whatsappOptIn === true);
  if (!consented) return { allowed: false, reason: "no_consent" };
  return { allowed: true, reason: "consent_and_flag" };
}
export function recordCommunicationConsent(store, actor, input = {}, now = new Date()) {
  ensureOpsStore(store);
  const channel = channelOrThrow(input.channel);
  if (typeof input.consent !== "boolean")
    throw err("CONSENT_REQUIRED", "consent must be explicitly true or false");
  const at = now.toISOString();
  store.communicationConsents[consentKey(actor.id, channel)] = {
    userId: actor.id, channel, consent: input.consent,
    version: CONSENT_VERSION, source: clean(input.source || "account_settings", 40) || "account_settings",
    updatedAt: at };
  let cancelledQueued = 0;
  if (input.consent === true) {
    // Fresh explicit opt-in clears that channel's suppression only.
    for (const s of store.communicationSuppressions)
      if (s.userId === actor.id && s.channel === channel && !s.clearedAt) s.clearedAt = at;
    if (channel === "whatsapp") { actor.whatsappOptIn = true; actor.whatsappOptInAt = at; }
  } else {
    cancelledQueued = suppressChannel(store, actor, channel, "opt_out", now);
  }
  audit(store, actor, input.consent ? "communication_consent_given" : "communication_consent_withdrawn",
    actor.id, { channel, version: CONSENT_VERSION, cancelledQueued });
  return { ...communicationState(store, actor.id), cancelledQueued };
}
// Queued notifications carry their channel; legacy rows predate the field
// and are WhatsApp manual-queue items, so they scope to whatsapp only.
export function notificationChannel(notification) {
  return String(notification?.channel || "whatsapp").trim().toLowerCase();
}
function notificationMatchesChannel(notification, channel) {
  const own = notificationChannel(notification);
  if (own === channel) return true;
  // A generic queued email is stopped by either email STOP scope.
  return own === "email" && ["email_marketing", "email_transactional"].includes(channel);
}
function suppressChannel(store, actor, channel, reason, now) {
  const at = now.toISOString();
  if (!store.communicationSuppressions.some(
    (s) => s.userId === actor.id && s.channel === channel && !s.clearedAt))
    store.communicationSuppressions.push({ id: nextId(store, "suppress"),
      userId: actor.id, channel, reason, at, clearedAt: null });
  store.communicationConsents[consentKey(actor.id, channel)] = {
    userId: actor.id, channel, consent: false, version: CONSENT_VERSION,
    source: reason, updatedAt: at };
  if (channel === "whatsapp") { actor.whatsappOptIn = false; actor.whatsappOptInAt = null; }
  let cancelled = 0;
  for (const n of store.notifications || [])
    if (n.userId === actor.id && notificationMatchesChannel(n, channel) &&
        ["queued_manual_send", "retry_queued_manual_send"].includes(n.status)) {
      n.status = "cancelled_opt_out"; n.nextRetryAt = null; cancelled++;
    }
  return cancelled;
}
// STOP is immediate, idempotent and cancels queued items for the named
// channel only. The channel is mandatory: one channel or explicit "all";
// a missing channel never silently stops everything. It never sends a
// confirmation message by itself.
export function communicationStop(store, actor, input = {}, now = new Date()) {
  ensureOpsStore(store);
  if (typeof input.channel !== "string" || !input.channel.trim())
    throw err("BAD_CHANNEL", "STOP requires an explicit channel, or all");
  const raw = input.channel.trim().toLowerCase();
  const channels = raw === "all" ? Object.keys(COMMUNICATION_CHANNELS) : [channelOrThrow(raw)];
  let cancelledQueued = 0;
  for (const channel of channels) cancelledQueued += suppressChannel(store, actor, channel, "stop", now);
  audit(store, actor, "communication_stop", actor.id, { channels, cancelledQueued });
  return { stopped: channels, cancelledQueued, ...communicationState(store, actor.id) };
}
export function communicationSummary(store) {
  ensureOpsStore(store);
  const activeSuppressions = store.communicationSuppressions.filter((s) => !s.clearedAt);
  const byChannel = {};
  for (const channel of Object.keys(COMMUNICATION_CHANNELS))
    byChannel[channel] = {
      consented: Object.values(store.communicationConsents)
        .filter((r) => r.channel === channel && r.consent === true).length,
      suppressed: activeSuppressions.filter((s) => s.channel === channel).length };
  return { version: CONSENT_VERSION, byChannel,
    activeSuppressions: activeSuppressions.length, autoSend: false,
    label: "Consent/STOP records only — no channel auto-sends while its flag is OFF" };
}

// ---- PR15: support tickets + admin operations ----
export const SUPPORT_CATEGORIES = Object.freeze(
  ["booking", "payment", "artist", "salon", "account", "safety", "other"]);
export const SUPPORT_STATUSES = Object.freeze(
  ["open", "in_progress", "waiting_user", "resolved", "closed"]);
const SUPPORT_TRANSITIONS = {
  open: ["in_progress", "waiting_user", "resolved", "closed"],
  in_progress: ["waiting_user", "resolved", "closed"],
  waiting_user: ["in_progress", "resolved", "closed"],
  resolved: ["closed", "in_progress"],
  closed: [],
};
export function supportEnabled(env = process.env) {
  return legacyPilot(env) || featureEnabled(env, "support");
}
function ticketOf(store, id) {
  ensureOpsStore(store);
  const t = store.supportTickets.find((x) => x.id === id);
  if (!t) throw err("NO_TICKET", "Support ticket not found", 404);
  return t;
}
export function publicTicket(ticket, actor) {
  const admin = actor?.role === "admin";
  return { id: ticket.id, category: ticket.category, subject: ticket.subject,
    status: ticket.status, priority: ticket.priority, version: ticket.version,
    poolId: ticket.poolId || null, paymentId: ticket.paymentId || null,
    createdAt: ticket.createdAt, updatedAt: ticket.updatedAt,
    firstResponseAt: ticket.firstResponseAt || null,
    resolvedAt: ticket.resolvedAt || null,
    ...(admin ? { userId: ticket.userId, userRole: ticket.userRole } : {}),
    messages: (ticket.messages || [])
      .filter((m) => admin || m.visibility !== "internal")
      .map((m) => ({ id: m.id, authorRole: m.authorRole, body: m.body,
        visibility: m.visibility, at: m.at })),
    history: (ticket.history || []).map((h) => ({ from: h.from, to: h.to, at: h.at,
      ...(admin ? { actorId: h.actorId, note: h.note || null } : {}) })) };
}
export function createSupportTicket(store, actor, input = {}, env = process.env, now = new Date()) {
  ensureOpsStore(store);
  if (!supportEnabled(env))
    throw err("SUPPORT_OFF", "Support tickets are OFF in this environment.", 403);
  const category = String(input.category || "other").trim().toLowerCase();
  if (!SUPPORT_CATEGORIES.includes(category)) throw err("BAD_CATEGORY", "Unknown support category");
  const subject = clean(input.subject, 120);
  const body = clean(input.body, 2000);
  if (subject.length < 4) throw err("BAD_SUBJECT", "Subject must be at least 4 characters");
  if (body.length < 10) throw err("BAD_BODY", "Describe the issue in at least 10 characters");
  const priority = ["low", "normal", "high"].includes(input.priority) ? input.priority : "normal";
  // Related records must belong to the requester (admins may link any).
  let poolId = null, paymentId = null;
  if (input.poolId) {
    const pool = store.pools?.get(String(input.poolId));
    const mine = pool?.bookings?.some((b) => b.ownerUserId === actor.id) ||
      pool?.assignment?.artist?.id === actor.id;
    if (!pool || (actor.role !== "admin" && !mine))
      throw err("POOL_NOT_YOURS", "That pool is not linked to your account", 403);
    poolId = pool.id;
  }
  if (input.paymentId) {
    const payment = (store.payments || []).find((p) => p.id === String(input.paymentId));
    const mine = payment?.createdBy === actor.id || payment?.artistId === actor.id;
    if (!payment || (actor.role !== "admin" && !mine))
      throw err("PAYMENT_NOT_YOURS", "That payment is not linked to your account", 403);
    paymentId = payment.id;
  }
  // Idempotency key is mandatory: a retried create must never duplicate
  // a ticket. Reject missing/non-string/oversized keys, never invent one.
  if (typeof input.idempotencyKey !== "string" || !input.idempotencyKey.trim() ||
      input.idempotencyKey.trim().length > 120)
    throw err("IDEMPOTENCY_REQUIRED", "idempotencyKey is required (1-120 characters)");
  const idempotencyKey = input.idempotencyKey.trim();
  const fingerprint = sha(JSON.stringify(
    { u: actor.id, category, subject, body, priority, poolId, paymentId }));
  const prior = store.supportTickets.find((t) => t.userId === actor.id &&
    t.idempotencyKeyHash === sha(idempotencyKey));
  if (prior) {
    if (prior.fingerprint !== fingerprint)
      throw err("IDEMPOTENCY_CONFLICT", "That idempotency key was used for a different ticket", 409);
    return { ticket: publicTicket(prior, actor), duplicate: true };
  }
  const at = now.toISOString();
  const ticket = { id: nextId(store, "ticket"), userId: actor.id, userRole: actor.role,
    category, subject, priority, status: "open", version: 1, poolId, paymentId,
    idempotencyKeyHash: sha(idempotencyKey), fingerprint,
    messages: [{ id: nextId(store, "msg"), authorId: actor.id, authorRole: actor.role,
      body, visibility: "public", at }],
    history: [{ from: null, to: "open", actorId: actor.id, at, note: null }],
    createdAt: at, updatedAt: at, firstResponseAt: null, resolvedAt: null };
  store.supportTickets.push(ticket);
  audit(store, actor, "support_ticket_created", ticket.id, { category, priority, poolId, paymentId });
  return { ticket: publicTicket(ticket, actor), duplicate: false };
}
export function listSupportTickets(store, actor) {
  ensureOpsStore(store);
  return store.supportTickets
    .filter((t) => actor.role === "admin" || t.userId === actor.id)
    .slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .map((t) => publicTicket(t, actor));
}
// Optimistic lock is mandatory on every support mutation: the caller must
// send the exact integer version it loaded. Missing/non-integer fails
// closed; a stale version conflicts instead of overwriting newer state.
function assertExpectedTicketVersion(ticket, input) {
  if (input.expectedVersion == null)
    throw err("EXPECTED_VERSION_REQUIRED", "expectedVersion is required");
  if (!Number.isInteger(input.expectedVersion))
    throw err("BAD_VERSION", "expectedVersion must be a whole number");
  if (input.expectedVersion !== ticket.version)
    throw err("VERSION_CONFLICT", "Ticket changed since you loaded it; reload first", 409);
}
export function addSupportMessage(store, actor, ticketId, input = {}, now = new Date()) {
  const ticket = ticketOf(store, ticketId);
  const admin = actor.role === "admin";
  if (!admin && ticket.userId !== actor.id) throw err("FORBIDDEN", "Not your ticket", 403);
  assertExpectedTicketVersion(ticket, input);
  if (ticket.status === "closed") throw err("TICKET_CLOSED", "This ticket is closed", 409);
  const body = clean(input.body, 2000);
  if (body.length < 2) throw err("BAD_BODY", "Message is too short");
  const visibility = admin && input.visibility === "internal" ? "internal" : "public";
  const at = now.toISOString();
  ticket.messages.push({ id: nextId(store, "msg"), authorId: actor.id,
    authorRole: actor.role, body, visibility, at });
  if (admin && visibility === "public") {
    ticket.firstResponseAt ||= at;
    if (["open", "in_progress"].includes(ticket.status)) transition(ticket, "waiting_user", actor, null, at);
  }
  if (!admin && ["waiting_user", "resolved"].includes(ticket.status)) {
    transition(ticket, "in_progress", actor, null, at);
    ticket.resolvedAt = null;
  }
  ticket.version++; ticket.updatedAt = at;
  audit(store, actor, "support_ticket_message", ticket.id, { visibility, status: ticket.status });
  return publicTicket(ticket, actor);
}
function transition(ticket, to, actor, note, at) {
  const from = ticket.status;
  ticket.status = to;
  ticket.history.push({ from, to, actorId: actor.id, at, note: note || null });
}
export function setSupportStatus(store, actor, ticketId, input = {}, now = new Date()) {
  const ticket = ticketOf(store, ticketId);
  const to = String(input.status || "").trim().toLowerCase();
  if (!SUPPORT_STATUSES.includes(to)) throw err("BAD_STATUS", "Unknown support status");
  assertExpectedTicketVersion(ticket, input);
  if (to === ticket.status) return publicTicket(ticket, actor);
  if (!(SUPPORT_TRANSITIONS[ticket.status] || []).includes(to))
    throw err("BAD_TRANSITION", `Ticket cannot move ${ticket.status} -> ${to}`, 409);
  const note = clean(input.note, 500);
  if (["resolved", "closed"].includes(to) && note.length < 4)
    throw err("NOTE_REQUIRED", "A resolution/closure note is required");
  const at = now.toISOString();
  transition(ticket, to, actor, note || null, at);
  if (to === "resolved") ticket.resolvedAt = at;
  if (to === "in_progress") ticket.resolvedAt = null;
  ticket.version++; ticket.updatedAt = at;
  audit(store, actor, "support_ticket_status", ticket.id, { status: to });
  return publicTicket(ticket, actor);
}
export function supportSummary(store, now = new Date()) {
  ensureOpsStore(store);
  const byStatus = {}, byPriority = {};
  let overdueFirstResponse = 0;
  for (const t of store.supportTickets) {
    byStatus[t.status] = (byStatus[t.status] || 0) + 1;
    if (!["resolved", "closed"].includes(t.status)) {
      byPriority[t.priority] = (byPriority[t.priority] || 0) + 1;
      // First-response target: 24h (4h for high priority). Reporting only;
      // no message is sent by this check.
      const limitH = t.priority === "high" ? 4 : 24;
      if (!t.firstResponseAt && now.getTime() - Date.parse(t.createdAt) > limitH * 3600e3)
        overdueFirstResponse++;
    }
  }
  return { total: store.supportTickets.length, byStatus,
    openByPriority: byPriority, overdueFirstResponse };
}

// ---- PR16: operational health + backup verification ----
export function operationalHealth(store, env = process.env, now = new Date(), extras = {}) {
  ensureOpsStore(store);
  const checks = [];
  const check = (name, level, detail) => checks.push({ name, level, detail });
  const mode = razorpayProviderMode(env);
  check("provider_mode", mode.mode === "blocked" ? "critical" : "ok",
    `${mode.mode} (${mode.reason})`);
  const environment = resolveEnvironment(env);
  check("environment", environment.valid ? "ok" : "critical",
    environment.valid ? environment.name : "invalid MUHURAT_ENV — flags fail closed");
  const lastBackup = (store.backupRecords || []).at(-1) || null;
  if (!lastBackup) check("backup", "warn", "no scheduled backup recorded yet");
  else {
    const ageH = (now.getTime() - Date.parse(lastBackup.at)) / 3600e3;
    if (!lastBackup.independentStored)
      check("backup", "warn", `last backup not independently stored (${lastBackup.storage || "pending"})`);
    else if (!(ageH <= 26)) check("backup", "warn", `last independent backup ${Math.round(ageH)}h old`);
    else check("backup", "ok", `independent backup ${Math.max(0, Math.round(ageH))}h old`);
  }
  if (extras.snapshotLevel)
    check("snapshot_size", extras.snapshotLevel === "critical" ? "critical"
      : extras.snapshotLevel === "warn" ? "warn" : "ok", extras.snapshotLevel);
  if (extras.dualWriteOk === false)
    check("dual_write", "warn", "entity dual-write drift recorded");
  const support = supportSummary(store, now);
  check("support_sla", support.overdueFirstResponse ? "warn" : "ok",
    `${support.overdueFirstResponse} ticket(s) past first-response target`);
  const failedNotifications = (store.notifications || [])
    .filter((n) => n.status === "failed_manual").length;
  check("notifications", failedNotifications ? "warn" : "ok",
    `${failedNotifications} manual notification(s) failed`);
  const staleManualUpi = (store.payments || []).filter((p) =>
    p.status === "manual_upi_pending_verification" && p.submittedAt &&
    now.getTime() - Date.parse(p.submittedAt) > 48 * 3600e3).length;
  check("manual_upi_age", staleManualUpi ? "warn" : "ok",
    `${staleManualUpi} manual UPI proof(s) pending over 48h`);
  const level = checks.some((c) => c.level === "critical") ? "critical"
    : checks.some((c) => c.level === "warn") ? "warn" : "ok";
  return { level, ok: level !== "critical", at: now.toISOString(), checks,
    providerMode: mode, support, communications: communicationSummary(store) };
}
// Verify a downloaded backup WITHOUT restoring it anywhere: format,
// checksum over the exact snapshot string, snapshot restores in memory,
// and headline counts match. Redacted backups are not restorable.
export function verifyBackupArtifact(backup, restoreStore) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  if (!backup || typeof backup !== "object")
    return { ok: false, checks: [{ name: "format", ok: false, detail: "not an object" }] };
  check("format", backup.format === "muhurat-overflow-backup-v1", String(backup.format || "missing"));
  check("not_redacted", backup.redacted !== true && !String(backup.format || "").includes("redacted"),
    backup.redacted ? "redacted backup cannot be restored" : "full backup");
  const snapshot = typeof backup.snapshot === "string" ? backup.snapshot : null;
  check("snapshot_present", !!snapshot, snapshot ? `${Buffer.byteLength(snapshot)} bytes` : "missing");
  check("checksum", !!snapshot && sha(snapshot) === backup.checksumSha256,
    "sha256 over exact snapshot string");
  let restored = null;
  if (snapshot) {
    try { restored = restoreStore(snapshot); } catch { restored = null; }
  }
  check("snapshot_restores", !!restored, restored ? "in-memory restore ok" : "restore failed");
  // Headline counts are mandatory and exact: every key present as a
  // non-negative integer, no extras, each equal to the restored store.
  // A backup without counts can never verify ok.
  const REQUIRED_COUNTS = ["users", "vendors", "pools", "payments", "payouts",
    "refunds", "notifications", "audit", "waitlist"];
  const counts = backup.counts;
  const countsValid = !!counts && typeof counts === "object" && !Array.isArray(counts) &&
    REQUIRED_COUNTS.every((k) => Number.isInteger(counts[k]) && counts[k] >= 0) &&
    Object.keys(counts).every((k) => REQUIRED_COUNTS.includes(k));
  check("counts_present", countsValid, countsValid
    ? "all headline counts present"
    : `counts must contain exactly ${REQUIRED_COUNTS.join(", ")} as non-negative integers`);
  if (restored && countsValid) {
    // Waitlist rows may be exported outside the snapshot manifest; when a
    // waitlistExport block is present it is the count authority, else the
    // restored snapshot waitlist is.
    const waitlistActual = backup.waitlistExport
      ? (Number.isInteger(backup.waitlistExport.count) &&
         Array.isArray(backup.waitlistExport.rows) &&
         backup.waitlistExport.count === backup.waitlistExport.rows.length
          ? backup.waitlistExport.count : -1)
      : (restored.waitlist || []).length;
    const actual = { users: restored.users.size, vendors: restored.vendors.size,
      pools: restored.pools.size, payments: (restored.payments || []).length,
      payouts: (restored.payouts || []).length, refunds: (restored.refunds || []).length,
      notifications: (restored.notifications || []).length,
      audit: (restored.audit || []).length, waitlist: waitlistActual };
    const mismatches = Object.entries(actual)
      .filter(([k, v]) => counts[k] !== v)
      .map(([k, v]) => `${k}: backup ${counts[k]} vs restored ${v}`);
    check("counts_match", mismatches.length === 0,
      mismatches.length ? mismatches.join("; ") : "headline counts match");
  } else {
    check("counts_match", false, countsValid ? "snapshot did not restore" : "counts missing or invalid");
  }
  return { ok: checks.every((c) => c.ok), checks,
    exportedAt: backup.exportedAt || null,
    checksumPrefix: String(backup.checksumSha256 || "").slice(0, 12) || null };
}
