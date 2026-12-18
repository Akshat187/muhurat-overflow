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
   events `payment.captured`, `payment.failed`, `refund.processed`;
   set its secret as Lambda env `RAZORPAY_WEBHOOK_SECRET`.
4. Test: confirm a pool → Pay with Razorpay (test card/UPI) → checkout
   signature verified server-side → webhook duplicate is ignored
   (idempotency) → payout appears pending manual payout.
5. Switch to live keys only after test-mode success + refund test.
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
Hourly EventBridge job now also records a scheduled backup record
(checksum + counts + bytes, last 48 kept) visible in admin monitoring.
Admin export JSON + `node scripts/restore-backup-check.mjs backup.json`
is the isolated restore test. Monitoring panel shows OTP/order/webhook/
OSRM/backup metrics. CloudWatch alarms (Lambda errors, API 5xx) still
need one-time console setup within the under-$1 AWS budget; alarm email
must be verified by Akshat.
