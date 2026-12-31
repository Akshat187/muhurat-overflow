// Production accounts for the Hyderabad pilot.
//
// Passwords are never stored. Each account stores a random salt and a
// scrypt digest. Browser session tokens are also never stored in plain text:
// DynamoDB snapshots contain only the SHA-256 hash and expiry of each token.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { RuleError, joinVendor } from "./rules.js";
import { ensureRateLimitStore } from "./ratelimit.js";
import { resolveEnvironment } from "./config.js";
import { mfaEnabled, verifyMfa } from "./mfa.js";

export const ROLES = new Set(["salon", "artist", "admin"]);
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function ensureAuthStore(store) {
  store.users ||= new Map();
  store.sessions ||= new Map();
  store.mfaChallenges ||= new Map();
  store.audit ||= [];
  store.userSeq ||= 0;
  return store;
}

export function audit(store, actor, action, target = null, details = {}) {
  ensureAuthStore(store);
  const entry = {
    seq: (store.audit.at(-1)?.seq || 0) + 1,
    at: new Date().toISOString(),
    actorId: actor?.id || null,
    actorRole: actor?.role || "anonymous",
    action,
    target,
    details,
  };
  store.audit.push(entry);
  if (store.audit.length > 500) store.audit.splice(0, store.audit.length - 500);
  return entry;
}

const clean = (v, max = 120) => String(v || "").trim().slice(0, max);
const emailOf = (v) => clean(v, 160).toLowerCase();
const phoneOf = (v) => String(v || "").replace(/[\s-]/g, "");

export function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  const digest = scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
  return { salt, digest, algorithm: "scrypt" };
}

export function verifyPassword(password, record) {
  if (!record?.salt || !record?.digest) return false;
  const candidate = Buffer.from(hashPassword(password, record.salt).digest, "hex");
  const expected = Buffer.from(record.digest, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export function publicUser(user, store = null) {
  if (!user) return null;
  const vendor = store && user.vendorId ? store.vendors.get(user.vendorId) : null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phoneMasked: user.phone ? "••••••" + user.phone.slice(-4) : (user.phoneMasked || "—"),
    role: user.role,
    area: user.area || "Hyderabad",
    city: user.city || "Hyderabad",
    vendorId: user.vendorId || null,
    vendorStatus: vendor?.status || null,
    artistId: user.role === "artist" ? user.id : null,
    createdAt: user.createdAt, whatsappOptIn: !!user.whatsappOptIn, phoneVerified: !!user.phoneVerifiedAt,
    status: user.status || "active", mfaEnabled: mfaEnabled(user),
  };
}

function validateRegistration(input) {
  const role = clean(input.role, 20).toLowerCase();
  const name = clean(input.name, 80);
  const email = emailOf(input.email);
  const phone = phoneOf(input.phone);
  const password = String(input.password || "");
  const area = clean(input.area || "Hyderabad", 80);
  if (!ROLES.has(role)) throw new RuleError("BAD_ROLE", "Role must be salon, artist, or admin");
  if (name.length < 2) throw new RuleError("BAD_NAME", "Name required");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new RuleError("BAD_EMAIL", "Enter a valid email address");
  if (!/^[6-9]\d{9}$/.test(phone)) throw new RuleError("BAD_PHONE", "Enter a valid 10-digit Indian mobile number");
  if (password.length < 10 || password.length > 128)
    throw new RuleError("WEAK_PASSWORD", "Password must be 10–128 characters");
  if (!area) throw new RuleError("BAD_AREA", "Hyderabad area required");
  return { role, name, email, phone, password, area };
}

export const secretMatches = (given, expected) => {
  const a = createHash("sha256").update(String(given || "")).digest();
  const b = createHash("sha256").update(String(expected || "")).digest();
  return timingSafeEqual(a, b);
};
export function registerUser(store, input, actor = null, env = process.env) {
  ensureAuthStore(store);
  const data = validateRegistration(input || {});
  for (const user of store.users.values()) {
    if (user.email === data.email) throw new RuleError("EMAIL_EXISTS", "An account with this email already exists");
    if (user.phone === data.phone || (user.phoneHash && user.phoneHash === createHash("sha256").update(data.phone).digest("hex")))
      throw new RuleError("PHONE_EXISTS", "An account with this phone already exists");
  }
  const hasAdmin = [...store.users.values()].some((u) => u.role === "admin");
  const environment = resolveEnvironment(env);
  // PR5: no public first-admin bootstrap in explicit production. The first
  // production admin is created out-of-band by the operator; afterwards only
  // an existing admin can create admins. Explicit staging requires secret.
  if (data.role === "admin" && actor?.role !== "admin" && environment.explicit && environment.name === "production") {
    audit(store, actor, "admin_bootstrap_rejected", null, { reason: "production_public_bootstrap_disabled" });
    const e = new RuleError("ADMIN_BOOTSTRAP_DISABLED", "Public admin bootstrap is disabled in production");
    e.status = 403; throw e;
  }
  if (data.role === "admin" && hasAdmin && actor?.role !== "admin") {
    audit(store, actor, "admin_bootstrap_rejected", null, { reason: "closed" });
    const e = new RuleError("ADMIN_BOOTSTRAP_CLOSED", "Admin bootstrap is closed. Admin accounts can only be created by an existing admin");
    e.status = 403; throw e;
  }
  // Optional first-admin protection: when ADMIN_BOOTSTRAP_SECRET is set in
  // Lambda env, claiming the first admin also needs that secret (entered by
  // Akshat in the form, never stored/logged). Unset = legacy first-admin flow.
  if (data.role === "admin" && !hasAdmin && actor?.role !== "admin" &&
      ((environment.explicit && !env.ADMIN_BOOTSTRAP_SECRET) ||
       (env.ADMIN_BOOTSTRAP_SECRET && !secretMatches(input.bootstrapSecret, env.ADMIN_BOOTSTRAP_SECRET)))) {
    audit(store, actor, "admin_bootstrap_rejected", null, { reason: "bad_secret" });
    const e = new RuleError("ADMIN_BOOTSTRAP_SECRET_REQUIRED", "Valid admin bootstrap secret required");
    e.status = 403; throw e;
  }

  const id = `user-${++store.userSeq}`;
  const user = {
    id,
    name: data.name,
    email: data.email,
    phone: data.phone,
    role: data.role,
    area: data.area,
    city: clean(input.city || "Hyderabad", 60) || "Hyderabad",
    password: hashPassword(data.password),
    vendorId: null, whatsappOptIn: !!input.whatsappOptIn,
    whatsappOptInAt: input.whatsappOptIn ? new Date().toISOString() : null,
    createdAt: new Date().toISOString(),
  };
  store.users.set(id, user);

  try {
    if (data.role === "salon" || data.role === "artist") {
      const vendor = joinVendor(store, {
        shopName: clean(input.shopName || data.name, 80),
        ownerName: data.name,
        area: data.area,
        phone: data.phone,
        type: data.role,
        dayRate: data.role === "artist"
          ? (() => { const rate = Number(input.dayRate);
              if (!Number.isInteger(rate) || rate <= 0)
                throw new RuleError("BAD_RATE", "Artists must set their own day rate; the ₹4,500 demo rate is example only");
              return rate; })()
          : input.dayRate==null||input.dayRate===""?null:Number(input.dayRate),
        proofLink: clean(input.proofLink, 300), lat: input.lat ?? null, lng: input.lng ?? null, artistProfile: input.artistProfile || null, contactVault: input.contactVault||null, listingConsent: input.listingConsent === true,
        city: clean(input.city || "Hyderabad", 60) || "Hyderabad", serviceAreas: input.serviceAreas, travelRadiusKm: input.travelRadiusKm,
        ownerUserId: id,
      });
      user.vendorId = vendor.id;
      const storedVendor = store.vendors.get(vendor.id);
      storedVendor.ownerUserId = id;
      storedVendor.city = clean(input.city || "Hyderabad", 60) || "Hyderabad";
      if (data.role === "artist") {
        store.availability ||= {};
        store.availability[id] ||= {};
      }
    }
  } catch (error) {
    store.users.delete(id);
    throw error;
  }

  audit(store, actor || user, "account_registered", id, { role: data.role, vendorId: user.vendorId });
  return user;
}

// Owner admin recovery for the case where the shared production store has
// NO admin at all (e.g. the pre-fix browser admin's email/password are lost
// and the claim path cannot match). The owner-only ADMIN_BOOTSTRAP_SECRET
// (Lambda env, set by Akshat, never stored/logged) then allows creating a
// fresh production admin with a new email/password/mobile. The moment any
// production admin exists this path is closed, even with the secret, so it
// can never be used to take over a running pilot. If the email already
// belongs to a non-admin production account, that account is promoted and
// its password reset (old sessions revoked) instead of duplicating it.
export function recoverProductionAdmin(store, input = {}, env = process.env, now = new Date()) {
  ensureAuthStore(store);
  ensureRateLimitStore(store);
  const recoveryKey = createHash("sha256").update("adminRecovery|global").digest("hex");
  const hourAgo = now.getTime() - 60 * 60 * 1000;
  const recordReject = () => {
    const active = (store.rateLimits[recoveryKey] || []).filter((t) => t > hourAgo);
    active.push(now.getTime());
    store.rateLimits[recoveryKey] = active;
  };
  const fail = (code, message, status, reason) => {
    recordReject();
    audit(store, null, "admin_recovery_rejected", null, { reason });
    const e = new RuleError(code, message); e.status = status; throw e;
  };
  // Rate-limit secret guessing in store.rateLimits (persisted across
  // snapshot/entity modes and immune to the 500-entry audit ring buffer).
  // Audit count remains as a fallback for pre-upgrade snapshots. 429s do
  // not extend the lock window.
  const bucketHits = (store.rateLimits[recoveryKey] || []).filter((t) => t > hourAgo);
  store.rateLimits[recoveryKey] = bucketHits;
  const recentRejects = store.audit.filter((x) =>
    x.action === "admin_recovery_rejected" && new Date(x.at).getTime() > hourAgo).length;
  if (Math.max(bucketHits.length, recentRejects) >= 20) {
    const e = new RuleError("ADMIN_RECOVERY_RATE_LIMITED", "Too many recovery attempts. Wait an hour and retry");
    e.status = 429; throw e;
  }
  const environment = resolveEnvironment(env);
  if (environment.explicit && environment.name === "production")
    fail("ADMIN_BOOTSTRAP_DISABLED", "Public admin bootstrap/recovery is disabled in production", 403, "production_public_bootstrap_disabled");
  const hasAdmin = [...store.users.values()].some((u) => u.role === "admin");
  if (hasAdmin)
    fail("ADMIN_RECOVERY_CLOSED", "A production admin already exists. Recovery is closed — login, or ask the existing admin", 403, "admin_exists");
  if (!env.ADMIN_BOOTSTRAP_SECRET)
    fail("RECOVERY_NOT_CONFIGURED", "Set ADMIN_BOOTSTRAP_SECRET in Lambda env first", 503, "not_configured");
  if (!secretMatches(input.bootstrapSecret, env.ADMIN_BOOTSTRAP_SECRET))
    fail("ADMIN_BOOTSTRAP_SECRET_REQUIRED", "Valid admin bootstrap secret required", 403, "bad_secret");

  const data = validateRegistration({ ...input, role: "admin" });
  const byEmail = [...store.users.values()].find((u) => u.email === data.email);
  const byPhone = [...store.users.values()].find((u) => u.phone === data.phone ||
    (u.phoneHash && u.phoneHash === createHash("sha256").update(data.phone).digest("hex")));
  if (byPhone && byPhone !== byEmail)
    fail("PHONE_EXISTS", "Production already has a different account with this mobile. Use that account's email or another mobile", 409, "phone_exists");

  if (byEmail) {
    const previousRole = byEmail.role;
    byEmail.name = data.name;
    byEmail.phone = data.phone;
    byEmail.phoneHash = createHash("sha256").update(data.phone).digest("hex");
    byEmail.area = data.area;
    byEmail.role = "admin";
    byEmail.vendorId = null;
    byEmail.password = hashPassword(data.password);
    for (const [hash, session] of store.sessions)
      if (session.userId === byEmail.id) store.sessions.delete(hash);
    audit(store, byEmail, "admin_recovered_existing_account", byEmail.id,
      { previousRole, emailDomain: data.email.split("@")[1] || null });
    return { user: byEmail, recoveredExisting: true };
  }

  const id = `user-${++store.userSeq}`;
  const user = {
    id,
    name: data.name,
    email: data.email,
    phone: data.phone,
    role: "admin",
    area: data.area,
    city: "Hyderabad",
    password: hashPassword(data.password),
    vendorId: null, whatsappOptIn: false, whatsappOptInAt: null,
    createdAt: now.toISOString(),
  };
  store.users.set(id, user);
  audit(store, user, "admin_recovery_created", id,
    { emailDomain: data.email.split("@")[1] || null });
  return { user, recoveredExisting: false };
}

const tokenHash = (token) => createHash("sha256").update(String(token)).digest("hex");
const DUMMY_PASSWORD_RECORD = hashPassword("dummy-password", "00".repeat(16));

export function createSession(store, user, now = new Date(), ttlMs = SESSION_TTL_MS) {
  ensureAuthStore(store);
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
  store.sessions.set(tokenHash(token), {
    userId: user.id,
    createdAt: now.toISOString(),
    expiresAt,
  });
  audit(store, user, "account_login", user.id, { expiresAt });
  return { token, expiresAt };
}

export function beginMfaChallenge(store, user, now = new Date()) {
  ensureAuthStore(store);
  const challenge = randomBytes(32).toString("base64url");
  store.mfaChallenges.set(tokenHash(challenge),
    { userId: user.id, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 5 * 60 * 1000).toISOString(), attempts: 0 });
  audit(store, user, "account_mfa_challenge", user.id);
  return { user, mfaRequired: true, mfaChallenge: challenge };
}
export function loginUser(store, input, now = new Date()) {
  ensureAuthStore(store);
  const rawPassword = String(input?.password || "");
  if (rawPassword.length > 128) {
    const error = new RuleError("BAD_CREDENTIALS", "Email or password is incorrect");
    error.status = 401;
    throw error;
  }
  const email = emailOf(input?.email);
  const user = [...store.users.values()].find((u) => u.email === email);
  // Run scrypt once against a precomputed dummy record for unknown emails too,
  // keeping timing symmetric and preventing 2x CPU cost on bad emails.
  const record = user?.password || DUMMY_PASSWORD_RECORD;
  const ok = verifyPassword(rawPassword, record);
  if (!user || !ok) {
    audit(store, null, "account_login_failed", null, { emailDomain: email.split("@")[1] || null });
    const error = new RuleError("BAD_CREDENTIALS", "Email or password is incorrect");
    error.status = 401;
    throw error;
  }
  if (user.status === "suspended") {
    audit(store, user, "account_login_suspended", user.id);
    const error = new RuleError("ACCOUNT_SUSPENDED", "This account is suspended. Contact support.");
    error.status = 403; throw error;
  }
  if (mfaEnabled(user)) return beginMfaChallenge(store, user, now);
  const session = createSession(store, user, now);
  return { user, ...session };
}

export function completeMfaLogin(store, challenge, code, now = new Date(), env = process.env) {
  ensureAuthStore(store); store.mfaChallenges ||= new Map();
  const key = tokenHash(String(challenge || ""));
  const record = store.mfaChallenges.get(key);
  const fail = () => { const e = new RuleError("MFA_BAD_CODE", "Invalid or expired authenticator code"); e.status = 401; throw e; };
  if (!record || new Date(record.expiresAt).getTime() <= now.getTime()) { store.mfaChallenges.delete(key); fail(); }
  const user = store.users.get(record.userId);
  if (!user || user.status === "suspended") { store.mfaChallenges.delete(key); fail(); }
  record.attempts = (record.attempts || 0) + 1;
  if (record.attempts > 5) { store.mfaChallenges.delete(key); audit(store, user, "account_mfa_locked", user.id); fail(); }
  if (!verifyMfa(user, code, now, env)) { audit(store, user, "account_mfa_failed", user.id); fail(); }
  store.mfaChallenges.delete(key);
  return { user, ...createSession(store, user, now) };
}
export function revokeUserSessions(store, userId) {
  ensureAuthStore(store); let revoked = 0;
  for (const [hash, session] of store.sessions)
    if (session.userId === userId) { store.sessions.delete(hash); revoked++; }
  return revoked;
}
export function setUserStatus(store, actor, userId, status) {
  requireRole(actor, ["admin"]);
  if (!["active", "suspended"].includes(status)) throw new RuleError("BAD_STATUS", "Status must be active or suspended");
  const user = store.users.get(userId);
  if (!user) { const e = new RuleError("NO_USER", "User not found"); e.status = 404; throw e; }
  if (status === "suspended" && user.id === actor.id)
    throw new RuleError("CANNOT_SUSPEND_SELF", "You cannot suspend your own account");
  if (status === "suspended" && user.role === "admin" &&
      [...store.users.values()].filter((u) => u.role === "admin" && u.status !== "suspended").length <= 1)
    throw new RuleError("LAST_ADMIN", "Cannot suspend the last active admin");
  user.status = status;
  if (status === "suspended") revokeUserSessions(store, user.id);
  audit(store, actor, status === "suspended" ? "account_suspended" : "account_reactivated", user.id);
  return user;
}
export function requireOwnership(actor, ownerUserId, message = "You can only act on your own account") {
  requireUser(actor);
  if (actor.role !== "admin" && actor.id !== ownerUserId) {
    const e = new RuleError("FORBIDDEN", message); e.status = 403; throw e;
  }
  return actor;
}
export function authenticate(store, headers = {}, now = new Date()) {
  ensureAuthStore(store);
  const raw = String(headers.authorization || headers.Authorization || "");
  const match = raw.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const hash = tokenHash(match[1].trim());
  const session = store.sessions.get(hash);
  if (!session) return null;
  if (new Date(session.expiresAt).getTime() <= now.getTime()) {
    store.sessions.delete(hash);
    return null;
  }
  const user = store.users.get(session.userId) || null;
  if (user?.status === "suspended") { store.sessions.delete(hash); return null; }
  return user;
}

export function logoutUser(store, headers = {}, actor = null) {
  ensureAuthStore(store);
  const raw = String(headers.authorization || headers.Authorization || "");
  const match = raw.match(/^Bearer\s+(.+)$/i);
  if (match) store.sessions.delete(tokenHash(match[1].trim()));
  if (actor) audit(store, actor, "account_logout", actor.id);
  return { loggedOut: true };
}

export function requireUser(actor) {
  if (!actor) {
    const error = new RuleError("AUTH_REQUIRED", "Login required");
    error.status = 401;
    throw error;
  }
  return actor;
}

export function requireRole(actor, roles) {
  requireUser(actor);
  if (!roles.includes(actor.role)) {
    const error = new RuleError("FORBIDDEN", `This action requires ${roles.join(" or ")} access`);
    error.status = 403;
    throw error;
  }
  return actor;
}
