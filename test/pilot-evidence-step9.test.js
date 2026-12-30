import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runPilotHarness } from "../scripts/pilot-e2e-harness.mjs";

test("step9: local harness passes but is explicitly not real pilot evidence", async () => {
  const report = await runPilotHarness();
  assert.equal(report.allPassed, true);
  assert.ok(report.checks.length >= 7);
  assert.equal(report.evidenceStatus, "PENDING_REAL_SUPERVISED_PILOT");
  assert.equal(report.realPilotEvidence, null);
  assert.ok(report.limits.some((x) => /No real salon/.test(x)));
});

test("step9: checklist template marks evidence pending, no fabricated actuals", () => {
  const doc = readFileSync(new URL("../docs/pilot-evidence-checklist.md", import.meta.url), "utf8");
  assert.match(doc, /PENDING real supervised pilot/);
  assert.match(doc, /proof of work required, certificate not required/);
  assert.match(doc, /Mehndi pooling OFF/);
  assert.match(doc, /_pending_/);
  assert.doesNotMatch(doc, /evidenceStatus: (COMPLETE|DONE|VERIFIED)/);
});
