import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const html = read("public/index.html");
const css = read("public/production-ui.css");
const js = read("public/production-ui.js");
const visible = html.replace(/<script[\s\S]*?<\/script>/gi, " ")
  .replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

test("PR18-20 production UI: approved palette, no blue, accessible targets", () => {
  for (const hex of ["#5B0F1D", "#FFF8EE", "#C99A3C"])
    assert.ok(css.toUpperCase().includes(hex), `missing ${hex}`);
  assert.doesNotMatch(css, /#(?:00[0-9a-f]{2}ff|2563eb|0066cc)\b|\b(?:blue|navy|teal|cyan|indigo)\b/i);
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
