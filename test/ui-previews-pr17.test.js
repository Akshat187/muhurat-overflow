import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const previewPath = join(root, "docs/ui-previews-pr17/index.html");
const html = readFileSync(previewPath, "utf8");

const SCREENS = ["home", "how", "find", "profile", "quote", "pool",
  "auth", "artist", "salon", "admin", "waitlist", "policies"];

test("PR17 previews: all 12 screens present, preview-only location", () => {
  for (const s of SCREENS)
    assert.ok(html.includes(`id="screen-${s}"`), `missing screen ${s}`);
  // Preview must never ship in the production bundle.
  assert.equal(existsSync(join(root, "public/ui-previews-pr17")), false);
  assert.match(html, /PREVIEW ONLY/);
});

test("PR17 previews: locked classical palette, no blue", () => {
  for (const hex of ["#5B0F1D", "#FFF8EE", "#C99A3C"])
    assert.ok(html.toUpperCase().includes(hex), `missing ${hex}`);
  assert.doesNotMatch(html, /#0{2}[0-9a-f]{2}(ff|f{2})\b/i);
});

test("PR17 previews: honest terms, no invented price/rating/review", () => {
  assert.match(html, /10% commission|commission is <b>10%/);
  assert.match(html, /0% (on )?first 3 completed bookings/);
  assert.match(html, /Certificate not required, proof of work required/);
  assert.match(html, /Mehndi — coming later|Mehndi \(waitlist only\)/);
  assert.doesNotMatch(html, /₹\s?\d/); // amounts are ₹— placeholders only
  assert.doesNotMatch(html, /★|4\.\d\s*\/\s*5|testimonial/i);
});
