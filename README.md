# Muhurat Overflow (Trimmed V2) — Winter Hacks 2026

Peak winter wedding date: salons pool extra party-makeup bookings they cannot do alone.
Good freelance artists demand a full-day guarantee (₹4,500 / 6 makeups), so one salon's
2 extra bookings cannot hire them — pooling is economically mandatory.

**Demo flow:** Seed 4/6 (Salon A 2 @10:00, Salon B 2 @13:00) → Salon C adds 2 @16:00 →
counter hits **6/6 exactly once** → one artist, staggered route 10→13→16, fee split
₹1,500 per salon, each ₹8,500 after artist fee of ₹10,000. Artist reject → backup auto-assigned.

## Run locally (Day 1, ₹0)
```bash
npm test     # rules + vendor verification + i18n + UI tests
npm start    # http://localhost:4173
```
Zero dependencies. Node 20+.

## Architecture
- **Rules decide money/assignment; AI only reads language.** No ML training.
- Day 1 local: `src/rules.js` (engine), `src/server.js` (API), `public/` (mobile UI, role switcher, no login).
- Day 2 AWS (after cost shown + permission): Amplify hosting · API Gateway + Lambda ·
  DynamoDB conditional writes (atomic 6/6 trigger) · Bedrock Nova Micro Hinglish→JSON ·
  EventBridge Scheduler (48h cut-off release, 24h reminder).
- Cut: Cognito, S3 uploads, real SMS/DLT, payment gateway, scraped contacts.
- Party Makeup live end-to-end; Mehndi / Room Heaters are threshold configs only.

## Vendor verification
Opt-in Join Vendor/Artist form → **Pending** → admin approves after checking the
Maps/Instagram link → **✓ Verified** badge. Only verified (or labelled demo)
vendors can add bookings; pending/rejected are blocked by the rules engine.
Phone numbers are masked in every public view. Real launch adds mobile OTP,
shop-photo/location check, ratings, no advance payment — none claimed live yet.

## UI — ChatGPT final design, pool first
ChatGPT final design (approved 17 Dec, implemented locally, not yet deployed):
Style 1 "Premium Indian wedding business" homepage + Style 3 "Modern maroon
and white SaaS" dashboards. Palette maroon #651D32 / ivory #F8F4EC / muted
gold #C49A55 / sage #7B8972 / charcoal #302C2A / light pink #F7E8EC,
Playfair Display headings, Inter body, tabular numbers, rounded cards.
Hero "Don't lose wedding bookings. Pool the extra ones.", 4/6 progress ring,
seat boxes A·1–C·2, route stops 10:00→13:00→16:00 with "Your salon?" open
stop, money strip ₹4,500/₹1,500/₹8,500, how-pooling-works steps, benefits,
FAQ, join-network, mobile bottom nav (Home/Pools/Bookings/Profile).
First screen leads with the live pool (4/6 → one tap to 6/6), route and money
split. Below it, "What we provide": Party Makeup **Live pool**, Mehndi / DJ /
Photographer / Tent & Heaters / Caterer / Pandit / Band **Coming next** (not
built, never claimed live). Separate pages: **Join as vendor** (verification
steps → Pending → admin approve → ✓ Verified) and **Find a vendor** (location
or typed area + budget chips → sample/verified cards, cheapest first; Call /
WhatsApp buttons honestly say sample vendors have no real number in the demo).
English + Hindi toggle (default English). Mobile-first, desktop two-column,
44px targets, progressbar + aria-live, card-style money split on small screens.

## Honest limits
Demo vendors/artists labelled and never called verified; contacts only via
opt-in join (no scraping/spam, no searched personal numbers); chat is a
labelled sandbox until WhatsApp approval; payment is direct, record only.
AI coding assistant used: Muse (disclose in submission).

## Production pass (17 Dec, reviewed plan v2)
Fair revenue-based fee split with low-price warning; leave pool before 6/6
(blocked after assignment); status timeline Collecting → Artist asked →
Confirmed with 48h cut-off note; copy WhatsApp invite to fill remaining
seats; Find page shortlist + compare max 3 + copy shortlist for family;
`/healthz`, CSP/security headers, bad-JSON handling. Tests 25/25.
Reviewed plan: `~/workspace/your_files/muhurat-overflow-plan/muhurat-overflow-plan-v2-reviewed.pdf`

## Claude P0 execution pass (17 Dec, local only)
Shared API core for local server + Lambda (`src/api.js`, `src/lambda.js`);
SAM template for ap-southeast-2 (`infra/template.yaml`, approval-gated, not
deployed); DynamoDB single-table keys + conditional 6/6 transaction builder;
strict Bedrock JSON contract with local-parser fallback; EventBridge-style
48h release / 24h reminder jobs; backup artist Neha guarantee ₹4,800
(₹1,600 each, ₹8,400 after artist fee); idempotency-conflict, impossible-date and
HTTP-method guards. Tests 34/34. Plan: `docs/claude-p0-execution-plan.md`.
No AWS resources created and no credits used.

## Deploy package (verified before AWS)
Run `npm run package:deploy`. It runs tests, builds
`../deploy-package-2026-12-17/` (Amplify frontend zip, Lambda zip, SAM
template, guarded CloudShell deploy script, manifest, checksums), then
verifies the packaged Lambda by extracting and running health → 4/6 seed →
Salon C booking → 6/6 split → Hinglish parse. Packaging calls no AWS API and
uses no credit. The frontend reads its API Gateway URL from `config.js`;
Lambda persists a versioned DynamoDB snapshot with conditional writes and
uses Bedrock only for strict-JSON language parsing with local fallback.

## Winning pass (17 Dec evening): backend trace + demo + submission
Live site: https://muhurat.amplify.app/ (Amplify, Sydney, spend limit kept;
runs only until hackathon results are declared, then stop/cleanup).
- **Pool activity**: every backend decision is a sequenced event naming its AWS
  service (`src/trace.js`); artist accept/reject and chat-parse are now traced
  too. UI renders a readable timeline + copy-for-judges, with an honest mode
  label (Live AWS backend / Local / Demo in-browser).
- **In-browser demo fallback** (`public/demo-engine.js`): if the AWS backend
  is unreachable from the static Amplify site, the same rules run in the
  browser so judges can always finish 4/6 → 6/6 → reject → backup. It is
  labelled demo mode and never claims live DynamoDB.
- **Submission package**: `docs/submission-writeup.md`,
  `docs/demo-video-script.md` (2:30), `docs/judge-checklist.md`.

## ChatGPT P0 pass (18 Dec 2026, local only — not deployed)
Implemented ChatGPT's P0 list only (`docs/chatgpt-p0-plan-2026-12-18.md`):
pool-hero card with seats left, route gross/projected gross and
₹10,000 − ₹1,500 = ₹8,500 money clarity, fill-steps + artist/backup
status inside the pool card, mobile hero/sticky-bar fixes, three primary
nav links, Pool activity / Recent activity human-readable events (trace
data unchanged), salon money cards from real pool state, artist
commitments/backup status, admin operations with real-action buttons
only. English + Hindi. Live site still shows the older design in
labelled demo mode; real AWS backend still not deployed (19 Dec plan,
Sydney, under $1). ChatGPT reviewed home + salon screenshots only;
artist/admin changes are structural verification.

## Live AWS backend (18 Dec 2026, Sydney, verified)
Live: https://muhurat.amplify.app/ — label "Live AWS backend — API Gateway +
Lambda + DynamoDB". Latest design + fee-approval pass deployed
(Amplify deployment rx380yphj8, live-verified 18 Dec 2026). Backend Sydney ap-southeast-2: DynamoDB MuhuratOverflow
(on-demand, versioned snapshot, conditional writes), Lambda
muhurat-overflow-api (Node 22), HTTP API
https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com, EventBridge
hourly tick. Verified live: 4/6 -> Salon C 2 @16:00 -> 6/6 POOL FULL,
Priya invitation pending (not confirmed), split ₹1,500/salon, keeps
₹8,500, refresh persisted from DynamoDB, reject -> Neha backup invited
₹4,800 persisted, backup fee approval INVITED -> ACCEPTED pending ->
CONFIRMED after salon approval, reseeded 4/6 for judges. Tests 81/81
(commit 80505e3).
Bedrock Nova Micro is OFF (USE_BEDROCK=0): one enable test 18 Dec returned
source local, so Hinglish parsing uses the labelled local parser. Do not
claim Bedrock live until a parse returns source bedrock. Cost: under $1,
spend limit kept, Sydney only (no Mumbai). Demo vendors labelled demo;
real vendors join opt-in only. Submission docs: docs/submission-writeup.md,
docs/submission-form-answers.md, docs/demo-video-script.md.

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

## Judge demo + design pass (18 Dec 2026, deployed)
TEST payment simulation, availability calendar, route feasibility (manual),
savings calculator, wow strip, maroon sidebar/cream cards/lotus logo,
"Pool. Plan. Prosper." hero, feature cards, 5-step stepper. No real
payments/login/ratings/maps. Tests 81/81.

## Final hackathon state (18 Dec 2026)
Live https://muhurat.amplify.app/ deployment rx380yphj8, Sydney, tests 81/81,
CI in .github/workflows/ci.yml (npm test on push/PR). Demo session isolation,
honest demo banner, payment simulation labelled TEST, artist availability,
route checker, savings calculator. Bedrock OFF (Operation not allowed),
local parser labelled. API Gateway throttling rate 10 burst 20 configured
in console; CloudWatch log retention 7 days, budget alert verification and
resource tags are console checks before submission. No login/payments real.


After hackathon: Hyderabad pilot with 5-10 salons, manual settlement first, then real auth/payments. Demo data labelled, Bedrock OFF, payment simulation only.
