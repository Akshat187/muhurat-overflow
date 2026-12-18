# Demo video script — under 3 minutes (target 2:30)

Record the real screen (phone or desktop browser), English voiceover, simple
words. Show AWS on camera — features not visible in the video may not count.

**True live state (verified 18 Dec 2026):** https://muhurat.amplify.app/
(Amplify, Sydney, deployment `rx380yphj8`) labelled
"Live AWS backend — API Gateway + Lambda + DynamoDB", demo data labelled,
seeded 4/6. Backend: API Gateway
https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com , Lambda
`muhurat-overflow-api`, DynamoDB table `MuhuratOverflow`, EventBridge hourly
tick. **Bedrock is OFF** (`USE_BEDROCK=0`, waiting on AWS sign-in); the
labelled local parser reads the chat today (parse source `local`). Do not
say Bedrock is live. Only swap to a Bedrock-live line after Bedrock is
turned on AND one live parse is verified showing `bedrock` as the source —
and show that source on screen.

| Time | Screen | Say |
|---|---|---|
| 0:00–0:15 | Live site https://muhurat.amplify.app/ , "Pool. Plan. Prosper." hero + wow strip, 4/6, "Live AWS backend" label visible | "Peak wedding date. A small salon rejects extra makeup bookings and loses money. One salon alone cannot hire a freelance artist — the artist wants a full-day guarantee. So salons pool." |
| 0:15–0:35 | Route 10/13/16:00, then savings calculator + route checker (37-min buffer) | "Salon A has 2 extra at 10, Salon B 2 at 1. The pool needs 2 more at 4. Alone a salon pays the full ₹4,500; pooled it pays ₹1,500 — a ₹3,000 saving. The route checker proves the artist can reach each salon with buffer." |
| 0:35–1:05 | Chat box: type/paste `25 Dec 2 extra makeup Sector 12 4pm 5000 each`, tap Read chat, form fills | "The salon just types like WhatsApp. The parser reads the language and fills the form — today it is the labelled local parser, with Bedrock wired behind a switch. AI never touches money — rules decide." |
| 1:05–1:30 | Tap Add to pool → 6/6, POOL FULL stamp, route + split table; refresh the page once to show 6/6 stays | "6 out of 6. One artist, one route — 10, 1, 4, never double-booked. Fee ₹4,500 split ₹1,500 each. Every salon has ₹8,500 after artist fee from bookings it would have rejected. Refresh — it stays, because it is saved in DynamoDB." |
| 1:30–1:50 | Artist Reject → backup Neha invited at ₹4,800, split ₹1,600, ₹8,400 after artist fee | "Artist rejects? Backup Neha is auto-invited at ₹4,800 and the split is recomputed by rules." |
| 1:50–2:15 | Pool activity panel scroll + AWS Console (Amplify app, API Gateway, Lambda `muhurat-overflow-api`, DynamoDB table `MuhuratOverflow`, EventBridge hourly rule) | "Every decision is in the Pool activity with its AWS service. Amplify hosts the site, API Gateway and Lambda run the rules, DynamoDB conditional write makes 6/6 fire exactly once, EventBridge ticks hourly for the cut-off checks." |
| 2:15–2:30 | Vendor page Pending → admin Approve → Verified; Hindi toggle tap | "Vendors join, stay pending, admin approves, then verified. English and Hindi both. Demo data is labelled — no fake vendors, no scraped numbers. Muhurat Overflow: 6 extra bookings, one artist, zero waste." |

## Recording checklist
- [ ] Judge Reset / seed to 4/6 before recording; check the label says
      "Live AWS backend — API Gateway + Lambda + DynamoDB".
- [ ] Browser zoom so 4/6 counter and ₹ amounts are readable.
- [ ] Do the duplicate-tap proof once: double-tap Add — counter must not jump past 6/6.
- [ ] Keep total under 3:00; upload unlisted/public and test in incognito.
- [ ] Say "demo/sample" out loud for seeded vendors.
- [ ] Do not claim Bedrock live, real vendors, payments, WhatsApp, SMS, or OTP.
- [ ] After recording, reset to 4/6 again so judges start from 4/6.

Note (18 Dec review pass): if re-recording, add the failure-to-recovery beat —
Priya rejects → Neha INVITED ₹4,800 → Neha accepts (ACCEPTED, not confirmed)
→ salons approve revised fee (+₹100 each) → CONFIRMED. Do not show confirmed
before both steps. Existing 2:21 video shows reject → Neha invited only.

Note (18 Dec night judge-UI deploy, rx380yphj8): the existing 2:21 video was
made before this deploy, so it shows the older design and none of the
savings calculator, route checker, availability calendar, or TEST payment
simulation. The script above now shows the new hero, savings, and route
checker inside the same 2:30. If remaking, also flash the salon dashboard
PAID (simulation) ledger for 3 seconds after a Priya-confirm run — never
call it a real payment.

Video v2 remade 18 Dec 2026 with final UI (deployment rx380yphj8): 10 captioned
scenes, 1080p, under 3 minutes — problem without pool, bride hero, 4/6 to 6/6
money, savings calculator, route checker, Priya reject to Neha fee approval
CONFIRMED, payment simulation, verified vendor flow, AWS architecture, honest
Bedrock OFF local parser, live URL. Screenshot-based, not a screen recording.
File: workspace/your_files/muhurat-overflow-demo-v2/muhurat-overflow-demo-v2.mp4
Upload link pending; not uploaded yet.


After hackathon: Hyderabad pilot with 5-10 salons, manual settlement first, then real auth/payments. Demo data labelled, Bedrock OFF, payment simulation only.

Video v3 cinematic remade: 143s, deployment rx380yphj8, file workspace/your_files/muhurat-overflow-demo-v3/muhurat-overflow-demo-v3.mp4, upload pending.
