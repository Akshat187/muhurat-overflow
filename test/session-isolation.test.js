import test from "node:test";
import { DEMO_DATE } from "../src/api.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chooseSnapshotScope, createHandler, sessionKey } from "../src/lambda.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
function harness(env = {}) {
  const records = new Map();
  const persistenceFor = (scope, sessionId) => {
    const key = scope === "production" ? "STATE#production" : `STATE#demo#${sessionId || "default"}`;
    return {
      async load() { const r = records.get(key); return r ? { payload: r.payload, version: r.version } : null; },
      async save(payload, expected) {
        const r = records.get(key);
        if ((expected == null && r) || (expected != null && r?.version !== expected)) {
          const e = new Error("conflict"); e.name = "ConditionalCheckFailedException"; throw e;
        }
        records.set(key, { payload, version: expected == null ? 1 : expected + 1 });
      },
    };
  };
  const handler = createHandler({ persistenceFor, env });
  const call = async (method, path, body, headers = {}) => {
    const res = await handler({ rawPath: path, requestContext: { http: { method } }, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.statusCode, body: JSON.parse(res.body || "{}") };
  };
  return { records, call };
}
const person = (role, n) => ({ role, name: `${role} ${n}`, email: `${role}${n}@pilot.in`, phone: `980000000${n}`, area: "Banjara Hills", shopName: `${role} shop ${n}`, dayRate: 5000, proofLink: "https://www.instagram.com/example", password: "long-password-123" });

test("routing: auth/admin/approval ignore demo session, demo actions stay isolated", () => {
  assert.equal(sessionKey(A, "production").PK.S, "STATE#production");
  for (const [m, p, h, b] of [
    ["POST", "/api/auth/register", { "x-demo-session": A }, {}],
    ["POST", "/api/auth/login", { "x-demo-session": A }, {}],
    ["GET", "/api/auth/me", { "x-demo-session": A, authorization: "Bearer x" }, {}],
    ["GET", "/api/admin/monitoring", { "x-demo-session": A }, {}],
    ["POST", "/api/vendors/vendor-1/approve", { "x-demo-session": A }, {}],
    ["POST", "/api/vendors", { "x-demo-session": A }, {}],
    ["POST", "/api/payments/webhook", { "x-demo-session": A }, {}],
    ["GET", "/api/state", { "x-demo-session": A, authorization: "Bearer x" }, {}],
  ]) assert.equal(chooseSnapshotScope(m, p, h, b), "production", p);
  assert.equal(chooseSnapshotScope("POST", "/api/bookings", { "x-demo-session": A }, { vendorId: "demo-salon-c" }), "demo");
  assert.equal(chooseSnapshotScope("POST", "/api/accept", { "x-demo-session": A }, { artistId: "priya" }), "demo");
  assert.equal(chooseSnapshotScope("GET", "/api/state", { "x-demo-session": A }, {}), "demo");
});

test("cross-session: salon in browser A is visible and approvable by admin in browser B", async () => {
  const { records, call } = harness();
  const admin = await call("POST", "/api/auth/register", person("admin", 1), { "x-demo-session": B });
  assert.equal(admin.status, 201);
  const salon = await call("POST", "/api/auth/register", person("salon", 2), { "x-demo-session": A });
  assert.equal(salon.status, 201);
  assert.equal(salon.body.state.backend.scope, "production");
  const vendorId = salon.body.user.vendorId;
  const adminState = await call("GET", "/api/state", null, { "x-demo-session": B, authorization: `Bearer ${admin.body.token}` });
  assert.ok(adminState.body.vendors.some((v) => v.id === vendorId && v.status === "pending"));
  assert.equal((await call("POST", `/api/vendors/${vendorId}/terms/accept`, { accept: true }, { authorization: `Bearer ${salon.body.token}` })).status, 200);
  for (const [action, body] of [["request_identity", {}], ["verify_identity", { method: "video call", identityEvidenceRef: "id-check-test" }], ["verify_proof", { proofEvidenceRef: "https://www.instagram.com/example" }]])
    assert.equal((await call("POST", `/api/admin/vendors/${vendorId}/verification`, { action, ...body }, { authorization: `Bearer ${admin.body.token}` })).status, 200);
  const approved = await call("POST", `/api/vendors/${vendorId}/approve`, {}, { "x-demo-session": B, authorization: `Bearer ${admin.body.token}` });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.vendor.status, "approved");
  const salonMe = await call("GET", "/api/auth/me", null, { "x-demo-session": A, authorization: `Bearer ${salon.body.token}` });
  assert.equal(salonMe.body.user.vendorStatus, "approved");
  assert.ok(records.has("STATE#production"));
});

test("demo pools remain isolated between browsers and do not pollute production", async () => {
  const { call } = harness();
  const add = { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 };
  const a = await call("POST", "/api/bookings", add, { "x-demo-session": A });
  assert.equal(a.body.state.pools[0].counter, 6);
  const b = await call("GET", "/api/state", null, { "x-demo-session": B });
  assert.equal(b.body.pools[0].counter, 4);
  assert.equal(b.body.backend.scope, "demo");
});

test("claim merges pre-fix browser admin into production with secret + password", async () => {
  const { records, call } = harness({ ADMIN_BOOTSTRAP_SECRET: "owner-secret-value" });
  // Simulate pre-fix state by registering admin directly into demo snapshot A
  // through a handler whose auth route is forced demo via a seeded record:
  // use production register, then move record to demo key to mimic old bug.
  const admin = await call("POST", "/api/auth/register", { ...person("admin", 3), bootstrapSecret: "owner-secret-value" }, {});
  records.set(`STATE#demo#${A}`, records.get("STATE#production"));
  records.delete("STATE#production");
  const bad = await call("POST", "/api/admin/claim-production", { email: "admin3@pilot.in", password: "long-password-123", bootstrapSecret: "wrong" }, { "x-demo-session": A });
  assert.equal(bad.status, 403);
  const claimed = await call("POST", "/api/admin/claim-production", { email: "admin3@pilot.in", password: "long-password-123", bootstrapSecret: "owner-secret-value" }, { "x-demo-session": A });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body.user.role, "admin");
  assert.equal(claimed.body.state.backend.scope, "production");
  // Now login from a different browser, still sending a demo header.
  const login = await call("POST", "/api/auth/login", { email: "admin3@pilot.in", password: "long-password-123" }, { "x-demo-session": B });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.email, "admin3@pilot.in");
  assert.ok(admin.body.token);
});

test("claim is disabled without bootstrap secret env", async () => {
  const { call } = harness({});
  const res = await call("POST", "/api/admin/claim-production", { email: "a@b.in", password: "long-password-123", bootstrapSecret: "x" }, { "x-demo-session": A });
  assert.equal(res.status, 503);
  assert.equal(res.body.error, "CLAIM_NOT_CONFIGURED");
});

test("frontend never sends demo session for real accounts", () => {
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(js, /sendDemoSession = opts\.demoSession \|\| \(!authToken && !currentUser && !isProductionPath\(p\)\)/);
  assert.match(js, /claim-production/);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /Admin first-time setup/);
});
