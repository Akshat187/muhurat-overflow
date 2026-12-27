import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const js = readFileSync(new URL("../public/redesign.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/redesign.css", import.meta.url), "utf8");

test("mobile nav: responsive grid topnav + scrollable subnav, no clipping", () => {
  assert.match(css, /@media\(max-width:760px\)/);
  assert.match(css, /\.topnav\{grid-column:1\/-1;order:3;display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css, /\.subnav\{flex-wrap:nowrap;overflow-x:auto/);
  assert.match(css, /\.topnav button\{min-width:0/);
});

test("next action: one clear line, readable spacing/hierarchy", () => {
  assert.match(js, /cards\[0\]/);
  assert.match(js, /slice\(0, 140\)/);
  assert.match(css, /\.ws-next-action p\{max-width:62ch;line-height:1\.65/);
  assert.match(js, /Details are in the sections below/);
});
