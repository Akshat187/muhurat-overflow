import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/redesign.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/redesign.js", import.meta.url), "utf8");
test("landing matches reference: Pool Plan Prosper, 3-6-1, two Join CTAs, 3 steps", () => {
  assert.match(html, /Pool\. Plan\. Prosper\./);
  assert.match(html, /hero-model[\s\S]*3 Salons[\s\S]*6 Bookings[\s\S]*1 Artist/);
  assert.match(html, /Join as a Salon/); assert.match(html, /Join as an Artist/);
  assert.match(html, /1\. Nearby Salons/); assert.match(html, /2\. Reach 6 Bookings/); assert.match(html, /3\. One Artist/);
  assert.match(js, /hero-below/); // status/demo moved below hero, not removed
});
test("finder sidebar + cards + mobile drawer, policy collapsible", () => {
  assert.match(js, /find-layout/); assert.match(js, /find-filters/); assert.match(js, /find-filter-toggle/);
  assert.match(js, /Available Salons/); assert.match(js, /find-policy/);
  assert.match(css, /\.find-layout\{display:grid;grid-template-columns:300px/);
  assert.match(css, /grid-template-areas:"photo head"/);
});
test("dashboards: ivory next action, burgundy sidebar, date chip, bottom icons", () => {
  assert.match(css, /\.ws-next-action\{background:#fffaf1/);
  assert.match(css, /\.ws-sidebar\{background:linear-gradient\(180deg,#5c1d30/);
  assert.match(js, /ws-date-chip/); assert.match(js, /bottom-icon/);
  assert.doesNotMatch(html, /25 Dec 2026/);
});
