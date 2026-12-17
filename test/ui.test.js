import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read = (f) => readFile(new URL("../public/" + f, import.meta.url), "utf8");
test("review fixes: textarea chat, progressbar, join vendor, sticky summary", async () => {
  const html = await read("index.html");
  assert.match(html, /<textarea id="chat" rows="2"/);
  assert.match(html, /role="progressbar"/);
  assert.match(html, /id="joinForm"/);
  assert.match(html, /id="vendorList"/);
  assert.match(html, /id="stickySummary"/);
  assert.match(html, /aria-live="polite"/);
  assert.ok(!html.includes("Judge Reset"), "admin role replaces Judge Reset chip");
});
test("review fixes: CSS guards, 44px targets, mobile table cards, desktop two-column", async () => {
  const css = await read("style.css");
  assert.match(css, /box-sizing:border-box/);
  assert.match(css, /min-height:44px/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /attr\(data-label\)/);
  assert.match(css, /@media\(min-width:1024px\)/);
  assert.match(css, /grid-template-areas:"pool assign"/);
  assert.match(css, /font:inherit/);
});
test("app escapes user text, human status, totals row, vendorId booking", async () => {
  const js = await read("app.js");
  assert.match(js, /const esc =/);
  assert.match(js, /assignStatus\[a\.status\]/);
  assert.match(js, /<tfoot>/);
  assert.match(js, /vendorId: f\.get\("vendorId"\)/);
  assert.match(js, /Intl\.NumberFormat\("en-IN"/);
});
