import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STRINGS } from "../public/i18n.js";

const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");

// WCAG relative-luminance contrast ratio.
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

test("map fallback: schematic hidden until iframe error/timeout, real iframe kept", () => {
  assert.match(app, /data-map-schematic hidden/);
  assert.match(app, /setTimeout\(fail, 6000\)/);
  assert.match(app, /routeSchematicHtml/);
  assert.match(app, /google-map-open-btn/);
  assert.match(css, /\.google-map-frame\.failed iframe[^{]*\{display:none\}/);
  // Load success hides schematic again.
  assert.match(app, /sc\.hidden = true/);
});

test("pool status: full sentence only in section banner, cards use short form", () => {
  assert.equal(STRINGS.en.classicalCollectingShort(4, 6), "Collecting 4/6 · Not due");
  assert.ok(STRINGS.hi.classicalCollectingShort(4, 6).includes("4/6"));
  const fullUses = app.match(/classicalCollecting\(stage\.counter/g) || [];
  assert.equal(fullUses.length, 2); // route + artist banners; ledger uses pay-state line
  assert.match(app, /classicalCollectingShort\(stage\.counter, stage\.threshold\)/);
});

test("money scope labels: per-salon projected vs pool expected with dynamic count", () => {
  assert.equal(STRINGS.en.classicalPerSalonProjected, "Per salon (projected)");
  assert.equal(STRINGS.en.classicalPoolExpected(2), "Pool expected (2 salons)");
  assert.equal(STRINGS.en.classicalPoolExpected(1), "Pool expected (1 salon)");
  assert.match(app, /classicalPoolExpected\(ledger\.rows\.length\)/);
  assert.match(app, /classicalPerSalonProjected/);
});

test("helper text colours meet WCAG AA (>=4.5) on ivory/cream", () => {
  for (const fg of ["#5F4A3F", "#5A463C"]) {
    for (const bg of ["#FBF6EC", "#FFFDF8", "#F7EAD2"]) {
      assert.ok(ratio(fg, bg) >= 4.5, `${fg} on ${bg} = ${ratio(fg, bg).toFixed(2)}`);
    }
  }
  assert.doesNotMatch(css, /#8A7A72|#9A8A80/);
});

test("mobile auth submit is sticky with safe-area padding", () => {
  assert.match(css, /\.auth-submit\{position:sticky;bottom:calc\(12px \+ env\(safe-area-inset-bottom\)\);z-index:5\}/);
  assert.match(css, /\.auth-panel-inner\{padding-bottom:calc\(28px \+ env\(safe-area-inset-bottom\)\)\}/);
});

test("demo controls hidden for real users; footer judge link logged-out only", () => {
  assert.match(css, /body:not\(\[data-auth-state="demo"\]\) #judgeDemoPath/);
  assert.match(css, /body\[data-auth-state="real"\] \.footer-demo/);
  assert.match(app, /dataset\.authState = currentUser \? "real" : demoRole \? "demo" : "logged-out"/);
});

test("payment one clear state + next action; artist timeline hero; auth hierarchy", () => {
  assert.match(app, /pay-next/);
  assert.match(app, /classical-travel-hero/);
  assert.match(css, /#authTab-demo\{border-left:1px dashed/);
  assert.match(css, /\.classical\{font-size:16px/);
});
