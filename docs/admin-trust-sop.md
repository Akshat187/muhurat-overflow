# Admin trust SOP — manual pilot verification

In a manual pilot the **admin is the trust anchor**. The system cannot prove
someone is genuine without KYC / payment gateway / SMS OTP. So code guards
are combined with this strict manual verification SOP, labelled honestly:
**manual verification for pilot — not automated KYC**, not Razorpay, not
SMS OTP. Fraud detection is manual at pilot scale (5–10 Hyderabad salons);
automation comes with Razorpay/KYC/OTP later. This is acceptable for a
controlled pilot, **not fraud-proof at scale**.

## 1. Payment verification (manual UPI)

**Screenshot is not proof** — screenshots can be edited. Verify against the
primary source: the actual **bank/UPI statement** (Google Pay / PhonePe /
Paytm / bank SMS / merchant statement). Match all four:

1. **UTR / reference** — unique; backend rejects the same UTR twice.
2. **Exact amount** — the salon's split share, not "approx".
3. **Payer name / UPI handle** — matches the salon owner/registered contact.
4. **Timestamp** — inside the booking/payment window.

Ask salons to put `POOL-<id>-<salon>` in the UPI note. Status stays
`manual_upi_pending_verification` until the admin checks the statement —
never mark paid on "I sent it". Reject: reused UTR, amount mismatch, wrong
recipient, reversed payment, screenshot with mismatched UTR/amount/time.
Every verify/reject is audit-logged (UTR last-4 only in the log).

## 2. Salon identity (before "Verified (manual pilot)")

Email OTP proves email ownership only, not that the salon is real.

1. **Call / WhatsApp video-call** the registered number; confirm shop name,
   area, owner, and that they really have overflow bookings.
2. **Cross-check proofLink** (Instagram / Google Maps / shop photo / GST or
   shop licence if available). The admin queue flags a **duplicate proof
   link** (normalized host+path) used by another non-rejected vendor —
   check carefully before approving.
3. Duplicate phone/email registration is blocked in code.
4. Pending/rejected vendors cannot book (code).
5. Badge reads **"Verified (manual pilot)"** — never claim automated KYC.

## 3. Artist identity (stricter — artist receives payout)

1. Email OTP + phone/WhatsApp call; portfolio/Instagram proofLink must match
   claimed work and area; duplicate proof link is flagged as above.
2. Masked ID only if the pilot requires it (e.g. Aadhaar last 4); store
   minimally, never expose publicly.
3. Confirm the **payout UPI belongs to the artist**: ₹1 **penny-drop** test
   or bank-statement name match before first payout.
4. **One person cannot be salon + artist in the same pool** — blocked in
   code by owner account, phone, or proof link (self-dealing / fake pool).

## 4. Pool / booking abuse

- Ownership checks: salon acts only on its own vendor/pool; artist only on
  own invite. Caps: 3 salons, 6 bookings, trigger once (rules).
- **Manual pre-lock call**: before confirming a pool, call each salon —
  "Do you actually have these customers and agree to the split?"
- Rate limits on new accounts / verification queue (see rate-limit-pii.md).

## 5. Payout fraud prevention

- Marking a payout paid **requires the real UTR/reference** from the admin's
  bank/UPI app (8–24 letters/numbers; placeholder "manual" is rejected).
  The same UTR cannot pay two payouts; a paid payout cannot be edited to a
  different UTR (append-only ledger, audit-logged with UTR last-4).
- Artist UPI name must match the verified artist profile (penny-drop /
  statement check) before paying.
- Take a backup export before bulk payouts.

## 6. Admin security

Admin is the trust anchor: bootstrap closed, one owner admin, strong
password (+ email OTP/2FA when Brevo/SMTP is configured), every action in
the audit log, never share admin credentials in chat/email, rotate if
exposed. The admin should be the owner, not a demo account.

## Code guard vs admin manual check

| Threat | Code guard | Admin manual check |
|---|---|---|
| Fake payment screenshot | UTR idempotency, exact amount, pending state | Bank/UPI statement match (4 fields) |
| Same UTR reused | Duplicate UTR rejected (payment + payout) | Reject + flag salon |
| Fake salon/artist | Pending cannot book, email OTP, duplicate phone/email block, duplicate proof flag | Call + proofLink + penny-drop |
| Multiple accounts gaming pool | Phone/email duplicate block, caps | Approve only known businesses |
| Artist self-dealing | Same-person salon+artist pool block | Reject same-person applications |
| Fake payout marked paid | Real UTR required, duplicate/edit blocked, audit | UTR from statement + name match |
