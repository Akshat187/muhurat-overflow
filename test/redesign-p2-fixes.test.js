import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const js = readFileSync(new URL("../public/redesign.js", import.meta.url), "utf8");

test("P2: Clear filters restores original salon result order", () => {
  // Original (best-match) position is stamped before any sort can reorder.
  assert.match(js, /findOriginalIndex/);
  assert.match(js, /function restoreOriginalOrder\(\)/);
  // Clear filters restores order, not just the sort dropdown value.
  const clear = js.slice(js.indexOf("clearBtn.onclick"));
  assert.match(clear.slice(0, 1200), /restoreOriginalOrder\(\)/);
  // Choosing "Best match" again also restores the original order.
  assert.match(js, /sortSel\.value === "default"\) \{ restoreOriginalOrder\(\)/);
});

test("P2: registration draft has clear control, device-only note and expiry", () => {
  assert.match(js, /Clear saved draft/);
  assert.match(js, /localStorage\.removeItem\(DRAFT_KEY\)/);
  assert.match(js, /on this device only/);
  assert.match(js, /not sent to Muhurat Overflow/);
  // 7-day expiry stored with the draft and enforced on load.
  assert.match(js, /DRAFT_TTL_MS = 7 \* 24 \* 60 \* 60 \* 1000/);
  assert.match(js, /expiresAt = savedAt \+ DRAFT_TTL_MS/);
  assert.match(js, /Date\.now\(\) > parsed\.expiresAt/);
  // Legacy drafts without expiry are cleared, not kept indefinitely.
  assert.match(js, /!parsed\.expiresAt/);
  // Password is still never saved or restored.
  assert.match(js, /k !== "password"/);
});
