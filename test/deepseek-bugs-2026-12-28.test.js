import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createApi } from "../src/api.js";
import { createHandler } from "../src/lambda.js";
import { serializeStore, restoreStore } from "../src/persistence.js";
import { marshallItem } from "../src/entity-store.js";
import { STRINGS } from "../public/i18n.js";

const read = (p) => readFile(new URL("../" + p, import.meta.url), "utf8");

test("pool header date is dynamic, not hard-coded 25 Dec", async () => {
  assert.equal(typeof STRINGS.en.ticketTitle, "function");
  assert.match(STRINGS.en.ticketTitle("11 Jan 2027", "Sector 12"), /11 Jan 2027/);
  assert.match(STRINGS.hi.ticketTitle("11 Jan 2027", "Sector 12"), /11 Jan 2027/);
  const [html, app, i18n] = await Promise.all([read("public/index.html"), read("public/app.js"), read("public/i18n.js")]);
  assert.match(html, /id="poolTitle"/);
  assert.match(app, /ticketTitle\(fmtDate\(pool\.date\), pool\.area\)/);
  assert.doesNotMatch(i18n, /ticketTitle:.*25/);
});

test("waitlist leads survive snapshot backup/restore with counts", () => {
  const api = createApi();
  const admin = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "Backup Admin", email: "backup-admin@example.in",
    phone: "9810000077", area: "Banjara Hills", password: "password1234",
  });
  assert.equal(admin.status, 201);
  const joined = api.handle("POST", "/api/waitlist", {
    categoryId: "mehndi", name: "Lead One", email: "lead@example.in",
    phone: "9812345678", consent: true,
  });
  assert.equal(joined.status, 201);
  const restored = restoreStore(serializeStore(api.store));
  assert.equal(restored.waitlist.length, 1);
  assert.equal(restored.waitlist[0].email, "lead@example.in");
  const backup = api.handle("GET", "/api/admin/backup", {}, { authorization: `Bearer ${admin.body.token}` });
  assert.equal(backup.status, 200);
  assert.equal(backup.body.counts.waitlist, 1);
  assert.equal(JSON.parse(backup.body.snapshot).waitlist.length, 1);
  const redacted = api.handle("GET", "/api/admin/backup?redact=1", {}, { authorization: `Bearer ${admin.body.token}` });
  assert.doesNotMatch(redacted.body.snapshot, /lead@example\.in/);
  assert.doesNotMatch(redacted.body.snapshot, /9812345678/);
});

test("lambda backup includes Dynamo WAITLIST# rows, without persisting them into snapshot", async () => {
  const seed = createApi();
  const admin = seed.handle("POST", "/api/auth/register", {
    role: "admin", name: "Lambda Admin", email: "lambda-admin@example.in",
    phone: "9810000066", area: "Banjara Hills", password: "password1234",
  });
  assert.equal(admin.status, 201);
  const snapshot = seed.snapshot();
  let saved = null;
  const lead = { PK: "WAITLIST#mehndi", SK: "LEAD#11111111-1111-4111-8111-111111111111",
    entityType: "WAITLIST", id: "11111111-1111-4111-8111-111111111111", categoryId: "mehndi",
    name: "Dyn Lead", email: "dyn@example.in", phoneHash: "hash", phoneLast4: "5678",
    status: "NEW", createdAt: "2026-12-27T10:00:00Z" };
  class QueryCommand { constructor(params) { this.params = params; } }
  const handler = createHandler({
    env: { TABLE_NAME: "MuhuratOverflow" },
    persistenceFor: () => ({
      load: async () => ({ payload: snapshot, version: 1 }),
      save: async (payload) => { saved = payload; },
    }),
    waitlistDb: { sdk: { QueryCommand }, db: { send: async (cmd) => ({
      Items: cmd.params.ExpressionAttributeValues[":pk"].S === "WAITLIST#mehndi" ? [marshallItem(lead)] : [],
    }) } },
  });
  const res = await handler({
    requestContext: { http: { method: "GET" } }, rawPath: "/api/admin/backup",
    headers: { authorization: `Bearer ${admin.body.token}` },
  });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.counts.waitlist, 1);
  const snap = JSON.parse(body.snapshot);
  assert.equal(snap.waitlist.length, 1);
  assert.equal(snap.waitlist[0].email, "dyn@example.in");
  assert.equal(snap.waitlist[0].PK, undefined);
  if (saved) assert.equal(JSON.parse(saved).waitlist.length, 0);
});

test("registration: salon day rate optional, artist rate + proof required", async () => {
  const api = createApi();
  const salon = api.handle("POST", "/api/auth/register", {
    role: "salon", name: "Salon Owner", email: "salon-reg@example.in", phone: "9810000055",
    area: "Banjara Hills", shopName: "Glow Salon", proofLink: "https://www.instagram.com/glow",
    dayRate: null, password: "password1234",
  });
  assert.equal(salon.status, 201);
  const noProof = api.handle("POST", "/api/auth/register", {
    role: "artist", name: "Artist One", email: "artist-reg@example.in", phone: "9810000044",
    area: "Banjara Hills", shopName: "Artist One", dayRate: 6000, password: "password1234",
  });
  assert.equal(noProof.body.error, "BAD_PROOF");
  const noRate = api.handle("POST", "/api/auth/register", {
    role: "artist", name: "Artist Two", email: "artist2-reg@example.in", phone: "9810000033",
    area: "Banjara Hills", shopName: "Artist Two", proofLink: "https://www.instagram.com/two",
    password: "password1234",
  });
  assert.equal(noRate.body.error, "BAD_RATE");
  const [html, app] = await Promise.all([read("public/index.html"), read("public/app.js")]);
  const form = html.slice(html.indexOf('id="registerForm"'), html.indexOf('id="authPanel-demo"'));
  assert.match(form, /name="proofLink" type="url" required/);
  assert.doesNotMatch(form, /name="dayRate"[^>]*required/);
  assert.match(app, /rate\.required = role === "artist"/);
});

test("README has no stale test count; tap targets are at least 44px", async () => {
  const [readme, css] = await Promise.all([read("README.md"), read("public/redesign.css")]);
  assert.doesNotMatch(readme, /291\/291/);
  assert.match(readme, /backup export \(including waitlist leads\)/);
  assert.match(css, /\.langbar button[^{]*\{[^}]*min-height:44px;min-width:44px/);
});

import { FUTURE_DATE } from "./helpers/future-date.js";
import { findVendors, publicPool, isPublicVendor } from "../src/rules.js";
import { providerStatus } from "../src/production.js";

test("ChatGPT P0: future-date helper, expired pool label, public vendor filter, booking auth, provider source", async () => {
  assert.ok(FUTURE_DATE > new Date().toISOString().slice(0, 10));
  const expired = publicPool({ id: "p1", date: "2020-01-01", area: "Sector 12", category: "party-makeup",
    status: "released", bookings: [], assignment: null, triggerCount: 0 });
  assert.equal(expired.expired, true);
  assert.equal(expired.displayStatus, "expired");
  assert.match(STRINGS.en.poolStatusMap.expired, /Expired/);

  const vendors = [
    { id: "v1", shopName: "TEST DELETE Vault", area: "Sector 12", type: "salon", status: "approved", dayRate: 5000, phone: "9812345678" },
    { id: "v2", shopName: "Sample Glow", area: "Sector 12", type: "salon", status: "approved", dayRate: 5000, phone: "9812345679" },
    { id: "v3", shopName: "Real Salon", area: "Sector 12", type: "salon", status: "rejected", dayRate: 5000, phone: "9812345680" },
    { id: "v4", shopName: "Pending Salon", area: "Sector 12", type: "salon", status: "pending", dayRate: 5000, phone: "9812345681" },
    { id: "v5", shopName: "Glow Studio", area: "Sector 12", type: "salon", status: "approved", dayRate: 5000, phone: "9812345682" },
  ];
  assert.deepEqual(findVendors(vendors, {}).map((v) => v.id), ["v5"]);
  assert.equal(isPublicVendor(vendors[0], null), false);
  assert.equal(isPublicVendor(vendors[2], null), false);
  assert.equal(isPublicVendor(vendors[3], { id: "u1", role: "salon" }), false);
  assert.equal(isPublicVendor({ ...vendors[3], ownerUserId: "u1" }, { id: "u1", role: "salon" }), true);

  const awsApi = createApi({ mode: "aws", scope: "production" });
  const anonDemo = awsApi.handle("POST", "/api/bookings",
    { vendorId: "demo-salon-c", date: FUTURE_DATE, area: "Sector 12", slot: "16:00", count: 2, pricePer: 5000, category: "party-makeup", customerConsent: true });
  assert.equal(anonDemo.status, 401);
  const demoSession = awsApi.handle("POST", "/api/bookings",
    { vendorId: "demo-salon-c", date: FUTURE_DATE, area: "Sector 12", slot: "16:00", count: 2, pricePer: 5000, category: "party-makeup", customerConsent: true },
    { "x-demo-session": "11111111-1111-4111-8111-111111111111" });
  assert.equal(demoSession.status, 201);

  const prov = providerStatus({});
  for (const k of ["otp", "razorpay", "manualUpi", "whatsapp", "bedrock", "mehndi"])
    assert.ok(prov[k]?.label, k);
  assert.equal(prov.bedrock.state, "off_labelled_local_parser");
  assert.equal(prov.mehndi.state, "off_waitlist_only");
  const [app, doc] = await Promise.all([read("public/app.js"), read("docs/provider-status-off.md")]);
  assert.match(app, /backend\?\.providers/);
  assert.match(doc, /Single source of truth: `providerStatus\(\)`/);
});
