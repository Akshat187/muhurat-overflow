# Browser Matrix, CLS/LCP, Accessibility & Onboarding Checklist Audit (27 Dec 2026)

Measured on local `src/server.js` using headless Google Chrome CDP (`scripts/e2e-browser.mjs` + 7-viewport matrix audit script).

## 1. Viewport Matrix (Automated Headless Chrome)

| Viewport | Overflow | CLS | LCP (`IMG.hero-img`) | FCP | `imgsMissingDims` | Mobile tap targets `< 40px` |
| --- | --- | --- | --- | --- | --- | --- |
| `360×800` (small Android) | `0px` | `0` | `1540ms` | `1540ms` | `0/18` | 7/66 |
| `390×844` (iPhone 14) | `0px` | `0` | `1016ms` | `1016ms` | `0/18` | 8/66 |
| `412×915` (Pixel 7) | `0px` | `0` | `1004ms` | `1004ms` | `0/18` | 8/66 |
| `768×1024` (iPad portrait) | `0px` | `0` | `736ms` | `736ms` | `0/18` | 8/66 |
| `1024×768` (laptop) | `-15px` | `0` | `448ms` | `448ms` | `0/18` | — |
| `1280×900` (desktop) | `-15px` | `0` | `1892ms` | `1892ms` | `0/18` | — |
| `1440×900` (wide desktop) | `-15px` | `0.0244` | `288ms` | `288ms` | `0/18` | — |

All 7 viewports pass Core Web Vitals thresholds (`CLS < 0.1`, `LCP < 2.5s`, `0px` horizontal overflow).

## 2. Accessibility Audit (Automated Baseline)
Passed: `lang="en"`, `.skip-link`, `1` `<h1>`, no heading-level skips, `0` images missing `alt`, `0` duplicate IDs, `0` empty buttons, `42` live/status/alert regions, `0` iframes missing `title`, `0` `target="_blank"` links missing `rel="noopener"`, `prefers-reduced-motion` yields `0` animated particles.

Defects found & status:
- **Fixed in this PR:** `#poolCancelReason`, `#adminCancelReason-*`, and `data-purpose` `<select>` lacked accessible labels — added `aria-label`.
- **Open (presentation polish):** `EN`/`हिंदी` buttons (`22×32`, `29×32`; `EN` is `< 24px` wide WCAG 2.2 AA target size), `How it works`/`Find salons`/`For Professionals` (`38px` high), and `Judge demo` (`36px` high) are below `44×44px` recommended mobile tap height. (`customerConsent` checkbox is `13×22`, wrapped in `<label>`.)

## 3. Real-Device Coverage Gap (Honest Statement)
- **Tested:** Headless Chromium / Google Chrome (Windows local + Linux GitHub Actions CI).
- **NOT tested yet (no physical devices / browser farm):** iOS Safari (real iPhone), Android Chrome (low-end device / throttled 4G), Firefox, Edge, VoiceOver / TalkBack / NVDA screen readers.
- Manual spot-check before public launch: test `#auth-register`, `#find`, `#salon`, `#artist`, `#admin`, language switch, and bottom nav on 1 real iPhone (Safari) + 1 real Android phone (Chrome).

## 4. Onboarding & Admin Verification Checklist UI Audit

| Severity | Finding | Status |
| --- | --- | --- |
| **High** | `#adminVerify` did not display vendor `proofLink`, `dayRate`, or `phoneMasked`, blocking Checklist Step 2 ("Open the Maps/Instagram proof link") | **Fixed in this PR** (`https://`-validated `Open proof link`, `dayRate`, `phoneMasked` on pending & approved rows) |
| **High** | `Approve → Verified (manual pilot)` allowed single-click approval on `duplicateProof` vendors with no confirmation | **Fixed in this PR** (`confirm()` guard when `v.duplicateProof` is true) |
| **Medium** | `data-purpose` `<select>` lacked `aria-label`; `data-reveal`/`data-hide` used unescaped ID selector; empty approved vendors list lacked empty-state text | **Fixed in this PR** |
| **Medium** | `#registerForm` marks `dayRate` as `required` even for `salon` registrations (backend allows `null` for salons) | Open (UX follow-up) |
| **Medium** | `#registerForm` does not require `proofLink` (unlike `#joinForm`), and shows 10+ artist-only fields flat even when `Salon` is selected; `.register-progress` is static | Open (UX follow-up) |
| **Low** | Manual 6-step checklist in `#adminVerify` is read-only `<ol>` text (no per-step persisted sign-off record in backend) | Open (backend follow-up) |
