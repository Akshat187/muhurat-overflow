import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/redesign.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/redesign.js", import.meta.url), "utf8");

test("redesign overlay integrated, no feature removed", () => {
  for (const s of ["redesign.css","redesign.js","bride-arch.webp","Join as a Salon","Join as an Artist",
    "Start Demo","Reset Demo","register-progress","findName",
    // preserved features
    "findMap","waitlistForm","policies","data-lang=\"hi\"","otpRequestBtn","adminWaitlist",
    "shareBtn","printReceiptBtn","customerConsent","sentinel.js"])
    assert.ok(html.includes(s), s);
  for (const f of ["bride-arch.webp","artist-makeup.webp","route-map-real.png","find-map-real.png"])
    assert.ok(existsSync(new URL("../public/assets/" + f, import.meta.url)), f);
  assert.ok(html.includes("assets/artist-makeup.webp"));
  assert.ok(js.includes("assets/route-map-real.png"));
  assert.ok(js.includes("assets/find-map-real.png"));
});

test("no invented revenue/analytics/route-fit, Mehndi waitlist only", () => {
  for (const s of ["₹43,700","92%","Revenue Overview","service popularity"])
    assert.ok(!html.includes(s) && !css.includes(s) && !js.includes(s), s);
  assert.match(html, /Mehndi \(Coming next\)/);
  assert.match(html, /not confirmed until artist accepts/);
  assert.match(js, /Show password/);
  assert.match(js, /Resend OTP in/);
});

test("complete redesign: role/route/workspaces/wizard, features kept", () => {
  for (const s of ["role-split","artist-profile-preview","route-planning","landingRouteMap",
    "findSort","findDistance","findClearBtn","data-workspace=\"salon\"","data-workspace=\"artist\"",
    "data-workspace=\"admin\"","redesign-complete"])
    assert.ok(html.includes(s), s);
  for (const s of ["ws-sidebar","ws-next-action","wiz-step","registerReview","Your next action",
    "Admin workspace","Artist workspace","Salon workspace"])
    assert.ok(js.includes(s) || css.includes(s), s);
  assert.ok(!html.includes("92%") && !js.includes("92%"));
});

test("final correction P0/P1 labels and role guard", () => {
  for (const s of ["demoStages","demoRejectBtn","poolSourceLabel","SMS OTP is disabled","manual UPI with admin UTR"])
    assert.ok(html.includes(s), s);
  for (const s of ["syncRole","demoRejectBtn","admin-ops-panel","verify-states","view-profile","kolkataDemoDate"])
    assert.ok(js.includes(s), s);
});
