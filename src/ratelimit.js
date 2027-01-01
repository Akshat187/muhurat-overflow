// Persisted, privacy-safe rate limiting for abuse-prone public routes.
// Identities (IP + email/phone/session) are SHA-256 hashed before storage:
// the snapshot never contains a raw IP, email or phone for rate limiting.
// Limits are pilot-grade abuse brakes, not a substitute for API Gateway
// throttling / WAF at scale (see docs/rate-limit-pii.md).
import { createHash } from "node:crypto";
import { RuleError } from "./rules.js";

export const RATE_LIMITS = {
  // bucket: [max attempts, window ms]
  login: [10, 15 * 60 * 1000],
  loginIp: [30, 15 * 60 * 1000],
  register: [5, 60 * 60 * 1000],
  registerIp: [15, 60 * 60 * 1000],
  vendorJoin: [5, 60 * 60 * 1000],
  vendorJoinIp: [15, 60 * 60 * 1000],
  parse: [30, 60 * 60 * 1000],
  otpRequest: [10, 60 * 60 * 1000],
  otpRequestIp: [30, 60 * 60 * 1000],
  waitlist: [5, 60 * 60 * 1000],
  waitlistIp: [15, 60 * 60 * 1000],
  enquiry: [5, 60 * 60 * 1000],
  enquiryIp: [15, 60 * 60 * 1000],
  contactReveal: [20, 60 * 60 * 1000],
  adminRecovery: [20, 60 * 60 * 1000],
  mfa: [10, 15 * 60 * 1000],
  mfaIp: [30, 15 * 60 * 1000],
  adminAction: [120, 60 * 60 * 1000],
  verificationReview: [60, 60 * 60 * 1000],
  support: [10, 60 * 60 * 1000],
  supportMessage: [60, 60 * 60 * 1000],
};

export function ensureRateLimitStore(store) {
  if (!store.rateLimits || typeof store.rateLimits !== "object" || Array.isArray(store.rateLimits))
    store.rateLimits = {};
  return store;
}

const hashIdentity = (bucket, identity) =>
  createHash("sha256").update(`${bucket}|${String(identity || "unknown").toLowerCase()}`).digest("hex");

// Returns true when allowed (and records the attempt); throws 429 otherwise.
export function checkRateLimit(store, bucket, identity, now = new Date(), limits = RATE_LIMITS) {
  ensureRateLimitStore(store);
  const [max, windowMs] = limits[bucket] || [30, 60 * 60 * 1000];
  const key = hashIdentity(bucket, identity);
  const cutoff = now.getTime() - windowMs;
  const hits = (store.rateLimits[key] || []).filter((t) => t > cutoff);
  if (hits.length >= max) {
    store.rateLimits[key] = hits;
    const e = new RuleError("RATE_LIMITED", "Too many attempts. Please wait and try again.");
    e.status = 429;
    e.retryAfterSeconds = Math.max(1, Math.ceil((hits[0] + windowMs - now.getTime()) / 1000));
    throw e;
  }
  hits.push(now.getTime());
  store.rateLimits[key] = hits;
  // Bound snapshot growth: prune against the longest configured window (60m)
  // so short-window buckets (e.g. login 15m) never shorten 1h buckets.
  const keys = Object.keys(store.rateLimits);
  if (keys.length > 500) {
    const maxWindowMs = Math.max(...Object.values(limits).map(([, w]) => w), 60 * 60 * 1000);
    const pruneCutoff = now.getTime() - maxWindowMs;
    for (const k of keys) {
      store.rateLimits[k] = store.rateLimits[k].filter((t) => t > pruneCutoff);
      if (!store.rateLimits[k].length) delete store.rateLimits[k];
    }
  }
  return true;
}

// Source identity for a request. Lambda/local server overwrite
// x-source-ip from the real connection; a client-supplied value is only
// a fallback for direct in-process tests.
export function requestIdentity(headers = {}, extra = "") {
  const ip = String(headers["x-source-ip"] || String(headers["x-forwarded-for"] || "").split(",")[0] || "unknown").trim();
  return extra ? `${ip}|${extra}` : ip;
}
