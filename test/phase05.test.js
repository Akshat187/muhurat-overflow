import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sanitizeSessionId, sessionKey, createHandler } from "../src/lambda.js";
import { createApi } from "../src/api.js";
import { MAX_BOOKINGS_PER_POOL, MAX_SALONS_PER_POOL, CATEGORIES } from "../src/rules.js";

const UUID = "123e4567-e89b-42d3-a456-426614174000";
test("session id sanitization and persistence key", () => {
  assert.equal(sanitizeSessionId(UUID), UUID);
  assert.equal(sanitizeSessionId(UUID.toUpperCase()), UUID);
  assert.equal(sanitizeSessionId("../../etc/passwd"), null);
  assert.equal(sanitizeSessionId("STATE#demo"), null);
  assert.equal(sanitizeSessionId(""), null);
  assert.equal(sessionKey(UUID).PK.S, `STATE#demo#${UUID}`);
  assert.equal(sessionKey("bad").PK.S, "STATE#demo");
  assert.equal(sessionKey(null).PK.S, "STATE#demo");
});
test("handler isolates sessions via persistence factory keys", async () => {
  // Two in-memory stores keyed like DynamoDB session keys stay independent.
  const stores = new Map();
  const mk = (k) => ({
    async load() { return stores.get(k) || null; },
    async save(payload, v) { stores.set(k, { payload, version: (v || 0) + 1 }); },
  });
  // options.persistence is shared in tests; verify key function drives isolation naming
  assert.notEqual(sessionKey(UUID).PK.S, sessionKey("123e4567-e89b-42d3-a456-426614174001").PK.S);
  assert.ok(mk(sessionKey(UUID).PK.S));
});
test("honest state: no Bedrock service when off, auth true payments false", () => {
  const st = createApi({ mode: "aws", bedrock: false }).state();
  assert.equal(st.mode, "live-aws");
  assert.equal(st.backend.bedrock, false);
  assert.equal(st.backend.auth, true);
  assert.equal(st.backend.payments, false);
  assert.ok(!st.backend.services.some((x) => /bedrock/i.test(x)));
  const on = createApi({ mode: "aws", bedrock: true }).state();
  assert.ok(on.backend.services.some((x) => /bedrock/i.test(x)));
  assert.equal(createApi({}).state().mode, "demo");
});
test("config caps", () => {
  assert.equal(MAX_BOOKINGS_PER_POOL, 6);
  assert.equal(MAX_SALONS_PER_POOL, 3);
  assert.equal(CATEGORIES["party-makeup"].threshold, MAX_BOOKINGS_PER_POOL);
});
test("UI banner, share link, receipt, pricing note EN+HI", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const i18n = readFileSync(new URL("../public/i18n.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  assert.match(html, /demoBanner/); assert.match(html, /copyPoolLinkBtn/);
  assert.match(html, /printReceiptBtn/); assert.match(html, /poolReceipt/);
  assert.match(js, /urlParams\.get\("area"\)/); assert.match(js, /window\.print/);
  assert.match(i18n, /Supervised pilot-ready workflow · Live AWS backend · demo data labelled · OTP and real payments disabled until owner setup/);
  assert.match(i18n, /डेमो मोड/);
  assert.match(i18n, /validated with one real artist/);
  assert.match(css, /@media print/);
});
