# Claude P0 execution plan — local implementation status

Winter Hacks deadline: 20 Dec 2026 midnight IST. Pool first; marketplace
features stay support/coming-next so judges do not read this as WedMeGood.

## Done locally (₹0, no AWS resources, no credits used)
1. Shared API core (`src/api.js`) used by local server and Lambda handler
   (`src/lambda.js`), so local demo and AWS behaviour cannot drift.
2. SAM template (`infra/template.yaml`, ap-south-1): DynamoDB single table,
   HTTP API, Lambda, Bedrock Nova Micro invoke-only IAM, EventBridge hourly
   scheduler tick. Amplify hosts `public/` after approval.
3. DynamoDB single-table keys + conditional 6/6 transaction builder
   (`src/aws-plan.js`): booking, counter/status/trigger and idempotency
   record land together or not at all; second trigger is condition-blocked.
4. Strict Bedrock JSON contract: language fields only, extra/money/assignment
   fields rejected, invalid model output falls back to the local parser and
   always needs user confirmation before booking.
5. Scheduled jobs (`runScheduledJobs`): 48h incomplete-pool release, 24h
   route reminder once, logged in-app (no SMS/WhatsApp claimed).
6. Artist guarantee by artist: Priya ₹4,500 (₹1,500 each, keeps ₹8,500);
   backup Neha ₹4,800 (₹1,600 each, keeps ₹8,400).
7. Guards: idempotency-key conflict = 409, impossible dates rejected,
   wrong HTTP methods = 405, bad JSON = 400, body limit, security headers.

## Verify
```bash
npm test
npm start   # http://localhost:4173, seed 4/6 -> Salon C -> 6/6
```

## Blocked on Akshat / external (do not fake)
- AWS deploy: needs explicit approval of the under-$1 demo cost sheet.
  After approval: set $5 budget alert, `sam build && sam deploy` in
  ap-south-1, swap memory store for DynamoDB transactions, enable Bedrock
  model access, deploy `public/` to Amplify, verify public URL + trace.
- GitHub push: connector auth must be reconnected; local commits are safe.
- Real OTP, shop-photo/location verification, payments, SMS/WhatsApp:
  real-launch steps, labelled as such, never claimed live in the demo.

## Submission checklist
- [ ] Public repo pushed, fresh commits inside 17–20 Dec window
- [ ] Public demo URL ungated, seeded 4/6, one-click reset
- [ ] Write-up: pool mechanism, rules decide money, AI reads language,
      AI coding tool disclosure, honest limits
- [ ] Video under 3 min: problem -> Hinglish chat 4/6 to 6/6 -> route +
      split -> reject/backup -> AWS console proof -> honest limits
- [ ] Submit before 21:00 IST on 20 Dec to beat midnight traffic
