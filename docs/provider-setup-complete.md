# Provider setup — code complete, keys are owner-only

Code now contains real adapters (`src/providers.js`), tested with mocks.
Nothing sends/takes money until Akshat sets env keys in Lambda and tests
with his own number / Razorpay test mode. Never paste keys in chat.

## 1. OTP SMS — MSG91 (recommended India) or Twilio
MSG91 steps:
1. Create MSG91 account, complete business KYC.
2. Register DLT entity + sender ID + OTP template (template must contain
   the OTP variable) on the DLT portal; wait for approval.
3. In Lambda env set: `OTP_PROVIDER=msg91`, `OTP_API_KEY=<authkey>`,
   `OTP_TEMPLATE_ID=<approved template id>`, `OTP_SENDER_ID=<sender>`.
4. Test OTP to your own number; check delivery status in admin monitoring
   (otpSent/otpFailed). Only then set `OTP_REQUIRED=1`.
Cost: prepaid SMS pack, typically paise-level per SMS in India — verify
current MSG91 pricing/DLT fees before buying; budget a small pack first.

Twilio alternative: `OTP_PROVIDER=twilio`, `OTP_API_KEY=<auth token>`,
`OTP_ACCOUNT_SID=AC...`, `OTP_FROM=<Twilio number>`. Usually costlier per
SMS for India; verify India sender/DLT rules and price first.

## 2. Razorpay payments
1. Create Razorpay account, complete KYC for live mode. Start in TEST mode.
2. Lambda env: `RAZORPAY_KEY_ID=rzp_test_...`,
   `RAZORPAY_KEY_SECRET=<secret>`.
3. Razorpay Dashboard → Webhooks: URL
   `https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com/api/payments/webhook`,
   events `payment.captured`, `payment.failed`, `refund.created`, `refund.processed`, `refund.failed`;
   set its secret as Lambda env `RAZORPAY_WEBHOOK_SECRET`.
4. Test: confirm a pool → Pay with Razorpay (test card/UPI) → checkout
   signature verified server-side → webhook duplicate is ignored
   (idempotency) → payout appears pending manual payout.
5. Refund test (admin): refund a paid test payment. Code calls
   `POST /v1/payments/{payment_id}/refund`, validates id/payment/amount/
   currency/status, is idempotent on admin retry, and reconciles
   `refund.*` webhooks into the same record (no duplicate). Without keys
   the refund is `provider_disabled` and explicitly NOT sent.
6. Switch to live keys only after test-mode success + refund test.
Cost: Razorpay charges a percentage per successful transaction (verify
current domestic rate, commonly ~2% + GST); no monthly fee for standard
checkout. Payouts to artist remain manual until RazorpayX/payout account
+ compliance are set up — do not claim auto-payout.

## 3. Routing — OSRM (free, no key)
Default `OSRM_BASE_URL=https://router.project-osrm.org` (public demo
server, fair-use limits, road route, NO live traffic). Fallback is
haversine estimate, labelled. For scale, self-host OSRM or set a paid
provider later. Set `OSRM_ENABLED=0` to force estimate only.
Cost: ₹0 public server for pilot volume.

## 4. Scheduled backup + monitoring
Hourly EventBridge job writes an INDEPENDENT backup artifact (full backup
JSON + checksum + counts), separate from the main state snapshot: S3
`backups/<file>` when `BACKUP_BUCKET` is set (infra template creates a
private encrypted bucket, 30-day lifecycle), otherwise a separate
DynamoDB `BACKUP#production` item; local server writes `backups/<file>`.
The main snapshot keeps only the last 48 backup records (metadata).
Restore drill: download/export the artifact, run
`node scripts/restore-backup-check.mjs backup.json` (isolated, no AWS).
CloudWatch alarms are ALREADY created live in Sydney (19 Dec 2026, all
OK): MuhuratOverflow-Lambda-Errors, MuhuratOverflow-APIGateway-5xx,
MuhuratOverflow-DynamoDB-ThrottledRequests (read+write throttle events),
~$0.40/month estimate, console-visible only — no SNS/email attached yet;
alarm email still needs Akshat verification. Same alarms are now in
infra/template.yaml so IaC matches live.
