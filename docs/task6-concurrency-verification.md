# Task 6 — Real AWS DynamoDB concurrency gate: PASS

Date recorded: 24 Dec 2026. Status: **PASS via temporary Lambda AND CloudShell**
against real DynamoDB. Temporary test table `MuhuratOverflowTest` was created
and deleted; only production `MuhuratOverflow` remains. Mehndi was not
enabled (`live:false`) and nothing was deployed for this test.

## Exact output (as reported by Akshat, 24 Dec 2026)

- Parallel overlap: `success 1, conflict 19` — exactly one winner under 20
  concurrent requests, zero double-booking.
- Team all-or-nothing: `team conflict failed: true, a2 index rows: 0` — no
  partial team member reserved.
- Idempotency: `idempotent duplicate: true` — retries return the original
  without duplicate writes.
- Hygiene: `MuhuratOverflowTest` created and deleted; only production
  `MuhuratOverflow` remains; Mehndi not enabled; nothing deployed.

## What this proves

- Atomic artist/team reservation holds under real concurrent DynamoDB writes.
- Team reservation is all-or-nothing (no partial member rows on conflict).
- Idempotent retries do not create duplicate writes.

## Remaining gate before Mehndi

Task 8 only: real Mehndi artist duration/pricing/capacity from 2–3 working
artists + finalized policies, then Akshat's explicit approval. Mehndi stays
`live:false, placeholder:true` until then.
