# Phase 1 foundation (flag OFF, not deployed)
Categories: party-makeup live POOL; mehndi POOL live:false placeholder:true (no invented numbers); photographer/dj/tent/caterer/pandit/band WAITLIST.
APIs: GET /api/catalog/categories, POST /api/waitlist (email+consent, optional phone hash/last4, duplicate lock, rate limit; Lambda writes WAITLIST#/WAITLISTLOCK# via TransactWriteItems outside manifest), GET /api/admin/waitlist (admin; local store — Dynamo query wiring before deploy), disabled booking 403 CATEGORY_NOT_LIVE.
Reservation prototype src/reservation.js: RESDAY version gate, RESRESOURCE index, team atomic, idempotency 7d, saga reconcile, manifest prefix guard in saveEntities. No live category uses it.
Real AWS concurrency gate: scripts/aws-concurrency-check.mjs — NOT run (needs Akshat approval for test table/cost). Run before enabling Mehndi.
Pending before deploy: admin waitlist Dynamo query, real AWS test, Mehndi artist data, manifest-atomicity separate task.
