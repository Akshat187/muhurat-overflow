# Remaining real-user audit — local implementation notes

Status: **local only on top of `016f93b`; not deployed and not pushed.**
Live site and submission claims remain the previously verified deployment.

## Implemented locally

1. **Customer consent**
   - Real salon booking requires the consent checkbox.
   - Commit-share also requires consent if the booking does not already have it.
   - Stored: consent flag, timestamp and version only. No customer name/phone.
   - Printable/shareable consent slip text is generated from salon/pool fields.

2. **Manual UPI clarity**
   - Exact share amount and reference format `POOL-<pool>-<salon>`.
   - Button: “Submit UPI reference for verification”.
   - Status: “Submitted — seat reserved pending admin verification”.
   - Seat is held until admin decision or the verification cut-off
     (48 hours before the pool date; if submitted after that, pool-date
     midnight). After the deadline the pool is unfilled/released and the
     payment becomes refund-pending.
   - No QR image is generated or shown. Only a configured real UPI ID and a
     UPI-app link for the exact amount/reference are shown; no fake QR.

3. **Backup chain exhausted**
   - Artist invite response window: 12 hours, capped near the event.
   - Reject/timeout invites the next eligible artist.
   - If no artist remains, pool status is `unfilled`, assignment phase is
     `UNFILLED`, salons receive an in-app notice, and submitted payments
     become refund-pending. The pool is never silently confirmed.

4. **Hero and pilot rules**
   - Salon-owner one-line value proposition above the fold.
   - “Pilot protection & rules” section: verification, backup, cancellation,
     payment and dispute handling in simple English and Hindi.

5. **Demo exit and real registration**
   - Demo banner and account panel show Exit demo and Register real account.
   - Real login/register lands on the role dashboard.

6. **Artist day rate**
   - Demo Priya ₹4,500 is labelled example only.
   - Real artists must set their own day rate at registration and can update
     it in the artist dashboard profile.
   - Pool split uses the invited/accepted artist's profile day rate.
   - Pilot rate must be agreed with the artist before confirmation.

7. **Session expiry mid-form**
   - Booking, commit-consent and manual-UPI payment drafts are kept in
     `sessionStorage` for the current browser tab.
   - A 401 session expiry shows a re-login prompt, preserves the draft and
     restores it after login for review. Nothing is auto-submitted.

## Still pending / owner or admin action

- SMS OTP provider keys and live delivery test.
- Email OTP owner key/sender setup and live inbox test if not already done.
- SNS/email subscription for CloudWatch alarms.
- Manual UPI owner ID setup before real UPI submission can be used.
- TEST DELETE vendor cleanup needs a logged-in admin.
- Live traffic is not available; travel remains an estimate.
- QR image generation is not implemented; configured UPI ID/link only.
