# Muhurat Overflow — free pilot alternatives (no deploy, no cost yet)

Implemented locally so the Hyderabad pilot does not block on Razorpay
merchant KYC, MSG91/Twilio DLT, or WhatsApp BSP approval. Everything here
is **disabled until the owner sets env values in Lambda**; absent keys mean
honest disabled labels and nothing is sent/taken. Never paste secret values
in chat, GitHub, screenshots, or this document.

## 1. Email OTP — Brevo (preferred) or SMTP

Free pilot login alternative to SMS OTP. Code is hashed, expires in
5 minutes, max 5 attempts, 3 requests/hour + 60s cooldown, reuse fails,
and a code whose delivery failed is invalidated.

Brevo (HTTPS API, works in Lambda):

1. Create a free Brevo account; verify the sender email (or domain with
   SPF/DKIM) that will appear in `EMAIL_FROM`.
2. Brevo → SMTP & API → create an API key.
3. In Lambda env only, set:
   - `EMAIL_OTP_PROVIDER=brevo`
   - `BREVO_API_KEY=<owner pastes in Lambda console only>`
   - `EMAIL_FROM=<verified sender email>`
   - optional `EMAIL_FROM_NAME=Muhurat Overflow`
4. Login page → Request OTP with your own email → check inbox/spam →
   login once → same code again must fail.

SMTP fallback (owner mailbox with app password):

- `EMAIL_OTP_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT` (587 STARTTLS or
  465 implicit TLS), `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`.
- Zero-dependency client: EHLO, STARTTLS when advertised, AUTH LOGIN.
  Prefer Brevo in Lambda; many mailbox providers block SMTP from cloud IPs.

SMS OTP (MSG91/Twilio) remains available later and unchanged.

## 2. Manual UPI proof + admin verification — not a gateway

For pilot money without a merchant account:

1. Owner sets Lambda env `MANUAL_UPI_ID=<receiving UPI ID>` and optional
   `MANUAL_UPI_PAYEE_NAME`. The UPI ID is shown to logged-in salons; it is
   a receiving address, not a secret.
2. After a pool is CONFIRMED, the salon pays the **exact** share in their
   own UPI app and submits UTR/reference + optional https proof link.
3. Record starts `manual_upi_pending_verification`. Duplicate UTRs are
   blocked; wrong amount/proof link is rejected before submission.
4. Admin checks the receiving UPI/bank app for exact amount + UTR, then
   **Verify** (`paid_manual_upi`, creates pending manual artist payout) or
   **Reject** with a note (salon can resubmit corrected proof; tell them
   not to pay again unless asked).

Honest limits: this is **not a payment gateway** — no auto-confirmation,
no checkout, no refund API, no chargeback handling. Refunds are manual
UPI back to the salon with a recorded note. Razorpay remains the later
gateway path after merchant KYC + test/live key verification.

## 3. SNS email for CloudWatch alarms (owner console steps)

Alarms already exist; they only record state until SNS email is attached.
Exact steps are also in Admin → Provider setup checklist:

1. AWS Console, Sydney `ap-southeast-2` → SNS → Topics → Create topic
   (Standard) `muhurat-overflow-alerts`.
2. Create subscription: protocol **Email**, endpoint = owner email.
   Open the confirmation email and click **Confirm subscription**
   (status must become Confirmed).
3. CloudWatch → Alarms → attach the SNS topic as the ALARM notification
   on all three: `MuhuratOverflow-Lambda-Errors`,
   `MuhuratOverflow-APIGateway-5xx`,
   `MuhuratOverflow-DynamoDB-ThrottledRequests`.
4. Test: alarm Actions → set state to ALARM, confirm the email arrives,
   then let it return to OK.
5. Only after the test email arrives, set Lambda env
   `ALERT_SNS_TOPIC_ARN` (or `ALERT_SNS_CONFIGURED=1`).

No resource was created by this local change; SNS email at pilot volume
is free/near-zero, but the owner confirms any cost in the console first.

## 4. Snapshot size guard + migration plan

Production state is one versioned DynamoDB snapshot item; DynamoDB items
cap at **400 KiB**. Guard (env-tunable, defaults in parentheses):

- Admin monitoring shows snapshot KiB, level, % of 400 KiB, headroom,
  and largest collections.
- Warn at `SNAPSHOT_WARN_BYTES` (300 KiB): start migration planning.
- Hard guard at `SNAPSHOT_MAX_BYTES` (395 KiB): Lambda refuses the save
  with `507 SNAPSHOT_TOO_LARGE` instead of failing obscurely at DynamoDB
  or corrupting state. Export a backup first; do not just raise the guard
  past the DynamoDB limit.

Migration plan (single-table, same DynamoDB table, on-demand):

1. Trigger at warn level or ~50 real accounts; finish before critical.
2. Per-entity items: `USER#<id>`, `VENDOR#<id>`, `POOL#<id>`,
   `PAYMENT#<id>`, `NOTIFICATION#<id>`, `AUDIT#<date>#<seq>`.
3. Dual-write snapshot + per-entity items; reads still from snapshot;
   compare counts/checksums hourly.
4. Backfill from a verified backup export; verify user/vendor/pool/
   payment counts and money totals match.
5. Cut reads over behind an env flag; per-entity conditional writes
   replace whole-snapshot versioning; keep snapshot as 7-day rollback.
6. Prune expired sessions/OTPs, cap audit/trace/notifications, archive
   old pools to backup export, then delete the snapshot item.

## Cost / deploy note

Local implementation only. No AWS resource created, no email/SMS sent,
no money moved, nothing deployed. Deploy (Lambda first, then Amplify)
only after owner screenshot approval; provider keys/UPI ID/SNS are set
by the owner afterwards and live-tested before any pilot claim.
