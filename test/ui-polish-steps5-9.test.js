import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("UI polish: classical palette, overflow/focus/image guards, no duplicate dashboard nav in markup", () => {
  const css = readFileSync(new URL("../public/redesign.css", import.meta.url), "utf8");
  assert.match(css, /#5B0F1D/); assert.match(css, /#FFF8EE/); assert.match(css, /#C99A3C/);
  assert.match(css, /overflow-x:hidden/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /object-fit:cover/);
  assert.match(css, /\.next-step-banner/);
  // No clipping under fixed bottom nav + sticky pool bar on mobile/tablet
  assert.match(css, /body\{padding-bottom:calc\(124px \+ env\(safe-area-inset-bottom,0px\)\)\}/);
  assert.doesNotMatch(css, /body\{padding-bottom:env\(safe-area-inset-bottom\)\}/);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /Pool\. Plan\. Prosper\.|heroTitle/);
  // One salon workspace section only (no duplicate top+left dashboard copies in markup).
  assert.equal((html.match(/id="salonDash"/g) || []).length, 1);
  assert.equal((html.match(/id="salonNextStep"/g) || []).length, 1);
});
