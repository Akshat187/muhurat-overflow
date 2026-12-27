import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const js = readFileSync(new URL("../public/redesign.js", import.meta.url), "utf8");

test("pooling stage timers are tracked and cancelled on Reset and re-Start", () => {
  assert.match(js, /let stageTimers = \[\]/);
  assert.match(js, /function cancelStageTimers\(\) \{ stageTimers\.forEach\(clearTimeout\); stageTimers = \[\]; \}/);
  assert.match(js, /stageTimers\.push\(setTimeout/);
  // Start again cancels previous sequence before scheduling new one
  assert.match(js, /start\.onclick = function \(\) \{\s+cancelStageTimers\(\);/);
  // Reset cancels all pending stage timers
  assert.match(js, /reset\.onclick = function \(\) \{ cancelStageTimers\(\); setStage\("collecting"\);/);
});

test("cancelled stage callbacks cannot update UI after Reset (simulation)", async () => {
  let stage = "collecting";
  let timers = [];
  const cancel = () => { timers.forEach(clearTimeout); timers = []; };
  const startSeq = () => {
    cancel();
    ["ready", "match", "confirmed"].forEach((s, i) =>
      timers.push(setTimeout(() => { stage = s; }, 20 + i * 20)));
  };
  startSeq();
  await new Promise(r => setTimeout(r, 30)); // ready fired
  assert.equal(stage, "ready");
  cancel(); stage = "collecting"; // Reset
  await new Promise(r => setTimeout(r, 80));
  assert.equal(stage, "collecting", "old stage must not reappear after Reset");
  // Start twice: first sequence must not interfere
  startSeq(); startSeq();
  await new Promise(r => setTimeout(r, 100));
  assert.equal(stage, "confirmed");
});
