import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const html = read("public/index.html");
const css = read("public/production-ui.css");
const js = read("public/production-ui.js");
const visible = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ")
  .replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

// Same robust detectors as PR17 previews, now applied to production copy/CSS.
function isBlueRgb(r, g, b) { return b - r > 24 && b - g > 12; }

function blueOffences(css) {
  const bad = [];
  for (const m of css.matchAll(/#([0-9a-f]{3,8})\b/gi)) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h.slice(0, 3)].map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) continue;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    if (isBlueRgb(r, g, b)) bad.push(m[0]);
  }
  for (const m of css.matchAll(/rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/gi))
    if (isBlueRgb(+m[1], +m[2], +m[3])) bad.push(m[0]);
  for (const m of css.matchAll(/hsla?\(\s*(\d{1,3})(?:deg)?[\s,]/gi)) {
    const hue = +m[1];
    if (hue >= 185 && hue <= 265) bad.push(m[0]); // cyan→blue→indigo band
  }
  for (const m of css.matchAll(/\b(blue|navy|teal|cyan|azure|indigo|skyblue|royalblue|steelblue|dodgerblue|deepskyblue|mediumblue|darkblue|lightblue|cornflowerblue|slateblue|darkcyan|darkturquoise|turquoise|aquamarine)\b/gi))
    bad.push(m[0]);
  return bad;
}

function honestyOffences(text) {
  const patterns = [
    /₹\s*\d/, /\bINR\s*\d/i, /\b\d[\d,]*\s*(?:rupees?|rs\b)/i, /\b\d[\d,]*\s*\/-/,
    /(?:Rs\.?|\$)\s*\d/, /\bprice\s*(?:is|:)?\s*\d/i,
    /★|☆/, /\d(?:\.\d)?\s*(?:\/|out of)\s*5\b/i, /\d(?:\.\d)?\s*stars?\b/i,
    /\brated\s+\d/i, /\b\d+\s*(?:reviews?|ratings?)\b/i, /\btestimonials?\b/i,
    // Qualitative ratings: praise with no number is still an invented rating.
    /\b(?:highly|top|best|well)[-\s]rated\b/i, /\brated\s+(?:highly|excellent|outstanding|superb|great)\b/i,
    /\b(?:excellent|outstanding|superb|great|perfect)\s+(?:ratings?|reviews?)\b/i,
    /\b(?:ratings?|reviews?)\s*(?:is|:)?\s*(?:excellent|outstanding|superb|perfect)\b/i,
    /\b(?:one|two|three|four|five)[-\s]stars?\b/i, /\b\d[-\s]stars?\b/i,
    /\b(?:one|two|three|four|five)(?:\s+point\s+\w+)?\s+out of\s+(?:five|5)\b/i,
    /\b(?:customers?|clients?|brides?|users?)\s+(?:say|says|love|loved|recommend|trust|rate)\b/i,
    /\b(?:loved|trusted|recommended|rated)\s+by\s+(?:\w+\s+){0,2}(?:customers?|clients?|brides?|users?|salons?)\b/i,
    /\b(?:happy|satisfied)\s+(?:customers?|clients?|brides?)\b/i,
    /\b(?:what|hear what)\s+(?:our\s+)?(?:customers?|clients?|brides?)\s+say\b/i,
    /\b(?:reviews?|customers?|clients?)\s+say\b/i, /\bcustomer\s+favou?rite\b/i, /\bmost\s+loved\b/i,
    // Qualitative testimonials: first-person / attributed praise, no "testimonial" word needed.
    /\bI\s+(?:loved|love|recommend|highly recommend)\b/i, /\bhighly\s+recommend(?:ed)?\b/i,
    /\bmy\s+(?:makeup|experience|booking|look)\s+was\s+(?:amazing|wonderful|fantastic|excellent|perfect|great)\b/i,
    /\b(?:she|he|they|the artist)\s+did\s+an?\s+(?:amazing|wonderful|fantastic|excellent|great)\s+job\b/i,
    /\b(?:best|amazing|wonderful|fantastic|excellent|outstanding|perfect|great)\b[^.]{0,50}\b(?:ever|experience|service|makeup|artist|job)\b/i,
    /[“"][^”"]{10,}[”"]\s*(?:[—–~-]|by)\s*[A-Z][a-z]+/,
    /\b[A-Z][a-z]+\s+says?\s*:\s*[“"]/,
    /\b[A-Z][a-z]+\s*:\s*[“"][^”"]*\b(?:loved|love|amazing|wonderful|fantastic|excellent|perfect|great|recommend|book again)\b/i,
    /\b(?:will|would)\s+book\s+again\b/i,
    /\b[A-Z][a-z]+\s*:\s*I\s+(?:loved|love|recommend)\b/i,
    /\d[\d,]*\+?\s+(?:happy\s+)?(?:customers|clients|artists|salons)\s+(?:joined|trust|booked|served)/i,
    /guaranteed?\s+(?:bookings?|income|customers?|earnings?)/i, /\bearn\s+(?:₹|INR|Rs\.?|\d)/i,
    /only\s+\d+\s+(?:seats?|slots?|spots?)\s+left/i, /\bhurry\b|limited[- ]time|offer ends in/i,
  ];
  return patterns.filter((re) => re.test(text)).map(String);
}
const FOUNDING_PARTS = [/first 10 verified Hyderabad Party Makeup artists only/i,
  /0% commission on the first 3 completed bookings or 90 days/i, /whichever comes first/i,
  /then standard 10%/i, /No salon\/team founding slots/i];
function foundingComplete(text) { return FOUNDING_PARTS.every((re) => re.test(text)); }

test("PR18-20 production UI: approved palette, no blue, accessible targets", () => {
  for (const hex of ["#5B0F1D", "#FFF8EE", "#C99A3C"])
    assert.ok(css.toUpperCase().includes(hex), `missing ${hex}`);
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, " ");
  const inlineStyles = [...html.matchAll(/\bstyle="([^"]*)"/gi)].map((m) => m[1]).join("\n");
  assert.deepEqual(blueOffences(cssNoComments), [], "blue colour in production-ui.css");
  assert.deepEqual(blueOffences(inlineStyles), [], "blue colour in inline styles");
  for (const blue of ["color:#2563eb", "color:#00f", "background:rgb(37, 99, 235)",
    "background:rgba(14,165,233,.5)", "color:hsl(217 91% 60%)", "border:1px solid blue",
    "color:navy", "color:teal", "color:#0066CC", "color:rgb(0,102,204)",
    "color:hsl(210,100%,40%)", "color:dodgerblue"])
    assert.ok(blueOffences(blue).length > 0, `blue detector missed: ${blue}`);
  for (const ok of ["color:#5B0F1D", "background:#FFF8EE", "color:#C99A3C",
    "background:#EDF5EE", "color:#2E6B3E", "color:#fff"])
    assert.deepEqual(blueOffences(ok), [], `false blue positive: ${ok}`);
  assert.match(css, /min-height:44px/);
  assert.match(css, /min-height:48px/);
  assert.match(css, /:focus-visible\{outline:3px solid var\(--mu-gold\)/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(css, /@media\(max-width:360px\)/);
  assert.match(css, /Noto Serif Devanagari/);
  assert.match(css, /Noto Sans Devanagari/);
  assert.ok(html.includes('<link rel="stylesheet" href="production-ui.css">'));
  assert.ok(html.includes('<body class="redesign-complete production-ui">'));
});

test("PR18 public/customer: city check, enquiry/waitlist, honest quote", () => {
  for (const id of ["cityCheckForm", "cityCheckCity", "cityCheckArea", "cityCheckStatus",
    "cityEnquiryForm", "enquiryKind", "enquiryCity", "enquiryEmail", "enquiryConsent",
    "cityEnquiryStatus"])
    assert.ok(html.includes(`id="${id}"`), `missing ${id}`);
  assert.match(visible, /Hyderabad first/);
  assert.match(visible, /This is not a booking and no payment is taken/);
  assert.match(visible, /never show fake availability/);
  assert.match(visible, /Mehndi is waitlist only/);
  assert.match(visible, /Artist sets the price/);
  assert.match(visible, /₹—/);
  assert.match(visible, /10% of the completed service amount/);
  assert.match(visible, /not added on top of the customer total/);
  assert.match(visible, /first 10 verified Hyderabad Party Makeup artists only/);
  assert.match(visible, /0% commission on the first 3 completed bookings or 90 days after approval, whichever comes first, then standard 10%/);
  assert.match(visible, /No salon\/team founding slots/);
  assert.match(visible, /Certificate not required, proof of work required/);
  assert.match(html, /<button type="button" disabled aria-disabled="true">Accept quote/);
  // Wiring uses existing server APIs only; success only after server reply.
  for (const path of ["/api/serviceability", "/api/enquiries", "/api/city-waitlist"])
    assert.ok(js.includes(path), `missing ${path}`);
  assert.match(js, /consent: true/);
  assert.doesNotMatch(js, /FEATURE_|razorpay|manual-upi|quotes\/accept/i);
});

test("PR19 artist/salon + PR20 admin/support: workspaces preserved, flags OFF copy", () => {
  for (const view of ["pool", "auth", "vendor", "find", "how", "salon", "artist", "admin"])
    assert.ok(html.includes(`data-view="${view}"`), `missing view ${view}`);
  for (const id of ["salonDash", "artistDash", "adminDash", "adminVerify", "adminPools",
    "adminPayments", "adminMonitoring", "adminAudit", "policies"])
    assert.ok(html.includes(`id="${id}"`), `missing ${id}`);
  for (const sel of [".workspace", ".ws-sidebar", ".ws-next-action", ".dash-card",
    "#view-admin .ws-sidebar", ".admin-ops-panel", ".artist-today-panel"])
    assert.ok(css.includes(sel), `missing selector ${sel}`);
  assert.match(visible, /Real booking OFF until launch checks pass/);
  assert.match(visible, /Supervised Hyderabad pilot/);
  // No duplicate top+left dashboard nav added by this PR.
  assert.equal((html.match(/class="topnav"/g) || []).length, 1);
  assert.equal((html.match(/class="bottomnav"/g) || []).length, 1);
  assert.doesNotMatch(visible, /top-rated|highly rated|rated excellent/i);
});

test("PR18-20 production copy: PR17 honesty guards on visible text", () => {
  // Chunk-level: an amount is allowed only in a chunk labelled demo/sample/
  // illustrative, or the exact budget-filter thresholds beside Sort results.
  // Every other offence (ratings, testimonials, guarantees, scarcity,
  // alternate-format amounts) fails anywhere in production visible copy.
  const amountOnly = (o) => o.every((x) => x.includes("₹") || x.includes("INR") ||
    x.includes("rupees") || x.includes("price"));
  for (const chunk of visible.split(/(?<=[.!?])\s+|✦|◆/)) {
    const offences = honestyOffences(chunk);
    if (!offences.length) continue;
    const labelled = /\b(demo|sample|illustrative|illustration)\b/i.test(chunk);
    const budgetFilter = /Sort results/.test(chunk) &&
      ["₹10,000", "₹15,000", "₹25,000", "₹40,000"].every((a) => chunk.includes(a));
    assert.ok(amountOnly(offences) && (labelled || budgetFilter),
      `dishonest production copy: ${chunk.slice(0, 160)} :: ${offences}`);
  }
  assert.ok(foundingComplete(visible), "complete founding terms missing in production copy");
  // Detector regressions: alternate formats + qualitative praise must be caught.
  for (const bad of ["INR 500", "500 rupees", "500/-", "₹500", "Rs. 500", "$20",
    "4.8 out of 5", "4.8/5", "5 stars", "rated 4.8", "120 reviews", "Testimonial",
    "Highly rated artist", "Top-rated artist", "Rated excellent", "Excellent reviews",
    "Five-star artist", "Loved by Hyderabad brides", "Happy customers",
    "I loved my makeup", "Priya: I loved the makeup and would book again",
    "Guaranteed income", "Only 2 seats left", "Hurry"])
    assert.ok(honestyOffences(bad).length, `honesty missed: ${bad}`);
  assert.deepEqual(honestyOffences(
    "Pool 6/6, 10% commission, first 10 artists, 0% first 3 completed bookings or 90 days"), []);
  assert.deepEqual(honestyOffences(
    "Party makeup includes skin preparation, base application, eye makeup and finishing."), []);
  assert.deepEqual(honestyOffences(
    "No fake reviews or countdowns. Admin reviews evidence. Verified artist. " +
    "Certificate not required, proof of work required."), []);
  const full = "first 10 verified Hyderabad Party Makeup artists only, 0% commission on the " +
    "first 3 completed bookings or 90 days, whichever comes first, then standard 10%. " +
    "No salon/team founding slots";
  assert.ok(foundingComplete(full));
  assert.ok(!foundingComplete(full.replace(" or 90 days", "")));
});
