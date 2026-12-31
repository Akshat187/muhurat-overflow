// Artist/salon verification workflow (PR6). No auto-approval: every step is
// an explicit admin decision or explicit vendor consent/terms acceptance.
// Certificate is not required; proof of work is required.
import { RuleError } from "./rules.js";

export const VERIFICATION_STATES = ["invited", "application_received", "identity_pending",
  "proof_pending", "terms_pending", "verified", "approved_for_listing", "suspended", "rejected"];

// action -> { from: [...states], to, actor: "admin"|"owner" }
export const VERIFICATION_ACTIONS = {
  invite: { from: [], to: "invited", actor: "admin" },
  submit_application: { from: ["invited"], to: "application_received", actor: "owner" },
  request_identity: { from: ["application_received"], to: "identity_pending", actor: "admin" },
  verify_identity: { from: ["identity_pending"], to: "proof_pending", actor: "admin" },
  verify_proof: { from: ["proof_pending"], to: "terms_pending", actor: "admin" },
  verify: { from: ["terms_pending"], to: "verified", actor: "admin" },
  approve_listing: { from: ["verified"], to: "approved_for_listing", actor: "admin" },
  suspend: { from: ["verified", "approved_for_listing"], to: "suspended", actor: "admin" },
  reinstate: { from: ["suspended"], to: "verified", actor: "admin" },
  reject: { from: ["invited", "application_received", "identity_pending", "proof_pending", "terms_pending", "verified", "suspended"], to: "rejected", actor: "admin" },
  reopen: { from: ["rejected"], to: "application_received", actor: "admin" },
};

export function initialVerification({ invited = false, now = new Date() } = {}) {
  const state = invited ? "invited" : "application_received";
  return { state, identityVerifiedAt: null, identityMethod: null, proofVerifiedAt: null,
    termsAcceptedAt: null, termsVersion: null, decidedBy: null, decidedAt: null,
    history: [{ state, action: invited ? "invite" : "submit_application", actorRole: invited ? "admin" : "owner", at: now.toISOString() }] };
}
const hasAdminStep = (v, action) => Array.isArray(v?.history) &&
  v.history.some((h) => h?.action === action && h?.actorRole === "admin");
export function validVerificationRecord(vendor) {
  const v = vendor?.verification;
  return !!v && v.state === "approved_for_listing" &&
    !!v.identityVerifiedAt && !!v.identityMethod && !!v.identityEvidenceRef &&
    !!v.proofVerifiedAt && !!v.proofEvidenceRef &&
    !!v.termsAcceptedAt && !!v.decidedBy && !!v.decidedAt &&
    hasAdminStep(v, "verify_identity") && hasAdminStep(v, "verify_proof") &&
    hasAdminStep(v, "approve_listing");
}
export function ensureVerification(vendor) {
  if (!vendor.verification || !VERIFICATION_STATES.includes(vendor.verification.state)) {
    // Old approved status alone is NOT verification evidence: never infer
    // approved_for_listing. Fail closed, unlisted, pending re-verification.
    const state = vendor.status === "rejected" ? "rejected" : "application_received";
    vendor.verification = { state, identityVerifiedAt: null, identityMethod: null,
      identityEvidenceRef: null, proofVerifiedAt: null, proofEvidenceRef: null,
      termsAcceptedAt: null, termsVersion: null,
      decidedBy: null, decidedAt: null, legacy: true, history: [] };
    if (vendor.status === "approved") vendor.status = "pending";
  } else if (["verified", "approved_for_listing"].includes(vendor.verification.state) &&
      !validVerificationRecord(vendor) &&
      !(vendor.verification.state === "verified" && vendor.verification.identityVerifiedAt &&
        vendor.verification.identityEvidenceRef && vendor.verification.proofVerifiedAt &&
        vendor.verification.proofEvidenceRef && vendor.verification.termsAcceptedAt)) {
    // Claimed verified/listed without a complete independent record:
    // downgrade and clear unverifiable identity/proof claims.
    const v = vendor.verification;
    v.state = "application_received"; v.identityVerifiedAt = null; v.identityMethod = null;
    v.identityEvidenceRef = null; v.proofVerifiedAt = null; v.proofEvidenceRef = null;
    v.decidedBy = null; v.decidedAt = null; v.legacy = true;
    v.history = [...(v.history || []), { state: v.state, action: "invalid_verification_record_downgraded",
      actorRole: "system", at: new Date().toISOString() }].slice(-50);
    if (vendor.status === "approved") vendor.status = "pending";
  }
  return vendor.verification;
}
const fail = (code, message, status = 422) => { throw Object.assign(new RuleError(code, message), { status }); };

export function acceptTerms(vendor, { version = "vendor-terms-v1", now = new Date() } = {}) {
  const v = ensureVerification(vendor);
  vendor.termsAccepted = true;
  v.termsAcceptedAt = now.toISOString(); v.termsVersion = String(version).slice(0, 40);
  delete v.termsAttestedByAdminAt; delete v.termsAttestedBy;
  v.history.push({ state: v.state, action: "accept_terms", actorRole: "owner", at: now.toISOString() });
  return v;
}

export function transitionVerification(vendor, action, actor, input = {}, now = new Date()) {
  const spec = VERIFICATION_ACTIONS[action];
  if (!spec) fail("BAD_VERIFICATION_ACTION", `Unknown verification action: ${action}`);
  const v = ensureVerification(vendor);
  if (spec.actor === "admin" && actor?.role !== "admin")
    fail("FORBIDDEN", "Only an admin can perform this verification step", 403);
  if (spec.actor === "owner" && !(actor && vendor.ownerUserId === actor.id))
    fail("FORBIDDEN", "Only the vendor owner can perform this step", 403);
  if (!spec.from.includes(v.state))
    fail("BAD_VERIFICATION_TRANSITION", `Cannot ${action} from state ${v.state}`, 409);
  if (action === "verify_identity") {
    const method = String(input.method || "").trim();
    if (!method) fail("IDENTITY_METHOD_REQUIRED", "Record how identity was checked (method only, no document numbers)");
    v.identityVerifiedAt = now.toISOString(); v.identityMethod = method.slice(0, 80); v.identityEvidenceRef = String(input.identityEvidenceRef || input.evidenceRef || `admin-step:${actor?.id || "admin"}:${now.toISOString()}`).slice(0, 200);
  }
  if (action === "verify_proof") {
    if (!vendor.proofLink) fail("PROOF_REQUIRED", "Proof of work is required. Certificate is not required, proof of work is required.");
    v.proofVerifiedAt = now.toISOString(); v.proofEvidenceRef = String(input.proofEvidenceRef || input.evidenceRef || vendor.proofLink).slice(0, 500);
  }
  if (action === "verify") {
    if (!v.identityVerifiedAt) fail("IDENTITY_NOT_VERIFIED", "Identity must be verified first");
    if (!v.proofVerifiedAt) fail("PROOF_NOT_VERIFIED", "Proof of work must be verified first");
    if (!v.termsAcceptedAt) fail("TERMS_NOT_ACCEPTED", "Vendor owner must explicitly accept terms first");
  }
  if (action === "approve_listing") {
    if (!v.termsAcceptedAt) fail("TERMS_NOT_ACCEPTED", "Vendor owner must explicitly accept terms before public listing");
    if (vendor.listingConsent !== true || !vendor.listingConsentAt)
      fail("LISTING_CONSENT_REQUIRED", "Explicit listing consent is required before public listing");
    if (!vendor.proofLink) fail("PROOF_REQUIRED", "Proof of work is required. Certificate is not required, proof of work is required.");
  }
  v.state = spec.to; v.decidedBy = actor?.id || null; v.decidedAt = now.toISOString();
  v.history = [...(v.history || []), { state: spec.to, action, actorRole: actor?.role || "owner",
    actorId: actor?.id || null, reason: String(input.reason || "").slice(0, 200) || null, at: now.toISOString() }].slice(-50);
  vendor.status = spec.to === "approved_for_listing" ? "approved"
    : spec.to === "suspended" ? "suspended" : spec.to === "rejected" ? "rejected" : "pending";
  return v;
}
export function publicVerification(vendor, privileged = false) {
  const v = ensureVerification(vendor);
  return privileged
    ? { state: v.state, identityVerified: !!v.identityVerifiedAt, proofVerified: !!v.proofVerifiedAt,
        termsAcceptedAt: v.termsAcceptedAt, history: v.history || [] }
    : { state: v.state === "approved_for_listing" ? "approved_for_listing" : "not_listed" };
}

// Legacy approve/reject endpoint delegates to this workflow — it must not
// bypass identity/proof/terms/consent. Legacy approve NEVER executes
// verify_identity or verify_proof, even when the single request carries
// every evidence field: those are separate staged admin decisions via the
// verification endpoint. Legacy approve only finalises (verify ->
// approve_listing) when staged identity+proof verification is already
// complete. Admin can never attest vendor terms: only the vendor owner
// accepting terms unlocks verified/listing. Without owner terms the vendor
// stops at "terms_pending"; without explicit listing consent it stops at
// "verified", never approved_for_listing.
const stagedVerificationComplete = (v) =>
  !!v.identityVerifiedAt && !!v.identityMethod && !!v.identityEvidenceRef &&
  !!v.proofVerifiedAt && !!v.proofEvidenceRef &&
  hasAdminStep(v, "verify_identity") && hasAdminStep(v, "verify_proof");
export function legacyReviewVerification(vendor, approve, actor, input = {}, now = new Date()) {
  const v = ensureVerification(vendor);
  if (!approve) {
    if (v.state === "approved_for_listing") { transitionVerification(vendor, "suspend", actor, input, now); }
    return transitionVerification(vendor, "reject", actor, input, now);
  }
  if (v.state === "approved_for_listing") return v;
  if (v.state === "rejected") transitionVerification(vendor, "reopen", actor, input, now);
  if (v.state === "suspended") transitionVerification(vendor, "reinstate", actor, input, now);
  if (v.state === "invited") fail("BAD_VERIFICATION_TRANSITION", "Vendor has not submitted an application yet", 409);
  if (v.state === "application_received") transitionVerification(vendor, "request_identity", actor, input, now);
  // Evidence in this request is deliberately ignored for identity/proof:
  // staged verification must already be complete before finalising.
  if (v.state === "identity_pending" || v.state === "proof_pending" ||
      ((v.state === "terms_pending" || v.state === "verified") && !stagedVerificationComplete(v))) {
    vendor.status = "pending"; return v;
  }
  if (v.state === "terms_pending") {
    delete v.termsAttestedByAdminAt; delete v.termsAttestedBy;
    if (!v.termsAcceptedAt) { vendor.status = "pending"; return v; }
    transitionVerification(vendor, "verify", actor, input, now);
  }
  if (v.state === "verified" && vendor.listingConsent === true && vendor.listingConsentAt)
    transitionVerification(vendor, "approve_listing", actor, input, now);
  else if (v.state === "verified") vendor.status = "approved"; // bookable, not publicly listed
  return v;
}
