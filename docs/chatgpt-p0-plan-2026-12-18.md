# ChatGPT P0 plan — Muhurat Overflow (18 Dec 2026)

Source: ChatGPT chat https://chatgpt.com/c/6b248cb8-1ad0-83ee-a365-87a0c7153557
ChatGPT saw home desktop, home mobile and salon dashboard screenshots only
(attachment limit); artist/admin advice is structural, not a visual review.
Akshat approved proceeding with the local app code on 18 Dec 2026.
Local changes only — no push, no deploy in this pass.

## 18 Dec — UI + core flow (P0, implemented locally)
Pool card hero (bigger 4/6, seats left, date/area, route with gross /
projected gross, ₹10,000 gross − ₹1,500 share = ₹8,500 kept, totals
₹30,000 / ₹4,500 / ₹25,500, demo conditional note); "What happens when
the pool fills?" + artist/backup status inside the pool card, never
confirmed before accept; mobile compact header/hero, two main CTAs,
Find makeup as small link, pool higher, compact role tabs, sticky bar
above bottom nav with safe-area padding, clickable, hidden at the pool;
three primary nav links, dashboards/find in a smaller sub-nav; compact
add-booking form; user-facing "Judge Trace" renamed to Pool activity /
Recent activity with human-readable real events (trace data kept);
salon dashboard money cards first from real pool state; artist route
offer + commitments + backup status; admin pool operations with only
real-action buttons. English + Hindi. Core tests: 4/6 → 6/6, slot-full
rejected, artist accept, reject → backup invited (not confirmed),
backup reject → unfilled, 48h release (existing tests).

## 19 Dec — AWS backend, Sydney, under $1 (not done yet)
Order: verify budget alert/spend → DynamoDB (on-demand, conditional
6/6) → Lambda (deterministic rules; money/capacity/assignment never in
Bedrock) → API Gateway HTTP API (CORS for Amplify domain, no keys in
frontend) → EventBridge (48h release / 24h reminder, idempotent) →
Bedrock language-only Hinglish→strict JSON with tiny limits, only if
model access in Sydney is verified → set frontend API base, re-upload
Amplify frontend, verify live 4/6 → 6/6 → reject → backup and honest
mode label. Budget alert is not a hard cap. If the backend is not
stable by 19 Dec evening, keep the clearly labelled demo mode — do not
claim Bedrock/DynamoDB live until verified. Mumbai stays off: it would
remove the spend limit.

## 20 Dec — freeze, video, submit early
No new features. Final journeys desktop + mobile, EN + HI, refresh,
duplicates, no false confirmation. Demo video under 3 minutes:
problem → pool 4/6 → 6/6 + money → artist/backup → real AWS proof →
close. Submit hours before midnight IST, not at the deadline.
After results are declared and Akshat approves: delete Amplify app +
backend resources, verify URL down and spend.

## Skip list (ChatGPT)
Marketplace expansion, payment gateway, customer login, fake ratings/
counts/charts, Google Maps, chatbot redesign, WhatsApp API, complex
vendor profiles, advanced analytics, heavy animation, React rebuild.

## Decision recorded 18 Dec 2026 — Safe plan
Akshat chose the safe plan: keep the current app, AWS backend in Sydney
under $1. No React rebuild, no Cognito login, no Mumbai activation and
no spend-limit removal. This overrides the fuller React/Cognito/Mumbai
suggestions in the earlier ChatGPT plan.
