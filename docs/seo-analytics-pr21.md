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
- `public/analytics.js` derives enablement only from the server
  public config (`GET /healthz`): explicit valid environment,
  `flags.analytics` true (server `FEATURE_ANALYTICS` exact `1`),
  `analytics.enabled` true and a server-published first-party
  `ANALYTICS_ENDPOINT`. There is no deploy-time browser switch;
  setting any `window.MUHURAT_ANALYTICS_*` value cannot enable
  sending. Until server config resolves, and whenever it is absent,
  invalid or OFF, events are dropped, never queued. The visitor must
  also grant analytics consent
  (`MuhuratAnalytics.setConsent(true)`). Do Not Track always wins.
- No cookies, no localStorage, no fingerprinting, no third-party script.
- Allowlisted events only: `page_view`, `city_check`, `enquiry_submit`,
  `waitlist_submit`, `artist_apply_click`, `salon_apply_click`.
  Properties are enum-only `city/category/status/source` (table
  below); names, phone, email, free text, ids and amounts never
  leave the page, including inside an allowed key.
- Funnel reporting is by city + status, aggregated; test/internal
  traffic must be separated before any number is quoted. Retention and
  a consent UI are launch-gate items before enabling.

## Analytics events and enum properties
Only these events exist; anything else is dropped client-side:

| Event | Sent when | Enum properties |
| --- | --- | --- |
| `page_view` | consented page view (not wired yet) | `source` |
| `city_check` | city serviceability check succeeds | `city`, `category`, `status` |
| `enquiry_submit` | enquiry form succeeds | `city`, `category`, `status` |
| `waitlist_submit` | city waitlist form succeeds | `city`, `category`, `status` |
| `artist_apply_click` | artist apply CTA (not wired yet) | `city`, `category`, `source` |
| `salon_apply_click` | salon apply CTA (not wired yet) | `city`, `category`, `source` |

Property values are enum-only, never free text:
- `city`: the server `CITY_REGISTRY` ids (`hyderabad`, `bengaluru`,
  `chennai`, `mumbai`, `pune`, `delhi`, `kolkata`, `ahmedabad`,
  `jaipur`, `kochi`) or `other`. A typed city outside the registry —
  or anything that is not a registry city, including a name, phone or
  email typed into the city field — is reported only as `other`.
- `category`: `party-makeup`, `mehndi`, `photographer`, `dj`, `tent`,
  `caterer`, `pandit`, `band` (registry ids; only Party Makeup is live).
- `status`: `bookable`, `enquiry`, `enquiry_open`, `waitlist`,
  `waitlist_open`.
- `source`: `home`, `city-check`, `enquiry-form`, `waitlist-form`,
  `artist`, `salon`, `direct`, `instagram`, `google`, `referral`.
Any other key or value is dropped before sending, so PII cannot be
smuggled through an allowed key.

## First-party endpoint rule
Server `ANALYTICS_ENDPOINT` must be a root-relative path such as
`/api/analytics`. The server publishes it in public config only when
analytics is enabled, and the browser re-validates it against the
page origin. Absolute URLs (even same-origin), any other host — the
API host, a CDN, or a third-party analytics domain —
protocol-relative `//host` URLs, embedded credentials, query strings
and fragments are rejected and nothing is sent. If the collector
lives on the API host, expose it through a same-origin path
(proxy/rewrite) before enabling; do not point the browser at a
cross-origin collector.

## SentinelTrace is separate from analytics
The page also loads the SentinelTrace security-telemetry script
(`sentinel.js`, site id in `public/index.html`). That is a different
system from MuhuratAnalytics:
- `FEATURE_ANALYTICS`, analytics consent and Do Not Track in
  `public/analytics.js` do **not** enable, disable or govern
  SentinelTrace, and SentinelTrace consent does not enable analytics.
- Analytics events above are never sent to SentinelTrace, and no
  SentinelTrace data is read by `public/analytics.js`.
- Neither system may receive passwords, form contents, name, phone,
  email, UTR or amounts from Muhurat code. The privacy copy on the
  page states this for SentinelTrace; the enum rules above enforce it
  for analytics.
- Do not describe analytics as "no third-party script" for the whole
  page: that claim covers `public/analytics.js` only. SentinelTrace
  (and Razorpay checkout, when used) are separate third-party scripts.
  The SentinelTrace script tag currently loads async on page load; do
  not claim it is consent-first unless a real consent gate is added
  before that tag and tested. Page privacy copy must state this truth.
