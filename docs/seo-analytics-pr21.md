# PR21 — SEO + privacy analytics

Honest discovery only. Hyderabad first; India-wide enquiry/waitlist.
No city is presented as bookable until verified supply, artist-set
prices and launch gates pass.

## SEO shipped in this PR
- Title + meta description stating Hyderabad first, other cities
  enquiry/waitlist, booking city-by-city with verified artists.
- Canonical + Open Graph + Twitter cards on the current live origin
  `https://muhurat.amplify.app/`. When a custom domain is claimed and
  verified, update canonical/OG/sitemap/robots in one PR — never run
  two canonicals.
- `robots.txt` allows the public page and points to the sitemap.
- `sitemap.xml` contains **one URL only** (the home page). No thin
  city pages: a city URL is added only when that city has verified
  supply and a useful page with real, consented content.
- JSON-LD is `WebSite` only (name, URL, languages, description) —
  everything it claims is visible on the page. No ratings, reviews,
  prices, offers, address, opening hours or `LocalBusiness` claims
  until each is real and visible.

## Search Console (owner step, after deploy approval)
1. Add the property for the live origin (or the custom domain once set).
2. Verify ownership, submit `sitemap.xml`.
3. Check coverage: one indexed page is expected until real city pages exist.

## Analytics (OFF by default)
- `FEATURE_ANALYTICS` defaults OFF; only exact `1` in an explicit
  environment enables the flag server-side.
- `public/analytics.js` sends nothing unless the visitor granted
  analytics consent (`MuhuratAnalytics.setConsent(true)`) **and** a
  first-party HTTPS endpoint is configured. Do Not Track always wins.
  Events tracked before consent are dropped, never queued or flushed
  when consent is granted later.
- No cookies, no localStorage, no fingerprinting, no third-party script.
- Allowlisted events only: `page_view`, `city_check`, `enquiry_submit`,
  `waitlist_submit`, `artist_apply_click`, `salon_apply_click`.
  Properties are sanitised to coarse `city/category/status/source`;
  names, phone, email, free text, ids and amounts never leave the page.
- Funnel reporting is by city + status, aggregated; test/internal
  traffic must be separated before any number is quoted. Retention and
  a consent UI are launch-gate items before enabling.
