# Production UI PR18–PR20

Implements Akshat-approved PR17 previews in production code. No merge or
deploy is authorised by this document; all feature flags remain OFF by
default and no booking, payment, provider, city or category is enabled.

- **PR18 public/customer** — locked maroon `#5B0F1D` / ivory `#FFF8EE` /
  gold `#C99A3C` design system (`public/production-ui.css`), arch motif,
  city-status check wired to `POST /api/serviceability`, India-wide
  enquiry / city waitlist wired to `POST /api/enquiries` and
  `POST /api/city-waitlist` with explicit consent, honest itemised-quote
  explainer (artist-set price `₹—`, 10% commission not added to the
  customer total, complete founding terms, accept disabled until launch).
- **PR19 artist/salon** — classical workspace shell, sidebar, next-action,
  dashboard cards, tables and account panels restyled to the approved
  system. Every existing id, handler, route and dashboard feature is kept.
- **PR20 admin/support** — admin sidebar, operations panel, verification,
  pools, payments, monitoring, audit and policies surfaces restyled.
  Support contact and honest pilot status remain visible.

Rules kept: Party Makeup pooling only, Mehndi waitlist/OFF, Hyderabad
first with India enquiry/waitlist, certificate not required / proof of
work required, no invented people/prices/ratings/reviews, sample amounts
labelled, 44px touch targets, focus-visible gold outline, Devanagari
font fallbacks, reduced-motion support, mobile layouts down to 320px.

Rollback: revert this PR. It adds `public/production-ui.css`,
`public/production-ui.js`, one home section and stylesheet/script links;
no schema, API, flag or data change.
