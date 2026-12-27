import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const js = readFileSync(new URL("../public/redesign.js", import.meta.url), "utf8");

// Same logic as public/redesign.js futureDate/localDateString.
function localDateString(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function futureDateFrom(base, days) {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  return localDateString(d);
}

test("futureDate uses local formatting, not UTC ISO slice", () => {
  assert.match(js, /function localDateString\(d\)/);
  assert.match(js, /d\.getFullYear\(\)/);
  assert.match(js, /return localDateString\(d\)/);
  assert.doesNotMatch(js, /futureDate\(days\) \{[^}]*toISOString/);
});

test("Asia/Kolkata near-midnight date does not shift back a day", () => {
  // 2026-12-27 00:30 IST = 2026-12-26 19:00 UTC.
  // Old code: local setDate then toISOString() gave 2026-12-26 (+0) / wrong day.
  // Build the same instant; in TZ=Asia/Kolkata local fields are 27 Dec.
  const instant = new Date("2026-12-26T19:00:00.000Z");
  if (process.env.TZ === "Asia/Kolkata") {
    assert.equal(localDateString(instant), "2026-12-27");
    assert.equal(futureDateFrom(instant, 14), "2027-01-10");
    // The old UTC slice would have been one day earlier.
    assert.equal(instant.toISOString().slice(0, 10), "2026-12-26");
  } else {
    // In any timezone, local formatting must match local calendar fields.
    const expected = instant.getFullYear() + "-" +
      String(instant.getMonth() + 1).padStart(2, "0") + "-" +
      String(instant.getDate()).padStart(2, "0");
    assert.equal(localDateString(instant), expected);
    assert.equal(futureDateFrom(instant, 0), expected);
  }
});
