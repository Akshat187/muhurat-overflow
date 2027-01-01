# Muhurat production architecture & config inventory (PR1+PR2)

Date: 1 Jan 2027. Base: origin/main `a176ee0`. This PR does not merge,
deploy, activate providers, or create cloud resources.

## Current architecture
- Frontend: static vanilla HTML/CSS/JS SPA in `public/`, Amplify
  GitHub-connected. `amplify.yml` bakes the Sydney API base into
  `public/config.js` at build time.
- Backend: Node 22 Lambda `src/lambda.handler`, API Gateway HTTP API,
  ap-southeast-2. Shared API core `src/api.js` (local server + Lambda).
- Database: DynamoDB entity store (PK/SK, GSI1-GSI5, TTL), manifest
  generation atomic save, snapshot rollback.
- Contact vault: KMS encryption/HMAC aliases (values/keys never in repo).
- Demo: labelled, session-isolated demo seed/pool. Party Makeup pilot
  live; Mehndi and other categories waitlist/OFF.
- Providers OFF until their gates: Razorpay live payments, SMS,
  WhatsApp auto-send, Bedrock. Email OTP and manual UPI are pilot paths.

## Build identity
`GET /healthz` and `/api/state` `backend.config` now expose public-safe
`environment`, `buildSha`, and flag booleans only. Set `BUILD_SHA` (or
`GIT_COMMIT`) to the deployed commit at deploy time; invalid/missing
values report `unknown`. No secret values are exposed.

## Environments
`MUHURAT_ENV` names the environment: `development`, `staging`, or
`production` (aliases dev/stage/prod). Each environment must use separate
DynamoDB table, Lambda/API, Amplify app/branch, secrets, provider keys,
and data. No environment may share production data or credentials.

Unset `MUHURAT_ENV` = `pilot-legacy`: current supervised Hyderabad pilot
and labelled demo behaviour, preserved for compatibility. It is **not**
real production. Before real launch, set `MUHURAT_ENV=production`
explicitly; then every real feature below fails closed unless its flag
is exactly `1` and its provider/legal/supply gates pass.

Invalid `MUHURAT_ENV` values resolve to `invalid` and enable nothing.

## Feature flags (all default OFF)
Only exact `1` enables. Missing, `0`, `true`, `yes`, or typos stay OFF.
Provider keys alone never enable a feature in staging/production.

| Flag env | Controls |
|---|---|
| FEATURE_REAL_BOOKING | real customer booking |
| FEATURE_REAL_POOLING | real (non-demo/pilot) pooling |
| FEATURE_MEHNDI | Mehndi category |
| FEATURE_OTHER_CATEGORIES | categories beyond Party Makeup/Mehndi |
| FEATURE_CITY_BOOKING | booking in an enabled city |
| FEATURE_COMMISSION | 10% commission charging/ledger |
| FEATURE_FOUNDING_OFFER | founding-artist 0% offer |
| FEATURE_MANUAL_UPI | manual UPI proof path |
| FEATURE_LIVE_PAYMENTS | Razorpay live payment orders |
| FEATURE_SMS | SMS OTP/provider |
| FEATURE_WHATSAPP | WhatsApp auto-send |
| FEATURE_EMAIL_MARKETING | marketing email (not transactional OTP) |
| FEATURE_BEDROCK | Bedrock parsing (also needs USE_BEDROCK=1) |
| FEATURE_REVIEWS | public reviews/ratings |
| FEATURE_PROVIDER_SANDBOX | Razorpay test keys, dev/staging only (PR13) |
| FEATURE_EMAIL_TRANSACTIONAL | transactional email OTP (not marketing) |
| FEATURE_SUPPORT | support ticket creation (PR15) |

Enforced now: manual UPI, Razorpay configured state/orders, SMS
configured state, Bedrock. Remaining flags are declared/resolved and
exposed for the PRs that build those features; they must check
`featureEnabled(env, flag)` server-side before acting.

## Config inventory (names only, never values)
Runtime: MUHURAT_ENV, BUILD_SHA, ALLOWED_ORIGIN, TABLE_NAME, AWS_REGION,
STORAGE_MODE, DISABLE_DYNAMODB, BACKUP_BUCKET, SNAPSHOT_WARN_BYTES,
SNAPSHOT_MAX_BYTES.
Auth/admin: ADMIN_BOOTSTRAP_SECRET (remove/disable in PR5), OTP_REQUIRED,
OTP_DEV_CODE_ENABLED (never in production).
Email OTP: EMAIL_OTP_PROVIDER, EMAIL_FROM, EMAIL_FROM_NAME,
BREVO_API_KEY, SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS.
SMS: OTP_PROVIDER, OTP_API_KEY, OTP_TEMPLATE_ID, OTP_ACCOUNT_SID,
OTP_FROM, OTP_SENDER_ID.
Payments: MANUAL_UPI_ID, MANUAL_UPI_PAYEE_NAME, RAZORPAY_KEY_ID,
RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET.
Contact vault: CONTACT_KMS_KEY_ID, CONTACT_HMAC_KEY_ID.
Routing/AI: OSRM_ENABLED, OSRM_BASE_URL, USE_BEDROCK, BEDROCK_MODEL_ID.
Alerts: ALERT_SNS_TOPIC_ARN, ALERT_SNS_CONFIGURED.

## Secrets guidance
- Store secrets only in Lambda environment encryption / AWS Secrets
  Manager / SSM SecureString, least-privilege IAM per environment.
- Never commit `.env` values, paste secrets in chat/GitHub/screenshots,
  or expose them in frontend, logs, health, or state responses.
- Rotate immediately if exposed. Separate test/live provider keys.
- `.env.example` lists names with empty values only.

## Rollback
Revert this PR, or unset `MUHURAT_ENV`/flags to return to pilot-legacy
behaviour. No data migration, provider, or cloud change is included.
