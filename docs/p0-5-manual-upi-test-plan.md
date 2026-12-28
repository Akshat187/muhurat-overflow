# P0-5 Manual UPI Test Plan (No Real Payment)

Status: **Test plan only — zero real payments, zero gateway keys, zero outreach.**
All UTRs, phone numbers, and UPI IDs in tests must be clearly synthetic (e.g. `TESTUTR00000001`, `pilot@upi`, `9810000001`).

## Scope & Rules Under Test
Covers `submitManualUpiProof`, `reviewManualUpiProof`, `markPayoutPaid`, `markManualRefundPaid`, `cancelPool`, `artistCancelAssignment`, and `runScheduledJobs` in `src/production.js` and `src/rules.js`.

**Core policy:** Manual UPI is **not** a payment gateway and **not** escrow. A screenshot is **never** proof. Admin verifies all 4 fields on the real bank/UPI statement: **UTR**, **exact amount**, **payer name/handle**, and **timestamp**.

## Environment Preconditions (Local / Isolated Test Only)
- Set `MANUAL_UPI_ID=test-pilot@upi` and `MANUAL_UPI_PAYEE_NAME="Muhurat Test Only"` **only** in the local/test process env (never commit real UPI IDs or secrets).
- Pool must be `confirmed` (3 salons, 6 bookings, artist accepted, fee approved if backup artist).
- Do **not** run against live `MuhuratOverflow` production data or send real WhatsApp/email messages.

## Test Matrix (Synthetic Only)

| ID | Scenario | Input / Action | Expected Result | Audit / State Check |
| --- | --- | --- | --- | --- |
| U-01 | Disabled fail-closed | `MANUAL_UPI_ID` unset → submit proof | `503 MANUAL_UPI_DISABLED` | No payment row created |
| U-02 | Pool not confirmed | Pool `open`/`assigned` → submit proof | `422 NOT_CONFIRMED` | No payment row |
| U-03 | Non-participant salon | Other salon submits for pool | `403 FORBIDDEN` / `NOT_IN_POOL` | Rejected |
| U-04 | Amount mismatch | Submit `1499` when `feeShare === 1500` | `422 AMOUNT_MISMATCH` | No payment row |
| U-05 | Invalid / placeholder UTR | `"abc"`, `"1234567"`, `"manual"`, `"a b$c"` | `422 BAD_UTR` | Rejected |
| U-06 | Bad payment reference | Wrong `POOL-<id>-<salon>` ref | `422 BAD_PAYMENT_REFERENCE` | Rejected |
| U-07 | Non-HTTPS proof link | `http://example.com/p` or `javascript:...` | `422 BAD_PROOF_LINK` | Rejected |
| U-08 | Valid submission | Exact `1500`, `TESTUTR11223344`, valid ref | `201`, status `manual_upi_pending_verification`, `seatStatus: reserved_pending_admin_verification`, `verificationDeadlineAt` set | `manual_upi_proof_submitted` with `utrLast4: "3344"` only |
| U-09 | Double submit while pending | Submit again for same pool/salon | `409 PROOF_PENDING` | Original row untouched |
| U-10 | Duplicate UTR across salons | Salon B reuses `TESTUTR11223344` | `409 DUPLICATE_UTR` | Blocked even with spaces/hyphens/lowercase |
| U-11 | Admin rejects proof | `decision: "reject"` | `manual_upi_rejected`, `seatStatus: verification_rejected_resubmit_before_cutoff` | `manual_upi_rejected` audited; no payout row |
| U-12 | Resubmit after reject | Salon A submits `TESTUTR22334455` before cutoff | `201`, back to `manual_upi_pending_verification` | New UTR recorded; old rejected UTR doesn't block |
| U-13 | Admin verifies proof | `decision: "verify"` | `paid_manual_upi`, `seatStatus: verified`, creates 1 `pending_manual_payout` row | `manual_upi_verified` audited (last-4 only); double verify → `409 NOT_PENDING` |
| U-14 | Cutoff expiry — unverified + verified mixed | Advance clock past `poolCutoffAt` with Salon A verified and Salon B pending verification | Salon A → `refund_pending` (`verified_owed_refund`), Salon B → `refund_pending` (`unverified_check_statement_before_refund`), `verified_payments_priority_refund` notice emitted | Linked payouts → `blocked_refund_pending` |
| U-15 | Admin cancels confirmed pool | `POST /api/pools/cancel` with reason | Verified payments → `refund_pending`, payouts blocked, `pool_cancelled` notice | Post-cancel artist cancel → `409` |
| U-16 | Artist post-accept cancel | `POST /api/assignments/artist-cancel` | Backup artist invited (`feeApprovalRequired: true`) or `unfilled` + `refund_pending`; artist payout → `cancelled_artist_withdrew` | `artist_cancelled_*` notice |
| U-17 | Payout guardrails | Try `markPayoutPaid` on blocked payout / refund-pending payment / cancelled pool / placeholder `MANUAL` / refund UTR reuse | Rejected (`409` / `422`) | Ledger unchanged |
| U-18 | Manual refund guardrails | `createRefundRecord` on `manual_upi` → `422 USE_MANUAL_REFUND`; `markManualRefundPaid` without `originalPayerConfirmed` or bad UTR or reused UTR → rejected; valid UTR + checkbox → `refunded_manual` | Idempotent on double-click; cross-table UTR lock | Audit logs `utrLast4` only |
| U-19 | Redacted backup scrubbing | `GET /api/admin/backup?redact=1` | No plaintext `TESTUTR*`, phone, `wa.me`, email, session, or OTP | Restore script rejects redacted format |
| U-20 | Admin UI checks | Open `#admin` Payments/Refunds panel | Shows exact share, reference, `verificationDeadlineAt`, 4-field warning ("Screenshot is NOT proof"), `Check bank statement first` badge on unverified refunds, `originalPayerConfirmed` checkbox | Mobile (`390px`) & desktop (`1280px`) readable, no overflow |

## Manual Sign-Off Gate Before Any Real-Money ₹1 Pilot Test
Do **not** test real money until **Akshat explicitly approves** AND verifies:
1. All automated P0-3 / manual-UPI tests (`npm test`) pass green on `main`.
2. Bank/UPI receiving account statement is accessible to the owner admin (not screenshot-only).
3. Support window & refund SLA (original payer only) are communicated to pilot salons.
4. Weekly off-AWS backup export (`GET /api/admin/backup`) is tested via `scripts/restore-backup-check.mjs`.
