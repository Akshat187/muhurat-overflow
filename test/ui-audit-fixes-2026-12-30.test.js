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
  assert.match(read("public/ui-state.js"), /Mehndi is coming next\. Join the waitlist/);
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

import { retryTransient, retryApiRequest, isRetryableApiRequest, findServiceMessage, FIND_CLEARED_MESSAGE } from "../public/ui-state.js";

test("P0.3 transient backend failure then success: checking, never offline", async () => {
  const states = ["checking"];
  let calls = 0;
  const result = await retryTransient(async () => {
    calls++;
    if (calls === 1) { const e = new Error("unreachable"); e.transientBackend = true; throw e; }
    return { ok: true };
  }, {
    sleep: async () => {},
    isTransient: (e) => Boolean(e.transientBackend),
    onRetry: () => states.push("checking"),
    onConfirmedFailure: () => states.push("offline"),
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 2);
  assert.deepEqual(states, ["checking", "checking"]);
  assert.match(app, /onRetry: \(\) => setBackendChecking\(\)/);
  assert.match(app, /retryApiRequest\(p, body/);
});

test("P0.3 persistent backend failure: offline only after retries exhausted", async () => {
  const states = ["checking"];
  let calls = 0;
  await assert.rejects(retryTransient(async () => {
    calls++;
    const e = new Error("unreachable"); e.transientBackend = true; throw e;
  }, {
    sleep: async () => {},
    isTransient: (e) => Boolean(e.transientBackend),
    onRetry: () => states.push("checking"),
    onConfirmedFailure: () => states.push("offline"),
  }), /unreachable/);
  assert.equal(calls, 3);
  assert.deepEqual(states, ["checking", "checking", "checking", "offline"]);
});

test("P0.5 Find message: Mehndi -> Party -> Mehndi -> Clear consistent, errors preserved", () => {
  let msg = { text: "", kind: "" };
  msg = findServiceMessage(msg, "mehndi");
  assert.match(msg.text, /Mehndi is coming next/);
  assert.equal(msg.kind, "coming-next");
  msg = findServiceMessage(msg, "party-makeup");
  assert.deepEqual(msg, { text: "", kind: "" });
  msg = findServiceMessage(msg, "mehndi");
  assert.match(msg.text, /Mehndi is coming next/);
  // Clear filters (redesign.js) replaces it with the cleared info message,
  // and the following Party Makeup render must not wipe that info.
  msg = { text: FIND_CLEARED_MESSAGE, kind: "info" };
  assert.deepEqual(findServiceMessage(msg, "party-makeup"), msg);
  assert.match(redesign, /Filters cleared — showing Party Makeup in Hyderabad\."; findMsg\.dataset\.kind = "info"/);
  // Genuine errors survive a service switch back to Party Makeup.
  const err = { text: "⚠ Search failed", kind: "error" };
  assert.deepEqual(findServiceMessage(err, "party-makeup"), err);
  assert.match(app, /m\.dataset\.kind = "error"/);
});

const transientError = () => { const e = new TypeError("Failed to fetch"); e.transientBackend = true; return e; };

test("PR25 retry policy: GET transient failure then success within 3 attempts", async () => {
  let calls = 0;
  const result = await retryApiRequest("/api/state", undefined, async () => {
    calls++;
    if (calls < 3) throw transientError();
    return { ok: true };
  }, { sleep: async () => {} });
  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 3);
  assert.equal(isRetryableApiRequest("/api/state", undefined), true);
  assert.equal(isRetryableApiRequest("/api/vendors/find", { area: "Hyderabad" }), true);
});

test("PR25 retry policy: GET persistent failure is offline only after 3 attempts", async () => {
  const states = ["checking"];
  let calls = 0;
  await assert.rejects(retryApiRequest("/api/state", undefined, async () => {
    calls++;
    throw transientError();
  }, {
    sleep: async () => {},
    onRetry: () => states.push("checking"),
    onConfirmedFailure: () => states.push("offline"),
  }), /Failed to fetch/);
  assert.equal(calls, 3);
  assert.deepEqual(states, ["checking", "checking", "checking", "offline"]);
});

test("PR25 retry policy: auth POST network failure is exactly 1 attempt", async () => {
  let calls = 0;
  await assert.rejects(retryApiRequest("/api/auth/login", { email: "a@example.com", password: "x" }, async () => {
    calls++;
    throw transientError();
  }, { sleep: async () => {} }), /Failed to fetch/);
  assert.equal(calls, 1);
  assert.equal(isRetryableApiRequest("/api/auth/login", { email: "a@example.com" }), false);
});

test("PR25 retry policy: admin mutation POST network failure is exactly 1 attempt", async () => {
  let calls = 0;
  await assert.rejects(retryApiRequest("/api/admin/vendors/123/approve", { note: "ok" }, async () => {
    calls++;
    throw transientError();
  }, { sleep: async () => {} }), /Failed to fetch/);
  assert.equal(calls, 1);
  assert.equal(isRetryableApiRequest("/api/admin/vendors/123/approve", { note: "ok" }), false);
  // No internal POST retry remains in app.js apiOnce.
  assert.doesNotMatch(app, /attempt < 2/);
  assert.doesNotMatch(app, /apiOnce\(p, body, opts, attempt/);
  assert.match(app, /retryApiRequest\(p, body, \(\) => apiOnce\(p, body, opts\)/);
});
