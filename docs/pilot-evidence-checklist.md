# Supervised pilot evidence — checklist & report template (Step 9)

**Evidence status: PENDING real supervised pilot.**
Nothing in this file is evidence yet. Do not fill any row from demo,
simulation, or harness runs. A row becomes evidence only when a real,
supervised Hyderabad pilot run happens and a human records it here with
date, people present, and links/screenshots.

Local readiness check (not evidence): `node scripts/pilot-e2e-harness.mjs`
runs the labelled demo journey + last-seat concurrency race and reports
`evidenceStatus: PENDING_REAL_SUPERVISED_PILOT`.

## Honest limits (keep in every report)

- Supervised Hyderabad pilot (5–10 salons), not general production.
- Pilot is free; no platform fee is fixed. Never quote a per-pool price.
- Party Makeup pooling only; Mehndi pooling OFF (`live: false`).
- Manual UPI proof + admin verification; payouts manual with real UTR.
- Razorpay / SMS / WhatsApp auto-send / Bedrock: OFF and labelled.
- Artist verification: proof of work required, certificate not required.
- Demo/sample data is labelled and never counts as pilot evidence.

## Before the supervised run

- [ ] 3 real salons confirmed for one date/area, each with extra party-makeup bookings
- [ ] 1 primary artist + 1 backup artist, proof of work checked by admin
- [ ] Artist day rates set by the artists themselves (runtime amounts)
- [ ] Admin present for the whole run; manual UPI ID configured and verified
- [ ] Customer consent confirmed by each salon for pooled artist
- [ ] Rollback/cover plan agreed if the pool does not complete

## During the run (record actuals only)

| Step | Expected | Actual (fill during run) | Time | By whom |
|---|---|---|---|---|
| Salons add bookings | Pool reaches 6/6 exactly once | _pending_ | | |
| Artist invited | Route state `invited`, not confirmed | _pending_ | | |
| Artist accepts / rejects | Backup invited on reject, fee approval if costlier | _pending_ | | |
| Backup fee approval | Every salon + admin approve runtime amount | _pending_ | | |
| Route confirmed | Route state `confirmed` only after accept + approvals | _pending_ | | |
| Manual UPI proof | Each salon submits UTR before deadline | _pending_ | | |
| Admin verification | Statement checked, payment `verified_paid` | _pending_ | | |
| Artist payout | Manual payout with real UTR recorded | _pending_ | | |
| Refund path (if any) | Refund to original payer, UTR recorded | _pending_ | | |

## Concurrency evidence (real run)

- [ ] Two salons adding the last seats at the same time: one succeeds, pool stays 6/6, trigger fires once
- [ ] Duplicate submit (same idempotency key) does not double-add
- [ ] Record: date/time, pool id, screenshots of both results

## Report template (copy per run)

```
Run date/time (IST):
Area / pool date:
Salons (real names, consent to record):
Artists (primary / backup):
Bookings pooled: _/6
Route outcome: confirmed / backup used / unfilled / cancelled
Backup fee amount + who supplied/approved:
Payments: submitted _/3, verified _/3, refunded _ (UTR last-4 only)
Payout: amount, UTR last-4, date
Problems found:
Screenshots/links:
Admin sign-off:
```

## Sign-off rule

Step 9 is complete only when at least one full supervised run above is
filled with real actuals and admin sign-off. Until then, report Step 9 as
"harness + checklist ready, real evidence pending".
