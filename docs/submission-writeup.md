# Muhurat Overflow — Winter Hacks 2026 submission write-up

> **20 Dec 2026 update (supersedes older numbers below; dated counts further
> down are history):** supervised pilot-ready workflow, not general
> production. Local tests **260/260** — local final build **not deployed
> yet**; live site remains Amplify **9g03ws5rdo**, GitHub `e278da41` at
> **224/224**.
> Live now: pool, backup artist, fee approval, real Salon/Artist accounts and
> labelled demo. Pending owner setup: OTP delivery, Razorpay gateway/real
> settlement and WhatsApp auto-send are disabled until owner keys/setup.
> Payment shown in the demo is **SIMULATED — no money moved / no gateway /
> no settlement**. If a pool does not reach 6/6 by the 48-hour cut-off, it
> is released: no artist is confirmed and no pool fee is due. Consensus UI
> fixes are local until Akshat approves deploy and the live build is verified;
> do not claim a deployment ID for them before that check.


**Live demo:** https://muhurat.amplify.app/
**Repo:** https://github.com/Akshat187/muhurat-overflow
**API health:** https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com/healthz
**One line:** On a peak winter wedding date, nearby salons pool the extra
party-makeup bookings they would otherwise reject — at 6/6, one freelance
artist is booked for a staggered full-day route and the fee is split by rules.

## The problem (real, winter, India)
Winter muhurat dates concentrate demand: every salon is full on the same day.
A small salon with 2 staff gets extra party-makeup requests it must reject —
lost money. A good freelance artist will not come for only 2 clients on a peak
date; they demand a full-day minimum guarantee (₹4,500 for 6 makeups). So one
salon alone *cannot* hire the artist. Pooling is economically mandatory, not a
nice-to-have.

## What is new (not another wedding marketplace)
WedMeGood / WedEazzy / Wedzi / Wedvue list vendors. None of them pools
*overflow demand* across competing salons to cross an artist's full-day
guarantee threshold. Muhurat Overflow's core is that threshold mechanism:
6/6 counter → exactly-once trigger → staggered route (10:00 → 13:00 → 16:00,
never double-booked) → fair revenue-based fee split (₹1,500 per salon, each
₹8,500 after artist fee of ₹10,000) → artist reject auto-failover to a backup
(₹4,800 → ₹1,600 each, ₹8,400 after artist fee).

Each pool has **3 salons**. The same model can run as **unlimited pools
across India** — one pool per date, area and service.

## How it works (60-second demo)
1. Open the live site — pool is already seeded **4/6** (Salon A 2 @ 10:00,
   Salon B 2 @ 13:00). No login wall; role switcher + Judge Reset.
   The site label reads "Live AWS backend — API Gateway + Lambda + DynamoDB",
   and the demo data is labelled as demo data.
2. Paste Hinglish chat: `25 Dec 2 extra makeup Sector 12 4pm 5000 each` →
   the parser reads the language only, fills the form, human confirms.
3. Salon C adds 2 @ 16:00 → **6/6** → artist assigned, route + money split.
4. Artist Reject → backup artist auto-assigned, split recomputed.
5. Pool activity panel shows every backend decision with its AWS service.

## Verified live on 18 Dec 2026
- Live site https://muhurat.amplify.app/ (AWS Amplify, Sydney,
  deployment `rx380yphj8`), labelled
  "Live AWS backend — API Gateway + Lambda + DynamoDB", demo data labelled,
  seeded 4/6.
- Adding Salon C reached 6/6. Per salon: ₹10,000 bookings − ₹1,500 fee share
  = ₹8,500 kept. Totals: ₹30,000 bookings, ₹4,500 artist fee, ₹25,500 kept
  by the salons. The 6/6 state stayed after a page refresh (saved in
  DynamoDB, not only in the browser).
- Artist Reject invited backup artist Neha at ₹4,800, and that state also
  stayed after refresh.
- The pool was then reseeded to 4/6, so judges start from 4/6.
- Local tests: 81/81 passing (commit `667c106`).

## AWS architecture (where AWS fits)
All backend resources are in Sydney (ap-southeast-2), with the account spend
limit kept.

- **Amplify** — live public website (https://muhurat.amplify.app/,
  deployment `rx380yphj8`).
- **API Gateway** — public API at
  https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com
  (health check: `/healthz`).
- **Lambda** — function `muhurat-overflow-api`: the deterministic rules
  engine (slot-clash check, proportional fee split, idempotency keys,
  backup reassignment, vendor gate).
- **DynamoDB** — table `MuhuratOverflow`: versioned state snapshot with
  conditional writes; the 6/6 trigger fires exactly once even under
  duplicate taps.
- **Language parsing** — Hinglish/Hindi chat is turned into strict JSON by a
  labelled local parser today; Amazon Bedrock (Nova Micro, Sydney) is wired
  in code behind a switch and is turned on only after a verified live test.
  Either way, **AI never computes money or assignments** — deterministic
  rules in Lambda decide, and a human confirms before anything is added.
  (Bedrock is OFF today: `USE_BEDROCK=0`, waiting on AWS sign-in. The live
  parse source is `local`. We do not claim Bedrock is live.)
- **EventBridge** — an hourly tick runs the cut-off / reminder checks
  (48-hour incomplete-pool release, 24-hour route reminder), logged in-app.
  No SMS is claimed.

Cost guard: $0 was spent before the backend deploy; the account spend limit
is $0 of $20 used. A $1 budget exists, and its alert email is still pending
verification. The site runs only until hackathon results are declared, then
it is stopped/cleaned up. No card payment is needed.

## Vendor trust
Vendors join only by opt-in: Join Vendor form → **Pending** → admin checks
the Maps/Instagram proof link → **✓ Verified** badge. Only verified (or
clearly labelled demo) vendors can add bookings; pending/rejected are
blocked by the rules engine. Phone numbers are masked everywhere. No
scraped personal numbers, no spam — we never search for workers' personal
numbers and message them.

## English + Hindi
Full UI toggle (default English). Party Makeup is live end-to-end; Mehndi /
DJ / Photographer / Tent & Heaters / Caterer / Pandit / Band are shown as
**Coming next** (threshold configs), never claimed live.

## Honest limits
- Demo vendors/artists are labelled sample data. There are no real vendors
  yet, and no ratings, payments, refunds, WhatsApp sending, SMS, or OTP is
  claimed.
- Real launch still needs mobile OTP + shop-photo/location verification,
  ratings, and payment handling (direct payment, record only, today).
- If the AWS backend is unreachable, the site runs the same rules in-browser
  and labels itself "Demo mode (in-browser)" in the Pool activity — it never
  claims a local trace is live AWS.
- Chat is a labelled sandbox until WhatsApp Business approval.
- Bedrock is wired in code but OFF (see above); the labelled local parser
  does the language parsing today.

## Tools disclosure
AI coding assistant: Muse did the implementation, directed and reviewed
by Akshat.
ChatGPT / Claude / Gemini were consulted for design reviews. All product
decisions, AWS approvals and the final submission are Akshat's.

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

## Judge demo features + shared design (18 Dec 2026, deployed)
Safe demo versions of production features, honestly labelled: TEST payment
simulation after CONFIRMED (ledger entry, idempotent, no real money/gateway),
artist availability calendar (slot off blocks Accept, double-booking same
date blocked), route feasibility checker (manual distance/duration, no maps),
savings calculator (alone vs pool), judge wow strip (3 salons → 6 bookings →
1 artist → ₹4,500 shared → backup). Design adapted from shared image: maroon
sidebar on desktop, cream cards, gold lotus logo, "Pool. Plan. Prosper."
Smart Salon Pooling hero, feature cards, 5-step pool stepper. No fake login,
ratings, earnings, user counts or success rate. Tests 81/81. Deployed and live-verified 18 Dec 2026
(Amplify deployment `rx380yphj8`): savings calculator ₹3,000, route
checker feasible with 37-min buffer, 6/6 → Priya CONFIRMED → PAID
(simulation) ledger, then reseeded to 4/6.

Cinematic burgundy/champagne UI: scroll story bride to 3 salons to 6/6 to artist/backup/fee, different images per section, live dashboards, tests 81/81.


After hackathon: Hyderabad pilot with 5-10 salons, manual settlement first, then real auth/payments. Demo data labelled, Bedrock OFF, payment simulation only.
