# PR13–PR16 — Provider sandbox, communications, support, monitoring/backup

All flags OFF by default. Nothing in this PR deploys, enables a provider,
sends a message, or takes money. Legacy pilot (`MUHURAT_ENV` unset) keeps
existing supervised behaviour; every rule below applies to an explicitly
named environment.

## PR13 — Provider adapters, sandbox only

`razorpayProviderMode()` (`src/ops.js`) is the single gate, surfaced in
`providerStatus().razorpay` (`mode`, `sandbox`, `live`, `keyKind`, `reason`):

| Environment | Flag | Key | Result |
|---|---|---|---|
| development/staging | `FEATURE_PROVIDER_SANDBOX=1` | `rzp_test_…` | sandbox configured, no real money |
| development/staging | sandbox flag OFF | any | OFF |
| development/staging | any | `rzp_live_…` | **blocked** |
| development/staging | `FEATURE_LIVE_PAYMENTS=1` | any | **blocked** |
| production | `FEATURE_LIVE_PAYMENTS=1` | `rzp_live_…` | live configured |
| production | live flag OFF | any | OFF |
| production | any | `rzp_test_…` | **blocked** |
| production | `FEATURE_PROVIDER_SANDBOX=1` | any | **blocked** |
| any explicit | both flags `1` | any | **blocked** |
| any explicit | any | unknown key shape | **blocked** |

Order creation, refund creation, checkout-signature verification and the
webhook all fail closed when the mode is OFF/blocked in an explicit
environment. Sandbox test matrix before any live key: order create,
checkout success/failure signatures, webhook captured/failed/refund,
duplicate webhook, amount/currency mismatch — all with test keys in
staging only.

## PR14 — Communications consent + STOP (all channels OFF)

Channels are independent: `sms`, `whatsapp`, `email_marketing`,
`email_transactional`. Each needs, in an explicit environment, its own
flag exactly `1` (`FEATURE_SMS`, `FEATURE_WHATSAPP`,
`FEATURE_EMAIL_MARKETING`, `FEATURE_EMAIL_TRANSACTIONAL`) **and** recorded
consent (`communications-consent-v1`) **and** no active STOP suppression.
Marketing consent never enables transactional OTP, and vice versa.

- `POST /api/communications/consent` — explicit boolean per channel.
- `POST /api/communications/stop` — explicit channel is mandatory (one
  channel or `all`; missing channel refuses, never silently stops all);
  immediate, idempotent, cancels queued manual notifications for that
  channel only (legacy channel-less rows scope to WhatsApp), sends
  nothing itself.
- `GET /api/communications/me`, `GET /api/admin/communications` (summary
  counts only, no identities).
- WhatsApp manual queue: queueing requires flag+consent+no STOP in
  explicit env; mark-sent/retry refuse with `OPTED_OUT` after STOP/opt-out.
  Nothing auto-sends; there is no BSP adapter in this PR.
- Fresh explicit opt-in clears only that channel's suppression.

## PR15 — Support + admin operations

- `FEATURE_SUPPORT=1` required for new tickets in explicit env; existing
  tickets stay admin-visible/resolvable if the flag is turned OFF.
- `POST /api/support/tickets` (auth, rate-limited, **mandatory**
  idempotency key in body or `Idempotency-Key` header — missing/blank/
  oversized refuses, same key + different payload incl. priority
  conflicts; category/subject/body validated; linked pool/payment must
  belong to the requester), `GET /api/support/tickets` (own, or all for
  admin), `POST /api/support/tickets/:id/message`,
  `POST /api/admin/support/tickets/:id/status` (admin). **Every support
  mutation requires `expectedVersion`** as the exact integer version
  loaded: missing/non-integer refuses, stale conflicts `409`, no silent
  overwrite. Resolution/closure note required, audited.
- Admin internal notes are never shown to the ticket owner. User reply
  reopens `waiting_user`/`resolved` to `in_progress`; closed is final.
- First-response target reporting: 24h (4h high priority) in monitoring.
  Reporting only — no message is sent by the SLA check.

## PR16 — Monitoring, backup verification, runbooks

- `monitoring()` now includes `operationalHealth` (ok/warn/critical with
  named checks: provider mode, environment, backup age/independence,
  snapshot size, dual-write, support SLA, failed notifications, stale
  manual-UPI proofs), `support` and `communications` summaries.
- `POST /api/admin/backup/verify` (admin, rate-limited, audited) verifies
  a downloaded backup without restoring it anywhere: format, not
  redacted, SHA-256 over the exact snapshot string, in-memory restore,
  and **mandatory exact headline counts** (`users, vendors, pools,
  payments, payouts, refunds, notifications, audit, waitlist` — all
  present as non-negative integers, no extras, each matching the
  restored store / waitlist export). A backup without counts never
  verifies. Response never echoes the snapshot.
- Backup runbook: hourly scheduled independent artifact (existing);
  weekly admin download stored off-AWS; verify with the endpoint above or
  `node scripts/restore-backup-check.mjs <file>`; real restore only with
  Akshat approval into an isolated table first, verify counts/login, then
  decide cutover. Never overwrite production blindly.
- Incident runbook: health `critical` (blocked provider mode / invalid
  env) → check `providerStatus` reason, fix flag/key mismatch, never
  paste secrets into chat/tickets. Backup `warn` → check scheduled job +
  storage write, download admin backup, verify checksum. Support SLA
  `warn` → admin replies from ticket queue. STOP complaint → confirm
  suppression record exists and queued items are `cancelled_opt_out`
  before any further contact.
- Alerts: CloudWatch alarms exist; SNS/email notification remains
  owner-pending (see provider setup checklist). No new paid service.

## Rollback

Revert the PR. New store fields (`supportTickets`,
`communicationConsents`, `communicationSuppressions`, `opsSeq`) are
additive and ignored by older code. No migration, no flag or provider
state changes.
