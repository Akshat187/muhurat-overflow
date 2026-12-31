// TOTP MFA (RFC 6238) for admin accounts. Secrets are generated server-side,
// shown once at enrolment, and never returned again. Recovery codes are
// stored only as SHA-256 hashes and are single-use.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { resolveEnvironment } from "./config.js";
import { RuleError } from "./rules.js";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32Encode(buf) {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(str) {
  const clean = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, value = 0; const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export function totpCode(secretBase32, now = new Date(), stepSeconds = 30) {
  const counter = Math.floor(now.getTime() / 1000 / stepSeconds);
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", base32Decode(secretBase32)).update(msg).digest();
  const offset = digest[digest.length - 1] & 15;
  const code = ((digest[offset] & 127) << 24) | (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) | digest[offset + 3];
  return String(code % 1000000).padStart(6, "0");
}
export function verifyTotp(secretBase32, code, now = new Date(), window = 1) {
  const given = String(code || "").trim();
  if (!/^\d{6}$/.test(given) || !secretBase32) return false;
  for (let drift = -window; drift <= window; drift++) {
    const candidate = totpCode(secretBase32, new Date(now.getTime() + drift * 30000));
    if (timingSafeEqual(Buffer.from(candidate), Buffer.from(given))) return true;
  }
  return false;
}
const hashCode = (code) => createHash("sha256").update(String(code).trim().toUpperCase()).digest("hex");


// TOTP secrets encrypted at rest (AES-256-GCM). Key: MFA_ENCRYPTION_KEY
// (32-byte base64 or 64-char hex) required in explicit staging/production;
// legacy pilot derives a local key so plaintext never persists either way.
function mfaKey(env = process.env) {
  const raw = String(env.MFA_ENCRYPTION_KEY || "").trim();
  if (raw) {
    const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
    if (key.length !== 32) throw Object.assign(new RuleError("MFA_KEY_INVALID", "MFA_ENCRYPTION_KEY must be 32 bytes (base64 or hex)"), { status: 503 });
    return key;
  }
  const environment = resolveEnvironment(env);
  if (environment.explicit && environment.valid && environment.name !== "development")
    throw Object.assign(new RuleError("MFA_KEY_REQUIRED", "Set MFA_ENCRYPTION_KEY before MFA enrolment in staging/production"), { status: 503 });
  return createHash("sha256").update("muhurat-mfa-legacy:" + (env.ADMIN_BOOTSTRAP_SECRET || "local-dev")).digest();
}
export function encryptMfaSecret(secret, env = process.env) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", mfaKey(env), iv);
  const data = Buffer.concat([cipher.update(String(secret), "utf8"), cipher.final()]);
  return { v: 1, alg: "aes-256-gcm", iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}
export function decryptMfaSecret(record, env = process.env) {
  if (!record?.data) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", mfaKey(env), Buffer.from(record.iv, "base64"));
    decipher.setAuthTag(Buffer.from(record.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(record.data, "base64")), decipher.final()]).toString("utf8");
  } catch { return null; }
}
const plainSecret = (user, env) => decryptMfaSecret(user?.mfaSecretEnc, env) || user?.mfaSecret || null;
const plainPending = (user, env) => decryptMfaSecret(user?.mfaPendingSecretEnc, env) || user?.mfaPendingSecret || null;
export function startMfaEnrolment(user, env = process.env) {
  const secret = base32Encode(randomBytes(20));
  user.mfaPendingSecretEnc = encryptMfaSecret(secret, env); delete user.mfaPendingSecret;
  return { secret, otpauthUrl: `otpauth://totp/Muhurat:${encodeURIComponent(user.email)}?secret=${secret}&issuer=Muhurat&period=30&digits=6` };
}
export function confirmMfaEnrolment(user, code, now = new Date(), env = process.env) {
  const pending = plainPending(user, env);
  if (!pending) throw Object.assign(new RuleError("MFA_NOT_STARTED", "Start MFA enrolment first"), { status: 422 });
  if (!verifyTotp(pending, code, now))
    throw Object.assign(new RuleError("MFA_BAD_CODE", "Invalid authenticator code"), { status: 401 });
  user.mfaSecretEnc = encryptMfaSecret(pending, env); delete user.mfaSecret; delete user.mfaPendingSecret; delete user.mfaPendingSecretEnc;
  user.mfaEnabledAt = now.toISOString();
  const recoveryCodes = Array.from({ length: 8 }, () =>
    base32Encode(randomBytes(5)).slice(0, 8).replace(/(.{4})(.{4})/, "$1-$2"));
  user.mfaRecoveryHashes = recoveryCodes.map(hashCode);
  return { recoveryCodes };
}
export function verifyMfa(user, code, now = new Date(), env = process.env) {
  const secret = plainSecret(user, env);
  if (!secret) return false;
  if (verifyTotp(secret, code, now)) { if (user.mfaSecret) { user.mfaSecretEnc = encryptMfaSecret(secret, env); delete user.mfaSecret; } return true; }
  const hash = hashCode(code || "");
  const idx = (user.mfaRecoveryHashes || []).indexOf(hash);
  if (idx >= 0) { user.mfaRecoveryHashes.splice(idx, 1); return true; }
  return false;
}
export function disableMfa(user, code, now = new Date(), env = process.env) {
  if (!verifyMfa(user, code, now, env))
    throw Object.assign(new RuleError("MFA_BAD_CODE", "Invalid authenticator or recovery code"), { status: 401 });
  delete user.mfaSecret; delete user.mfaSecretEnc; delete user.mfaPendingSecret; delete user.mfaPendingSecretEnc;
  delete user.mfaEnabledAt; delete user.mfaRecoveryHashes;
  return { mfaEnabled: false };
}
export const mfaEnabled = (user) => !!(user?.mfaSecretEnc?.data || user?.mfaSecret);
