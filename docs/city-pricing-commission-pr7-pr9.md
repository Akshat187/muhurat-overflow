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
  reservation. `POST /api/admin/bookings/complete` (admin only, booking
  flags ON, service date reached in Asia/Kolkata, explicit
  `serviceCompleted` + evidence reference) creates the authoritative
  `completedBookings` record `booking-<quoteId>` with server
  `completedAt` and artist/guests/city derived from the quote snapshot;
  caller-supplied `completedAt` is rejected. Idempotent per quote.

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
  on conflict, so concurrent assigns/records cannot overshoot 10
  slots, duplicate a slot, double-record a booking, or spend the last
  free founding booking twice.
- `POST /api/admin/commission/record` requires `FEATURE_COMMISSION=1`,
  derives amounts only from the accepted quote snapshot, and is
  idempotent on `bookingRef`. `POST /api/admin/commission/adjust`
  records proportional partial-refund adjustments, capped at subtotal.
- Ledger/entitlements visible to admin and the owning artist only.

Persistence: snapshot fields + entity-store rows
(ENQUIRY/QUOTE/COMMISSION_LEDGER/FOUNDING_ENTITLEMENT/COMPLETED_BOOKING); demo seed/reset
preserve them. Rollback: revert PR; no migration/provider/cloud change.
