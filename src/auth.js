// Production accounts for the Hyderabad pilot.
//
// Passwords are never stored. Each account stores a random salt and a
// scrypt digest. Browser session tokens are also never stored in plain text:
// DynamoDB snapshots contain only the SHA-256 hash and expiry of each token.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { RuleError, joinVendor } from "./rules.js";

export const ROLES = new Set(["salon", "artist", "admin"]);
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function ensureAuthStore(store) {
  store.users ||= new Map();
  store.sessions ||= new Map();
  store.audit ||= [];
  store.userSeq ||= 0;
  return store;
}

export function audit(store, actor, action, target = null, details = {}) {
  ensureAuthStore(store);
  const entry = {
    seq: store.audit.length + 1,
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
    phoneMasked: user.phone ? "••••••" + user.phone.slice(-4) : "—",
    role: user.role,
    area: user.area || "Hyderabad",
    city: "Hyderabad",
    vendorId: user.vendorId || null,
    vendorStatus: vendor?.status || null,
    artistId: user.role === "artist" ? user.id : null,
    createdAt: user.createdAt, whatsappOptIn: !!user.whatsappOptIn, phoneVerified: !!user.phoneVerifiedAt,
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
    if (user.phone === data.phone) throw new RuleError("PHONE_EXISTS", "An account with this phone already exists");
  }
  const hasAdmin = [...store.users.values()].some((u) => u.role === "admin");
  if (data.role === "admin" && hasAdmin && actor?.role !== "admin") {
    audit(store, actor, "admin_bootstrap_rejected", null, { reason: "closed" });
    const e = new RuleError("ADMIN_BOOTSTRAP_CLOSED", "Admin bootstrap is closed. Admin accounts can only be created by an existing admin");
    e.status = 403; throw e;
  }
  // Optional first-admin protection: when ADMIN_BOOTSTRAP_SECRET is set in
  // Lambda env, claiming the first admin also needs that secret (entered by
  // Akshat in the form, never stored/logged). Unset = legacy first-admin flow.
  if (data.role === "admin" && !hasAdmin && env.ADMIN_BOOTSTRAP_SECRET &&
      !secretMatches(input.bootstrapSecret, env.ADMIN_BOOTSTRAP_SECRET)) {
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
    city: "Hyderabad",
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
        dayRate: Number(input.dayRate || (data.role === "artist" ? 4500 : 6000)),
        proofLink: clean(input.proofLink, 300),
        ownerUserId: id,
      });
      user.vendorId = vendor.id;
      const storedVendor = store.vendors.get(vendor.id);
      storedVendor.ownerUserId = id;
      storedVendor.city = "Hyderabad";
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

const tokenHash = (token) => createHash("sha256").update(String(token)).digest("hex");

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

export function loginUser(store, input, now = new Date()) {
  ensureAuthStore(store);
  const email = emailOf(input?.email);
  const user = [...store.users.values()].find((u) => u.email === email);
  // Run scrypt against a dummy record for unknown emails too, so response
  // timing does not reveal whether an account exists.
  const record = user?.password || hashPassword("dummy-password", "00".repeat(16));
  const ok = verifyPassword(input?.password || "", record);
  if (!user || !ok) {
    audit(store, null, "account_login_failed", null, { emailDomain: email.split("@")[1] || null });
    const error = new RuleError("BAD_CREDENTIALS", "Email or password is incorrect");
    error.status = 401;
    throw error;
  }
  const session = createSession(store, user, now);
  return { user, ...session };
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
  return store.users.get(session.userId) || null;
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
