import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const html = read("public/index.html"), app = read("public/app.js"),
  redesign = read("public/redesign.js"), css = read("public/redesign.css"), i18n = read("public/i18n.js");

test("P0.1 test/rejected vendors excluded from public lists and dropdown", () => {
  assert.match(app, /isTestVendorName/);
  assert.match(app, /bookable = vendors\.filter\(\(v\) => \(v\.status === "approved" \|\| v\.status === "demo"\) && !isTestVendorName\(v\)\)/);
  assert.match(app, /visibleVendors/);
  assert.match(app, />TEST</);
});
test("P0.2 expired demo not actionable; reset clears artist/stage", () => {
  assert.match(app, /EXPIRED DEMO/);
  assert.match(redesign, /clearDemoVisuals/);
  assert.match(redesign, /No artist assigned/);
});
test("P0.3 no full-page skeleton on first paint", () => {
  assert.doesNotMatch(html, /appSkeleton/);
  assert.doesNotMatch(html, /body class="is-loading/);
});
test("P0.4 one Find salons in header nav; signed-in hides join/auth", () => {
  assert.equal((html.match(/data-i18n="navFind"/g) || []).length, 1);
  assert.match(app, /join-pilot-cta/);
  assert.match(app, /You are already signed in/);
});
test("P0.5 Mehndi coming-next, clear filters resets all, no Sector 12 default", () => {
  assert.match(app, /Mehndi is coming next\. Join the waitlist/);
  assert.match(redesign, /findService.*party-makeup/s);
  assert.match(redesign, /verified.*checked = false/s);
  assert.doesNotMatch(html, /value="Sector 12"/);
});
test("P0.6 no sample prefill; proof/certificate copy", () => {
  assert.doesNotMatch(html, /placeholder="Glow Studio|placeholder="Riya/);
  assert.match(html, /Proof of work required\. Certificate not required/);
});
test("P1 images contain, centred container, clickable contact, no internal public copy", () => {
  assert.match(css, /object-fit:contain!important/);
  assert.match(css, /max-width:1280px/);
  assert.match(html, /mailto:muhuratoverflow\.hyd@gmail\.com/);
  assert.doesNotMatch(i18n, /Bedrock OFF/);
});
