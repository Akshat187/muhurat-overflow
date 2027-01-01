# PR10–PR12 — Pooling concurrency, booking lifecycle, manual payment reconciliation

Status: code only. **Nothing is deployed and no flag is enabled by this PR.**
Real pooling, booking lifecycle actions on real bookings, and manual UPI
stay OFF in explicit staging/production until their own launch gates pass
and Akshat explicitly approves enabling them.

## PR10 — Pooling concurrency hardening (pooling OFF)

- Explicit staging/production (`MUHURAT_ENV` set): a real (non-demo) pool
  booking is refused with `403 REAL_POOLING_OFF` unless **all three** flags
  are exactly `1`: `FEATURE_REAL_BOOKING`, `FEATURE_CITY_BOOKING`,
  `FEATURE_REAL_POOLING` (`realPoolingEnabled` in `src/config.js`).
  Labelled demo vendors stay demo-isolated. Unset `MUHURAT_ENV` keeps the
  supervised Hyderabad pilot behaviour.
- Explicit-environment real bookings require an idempotency key
  (`422 IDEMPOTENCY_KEY_REQUIRED`); retries with the same key return the
  original result instead of double-booking.
- Every pool carries a monotonic `version`, bumped on every accepted
  pool mutation (join, commit-share, cancel booking/pool, recover, artist
  accept/reject/cancel, fee approval/proposal, release/unfilled, notices,
  payment simulation, route reminder, refund-pending payment changes).
  The 3-flag gate also covers forward pool operations on real pools
  (commit-share, artist accept, fee approve/propose, payment order,
  manual-UPI submit/artist-confirm, pay-simulation, pool recover);
  safety exits (cancel, reject, artist-cancel, refunds) stay available
  while OFF.
  Clients may send `expectedPoolVersion` on **every** pool mutation
  (booking join/cancel, commit-share, artist accept/reject/cancel, fee
  approve/propose, pool cancel/recover, pay-simulation, payment order,
  manual-UPI submit/artist-confirm/review, checkout-verify, refund,
  payout mark-paid, refund mark-refunded); it must be a strict integer
  (`400`-style `BAD_POOL_VERSION` otherwise) and a stale view fails with
  `409 POOL_VERSION_CONFLICT` before any mutation. Payment mutations also
  bump `pool.version`.
- Pool invariants are checked before and after a join: guest counts are
  positive integers, total ≤ threshold (6), salons ≤ 3, per-slot count ≤
  slot capacity, trigger count is 0 or 1. A corrupt/over-capacity stored
  pool fails closed with `409 POOL_INVARIANT_VIOLATION`.
- `addBooking` is transactional in-process: if assignment/validation
  throws after the booking row was pushed, the prior pools, idempotency
  records, trace and notifications are restored exactly. Cross-process,
  the Lambda conditional snapshot/entity-manifest write remains the
  arbiter and the loser replays these checks on the winner's state
  (DynamoDB Local last-seats race test included).

## PR11 — Booking lifecycle state machines

States: `held → confirmed → completed`, plus `cancelled`, `no_show`,
`disputed` (dispute resolves back to `confirmed` by admin only).
`cancelled → held` exists only as explicit pool recovery.

- Quote bookings: issued quote = `held`, accepted = `confirmed`,
  completed = `completed`. Lifecycle is stored on
  `quote.bookingLifecycle { state, version, history[] }` and copied onto
  the completed-booking record.
- Pool booking rows carry `lifecycleState/lifecycleVersion/lifecycleHistory`:
  `held` on join, `confirmed` only when the pool truly confirms (artist
  accept with fee approved), back to `held` on backup reassignment,
  `cancelled` on pool cancel/release/unfilled, `held` again on recovery.
  Public pool output exposes state + version; history is full/admin/demo
  detail only. Legacy rows without a stamp are initialised/synced on the
  next pool mutation; an expired quote's lifecycle moves `held →
  cancelled` (`quote_expired`), and a stale `expectedVersion` conflicts
  even on an idempotent duplicate lifecycle action. Payment
  `lifecycleState` is re-synced to status on every payment mutation.
- New route `POST /api/bookings/lifecycle`
  `{ quoteId, action: cancel|no_show|dispute|resolve_dispute, reason,
  expectedVersion?, idempotencyKey? }`. Only the quote creator, booked
  artist, or admin; dispute resolution is admin-only; no-show is
  creator/admin; a reason is required except for resolve; stale
  `expectedVersion` → `409 BOOKING_VERSION_CONFLICT`; repeating the
  current state is an idempotent duplicate.
- Cancel/no-show/dispute are safety exits: they stay available even if
  booking flags are later turned OFF. A cancelled/no-show/disputed
  booking cannot be completion-confirmed, completed, or
  commission-recorded.

## PR12 — Manual payment / reconciliation (UPI OFF, no platform-held money)

- Explicit staging/production: `FEATURE_MANUAL_UPI` defaults OFF; while
  OFF every manual-UPI submission is refused (`MANUAL_UPI_DISABLED`),
  even if a platform `MANUAL_UPI_ID` is present in env.
- When the flag is ON in explicit env, payment is **artist-direct**: the
  payee is the booked artist's own UPI id, set by the artist owner via
  `POST /api/profile/payout-upi { upiId, payeeName, consent: true }`.
  The id is never in public vendor/state output; it is shown only to the
  paying salon, the booked artist, and admin on the payment record.
  A platform/owner UPI id in explicit env is ignored for recipient
  purposes — Muhurat never holds the booking money, creates no payout
  for artist-direct payments, and `markPayoutPaid` refuses them.
- Missing/unconsented artist payout UPI fails closed
  (`ARTIST_PAYOUT_UPI_MISSING`) — never a fallback to a platform account.
  A caller-supplied payee that differs from the artist's is rejected.
- Submission requires caller-supplied exact integer `amountPaise`
  (`AMOUNT_PAISE_REQUIRED` if missing/non-integer; never defaulted from
  the frozen share), as does artist receipt confirmation. Submission
  keeps the existing exact-amount/UTR/deadline rules and adds
  idempotency-key support (same key + same payment = original record;
  same key + different payment = `409 IDEMPOTENCY_CONFLICT`),
  `recipientType`, `platformHeld: false`, `expectedAmountPaise`.
- Receipt confirmation is by the booked artist only:
  `POST /api/payments/manual-upi/artist-confirm { paymentId, utr,
  amountPaise }` with exact UTR + exact paise match, before the
  verification deadline, on a confirmed pool. Admin review cannot verify
  an artist-direct payment (`ARTIST_RECEIPT_REQUIRED`) — admin cannot
  verify money Muhurat never held.
- Reconciliation (`paymentReconciliation`, admin state) now also reports
  expected frozen shares vs recorded payments: outstanding shares,
  unmatched payments, amount mismatches, duplicate UTR groups,
  artist-direct verified vs platform-held verified totals (rupees and
  paise), with `needsAttention` messages. Simulation money stays separate.
- Legacy pilot (unset `MUHURAT_ENV`) keeps the supervised owner-UPI +
  admin-verify flow, labelled `recipientType: "platform_pilot"`.

## Routes added

| Route | Who | Notes |
|---|---|---|
| `POST /api/bookings/lifecycle` | creator / booked artist / admin | cancel, no-show, dispute, resolve |
| `POST /api/profile/payout-upi` | artist owner | explicit consent required |
| `POST /api/payments/manual-upi/artist-confirm` | booked artist owner | exact UTR + paise |

All three are in the Lambda `MUTATING` set and route to the production
snapshot scope even with a demo-session header.

## Rollback

Revert this PR. No migration: new fields (`pool.version`, lifecycle
fields, `payoutUpi*`, payment recipient fields) are additive and ignored
by older code. No flag, provider, city, category, or deployment change is
made by this PR; Mehndi and all providers remain OFF.
