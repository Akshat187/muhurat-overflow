import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STRINGS } from "../public/i18n.js";
import { publicPool, demoDate } from "../src/rules.js";
import { createDemoApi } from "../public/demo-engine.js";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const app = read("public/app.js"), html = read("public/index.html"), readme = read("README.md");

test("step4: no pilot-ready / static OTP-payment-disabled / live-pool overclaims", () => {
  for (const [name, s] of [["app", app], ["html", html], ["readme", readme],
    ["en", JSON.stringify(STRINGS.en)], ["hi", JSON.stringify(STRINGS.hi)]]) {
    assert.doesNotMatch(s, /pilot-ready/i, name);
    assert.doesNotMatch(s, /OTP and real payments disabled/i, name);
    assert.doesNotMatch(s, /Live pool|Party makeup live|pool is live now/i, name);
  }
});

test("step4: banner is state-specific and does not assume provider availability", () => {
  for (const lang of ["en", "hi"]) {
    for (const k of ["bannerOffline", "bannerChecking", "bannerDemoLive", "bannerRealLive",
      "bannerOfflineShort", "bannerCheckingShort", "bannerDemoLiveShort", "bannerRealLiveShort",
      "poolSourceDemo", "poolSourceReal", "poolDemoLabel"])
      assert.equal(typeof STRINGS[lang][k], "string", `${lang}.${k}`);
    assert.match(STRINGS[lang].demoBanner, /provider status/);
  }
  assert.match(app, /currentUser \? "bannerRealLive" : demoRole \? "bannerDemoLive"/);
  assert.match(STRINGS.en.bannerDemoLive, /sample data only.*not a real/);
  assert.match(STRINGS.en.bannerOffline, /nothing is saved to real accounts/);
});

test("step4: publicPool exposes explicit demo flag (demo true, real false, empty false)", () => {
  const base = { id: "p1", date: demoDate(), area: "Sector 12", category: "party-makeup",
    status: "open", commitments: [], ledger: [], notices: [], assignment: null, triggerCount: 0 };
  const demo = publicPool({ ...base, bookings: [{ vendor: "Salon A (demo)", vendorId: "demo-salon-a", demo: true, slot: "10:00", count: 2 }] });
  assert.equal(demo.demo, true);
  const real = publicPool({ ...base, bookings: [{ vendor: "Real Salon", vendorId: "v1", demo: false, slot: "10:00", count: 2 }] });
  assert.equal(real.demo, false);
  const empty = publicPool({ ...base, bookings: [] });
  assert.equal(empty.demo, false);
  const mixed = publicPool({ ...base, bookings: [
    { vendor: "Salon A (demo)", vendorId: "demo-salon-a", demo: true, slot: "10:00", count: 2 },
    { vendor: "Real Salon", vendorId: "v1", demo: false, slot: "13:00", count: 2 }] });
  assert.equal(mixed.demo, false);
});

test("step4: offline demo engine pool is labelled demo with honest backend wording", () => {
  const api = createDemoApi();
  const r = api.handle("GET", "/api/state", {});
  assert.equal(r.body.pools[0].demo, true);
  assert.match(r.body.backend.services.join(" "), /sample data only/);
  assert.doesNotMatch(r.body.backend.services.join(" "), /live/i);
});

test("step4: pool title/source/auth labels use the demo flag", () => {
  assert.match(app, /pool\?\.demo \? ` · \$\{t\(\)\.poolDemoLabel\}`/);
  assert.match(app, /lp\.demo \? ` · \$\{t\(\)\.poolDemoLabel\}`/);
  assert.match(app, /poolSourceDemo/);
});
