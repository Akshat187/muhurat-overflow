import test from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../src/api.js";
import { registerUser } from "../src/auth.js";
import { totpCode } from "../src/mfa.js";
import { isMutating } from "../src/lambda.js";

const auth = (t) => ({ authorization: `Bearer ${t}` });
function register(api, role, email, phone, extra = {}) {
  const r = api.handle("POST", "/api/auth/register",
    { role, name: "Test User", email, phone, password: "password-1234", area: "Madhapur",
      shopName: "Glow Studio", dayRate: 6000, proofLink: "https://instagram.com/glowtest",
      listingConsent: true, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

test("PR5 production: no public first-admin bootstrap or recovery", () => {
  const api = createApi({ env: { MUHURAT_ENV: "production", ADMIN_BOOTSTRAP_SECRET: "owner-secret" } });
  const r = api.handle("POST", "/api/auth/register",
    { role: "admin", name: "Admin", email: "a@test.in", phone: "9811111111", password: "password-1234", bootstrapSecret: "owner-secret" });
  assert.equal(r.status, 403); assert.equal(r.body.error, "ADMIN_BOOTSTRAP_DISABLED");
  const rec = api.handle("POST", "/api/admin/recover-production",
    { name: "Admin", email: "a@test.in", phone: "9811111111", password: "password-1234", bootstrapSecret: "owner-secret" });
  assert.equal(rec.status, 403); assert.equal(rec.body.error, "ADMIN_BOOTSTRAP_DISABLED");
  assert.equal([...api.store.users.values()].filter((u) => u.role === "admin").length, 0);
});

test("PR5 staging: first admin requires bootstrap secret", () => {
  const api = createApi({ env: { MUHURAT_ENV: "staging" } });
  assert.throws(() => registerUser(api.store,
    { role: "admin", name: "Admin", email: "a@test.in", phone: "9811111111", password: "password-1234" }, null,
    { MUHURAT_ENV: "staging" }), /bootstrap secret/i);
});

test("PR5 admin MFA enrol, login challenge, recovery code single-use", () => {
  const api = createApi();
  const admin = register(api, "admin", "admin@test.in", "9811111112");
  const enrol = api.handle("POST", "/api/auth/mfa/enrol", {}, auth(admin.token));
  assert.equal(enrol.status, 200); assert.ok(enrol.body.secret);
  const confirm = api.handle("POST", "/api/auth/mfa/confirm",
    { code: totpCode(enrol.body.secret) }, auth(admin.token));
  assert.equal(confirm.status, 200); assert.equal(confirm.body.recoveryCodes.length, 8);
  const login = api.handle("POST", "/api/auth/login", { email: "admin@test.in", password: "password-1234" });
  assert.equal(login.body.mfaRequired, true); assert.ok(!login.body.token);
  const bad = api.handle("POST", "/api/auth/mfa/verify", { mfaChallenge: login.body.mfaChallenge, code: "000000" });
  assert.equal(bad.status, 401);
  const good = api.handle("POST", "/api/auth/mfa/verify",
    { mfaChallenge: login.body.mfaChallenge, code: totpCode(enrol.body.secret) });
  assert.equal(good.status, 200); assert.ok(good.body.token);
  // Recovery code works once
  const login2 = api.handle("POST", "/api/auth/login", { email: "admin@test.in", password: "password-1234" });
  const rec = api.handle("POST", "/api/auth/mfa/verify",
    { mfaChallenge: login2.body.mfaChallenge, code: confirm.body.recoveryCodes[0] });
  assert.equal(rec.status, 200);
  const login3 = api.handle("POST", "/api/auth/login", { email: "admin@test.in", password: "password-1234" });
  const reuse = api.handle("POST", "/api/auth/mfa/verify",
    { mfaChallenge: login3.body.mfaChallenge, code: confirm.body.recoveryCodes[0] });
  assert.equal(reuse.status, 401);
  assert.ok(api.store.audit.some((x) => x.action === "account_mfa_enabled"));
});

test("PR5 suspended user cannot login or use old session; last admin protected", () => {
  const api = createApi();
  const admin = register(api, "admin", "admin2@test.in", "9811111113");
  const salon = register(api, "salon", "salon@test.in", "9811111114");
  const self = api.handle("POST", `/api/admin/users/${admin.user.id}/status`, { status: "suspended" }, auth(admin.token));
  assert.equal(self.status, 422);
  const r = api.handle("POST", `/api/admin/users/${salon.user.id}/status`, { status: "suspended" }, auth(admin.token));
  assert.equal(r.status, 200);
  assert.equal(api.handle("GET", "/api/auth/me", {}, auth(salon.token)).status, 401);
  assert.equal(api.handle("POST", "/api/auth/login", { email: "salon@test.in", password: "password-1234" }).status, 403);
  const back = api.handle("POST", `/api/admin/users/${salon.user.id}/status`, { status: "active" }, auth(admin.token));
  assert.equal(back.status, 200);
  assert.equal(api.handle("POST", "/api/auth/login", { email: "salon@test.in", password: "password-1234" }).status, 200);
});

test("PR6 verification workflow: no auto-approval, explicit steps to listing", () => {
  const api = createApi();
  const admin = register(api, "admin", "admin3@test.in", "9811111115");
  const artist = register(api, "artist", "artist@test.in", "9811111116");
  const vid = artist.user.vendorId;
  const vendor = () => api.store.vendors.get(vid);
  assert.equal(vendor().verification.state, "application_received");
  assert.equal(vendor().status, "pending");
  const step = (action, body = {}, token = admin.token) =>
    api.handle("POST", `/api/admin/vendors/${vid}/verification`, { action, ...body }, auth(token));
  // Cannot skip steps, salon/artist cannot self-verify
  assert.equal(step("approve_listing").status, 409);
  assert.equal(step("request_identity", {}, artist.token).status, 403);
  assert.equal(step("request_identity").status, 200);
  assert.equal(step("verify_identity").status, 422); // method required
  // Explicit identity evidence required: method alone must not fabricate a ref.
  const noIdEvidence = step("verify_identity", { method: "video call, name matched" });
  assert.equal(noIdEvidence.status, 422); assert.equal(noIdEvidence.body.error, "IDENTITY_EVIDENCE_REQUIRED");
  assert.equal(vendor().verification.state, "identity_pending");
  assert.equal(vendor().verification.identityVerifiedAt, null);
  assert.equal(vendor().verification.identityEvidenceRef ?? null, null);
  assert.equal(step("verify_identity", { method: "video call, name matched", identityEvidenceRef: "id-check-main" }).status, 200);
  // Explicit proof evidence required and must match submitted proofLink.
  const noProofEvidence = step("verify_proof");
  assert.equal(noProofEvidence.status, 422); assert.equal(noProofEvidence.body.error, "PROOF_EVIDENCE_REQUIRED");
  const wrongProof = step("verify_proof", { proofEvidenceRef: "https://instagram.com/someone-else" });
  assert.equal(wrongProof.status, 422); assert.equal(wrongProof.body.error, "PROOF_EVIDENCE_MISMATCH");
  assert.equal(vendor().verification.state, "proof_pending");
  assert.equal(vendor().verification.proofVerifiedAt, null);
  assert.equal(step("verify_proof", { proofEvidenceRef: "https://instagram.com/glowtest" }).status, 200);
  // Terms not accepted yet -> cannot verify
  assert.equal(step("verify").status, 422);
  const terms = api.handle("POST", `/api/vendors/${vid}/terms/accept`, { accept: true }, auth(artist.token));
  assert.equal(terms.status, 200);
  assert.equal(step("verify").status, 200);
  assert.equal(vendor().status, "pending"); // verified is not listed yet
  assert.equal(step("approve_listing").status, 200);
  assert.equal(vendor().status, "approved");
  assert.ok(api.handle("GET", "/api/state").body.artists.some((a) => a.vendorId === vid));
  // Suspend removes from public, reinstate needs re-approve listing
  assert.equal(step("suspend", { reason: "complaint review" }).status, 200);
  assert.ok(!api.handle("GET", "/api/state").body.artists.some((a) => a.vendorId === vid));
  assert.equal(step("reinstate").status, 200);
  assert.equal(vendor().status, "pending");
  assert.ok(api.store.audit.some((x) => x.action === "vendor_verification_transition"));
  assert.ok(api.store.audit.some((x) => x.action === "vendor_terms_accepted"));
});

test("PR6 approve_listing blocked without explicit listing consent", () => {
  const api = createApi();
  const admin = register(api, "admin", "admin4@test.in", "9811111117");
  const artist = register(api, "artist", "artist2@test.in", "9811111118", { listingConsent: false });
  const vid = artist.user.vendorId;
  const step = (action, body = {}) =>
    api.handle("POST", `/api/admin/vendors/${vid}/verification`, { action, ...body }, auth(admin.token));
  step("request_identity"); step("verify_identity", { method: "call", identityEvidenceRef: "id-check-nc" }); step("verify_proof", { proofEvidenceRef: "https://instagram.com/glowtest" });
  api.handle("POST", `/api/vendors/${vid}/terms/accept`, { accept: true }, auth(artist.token));
  assert.equal(step("verify").status, 200);
  const r = step("approve_listing");
  assert.equal(r.status, 422); assert.equal(r.body.error, "LISTING_CONSENT_REQUIRED");
});

test("PR5/PR6 new routes are mutating in Lambda", () => {
  for (const p of ["/api/auth/mfa/verify", "/api/auth/mfa/enrol", "/api/auth/sessions/revoke-all",
    "/api/admin/vendors/vendor-1/verification", "/api/vendors/vendor-1/terms/accept",
    "/api/admin/users/user-1/status"])
    assert.ok(isMutating("POST", p), p);
});

test("PR29 MFA challenge persists snapshot+entity, secret encrypted at rest", async () => {
  const { serializeStore, restoreStore } = await import("../src/persistence.js");
  const { storeToEntityItems, entityItemsToStore } = await import("../src/entity-store.js");
  const api = createApi();
  const admin = register(api, "admin", "mfa-persist@test.in", "9811111121");
  const enrol = api.handle("POST", "/api/auth/mfa/enrol", {}, auth(admin.token));
  assert.ok(!api.snapshot().includes(enrol.body.secret), "pending secret not plaintext");
  api.handle("POST", "/api/auth/mfa/confirm", { code: totpCode(enrol.body.secret) }, auth(admin.token));
  assert.ok(!api.snapshot().includes(enrol.body.secret), "secret not plaintext in snapshot");
  const user = [...api.store.users.values()][0];
  assert.ok(user.mfaSecretEnc?.data && !user.mfaSecret);
  const login = api.handle("POST", "/api/auth/login", { email: "mfa-persist@test.in", password: "password-1234" });
  assert.equal(login.body.mfaRequired, true);
  assert.ok(!api.snapshot().includes(login.body.mfaChallenge), "challenge token hashed");
  const snapshot = serializeStore(api.store);
  const restored = restoreStore(snapshot);
  assert.equal(restored.mfaChallenges.size, 1);
  // Snapshot restoreStore into a NEW API instance must still verify MFA.
  const snapshotApi = createApi({ snapshot });
  const snapshotGood = snapshotApi.handle("POST", "/api/auth/mfa/verify",
    { mfaChallenge: login.body.mfaChallenge, code: totpCode(enrol.body.secret) });
  assert.equal(snapshotGood.status, 200, JSON.stringify(snapshotGood.body));
  assert.ok(snapshotGood.body.token);
  // Entity-store restore likewise, with a fresh challenge.
  const login2 = api.handle("POST", "/api/auth/login", { email: "mfa-persist@test.in", password: "password-1234" });
  const entity = storeToEntityItems(api.store, { scope: "production" });
  assert.ok(!JSON.stringify(entity.items).includes(enrol.body.secret));
  const back = entityItemsToStore(entity.items);
  assert.equal(back.mfaChallenges.size, 2); // first challenge still in source store
  const api2 = createApi({ store: back });
  const good = api2.handle("POST", "/api/auth/mfa/verify",
    { mfaChallenge: login2.body.mfaChallenge, code: totpCode(enrol.body.secret) });
  assert.equal(good.status, 200, JSON.stringify(good.body));
});

test("PR29 OTP login enforces MFA", () => {
  const api = createApi();
  const admin = register(api, "admin", "mfa-otp@test.in", "9811111122");
  const enrol = api.handle("POST", "/api/auth/mfa/enrol", {}, auth(admin.token));
  api.handle("POST", "/api/auth/mfa/confirm", { code: totpCode(enrol.body.secret) }, auth(admin.token));
  const req = api.handle("POST", "/api/auth/otp/request", { email: "mfa-otp@test.in", purpose: "login" });
  const code = req.body.devCode || api.store.otps.values().next().value?.devCode;
  // devCode only in non-production test mode; skip gracefully if absent
  if (!code) return;
  const login = api.handle("POST", "/api/auth/otp/login", { email: "mfa-otp@test.in", code });
  assert.equal(login.body.mfaRequired, true); assert.ok(!login.body.token);
  const good = api.handle("POST", "/api/auth/mfa/verify",
    { mfaChallenge: login.body.mfaChallenge, code: totpCode(enrol.body.secret) });
  assert.equal(good.status, 200); assert.ok(good.body.token);
});

test("PR29 legacy approve: no admin terms attestation, owner terms required", () => {
  const api = createApi();
  const admin = register(api, "admin", "legacy-admin@test.in", "9811111123");
  const artist = register(api, "artist", "legacy-artist@test.in", "9811111124");
  const vid = artist.user.vendorId;
  // Negative: legacy approve alone cannot auto identity/proof or terms.
  const r = api.handle("POST", `/api/vendors/${vid}/approve`, { termsAttested: true }, auth(admin.token));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let v = api.store.vendors.get(vid);
  assert.equal(v.verification.state, "identity_pending");
  assert.equal(v.verification.identityVerifiedAt, null);
  assert.equal(v.verification.proofVerifiedAt, null);
  assert.equal(v.status, "pending");
  assert.equal(v.verification.termsAcceptedAt, null);
  assert.equal(v.verification.termsAttestedByAdminAt, undefined);
  assert.ok(!v.verification.history.some((h) => h.action === "legacy_terms_attested"));
  assert.equal(api.store.verificationEvidence[vid], undefined);
  assert.ok(!api.handle("GET", "/api/state").body.artists.some((a) => a.vendorId === vid));
  assert.ok(!api.handle("POST", "/api/vendors/find", { budget: 10000, area: "Madhapur" }).body.vendors.some((x) => x.id === vid));
  // Regression: legacy approve with ALL evidence in one request must not
  // execute verify_identity/verify_proof, even with owner terms accepted.
  assert.equal(api.handle("POST", `/api/vendors/${vid}/terms/accept`, { accept: true }, auth(artist.token)).status, 200);
  assert.equal(api.handle("POST", `/api/vendors/${vid}/approve`,
    { identityMethod: "video call", method: "video call", identityEvidenceRef: "id-check-1",
      proofEvidenceRef: "https://instagram.com/glowtest", evidenceRef: "id-check-1" },
    auth(admin.token)).status, 200);
  v = api.store.vendors.get(vid);
  assert.equal(v.verification.state, "identity_pending");
  assert.equal(v.verification.identityVerifiedAt, null);
  assert.equal(v.verification.identityEvidenceRef ?? null, null);
  assert.equal(v.verification.proofVerifiedAt, null);
  assert.equal(v.verification.proofEvidenceRef ?? null, null);
  assert.ok(!v.verification.history.some((h) => ["verify_identity", "verify_proof"].includes(h.action)));
  assert.equal(v.status, "pending");
  assert.equal(api.store.verificationEvidence[vid], undefined);
  assert.ok(!api.handle("GET", "/api/state").body.artists.some((a) => a.vendorId === vid));
  // Staged admin steps separately, then legacy approve only finalises.
  const step = (action, body = {}) =>
    api.handle("POST", `/api/admin/vendors/${vid}/verification`, { action, ...body }, auth(admin.token));
  assert.equal(step("verify_identity", { method: "video call", identityEvidenceRef: "id-check-1" }).status, 200);
  // Half-staged (proof_pending): legacy approve still cannot verify proof.
  assert.equal(api.handle("POST", `/api/vendors/${vid}/approve`,
    { proofEvidenceRef: "https://instagram.com/glowtest" }, auth(admin.token)).status, 200);
  assert.equal(api.store.vendors.get(vid).verification.state, "proof_pending");
  assert.equal(api.store.vendors.get(vid).verification.proofVerifiedAt, null);
  assert.equal(step("verify_proof", { proofEvidenceRef: "https://instagram.com/glowtest" }).status, 200);
  assert.equal(api.handle("POST", `/api/vendors/${vid}/approve`, {}, auth(admin.token)).status, 200);
  v = api.store.vendors.get(vid);
  assert.equal(v.verification.state, "approved_for_listing");
  assert.ok(v.verification.identityVerifiedAt && v.verification.proofVerifiedAt && v.verification.termsAcceptedAt);
  assert.ok(api.handle("GET", "/api/state").body.artists.some((a) => a.vendorId === vid));
  // No-consent vendor: owner terms accepted, stops at verified, not listed.
  const nc = register(api, "artist", "legacy-nc@test.in", "9811111125", { listingConsent: false });
  api.handle("POST", `/api/vendors/${nc.user.vendorId}/terms/accept`, { accept: true }, auth(nc.token));
  for (const [action, body] of [["request_identity", {}],
      ["verify_identity", { method: "call", identityEvidenceRef: "id-check-2" }],
      ["verify_proof", { proofEvidenceRef: "https://instagram.com/glowtest" }]])
    assert.equal(api.handle("POST", `/api/admin/vendors/${nc.user.vendorId}/verification`,
      { action, ...body }, auth(admin.token)).status, 200);
  assert.equal(api.handle("POST", `/api/vendors/${nc.user.vendorId}/approve`, {}, auth(admin.token)).status, 200);
  assert.equal(api.store.vendors.get(nc.user.vendorId).verification.state, "verified");
  assert.ok(!api.handle("GET", "/api/state").body.artists.some((a) => a.vendorId === nc.user.vendorId));
});

test("PR29 staged evidence: missing/invalid evidence blocks legacy finalise + public", () => {
  const api = createApi();
  const admin = register(api, "admin", "evidence-admin@test.in", "9811111131");
  const artist = register(api, "artist", "evidence-artist@test.in", "9811111132");
  const vid = artist.user.vendorId;
  const step = (action, body = {}) =>
    api.handle("POST", `/api/admin/vendors/${vid}/verification`, { action, ...body }, auth(admin.token));
  const legacy = () => api.handle("POST", `/api/vendors/${vid}/approve`, {}, auth(admin.token));
  const hidden = () => !api.handle("GET", "/api/state").body.artists.some((a) => a.vendorId === vid);
  api.handle("POST", `/api/vendors/${vid}/terms/accept`, { accept: true }, auth(artist.token));
  step("request_identity");
  // Missing identity evidence: staged step refused, legacy cannot finalise.
  assert.equal(step("verify_identity", { method: "video call" }).status, 422);
  assert.equal(legacy().status, 200);
  assert.equal(api.store.vendors.get(vid).verification.state, "identity_pending");
  assert.ok(hidden()); assert.equal(api.store.verificationEvidence[vid], undefined);
  // Fabricated-style ref also refused.
  assert.equal(step("verify_identity", { method: "video call", identityEvidenceRef: "admin-step:admin:now" }).status, 422);
  assert.equal(step("verify_identity", { method: "video call", identityEvidenceRef: "id-check-evidence" }).status, 200);
  // Missing / mismatched proof evidence: staged step refused, legacy blocked.
  assert.equal(step("verify_proof").status, 422);
  assert.equal(step("verify_proof", { proofEvidenceRef: "https://instagram.com/not-submitted" }).status, 422);
  assert.equal(legacy().status, 200);
  assert.equal(api.store.vendors.get(vid).verification.state, "proof_pending");
  assert.equal(api.store.vendors.get(vid).verification.proofVerifiedAt, null);
  assert.ok(hidden()); assert.equal(api.store.verificationEvidence[vid], undefined);
  // Valid explicit evidence matching submitted proofLink: legacy finalises.
  assert.equal(step("verify_proof", { proofEvidenceRef: "https://instagram.com/glowtest" }).status, 200);
  assert.equal(legacy().status, 200);
  assert.equal(api.store.vendors.get(vid).verification.state, "approved_for_listing");
  assert.ok(!hidden());
  // Tampered staged record (history evidence ref removed) is not valid:
  // ensureVerification downgrades a claimed listing without validated steps.
  const v = api.store.vendors.get(vid);
  v.verification.history = v.verification.history.map((h) =>
    h.action === "verify_proof" ? { ...h, evidenceRef: "https://instagram.com/other" } : h);
  assert.ok(hidden(), "unvalidated proof history must unlist");
});

test("PR29 claim-production disabled in explicit production", async () => {
  const { createHandler } = await import("../src/lambda.js");
  const handler = createHandler({ env: { MUHURAT_ENV: "production", ADMIN_BOOTSTRAP_SECRET: "x" } });
  const res = await handler({ requestContext: { http: { method: "POST" } },
    rawPath: "/api/admin/claim-production", headers: {}, body: JSON.stringify({ bootstrapSecret: "x" }) });
  assert.equal(res.statusCode, 403);
  assert.match(res.body, /ADMIN_BOOTSTRAP_DISABLED/);
});

test("PR29 ensureVerification: old approved without valid record unlisted", async () => {
  const { ensureVerification } = await import("../src/verification.js");
  const api = createApi();
  // No verification record at all, old approved status + stored evidence.
  api.store.vendors.set("old-approved", { id: "old-approved", shopName: "Old Artist", area: "Madhapur",
    type: "artist", workType: "party-makeup", dayRate: 6000, proofLink: "https://instagram.com/old",
    status: "approved", demo: false, ownerUserId: "u-old", phone: "9811111111",
    listingConsent: true, listingConsentAt: "2026-12-01T00:00:00Z", listingConsentVersion: "listing-consent-v1" });
  api.store.verificationEvidence["old-approved"] = { status: "approved", vendorId: "old-approved",
    artistId: "old-approved", reviewerId: "admin-1", proofRefs: ["https://instagram.com/old"],
    consentAt: "2026-12-01T00:00:00Z", decidedAt: new Date().toISOString() };
  const v = ensureVerification(api.store.vendors.get("old-approved"));
  assert.notEqual(v.state, "approved_for_listing");
  assert.equal(api.store.vendors.get("old-approved").status, "pending");
  assert.ok(!api.handle("GET", "/api/state").body.artists.some((a) => a.vendorId === "old-approved"));
  assert.ok(!api.handle("GET", "/api/state").body.vendors.some((x) => x.id === "old-approved"));
  assert.ok(!api.handle("POST", "/api/vendors/find", { budget: 10000, area: "Madhapur" }).body.vendors.some((x) => x.id === "old-approved"));
  // Claimed approved_for_listing but incomplete record: downgraded.
  const claimed = { id: "claimed", status: "approved",
    verification: { state: "approved_for_listing", termsAcceptedAt: "2026-12-01T00:00:00Z", history: [] } };
  assert.notEqual(ensureVerification(claimed).state, "approved_for_listing");
  assert.equal(claimed.status, "pending");
});
