# Muhurat Overflow — Hyderabad pilot production build

Scope: Hyderabad only, first pilot 5–10 salons. This build is local until
Akshat approves screenshots and deployment.

## Implemented
- Salon, artist and admin registration, login and logout.
- Passwords stored only as salted scrypt digests.
- Session tokens expire after 7 days and persist only as SHA-256 hashes.
- First admin bootstraps the pilot; later admins require an existing admin.
- Salon/artist profiles start Pending. Only a logged-in admin can approve or
  reject them, and only admin can read audit activity.
- Ownership checks: a salon can book, cancel, commit, approve revised fee and
  run payment simulation only for its own salon. An artist can manage only
  their own availability and assignment response.
- Approved artists set availability by date and slot. Assignment chooses the
  lowest-fee approved artist available for every route slot and not already
  confirmed that date. Rejection invites the next eligible backup; a higher
  backup fee still needs salon approval.
- Pool cancel and recovery for admin or participating salon, with audit.
- Audit activity for accounts, vendor review, bookings, availability,
  assignment decisions, pool cancel/recovery and scheduled jobs.
- DynamoDB snapshot compatibility: version 2 adds users, sessions, audit and
  user sequence; version 1 demo snapshots restore safely.
- Cinematic UI and labelled demo seed remain for the judge 4/6 → 6/6 flow.
  Demo fallback cannot fake login or admin approval.

## Not claimed
- No OTP or phone verification.
- No real payment gateway, payout, refund or settlement; payment remains a
  labelled simulation.
- Bedrock remains OFF; local Hinglish parser is labelled.
- Snapshot persistence is suitable for the small pilot, not a claim of a
  multi-table production database design.

## Pilot operating order
1. Akshat creates the first admin account after deployment.
2. Onboard 5–10 Hyderabad salons and artists; admin checks proof links.
3. Artists open availability for peak dates.
4. Salons add extra bookings; rules assign artist and split fee.
5. Manual settlement outside the app until payment work is approved.
