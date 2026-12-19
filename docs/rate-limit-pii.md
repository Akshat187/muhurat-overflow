# Rate limiting and PII (audit polish, local — not deployed)

## Rate limits (persisted in the snapshot, identities hashed)
`src/ratelimit.js`, wired in `src/api.js`. Source IP comes from API
Gateway `requestContext.http.sourceIp` in Lambda (client-supplied
`x-source-ip` is overwritten/deleted) and from the socket in the local
server. The stored key is `sha256(bucket|ip|email-or-phone)` — the
snapshot never stores a raw IP, email or phone for rate limiting.

| Route | Bucket | Limit |
|---|---|---|
| `POST /api/auth/login` | login (IP+email) | 10 / 15 min |
| `POST /api/auth/register` | register (IP+email) | 5 / hour |
| `POST /api/vendors` (anonymous join) | vendorJoin (IP+phone) | 5 / hour |
| `POST /api/parse` | parse (IP+session/user) | 30 / hour |
| OTP request | existing OTP limiter | 3 / hour + 60s cooldown |
| Admin recovery | existing secret-guess limiter | 20 rejected / hour |

Over-limit returns HTTP 429 `RATE_LIMITED` with a `retry-after` header
and an audit entry `rate_limited` containing only the bucket name.
This is a pilot abuse brake. At scale, add API Gateway throttling/WAF
and a captcha on public join; do not claim those until configured.

## PII handling
- Public vendor/user views expose `phoneMasked` only (`••••••1234`);
  full phone never appears in `/api/state` for anonymous or other users.
- Audit details contain ids/roles/status only; OTP audit keeps last-4.
- WhatsApp `wa.me` links contain the opted-in user's number and are
  visible only to admin (queue) or that user — required for manual send.
- Passwords: scrypt digests. Session tokens: SHA-256 hashes only.
- Rate-limit identities: SHA-256 hashes only (above).
- Remaining honest limit: phone/email are stored plain inside the
  private DynamoDB snapshot (needed for login/OTP/WhatsApp). Encrypting
  fields at rest with KMS is a pre-scale step, not claimed done.
