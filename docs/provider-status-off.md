# Provider Status — OFF and Labelled (Pilot)

Status as of 28 Dec 2026. **Nothing below is live. Do not claim otherwise.**

Single source of truth: `providerStatus()` in `src/production.js`, exposed as `backend.providers` in `/api/state`. UI, README and this doc must match it; do not hard-code provider status elsewhere.

| Provider | Status | What happens today | Enable gate |
| --- | --- | --- | --- |
| Razorpay | **OFF** (no keys, KYC deferred) | `createRazorpayOrder/Refund` return `provider_disabled`; no network call | Akshat approval + KYC + keys entered by Akshat in Lambda env only |
| SMS OTP (MSG91/Twilio) | **OFF** (no keys/DLT) | `sendOtpSms` returns `provider_not_configured`; email OTP (Brevo) is the working path | Akshat approval + DLT/template + keys in Lambda env only |
| WhatsApp | **OFF** | No automated messages; manual brand-account outreach only | Akshat approval + provider/KYC |
| Bedrock AI parsing | **OFF** | Labelled local parser only; deterministic rules decide money | Akshat approval + cost check |
| Manual UPI | **Manual only** | Salon submits UTR proof; admin verifies UTR + exact amount + payer + timestamp on bank statement. Screenshot is never proof. Not a gateway, not escrow | Real-money test only after Akshat explicit amount/procedure approval |
| Mehndi pooling | **OFF** (`live:false`) | Waitlist only; no listings/prices/bookings | Real artist profiles verified + Akshat explicitly enables |

Rules: keys never in chat/code/repo; Akshat enters them on provider/Lambda
pages himself. Pilot is free, no price fixed. Synthetic tests:
`node scripts/pending-synthetic-drill.mjs` (no network, no real payment).
