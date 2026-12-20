import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApi } from "../src/api.js";
import { chooseSnapshotScope, createHandler } from "../src/lambda.js";

const SECRET = "owner-bootstrap-secret-value";
const recovery = (over = {}) => ({
  name: "Akshat Bhatnagar", email: "owner@pilot.in", phone: "9811111111",
  area: "Banjara Hills", password: "new-admin-password-1",
  bootstrapSecret: SECRET, ...over,
});
const person = (role, n) => ({
  role, name: `${role} ${n}`, email: `${role}${n}@pilot.in`, phone: `980000000${n}`,
  area: "Banjara Hills", shopName: `${role} shop ${n}`, dayRate: 5000,
  proofLink: "https://www.instagram.com/example", password: "long-password-123",
});

test("recovery creates production admin when none exists, with secret only", () => {
  const api = createApi({ env: { ADMIN_BOOTSTRAP_SECRET: SECRET } });
  // Existing non-admin pilot accounts do not block recovery.
  assert.equal(api.handle("POST", "/api/auth/register", person("salon", 2)).status, 201);
  const res = api.handle("POST", "/api/admin/recover-production", recovery());
  assert.equal(res.status, 201);
  assert.equal(res.body.recovered, true);
  assert.equal(res.body.recoveredExisting, false);
  assert.equal(res.body.user.role, "admin");
  assert.ok(res.body.token);
  // New admin can login and read admin-only audit in any browser.
  const login = api.handle("POST", "/api/auth/login",
    { email: "owner@pilot.in", password: "new-admin-password-1" });
  assert.equal(login.status, 200);
  const auditRes = api.handle("GET", "/api/admin/audit", {},
    { authorization: `Bearer ${login.body.token}` });
  assert.equal(auditRes.status, 200);
  assert.ok(auditRes.body.audit.some((x) => x.action === "admin_recovery_created"));
  // Secret and password are never stored in plain text.
  const stored = JSON.stringify([...api.store.users.values()]) + JSON.stringify(api.store.audit);
  assert.ok(!stored.includes(SECRET));
  assert.ok(!stored.includes("new-admin-password-1"));
});

test("recovery is closed once a production admin exists, even with secret", () => {
  const api = createApi({ env: { ADMIN_BOOTSTRAP_SECRET: SECRET } });
  assert.equal(api.handle("POST", "/api/admin/recover-production", recovery()).status, 201);
  const second = api.handle("POST", "/api/admin/recover-production",
    recovery({ email: "attacker@pilot.in", phone: "9822222222" }));
  assert.equal(second.status, 403);
  assert.equal(second.body.error, "ADMIN_RECOVERY_CLOSED");
  assert.ok(api.store.audit.some((x) =>
    x.action === "admin_recovery_rejected" && x.details.reason === "admin_exists"));
  assert.equal([...api.store.users.values()].filter((u) => u.role === "admin").length, 1);
});

test("recovery fails closed: no env secret 503, wrong secret 403, weak input 422", () => {
  const noEnv = createApi({ env: {} });
  const unset = noEnv.handle("POST", "/api/admin/recover-production", recovery());
  assert.equal(unset.status, 503);
  assert.equal(unset.body.error, "RECOVERY_NOT_CONFIGURED");

  const api = createApi({ env: { ADMIN_BOOTSTRAP_SECRET: SECRET } });
  const wrong = api.handle("POST", "/api/admin/recover-production",
    recovery({ bootstrapSecret: "wrong" }));
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.error, "ADMIN_BOOTSTRAP_SECRET_REQUIRED");
  const weak = api.handle("POST", "/api/admin/recover-production",
    recovery({ password: "short" }));
  assert.equal(weak.status, 422);
  const badPhone = api.handle("POST", "/api/admin/recover-production",
    recovery({ phone: "12345" }));
  assert.equal(badPhone.status, 422);
  assert.equal([...api.store.users.values()].filter((u) => u.role === "admin").length, 0);
});

test("recovery promotes an existing non-admin account with same email and resets password", () => {
  const api = createApi({ env: { ADMIN_BOOTSTRAP_SECRET: SECRET } });
  const salon = api.handle("POST", "/api/auth/register",
    { ...person("salon", 3), email: "owner@pilot.in", phone: "9811111111" });
  assert.equal(salon.status, 201);
  const res = api.handle("POST", "/api/admin/recover-production", recovery());
  assert.equal(res.status, 201);
  assert.equal(res.body.recoveredExisting, true);
  assert.equal(res.body.user.id, salon.body.user.id);
  assert.equal(res.body.user.role, "admin");
  // Old salon password/session no longer work; new admin password does.
  assert.equal(api.handle("GET", "/api/auth/me", {},
    { authorization: `Bearer ${salon.body.token}` }).status, 401);
  assert.equal(api.handle("POST", "/api/auth/login",
    { email: "owner@pilot.in", password: "long-password-123" }).status, 401);
  assert.equal(api.handle("POST", "/api/auth/login",
    { email: "owner@pilot.in", password: "new-admin-password-1" }).status, 200);
  assert.ok(api.store.audit.some((x) => x.action === "admin_recovered_existing_account"));
});

test("recovery rejects a mobile owned by a different account", () => {
  const api = createApi({ env: { ADMIN_BOOTSTRAP_SECRET: SECRET } });
  assert.equal(api.handle("POST", "/api/auth/register",
    { ...person("salon", 4), phone: "9811111111" }).status, 201);
  const res = api.handle("POST", "/api/admin/recover-production", recovery());
  assert.equal(res.status, 409);
  assert.equal(res.body.error, "PHONE_EXISTS");
});

test("recovery secret guessing is rate-limited", () => {
  const api = createApi({ env: { ADMIN_BOOTSTRAP_SECRET: SECRET } });
  for (let i = 0; i < 20; i++)
    assert.equal(api.handle("POST", "/api/admin/recover-production",
      recovery({ bootstrapSecret: "wrong" })).status, 403);
  const limited = api.handle("POST", "/api/admin/recover-production", recovery());
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error, "ADMIN_RECOVERY_RATE_LIMITED");
});

test("lambda recovery always uses shared production snapshot and persists", async () => {
  assert.equal(chooseSnapshotScope("POST", "/api/admin/recover-production",
    { "x-demo-session": "11111111-1111-4111-8111-111111111111" }, {}), "production");
  const records = new Map();
  const persistenceFor = (scope, sessionId) => {
    const key = scope === "production" ? "STATE#production" : `STATE#demo#${sessionId}`;
    return {
      async load() { const r = records.get(key); return r ? { ...r } : null; },
      async save(payload, expected) {
        const r = records.get(key);
        if ((expected == null && r) || (expected != null && r?.version !== expected)) {
          const e = new Error("conflict"); e.name = "ConditionalCheckFailedException"; throw e;
        }
        records.set(key, { payload, version: expected == null ? 1 : expected + 1 });
      },
    };
  };
  const handler = createHandler({ persistenceFor, env: { ADMIN_BOOTSTRAP_SECRET: SECRET } });
  const call = async (path, body, headers = {}) => {
    const res = await handler({ rawPath: path, requestContext: { http: { method: "POST" } },
      headers, body: JSON.stringify(body) });
    return { status: res.statusCode, body: JSON.parse(res.body || "{}") };
  };
  const demo = { "x-demo-session": "11111111-1111-4111-8111-111111111111" };
  const bad = await call("/api/admin/recover-production",
    recovery({ bootstrapSecret: "wrong" }), demo);
  assert.equal(bad.status, 403);
  assert.ok(records.has("STATE#production")); // rejected attempt audit persisted
  assert.ok(!records.has("STATE#demo#11111111-1111-4111-8111-111111111111"));
  const ok = await call("/api/admin/recover-production", recovery(), demo);
  assert.equal(ok.status, 201);
  assert.equal(ok.body.state.backend.scope, "production");
  const login = await call("/api/auth/login",
    { email: "owner@pilot.in", password: "new-admin-password-1" },
    { "x-demo-session": "22222222-2222-4222-8222-222222222222" });
  assert.equal(login.status, 200);
});

test("normal login has hidden first-admin setup wired to live endpoints", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const login = html.slice(html.indexOf('id="loginForm"'), html.indexOf('id="registerForm"'));
  assert.match(login, /<details id="adminBootstrapDetails"/);
  assert.match(login, /<summary>Admin first-time setup<\/summary>/);
  assert.match(login, /id="recoverAdminBtn"/);
  assert.match(login, /Create first production admin/);
  assert.match(login, /no production admin yet/i);
  for (const field of ["email", "password", "bootstrapSecret", "adminName", "adminPhone", "adminArea"])
    assert.ok(login.includes(`name="${field}"`), field);
  assert.ok(!html.includes('id="authPanel-claim"'));
  // Normal login first; claim only on 401 with bootstrap filled.
  assert.match(js, /\/api\/auth\/login[\s\S]*err\.status !== 401[\s\S]*\/api\/admin\/claim-production/);
  assert.match(js, /recoverAdminBtn/);
  assert.match(js, /\/api\/admin\/recover-production/);
  // Recovery must not send a demo session (production path, live backend).
  assert.ok(!/recover-production[\s\S]{0,120}demoSession/.test(js));
  // Legacy route redirects to normal login.
  assert.match(js, /auth-claim[\s\S]*setAuthTab\("login"\)/);
});
