# OTP provider setup (not live until keys are set)
Current state: OTP codes are hashed, 5-minute expiry, attempt/rate limited.
Without provider env keys the API honestly returns provider_not_configured and
sends no SMS/WhatsApp. Do not claim OTP delivery is live.

## Options for India (verify current pricing/DLT rules before buying)
1. MSG91 / similar Indian SMS gateway: usually cheapest per SMS, needs DLT
   entity + template registration for transactional SMS in India, sender ID,
   template approval. Budget: small prepaid pack + per-SMS paise-level cost;
   confirm exact price on provider site, do not rely on old quotes.
2. Twilio Verify: fastest developer setup, international pricing per
   verification, usually costlier for India volume; check India availability,
   sender/DLT requirements and per-verify price before use.
3. WhatsApp OTP via Meta WhatsApp Business Platform / BSP: needs business
   verification, approved authentication template, opt-in; per-conversation
   pricing. Manual wa.me queue in app is NOT this and never auto-sends.

## Steps (Akshat only, keys never in chat)
1. Choose provider, complete KYC/DLT/template approval.
2. In Lambda env set OTP_PROVIDER, OTP_API_KEY, OTP_REQUIRED=1 only after a
   real test SMS to Akshat's own number succeeds.
3. Keep OTP_DEV_CODE_ENABLED unset in production.
4. Test: request, wrong code, expiry, cooldown, rate limit, login.
5. Monitor delivery failures + cost per successful login weekly.
