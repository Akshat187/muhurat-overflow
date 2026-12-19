# Production session isolation fix + admin migration

## Bug
The frontend sent `x-demo-session` on every request and Lambda used it to pick
the DynamoDB snapshot for **every** route. Real accounts therefore lived in a
per-browser demo snapshot: a salon registered in one browser was invisible to
an admin in another browser.

## Fix (not deployed until Akshat approves)
- Demo isolation now applies **only** to unauthenticated demo actions
  (demo pool bookings, demo artist accept/reject, demo state).
- One shared production snapshot `STATE#production` is used for: any request
  with an `Authorization` header, `/api/auth/*`, `/api/admin/*`,
  `/api/payments/*`, `/api/payouts/*`, `/api/notifications/*`, vendor
  application (`POST /api/vendors`), vendor approve/reject, vendor find,
  non-demo vendor/artist actions, and the hourly scheduler.
- Frontend also stops sending `x-demo-session` when signed in or calling a
  production path (defence in depth; Lambda routing is authoritative).

## Migrating Akshat's existing admin
The first admin was created before this fix, so it may exist only inside that
browser's demo snapshot (`STATE#demo#<uuid>`). Do **not** delete that browser's
site data before claiming.

1. In Lambda env (Akshat only, never in chat/git), set
   `ADMIN_BOOTSTRAP_SECRET` to a long random value. This also protects
   first-admin creation in any fresh environment.
2. Deploy this fix (Lambda + frontend) after approval.
3. In the **same browser** that created the admin, open
   `https://muhurat.amplify.app/#auth`, expand
   “Admin created before the production fix?”, enter admin email, admin
   password, and the bootstrap secret, then **Claim production admin**.
   The server verifies the password against the demo snapshot and the secret
   against Lambda env (timing-safe), copies the admin into
   `STATE#production`, audits `admin_claimed_from_demo_snapshot`, and logs in.
4. Verify in a second browser/incognito: normal admin login works, and a new
   salon registration appears Pending in admin and can be approved.
5. Optional hardening after claim: keep `ADMIN_BOOTSTRAP_SECRET` set (it only
   gates first-admin/claim), or rotate it.

CLI alternative (same endpoint, secrets via env only):

```bash
API_BASE=https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com \
DEMO_SESSION=<uuid from that browser sessionStorage muhurat-demo-session> \
ADMIN_EMAIL=... ADMIN_PASSWORD=... ADMIN_BOOTSTRAP_SECRET=... \
node scripts/admin-claim.mjs
```

The script prints only success/failure, never the password, secret, or token.
After a successful claim, log in normally with email + password.

## Notes
- Claim fails closed: 503 if `ADMIN_BOOTSTRAP_SECRET` is unset, 403 on wrong
  secret, 401 on wrong admin password, 409 if production already has a
  different account with that email/phone.
- Demo snapshots are left untouched by the claim; demo judges keep isolated
  4/6 → 6/6 sessions.
- Production snapshot still contains the labelled demo seed vendors/pool, so
  public Find Salons and the pool story keep working honestly labelled.

## Admin recovery (old admin email/password lost)
If the claim above fails because the old admin email/password are not known,
use **Admin claim → or recover admin** on the auth page
(`POST /api/admin/recover-production`):

- Works **only while the shared production store has no admin at all**.
  The moment any production admin exists, recovery returns
  `403 ADMIN_RECOVERY_CLOSED`, even with the correct secret.
- Requires `ADMIN_BOOTSTRAP_SECRET` in Lambda env (owner-set, timing-safe
  compare, never stored/logged). Unset = `503 RECOVERY_NOT_CONFIGURED`,
  wrong secret = `403`. Secret guessing is rate-limited
  (20 rejected attempts/hour, then `429`).
- Owner enters name, new email, 10-digit mobile, Hyderabad area and a new
  10+ character password. A fresh production admin is created and logged
  in; it then works in every browser.
- If that email already belongs to a non-admin production account, that
  account is promoted to admin, its password is reset and its old sessions
  are revoked. A mobile owned by a different account returns `409`.
- Every attempt is audited (`admin_recovery_created`,
  `admin_recovered_existing_account`, `admin_recovery_rejected` with reason);
  secret and password never appear in audit or storage.
- After recovery, save the new admin email/password in a password manager.
  Recovery is then closed; further admins are created by the existing admin.
