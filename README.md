# Muhurat Overflow (Trimmed V2) — Winter Hacks 2026

Peak winter wedding date: salons pool extra party-makeup bookings they cannot do alone.
Good freelance artists demand a full-day guarantee (₹4,500 / 6 makeups), so one salon's
2 extra bookings cannot hire them — pooling is economically mandatory.

**Demo flow:** Seed 4/6 (Salon A 2 @10:00, Salon B 2 @13:00) → Salon C adds 2 @16:00 →
counter hits **6/6 exactly once** → one artist, staggered route 10→13→16, fee split
₹1,500 per salon, each keeps ₹8,500 of ₹10,000. Artist reject → backup auto-assigned.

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

## UI
English + Hindi toggle (default English). Mobile-first, desktop two-column,
44px targets, progressbar + aria-live, card-style money split on small screens.

## Honest limits
Demo vendors/artists labelled and never called verified; contacts only via
opt-in join (no scraping/spam, no searched personal numbers); chat is a
labelled sandbox until WhatsApp approval; payment is direct, record only.
AI coding assistant used: Muse (disclose in submission).
