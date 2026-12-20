# Muhurat Overflow — submission form answers (paste-ready)

> **20 Dec 2026 update (supersedes older numbers below; dated counts further
> down are history):** supervised pilot-ready workflow, not general
> production. Tests **260/260**, GitHub commit `18d3139`, CI #24 success.
> Final Lambda deployed 20 Dec evening; final Amplify frontend deploy
> still pending/retrying (AWS internal error), so live frontend remains
> deployment **9g03ws5rdo**, live pool 4/6 verified. Demo video:
> https://youtu.be/8Mu2rmVKx-0
> Live now: pool, backup artist, fee approval, real Salon/Artist accounts and
> labelled demo. Pending owner setup: OTP delivery, Razorpay gateway/real
> settlement and WhatsApp auto-send are disabled until owner keys/setup.
> Payment shown in the demo is **SIMULATED — no money moved / no gateway /
> no settlement**. If a pool does not reach 6/6 by the 48-hour cut-off, it
> is released: no artist is confirmed and no pool fee is due. Consensus UI, admin trust, TC-05 to TC-10 and T22 occupancy fixes are deployed and live-verified (pool 4/6).


Copy each block below into the matching form field. True live state as of
18 Dec 2026. Bedrock is OFF — the wording below already says so honestly.

## Title

```
Muhurat Overflow
```

## One line

```
On a peak winter wedding date, nearby salons pool the extra party-makeup bookings they would otherwise reject — at 6/6, one freelance artist is booked for a staggered full-day route and the fee is split by rules.
```

## Problem

```
Winter muhurat dates concentrate demand: every salon is full on the same day. A small salon with 2 staff gets extra party-makeup requests it must reject — lost money. A good freelance artist will not come for only 2 clients on a peak date; they demand a full-day minimum guarantee (₹4,500 for 6 makeups). So one salon alone cannot hire the artist. Pooling is economically mandatory, not a nice-to-have.
```

## Solution

```
Muhurat Overflow pools overflow demand across 3 nearby salons. The demo pool starts at 4/6 (Salon A 2 bookings at 10:00, Salon B 2 at 13:00). When Salon C adds 2 at 16:00, the pool hits 6/6 exactly once, one freelance artist is assigned a staggered route (10:00 → 13:00 → 16:00, never double-booked), and the ₹4,500 artist fee is split by rules: ₹1,500 per salon, so each salon has ₹8,500 after artist fee from its ₹10,000 bookings (before other salon costs, not profit) — money it would have rejected. If the artist rejects, a backup artist (Neha, ₹4,800) is auto-invited and the split is recomputed (₹1,600 each, ₹8,400 after artist fee). A Hinglish chat box ("25 Dec 2 extra makeup Sector 12 4pm 5000 each") is parsed into the form, and a human confirms before anything is added. AI never computes money or assignments — deterministic rules decide.
```

## Innovation — how is this different from WedMeGood / WedEazzy / Wedzi / Wedvue?

```
WedMeGood, WedEazzy, Wedzi and Wedvue are vendor-listing marketplaces: a customer searches and books one vendor. None of them pools overflow demand across competing salons to cross an artist's full-day guarantee threshold. Muhurat Overflow is not a listing site; its core is the threshold mechanism — 6/6 counter, exactly-once trigger, staggered artist route, fair revenue-based fee split, and artist-reject auto-failover to a backup. The customer is the salon that is losing bookings, and the product turns rejected bookings into kept revenue.
```

## AWS services used (with proof)

```
All backend resources are in Sydney (ap-southeast-2), spend limit kept.
- AWS Amplify — live website https://muhurat.amplify.app/ (live frontend deployment 9g03ws5rdo, final frontend deploy pending/retrying; GitHub 18d3139, CI #24 success, tests 260/260; final Lambda deployed). The site labels itself "Live AWS backend — API Gateway + Lambda + DynamoDB" and the demo data is labelled.
- Amazon API Gateway — public API https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com (health check: /healthz).
- AWS Lambda — function muhurat-overflow-api runs the deterministic rules engine: slot-clash check, proportional fee split, idempotency keys, backup reassignment, vendor gate.
- Amazon DynamoDB — table MuhuratOverflow stores the versioned pool state with conditional writes, so the 6/6 trigger fires exactly once even under duplicate taps. Verified live 18 Dec 2026: 6/6 split (per salon ₹10,000 / ₹1,500 / ₹8,500; totals ₹30,000 / ₹4,500 / ₹25,500) stayed after page refresh, artist Reject invited backup Neha at ₹4,800 and also stayed after refresh, then the pool was reseeded to 4/6.
- Amazon EventBridge — hourly tick runs the cut-off / reminder checks (48-hour incomplete-pool release, 24-hour route reminder), logged in-app. No SMS is claimed.
- Amazon Bedrock (Nova Micro) — wired in code behind a switch (USE_BEDROCK) for Hinglish/Hindi chat to strict JSON, but it is OFF today (USE_BEDROCK=0, waiting on AWS sign-in). The labelled local parser does the parsing today (parse source "local"). We do not claim Bedrock is live; it will only be turned on after a verified live test. Either way, AI never computes money or assignments.
Tests: 260/260 passing, GitHub 18d3139, CI #24 success. Final Lambda deployed; final Amplify frontend pending/retrying, live frontend 9g03ws5rdo.
```

## How to test in 60 seconds

```
1. Open https://muhurat.amplify.app/ — no login. The pool is seeded 4/6 (Salon A 2 @ 10:00, Salon B 2 @ 13:00) and labelled "Live AWS backend — API Gateway + Lambda + DynamoDB". Demo data is labelled.
2. Paste in the chat box: 25 Dec 2 extra makeup Sector 12 4pm 5000 each — tap Read chat, check the filled form, confirm.
3. Add Salon C's 2 bookings @ 16:00 → 6/6, POOL FULL, route 10:00 → 13:00 → 16:00, split ₹1,500 per salon, each ₹8,500 after artist fee. Refresh the page: 6/6 stays (DynamoDB).
4. Tap artist Reject → backup Neha is invited at ₹4,800, split becomes ₹1,600 each, ₹8,400 after artist fee.
5. Scroll the Pool activity panel: every backend decision is listed with its AWS service. Use Judge Reset to go back to 4/6.
```

## Scale

```
Each pool has 3 salons and one artist route for one date, area and service. The same model runs as unlimited pools across India — a new pool per muhurat date and locality. Party Makeup is live end-to-end today; Mehndi, DJ, Photographer, Tent & Heaters, Caterer, Pandit and Band are shown as "Coming next" (threshold configs), not claimed live.
```

## Data and vendor supply

```
Vendors and artists join only by opt-in through the public Join Vendor form. We never search for workers' personal numbers, scrape contacts, or message people who did not join. Demo vendors/artists in the live demo are clearly labelled sample data — there are no real vendors yet, and no ratings are claimed. Phone numbers are masked in every public view.
```

## Vendor verification

```
Join Vendor form → Pending → admin checks the Maps/Instagram proof link → Verified badge. Only verified (or clearly labelled demo) vendors can add bookings; pending and rejected vendors are blocked by the rules engine. Real launch still needs mobile OTP and shop-photo/location verification — not claimed live today.
```

## Languages

```
Full English + Hindi UI toggle (default English). The chat box accepts Hinglish/Hindi-style typing like WhatsApp and fills the form for human confirmation.
```

## Honest limits

```
- Demo vendors/artists are labelled sample data; there are no real vendors yet.
- No payments, refunds, WhatsApp sending, SMS, OTP, or ratings — none is claimed. Payment today is direct, record only.
- Bedrock is wired in code but OFF (USE_BEDROCK=0); the labelled local parser does the language parsing today.
- Chat is a labelled sandbox until WhatsApp Business approval.
- Other categories (Mehndi, DJ, Photographer, Tent & Heaters, Caterer, Pandit, Band) are "Coming next", not live.
- If the AWS backend is unreachable, the site runs the same rules in-browser and labels itself "Demo mode (in-browser)" — it never claims a local trace is live AWS.
```

## AI tools disclosure

```
AI coding assistant: Muse did the implementation (code, tests, docs), directed and reviewed by Akshat. ChatGPT, Claude and Gemini were consulted for design reviews. All product decisions, AWS approvals and the final submission are Akshat's.
```

## Links

```
Live demo: https://muhurat.amplify.app/
Repo: https://github.com/Akshat187/muhurat-overflow (commit 18d3139, CI #24 success, tests 260/260)
API health: https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com/healthz
Demo video: https://youtu.be/8Mu2rmVKx-0
```

## Cost and stop plan

```
$0 was spent before the backend deploy; the account spend limit is $0 of $20 used, and a $1 budget exists (its alert email is still pending verification). The demo runs on free tiers / a few cents in Sydney with the spend limit kept. The site runs only until hackathon results are declared, then it is stopped and cleaned up. No card payment is needed.
```

### Backup fee approval + status proof (18 Dec 2026 review pass)
- Statuses are explicit: **INVITED** (offer sent, not confirmed) → **ACCEPTED**
  (artist accepted) → **CONFIRMED** (all checks passed). The UI never says
  confirmed on an invitation.
- Backup Neha costs ₹4,800 vs Priya ₹4,500 (+₹300, +₹100 per salon, share
  ₹1,500 → ₹1,600, ₹8,500 after artist fee → ₹8,400). Because salons agreed the old
  share, the higher fee needs explicit salon approval (`POST /api/approve-fee`)
  before CONFIRMED. Artist accept first = ACCEPTED pending fee approval;
  after salons approve = CONFIRMED. Primary flow is unchanged.
- Pool activity proves it: `artist_rejected → backup_reassigned →
  fee_approval_required → artist_accepted → accepted_pending_fee_approval →
  revised_fee_approved → assignment_confirmed`.
- Also enforced: max 3 salons per pool, duplicate accept/fee-approval
  idempotent, concurrent last-seat requests cannot overfill 6/6
  (DynamoDB conditional version write), idempotent booking retry.
- Tests: 81/81 passing. This pass is deployed and live-verified
  18 Dec 2026 (Amplify deployment `epss27upjl`): backup fee approval
  INVITED -> ACCEPTED pending -> CONFIRMED after approval, refresh
  persisted, reseeded to 4/6 for judges.

## Claude review pass (18 Dec 2026, deployed and live-verified)
- Fee split by bookings, not revenue/equal-by-salon: ₹750/booking at 6/6
  (₹1,500/salon, demo numbers unchanged), exact rounding
  (₹4,700 → 1567/1567/1566), partial 5/6 → ₹900/booking (1800/1800/900).
  Split frozen at lock; cancel after lock blocked, committed share stays owed.
- Backup +₹100 each shown on pool screen; salon fee-approval gate kept
  (stronger than auto-accept limit).
- Home hero "Without pool / With pool" toggle (default With pool):
  without = artist won't come for 2 clients, ₹0 from these bookings.
- Wording: "after artist fee ₹8,500", not keeps/profit (EN+HI).
- Salon commitment tap before lock ("I commit my share", recorded promise;
  payment not handled in this prototype).
- Assumptions box on How it works (₹4,500 fee, ₹5,000 price, route gaps are
  demo assumptions; ₹9,000 fee → ₹3,000 each, ₹7,000 after artist fee;
  artists set own day rate in join form — verified present).
- Pool activity tags: "Rules decided" / "AI read language" (EN+HI).
- Tests 81/81. Deployed 18 Dec 2026 (Amplify `epss27upjl`) and
  live-verified: Without/With pool toggle, salon commit share,
  6/6 split, fee-approval CONFIRMED flow, trace tags, reset to 4/6.

## Phase 0.5 safety pass (18 Dec 2026, deployed)
- Demo session isolation: each browser tab gets a session id (sessionStorage,
  `?session=` override) sent as `x-demo-session`; Lambda stores that judge's
  snapshot under `STATE#demo#<uuid>` in DynamoDB, so one judge's reset does
  not break another judge's demo. No admin-secret lock on seed/reset/approve:
  that would break the judge demo buttons; session isolation is the mitigation.
- Honest state: `/api/state` reports mode, bedrock/auth/payments false, and
  lists Bedrock only when actually enabled. Top banner: Demo mode · demo
  data · no login · no payments (EN+HI).
- Shareable pool link (`?area=&date=&session=`), printable pool receipt,
  config caps MAX_BOOKINGS_PER_POOL=6 / MAX_SALONS_PER_POOL=3, demo-pricing
  illustration note. Tests: 81/81.
- Deploy note: API Gateway console CORS allowed headers must include
  `x-demo-session` (Lambda preflight already allows it).

Judge demo update: TEST payment simulation (no real money), availability
calendar with double-booking block, manual route feasibility, savings
calculator, wow strip, maroon-sidebar/cream-card design. Tests 81/81, deployed and live-verified 18 Dec 2026
(Amplify deployment rx380yphj8), reseeded to 4/6.


After hackathon: Hyderabad pilot with 5-10 salons, manual settlement first, then real auth/payments. Demo data labelled, Bedrock OFF, payment simulation only.
