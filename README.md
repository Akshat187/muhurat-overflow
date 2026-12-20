# Muhurat Overflow — Hyderabad pilot production

**Current state (20 Dec 2026):** Live https://muhurat.amplify.app/ ·
Amplify deployment **9g03ws5rdo** (route timing + automatic OSRM travel live 20 Dec, pool 4/6 verified; Lambda Table V3 dual mode verified live 20 Dec: STORAGE_MODE=dual, ENTITY#production manifest itemCount 156, entity rows present, STATE#production snapshot version 49 still source of truth, GSI/TTL not yet on live table; earlier bekxeyhkbd T22 occupancy, replaced muoi83cmf4; admin trust + TC05-10 live; free pilot alternatives live: email OTP Brevo/SMTP key-gated, manual UPI proof + admin verify not a gateway, SNS checklist steps, snapshot size guard + migration plan; Razorpay/Lambda audit fix live; remaining website issues live: WhatsApp manual retry queue status, clearer travel estimate formula/risk/latest-leave, monitoring health panel with SNS/email owner-pending label, admin provider setup checklist, clearer disabled OTP/payment states; audit polish live: ticker height, mobile short banner, bottom-nav safe-area, pool aria-live, shareable pool link slot/count prefill, printable receipt, persisted hashed rate limits, PII masking verified; P1 audit improvements live: homepage Admin/Demo Admin removed, OTP hidden until SMS provider configured, salon/artist summary cards, availability calendar, visual route timeline, payment-tracking breakdown, confirmed-artist conflict exclusion; auth v2 Salon/Artist-only visible login + hidden admin-recovery route live; audit-2, session-isolation, providers-complete, audit/UX/visual fixes live) · AWS Sydney `ap-southeast-2` ·
API Gateway + Lambda (Node 22) + DynamoDB + EventBridge + CloudWatch.
Tests **260/260** passing locally — local final build (classical dashboards, real Google Map, deeper-audit + real-user fixes) is **not deployed yet**; live site remains Amplify **9g03ws5rdo** and GitHub `e278da41` at **224/224** (Table V3 entity store + dual mode; route timing/auto-travel 213; T22 artist-occupancy fix deployed bekxeyhkbd 20 Dec, live pool 4/6 verified: accepted/pending-fee artist cannot be invited/accepted/confirmed in a second same-date pool; TC05-10 fixes deployed muoi83cmf4: travel+buffer enforced on add/accept, pending-vendor guidance, artist role isolation, reserved-slot lock, accept error banner, human parser status, reject contrast; admin trust SOP deployed jf939hmqxa: payout real-UTR required, duplicate proof-link flag, same-person salon+artist pool block, manual verification checklist, "Verified (manual pilot)" label — docs/admin-trust-sop.md; consensus UI fixes deployed ho7f3syib2: supervised pilot-ready wording, Live now/Pending owner setup strip, judge demo path, SIMULATED payment labels at point of use/receipt, pool-not-fill 48-hour cut-off note; free pilot alternatives + Razorpay/Lambda audit fix deployed, deployment 4mx114m9ku; owner keys still pending for email/SMS OTP and manual UPI ID) (previous j2mtsivgiz remaining-issues 171/171, uiydxisd27 audit polish 165/165, before that 2h7foqiecv P1 154/154, pe2kcaxrl4; rate-limit/PII detail in docs/rate-limit-pii.md; provider owner checklist in docs/provider-owner-checklist.md). Audit-2 fixes deployed (k738i3errk): travel API requires login + pool ownership (demo pool only inside isolated demo session), Razorpay Refunds API call with response validation + webhook reconciliation, infra CORS restricted to https://muhurat.amplify.app with Lambda-consistent headers, scheduled independent backup artifact (S3 when BACKUP_BUCKET set, else separate DynamoDB BACKUP item; local file) + restore-check. CloudWatch alarms already live (Lambda errors, API 5xx, DynamoDB throttling; all OK, no SNS/email yet) and now also in infra/template.yaml. Session-isolation fix deployed: demo sessions isolate only unauthenticated demo actions; real accounts share one production snapshot; pre-fix browser admin claim tool in docs/production-session-migration.md. Audit fixes deployed: admin bootstrap closed after first admin (optional bootstrap secret for fresh environments), Razorpay webhook raw-body HMAC verification, backup restore check, OTP/routing provider docs. UX/visual fixes live: one-click isolated demo Salon/Artist (Admin removed from homepage/login; hidden owner recovery route only), public Admin registration removed, sticky nav, offline banner, hero badges/opaque cards/mobile demo grid. Phase 2 deployed: OTP (hashed, expiring, rate-limited;
real SMS needs provider keys), Razorpay-ready payment orders/webhook
verification/payout ledger (disabled-labelled without keys, no money
taken), WhatsApp opt-in notification queue with manual wa.me links
(no auto-send/scraping), Hyderabad travel-matching estimates, admin
backup export with checksum and monitoring panel. Real salon/artist/admin accounts (scrypt hashes, hashed
session tokens), role authorization, ownership checks, admin vendor
approval, artist availability, pool cancel/recovery and audit activity
are implemented and deployed. First admin was created by the owner on 19 Dec 2026; bootstrap is closed and public Admin registration is removed in the UX build. Cinematic scroll UI is live; its
Salon A/B/C story is labelled illustration/example data, not live bookings.
Demo seed remains labelled for judges. Demo fallback is fail-safe: any
auth request or any action while a real account token/user is present
requires the live backend and never runs on in-browser demo data.
Bedrock is OFF (local Hinglish parser). Real OTP SMS and real
Razorpay collection activate only when the owner's provider keys are
set in env; until then both are honestly disabled-labelled.
Browser screenshots of login/salon/artist/admin (desktop+mobile) were
captured from real local registration/approval/login flows.
Pilot: Hyderabad, 5–10 salons, manual settlement first.

Historical build notes below are kept for audit trail; where they say
"local only / not deployed", that was true on that date and is superseded
by the current state above.

---

# Muhurat Overflow

<p align="center">
  <strong>Pool. Plan. Prosper.</strong><br/>
  A shared booking platform that helps wedding-service businesses combine extra bookings, meet artist minimums, and coordinate work fairly.
</p>

<p align="center">
  <a href="https://muhurat.amplify.app/"><strong>Open the live application</strong></a>
</p>

**Live URL:** https://muhurat.amplify.app/

---

## Overview

During peak wedding dates, a salon may receive more makeup bookings than it can handle alone. Freelance artists may require a minimum number of bookings or a guaranteed fee for the day, making it difficult for one salon to hire them for only a few appointments.

**Muhurat Overflow** addresses this problem by allowing multiple salons to pool bookings. Once the pool reaches its required capacity, the platform coordinates an artist, plans the appointment sequence, and calculates each salon's share of the artist fee.

**Core principle:** rules decide money and assignments; AI is only an optional language interface.

## How it works

1. Salons add their extra bookings to a shared pool.
2. The pool tracks its capacity and remaining seats.
3. When the pool reaches its threshold, the rules engine calculates the fee split and starts artist assignment.
4. The artist can accept or reject the invitation. If the artist rejects, a backup artist can be invited.
5. The platform displays the appointment route, pool status, and each salon's cost.

### Example demo scenario

| Salon | Bookings | Appointment time |
|---|---:|---:|
| Salon A | 2 | 10:00 |
| Salon B | 2 | 13:00 |
| Salon C | 2 | 16:00 |
| **Total** | **6 / 6** | **One pooled artist** |

In this example, the pool reaches its six-booking threshold. The illustrative artist fee is ₹4,500, split equally at ₹1,500 per salon. The example flow also demonstrates artist rejection and backup assignment. Actual pool amounts and assignment status are shown by the application.

## Key features

- **Shared booking pools:** Combine bookings from multiple salons instead of hiring an artist independently.
- **Pool progress:** Track filled seats and see when a pool reaches its assignment threshold.
- **Transparent fee split:** Show each salon's share and the amount remaining after the artist fee.
- **Artist assignment and backup:** Support accept/reject decisions and backup invitations.
- **Appointment route:** Display the planned sequence of salon appointments.
- **Pool activity timeline:** Show a readable trace of important backend decisions.
- **Vendor onboarding:** Vendors and artists can opt in and pass an admin verification step before being treated as verified.
- **Find a vendor:** Browse sample or verified vendor cards and compare options.
- **English and Hindi interface:** Switch between the two supported languages.
- **Mobile-first interface:** Responsive layouts, clear booking status, and touch-friendly navigation.
- **Demo mode:** A labelled in-browser fallback keeps the demonstration usable if the live API is unavailable.

## Live application and deployment

**https://muhurat.amplify.app/**

The deployed application uses AWS resources in the Sydney region (ap-southeast-2).

The current deployment includes:
- AWS Amplify hosting
- API Gateway HTTP API
- AWS Lambda backend
- Amazon DynamoDB for persisted pool state and conditional updates
- EventBridge scheduled processing

The application also includes a clearly labelled demo experience. If the API is unreachable, the browser demo can demonstrate the booking rules without claiming that those actions were persisted to the live AWS backend.

### Current limitations

- Real salon/artist/admin authentication is enabled; OTP SMS delivery is not enabled without provider keys.
- Real payments are not enabled; payment-related interactions are simulations labelled as TEST.
- Bedrock-powered language parsing is currently disabled. The application uses its labelled local parser fallback.
- Demo vendors and sample data are labelled; they must not be mistaken for verified real businesses.
- WhatsApp/chat integration is a sandbox/demo experience, not a claim of an approved production integration.
- Route feasibility is a planning aid and should be checked before real-world dispatch.
- The live demo is intended for the hackathon demonstration. A real Hyderabad pilot would require operational checks and a controlled rollout.

## Technology and architecture

| Layer | Technology / responsibility |
|---|---|
| Frontend | HTML, CSS, JavaScript |
| Backend | Node.js |
| API | API Gateway HTTP API and AWS Lambda |
| Database | Amazon DynamoDB |
| Hosting | AWS Amplify |
| Scheduled processing | Amazon EventBridge |
| Business logic | Deterministic rules engine |
| Language interface | Optional parser; Bedrock integration is currently off |
| Testing | Node.js built-in test runner |

### Design approach

- Business rules own booking thresholds, fee calculations, and assignment decisions.
- DynamoDB conditional writes protect pool updates against conflicting requests.
- Storage: live site uses one versioned snapshot item in DynamoDB (pilot).
  Entity V3 proper-row storage (`STORAGE_MODE=snapshot|dual|entity`)
  is deployed in **dual mode** (verified 20 Dec 2026): snapshot stays
  source of truth, entity rows are also written; GSI/TTL not yet on the
  live table; see `docs/entity-storage-v3.md`.
- The backend records sequenced activity events for traceability.
- The language interface does not make financial or assignment decisions.
- Demo and live-backend states are labelled separately to avoid misleading users.

## Run locally

### Requirements

- Node.js 20 or later
- npm (included with Node.js)

### Setup

Clone the repository:

```bash
git clone https://github.com/Akshat187/muhurat-overflow.git
cd muhurat-overflow
```

Run the test suite:

```bash
npm test
```

Start the local application:

```bash
npm start
```

Then open:

```text
http://localhost:4173
```

The project is designed to run locally without installing npm dependencies.

## Available commands

| Command | Description |
|---|---|
| npm test | Run automated tests |
| npm start | Start the local server |
| npm run package:deploy | Build the deployment package after running tests |
| npm run verify:deploy | Verify a generated deployment package |

The deployment packaging workflow is designed to prepare artifacts without creating AWS resources by itself. Review the deployment scripts and AWS costs/permissions before executing any deployment steps.

## Project structure

| Path | Purpose |
|---|---|
| src/rules.js | Core booking, pool, fee, and assignment rules |
| src/server.js | Local HTTP server |
| src/api.js | Shared API logic |
| src/lambda.js | AWS Lambda entry point |
| src/trace.js | Activity/event trace |
| public/ | Frontend application |
| public/demo-engine.js | In-browser demonstration fallback |
| infra/template.yaml | AWS SAM infrastructure template |
| docs/ | Project plans, demo guide, and submission documentation |
| .github/workflows/ci.yml | CI workflow |

## Testing

Latest local test run: **260 passing tests (260/260)** — this local final build is **not deployed yet**. Live site remains Amplify **9g03ws5rdo** and GitHub `e278da41` at **224/224** (live pool 4/6 verified). Run the suite in your own environment before making changes or preparing a deployment:

```bash
npm test
```

## Responsible use and privacy

- Vendor and artist details should be provided voluntarily through the onboarding flow.
- Do not scrape personal contact details or use the platform for unsolicited messages.
- Public views mask phone numbers.
- Verification badges should only be shown after the stated review process.
- Do not represent demo vendors, simulated payments, or local parser output as production services.

## Roadmap

- Pilot the workflow with a small group of salons in Hyderabad.
- Validate booking, cancellation, and settlement procedures with real participants.
- Introduce production authentication and consent-based vendor verification.
- Evaluate payment integration only after the operating model and compliance requirements are clear.
- Reassess language-model integration only when it can be enabled, tested, and clearly disclosed.

## Repository

Source code: https://github.com/Akshat187/muhurat-overflow

For the hackathon demo, start with the live application:

**https://muhurat.amplify.app/**

## Providers complete in code (deployed rlaesa3ipn)
- OTP: hashed, 5-min expiry, attempts/rate limited, real MSG91 + Twilio SMS adapters (`src/providers.js`, mock-tested) with delivery status/metrics. Absent keys = no SMS sent, honest message.
- Razorpay: real Orders API create, checkout.js button when keys configured, checkout signature verify, raw-body webhook HMAC + event idempotency (duplicates ignored, one payout), payout ledger, refunds. Absent keys = disabled, simulation only.
- WhatsApp: opt-in only queue with manual wa.me links, admin mark-sent/mark-failed/retry status (3-attempt stop). No auto-send, no scraping.
- Travel: OSRM road routing (free public server, no live traffic) with labelled haversine fallback.
- Backup/monitoring: hourly scheduled backup record (checksum/counts), admin export + isolated restore check, monitoring health panel (store/backup/WhatsApp queue/alarm SNS-email owner-pending) + provider setup checklist (env names only).
- Exact owner setup steps/costs: `docs/provider-setup-complete.md`; owner-pending checklist: `docs/provider-owner-checklist.md`.

### ChatGPT P0 scheduling (deployed 9g03ws5rdo)
Actual appointment start/end intervals, per-booking duration, salon coordinates, automatic coordinate/OSRM travel estimate (no live traffic), configurable 15–90 min safety buffer, and zero-gap/overlap rejection at booking add and artist accept are deployed live in Amplify **9g03ws5rdo** (213/213 at that deploy; live/GitHub suite 224/224 with Table V3 dual mode verified live; local suite now 260/260, not deployed yet, snapshot still source of truth, GSI/TTL not yet on live table).
