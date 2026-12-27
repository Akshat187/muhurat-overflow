import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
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

test("Asia/Kolkata near-midnight date does not shift back a day (explicit TZ, CI-safe)", () => {
  // Run in a child process with TZ forced, so GitHub Actions (UTC default)
  // actually exercises the India near-midnight case.
  const script = `
    function localDateString(d){return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");}
    function futureDateFrom(base,days){const d=new Date(base);d.setDate(d.getDate()+days);return localDateString(d);}
    const instant=new Date("2026-12-26T19:00:00.000Z"); // 2026-12-27 00:30 IST
    console.log(JSON.stringify({tz:Intl.DateTimeFormat().resolvedOptions().timeZone,local:localDateString(instant),plus14:futureDateFrom(instant,14),utc:instant.toISOString().slice(0,10)}));
  `;
  const out = JSON.parse(execFileSync(process.execPath, ["-e", script], {
    encoding: "utf8", env: { ...process.env, TZ: "Asia/Kolkata" },
  }));
  assert.ok(["Asia/Kolkata", "Asia/Calcutta"].includes(out.tz), out.tz);
  assert.equal(out.local, "2026-12-27");
  assert.equal(out.plus14, "2027-01-10");
  assert.equal(out.utc, "2026-12-26");
});
