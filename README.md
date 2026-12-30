# Muhurat Overflow

**Extra bookings on a peak wedding date? Pool them with nearby salons and share one admin-approved makeup artist for the day.**

🌐 **Pilot site:** https://muhurat.amplify.app/
📺 **Demo video:** https://youtu.be/8Mu2rmVKx-0
🧪 Tests: run `npm test` (count changes as coverage grows)
📍 **Status:** Supervised Hyderabad pilot (limited, approval-based) — not open production. Sample/demo data is labelled; OTP/manual-UPI availability follows current provider status.

![Muhurat Overflow](public/assets/bride-hero.webp)

---

## The problem

On peak muhurat (wedding) dates, a salon gets more party-makeup bookings than its own artists can do. The salon must say **no** and lose the customer.

Hiring a freelance artist alone is also hard: a good artist will not come for just 2 clients on a peak date. She wants a full day of work.

## How pooling works

Three nearby salons pool their extra bookings into one full-day route for one artist:

| Salon | Time | Bookings | Price each |
|-------|------|----------|------------|
| Salon A | 10:00 AM | 2 | ₹5,000 |
| Salon B | 1:00 PM | 2 | ₹5,000 |
| Salon C | 4:00 PM | 2 | ₹5,000 |

- Pool reaches **6/6 bookings** → one artist is invited for the full day.
- Artist day fee (example): **₹4,500**, split by bookings → **₹1,500 per salon**.
- Each salon: ₹10,000 gross − ₹1,500 artist share = **₹8,500 after artist fee** (before salon's own costs).
- If the first artist rejects, a backup artist is invited. A higher backup fee needs salon approval before confirmation.
- If the pool does not fill by the 48-hour cut-off, it is released — no artist confirmed, no pool fee due.

> Example numbers only. Real artists set their own day rate; the split always uses the artist's agreed rate.

## Benefits — why use it?

| Who | Benefit |
|-----|---------|
| **Salon** | Don't say no to extra customers on peak dates. Earn from bookings you would have lost, and pay only your share of one artist's day fee — not a full-day artist alone. |
| **Makeup artist** | One planned full-day route with a fixed, transparent day fee. No chasing 3 small jobs, no last-minute travel confusion. |
| **Customer** | Your booking stays with your salon. An admin-approved artist comes to the salon at your booked time. |
| **Admin** | One place to verify salons/artists, watch pools fill, verify payments and track payouts with proof. |

Simple example: 3 salons each have 2 extra bookings. Alone, no artist comes for 2 clients. Together they make 6 bookings, one artist accepts the full day, and each salon pays only ₹1,500 of the ₹4,500 example fee.

## How to use it — step by step

### Salon owner
1. Open the pilot site and tap **Join free / Register** → choose **Salon**.
2. Fill shop name, area, mobile and a proof link (Google Maps or Instagram). Your account starts as **Pending**.
3. Admin calls you, checks the proof, and approves you. You get a **Verified (manual pilot)** badge.
4. Add your extra bookings: date, start time, how many clients, price. Tick customer consent.
5. Watch the pool fill (for example 4/6 → 6/6). Share the pool link with nearby salons on WhatsApp.
6. At 6/6, an artist is invited. When she accepts, your route is confirmed.
7. Pay your share by UPI and submit the UTR. Admin verifies it against the bank statement. Your seat stays reserved while verification is pending.

### Makeup artist
1. Register as **Artist**, set your own day rate and the areas you cover.
2. Admin verifies you (call/video, portfolio/proof link, UPI penny-drop before first payout).
3. Mark your available dates in the calendar.
4. When a pool fills, you get one full-day route offer: salon, time, travel and buffer for every stop.
5. Tap **Accept** only if the route is possible — the system already blocks impossible travel. Rejecting invites the backup artist automatically.
6. Do the makeups salon by salon. Your payout is tracked and paid by UPI with a real UTR as proof.

### Admin
1. Open the verification queue. Call/video-check each new salon and artist, match proof links, check duplicates, then approve or reject.
2. Watch pools: collecting, artist invited, confirmed, or released at the 48-hour cut-off.
3. Verify manual UPI payments against the bank statement — a screenshot alone is not proof.
4. Pay the artist after the job and enter the real payout UTR. Duplicate UTRs are blocked.

### Just want to try it?
Use the **Judge demo** link in the footer. Demo Salon / Demo Artist run in an isolated demo — no real account, no real money, and demo data never mixes with real users.

## Route safety — the artist cannot teleport

Every booking has a real start time and makeup duration. The system enforces:

```
next start  ≥  previous end  +  travel time  +  safety buffer
```

- Travel time is calculated automatically (OSRM road route between salon coordinates) — labelled **estimate only, not live traffic**.
- A zero-gap route (finish 1:00 PM, next salon also 1:00 PM) is **blocked** with the exact reason and earliest possible start.
- Same-time bookings at different salons are blocked.
- Unknown salon location is **never guessed** — the route is blocked for manual verification.
- The artist timeline shows appointment, travel and buffer blocks, plus the **latest departure time**.
- Route feasibility is checked both when a booking is added and when the artist accepts.
  (ChatGPT P0 scheduling (deployed 9g03ws5rdo) — actual appointment intervals + automatic travel.)

## Features

### For salons
- Register, get verified (manual pilot check), add extra bookings with customer consent
- Pool counter (e.g. 4/6; demo pools labelled), shareable pool link for nearby salons
- Agenda dashboard: bookings, next appointment, projected share, pending actions
- Find salons by area / date / budget, shortlist and compare
- Payment tracking with clear status at every step

### For makeup artists
- Set your own day rate and availability calendar
- One planned full-day route instead of chasing small jobs
- Visual timeline: appointment → travel → buffer → next salon
- Accept / reject with backup failover; payout tracked with real UTR

### For admin
- Verification queue with manual checklist (call/video, proof link, duplicate checks, penny-drop)
- Pool, payment and payout oversight with audit activity
- Manual UPI verification, provider setup checklist, backup export (including waitlist leads), health panel

### General
- English + Hindi UI, mobile-first with bottom navigation
- Hinglish/Hindi/English booking text is read into form fields — **rules decide money and assignment, AI never does**
- Real Google Map for the artist route and salon locations, with a clean schematic fallback
- Demo mode is clearly labelled and fully isolated from real accounts

## Tech stack

| Layer | Technology |
|-------|------------|
| Frontend | HTML / CSS / JavaScript, AWS Amplify (Sydney) |
| API | API Gateway (HTTP API) + AWS Lambda, Node.js 22 |
| Database | Amazon DynamoDB (on-demand) |
| Scheduler | EventBridge Scheduler (hourly tick: cut-offs, invite expiry, retries) |
| Monitoring | CloudWatch alarms (Lambda errors, API 5xx, DynamoDB throttling) |
| Routing | OSRM road routes + Google Maps embed |
| Region | AWS Sydney `ap-southeast-2` |

```
Browser ──► Amplify (frontend)
        └─► API Gateway ──► Lambda ──► DynamoDB
                              ▲
                   EventBridge Scheduler (hourly)
```

## Data storage — honest state

- Production data lives in DynamoDB table `MuhuratOverflow`.
- The app runs in **`STORAGE_MODE=entity`** with proper entity rows (USER, VENDOR, POOL, BOOKING, PAYMENT, VERIFICATION, …) and a gen-v2 manifest (canonical checksum, atomic generation switch).
- GSI1-GSI5 and TTL (`expiresAt`) are **live** on the table (21 Dec 2026).
- Snapshot size guard warns at 300 KiB and refuses writes near the 400 KiB DynamoDB item limit.

Design details: [docs/entity-storage-v3.md](docs/entity-storage-v3.md)

## Payments and OTP — honest state

Single source of truth: `providerStatus()` in `src/production.js` (`backend.providers` in `/api/state`). Table below must match it.

| Feature | State |
|---------|-------|
| Manual UPI + admin verification | ✅ Live — owner UPI configured, admin verifies against bank statement |
| Email OTP (Brevo / SMTP) | ✅ Built — activates when owner sets sender key |
| SMS OTP (MSG91 / Twilio adapters) | ✅ Built — activates when owner sets provider keys |
| Razorpay orders / webhook / refunds | ✅ Built and mock-tested — merchant KYC + keys pending |
| WhatsApp notifications | ⚠️ Manual `wa.me` queue with retry — no auto-send yet |
| Bedrock AI parsing | ❌ OFF — labelled local Hinglish parser is used |
| Payment simulation | 🧪 Test only, labelled "SIMULATED — no money moved" everywhere |

No fake payment success, no fake reviews, no fake ratings, no fake vendor counts.

## Security and trust

- Scrypt salted password hashes; session tokens stored only as SHA-256 hashes
- Role + ownership checks on every booking, payment and payout action
- Persisted hashed rate limits (login, register, vendor join, parsing)
- Phone numbers masked in public views; audit logs keep last-4 only
- Payout requires a real UTR; duplicate UTRs are blocked
- Same-person salon + artist pool participation is blocked (self-dealing)
- "Verified (manual pilot)" means a human admin checked — it is **not automated KYC**

Operating procedure: [docs/admin-trust-sop.md](docs/admin-trust-sop.md)

## Run locally

```bash
npm start        # local server
npm test         # full test suite
```

No dependencies to install (Node.js 22, zero-dependency app).

## Deployment

- Frontend: GitHub-connected Amplify (main); Lambda: zip upload in Sydney (`muhurat-overflow-api`).
- Every Lambda zip must include `package.json` (`"type": "module"`) and all `src/*.js`.
- Environment variables (owner-set, never in code): `TABLE_NAME`, `ALLOWED_ORIGIN`,
  `STORAGE_MODE=entity`, `ADMIN_BOOTSTRAP_SECRET`, plus optional provider keys above.
- Live storage: DynamoDB `MuhuratOverflow` (Sydney, on-demand), entity mode,
  GSI1-GSI5 + TTL live, gen-v2 manifest checksum (canonical sorted-key;
  fixed 21 Dec 2026, GitHub main `caf3cf88`).
- Categories: Party Makeup pooling in supervised pilot (POOL); Mehndi `live:false, placeholder:true`
  Coming next / Join waitlist; Photographer/DJ/Tent/Caterer/Pandit Ji/Band
  WAITLIST only. No fake prices/ratings/Book Now for unlaunched categories.
- Task 6 real AWS DynamoDB concurrency gate: **PASS** (temporary Lambda +
  CloudShell, 20 parallel = 1 success / 19 conflict, team all-or-nothing,
  idempotent duplicate, test table deleted). Evidence:
  [docs/task6-concurrency-verification.md](docs/task6-concurrency-verification.md)
- Pending gate: Task 8 policies approved 24 Dec 2026; real Mehndi artist
  duration/pricing/capacity awaited. Mehndi stays OFF (`live:false`) until
  Task 8 data passes and Akshat approves.
- SentinelTrace SDK live, consent-first; real-visit verified 24 Dec 2026
  (Muhurat sessions in dashboard, no PII). Duplicate-session and degraded
  live-stream notes are SentinelTrace-side, not Muhurat booking blockers.

## Pilot status and limits

**Supervised pilot, not open production.** The workflow is exercised end-to-end only with manual supervision:
register → verify → pool → artist route → manual UPI → payout.

Still pending before general production:

- Provider status decides OTP/manual-UPI availability (do not assume from
  docs); Razorpay merchant/KYC pending, gateway payment off
- WhatsApp Business (BSP) auto-send approval
- Real Mehndi artist data (Task 8 policies approved; Task 6 PASS)
- Live-traffic travel times (current estimates are road-route only)
- Real salon/artist portfolios and reviews from completed pilot jobs

## Roadmap

1. Hyderabad pilot: 5–10 salons in one cluster, manual supervision, measure fill rate and artist acceptance
2. Activate email OTP, then Razorpay after KYC
3. WhatsApp auto-notifications, nearby-area pool grouping (5 km / 30 min)
4. Mehndi pooling pilot only after Task 8 gate passes (Task 6 PASS) + approval
5. Other categories stay Coming Next / Waitlist until demand + operations justify

## Docs

- [Submission write-up](docs/submission-writeup.md) · [Judge checklist](docs/judge-checklist.md)
- [Admin trust SOP](docs/admin-trust-sop.md) · [Entity storage V3](docs/entity-storage-v3.md)
- [Free pilot alternatives](docs/free-pilot-alternatives.md) · [Provider owner checklist](docs/provider-owner-checklist.md)
- [Backup / monitoring / restore](docs/backup-monitoring-restore.md)
- [Pilot policies](docs/pilot-policies.md) · [Phase 1 foundation](docs/phase1-foundation.md)

---

*Built solo for Winter Hacks 2026. Rules decide money — AI only reads language.*
