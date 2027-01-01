// Next production phase: OTP, Razorpay-ready payments, WhatsApp opt-in queue,
// travel matching, backup export and monitoring. Provider keys are read from
// env only; absent keys mean honestly disabled, never fake sent/paid claims.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { RuleError, appointmentInterval, AREA_COORDS, addPoolNotice, coordsFor, markPaymentsRefundPending, markPoolUnfilled, poolCutoffAt, provisionalTravelEstimate, routeLegs, touchPool, assertPoolVersion } from "./rules.js";
import { audit, beginMfaChallenge, createSession } from "./auth.js";
import { mfaEnabled } from "./mfa.js";
import { createRazorpayOrder, createRazorpayRefund, emailOtpConfig, osrmRoute, sendOtpEmail, sendOtpSms, verifyCheckoutSignature } from "./providers.js";
import { SNAPSHOT_MIGRATION_PLAN, snapshotSizeInfo } from "./persistence.js";
import { derivePaymentState, stampPaymentState, paymentReconciliation } from "./lifecycle.js";
import { featureEnabled, legacyPilot, publicConfig, resolveEnvironment } from "./config.js";
import { canCommunicate, communicationSummary, ensureOpsStore, operationalHealth, razorpayProviderMode, supportSummary } from "./ops.js";
export { paymentReconciliation, derivePaymentState } from "./lifecycle.js";

export function ensureProductionStore(store) {
  ensureOpsStore(store);
  store.otps ||= new Map(); store.payments ||= []; store.payouts ||= [];
  store.refunds ||= []; store.notifications ||= []; store.productionSeq ||= 0;
  store.webhookEvents ||= []; store.backupRecords ||= []; store.metrics ||= { otpSent:0, otpFailed:0, emailOtpSent:0, emailOtpFailed:0, manualUpiSubmitted:0, manualUpiVerified:0, manualUpiRejected:0, ordersCreated:0, ordersFailed:0, webhooks:0, webhookDuplicates:0, refundsCreated:0, refundsFailed:0, osrmHits:0, osrmFallbacks:0, backups:0, backupArtifacts:0, notificationsRetried:0, notificationsFailed:0, startedAt:new Date().toISOString() };
  for (const k of ["otpSent","otpFailed","emailOtpSent","emailOtpFailed","manualUpiSubmitted","manualUpiVerified","manualUpiRejected","ordersCreated","ordersFailed","webhooks","webhookDuplicates","refundsCreated","refundsFailed","osrmHits","osrmFallbacks","backups","backupArtifacts","notificationsRetried","notificationsFailed"]) store.metrics[k] ??= 0;
  return store;
}
const id = (store, p) => `${p}-${++store.productionSeq}`;
const sha = (v) => createHash("sha256").update(String(v)).digest("hex");
const phoneOf = (v) => String(v || "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
const err = (code, msg, status = 422) => { const e = new RuleError(code, msg); e.status = status; return e; };
// expectedPoolVersion is honoured on every pool/payment mutation, not
// only booking join. Strict integer: strings/booleans are not versions.
export function assertExpectedPoolVersion(store, input, poolId) {
  if (!input || input.expectedPoolVersion == null) return null;
  if (!Number.isInteger(input.expectedPoolVersion))
    throw err("BAD_POOL_VERSION", "expectedPoolVersion must be a whole number");
  const pool = poolId ? store.pools.get(poolId) : null;
  if (pool) assertPoolVersion(pool, input.expectedPoolVersion);
  return pool;
}
const touchPaymentPool = (store, payment) => {
  const pool = payment?.poolId ? store.pools.get(payment.poolId) : null;
  if (pool) touchPool(pool);
  return pool;
};
// Explicit payment lifecycleState always mirrors status after a mutation.
export function syncPaymentLifecycle(payment, reason = "payment_mutation", now = new Date()) {
  if (!payment) return payment;
  const to = derivePaymentState({ status: payment.status });
  const from = derivePaymentState(payment);
  if (payment.lifecycleState !== to || from !== to) {
    try { stampPaymentState(payment, to, { from, reason, now }); }
    catch { payment.lifecycleState = to; payment.lifecycleHistory ||= [];
      payment.lifecycleHistory.push({ from, to, reason, at: now.toISOString() }); }
  }
  return payment;
}

const referencePart = (v) => String(v || "").trim().toUpperCase()
  .replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
export function manualUpiReference(poolId, vendorId) {
  return `POOL-${referencePart(poolId)}-${referencePart(vendorId)}`;
}
export function manualUpiPaymentLink({ upiId, payeeName, amount, reference }) {
  if (!upiId || !(Number(amount) > 0) || !reference) return null;
  const q = new URLSearchParams({ pa: upiId, pn: payeeName || "Muhurat Overflow",
    am: Number(amount).toFixed(2), cu: "INR", tn: reference });
  return `upi://pay?${q.toString()}`;
}
const UPI_ID_RE = /^[\w.\-]{2,}@[a-zA-Z][\w.\-]{1,}$/;
export function manualUpiConfig(env = process.env) {
  // PR12: explicit staging/production manual payment is ARTIST-DIRECT.
  // FEATURE_MANUAL_UPI=1 enables proof submission, but the payee is the
  // booked artist's own UPI id from their profile — never a platform /
  // owner UPI id, so Muhurat never holds the booking money. A platform
  // MANUAL_UPI_ID in explicit env is ignored for recipient purposes.
  if (!legacyPilot(env)) {
    const enabled = featureEnabled(env, "manualUpi");
    return { configured: enabled, enabled, upiId: null, payeeName: null,
      recipientType: "artist_direct", platformHeld: false,
      mode: "manual_upi_artist_direct_proof_not_gateway" };
  }
  // Unset MUHURAT_ENV keeps supervised-pilot behaviour (owner UPI +
  // admin verify), clearly labelled platform-pilot money.
  const upiId = String(env.MANUAL_UPI_ID || env.UPI_VPA || "").trim();
  const valid = UPI_ID_RE.test(upiId);
  return { configured: valid, enabled: valid, upiId: valid ? upiId : null,
    payeeName: String(env.MANUAL_UPI_PAYEE_NAME || "Muhurat Overflow").slice(0, 80),
    recipientType: "platform_pilot", platformHeld: valid,
    mode: "manual_upi_proof_admin_verify_not_gateway" };
}
// Artist owner records their own payout UPI id + explicit consent to
// show it to a confirmed pool's paying salons. The id is not a secret,
// but it is never exposed in public vendor/state serializers.
export function setArtistPayoutUpi(vendor, input = {}, now = new Date()) {
  if (!vendor || vendor.type !== "artist" || vendor.demo)
    throw err("NOT_ARTIST", "Only a real artist profile can set a payout UPI id", 403);
  if (input.consent !== true)
    throw err("PAYOUT_UPI_CONSENT_REQUIRED",
      "Explicit consent required to show your UPI id to confirmed paying salons");
  const upiId = String(input.upiId || "").trim();
  if (!UPI_ID_RE.test(upiId))
    throw err("BAD_UPI_ID", "Enter a valid UPI id (for example name@bank)");
  const payeeName = String(input.payeeName || vendor.shopName || "").trim().slice(0, 80);
  if (!payeeName) throw err("BAD_PAYEE_NAME", "Payee name required");
  vendor.payoutUpiId = upiId;
  vendor.payoutPayeeName = payeeName;
  vendor.payoutUpiConsentAt = now.toISOString();
  vendor.payoutUpiUpdatedAt = now.toISOString();
  return { payoutUpiId: upiId, payeeName,
    payoutUpiMasked: `${upiId.slice(0, 2)}•••@${upiId.split("@")[1] || ""}`,
    recipientType: "artist_direct", platformHeld: false,
    updatedAt: vendor.payoutUpiUpdatedAt };
}
export function providerStatus(env = process.env) {
  // Named staging/production: provider keys alone are not enough; the
  // matching FEATURE_* flag must also be exactly "1" (fail closed).
  // Unset MUHURAT_ENV = supervised-pilot compatibility, unchanged.
  const gate = (flag) => legacyPilot(env) || featureEnabled(env, flag);
  const smsConfigured = gate("sms") && !!(env.OTP_PROVIDER && env.OTP_API_KEY && (String(env.OTP_PROVIDER).toLowerCase()!=="msg91" || env.OTP_TEMPLATE_ID) && (String(env.OTP_PROVIDER).toLowerCase()!=="twilio" || (env.OTP_ACCOUNT_SID && env.OTP_FROM)));
  const rawEmailCfg = emailOtpConfig(env);
  // PR14: transactional email is its own channel. Explicit env needs
  // FEATURE_EMAIL_TRANSACTIONAL=1; marketing consent never enables OTP.
  const emailCfg = { ...rawEmailCfg,
    configured: rawEmailCfg.configured && gate("emailTransactional") };
  const otpConfigured = smsConfigured || emailCfg.configured;
  // PR13: sandbox test keys only outside production; live keys only in
  // production with the live flag. Keys alone never enable payments.
  const razorpayMode = razorpayProviderMode(env);
  const razorpayConfigured = razorpayMode.configured;
  const manualUpi = manualUpiConfig(env);
  const snsConfigured = env.ALERT_SNS_CONFIGURED === "1" || !!env.ALERT_SNS_TOPIC_ARN;
  return {
    config: publicConfig(env),
    otp: { configured: otpConfigured, smsConfigured, emailConfigured: emailCfg.configured,
      provider: env.OTP_PROVIDER || null, emailProvider: emailCfg.provider,
      channel: smsConfigured && emailCfg.configured ? "sms+email" : smsConfigured ? "sms" : emailCfg.configured ? "email" : null,
      devCodeEnabled: env.OTP_DEV_CODE_ENABLED === "1", required: env.OTP_REQUIRED === "1",
      state: otpConfigured ? "configured" : "disabled_owner_keys_pending",
      label: smsConfigured ? "SMS OTP provider configured"
        : emailCfg.configured ? `Email OTP configured (${emailCfg.provider}) — free pilot alternative, no SMS`
        : "OTP disabled — owner email/SMS keys pending; use password login" },
    razorpay: { configured: razorpayConfigured, mode: razorpayMode.mode,
      sandbox: razorpayMode.sandbox, live: razorpayMode.live,
      keyKind: razorpayMode.keyKind, reason: razorpayMode.reason,
      webhookConfigured: !!env.RAZORPAY_WEBHOOK_SECRET, keyIdPresent: !!env.RAZORPAY_KEY_ID,
      state: razorpayMode.mode === "blocked" ? "blocked_key_environment_mismatch"
        : razorpayConfigured ? (razorpayMode.sandbox ? "sandbox_configured" : "configured")
        : "disabled_owner_keys_pending",
      label: razorpayMode.mode === "blocked"
        ? "Razorpay BLOCKED — key/flag does not match this environment; no payment can be taken"
        : razorpayMode.sandbox ? "Razorpay SANDBOX (test keys only) — no real money"
        : razorpayConfigured ? "Razorpay configured" : "Owner Razorpay keys pending; TEST simulation or manual UPI proof only" },
    manualUpi: { ...manualUpi,
      qrAvailable: false,
      qrLabel: manualUpi.configured
        ? "No QR image is generated; use the payee UPI ID shown for your exact share. No fake QR is shown."
        : "No QR is shown because manual UPI is disabled.",
      state: manualUpi.configured
        ? (manualUpi.recipientType === "artist_direct" ? "artist_direct_manual_verify" : "configured_manual_verify")
        : "manual_upi_off",
      label: manualUpi.configured && manualUpi.recipientType === "artist_direct"
        ? "Manual UPI artist-direct proof (pay the booked artist, not Muhurat; artist confirms receipt; not a gateway)"
        : manualUpi.configured
          ? "Manual UPI proof + admin verification (supervised pilot; not a payment gateway; no auto-confirmation)"
          : "Manual UPI disabled — FEATURE_MANUAL_UPI is OFF" },
    whatsapp: { mode: "manual_wa_me_opt_in_only", autoSend: false, maxAttempts: 3,
      channelEnabled: gate("whatsapp"),
      state: gate("whatsapp") ? "manual_opt_in_only" : "off_flag",
      label: gate("whatsapp")
        ? "WhatsApp manual opt-in only — no auto-send; admin retry queue tracks failed manual sends"
        : "WhatsApp OFF — FEATURE_WHATSAPP is not 1 in this environment; nothing is queued or sent" },
    communications: { autoSend: false,
      channels: { sms: gate("sms"), whatsapp: gate("whatsapp"),
        emailMarketing: gate("emailMarketing"), emailTransactional: gate("emailTransactional") },
      label: "Every channel needs its flag + recorded consent + no STOP suppression" },
    support: { enabled: legacyPilot(env) || featureEnabled(env, "support"),
      state: legacyPilot(env) || featureEnabled(env, "support") ? "tickets_enabled" : "off_flag",
      label: legacyPilot(env) || featureEnabled(env, "support")
        ? "Support tickets enabled" : "Support tickets OFF — FEATURE_SUPPORT is not 1" },
    routing: { provider: env.OSRM_ENABLED === "0" ? "area-coordinates-fallback" : "osrm-road-no-traffic", fallback: "area-coordinates-fallback",
      provisionalFallback: true,
      label: "Travel is an estimate only, not live traffic; without an OSRM road route it is a provisional conservative estimate" },
    bedrock: { configured: gate("bedrock") && env.USE_BEDROCK === "1",
      state: gate("bedrock") && env.USE_BEDROCK === "1" ? "configured" : "off_labelled_local_parser",
      label: gate("bedrock") && env.USE_BEDROCK === "1" ? "Bedrock parsing configured (language only)"
        : "Bedrock OFF — labelled local parser only; rules decide money" },
    mehndi: { configured: false, state: "off_waitlist_only",
      label: "Mehndi OFF — waitlist only until real artist profiles verified and owner enables" },
    alerts: { cloudWatchAlarms: "configured_infra", snsEmailConfigured: snsConfigured,
      state: snsConfigured ? "configured" : "owner_pending",
      label: snsConfigured ? "CloudWatch alarms + SNS/email configured" : "CloudWatch alarms record state; SNS/email notification owner-pending" },
  };
}
// Admin-only setup checklist. Env var NAMES only — never values/secrets.
export function providerSetupChecklist(env = process.env) {
  const st = providerStatus(env);
  const item = (key, title, status, envVars, nextStep, blocks, steps = []) =>
    ({ key, title, status, ownerActionRequired: status !== "configured", envVars, nextStep, blocks, steps });
  return [
    item("email-otp", "Email OTP (Brevo/SMTP) — free pilot", st.otp.emailConfigured ? "configured" : "owner_keys_pending",
      ["EMAIL_OTP_PROVIDER=brevo", "BREVO_API_KEY", "EMAIL_FROM", "— or SMTP: EMAIL_OTP_PROVIDER=smtp, SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, EMAIL_FROM"],
      "Owner creates a free Brevo account, verifies the sender email, sets the key in Lambda env only, then live-tests email OTP on own inbox.",
      "Email OTP stays hidden; password login works; no email is sent.",
      ["Brevo: sign up free, verify sender email/domain (SPF/DKIM if domain).",
       "Create an API key in Brevo SMTP & API settings; paste it only into Lambda env BREVO_API_KEY.",
       "Set EMAIL_FROM to the verified sender and EMAIL_OTP_PROVIDER=brevo; save Lambda env.",
       "Request OTP on the login page with your own email; check inbox/spam; login once; reuse of same code must fail."]),
    item("otp", "OTP SMS (MSG91/Twilio) — optional later", st.otp.smsConfigured ? "configured" : "owner_keys_pending",
      ["OTP_PROVIDER", "OTP_API_KEY", "OTP_TEMPLATE_ID (MSG91) or OTP_ACCOUNT_SID + OTP_FROM (Twilio)"],
      "Only if SMS is needed later: owner sets provider keys in Lambda env, then live-test OTP on own number.", "SMS OTP stays hidden; email OTP/password login works."),
    item("manual-upi", "Manual UPI proof + admin verify — free pilot", st.manualUpi.configured ? "configured" : "owner_upi_id_pending",
      ["MANUAL_UPI_ID", "MANUAL_UPI_PAYEE_NAME (optional)"],
      "Owner sets the receiving UPI ID in Lambda env. Salon pays in their own UPI app, submits UTR/proof; admin verifies in bank/UPI app before marking verified.",
      "Manual UPI proof form hidden; TEST simulation only.",
      ["Set MANUAL_UPI_ID to the owner/pilot receiving UPI ID (this ID is shown to logged-in salons; it is not a secret).",
       "Salon pays the exact share, submits UTR + optional proof link.",
       "Admin checks the receiving UPI/bank app for exact amount + UTR, then Verify or Reject with a note.",
       "This is NOT a gateway: no auto-confirmation, no refund API; refunds are manual UPI back to the salon."]),
    item("razorpay", "Razorpay payments + webhook — later", st.razorpay.configured && st.razorpay.webhookConfigured ? "configured" : "owner_keys_pending",
      ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET"],
      "Staging: MUHURAT_ENV=staging + FEATURE_PROVIDER_SANDBOX=1 + rzp_test_ keys only. Production live keys only with FEATURE_LIVE_PAYMENTS=1; test keys in production and live keys outside production are blocked.", "Gateway payment disabled; manual UPI proof / TEST simulation only."),
    item("whatsapp", "WhatsApp auto-send (BSP/template)", "manual_only_owner_pending", ["FEATURE_WHATSAPP"],
      "Owner approves a WhatsApp BSP + templates, then FEATURE_WHATSAPP=1. Consent + no STOP required per user.", "Manual wa.me opt-in queue only when flag ON; STOP/opt-out cancels queued items; nothing auto-sends."),
    item("communications", "Communication consent/STOP", "configured", ["FEATURE_SMS", "FEATURE_WHATSAPP", "FEATURE_EMAIL_MARKETING", "FEATURE_EMAIL_TRANSACTIONAL"],
      "Each channel flag separately; recorded consent and no suppression required. Marketing consent never enables OTP.", "All channels OFF in explicit env until their flag is exactly 1."),
    item("support", "Support tickets", st.support.enabled ? "configured" : "owner_pending", ["FEATURE_SUPPORT"],
      "Set FEATURE_SUPPORT=1 in explicit env; admin reviews tickets/SLA in monitoring.", "New tickets refused; existing tickets remain admin-visible."),
    item("alerts", "CloudWatch alarm SNS/email", st.alerts.snsEmailConfigured ? "configured" : "owner_pending",
      ["ALERT_SNS_TOPIC_ARN or ALERT_SNS_CONFIGURED=1 (after SNS subscription is verified)"],
      "Owner creates/verifies SNS email subscription and attaches it to the three alarms.", "Alarms record OK/ALARM in console but do not email/page anyone.",
      ["AWS Console (Sydney ap-southeast-2) → SNS → Topics → Create topic: Standard, name muhurat-overflow-alerts.",
       "Create subscription: protocol Email, endpoint = owner email; open the confirmation email and click Confirm subscription (status must become Confirmed).",
       "CloudWatch → Alarms → MuhuratOverflow-Lambda-Errors → Actions → Edit → Notification: select the SNS topic for ALARM (and OK if wanted). Repeat for MuhuratOverflow-APIGateway-5xx and MuhuratOverflow-DynamoDB-ThrottledRequests.",
       "Test: CloudWatch alarm → Actions → Set alarm state to ALARM (test) and confirm the email arrives; set it back / wait for OK.",
       "Only after the test email arrives, set Lambda env ALERT_SNS_TOPIC_ARN to the topic ARN (or ALERT_SNS_CONFIGURED=1). SNS email at this volume is within free/near-zero cost; no deploy is done by this checklist."]),
    item("snapshot", "Snapshot size guard + migration (guard active)", "configured", ["SNAPSHOT_WARN_BYTES (optional)", "SNAPSHOT_MAX_BYTES (optional)"],
      "Watch Admin monitoring snapshot size; start per-entity migration at warn level (see docs/free-pilot-alternatives.md).",
      "Save is refused at the hard guard instead of corrupting state; export backup and migrate."),
    item("bedrock", "Bedrock Hinglish parsing", env.USE_BEDROCK === "1" ? "configured" : "off_labelled", ["USE_BEDROCK", "BEDROCK_MODEL_ID"],
      "Enable only after model access is live-tested; rules still decide money.", "Labelled local Hinglish parser is used."),
  ];
}

// ---- OTP: hashed, expiring, attempt + rate limited ----
// Two channels: SMS (MSG91/Twilio, paid/DLT) and email (Brevo/SMTP, free
// pilot). A channel sends ONLY when its owner keys are configured; absent
// keys mean honestly disabled, never a fake "sent" claim. Records are
// keyed by channel+identity+purpose; legacy phone records still verify.
const emailOf = (v) => String(v || "").trim().toLowerCase();
const validEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 160;
const maskEmail = (email) => { const [name, domain] = email.split("@");
  return `${(name || "").slice(0, 2)}•••@${domain || ""}`; };
function otpIdentity(input) {
  const channel = input?.channel === "email" || (!input?.phone && input?.email) ? "email" : "sms";
  const purpose = ["register", "login", "verify-phone", "verify-email"].includes(input?.purpose)
    ? input.purpose : "login";
  if (channel === "email") {
    const email = emailOf(input?.email);
    if (!validEmail(email)) throw err("BAD_EMAIL", "Enter a valid email address");
    return { channel, purpose, identity: email, email, key: `email|${email}|${purpose}`,
      masked: maskEmail(email), auditId: { emailDomain: email.split("@")[1] } };
  }
  const phone = phoneOf(input?.phone);
  if (!/^[6-9]\d{9}$/.test(phone)) throw err("BAD_PHONE", "Enter a valid 10-digit Indian mobile number");
  return { channel, purpose, identity: phone, phone, key: `${phone}|${purpose}`,
    masked: "••••••" + phone.slice(-4), auditId: { phoneLast4: phone.slice(-4) } };
}
export function requestOtp(store, input, env = process.env, now = new Date(), onCode = null) {
  ensureProductionStore(store);
  const { channel, purpose, identity, key, masked, auditId } = otpIdentity(input);
  const prior = store.otps.get(key);
  const recent = (prior?.history || []).filter((t) => now.getTime() - t < 3600e3);
  if (recent.length >= 3) throw err("OTP_RATE_LIMIT", "Too many OTP requests. Try again after one hour.", 429);
  if (prior && now.getTime() - prior.sentAt < 60e3 && !prior.consumedAt)
    throw err("OTP_COOLDOWN", "Wait 60 seconds before requesting another OTP.", 429);
  const code = String(randomInt(0, 1000000)).padStart(6, "0");
  const salt = randomBytes(12).toString("hex");
  const status = providerStatus(env).otp;
  const channelConfigured = channel === "email" ? status.emailConfigured : status.smsConfigured;
  const identityHash = sha(String(identity).toLowerCase());
  const record = { channel, identity, identityHash, phone: channel === "sms" ? identity : null,
    email: channel === "email" ? identity : null, purpose, salt,
    // Hash over identityHash (not plain identity) so entity V3 OTP rows,
    // which store only the hash, can still verify after migration.
    codeHash: sha(`${salt}:${identityHash}:${code}`),
    sentAt: now.getTime(), expiresAt: now.getTime() + 5 * 60e3, attempts: 0, consumedAt: null,
    history: [...recent, now.getTime()],
    delivery: channelConfigured ? "provider_queued" : "provider_not_configured" };
  store.otps.set(key, record);
  if (onCode) onCode(code);
  audit(store, null, "otp_requested", null, { purpose, channel, delivery: record.delivery, ...auditId });
  // The code is returned ONLY when OTP_DEV_CODE_ENABLED=1 (local testing).
  return { channel, identityMasked: masked,
    ...(channel === "sms" ? { phoneMasked: masked } : { emailMasked: masked }),
    purpose, expiresInSeconds: 300, delivery: record.delivery, sent: channelConfigured,
    message: channelConfigured ? "OTP queued with provider."
      : channel === "email" ? "Email OTP not configured — no email was sent. Use password login."
      : "OTP provider not configured — no SMS/WhatsApp was sent.",
    ...(status.devCodeEnabled ? { devCode: code } : {}) };
}
export async function requestOtpAsync(store, input, env = process.env, now = new Date(), fetchImpl = globalThis.fetch, smtpSend = null) {
  ensureProductionStore(store);
  let code = null;
  const base = requestOtp(store, input, env, now, (c) => { code = c; });
  const status = providerStatus(env).otp;
  const channelConfigured = base.channel === "email" ? status.emailConfigured : status.smsConfigured;
  if (!channelConfigured) return base;
  const { identity, key, auditId } = otpIdentity(input);
  const result = base.channel === "email"
    ? await sendOtpEmail({ email: identity, code, env, fetchImpl, smtpSend })
    : await sendOtpSms({ phone: identity, code, env, fetchImpl });
  const rec = store.otps.get(key);
  if (rec) { rec.delivery = result.delivery; rec.providerRef = result.providerRef || null; rec.providerStatus = result.providerStatus || null;
    // An undelivered code must not stay usable; consuming it also clears
    // the cooldown so the user can retry at once.
    if (!result.sent) rec.consumedAt = now.toISOString(); }
  if (base.channel === "email") { if (result.sent) store.metrics.emailOtpSent++; else store.metrics.emailOtpFailed++; }
  else if (result.sent) store.metrics.otpSent++; else store.metrics.otpFailed++;
  audit(store, null, result.sent ? "otp_sent" : "otp_delivery_failed", null,
    { channel: base.channel, delivery: result.delivery, ...auditId });
  return { ...base, delivery: result.delivery, sent: result.sent,
    message: result.sent
      ? (base.channel === "email" ? "OTP sent to your email. Check inbox/spam." : "OTP sent by provider.")
      : "OTP provider failed to send. Try again or use password login." };
}
export function verifyOtp(store, input, now = new Date()) {
  ensureProductionStore(store);
  const { channel, purpose, identity, key, auditId } = otpIdentity(input);
  const identityHash = sha(String(identity).toLowerCase());
  const rec = store.otps.get(key) || store.otps.get(`otp-v3|${channel}|${identityHash}|${purpose}`);
  if (!rec || rec.consumedAt) throw err("OTP_INVALID", "Request a new OTP first.", 401);
  if (now.getTime() > rec.expiresAt) throw err("OTP_EXPIRED", "OTP expired. Request a new one.", 401);
  if (rec.attempts >= 5) throw err("OTP_LOCKED", "Too many wrong attempts. Request a new OTP.", 429);
  rec.attempts++;
  const code = String(input?.code || "");
  const candidates = [sha(`${rec.salt}:${identityHash}:${code}`),
    sha(`${rec.salt}:${identity}:${code}`)]; // second = pre-V3 legacy records
  const expected = Buffer.from(rec.codeHash);
  if (!candidates.some((c) => Buffer.from(c).length === expected.length &&
      timingSafeEqual(Buffer.from(c), expected)))
    throw err("OTP_INVALID", "Wrong OTP.", 401);
  rec.consumedAt = now.toISOString();
  audit(store, null, "otp_verified", null, { purpose, channel, ...auditId });
  return { channel, identity, phone: channel === "sms" ? identity : null,
    email: channel === "email" ? identity : null, purpose, verified: true };
}
export function loginWithOtp(store, input, now = new Date()) {
  const { channel, identity } = otpIdentity(input);
  const user = [...store.users.values()].find((u) =>
    channel === "email" ? u.email === identity
      : u.phone === identity || (u.phoneHash && u.phoneHash === sha(identity)));
  if (!user) throw err("NO_ACCOUNT",
    channel === "email" ? "No account with this email. Register first." : "No account with this phone. Register first.", 404);
  if (user.status === "suspended") throw err("ACCOUNT_SUSPENDED", "This account is suspended. Contact support.", 403);
  verifyOtp(store, { ...input, purpose: "login" }, now);
  if (channel === "email") user.emailVerifiedAt = now.toISOString();
  else user.phoneVerifiedAt = now.toISOString();
  // OTP is one factor only: MFA-enabled accounts still need TOTP/recovery.
  if (mfaEnabled(user)) return beginMfaChallenge(store, user, now);
  return { user, ...createSession(store, user, now) };
}

// ---- Razorpay-ready payments / payouts / refunds ----
export function createPaymentOrder(store, actor, input, env = process.env) {
  ensureProductionStore(store);
  const pool = store.pools.get(input?.poolId);
  assertExpectedPoolVersion(store, input, input?.poolId);
  if (!pool?.assignment) throw err("NO_ASSIGNMENT", "No assignment for this pool");
  if (pool.status !== "confirmed") throw err("NOT_CONFIRMED", "Payment opens only after assignment is CONFIRMED");
  const share = pool.assignment.split.find((x) => x.vendorId === input.vendorId);
  if (!share) throw err("NOT_IN_POOL", "Only a salon in this pool can pay its share");
  const configured = providerStatus(env).razorpay.configured;
  const blockedExisting = store.payments.find((p) => p.poolId === pool.id && p.vendorId === input.vendorId &&
    ["paid", "paid_manual_upi", "manual_upi_pending_verification", "refund_pending", "partially_refunded", "refunded"].includes(p.status));
  if (blockedExisting) {
    if (blockedExisting.provider === "razorpay" && blockedExisting.status === "paid") return blockedExisting;
    throw err("PAYMENT_EXISTS", `Payment already recorded with status ${blockedExisting.status}. Do not pay twice.`, 409);
  }
  const existing = store.payments.find((p) => p.poolId === pool.id && p.vendorId === input.vendorId &&
    p.provider === "razorpay" && !["failed", "refunded"].includes(p.status));
  if (existing) {
    // Order first created while keys were absent (or provider errored):
    // revive it once keys exist instead of returning a dead record whose
    // razorpayOrder is null (the async path would crash on .receipt).
    if (configured && !existing.razorpayOrderId && existing.status !== "paid") {
      existing.razorpayOrder = { amount: existing.amountPaise, currency: "INR",
        receipt: `muhurat_${pool.id}_${input.vendorId}`.slice(0, 40),
        notes: { poolId: pool.id, vendorId: input.vendorId } };
      existing.keyId = env.RAZORPAY_KEY_ID;
      if (["provider_disabled", "provider_error"].includes(existing.status)) {
        existing.status = "order_ready";
        existing.message = "Create this order with Razorpay checkout.";
      }
    }
    return existing;
  }
  const payment = { id: id(store, "pay"), poolId: pool.id, vendorId: input.vendorId,
    vendor: share.vendor, amount: share.feeShare, amountPaise: share.feeShare * 100, currency: "INR",
    provider: "razorpay", status: configured ? "order_ready" : "provider_disabled",
    razorpayOrder: configured ? { amount: share.feeShare * 100, currency: "INR",
      receipt: `muhurat_${pool.id}_${input.vendorId}`.slice(0, 40),
      notes: { poolId: pool.id, vendorId: input.vendorId } } : null,
    keyId: configured ? env.RAZORPAY_KEY_ID : null,
    message: configured ? "Create this order with Razorpay checkout." : "Razorpay keys not configured — no payment was taken.",
    createdAt: new Date().toISOString(), createdBy: actor?.id || null };
  syncPaymentLifecycle(payment, "payment_order_created");
  store.payments.push(payment); touchPool(pool);
  audit(store, actor, "payment_order_created", payment.id, { poolId: pool.id, amount: payment.amount, status: payment.status });
  return payment;
}
export async function createPaymentOrderAsync(store, actor, input, env = process.env, fetchImpl = globalThis.fetch) {
  ensureProductionStore(store);
  const payment = createPaymentOrder(store, actor, input, env);
  if (payment.razorpayOrderId || payment.status === "paid") return payment;
  if (!providerStatus(env).razorpay.configured) return payment;
  const result = await createRazorpayOrder({ amountPaise: payment.amountPaise,
    receipt: payment.razorpayOrder?.receipt || `muhurat_${payment.poolId}_${payment.vendorId}`.slice(0, 40),
    notes: { ...(payment.razorpayOrder?.notes || { poolId: payment.poolId, vendorId: payment.vendorId }), paymentId: payment.id }, env, fetchImpl });
  const orderValid = result.ok && /^order_/.test(String(result.order?.id || "")) &&
    Number(result.order?.amount) === payment.amountPaise &&
    String(result.order?.currency || "INR").toUpperCase() === "INR";
  if (orderValid) {
    payment.razorpayOrderId = result.order.id; payment.status = "order_created";
    payment.checkout = { keyId: env.RAZORPAY_KEY_ID, orderId: result.order.id,
      amount: payment.amountPaise, currency: "INR", name: "Muhurat Overflow" };
    payment.message = "Razorpay order created. Complete checkout to pay.";
    store.metrics.ordersCreated++;
  } else {
    payment.status = "provider_error"; payment.message = "Razorpay order could not be created or validated. No payment was taken.";
    store.metrics.ordersFailed++;
  }
  syncPaymentLifecycle(payment, "razorpay_order_api"); touchPaymentPool(store, payment);
  audit(store, actor, "razorpay_order_api", payment.id, { status: payment.status });
  return payment;
}
export function verifyCheckoutPayment(store, actor, input, env = process.env) {
  ensureProductionStore(store);
  const payment = store.payments.find((p) => p.id === input?.paymentId);
  if (!payment) throw err("NO_PAYMENT", "Payment not found", 404);
  assertExpectedPoolVersion(store, input, payment.poolId);
  if (actor && actor.role !== "admin" && payment.createdBy !== actor.id)
    throw err("FORBIDDEN", "You can only verify your own payment", 403);
  if (!legacyPilot(env) && !razorpayProviderMode(env).configured)
    throw err("PROVIDER_OFF", "Razorpay is OFF or blocked in this environment.", 503);
  if (!verifyCheckoutSignature({ orderId: input.razorpay_order_id, paymentId: input.razorpay_payment_id,
      signature: input.razorpay_signature, secret: env.RAZORPAY_KEY_SECRET }))
    throw err("BAD_SIGNATURE", "Invalid Razorpay checkout signature.", 401);
  if (payment.provider !== "razorpay")
    throw err("ORDER_MISMATCH", "Only Razorpay payments can be verified via checkout signature.", 422);
  if (!payment.razorpayOrderId || payment.razorpayOrderId !== input.razorpay_order_id)
    throw err("ORDER_MISMATCH", "Checkout order does not match payment record.", 422);
  if (payment.status === "paid") {
    audit(store, actor, "razorpay_checkout_verified", payment.id, { status: payment.status, duplicate: true });
    return payment;
  }
  if (!["order_created", "order_ready"].includes(payment.status))
    throw err("INVALID_PAYMENT_STATE", `Payment in status ${payment.status} cannot be marked paid.`, 409);
  payment.status = "paid"; payment.razorpayPaymentId = input.razorpay_payment_id;
  payment.paidAt = new Date().toISOString(); payment.paidVia = "checkout_signature";
  const pool = store.pools.get(payment.poolId);
  if (!store.payouts.some((x) => x.paymentId === payment.id && ["pending_manual_payout", "paid_manual"].includes(x.status)))
    store.payouts.push({ id: id(store, "payout"), paymentId: payment.id, poolId: payment.poolId,
      artistId: pool?.assignment?.artist?.id || null, artistName: pool?.assignment?.artist?.name || null,
      amount: payment.amount, status: "pending_manual_payout", createdAt: payment.paidAt });
  syncPaymentLifecycle(payment, "razorpay_checkout_verified"); touchPaymentPool(store, payment);
  audit(store, actor, "razorpay_checkout_verified", payment.id, { status: payment.status });
  return payment;
}
export function verifyRazorpayWebhook(rawBody, signature, secret) {
  if (!secret || !signature || rawBody === undefined || rawBody === null) return false;
  // Razorpay signs the exact request bytes. Never re-serialize parsed JSON:
  // whitespace/key-order changes would break (or falsely pass) the HMAC.
  const bytes = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");
  const expected = createHmac("sha256", secret).update(bytes).digest();
  const givenHex = String(signature).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(givenHex)) return false;
  const given = Buffer.from(givenHex, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
export function handleRazorpayWebhook(store, body, signature, env = process.env, rawBody = null, eventIdHeader = null) {
  ensureProductionStore(store);
  if (!legacyPilot(env) && !razorpayProviderMode(env).configured)
    throw err("PROVIDER_OFF", "Razorpay is OFF or blocked in this environment.", 503);
  if (!env.RAZORPAY_WEBHOOK_SECRET) throw err("WEBHOOK_DISABLED", "Razorpay webhook secret not configured.", 503);
  if (!verifyRazorpayWebhook(rawBody, signature, env.RAZORPAY_WEBHOOK_SECRET))
    throw err("BAD_SIGNATURE", "Invalid Razorpay webhook signature.", 401);
  const event = body?.event || "";
  const entity = body?.payload?.payment?.entity || body?.payload?.refund?.entity || {};
  const notePaymentId = entity.notes?.paymentId || null;
  const orderId = entity.order_id || body?.payload?.order?.entity?.id || null;
  const paymentRefId = event.startsWith("refund.") ? (entity.payment_id || null) : (entity.id || null);
  const notePoolId = entity.notes?.poolId || null;
  const noteVendorId = entity.notes?.vendorId || null;
  const payment = store.payments.find((p) =>
    (notePaymentId && p.id === notePaymentId) ||
    (paymentRefId && p.razorpayPaymentId === paymentRefId) ||
    (orderId && p.razorpayOrderId === orderId) ||
    (notePoolId && noteVendorId && p.poolId === notePoolId && p.vendorId === noteVendorId));
  if (!payment) throw err("NO_PAYMENT", "Payment record not found for webhook.", 404);
  // Amount/currency must match the local record whenever present; order.paid without amount must carry orderId.
  if (event.startsWith("payment.") || event === "order.paid") {
    if (event === "order.paid" && !orderId && entity.amount === undefined)
      throw err("AMOUNT_MISMATCH", "Webhook order/amount missing.", 422);
    if (entity.amount !== undefined && (!Number.isInteger(Number(entity.amount)) || Number(entity.amount) !== payment.amountPaise))
      throw err("AMOUNT_MISMATCH", "Webhook amount does not match payment record.", 422);
    if (entity.currency && String(entity.currency).toUpperCase() !== "INR")
      throw err("AMOUNT_MISMATCH", "Webhook currency does not match payment record.", 422);
  }
  if (event.startsWith("refund.")) {
    if (entity.amount !== undefined && (!Number.isInteger(Number(entity.amount)) || Number(entity.amount) <= 0 || Number(entity.amount) > payment.amountPaise))
      throw err("AMOUNT_MISMATCH", "Webhook refund amount exceeds paid amount.", 422);
  }
  // Razorpay sends the unique event id in x-razorpay-event-id (the body has
  // no top-level id); fall back to body id / deterministic composite.
  const eventId = eventIdHeader || body?.id ||
    `${event}:${entity.id || ""}:${entity.status || ""}:${body?.created_at || ""}`;
  store.metrics.webhooks++;
  if (store.webhookEvents.some((e) => e.id === eventId)) {
    store.metrics.webhookDuplicates++;
    audit(store, null, "razorpay_webhook_duplicate_ignored", payment.id, { event });
    return { ...payment, duplicate: true };
  }
  store.webhookEvents.push({ id: eventId, event, paymentId: payment.id, at: new Date().toISOString() });
  if (store.webhookEvents.length > 500) store.webhookEvents = store.webhookEvents.slice(-500);
  if (event === "payment.captured" || event === "order.paid") {
    if (!["paid", "refunded", "partially_refunded", "refund_pending"].includes(payment.status)) {
      payment.status = "paid"; payment.razorpayPaymentId = entity.id || payment.razorpayPaymentId || null;
      payment.paidAt = new Date().toISOString();
      const pool = store.pools.get(payment.poolId);
      if (!store.payouts.some((x) => x.paymentId === payment.id && ["pending_manual_payout", "paid_manual"].includes(x.status))) store.payouts.push({ id: id(store, "payout"), paymentId: payment.id, poolId: payment.poolId,
        artistId: pool?.assignment?.artist?.id || null, artistName: pool?.assignment?.artist?.name || null,
        amount: payment.amount, status: "pending_manual_payout", createdAt: payment.paidAt });
    }
  } else if (event === "payment.failed") {
    // Out-of-order webhooks must not downgrade a settled payment.
    if (!["paid", "refunded", "partially_refunded", "refund_pending"].includes(payment.status))
      payment.status = "failed";
  }
  else if (event.startsWith("refund.")) {
    // Reconcile the API-created refund record; never create a duplicate.
    let refund = store.refunds.find((r) => r.razorpayRefundId && r.razorpayRefundId === entity.id) ||
      store.refunds.find((r) => entity.notes?.refundId && r.id === entity.notes.refundId && r.paymentId === payment.id) ||
      store.refunds.find((r) => r.paymentId === payment.id && ["refund_requested", "refund_pending", "pending", "provider_error"].includes(r.status));
    if (!refund) {
      refund = { id: id(store, "refund"), paymentId: payment.id, amount: Number(entity.amount) / 100,
        createdAt: new Date().toISOString() };
      store.refunds.push(refund);
    }
    refund.razorpayRefundId = entity.id || refund.razorpayRefundId || null;
    refund.amount = Number(entity.amount) / 100;
    refund.status = event === "refund.failed" ? "failed" : (entity.status || (event === "refund.processed" ? "processed" : "pending"));
    refund.webhookEvent = event; refund.reconciledAt = new Date().toISOString();
    const totalProcessedRefund = store.refunds
      .filter((r) => r.paymentId === payment.id && ["processed", "refunded_manual"].includes(r.status))
      .reduce((sum, r) => sum + Number(r.amount || 0), 0);
    if (refund.status === "processed") {
      payment.status = totalProcessedRefund >= payment.amount ? "refunded" : "partially_refunded";
      for (const payout of store.payouts || []) {
        if (payout.paymentId === payment.id && payout.status === "pending_manual_payout") {
          payout.previousStatus = payout.status; payout.status = "blocked_refund_pending";
          payout.blockedAt = refund.reconciledAt; payout.blockedReason = "payment_refunded";
        }
      }
    } else if (refund.status === "failed" && payment.status !== "refunded" && payment.provider !== "manual_upi") {
      const poolRow = store.pools.get(payment.poolId);
      const poolCancelled = poolRow && ["cancelled", "unfilled", "released"].includes(poolRow.status);
      const hasOtherProcessed = totalProcessedRefund > 0;
      const fallback = poolCancelled ? "refund_pending"
        : (refund.previousPaymentStatus && refund.previousPaymentStatus !== "refund_pending"
          ? refund.previousPaymentStatus : (hasOtherProcessed ? "partially_refunded" : "paid"));
      payment.status = fallback;
    } else if (payment.status === "paid") payment.status = "refund_pending";
  }
  syncPaymentLifecycle(payment, "razorpay_webhook"); touchPaymentPool(store, payment);
  audit(store, null, "razorpay_webhook", payment.id, { event, status: payment.status });
  return payment;
}
export function createRefundRecord(store, actor, input, env = process.env) {
  ensureProductionStore(store);
  const payment = store.payments.find((p) => p.id === input?.paymentId);
  if (!payment) throw err("NO_PAYMENT", "Payment not found", 404);
  assertExpectedPoolVersion(store, input, payment.poolId);
  if (payment.provider === "manual_upi")
    throw err("USE_MANUAL_REFUND", "Manual UPI payments cannot be refunded via Razorpay. Refund manually and record the refund UTR via /api/refunds/mark-refunded.");
  if (!["paid", "partially_refunded", "refund_pending"].includes(payment.status))
    throw err("NOT_PAID", "Only a paid payment can be refunded");
  const amount = Number(input.amount || payment.amount);
  if (!(amount > 0) || amount > payment.amount) throw err("BAD_AMOUNT", "Refund amount must be within paid amount");
  const active = store.refunds.filter((r) => r.paymentId === payment.id &&
    ["refund_requested", "refund_pending", "pending", "processed", "refunded_manual"].includes(r.status));
  const duplicate = active.find((r) => r.amount === amount);
  if (duplicate) return duplicate; // admin retry / double-click is idempotent
  const already = active.reduce((sum, r) => sum + r.amount, 0);
  if (already + amount > payment.amount)
    throw err("REFUND_EXCEEDS_PAID", "Total refunds cannot exceed the paid amount");
  const configured = providerStatus(env).razorpay.configured;
  const refund = { id: id(store, "refund"), paymentId: payment.id, poolId: payment.poolId,
    vendorId: payment.vendorId, source: "razorpay", previousPaymentStatus: payment.status, amount,
    amountPaise: Math.round(amount * 100), currency: "INR",
    status: configured ? "refund_requested" : "provider_disabled",
    message: configured ? "Refund requested from Razorpay." :
      "Razorpay keys not configured — refund was NOT sent to Razorpay.",
    reason: String(input.reason || "").slice(0, 200), createdAt: new Date().toISOString(), createdBy: actor.id };
  store.refunds.push(refund); touchPaymentPool(store, payment);
  audit(store, actor, "refund_requested", refund.id, { paymentId: payment.id, amount, status: refund.status });
  return refund;
}
export function markManualRefundPaid(store, actor, input, now = new Date()) {
  ensureProductionStore(store);
  const refund = store.refunds.find((r) => r.id === input?.refundId) ||
    (input?.paymentId ? store.refunds.find((r) => r.paymentId === input.paymentId && ["refund_pending", "refunded_manual"].includes(r.status)) : null);
  if (!refund) throw err("NO_REFUND", "Refund record not found", 404);
  const payment = store.payments.find((p) => p.id === refund.paymentId);
  if (!payment) throw err("NO_PAYMENT", "Payment not found for refund", 404);
  assertExpectedPoolVersion(store, input, payment.poolId);
  if (payment.provider !== "manual_upi" && refund.source !== "manual_upi")
    throw err("NOT_MANUAL_UPI", "Only manual UPI refunds can be marked refunded with a manual UTR.");
  const utr = normalizeUtr(input?.utr || input?.reference);
  if (!/^[A-Z0-9]{8,24}$/.test(utr) || utr === "MANUAL")
    throw err("REFUND_UTR_REQUIRED",
      "Enter the real refund UTR/reference from your bank/UPI app (8-24 letters/numbers) before marking refunded.");
  if (input?.originalPayerConfirmed !== true)
    throw err("ORIGINAL_PAYER_REQUIRED",
      "Confirm the refund was sent back to the original payer before marking refunded.");
  if (refund.status === "refunded_manual") {
    if (utrMatches(refund, utr)) return refund; // idempotent repeat
    throw err("REFUND_ALREADY_PAID", "Refund already marked refunded with a different UTR. Ledger is append-only; do not edit it.", 409);
  }
  const utrUsed = store.refunds.some((x) => x.id !== refund.id && x.status === "refunded_manual" && utrMatches(x, utr)) ||
    store.payouts.some((x) => x.status === "paid_manual" && utrMatches(x, utr)) ||
    store.payments.some((x) => x.provider === "manual_upi" && utrMatches(x, utr) && x.status !== "manual_upi_rejected");
  if (utrUsed)
    throw err("DUPLICATE_REFUND_UTR", "This UTR is already used for another payment, payout, or refund.", 409);
  const at = now.toISOString();
  refund.status = "refunded_manual";
  refund.source = "manual_upi";
  refund.reference = utr;
  refund.utrLast4 = utr.slice(-4);
  refund.originalPayerConfirmed = true;
  refund.refundedAt = at;
  refund.refundedBy = actor?.id || null;
  if (input?.note) refund.note = String(input.note).slice(0, 200);
  const totalRefunded = store.refunds
    .filter((r) => r.paymentId === payment.id && ["refunded_manual", "processed"].includes(r.status))
    .reduce((sum, r) => sum + Number(r.amount || 0), 0);
  const refundFrom = derivePaymentState(payment);
  payment.status = totalRefunded >= payment.amount ? "refunded" : "partially_refunded";
  stampPaymentState(payment, payment.status === "refunded" ? "refunded" : "partially_refunded",
    { from: refundFrom, reason: "manual_refund_paid", now });
  payment.refundedAt = at;
  payment.refundUtrLast4 = utr.slice(-4);
  payment.seatStatus = "refunded_manual";
  payment.message = `Refunded manually to original payer (UTR ••••${utr.slice(-4)}).`;
  for (const payout of store.payouts || []) {
    if (payout.paymentId === payment.id && payout.status === "pending_manual_payout") {
      payout.previousStatus = payout.status;
      payout.status = "blocked_refund_pending";
      payout.blockedAt = at;
      payout.blockedReason = "payment_refunded";
    }
  }
  touchPaymentPool(store, payment);
  audit(store, actor, "manual_refund_paid", refund.id,
    { paymentId: payment.id, amount: refund.amount, utrLast4: utr.slice(-4) });
  return refund;
}
export async function createRefundAsync(store, actor, input, env = process.env, fetchImpl = globalThis.fetch) {
  ensureProductionStore(store);
  const refund = createRefundRecord(store, actor, input, env);
  if (refund.razorpayRefundId || ["pending", "processed"].includes(refund.status)) return refund;
  if (!providerStatus(env).razorpay.configured) return refund;
  const payment = store.payments.find((p) => p.id === refund.paymentId);
  if (!payment?.razorpayPaymentId) {
    refund.status = "provider_error";
    refund.message = "No Razorpay payment id on this payment — refund was NOT sent.";
    store.metrics.refundsFailed++;
    audit(store, actor, "razorpay_refund_api", refund.id, { status: refund.status });
    return refund;
  }
  const result = await createRazorpayRefund({ razorpayPaymentId: payment.razorpayPaymentId,
    amountPaise: refund.amountPaise, receipt: `muhurat_${refund.id}`.slice(0, 40),
    notes: { paymentId: payment.id, refundId: refund.id, poolId: payment.poolId, vendorId: payment.vendorId },
    env, fetchImpl });
  const entity = result.refund || {};
  const valid = result.ok && /^rfnd_/.test(String(entity.id || "")) &&
    entity.payment_id === payment.razorpayPaymentId &&
    Number(entity.amount) === refund.amountPaise &&
    String(entity.currency || "INR").toUpperCase() === "INR" &&
    ["pending", "processed"].includes(entity.status);
  if (valid) {
    refund.razorpayRefundId = entity.id;
    refund.status = entity.status;
    refund.message = entity.status === "processed" ? "Razorpay refund processed." :
      "Razorpay refund accepted and pending; webhook will reconcile it.";
    refund.providerCreatedAt = entity.created_at || null;
  const totalRefundedAsync = store.refunds
      .filter((r) => r.paymentId === payment.id && ["processed", "refunded_manual"].includes(r.status))
      .reduce((sum, r) => sum + Number(r.amount || 0), 0);
    payment.status = entity.status === "processed" ?
      (totalRefundedAsync >= payment.amount ? "refunded" : "partially_refunded") : "refund_pending";
    for (const payout of store.payouts || []) {
      if (payout.paymentId === payment.id && payout.status === "pending_manual_payout") {
        payout.previousStatus = payout.status; payout.status = "blocked_refund_pending";
        payout.blockedAt = new Date().toISOString(); payout.blockedReason = "refund_initiated";
      }
    }
    store.metrics.refundsCreated++;
  } else {
    refund.status = "provider_error";
    refund.message = "Razorpay refund could not be validated. No refund is claimed.";
    refund.providerError = result.error || "invalid_refund_response";
    store.metrics.refundsFailed++;
  }
  audit(store, actor, "razorpay_refund_api", refund.id, { status: refund.status, amount: refund.amount });
  return refund;
}
export function markPayoutPaid(store, actor, input) {
  ensureProductionStore(store);
  const payout = store.payouts.find((p) => p.id === input?.payoutId);
  if (!payout) throw err("NO_PAYOUT", "Payout not found", 404);
  assertExpectedPoolVersion(store, input, payout.poolId);
  if (["blocked_refund_pending", "cancelled_artist_withdrew"].includes(payout.status))
    throw err("PAYOUT_BLOCKED_REFUND", `Payout is blocked (${payout.status}) and cannot be paid.`, 409);
  const linkedPayment = payout.paymentId ? store.payments.find((p) => p.id === payout.paymentId) : null;
  if (linkedPayment?.recipientType === "artist_direct")
    throw err("ARTIST_DIRECT_NO_PAYOUT",
      "This payment was paid directly to the artist; Muhurat holds no money and must not create a platform payout.", 409);
  if (linkedPayment && ["refund_pending", "refunded", "partially_refunded"].includes(linkedPayment.status))
    throw err("PAYOUT_BLOCKED_REFUND", `Payment is ${linkedPayment.status}; payout blocked to prevent paying artist and refunding salon.`, 409);
  const linkedPool = payout.poolId ? store.pools.get(payout.poolId) : null;
  if (linkedPool && ["cancelled", "unfilled", "released"].includes(linkedPool.status))
    throw err("PAYOUT_BLOCKED_REFUND", `Pool is ${linkedPool.status}; payout blocked.`, 409);
  // Admin trust SOP: payout is paid only with the real bank/UPI UTR from
  // the admin's own statement — never on trust, never a placeholder.
  const utr = normalizeUtr(input?.utr || input?.reference);
  if (!/^[A-Z0-9]{8,24}$/.test(utr) || utr === "MANUAL")
    throw err("PAYOUT_UTR_REQUIRED",
      "Enter the real payout UTR/reference from your bank/UPI app (8-24 letters/numbers) before marking paid.");
  if (payout.status === "paid_manual") {
    if (utrMatches(payout, utr)) return payout; // idempotent repeat
    throw err("PAYOUT_ALREADY_PAID", "Payout already paid with a different UTR. Ledger is append-only; do not edit it.", 409);
  }
  if (store.payouts.some((x) => x.id !== payout.id && x.status === "paid_manual" && utrMatches(x, utr)) ||
      (store.refunds || []).some((x) => x.status === "refunded_manual" && utrMatches(x, utr)) ||
      (store.payments || []).some((x) => x.provider === "manual_upi" && x.status !== "manual_upi_rejected" && utrMatches(x, utr)))
    throw err("DUPLICATE_PAYOUT_UTR", "This payout UTR is already used for another payment, payout or refund.", 409);
  payout.status = "paid_manual"; payout.paidAt = new Date().toISOString();
  payout.reference = utr; payout.paidBy = actor?.id || null;
  touchPaymentPool(store, { poolId: payout.poolId });
  audit(store, actor, "payout_paid_manual", payout.id, { amount: payout.amount, utrLast4: utr.slice(-4) });
  return payout;
}

// ---- Manual UPI proof + admin verification (free pilot, NOT a gateway) ----
// Salon pays the exact share in their own UPI app to the owner UPI ID,
// submits the UTR/proof, and an admin verifies it in the receiving
// UPI/bank app. Nothing is auto-confirmed and no gateway/refund API is
// involved; a verified record is labelled manual everywhere.
const normalizeUtr = (v) => String(v || "").replace(/[\s-]/g, "").toUpperCase();
// Entity V3 rows store UTR hash + last-4 only; duplicate checks must match
// both plain (snapshot) and hashed (migrated) records.
const utrMatches = (record, utr) => !!utr && (normalizeUtr(record?.utr || record?.reference) === utr ||
  (!!record?.utrHash && record.utrHash === sha(utr)));
export function submitManualUpiProof(store, actor, input, env = process.env, now = new Date()) {
  ensureProductionStore(store);
  const cfg = manualUpiConfig(env);
  if (!cfg.configured) throw err("MANUAL_UPI_DISABLED",
    "Manual UPI is OFF (FEATURE_MANUAL_UPI). No payment was taken.", 503);
  const pool = store.pools.get(input?.poolId);
  assertExpectedPoolVersion(store, input, input?.poolId);
  if (!pool?.assignment) throw err("NO_ASSIGNMENT", "No assignment for this pool");
  if (pool.status !== "confirmed") throw err("NOT_CONFIRMED", "Payment opens only after assignment is CONFIRMED");
  const share = pool.assignment.split.find((x) => x.vendorId === input.vendorId);
  if (!share) throw err("NOT_IN_POOL", "Only a salon in this pool can pay its share");
  // Exact paise is required from the caller: never default it from the
  // frozen share, or a stale/wrong client amount would silently pass.
  if (!Number.isInteger(input.amountPaise))
    throw err("AMOUNT_PAISE_REQUIRED",
      "amountPaise is required and must be the exact share in whole paise.");
  const amount = share.feeShare;
  if (input.amountPaise !== share.feeShare * 100 ||
      (input.amount != null && Number(input.amount) !== share.feeShare))
    throw err("AMOUNT_MISMATCH", `Pay the exact share ${share.feeShare} (${share.feeShare * 100} paise). Amount entered does not match.`);
  const utr = normalizeUtr(input.utr || input.reference);
  if (!/^[A-Z0-9]{8,24}$/.test(utr))
    throw err("BAD_UTR", "Enter the UPI UTR/reference number from your payment app (8-24 letters/numbers).");
  const paymentReference = manualUpiReference(pool.id, input.vendorId);
  if (input.paymentReference && String(input.paymentReference).trim().toUpperCase() !== paymentReference)
    throw err("BAD_PAYMENT_REFERENCE", `Use payment reference ${paymentReference} so admin can match your exact share.`);
  const proofLink = String(input.proofLink || "").trim();
  if (proofLink && !/^https:\/\//i.test(proofLink))
    throw err("BAD_PROOF_LINK", "Proof link must start with https://");
  // Resolve the payee server-side. Explicit env: booked artist only.
  const artistRef = pool.assignment.artist || {};
  const artistVendor = (artistRef.vendorId && store.vendors.get(artistRef.vendorId)) ||
    [...store.vendors.values()].find((v) => v.type === "artist" && v.ownerUserId === artistRef.id) || null;
  let payeeUpiId = cfg.upiId, payeeName = cfg.payeeName;
  if (cfg.recipientType === "artist_direct") {
    if (!artistVendor || artistVendor.demo || !UPI_ID_RE.test(String(artistVendor.payoutUpiId || "")) ||
        !artistVendor.payoutUpiConsentAt)
      throw err("ARTIST_PAYOUT_UPI_MISSING",
        "The booked artist has not set a consented payout UPI id yet. Do not pay Muhurat or anyone else for this share.", 409);
    payeeUpiId = artistVendor.payoutUpiId;
    payeeName = artistVendor.payoutPayeeName || artistVendor.shopName;
    if (input.payeeUpiId && String(input.payeeUpiId).trim() !== payeeUpiId)
      throw err("PAYEE_MISMATCH", "Pay only the booked artist's UPI id shown for this pool", 422);
  }
  const idempotencyKey = String(input.idempotencyKey || "").trim().slice(0, 160) || null;
  const idempotencyFingerprint = idempotencyKey ? sha(JSON.stringify({
    poolId: pool.id, vendorId: input.vendorId, amount, amountPaise: input.amountPaise, utr, payeeUpiId })) : null;
  if (idempotencyKey) {
    const prior = store.payments.find((x) => x.provider === "manual_upi" &&
      x.idempotencyKeyHash === sha(idempotencyKey));
    if (prior) {
      if (prior.idempotencyFingerprint !== idempotencyFingerprint)
        throw err("IDEMPOTENCY_CONFLICT", "Same idempotency key was used for a different manual payment", 409);
      return prior;
    }
  }
  const otherPaid = store.payments.find((x) => x.poolId === pool.id && x.vendorId === input.vendorId &&
    x.provider !== "manual_upi" && ["paid", "refund_pending", "partially_refunded", "refunded"].includes(x.status));
  if (otherPaid) throw err("ALREADY_PAID",
    `This share already has a ${otherPaid.status} ${otherPaid.provider} payment. Do not pay twice.`, 409);
  const duplicate = store.payments.find((x) => x.provider === "manual_upi" &&
    utrMatches(x, utr) && x.status !== "manual_upi_rejected");
  if (duplicate) throw err("DUPLICATE_UTR",
    "This UTR is already submitted. Do not pay again; admin will verify the first submission.", 409);
  let payment = store.payments.find((x) => x.poolId === pool.id && x.vendorId === input.vendorId &&
    x.provider === "manual_upi" && ["manual_upi_rejected", "manual_upi_pending_verification"].includes(x.status));
  if (payment?.status === "manual_upi_pending_verification")
    throw err("PROOF_PENDING", "Your UPI proof is already pending admin verification. Do not pay again.", 409);
  if (!payment) {
    payment = { id: id(store, "pay"), poolId: pool.id, vendorId: input.vendorId, vendor: share.vendor,
      amount: share.feeShare, amountPaise: share.feeShare * 100, currency: "INR",
      provider: "manual_upi", createdAt: now.toISOString(), createdBy: actor?.id || null };
    store.payments.push(payment);
  }
  const paymentFrom = derivePaymentState(payment);
  const cutoffAt = poolCutoffAt(pool);
  const eventAt = new Date(pool.date + "T00:00:00+05:30");
  const verificationDeadlineAt = (now < cutoffAt ? cutoffAt : eventAt).toISOString();
  Object.assign(payment, { status: "manual_upi_pending_verification", utr,
    utrLast4: utr.slice(-4),
    recipientType: cfg.recipientType, platformHeld: cfg.platformHeld === true,
    artistVendorId: artistVendor?.id || artistRef.vendorId || null,
    artistId: artistRef.id || artistVendor?.ownerUserId || null,
    expectedAmount: share.feeShare, expectedAmountPaise: share.feeShare * 100,
    idempotencyKeyHash: idempotencyKey ? sha(idempotencyKey) : payment.idempotencyKeyHash || null,
    idempotencyFingerprint: idempotencyFingerprint || payment.idempotencyFingerprint || null,
    artistConfirmedAt: null, artistConfirmedBy: null,
    paymentReference, exactAmount: share.feeShare,
    seatStatus: "reserved_pending_admin_verification",
    verificationDeadlineAt,
    proofLink: proofLink || null, payerNote: String(input.note || "").slice(0, 160),
    payeeUpiId, payeeName, submittedAt: now.toISOString(),
    submittedBy: actor?.id || null, reviewedAt: null, reviewedBy: null, reviewNote: null,
    message: cfg.recipientType === "artist_direct"
      ? `Submitted — paid directly to the booked artist (Muhurat holds no money). Seat reserved pending artist receipt confirmation. Exact amount ₹${share.feeShare}; reference ${paymentReference}.`
      : `Submitted — seat reserved pending admin verification. Exact amount ₹${share.feeShare}; reference ${paymentReference}. Seat is held until admin decision or ${verificationDeadlineAt}; after that it is released and any payment becomes refund-pending. Manual verification, not a payment gateway.` });
  stampPaymentState(payment, "proof_pending_verification", { from: paymentFrom, reason: "manual_upi_proof_submitted", now });
  touchPool(pool);
  store.metrics.manualUpiSubmitted++;
  audit(store, actor, "manual_upi_proof_submitted", payment.id,
    { poolId: pool.id, vendorId: input.vendorId, amount: payment.amount, utrLast4: utr.slice(-4) });
  return payment;
}
// Artist-direct receipt confirmation: only the booked artist owner can
// confirm, and only the exact amount + UTR already submitted by the
// salon. Confirmation creates NO platform payout (money never held).
export function confirmManualUpiReceipt(store, actor, input, now = new Date()) {
  ensureProductionStore(store);
  const payment = store.payments.find((x) => x.id === input?.paymentId && x.provider === "manual_upi");
  if (!payment) throw err("NO_PAYMENT", "Manual UPI payment not found", 404);
  assertExpectedPoolVersion(store, input, payment.poolId);
  if (payment.recipientType !== "artist_direct")
    throw err("NOT_ARTIST_DIRECT", "Only artist-direct payments are confirmed by the artist", 409);
  const artistVendor = payment.artistVendorId ? store.vendors.get(payment.artistVendorId) : null;
  const ownerId = artistVendor?.ownerUserId || payment.artistId;
  if (!actor || actor.id !== ownerId)
    throw err("FORBIDDEN", "Only the booked artist can confirm receipt of this payment", 403);
  const utr = normalizeUtr(input?.utr || input?.reference);
  if (!utrMatches(payment, utr))
    throw err("UTR_MISMATCH", "UTR does not match the salon's submitted payment", 422);
  if (!Number.isInteger(input?.amountPaise))
    throw err("AMOUNT_PAISE_REQUIRED",
      "amountPaise is required and must exactly match the frozen share in whole paise.");
  const amountPaise = input.amountPaise;
  if (amountPaise !== payment.amountPaise ||
      amountPaise !== (payment.expectedAmountPaise ?? payment.amount * 100) ||
      (input.amount != null && Math.round(Number(input.amount) * 100) !== amountPaise))
    throw err("AMOUNT_MISMATCH", "Confirmed amount must exactly match the frozen share in paise", 422);
  if (payment.status === "paid_manual_upi" && payment.artistConfirmedAt) return payment;
  if (payment.status !== "manual_upi_pending_verification")
    throw err("NOT_PENDING", `This proof is already ${payment.status}.`, 409);
  const pool = store.pools.get(payment.poolId);
  if (!pool?.assignment || pool.status !== "confirmed")
    throw err("POOL_NOT_CONFIRMED", "Pool is not confirmed; receipt cannot be confirmed here", 409);
  const deadlineAt = payment.verificationDeadlineAt ? new Date(payment.verificationDeadlineAt) : null;
  if (!deadlineAt || Number.isNaN(deadlineAt.getTime()) || now >= deadlineAt)
    throw err("VERIFICATION_DEADLINE_PASSED",
      "Verification deadline has passed; admin must reconcile this payment instead", 409);
  const from = derivePaymentState(payment);
  payment.status = "paid_manual_upi";
  payment.paidAt = now.toISOString();
  payment.seatStatus = "verified";
  payment.paidVia = "manual_upi_artist_direct_confirmed";
  payment.artistConfirmedAt = now.toISOString();
  payment.artistConfirmedBy = actor.id;
  payment.reviewedAt = now.toISOString();
  payment.reviewedBy = actor.id;
  payment.message = "Booked artist confirmed receipt of this direct UPI payment. Muhurat held no money and created no payout.";
  stampPaymentState(payment, "verified_paid", { from, reason: "artist_confirmed_direct_receipt", now });
  touchPool(pool);
  store.metrics.manualUpiVerified++;
  audit(store, actor, "manual_upi_artist_receipt_confirmed", payment.id,
    { poolId: payment.poolId, vendorId: payment.vendorId, amount: payment.amount,
      utrLast4: payment.utrLast4 || utr.slice(-4), recipientType: "artist_direct" });
  return payment;
}
export function reviewManualUpiProof(store, actor, input, now = new Date()) {
  ensureProductionStore(store);
  const payment = store.payments.find((x) => x.id === input?.paymentId && x.provider === "manual_upi");
  if (!payment) throw err("NO_PAYMENT", "Manual UPI payment not found", 404);
  assertExpectedPoolVersion(store, input, payment.poolId);
  if (payment.status !== "manual_upi_pending_verification")
    throw err("NOT_PENDING", `This proof is already ${payment.status}.`, 409);
  const approve = input?.approve === true || input?.decision === "verify";
  const reject = input?.approve === false || input?.decision === "reject";
  if (approve === reject) throw err("BAD_DECISION", "Decision must be exactly one of verify or reject");
  const pool = store.pools.get(payment.poolId);
  // Step 2 (ChatGPT strict review P1): the verification deadline is enforced
  // here, not only by the scheduler. If the job has not run yet, a late
  // review must not approve an expired proof or keep the seat reserved:
  // expire exactly like runScheduledJobs (pool unfilled, payments
  // refund-pending, payouts blocked), then refuse the review.
  const deadlineAt = payment.verificationDeadlineAt ? new Date(payment.verificationDeadlineAt) : null;
  // Fail closed: a missing/corrupt deadline must never approve (legacy or
  // tampered rows). Reject stays available so admin can clear a bad proof.
  if (approve && (!deadlineAt || Number.isNaN(deadlineAt.getTime())))
    throw err("VERIFICATION_DEADLINE_MISSING",
      "This proof has no valid verification deadline; it cannot be approved. Reject it and ask the salon to resubmit.", 409);
  if (deadlineAt && !Number.isNaN(deadlineAt.getTime()) && now >= deadlineAt) {
    // Expire every overdue pending proof for this pool, not only the one
    // under review, so unfilledDetails/refunds match the scheduler.
    const expired = (store.payments || []).filter((x) => x.poolId === payment.poolId &&
      x.provider === "manual_upi" && x.status === "manual_upi_pending_verification" &&
      x.verificationDeadlineAt && now >= new Date(x.verificationDeadlineAt));
    for (const x of expired) { x.verificationExpiredAt = now.toISOString(); x.seatStatus = "released_refund_pending"; }
    if (pool?.status === "confirmed") {
      const affectedVerifiedPaymentIds = (store.payments || [])
        .filter((x) => x.poolId === pool.id && ["paid_manual_upi", "paid", "captured"].includes(x.status))
        .map((x) => x.id);
      markPoolUnfilled(store, pool, "manual_upi_verification_cutoff", now);
      pool.unfilledDetails = { expiredUnverifiedPaymentIds: expired.map((x) => x.id), affectedVerifiedPaymentIds };
      if (affectedVerifiedPaymentIds.length)
        addPoolNotice(store, pool, "verified_payments_priority_refund",
          `${affectedVerifiedPaymentIds.length} already-verified salon payment(s) require priority manual refund to the original payer; payouts are blocked.`, now);
      touchPool(pool);
    } else if (!pool || ["cancelled", "unfilled", "released"].includes(pool.status)) {
      // Pool already gone/terminal: close EVERY pending proof for the pool
      // (not only the reviewed one) and refund-pend verified co-payments,
      // creating the refund records markManualRefundPaid needs to complete
      // the lifecycle. Without a refund record the payment was a dead end:
      // refund_pending forever, mark-refunded answered NO_REFUND. A missing
      // pool row still works: the helper only needs the pool id.
      markPaymentsRefundPending(store, pool || { id: payment.poolId },
        "manual_upi_verification_cutoff", now);
    } else {
      // Pool exists but is not confirmed (e.g. backup artist pending):
      // close only the overdue proofs, with refund records, and leave
      // verified co-payments untouched until the pool outcome is known.
      for (const x of expired) {
        x.previousStatus = x.status;
        x.status = "refund_pending";
        x.seatStatus = "released_refund_pending";
        x.verificationState = "unverified_check_statement_before_refund";
        x.refundPendingAt = now.toISOString();
        x.refundReason = "manual_upi_verification_cutoff";
        x.message = "Verification deadline passed while the pool was not confirmed. Admin must confirm on the bank/UPI statement whether funds arrived before refunding.";
        // Partial refunds already processed reduce the pending amount
        // (see markPaymentsRefundPending); never re-pend the full amount.
        const alreadyRefunded = (store.refunds || [])
          .filter((r) => r.paymentId === x.id &&
            ["refunded_manual", "processed"].includes(r.status))
          .reduce((s, r) => s + (Number(r.amount) || 0), 0);
        const remaining = Math.max(0, (Number(x.amount) || 0) - alreadyRefunded);
        const remainingPaise = x.amount > 0 && x.amountPaise != null
          ? Math.round(x.amountPaise * remaining / x.amount) : remaining * 100;
        if (remaining <= 0) { x.status = "refunded"; continue; }
        // Match deterministic id first: a stale record may carry this
        // payment's id with a mismatched paymentId; reconcile it instead
        // of pushing a duplicate id (see markPaymentsRefundPending).
        const existingRefund = store.refunds.find((r) => r.id === `refund-${x.id}` &&
          !["refunded_manual", "processed"].includes(r.status)) ||
          store.refunds.find((r) => r.paymentId === x.id &&
            !["refunded_manual", "processed"].includes(r.status) &&
            r.status === "refund_pending");
        if (existingRefund) {
          // Reconcile stale amount/references to this payment (see
          // markPaymentsRefundPending); completed refunds untouched.
          if (existingRefund.status !== "refund_pending")
            existingRefund.reactivatedAt = now.toISOString();
          existingRefund.status = "refund_pending";
          existingRefund.paymentId = x.id;
          existingRefund.poolId = x.poolId;
          existingRefund.vendorId = x.vendorId;
          existingRefund.source = "manual_upi";
          existingRefund.amount = remaining;
          existingRefund.amountPaise = remainingPaise;
          existingRefund.reason = "manual_upi_verification_cutoff";
          existingRefund.verificationState = x.verificationState;
        } else if (!existingRefund) {
          // Deterministic id may be held by a completed record: suffix it.
          let refundId = `refund-${x.id}`;
          for (let n = 2; store.refunds.some((r) => r.id === refundId); n++)
            refundId = `refund-${x.id}-${n}`;
          store.refunds.push({ id: refundId, paymentId: x.id,
            poolId: x.poolId, vendorId: x.vendorId, source: "manual_upi",
            verificationState: x.verificationState, amount: remaining,
            amountPaise: remainingPaise,
            status: "refund_pending", reason: "manual_upi_verification_cutoff",
            createdAt: now.toISOString() });
        }
      }
    }
    for (const x of expired) syncPaymentLifecycle(x, "manual_upi_verification_expired", now);
    audit(store, actor, "manual_upi_verification_expired", payment.id,
      { poolId: payment.poolId, vendorId: payment.vendorId, deadlineAt: deadlineAt.toISOString() });
    throw err("VERIFICATION_DEADLINE_PASSED",
      "Verification deadline has passed. This proof can no longer be approved; the seat is released and any payment is refund-pending after statement check.", 409);
  }
  if (approve && payment.recipientType === "artist_direct" && !payment.artistConfirmedAt)
    throw err("ARTIST_RECEIPT_REQUIRED",
      "Artist-direct payment can only be verified by the booked artist confirming receipt; admin cannot verify money Muhurat never held.", 409);
  if (approve) {
    // Never approve into a cancelled/unfilled/missing pool, and never for a
    // share that no longer exists or no longer matches the submitted amount.
    if (!pool?.assignment || pool.status !== "confirmed")
      throw err("POOL_NOT_CONFIRMED",
        `Pool is ${pool?.status || "missing"}; a manual UPI proof can only be verified for a confirmed pool.`, 409);
    const share = pool.assignment.split?.find((x) => x.vendorId === payment.vendorId);
    if (!share || share.feeShare !== payment.amount)
      throw err("SHARE_MISMATCH",
        "Pool share for this salon no longer matches the submitted amount; do not approve.", 409);
  }
  const reviewFrom = derivePaymentState(payment);
  payment.reviewedAt = now.toISOString(); payment.reviewedBy = actor.id;
  payment.reviewNote = String(input.note || "").slice(0, 200);
  if (approve) {
    payment.status = "paid_manual_upi"; payment.paidAt = now.toISOString();
    payment.seatStatus = "verified";
    payment.paidVia = "manual_upi_admin_verified";
    payment.message = "Admin verified this UPI payment manually. Not a gateway transaction.";
    stampPaymentState(payment, "verified_paid", { from: reviewFrom, reason: "admin_verified_manual_upi", now });
    store.metrics.manualUpiVerified++;
    if (payment.recipientType !== "artist_direct" &&
        !store.payouts.some((x) => x.paymentId === payment.id))
      store.payouts.push({ id: id(store, "payout"), paymentId: payment.id, poolId: payment.poolId,
        artistId: pool?.assignment?.artist?.id || null, artistName: pool?.assignment?.artist?.name || null,
        amount: payment.amount, status: "pending_manual_payout", createdAt: payment.paidAt });
  } else {
    payment.status = "manual_upi_rejected"; payment.paidAt = null;
    payment.seatStatus = "verification_rejected_resubmit_before_cutoff";
    payment.message = "Admin could not verify this UPI proof. Check UTR/amount and resubmit; do not pay again unless admin asks.";
    stampPaymentState(payment, "proof_rejected", { from: reviewFrom, reason: "admin_rejected_proof", now });
    store.metrics.manualUpiRejected++;
  }
  if (pool) touchPool(pool);
  audit(store, actor, approve ? "manual_upi_verified" : "manual_upi_rejected", payment.id,
    { amount: payment.amount, utrLast4: payment.utrLast4 || normalizeUtr(payment.utr).slice(-4) });
  return payment;
}

// ---- WhatsApp opt-in manual queue (never auto-spam / scraping) ----
export function setWhatsappOptIn(store, actor, optIn) {
  ensureOpsStore(store);
  actor.whatsappOptIn = !!optIn;
  actor.whatsappOptInAt = optIn ? new Date().toISOString() : null;
  const at = new Date().toISOString();
  store.communicationConsents[`${actor.id}|whatsapp`] = { userId: actor.id,
    channel: "whatsapp", consent: !!optIn, version: "communications-consent-v1",
    source: "whatsapp_opt_in_toggle", updatedAt: at };
  if (optIn) {
    for (const s of store.communicationSuppressions)
      if (s.userId === actor.id && s.channel === "whatsapp" && !s.clearedAt) s.clearedAt = at;
  } else {
    if (!store.communicationSuppressions.some((s) => s.userId === actor.id &&
        s.channel === "whatsapp" && !s.clearedAt))
      store.communicationSuppressions.push({ id: `suppress-${++store.opsSeq}`,
        userId: actor.id, channel: "whatsapp", reason: "opt_out", at, clearedAt: null });
    for (const n of store.notifications || [])
      if (n.userId === actor.id &&
          String(n.channel || "whatsapp").trim().toLowerCase() === "whatsapp" &&
          ["queued_manual_send", "retry_queued_manual_send"].includes(n.status)) {
        n.status = "cancelled_opt_out"; n.nextRetryAt = null; }
  }
  audit(store, actor, optIn ? "whatsapp_opt_in" : "whatsapp_opt_out", actor.id);
  return { whatsappOptIn: actor.whatsappOptIn };
}
export function enqueueWhatsapp(store, { user, template, message, target = null, env = process.env }) {
  ensureProductionStore(store);
  // PR14: flag + consent + no STOP. Legacy manual queue keeps opt-in field.
  if (!user?.phone || !canCommunicate(store, user, "whatsapp", env).allowed) return null;
  const text = String(message || "").slice(0, 500);
  const item = { id: id(store, "wa"), channel: "whatsapp", userId: user.id, role: user.role, phoneMasked: "••••••" + user.phone.slice(-4),
    template, message: text, target, status: "queued_manual_send",
    attempts: 0, maxAttempts: 3, lastAttemptAt: null, nextRetryAt: null, failureReason: null,
    waLink: `https://wa.me/91${user.phone}?text=${encodeURIComponent(text)}`,
    createdAt: new Date().toISOString(), sentAt: null };
  store.notifications.push(item);
  return item;
}
const notificationOf = (store, notificationId) => {
  ensureProductionStore(store);
  const item = store.notifications.find((n) => n.id === notificationId);
  if (!item) throw err("NO_NOTIFICATION", "Notification not found", 404);
  item.attempts ??= 0; item.maxAttempts ??= 3; item.lastAttemptAt ??= null;
  item.nextRetryAt ??= null; item.failureReason ??= null;
  return item;
};
function assertNotificationStillAllowed(store, item) {
  const user = store.users?.get(item.userId);
  if (item.status === "cancelled_opt_out" || (user && !canCommunicate(store, user, "whatsapp",
      // Manual admin send is the legacy queue action; suppression/opt-out
      // must block it even though the channel flag gates new queueing.
      {}).allowed && store.communicationSuppressions.some((s) => s.userId === user.id &&
        s.channel === "whatsapp" && !s.clearedAt))) {
    item.status = "cancelled_opt_out"; item.nextRetryAt = null;
    throw err("OPTED_OUT", "This user opted out / sent STOP; do not message them.", 409);
  }
}
export function markNotificationSent(store, actor, notificationId, now = new Date()) {
  const item = notificationOf(store, notificationId);
  assertNotificationStillAllowed(store, item);
  if (item.status === "sent_manual") return item; // idempotent admin double-click
  item.attempts += 1; item.lastAttemptAt = now.toISOString();
  item.status = "sent_manual"; item.sentAt = now.toISOString(); item.sentBy = actor.id;
  item.nextRetryAt = null; item.failureReason = null;
  audit(store, actor, "whatsapp_sent_manual", item.id, { template: item.template, attempts: item.attempts });
  return item;
}
// Manual-send failure/retry tracking. This never auto-sends: it only moves
// the opt-in item back into the admin queue with a backoff hint, and stops
// after maxAttempts so a bad number is not retried forever.
export function markNotificationFailed(store, actor, notificationId, reason = "", now = new Date()) {
  const item = notificationOf(store, notificationId);
  if (item.status === "sent_manual") throw err("ALREADY_SENT", "Notification already marked sent", 409);
  item.attempts += 1; item.lastAttemptAt = now.toISOString();
  item.failureReason = String(reason || "Manual WhatsApp send failed").slice(0, 160);
  const backoffMins = [15, 60, 240][Math.min(item.attempts - 1, 2)];
  if (item.attempts >= item.maxAttempts) {
    item.status = "failed_manual"; item.nextRetryAt = null;
  } else {
    item.status = "retry_queued_manual_send";
    item.nextRetryAt = new Date(now.getTime() + backoffMins * 60e3).toISOString();
  }
  store.metrics.notificationsFailed++;
  audit(store, actor, "whatsapp_send_failed_manual", item.id,
    { template: item.template, attempts: item.attempts, status: item.status });
  return item;
}
export function retryNotification(store, actor, notificationId, now = new Date()) {
  const item = notificationOf(store, notificationId);
  assertNotificationStillAllowed(store, item);
  if (item.status === "sent_manual") throw err("ALREADY_SENT", "Notification already marked sent", 409);
  if (item.attempts >= item.maxAttempts)
    throw err("RETRY_EXHAUSTED", "WhatsApp retry limit reached. Check the number/opt-in before creating a new message.", 409);
  item.status = "retry_queued_manual_send"; item.nextRetryAt = now.toISOString();
  store.metrics.notificationsRetried++;
  audit(store, actor, "whatsapp_retry_queued_manual", item.id,
    { template: item.template, attempts: item.attempts, maxAttempts: item.maxAttempts });
  return item;
}
export function notificationQueueSummary(store) {
  ensureProductionStore(store);
  const by = (status) => store.notifications.filter((n) => n.status === status).length;
  return { total: store.notifications.length, queued: by("queued_manual_send"),
    retryQueued: by("retry_queued_manual_send"), failed: by("failed_manual"), sent: by("sent_manual"),
    autoSend: false, label: "Manual opt-in queue only — nothing auto-sends" };
}

// ---- Travel matching (Hyderabad areas, haversine, no maps claim) ----
export { AREA_COORDS };
export function coordsOf(area, lat, lng) { const c=coordsFor(area,lat,lng); return c.lat===null?null:[c.lat,c.lng]; }
export const coordSourceOf=(area,lat,lng)=>coordsFor(area,lat,lng).source;
// Automatic travel for booking add / artist accept: OSRM road route between
// salon coordinates; if OSRM is unavailable, a PROVISIONAL conservative
// fallback (Step 3) — never the old straight-line 25 km/h underestimate.
// The person never enters/guesses travel minutes.
export async function automaticRouteTravelLegs(store, bookings, env=process.env, fetchImpl=globalThis.fetch) {
  ensureProductionStore(store);
  const stops=[...bookings].sort((a,b)=>String(a.startTime||a.slot).localeCompare(String(b.startTime||b.slot)));
  const legs=[];
  for(let i=0;i<stops.length-1;i++){
    const av=store.vendors.get(stops[i].vendorId), bv=store.vendors.get(stops[i+1].vendorId);
    const ca=coordsFor(stops[i].coordArea||av?.area||stops[i].area, stops[i].lat??av?.lat, stops[i].lng??av?.lng);
    const cb=coordsFor(stops[i+1].coordArea||bv?.area||stops[i+1].area, stops[i+1].lat??bv?.lat, stops[i+1].lng??bv?.lng);
    if(ca.lat===null||cb.lat===null){ legs.push({fromVendorId:stops[i].vendorId||null,toVendorId:stops[i+1].vendorId||null,distanceKm:null,travelMins:null,source:"unknown-location",needsManualVerification:true,provisional:true,travelConfidence:"unknown-location"}); continue; }
    const route=await osrmRoute({from:[ca.lat,ca.lng],to:[cb.lat,cb.lng],env,fetchImpl});
    if(route){ store.metrics.osrmHits++; legs.push({fromVendorId:stops[i].vendorId||null,toVendorId:stops[i+1].vendorId||null,...route,provisional:false,travelConfidence:"road-route-no-traffic"}); }
    else { store.metrics.osrmFallbacks++;
      const km=distanceKm([ca.lat,ca.lng],[cb.lat,cb.lng]);
      const areaFallback=ca.source!=="salon-coordinates"||cb.source!=="salon-coordinates";
      legs.push({fromVendorId:stops[i].vendorId||null,toVendorId:stops[i+1].vendorId||null,
        ...provisionalTravelEstimate(km,{areaFallback}),
        source:areaFallback?"area-coordinates-fallback":"coordinates-estimate-no-live-traffic"}); }
  }
  return legs;
}
export function distanceKm(a, b) {
  if (!a || !b) return null;
  const rad = (d) => d * Math.PI / 180;
  const dLat = rad(b[0] - a[0]), dLng = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return Math.round(6371 * 2 * Math.asin(Math.sqrt(h)) * 10) / 10;
}

const slotMins = (slot) => Number(String(slot).slice(0, 2)) * 60 + Number(String(slot).slice(3, 5) || 0);
const fmtMins = (mins) => mins === null || !Number.isFinite(mins) ? null :
  `${String(Math.floor(((mins % 1440) + 1440) % 1440 / 60)).padStart(2, "0")}:${String(((mins % 60) + 60) % 60).padStart(2, "0")}`;
// Plain-language travel maths so salon/artist/admin see WHY a leg fits.
export function travelLegClarity({ fromSlot, toSlot, workMins, travelMins, bufferMins, slotGap, slackMins, km, speedKmh = 20, provisional = false }) {
  const risk = slackMins === null ? "unknown" : slackMins < 0 ? "does_not_fit" : slackMins < 30 ? "tight" : "comfortable";
  return {
    risk,
    workEndsAt: fmtMins(slotMins(fromSlot) + workMins),
    latestLeaveAt: travelMins === null ? null : fmtMins(slotMins(toSlot) - travelMins - bufferMins),
    formula: travelMins === null
      ? `${slotGap} min gap − ${workMins} min makeup work − travel unknown − ${bufferMins} min buffer`
      : `${slotGap} min gap − ${workMins} min makeup work − ${travelMins} min travel estimate − ${bufferMins} min buffer = ${slackMins} min spare`,
    assumptions: km === null
      ? "Salon area/coords unknown, so distance is not guessed. Confirm both salon locations."
      : provisional
        ? `Provisional conservative estimate: about ${km} km estimated road distance at ${speedKmh} km/h planning speed, makeup work ${workMins} min total, ${bufferMins} min buffer. Road route not confirmed and not live traffic; confirm salon locations.`
        : `Estimate only: ${km} km at about ${speedKmh} km/h planning speed, makeup work ${workMins} min total, ${bufferMins} min buffer. Not live traffic; confirm salon locations.`,
  };
}
export function travelMatch(store, input = {}) {
  ensureProductionStore(store);
  const pool = input.poolId ? store.pools.get(input.poolId) : null;
  const stops = pool ? [...pool.bookings].sort((x, y) => appointmentInterval(x).startMins - appointmentInterval(y).startMins)
    : (input.stops || []).slice(0, 10).map((s) => ({ slot: s.slot || s.startTime, startTime: s.startTime || s.slot, vendor: s.name || s.vendor || s.area, vendorId:s.vendorId, area: s.area, count: s.count || 2, durationMins:s.durationMins, travelMins:s.travelMins, bufferMins:s.bufferMins, lat: s.lat, lng: s.lng }));
  if (Array.isArray(input.stops) && input.stops.length > 10)
    throw err("TOO_MANY_STOPS", "Maximum 10 route stops allowed per travel match request");
  if (stops.length < 2) throw err("BAD_ROUTE", "Need at least two salon stops for travel matching");
  const requestedSpeedKmh = Number(input.speedKmh ?? 20);
  if (!Number.isFinite(requestedSpeedKmh) || requestedSpeedKmh < 5 || requestedSpeedKmh > 100)
    throw err("BAD_SPEED", "speedKmh must be between 5 and 100");
  // Step 3: this sync path has no OSRM road route, so it is provisional and
  // the planning speed is capped — a caller cannot shrink travel by passing
  // a fast speedKmh.
  const speedKmh = Math.min(requestedSpeedKmh, 20);
  const legs = [];
  for (let i = 0; i < stops.length - 1; i++) {
    const fromVendor = store.vendors.get(stops[i].vendorId), toVendor = store.vendors.get(stops[i + 1].vendorId);
    const km = distanceKm(coordsOf(stops[i].area || fromVendor?.area || pool?.area, stops[i].lat ?? fromVendor?.lat, stops[i].lng ?? fromVendor?.lng),
      coordsOf(stops[i + 1].area || toVendor?.area || pool?.area, stops[i + 1].lat ?? toVendor?.lat, stops[i + 1].lng ?? toVendor?.lng));
    const fromInterval = appointmentInterval({ ...stops[i], durationMins: stops[i].durationMins || input.durationMins || 60 });
    const toInterval = appointmentInterval({ ...stops[i+1], durationMins: stops[i+1].durationMins || input.durationMins || 60 });
    const bufferMins = Math.max(Number(stops[i].bufferMins ?? input.bufferMins ?? 15), Number(stops[i+1].bufferMins ?? input.bufferMins ?? 15), 15);
    const slotGap = toInterval.startMins - fromInterval.startMins;
    const workMins = fromInterval.workMins;
    const areaFallback = coordSourceOf(stops[i].area||fromVendor?.area||pool?.area, stops[i].lat??fromVendor?.lat, stops[i].lng??fromVendor?.lng)!=="salon-coordinates"||coordSourceOf(stops[i+1].area||toVendor?.area||pool?.area, stops[i+1].lat??toVendor?.lat, stops[i+1].lng??toVendor?.lng)!=="salon-coordinates";
    const estimate = km === null ? null : provisionalTravelEstimate(km, { areaFallback, speedKmh });
    const travelMins = estimate ? estimate.travelMins : null;
    const slackMins = travelMins === null ? null : toInterval.startMins - fromInterval.endMins - travelMins - bufferMins;
    legs.push({ from: stops[i].vendor, to: stops[i + 1].vendor, fromSlot: stops[i].slot, toSlot: stops[i + 1].slot, startTime: fromInterval.startTime, endTime: fromInterval.endTime, nextStartTime: toInterval.startTime, earliestStartTime: travelMins===null?null:fmtMins(fromInterval.endMins+travelMins+bufferMins),
      distanceKm: estimate ? estimate.distanceKm : null, straightLineKm: km, workMins, travelMins, bufferMins, slotGapMins: slotGap, slackMins,
      feasible: slackMins !== null && slackMins >= 0, unknownDistance: km === null,
      provisional: true, travelConfidence: km===null ? "unknown-location" : "provisional-fallback",
      conservativeEstimate: !!estimate,
      source: km===null ? "unknown-location" : areaFallback ? "area-coordinates-fallback" : "coordinates-estimate-no-live-traffic",
      ...travelLegClarity({ fromSlot: fromInterval.startTime, toSlot: toInterval.startTime, workMins, travelMins, bufferMins, slotGap, slackMins, km: estimate ? estimate.distanceKm : null, speedKmh, provisional: true }) });
  }
  const firstVendor = store.vendors.get(stops[0].vendorId);
  const first = coordsOf(stops[0].area || firstVendor?.area || pool?.area, stops[0].lat ?? firstVendor?.lat, stops[0].lng ?? firstVendor?.lng);
  const artists = [...store.vendors.values()]
    .filter((v) => v.type === "artist" && v.status === "approved")
    .map((v) => { const km = distanceKm(coordsOf(v.area, v.lat, v.lng), first);
      return { artistId: v.id, vendorId: v.id, name: v.shopName, area: v.area, dayRate: v.dayRate,
        distanceToFirstSalonKm: km, score: (km ?? 25) + v.dayRate / 1000 }; })
    .sort((a, b) => a.score - b.score);
  const knownSlack = legs.map((l) => l.slackMins).filter((x) => x !== null);
  return { feasible: legs.every((l) => l.feasible), legs, artists, manualEstimate: true,
    provisional: true, feasibilityBasis: "provisional-fallback",
    routingSource: legs.some((l)=>l.source==="area-coordinates-fallback") ? "area-coordinates-fallback" : "coordinates-estimate-no-live-traffic",
    estimateLabel: "Provisional travel estimate — road route not confirmed, not live traffic",
    summary: { totalTravelMins: legs.reduce((n, l) => n + (l.travelMins || 0), 0),
      minSlackMins: knownSlack.length ? Math.min(...knownSlack) : null,
      tightLegs: legs.filter((l) => l.risk === "tight" || l.risk === "does_not_fit").length,
      provisionalLegs: legs.filter((l) => l.provisional).length,
      unknownLegs: legs.filter((l) => l.unknownDistance).length },
    note: "Provisional conservative estimate only — no OSRM road route, not live traffic/maps. Confirm salon locations before confirming the route." };
}

export async function travelMatchAsync(store, input = {}, env = process.env, fetchImpl = globalThis.fetch) {
  ensureProductionStore(store);
  const base = travelMatch(store, input);
  const pool = input.poolId ? store.pools.get(input.poolId) : null;
  const stops = pool ? [...pool.bookings].sort((x, y) => x.slot.localeCompare(y.slot))
    : (input.stops || []).map((s) => ({ area: s.area, vendorId:s.vendorId, lat: s.lat, lng: s.lng }));
  let osrmUsed = false;
  for (let i = 0; i < base.legs.length; i++) {
    const av = store.vendors.get(stops[i]?.vendorId), bv = store.vendors.get(stops[i+1]?.vendorId);
    const a = coordsOf(stops[i]?.area || av?.area || pool?.area, stops[i]?.lat ?? av?.lat, stops[i]?.lng ?? av?.lng);
    const b = coordsOf(stops[i + 1]?.area || bv?.area || pool?.area, stops[i + 1]?.lat ?? bv?.lat, stops[i + 1]?.lng ?? bv?.lng);
    const route = a && b ? await osrmRoute({ from: a, to: b, env, fetchImpl }) : null;
    if (route) {
      osrmUsed = true; store.metrics.osrmHits++;
      const leg = base.legs[i];
      leg.distanceKm = route.distanceKm; leg.travelMins = route.travelMins; leg.source = route.source;
      leg.provisional = false; leg.travelConfidence = "road-route-no-traffic"; leg.conservativeEstimate = false;
      leg.slackMins = leg.slotGapMins - leg.workMins - leg.travelMins - leg.bufferMins; leg.earliestStartTime = fmtMins(slotMins(leg.endTime) + leg.travelMins + leg.bufferMins);
      leg.feasible = leg.slackMins >= 0; leg.unknownDistance = false;
      Object.assign(leg, travelLegClarity({ fromSlot: leg.startTime || leg.fromSlot, toSlot: leg.nextStartTime || leg.toSlot, workMins: leg.workMins,
        travelMins: leg.travelMins, bufferMins: leg.bufferMins, slotGap: leg.slotGapMins,
        slackMins: leg.slackMins, km: leg.distanceKm }));
      leg.assumptions = `Estimate only: OSRM road distance/time with no live traffic, makeup work ${leg.workMins} min, buffer ${leg.bufferMins} min. Confirm salon locations.`;
    } else { store.metrics.osrmFallbacks++; /* keep area/coordinates fallback source */ }
  }
  base.feasible = base.legs.every((l) => l.feasible);
  // Step 3: one OSRM leg does not make the whole route road-confirmed.
  const provisionalLegs = base.legs.filter((l) => l.provisional).length;
  base.provisional = provisionalLegs > 0;
  base.manualEstimate = base.provisional;
  base.feasibilityBasis = !base.provisional ? "osrm-road-no-traffic"
    : osrmUsed ? "mixed-osrm-and-provisional-fallback" : "provisional-fallback";
  base.routingSource = !base.provisional ? "osrm-road-no-traffic"
    : osrmUsed ? "mixed-osrm-and-provisional-fallback"
    : (base.legs.some((l)=>l.source==="area-coordinates-fallback")?"area-coordinates-fallback":"coordinates-estimate-no-live-traffic");
  const knownSlack = base.legs.map((l) => l.slackMins).filter((x) => x !== null);
  base.summary = { totalTravelMins: base.legs.reduce((n, l) => n + (l.travelMins || 0), 0),
    minSlackMins: knownSlack.length ? Math.min(...knownSlack) : null,
    tightLegs: base.legs.filter((l) => l.risk === "tight" || l.risk === "does_not_fit").length,
    provisionalLegs,
    unknownLegs: base.legs.filter((l) => l.unknownDistance).length };
  base.estimateLabel = base.provisional
    ? "Provisional travel estimate — road route not confirmed for every leg, not live traffic"
    : "Travel estimate only — not live traffic";
  base.note = !base.provisional ? "OSRM road route, no live traffic. Confirm salon locations."
    : osrmUsed ? "Mixed route: some legs use OSRM road routes, the rest are provisional conservative estimates. Confirm salon locations before confirming the route."
    : "Provisional conservative estimate only — no OSRM road route, not live traffic/maps. Confirm salon locations before confirming the route.";
  return base;
}
// ---- Backup + monitoring ----
let dualWriteHealth = { ok: true, failures: 0, lastError: null, lastErrorAt: null, lastOkAt: null, persisted: false, storage: "in-memory" };
export function hydrateDualWriteStatus(status) {
  if (!status || typeof status !== "object") return getDualWriteStatus();
  dualWriteHealth = {
    ok: status.ok !== false,
    failures: Math.max(0, Number(status.failures) || 0),
    lastError: status.lastError ? String(status.lastError).slice(0, 80) : null,
    lastErrorAt: status.lastErrorAt || null,
    lastOkAt: status.lastOkAt || null,
    persisted: status.persisted !== false,
    storage: status.storage || "dynamodb-health-item",
  };
  return getDualWriteStatus();
}
export function recordDualWriteOk(now = new Date()) {
  dualWriteHealth.ok = true;
  dualWriteHealth.lastOkAt = now.toISOString();
  return getDualWriteStatus();
}
export function recordDualWriteError(error, now = new Date()) {
  dualWriteHealth.ok = false;
  dualWriteHealth.failures += 1;
  dualWriteHealth.lastError = String(error?.name || "Error").slice(0, 80);
  dualWriteHealth.lastErrorAt = now.toISOString();
  return getDualWriteStatus();
}
export function getDualWriteStatus() {
  return { ...dualWriteHealth };
}
export function redactSnapshot(snapshot) {
  const data = typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot;
  const maskLast4 = (v) => { const s = String(v || "").replace(/\D/g, ""); return s.length >= 4 ? "••••••" + s.slice(-4) : (v ? "••••" : ""); };
  const maskRef = (v) => { const s = String(v || ""); return s.length >= 4 ? "••••" + s.slice(-4) : (v ? "••••" : null); };
  const maskEmail = (v) => { const s = String(v || ""); const i = s.indexOf("@"); return i > 0 ? `${s.slice(0, Math.min(2, i))}•••${s.slice(i)}` : (s ? "[redacted]" : ""); };

  // Collect every known plaintext phone / UTR / reference across ALL collections
  // so embedded copies inside audit details, trace entries, pool bookings, notices,
  // consent slips, payment notes, or waitlist leads are also scrubbed.
  const secrets = new Set();
  const track = (v) => {
    const raw = String(v || "").trim();
    if (raw.length >= 6) secrets.add(raw);
    const norm = raw.replace(/[\s-]/g, "");
    if (norm.length >= 6) {
      secrets.add(norm);
      secrets.add(norm.toUpperCase());
      secrets.add(norm.toLowerCase());
    }
    const digits = raw.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
    if (/^[6-9]\d{9}$/.test(digits)) {
      secrets.add(digits);
      secrets.add(`+91${digits}`);
      secrets.add(`91${digits}`);
    }
  };
  for (const [, u] of data.users || []) track(u?.phone);
  for (const [, v] of data.vendors || []) track(v?.phone);
  for (const p of data.payments || []) { track(p?.utr); track(p?.reference); }
  for (const p of data.payouts || []) { track(p?.reference); track(p?.utr); }
  for (const r of data.refunds || []) { track(r?.reference); track(r?.utr); }
  for (const w of data.waitlist || []) track(w?.phone);

  const SENSITIVE_KEY = /^(phone|mobile|utr|reference|password|token|code|walink|contactvault|phonehash|utrhash|salt|digest|secret|identity|devcode)$/i;
  const EMAIL_KEY = /^(email|emailhash)$/i;
  const scrubString = (s) => {
    let out = String(s);
    out = out.replace(/https?:\/\/wa\.me\/[^\s"')]+/gi, "[redacted-wa-link]");
    out = out.replace(/(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/g, "[redacted-phone]");
    for (const tok of secrets) {
      if (tok && out.includes(tok)) out = out.split(tok).join("[redacted]");
    }
    return out;
  };
  const scrubDeep = (val, key = "") => {
    if (val === null || val === undefined) return val;
    if (key && SENSITIVE_KEY.test(key)) {
      if (/^(phone|mobile)$/i.test(key)) return val ? maskLast4(val) : val;
      if (/^(utr|reference)$/i.test(key)) return val ? maskRef(val) : val;
      return "[redacted]";
    }
    if (key && EMAIL_KEY.test(key)) return val ? (key.toLowerCase() === "emailhash" ? "[redacted]" : maskEmail(val)) : val;
    if (typeof val === "string") return scrubString(val);
    if (Array.isArray(val)) return val.map((item) => scrubDeep(item));
    if (typeof val === "object") {
      const out = {};
      for (const [k, v] of Object.entries(val)) out[k] = scrubDeep(v, k);
      return out;
    }
    return val;
  };

  const scrubbed = scrubDeep(data);
  const cleanUsers = (scrubbed.users || []).map(([k, u]) => [k, { ...u, phone: u?.phone ? maskLast4(u.phone) : null, phoneMasked: u?.phoneMasked || maskLast4(u?.phone), password: null }]);
  const cleanVendors = (scrubbed.vendors || []).map(([k, v]) => [k, { ...v, phone: v?.phone ? maskLast4(v.phone) : "", phoneMasked: v?.phoneMasked || maskLast4(v?.phone), contactVault: v?.contactVault ? "[redacted]" : null }]);
  const cleanWaitlist = (scrubbed.waitlist || []).map((w) => ({ ...w, name: w?.name ? "[redacted]" : null, phoneLast4: w?.phoneLast4 ? "••••" : null }));
  return JSON.stringify({
    ...scrubbed,
    redacted: true,
    users: cleanUsers,
    vendors: cleanVendors,
    waitlist: cleanWaitlist,
    sessions: [],
    otps: [],
    supportTickets: (scrubbed.supportTickets || []).map((t) => ({ ...t, userId: "[redacted]",
      subject: "[redacted]", messages: [], history: [] })),
    communicationConsents: {},
    communicationSuppressions: (scrubbed.communicationSuppressions || [])
      .map((x) => ({ ...x, userId: "[redacted]" })),
    rateLimits: {},
    idempotency: [],
  });
}
export function backupExport(store, actor, serializeStore, options = {}) {
  ensureProductionStore(store);
  const rawSnapshot = serializeStore(store);
  const redacted = options.redact === true;
  const snapshot = redacted ? redactSnapshot(rawSnapshot) : rawSnapshot;
  const maskEmail = (v) => { const s = String(v || ""); const i = s.indexOf("@"); return i > 0 ? `${s.slice(0, Math.min(2, i))}•••${s.slice(i)}` : (s ? "[redacted]" : ""); };
  const rawWaitlist = Array.isArray(options.waitlistRows) ? options.waitlistRows : (Array.isArray(store.waitlist) ? store.waitlist : []);
  // Waitlist rows live outside the DynamoDB snapshot manifest; include them
  // safely in backup metadata (never phoneHash; redacted mode masks PII).
  const waitlistRows = rawWaitlist.map((l) => {
    const safe = {
      id: l.id, categoryId: l.categoryId,
      name: l.name || null, email: l.email || "",
      phoneLast4: l.phoneLast4 || null,
      area: l.area || null, preferredDate: l.preferredDate || null,
      status: l.status || "NEW", createdAt: l.createdAt || null,
      consentVersion: l.consentVersion || l.consent?.version || null,
    };
    return redacted ? {
      ...safe,
      name: safe.name ? "[redacted]" : null,
      email: maskEmail(safe.email),
      phoneLast4: safe.phoneLast4 ? "••••" : null,
    } : safe;
  });
  const backup = { format: redacted ? "muhurat-overflow-backup-redacted-v1" : "muhurat-overflow-backup-v1",
    redacted, exportedAt: new Date().toISOString(),
    exportedBy: actor.id, checksumSha256: sha(snapshot),
    counts: { users: store.users.size, vendors: store.vendors.size, pools: store.pools.size,
      payments: store.payments.length, payouts: store.payouts.length, refunds: store.refunds.length,
      notifications: store.notifications.length, audit: store.audit.length, waitlist: waitlistRows.length },
    waitlistExport: { included: true, outsideSnapshotManifest: true, count: waitlistRows.length, rows: waitlistRows },
    snapshot };
  audit(store, actor, redacted ? "backup_exported_redacted" : "backup_exported", null, { checksum: backup.checksumSha256.slice(0, 12), redacted, waitlistCount: waitlistRows.length });
  return backup;
}
export function createIndependentBackup(store, serializeStore, now = new Date()) {
  ensureProductionStore(store);
  const snapshot = serializeStore(store);
  const counts = { users: store.users.size, vendors: store.vendors.size, pools: store.pools.size,
    payments: store.payments.length, payouts: store.payouts.length, refunds: store.refunds.length,
    notifications: store.notifications.length, audit: store.audit.length, waitlist: (store.waitlist || []).length };
  const backup = { format: "muhurat-overflow-backup-v1", exportedAt: now.toISOString(),
    exportedBy: "scheduled-job", checksumSha256: sha(snapshot), counts, snapshot };
  const content = JSON.stringify(backup);
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  return { backup, content, fileName: `muhurat-backup-${stamp}.json`,
    checksumSha256: backup.checksumSha256, bytes: Buffer.byteLength(content), counts };
}
export function scheduledBackupRecord(store, serializeStore, now = new Date()) {
  ensureProductionStore(store);
  const artifact = createIndependentBackup(store, serializeStore, now);
  const record = { id: id(store, "backup"), at: now.toISOString(), scheduled: true,
    independent: true, independentStored: false, storage: "pending-storage-write",
    fileName: artifact.fileName, checksumSha256: artifact.checksumSha256, bytes: artifact.bytes,
    counts: artifact.counts,
    restoreTest: "node scripts/restore-backup-check.mjs <downloaded-backup.json>" };
  store.backupRecords.push(record);
  if (store.backupRecords.length > 48) store.backupRecords = store.backupRecords.slice(-48);
  store.metrics.backups++;
  audit(store, null, "scheduled_backup_recorded", record.id, { checksum: record.checksumSha256.slice(0, 12), bytes: record.bytes, independent: true });
  // Non-enumerable: Lambda/server storage layer persists this separate
  // artifact; it is never serialized into the API response or main snapshot.
  Object.defineProperty(record, "artifact", { value: artifact, enumerable: false });
  return record;
}
export function markBackupStored(store, recordId, storage) {
  ensureProductionStore(store);
  const rec = store.backupRecords.find((r) => r.id === recordId);
  if (rec) { rec.storage = storage; rec.independentStored = true; }
  store.metrics.backupArtifacts++;
  return rec || null;
}
export function markBackupFailed(store, recordId, reason = "write_failed") {
  ensureProductionStore(store);
  const rec = store.backupRecords.find((r) => r.id === recordId);
  if (rec) { rec.storage = "backup-write-failed"; rec.independentStored = false; rec.backupError = String(reason).slice(0, 120); }
  return rec || null;
}
export function monitoring(store, env = process.env) {
  ensureProductionStore(store);
  const byStatus = (rows) => rows.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {});
  const dualWrite = getDualWriteStatus();
  return { ok: true, service: "muhurat-overflow", at: new Date().toISOString(),
    providers: providerStatus(env),
    dualWrite,
    counts: { users: store.users.size, vendors: store.vendors.size, pools: store.pools.size,
      auditEntries: store.audit.length, traceEntries: store.trace.length },
    poolsByStatus: byStatus([...store.pools.values()]),
    paymentsByStatus: byStatus(store.payments), payoutsByStatus: byStatus(store.payouts),
    refundsByStatus: byStatus(store.refunds), notificationsByStatus: byStatus(store.notifications),
    whatsappOptIns: [...store.users.values()].filter((u) => u.whatsappOptIn).length,
    phoneVerified: [...store.users.values()].filter((u) => u.phoneVerifiedAt).length,
    emailVerified: [...store.users.values()].filter((u) => u.emailVerifiedAt).length,
    manualUpiPending: store.payments.filter((x) => x.status === "manual_upi_pending_verification").length,
    snapshot: snapshotSizeInfo(store, env), snapshotMigrationPlan: SNAPSHOT_MIGRATION_PLAN,
    metrics: store.metrics, webhookEvents: store.webhookEvents.length,
    lastBackup: store.backupRecords.at(-1) || null, backupRecords: store.backupRecords.slice(-10).reverse(),
    whatsappQueue: notificationQueueSummary(store),
    support: supportSummary(store), communications: communicationSummary(store),
    operationalHealth: operationalHealth(store, env, new Date(), {
      snapshotLevel: snapshotSizeInfo(store, env).level, dualWriteOk: dualWrite.ok }),
    providerSetupChecklist: providerSetupChecklist(env),
    health: { ok: true, label: "App health panel — provider/SNS owner-pending items are labelled, not hidden",
      checks: { store: "ok", snapshot: snapshotSizeInfo(store, env), providersConfigured: providerStatus(env),
        backup: store.backupRecords.length ? "scheduled artifact recorded" : "no scheduled backup recorded yet",
        dualWrite: dualWrite.ok ? "ok" : `drift_detected (${dualWrite.lastError})`,
        dualWritePersisted: !!dualWrite.persisted,
        dualWriteStorage: dualWrite.storage || "in-memory",
        whatsappQueue: notificationQueueSummary(store),
        alerts: providerStatus(env).alerts } },
    recentAudit: store.audit.slice(-20).reverse() };
}
