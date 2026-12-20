# Judge / submission checklist — Muhurat Overflow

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


Deadline: **20 Dec 2026, midnight IST** (target submit by 21:00 IST).
Last live verification: **18 Dec 2026**.

## Must be true before submitting
- [x] Live URL opens without login: https://muhurat.amplify.app/
      (verified 18 Dec 2026; Amplify Sydney, deployment `rx380yphj8`)
- [x] Seeded 4/6 on first load; Salon C 2 @ 16:00 reaches 6/6 in one tap flow
      (verified live 18 Dec 2026, then reseeded to 4/6 for judges)
- [x] Route 10:00 → 13:00 → 16:00 + split ₹1,500, ₹8,500 after artist fee visible
      (verified live 18 Dec 2026: per salon ₹10,000 / ₹1,500 / ₹8,500;
      totals ₹30,000 / ₹4,500 / ₹25,500; 6/6 stayed after refresh)
- [x] Artist Reject → backup Neha invited at ₹4,800, split ₹1,600 /
      ₹8,400 after artist fee (verified live 18 Dec 2026; stayed after refresh)
- [x] Hinglish chat fills the form; human confirms before adding
      (labelled local parser today, parse source `local`; Bedrock OFF)
- [x] Pool activity panel lists events with AWS service names; mode label
      honest — live site shows
      "Live AWS backend — API Gateway + Lambda + DynamoDB" (18 Dec 2026)
- [ ] Vendor Join → Pending → admin Approve → ✓ Verified; pending cannot book
      (covered by tests; do one live click-through before submitting)
- [x] English + Hindi toggle switches labels (covered by tests, 18 Dec 2026)
- [ ] Repo public with latest code pushed — GitHub `e278da41` is 224/224,
      live deployment 9g03ws5rdo; local final 260/260 not deployed/pushed yet
- [x] Tests green locally: `npm test` 260/260 (20 Dec 2026, not deployed yet;
      live/GitHub 224/224)
- [ ] Demo video upload + incognito test — video made (2:21, 1080p,
      captions, workspace/your_files/muhurat-overflow-demo/) BEFORE the
      18 Dec night judge-UI deploy, so it shows the older design and not
      the savings/route/payment-simulation features. Decide: remake with
      the new UI (script updated) or upload as-is. Upload link still to
      add to submission answers
- [ ] Write-up pasted from `docs/submission-writeup.md` (AI disclosure kept)
      — final submission NOT done yet
- [x] Cost: $0 spent before the backend deploy; spend limit $0 of $20 used;
      $1 budget exists (18 Dec 2026)
- [ ] $1 budget alert email verified — still pending
- [x] Stop plan: site runs only until results are declared, then stop/cleanup
- [ ] Bedrock live — OFF on purpose (`USE_BEDROCK=0`, waiting on AWS
      sign-in). Do not claim it. Only claim it after it is turned on AND a
      live parse is verified showing `bedrock` as the source.

## AWS proof to show (console, read-only)
Amplify app `muhurat` (Sydney, deployment `rx380yphj8`, spend limit kept) ·
API Gateway https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com
(health: `/healthz`) · Lambda function `muhurat-overflow-api` + logs ·
DynamoDB table `MuhuratOverflow` item after a 6/6 · EventBridge hourly rule.
Bedrock is wired in code behind a switch and OFF — show it only as
"wired, off", never as live. Never show secrets, tokens, or personal numbers.

## Do not claim
Bedrock live, real OTP/photo verification, payments/refunds, WhatsApp/SMS
sending, real vendor counts/ratings, Mehndi/DJ/etc. as live (they are
"Coming next"), or a local trace as live AWS.

- [x] Backup fee approval live click-through: Reject Priya → Neha INVITED
      ₹4,800 → Accept = ACCEPTED pending → Approve revised fee →
      CONFIRMED, refresh persisted, reseeded 4/6 (18 Dec 2026)
- [x] Backup fee approval + INVITED/ACCEPTED/CONFIRMED + 3-salon cap +
      concurrent last-seat + duplicate accept covered by tests (260/260 local)


After hackathon: Hyderabad pilot with 5-10 salons, manual settlement first, then real auth/payments. Demo data labelled, Bedrock OFF, payment simulation only.
