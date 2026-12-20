# Muhurat Overflow — DynamoDB entity storage V3 (dual mode deployed + verified 20 Dec 2026)

Date: 20 Dec 2026. Design: table V3 preview (one physical table
`MuhuratOverflow`, separate proper rows per entity, verification pipeline
rows, GSI1–GSI5, TTL attribute). This doc records what code now exists,
what was verified, and what still needs Akshat approval. **Update 20 Dec 2026: Lambda deployed with STORAGE_MODE=dual and verified live — IAM BatchGet/BatchWrite scoped to MuhuratOverflow, ENTITY#production manifest itemCount 156, entity rows (USER/VENDOR/POOL/VERIFICATION etc.) present, STATE#production snapshot version 49 still present and source of truth, live pool 4/6, no AccessDenied. GSI/TTL are not yet on the live table.**

## What is implemented

- `src/entity-store.js` — storage layer:
  - `storeToEntityItems(store)` converts the in-memory store / snapshot
    into V3 items: USER, EMAIL/PHONE locks, VENDOR, AVAILABILITY,
    VERIFICATION case + STEP rows, POOL, POOLKEY lock, BOOKING
    (`BOOKING#<vendorId>#<slot>`), ASSIGNMENT, LEDGER (frozen split),
    LEDGER_ENTRY, TRACE, ARTIST_CLAIM, PAYMENT, PAYOUT, REFUND, UTR locks,
    SESSION (token hash), OTP (purpose in PK), IDEMPOTENCY (key hash),
    NOTIFICATION, AUDIT, RATE_LIMIT, WEBHOOK_EVENT, BACKUP_RECORD, SYSTEM.
  - GSI attributes written sparsely: GSI1 pools by date/area, GSI2 vendors
    by type/area, GSI3 vendor bookings/payments, GSI4 availability by
    date, GSI5 admin queues (pending verification/vendor/payment/payout,
    present only while pending).
  - Plain phone/UTR/password/token never written: phone/UTR hash +
    last-4, scrypt password digest, session token hash, OTP code hash.
  - Duplicate email/phone/UTR and item-key collisions are returned as
    `conflicts`, never silently overwritten.
  - `entityItemsToStore(items)` rebuilds the store the rules engine uses.
  - `reconcileEntityMigration(store, items)` — 16 checks: row counts,
    booking rows, pool counter = booking rows, caps (≤3 salons, ≤2/slot,
    ≤6), ledger shares = guarantee fee, paid/payout totals, unique locks,
    no plain phone/UTR, round-trip counts, verification cases.
  - `migrationBackup` / `verifyMigrationBackup` — checksum + restore-check.
  - DynamoDB AttributeValue marshalling without a new dependency.
- `STORAGE_MODE` in Lambda (`src/lambda.js`), default `snapshot`:
  - `snapshot` — today's behaviour, unchanged. Source of truth.
  - `dual` — snapshot stays source of truth; entity items also written
    every save (manifest + BatchWrite, stale keys deleted). Entity write
    failure is logged for reconciliation and never repeats a provider
    side effect or fails a request whose snapshot save succeeded.
  - `entity` — entity items are source of truth (manifest + BatchGet
    load, version-checked manifest save); snapshot item is rollback only.
    First entity load falls back to the snapshot so cutover can start
    from existing data.
  - Only the shared production scope migrates; demo sessions keep their
    isolated snapshot. Unknown mode values are refused.
- Hash-aware duplicate checks so migration does not break rules:
  register/vendor phone duplicates compare `phoneHash`, manual-UPI and
  payout UTR duplicates compare `utrHash`, OTP code hash is over
  `identityHash` (legacy records still verify), SMS OTP login matches
  `phoneHash`, booking idempotency replay checks raw and hashed keys.
- `scripts/migrate-entity-v3.mjs` — migration dry run (default) and a
  guarded `--apply` backfill (conditional puts, refuses without
  `ENTITY_MIGRATION_APPROVED=1` + `TABLE_NAME` + passing reconciliation +
  zero conflicts). Writes `backup.json`, `entity-items.json`,
  `reconciliation.json`, `report.md`.
- `infra/template.yaml` — GSI1–GSI5, TTL on `expiresAt`, and
  `STORAGE_MODE: snapshot` added to the template only.
- `scripts/make-deploy-package.sh` — Lambda zip now includes
  `src/entity-store.js`.

## Verified locally (20 Dec 2026)

- Full test suite passes including 11 new entity tests
  (`test/entity-store-v3.test.js`): row shapes, no plain secrets,
  round-trip 6/6, duplicate conflicts, same-salon two slots, OTP purpose
  separation, expired session/OTP skip, marshalling, backup tamper
  refusal, Lambda dual/entity/snapshot modes with fake persistence
  (entity register → login → duplicate-phone blocked).
- Migration dry run on a synthetic fixture (demo pool 6/6 confirmed,
  fixture salon pending, fixture artist approved, manual-UPI payment +
  pending payout): 63 entity items, 0 conflicts, all 16 reconciliation
  checks pass, backup checksum + restore-check pass. Output in
  `workspace/your_files/muhurat-entity-v3-migration/`. This is a fixture,
  not production data; real migration must run `--input` on a production
  backup export.

## Honest limits — read before flipping anything

1. **Dual mode live, snapshot still source of truth.** Frontend
   deployment `9g03ws5rdo`; Lambda runs STORAGE_MODE=dual (224/224 at live deploy; local suite now 260/260, not deployed yet).
   Entity-only cutover has not happened.
2. **GSI/TTL not on the live table.** Adding GSI1–GSI5 + TTL is an AWS
   table change needing Akshat approval + cost check (on-demand pilot
   traffic should be cents, but verify in Cost Management first).
3. **Entity load reconstructs the whole store** (manifest + BatchGet),
   it does not yet use per-query GSI reads in the API. That removes the
   400 KB single-item ceiling and gives proper rows, but request cost
   still scales with total state until access patterns are rewired.
4. **Plain phone is not in entity rows** (V3: hash + last-4). After an
   entity cutover, admin call/video verification and WhatsApp `wa.me`
   links cannot read the number from the DB. Decide before cutover:
   re-collect phone at verification, or add an encrypted-phone field
   with a KMS key. Duplicate checks keep working via hash either way.
5. **Legacy verification evidence is `not_recorded`.** Approved vendors
   get a `legacy_migration` case; call/proof/penny-drop passes are never
   fabricated. First payout after migration still needs a real
   penny-drop if none is recorded.
6. **Manifest race window:** entity save checks manifest version, writes
   items, then conditionally writes the manifest. Two concurrent writers
   can interleave item writes; the loser gets a version conflict and
   retries the request (provider routes return reconcile-409 as today).
   Per-entity transactions (TransactWriteItems) are the next hardening
   step before high pilot traffic.
7. Manual verification stays manual (not automated KYC), manual UPI
   stays manual (not a gateway), OSRM travel stays an estimate.

## Cutover sequence (after submission, with approval)

1. Export production backup; run dry run with `--input`; all checks pass,
   zero conflicts. Keep backup 7+ days.
2. Approve + add GSI1–GSI5 and TTL to `MuhuratOverflow` (Sydney); verify
   cost in Cost Management.
3. Deploy Lambda with `STORAGE_MODE=dual`; run pilot traffic; compare
   entity checksum/counts against snapshot daily; fix drift.
4. Quiet window: flip `STORAGE_MODE=entity`; verify register/login,
   pending blocked, admin approve, pool 4/6 → 6/6, reject → backup fee
   approval, zero-gap blocked, double-book blocked, duplicate UTR
   blocked, payout without UTR blocked, OTP login ≠ register.
5. Keep snapshot item untouched as rollback for 7 days. Rollback = flip
   back to `snapshot`.
6. Cleanup only after 7 stable days + fresh backup.
