# PR7+PR8+PR9 — city/serviceability, pricing/quotes, commission/founding

All new booking/money flags default OFF (`FEATURE_CITY_BOOKING`,
`FEATURE_REAL_BOOKING`, `FEATURE_COMMISSION`, `FEATURE_FOUNDING_OFFER`).
Nothing here deploys, migrates data, enables Mehndi/providers, or opens
booking. CA/legal confirmation is still required before charging
commission or collecting money.

## PR7 City / serviceability / enquiry / waitlist
- India-wide enquiries, city waitlist and artist applications; booking
  city-by-city, Hyderabad first. Only Hyderabad is a launch candidate in
  the server registry — a flag alone cannot make another city bookable.
- `GET /api/catalog/cities`, `POST /api/serviceability` (read-only),
  `POST /api/enquiries`, `POST /api/city-waitlist` (explicit consent,
  phone hash+last4 only, dedupe, rate-limited, not a booking/payment),
  `GET /api/admin/enquiries`, `POST /api/admin/enquiries/status`.
- Vendor/artist application now records city, service areas and travel
  radius (default Hyderabad, preserving pilot behaviour).

## PR8 Pricing / quote snapshots
- Artist owner sets own price: `POST /api/profile/pricing`
  (`perGuestPricePaise`, `travelFeePaise`, `taxRateBps`, add-ons — all
  integer paise/bps, floats rejected).
- `POST /api/quotes` (salon/artist/admin): only real verified,
  approved-for-listing artists with an artist-set price can be quoted.
  Service price is read server-side; caller amounts/rates are ignored.
  Quote is an immutable snapshot (48h expiry) with itemised subtotal,
  add-ons, travel, tax and total. Later price edits never reprice it.
- `POST /api/quotes/accept` refuses while booking flags are OFF or the
  city is not bookable, and after expiry (48h TTL; expired quotes can
  never be accepted, completed or commissioned).
- Real completion lifecycle: an accepted quote is the booking
  reservation. Completion evidence is a server record, never free text:
  the salon that created the quote confirms receipt via
  `POST /api/bookings/completion-confirmation` (authenticated quote
  creator only — artist/admin/other salons cannot mint evidence; service
  date reached in Asia/Kolkata), creating a `completionConfirmations`
  record stamped from the quote snapshot. The confirmation request must
  upload the actual receipt artefact as
  `receiptArtefact: {fileName, contentType, dataBase64}` (PDF/JPEG/PNG/
  WebP/plain text, magic bytes must match the declared type, canonical
  base64, max 192 KiB decoded). The server stores the exact bytes in a
  private `receiptArtefacts` record bound to booking id, artist, quote and
  uploader, computes SHA-256 over the decoded bytes itself, and rejects
  caller-assigned artefact ids or a claimed hash that differs from the
  bytes. Bytes are never returned in state/API responses; only artefact
  id/hash/size/type/name metadata is exposed to authorised parties.
  `receiptRef` is a second SHA-256 digest (`sha256:<hex>`, canonical
  `completion-receipt-v2`) binding the confirmation, booking, artist,
  quote, snapshot/confirmer fields and receipt artefact id/byte-hash.
  Completion and commission reload the stored artefact, strictly decode
  and re-hash its exact bytes, and recompute `receiptRef`; missing
  (`RECEIPT_ARTEFACT_REQUIRED`/`RECEIPT_ARTEFACT_NOT_FOUND`), fabricated,
  altered-byte/hash, wrong-booking/artist/quote/uploader, or otherwise
  mismatched evidence (`RECEIPT_ARTEFACT_MISMATCH` /
  `COMPLETION_EVIDENCE_MISMATCH`) is refused. Assertion-only legacy
  confirmations without a stored artefact fail closed. `POST /api/admin/bookings/complete`
  (admin only, booking flags ON) must present that record's id as
  `evidenceId`; fabricated ids (`COMPLETION_EVIDENCE_NOT_FOUND`), another
  booking's confirmation or any tampered field
  (`COMPLETION_EVIDENCE_MISMATCH`) are refused, as is legacy free-text
  `evidenceRef`. It creates the authoritative `completedBookings` record
  `booking-<quoteId>` with server `completedAt`; caller-supplied
  `completedAt` is rejected. Idempotent per quote with the same evidence.
  Commission recording re-verifies the same evidence record, so a
  completed-booking row without matching server evidence never accrues.

## PR9 Commission / founding ledger (OFF)
- Artist owner accepts `commission-terms-v1` explicitly
  (`POST /api/profile/commission-terms`): 10% (1000 bps) of the completed
  service subtotal only; travel/add-ons/tax excluded; round half up.
- Founding: first 10 verified Hyderabad Party Makeup artists, 0% on
  first 3 completed bookings or 90 days after assignment, whichever
  first; exactly 10 slots, no salon/team slots, no retroactive charge.
  `POST /api/admin/founding/assign` requires `FEATURE_FOUNDING_OFFER=1`
  and assigns strictly in eligible order (eligible-since = later of
  listing approval / commission-terms acceptance, tie-broken by
  registration order): out-of-order assigns are refused, the 11th
  eligible artist gets `FOUNDING_FULL`. Check-and-assign and the
  founding claim in commission recording are single synchronous
  critical sections; Lambda's conditional-write snapshot save replays
  on conflict (up to 8 attempts, jittered backoff, then 409
  `STATE_CONFLICT`), so concurrent assigns/records cannot overshoot 10
  slots, duplicate a slot, double-record a booking, or spend the last
  free founding booking twice. Proven against real DynamoDB Local with
  separate Lambda handler instances in
  `test/dynamodb-local-atomicity.test.js` (same-booking commission once,
  different bookings sharing one quote commission once with the loser
  `QUOTE_ALREADY_USED`, last-free-slot race, last founding slot race with
  11th rejected).
  Founding window boundaries are lifecycle-tested: exactly `assignedAt`
  and 1ms before `expiresAt` are free, exactly `expiresAt` (day 90), 1ms
  after `expiresAt`, and before assignment charge 10%; three free
  bookings at day 89, fourth at day 90 charges.
- `POST /api/admin/commission/record` requires `FEATURE_COMMISSION=1`,
  derives amounts only from the accepted quote snapshot, and is
  idempotent on `bookingRef`. `POST /api/admin/commission/adjust`
  records proportional partial-refund adjustments, capped at subtotal.
- Ledger/entitlements visible to admin and the owning artist only.

Persistence: snapshot fields + entity-store rows
(ENQUIRY/QUOTE/COMMISSION_LEDGER/FOUNDING_ENTITLEMENT/COMPLETED_BOOKING/COMPLETION_CONFIRMATION/RECEIPT_ARTEFACT); demo seed/reset
preserve them. Rollback: revert PR; no migration/provider/cloud change.
