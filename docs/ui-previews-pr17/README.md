# PR17 — UI design system + previews (preview only)

**Status: awaiting Akshat approval per screen. No production UI change in this PR.**
Nothing here is in `public/`, so merging cannot change the live site. Production UI
is PR18 (public/customer), PR19 (artist/salon), PR20 (admin/support) — each only
after the matching preview screen is approved.

Base: main `3a65712` (PR #32 merged, not deployed). Live site unchanged.

## How to view

Open `index.html` in a browser. Index lists every screen; each screen also opens
directly, e.g. `index.html?screen=home`. Screenshots (desktop 1440px + mobile
390px, all 12 screens) and a walkthrough video are delivered with the PR report —
binary files cannot ride the GitHub snapshot push, so they live in the workspace
deliverable folder, not in this repo.

## Screens for approval

| # | Screen | Key decision |
|---|--------|--------------|
| 1 | Home + city check | Hyderabad first, India enquiry, honest city status |
| 2 | How pooling works | 6/6, route, split, reject failover, 10% + founding terms |
| 3 | Find artists | Verified-only cards, filters + clear, honest empty state, Mehndi OFF label |
| 4 | Artist profile | Verified explained, proof, consent, artist-set price, quote CTA |
| 5 | Itemised quote | Service/travel/add-ons/tax split, 10% not added to customer total, 48h expiry, accept disabled until launch |
| 6 | Pool + booking status | Lifecycle steps, seats, route timeline, payment OFF, cancelled/no-show/disputed/completed states |
| 7 | Sign in / register | Separate listing-consent checkbox, admin MFA note, proof required |
| 8 | Artist dashboard | Offer accept/reject, own price, capacity, founding offer in plain words |
| 9 | Salon dashboard | Add pooled bookings, customer consent, amount approval by every salon + admin |
| 10 | Admin / support | Verification steps no-skip, support SLA, flags OFF health |
| 11 | City waitlist + join | India enquiry (not a booking), per-channel consent, STOP |
| 12 | Policies / support / states | Hindi critical flow, grievance slot, loading/empty/error/success/OFF/form-error board |

## Design system (locked)

- Palette: maroon `#5B0F1D`, ivory `#FFF8EE`, gold `#C99A3C`, ink `#2B1B16`.
  No blue backgrounds or lines. Classical arch motif, serif display type,
  Devanagari-capable font stack (system fonts only — no external font download).
- One nav only (never top + left duplicate). One primary action per screen.
- Mobile-first from 320px; touch targets ≥44px; visible gold focus ring;
  `prefers-reduced-motion` respected. Target WCAG 2.2 AA in PR18–20 build.
- Trust from truth: verified explained, itemised prices, commission shown,
  real status labels. No fake scarcity, reviews, ratings, countdowns or prices.
- Every person/amount in the preview is a labelled sample placeholder
  ("Artist sets price", "₹—"). The only real numbers are approved terms:
  pool 6/6, commission 10%, founding 0% first 3 completed bookings / 90 days,
  quote expiry 48 hours.

## Approval needed from Akshat

Per screen: approve, or say what to change (layout, words, order, colour use).
Also confirm: Hindi wording on screen 12, and whether the arch motif + serif
headings feel right for the whole site. PR18–20 do not start until then.
