import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApi } from "../src/api.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("admin dashboard has waitlist section wired to admin API, last4 only", () => {
  const html = read("../public/index.html");
  const js = read("../public/app.js");
  assert.match(html, /id="adminWaitlist"/);
  assert.match(html, /id="adminWaitlistRefresh"/);
  assert.match(html, /Waitlist leads \(Coming next categories\)/);
  assert.match(html, /last 4 digits only/);
  assert.match(js, /api\("\/api\/admin\/waitlist"\)/);
  assert.match(js, /loadAdminWaitlist\(\)/);
  assert.match(js, /lead\.phoneLast4/);
  assert.ok(!js.includes("lead.phoneHash"), "UI must never render phoneHash");
  assert.match(js, /No waitlist leads yet/);
  assert.match(js, /Could not load waitlist leads/);
  assert.ok(js.includes('currentUser?.role !== "admin"'));
});

test("local admin waitlist API strips phoneHash and requires admin", () => {
  const api = createApi();
  const joined = api.handle("POST", "/api/waitlist",
    { categoryId: "mehndi", name: "Lead One", email: "lead@example.in", phone: "9876543210", consent: true });
  assert.equal(joined.status, 201);
  assert.equal(api.handle("GET", "/api/admin/waitlist").status, 401);
  const admin = api.handle("POST", "/api/auth/register",
    { role: "admin", name: "Admin", email: "admin@example.in", phone: "9811111111",
      area: "Banjara Hills", password: "password1234" });
  assert.equal(admin.status, 201);
  const r = api.handle("GET", "/api/admin/waitlist", {},
    { authorization: `Bearer ${admin.body.token}` });
  assert.equal(r.status, 200);
  assert.equal(r.body.waitlist.length, 1);
  assert.equal(r.body.waitlist[0].categoryId, "mehndi");
  assert.equal(r.body.waitlist[0].phoneLast4, "3210");
  assert.ok(!("phoneHash" in r.body.waitlist[0]));
  assert.ok(!JSON.stringify(r.body).includes("9876543210"));
});

test("preview fixes: single ledger heading, IST timestamp, checklist details", () => {
  const html = read("../public/index.html");
  const js = read("../public/app.js");
  assert.ok(!html.includes('<h3 data-i18n="classicalLedger"></h3>'),
    "static duplicate Payment reconciliation heading removed; styled inner heading remains");
  assert.match(js, /classical-title">\$\{esc\(t\(\)\.classicalLedger\)\}/);
  assert.match(js, /timeZone: "Asia\/Kolkata"/);
  assert.match(js, /Joined \$\{esc\(fmtIST\(lead\.createdAt\)\)\}/);
  assert.ok(!js.includes("Joined ${esc(lead.createdAt"), "no raw ISO timestamp in waitlist UI");
  assert.match(js, /<details class="queue-item" open><summary><b>Manual verification checklist/);
  assert.ok(!js.includes("Preview Sample"), "preview sample leads are not in shipped code/production data");
});

test("waitlist actions: admin-only status/delete/export, audited, rejoin after delete", () => {
  const api = createApi();
  const joined = api.handle("POST", "/api/waitlist",
    { categoryId: "dj", name: "Lead Two", email: "two@example.in", consent: true });
  assert.equal(joined.status, 201);
  const id = joined.body.id;
  for (const p of ["/api/admin/waitlist/status", "/api/admin/waitlist/delete", "/api/admin/waitlist/export"])
    assert.equal(api.handle("POST", p, { id, categoryId: "dj", status: "CONTACTED" }).status, 401, p);
  const salon = api.handle("POST", "/api/auth/register",
    { role: "salon", name: "Salon X", email: "sx@example.in", phone: "9811111114", area: "Sector 12",
      shopName: "Salon X", proofLink: "https://www.instagram.com/salonx", password: "password1234" });
  assert.equal(salon.status, 201);
  const salonAuth = { authorization: `Bearer ${salon.body.token}` };
  for (const p of ["/api/admin/waitlist/status", "/api/admin/waitlist/delete", "/api/admin/waitlist/export"])
    assert.equal(api.handle("POST", p, { id, categoryId: "dj", status: "CONTACTED" }, salonAuth).status, 403, p);
  const admin = api.handle("POST", "/api/auth/register",
    { role: "admin", name: "Admin", email: "admin2@example.in", phone: "9811111112",
      area: "Banjara Hills", password: "password1234" });
  const auth = { authorization: `Bearer ${admin.body.token}` };
  assert.equal(api.handle("POST", "/api/admin/waitlist/status",
    { id, categoryId: "dj", status: "BOGUS" }, auth).status, 422);
  const marked = api.handle("POST", "/api/admin/waitlist/status",
    { id, categoryId: "dj", status: "CONTACTED" }, auth);
  assert.equal(marked.status, 200);
  assert.equal(marked.body.lead.status, "CONTACTED");
  assert.ok(!("phoneHash" in marked.body.lead));
  assert.equal(api.handle("POST", "/api/admin/waitlist/export", { count: 1 }, auth).body.audited, true);
  assert.equal(api.handle("POST", "/api/admin/waitlist/delete", { id, categoryId: "dj" }, auth).status, 200);
  assert.equal(api.handle("GET", "/api/admin/waitlist", {}, auth).body.waitlist.length, 0);
  const rejoined = api.handle("POST", "/api/waitlist",
    { categoryId: "dj", name: "Lead Two", email: "two@example.in", consent: true });
  assert.equal(rejoined.status, 201, "delete frees the duplicate lock locally");
  const actions = api.store.audit.map((x) => x.action);
  for (const a of ["waitlist_status_updated", "waitlist_exported", "waitlist_lead_deleted"])
    assert.ok(actions.includes(a), a);
});

test("lambda waitlist actions are admin-verified Dynamo writes outside manifest", () => {
  const src = read("../src/lambda.js");
  for (const p of ["/api/admin/waitlist/status", "/api/admin/waitlist/delete", "/api/admin/waitlist/export"])
    assert.ok(src.includes(`"${p}"`), p);
  assert.match(src, /AUDIT#waitlist/);
  assert.match(src, /waitlistLockKey\(lead\)/);
  assert.match(src, /UpdateItemCommand/);
  const ui = read("../public/app.js");
  for (const label of ["Mark contacted", "Close", "Delete", "Export CSV (audited)"])
    assert.ok(ui.includes(label) || read("../public/index.html").includes(label), label);
});
