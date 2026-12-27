import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { demoDate as backendDemoDate } from "../src/rules.js";
import { demoDate as browserDemoDate, createDemoApi } from "../public/demo-engine.js";

// 2026-12-27 00:30 IST == 2026-12-26T19:00:00Z (UTC date still 26 Dec).
const NEAR_MIDNIGHT_IST = new Date("2026-12-26T19:00:00.000Z");

test("demo date is Asia/Kolkata calendar +14, backend and browser agree", () => {
  assert.equal(NEAR_MIDNIGHT_IST.toISOString().slice(0, 10), "2026-12-26");
  assert.equal(backendDemoDate(NEAR_MIDNIGHT_IST), "2027-01-10");
  assert.equal(browserDemoDate(NEAR_MIDNIGHT_IST), "2027-01-10");
  assert.equal(backendDemoDate(), browserDemoDate());
});

test("demo date holds under explicit TZ=Asia/Kolkata and TZ=UTC (CI-safe)", () => {
  const script = `
    const { demoDate: b } = await import(${JSON.stringify(new URL("../src/rules.js", import.meta.url).href)});
    const { demoDate: f } = await import(${JSON.stringify(new URL("../public/demo-engine.js", import.meta.url).href)});
    const instant = new Date("2026-12-26T19:00:00.000Z");
    console.log(JSON.stringify({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone, backend: b(instant), browser: f(instant) }));
  `;
  for (const tz of ["Asia/Kolkata", "UTC"]) {
    const out = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8", env: { ...process.env, TZ: tz },
    }));
    assert.equal(out.backend, "2027-01-10", tz);
    assert.equal(out.browser, "2027-01-10", tz);
  }
});

test("demo BAD_DATE message uses dynamic pool date, not stale 25 Dec 2026", () => {
  const src = readFileSync(new URL("../public/demo-engine.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /Demo pool is for 25 Dec 2026/);
  const demo = createDemoApi();
  const date = demo.state().demoDate;
  // Seeded demo pool is open with bookings, so a different date must error.
  const bad = demo.handle("POST", "/api/bookings", { vendorId: "demo-salon-a", date: "2027-02-01", area: "Sector 12", slot: "10:00", count: 1, pricePer: 5000 });
  assert.equal(bad.status, 422);
  assert.match(bad.body.message, new RegExp(`Demo pool is for ${date}, Sector 12`));
  assert.doesNotMatch(bad.body.message, /25 Dec 2026/);
});
