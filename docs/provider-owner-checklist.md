# Muhurat Overflow — provider owner checklist

Code-side status is shown in Admin → Monitoring health → Provider setup
checklist. The checklist shows Lambda env var **names only**. Never paste
secret values in chat, screenshots, GitHub, or this document.

| Item | Code state | Owner action still pending | Until then |
|---|---|---|---|
| OTP SMS | Hashed/expiring/rate-limited OTP + MSG91/Twilio adapters | Set `OTP_PROVIDER`, `OTP_API_KEY`, and `OTP_TEMPLATE_ID` (MSG91) or `OTP_ACCOUNT_SID` + `OTP_FROM` (Twilio) in Lambda env; live-test on owner's number | OTP section hidden with “OTP disabled” label; password login works; no SMS sent |
| Razorpay | Orders API, checkout signature, raw-body webhook HMAC, refunds API + webhook reconciliation | Set test `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`; test payment/failure/refund/webhook; then live keys | Real-payment button disabled; TEST simulation only; no money taken |
| WhatsApp | Opt-in manual `wa.me` queue with attempts, failed/retry status, 3-attempt stop | Approve WhatsApp BSP + templates before any auto-send is enabled | Manual send only; nothing auto-sends; no scraped numbers |
| CloudWatch alarm email/SNS | Lambda/API/DynamoDB alarms exist in infra/live console state | Create + verify SNS email subscription, attach to alarms, then set `ALERT_SNS_TOPIC_ARN` or `ALERT_SNS_CONFIGURED=1` | Health panel labels “Alarm email/SNS: Owner pending”; alarms do not email/page |
| Bedrock | Strict JSON contract + local fallback | Enable only after model access live test (`USE_BEDROCK=1`) | OFF; labelled local Hinglish parser; rules decide money |

Travel matching is a planning estimate only (haversine or OSRM road route, no
live traffic). Admin route check now shows the formula, risk, work-end time,
latest-leave time, and assumptions so the artist/salons can confirm locations.
