import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
const html=fs.readFileSync("public/index.html","utf8"), i18n=fs.readFileSync("public/i18n.js","utf8"), css=fs.readFileSync("public/style.css","utf8");
test("hero badges populated, no empty pills, skeleton removed after load",()=>{
  assert.match(html,/hero-badges/); assert.match(i18n,/Hyderabad Pilot/); assert.match(i18n,/3-Salon Pool/);
  assert.match(css,/body:not\(\.is-loading\) \.app-skeleton\{display:none!important\}/);
  assert.match(html,/assets\/bride-hero\.webp/);
});
test("feature cards opaque with dark text",()=>{
  assert.match(css,/\.feature-card\{background:#fffaf0!important;backdrop-filter:none!important/);
  assert.match(css,/\.feature-card p\{color:#4a3a34/);
});
test("mobile demo buttons nowrap salon full then artist admin, clearance",()=>{
  assert.match(css,/\.demo-entry button\{white-space:nowrap\}/);
  assert.match(css,/button\[data-demo-role="salon"\]\{grid-column:1\/-1\}/);
  assert.match(css,/\.hero \.demo-entry\{margin:14px 0 40px/);
});
test("mobile hero scrim and crop",()=>{
  assert.match(css,/\.hero::before\{content:"";position:absolute;inset:0;z-index:1;background:linear-gradient\(180deg,rgba\(42,6,18,\.88\)/);
  assert.match(css,/object-position:72% 16%/);
});
