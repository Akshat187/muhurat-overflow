import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { demoDate } from "../public/demo-engine.js";
const js = readFileSync(new URL("../public/redesign.js", import.meta.url), "utf8");

test("one date source: redesign uses Asia/Kolkata demo date, not local futureDate", () => {
  assert.match(js, /function kolkataDemoDate/);
  assert.match(js, /timeZone: "Asia\/Kolkata"/);
  assert.match(js, /document\.body\.dataset\.demoDate = DEMO_DATE_UI/);
  assert.doesNotMatch(js, /function futureDate/);
  // both date fields synced to same chosen date
  assert.match(js, /other\.value = el\.value/);
});

test("Asia/Kolkata near-midnight: demo date is 2027-01-10 in any machine TZ (explicit TZ, CI-safe)", () => {
  const instant = new Date("2026-12-26T19:00:00.000Z"); // 2026-12-27 00:30 IST
  assert.equal(demoDate(instant), "2027-01-10");
  for (const tz of ["Asia/Kolkata", "UTC", "America/New_York"]) {
    const out = execFileSync(process.execPath, ["--input-type=module", "-e",
      `import {demoDate} from "./public/demo-engine.js";console.log(demoDate(new Date("2026-12-26T19:00:00.000Z")))`,
    ], { encoding: "utf8", env: { ...process.env, TZ: tz } }).trim();
    assert.equal(out, "2027-01-10", tz);
  }
});
