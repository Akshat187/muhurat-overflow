import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const js = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../public/style.css", import.meta.url), "utf8");

test("route timing is a designed panel, not a raw field wall", () => {
  assert.match(html, /class="route-panel"/);
  assert.match(html, /Route timing check/);
  assert.match(html, /route-equation/);
  assert.match(html, /id="routePreview"/);
  assert.match(html, /<details class="route-location">/);
  assert.match(css, /\.route-panel\{/);
  assert.match(css, /@media\(max-width:640px\)\{\.route-panel/);
});

test("route preview updates live and errors do not duplicate as toast", () => {
  assert.match(js, /function updateRoutePreview\(\)/);
  assert.match(js, /earliest next salon start/);
  assert.match(js, /elements\.slot\.addEventListener/);
  assert.match(js, /if \(!isError\) toast\(m\)/);
  assert.match(js, /msg-error/);
});
