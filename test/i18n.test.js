import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { STRINGS } from "../public/i18n.js";

test("English and Hindi UI have exactly the same keys", () => {
  assert.deepEqual(Object.keys(STRINGS.hi).sort(), Object.keys(STRINGS.en).sort());
  for (const lang of ["en", "hi"])
    for (const [k, v] of Object.entries(STRINGS[lang]))
      assert.ok(typeof v === "function" || (typeof v === "string" && v.length > 0) || (v && typeof v === "object" && Object.keys(v).length > 0), `${lang}.${k} empty`);
});

test("every data-i18n key in index.html exists in both languages, toggle present", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const keys = [...html.matchAll(/data-i18n="(\w+)"/g)].map((m) => m[1]);
  assert.ok(keys.length >= 15);
  for (const k of keys) { assert.ok(k in STRINGS.en, `en missing ${k}`); assert.ok(k in STRINGS.hi, `hi missing ${k}`); }
  assert.match(html, /data-lang="en"/); assert.match(html, /data-lang="hi"/);
});

test("status maps have same keys in both languages, human labels not snake_case", () => {
  for (const m of ["poolStatusMap", "assignStatus"]) {
    assert.deepEqual(Object.keys(STRINGS.hi[m]).sort(), Object.keys(STRINGS.en[m]).sort());
    for (const v of Object.values(STRINGS.en[m])) assert.ok(!v.includes("_"), v);
  }
});
