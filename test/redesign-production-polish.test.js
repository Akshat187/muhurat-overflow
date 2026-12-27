import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../public/redesign.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/redesign.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

function luminance(hex) {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("production polish: states, hierarchy, mobile, focus present", () => {
  for (const cls of ["state-success", "state-error", "state-empty", "offline-banner", "next-kicker", "next-cta", "skip-link"])
    assert.ok(css.includes("." + cls), cls);
  assert.match(css, /:focus-visible\{outline:3px/);
  assert.match(css, /@media\(max-width:760px\)[\s\S]*\.demo-controls\{display:grid/);
  assert.match(css, /\.demo-stages li\.done/);
  assert.match(js, /Skip to main content/);
  assert.match(js, /aria-current", "step"/);
  assert.match(js, /e\.key !== "Escape"/);
  assert.match(js, /findEmpty/);
  assert.match(js, /Do this first/);
});

test("small accent text and status text meet 4.5:1 on ivory/white", () => {
  assert.ok(contrast("#77571d", "#FAF7F2") >= 4.5, "accent text on ivory");
  assert.ok(contrast("#554b57", "#ffffff") >= 4.5, "muted on white");
  assert.ok(contrast("#245c2c", "#eaf5ec") >= 4.5, "success");
  assert.ok(contrast("#8c2b1f", "#fdeeea") >= 4.5, "error");
  assert.ok(contrast("#ffffff", "#6B2338") >= 4.5, "white on burgundy");
});

test("date consistency source remains single Kolkata demo date", () => {
  assert.match(js, /kolkataDemoDate/);
  assert.match(js, /dateInput.*findDate|\"dateInput\", \"findDate\"/);
  assert.doesNotMatch(html, /25 Dec 2026/);
});
