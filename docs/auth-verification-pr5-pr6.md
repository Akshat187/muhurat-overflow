# PR5 Auth Hardening + PR6 Artist Verification

## PR5
- Admin TOTP MFA (RFC 6238): `POST /api/auth/mfa/enrol` (admin, secret shown once),
  `/confirm` returns 8 single-use recovery codes (stored hashed), `/disable`
  requires a valid code. Login for MFA admins returns `mfaRequired` +
  5-minute challenge; `POST /api/auth/mfa/verify` completes login.
  Challenge locks after 5 failed attempts; MFA routes rate-limited.
- No public first-admin bootstrap in explicit production:
  register-admin and recover-production return 403
  `ADMIN_BOOTSTRAP_DISABLED` when `MUHURAT_ENV=production`, even with the
  bootstrap secret. First production admin is created out-of-band by the
  operator. Explicit staging requires `ADMIN_BOOTSTRAP_SECRET`.
  Legacy unset-env pilot behaviour unchanged.
- Suspended accounts: admin `POST /api/admin/users/:id/status`
  (active/suspended), sessions revoked on suspend, login/session blocked,
  self-suspend and last-admin suspend refused. Audit logged.
- `POST /api/auth/sessions/revoke-all` revokes own sessions.
- Role/ownership checks unchanged and extended (`requireOwnership`);
  rate-limit buckets added: mfa, adminAction, verificationReview.

## PR6
Verification states: invited → application_received → identity_pending →
proof_pending → terms_pending → verified → approved_for_listing, plus
suspended/rejected/reopen. No auto-approval; each transition is an explicit
admin action via `POST /api/admin/vendors/:id/verification`
(request_identity, verify_identity with method note + explicit
identityEvidenceRef — no document numbers stored, never fabricated,
verify_proof with explicit proofEvidenceRef exactly matching the
vendor-submitted proofLink, verify, approve_listing, suspend, reinstate,
reject, reopen), audited as `vendor_verification_transition`.
Owner accepts terms explicitly via `POST /api/vendors/:id/terms/accept`.
Staged identity/proof evidence refs are recorded in the admin history;
`verify`, `approve_listing` and legacy-approve finalisation all require
that validated staged record (missing/mismatched evidence blocks listing).
`verify` requires identity + proof + terms. `approve_listing` additionally
requires explicit listing consent and proof of work.
Certificate not required, proof of work is required.
Verified ≠ listed: vendor stays pending/hidden until approve_listing.
Suspend removes public listing and evidence; reinstate returns to verified
(re-approve listing required).

Rollback: revert PR. No migration, provider, cloud or flag change.
Mehndi/providers remain OFF; pooling and classical UI preserved.

PR29 fixes: MFA challenges persisted (snapshot + MFA_CHALLENGE entity, hashed);
OTP login enforces MFA; legacy vendor approve delegates to verification; admin cannot attest owner terms — without owner terms acceptance it stops at terms_pending, never approved_for_listing
workflow; TOTP secrets AES-256-GCM encrypted at rest (MFA_ENCRYPTION_KEY
required in explicit staging/production); claim-production disabled in
explicit production.
