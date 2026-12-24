# Pilot policies (templates — supervised Hyderabad pilot)

Approved by Akshat 24 Dec 2026 for supervised pilot. Not legal advice; get
consumer law review before general production. Mehndi stays live:false until
Task 8 real artist data + Akshat explicit enable approval.

## Terms (summary)
- Muhurat Overflow pools extra party-makeup bookings from nearby salons
  (2+2+2=6/6), one artist full-day route, fee split by bookings.
- Party Makeup is the only live category. Mehndi and Photographer/DJ/Tent/
  Caterer/Pandit Ji/Band are Coming next / Join waitlist only — no booking,
  no price, no rating is promised for them.
- High-ticket categories (when launched): customer pays vendor directly.
  Muhurat Overflow does not collect/hold those funds and does not claim
  escrow or refund protection.
- Low-ticket pilot payments: manual UPI only, admin verifies UTR + exact
  amount + payer + timestamp against bank/UPI statement. Screenshot alone
  is not proof. Payout needs a real UTR; duplicate UTRs are blocked.

## Privacy
- SentinelTrace telemetry: async session/traffic script (site ID only in page tag, no phone/email/UTR passed by Muhurat). If SentinelTrace is slow/down, Muhurat booking must still work; script is non-blocking (async).
- Phone stored hash + last4 only in Phase 1; no plaintext phone in
  DB/API/logs. Admin contacts vendors offline on salon-provided numbers.
- Waitlist: email required, phone optional, explicit consent (versioned),
  duplicate-safe, rate-limited, admin-only list/export (audited).
- Vendors see only their own booking/vendor data.

## Cancellation / refund (template)
- Pool not filled by 48-hour cut-off: released, no pool fee due.
- Salon cancels before pool lock: slot released, no fee (pilot).
- After lock / artist confirmed: admin calls all parties; refund of verified
  manual UPI only to original payer, recorded with reference, if artist
  route cannot be fulfilled and no backup accepts.
- After lock, 48-24h: admin tries refill; if refilled no fee; if artist
  loses the day, fee = one slot's artist-share (or amount agreed at booking),
  recorded in ledger.
- Cancellation <24h / no-show: 50% of that salon's guaranteed artist-share
  for pilot, changed only if artists explicitly say otherwise; admin
  mediates and records reason.
- Artist cancels: backup at pre-approved fee; if none, salons released,
  verified manual UPI refund-pending to original payer, reliability note.

## Verification checklist (category-specific labels)
- Label only the check actually done, e.g. "Verified (manual pilot) —
  identity + proof link checked by Muhurat Overflow, <month year>".
  Never a universal "Verified Artists" badge, never government endorsement.
- Salon: call/video registered number, Maps/Instagram proof matches,
  duplicate proof/phone/email check.
- Artist: call/video, portfolio matches, payout UPI penny-drop/name match.
- Mehndi (future): portfolio consent, hygiene, team members verified
  individually before any team reservation.

## Support
- Support: 10 AM-7 PM IST, brand email/Instagram only. Event-day confirmed
  pools: 6 AM-10 PM IST, response target 2 hours in pilot.
- Escalation: admin (Akshat) -> call salon/artist -> pause pool/payment
  verification until resolved; never mark paid without statement proof.

## Hold timing
- Reservation HOLD = 10 minutes, booking-save/confirm saga only.
- Manual UPI verification may take hours and must not expire a confirmed
  reservation (confirm at pool lock/commitment, payment on ledger rows).
- Live API latency spot-check 21 Dec 2026: /api/state ~1.2-1.4s,
  /healthz ~1.2s — far below 10-minute hold. Re-measure booking-save
  duration in CloudWatch before Mehndi enable.

## Task 8 status (24 Dec 2026)
- Policy above approved. Follow-ups sent to Rohit, Sameer, Amreen, Mehndi
  Artist Sisters, Srideepu; Rohit replied Yes, numbers awaited.
- Mehndi config stays placeholder live:false until 2-3 real artist answers
  (duration/capacity/pricing/overtime/travel buffer/team) + fixture tests +
  Akshat explicit approval. Instagram pricing posts being checked as a
  secondary source; artist-confirmed numbers win.
- Privacy: phone masked last4, no plaintext phone in logs/API, portfolio
  media only with recorded consent. Mehndi pooling only via salons, no
  family-direct booking, no escrow claim, no gateway payment yet.
