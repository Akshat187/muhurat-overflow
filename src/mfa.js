// TOTP MFA (RFC 6238) for admin accounts. Secrets are generated server-side,
// shown once at enrolment, and never returned again. Recovery codes are
// stored only as SHA-256 hashes and are single-use.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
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

export function startMfaEnrolment(user) {
  const secret = base32Encode(randomBytes(20));
  user.mfaPendingSecret = secret;
  return { secret, otpauthUrl: `otpauth://totp/Muhurat:${encodeURIComponent(user.email)}?secret=${secret}&issuer=Muhurat&period=30&digits=6` };
}
export function confirmMfaEnrolment(user, code, now = new Date()) {
  if (!user.mfaPendingSecret) throw Object.assign(new RuleError("MFA_NOT_STARTED", "Start MFA enrolment first"), { status: 422 });
  if (!verifyTotp(user.mfaPendingSecret, code, now))
    throw Object.assign(new RuleError("MFA_BAD_CODE", "Invalid authenticator code"), { status: 401 });
  user.mfaSecret = user.mfaPendingSecret; delete user.mfaPendingSecret;
  user.mfaEnabledAt = now.toISOString();
  const recoveryCodes = Array.from({ length: 8 }, () =>
    base32Encode(randomBytes(5)).slice(0, 8).replace(/(.{4})(.{4})/, "$1-$2"));
  user.mfaRecoveryHashes = recoveryCodes.map(hashCode);
  return { recoveryCodes };
}
export function verifyMfa(user, code, now = new Date()) {
  if (!user?.mfaSecret) return false;
  if (verifyTotp(user.mfaSecret, code, now)) return true;
  const hash = hashCode(code || "");
  const idx = (user.mfaRecoveryHashes || []).indexOf(hash);
  if (idx >= 0) { user.mfaRecoveryHashes.splice(idx, 1); return true; }
  return false;
}
export function disableMfa(user, code, now = new Date()) {
  if (!verifyMfa(user, code, now))
    throw Object.assign(new RuleError("MFA_BAD_CODE", "Invalid authenticator or recovery code"), { status: 401 });
  delete user.mfaSecret; delete user.mfaPendingSecret;
  delete user.mfaEnabledAt; delete user.mfaRecoveryHashes;
  return { mfaEnabled: false };
}
export const mfaEnabled = (user) => !!user?.mfaSecret;
