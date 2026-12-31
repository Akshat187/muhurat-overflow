# PR3+PR4 — Schema, migration framework, demo/test isolation

No real-data migration in this PR. `src/schema.js` is the contract:
entities users, artists, verification, services, prices, availability,
cities, waitlist, enquiry, pools, bookings, quotes, founding, commission,
payments, refunds, cancellations, payouts, invoices, notifications,
consent, outreach, audit, support. Money fields are integer paise
(`*Paise`), one rounding rule, idempotency keys validated, explicit
state machines, schemaVersion on every record.

Migration: versioned registry, `planMigration()` pure dry-run
(classify + count, writes 0). Real migration requires Akshat approval +
verified backup + staging rehearsal (`assertMigrationApproved`), separate
production-migration PR later. Rollback: revert PR; no data written.

Classification: REAL_VERIFIED / REAL_UNVERIFIED / TEST / DEMO / UNKNOWN.
Trust boundary: a supplied `record.dataClass` is never trusted (forged
values are ignored). REAL_VERIFIED is assigned only by trusted server
verification/admin (`assignDataClass`) with validated evidence passed
separately: approved status, reviewer, proof refs, subject match,
consent + decision dates fresh (≤365 days, not future/expired), and
record approved/approved_for_listing. Demo/test/unknown can never
promote; public real listing requires that trusted evidence + approval.
Awaited registrations are REAL_UNVERIFIED leads. State changes use the
explicit `TRANSITIONS` graph; unlisted transitions are denied.

Demo isolation: `FEATURE_DEMO` flag. Legacy pilot (MUHURAT_ENV unset)
keeps labelled demo. Explicit development/staging needs FEATURE_DEMO=1.
Production: demo seed/reset always 403 DEMO_DISABLED, even if flag set.
Fixed ₹4,500 category fee removed from category registry, public
categories, assignment fallbacks, calculator defaults and UI defaults.
₹4,500 remains only on labelled demo artist Priya / demo-engine example.
Real artist price comes only from artist profile; missing price = pending,
never invented. Mehndi/providers OFF, Party Makeup pooling preserved.

## Trust, validation, demo fail-closed (PR28 fix)
- REAL_VERIFIED only via branded `createTrustVerifier` (DB lookup or server-signed evidence); caller-supplied evidence/source/role alone never suffices.
- `validateRecord` enforces declared fields only, required fields, and types (string/integer/paise/date/datetime/string[]/status/dataClass).
- Demo seed/reset and demo artists fail closed when MUHURAT_ENV is unset/invalid/production; only explicit development/staging + FEATURE_DEMO=1 (or NODE_ENV=test) enables demo.
