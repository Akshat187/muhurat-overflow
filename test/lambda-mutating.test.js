// Regression: every state-changing POST route must be in Lambda's MUTATING
// set, otherwise its snapshot change is silently lost on AWS (the bug that
// dropped /api/auth/otp/verify, /api/notifications/mark-failed and
// /api/notifications/retry). Read-only POSTs are allowlisted explicitly.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApi } from "../src/api.js";
import { createHandler, isMutating, MUTATING } from "../src/lambda.js";
import { enqueueWhatsapp } from "../src/production.js";

const READ_ONLY_POSTS = new Set(["/api/travel/match", "/api/vendors/find", "/api/serviceability"]);

test("every POST route in api.js is mutating or explicitly read-only", () => {
  const src = readFileSync(new URL("../src/api.js", import.meta.url), "utf8");
  const block = src.match(/const POST_ROUTES = new Set\(\[([\s\S]*?)\]\);/)[1];
  const routes = [...block.matchAll(/"(\/api\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(routes.length >= 30, `expected full route list, got ${routes.length}`);
  for (const route of routes) {
    if (READ_ONLY_POSTS.has(route)) {
      assert.equal(isMutating("POST", route), false, `${route} is read-only`);
    } else {
      assert.ok(isMutating("POST", route), `${route} mutates state but is missing from MUTATING`);
    }
  }
  // The three routes that were missing, named so a revert fails loudly.
  for (const route of ["/api/auth/otp/verify", "/api/notifications/mark-failed", "/api/notifications/retry"])
    assert.ok(MUTATING.has(route), `${route} missing from MUTATING`);
  // Parameterised vendor review + non-POST safety.
  assert.ok(isMutating("POST", "/api/vendors/vendor-1/approve"));
  assert.ok(isMutating("POST", "/api/vendors/vendor-1/reject"));
  assert.equal(isMutating("GET", "/api/bookings"), false);
  // /api/admin/claim-production is not in POST_ROUTES: lambda.js handles and
  // persists it in claimProductionAdmin before the generic path.
  assert.match(readFileSync(new URL("../src/lambda.js", import.meta.url), "utf8"),
    /claimProductionAdmin[\s\S]*prodPersistence\.save/);
});

function stubPersistence() {
  let saved = null;
  return {
    get saved() { return saved; },
    seed(payload) { saved = { payload, version: 1 }; },
    async load() { return saved; },
    async save(payload, expected) {
      saved = { payload, version: expected === null ? 1 : expected + 1 };
    },
  };
}
const call = (handler, path, body, headers = {}) => handler({
  rawPath: path, requestContext: { http: { method: "POST", sourceIp: "127.0.0.1" } },
  headers, body: JSON.stringify(body),
}).then((r) => ({ status: r.statusCode, body: JSON.parse(r.body) }));

test("otp verify + notification mark-failed/retry persist across fresh Lambda handlers", async () => {
  const env = { ADMIN_BOOTSTRAP_SECRET: "test-bootstrap-secret-123", OTP_DEV_CODE_ENABLED: "1" };
  const persistence = stubPersistence();
  // Seed production snapshot: admin + one queued WhatsApp item.
  const seed = createApi({ scope: "production", env });
  const admin = seed.handle("POST", "/api/admin/recover-production",
    { name: "Owner", email: "owner@example.com", phone: "9812345678", area: "Banjara Hills",
      password: "owner-password-123", bootstrapSecret: env.ADMIN_BOOTSTRAP_SECRET });
  assert.equal(admin.status, 201);
  const item = enqueueWhatsapp(seed.store,
    { user: { id: "u1", role: "salon", phone: "9812345679", whatsappOptIn: true },
      template: "vendor_review", message: "Profile approved" });
  persistence.seed(seed.snapshot());
  const auth = { authorization: `Bearer ${admin.body.token}` };

  // mark-failed in one handler instance...
  const h1 = createHandler({ persistence, invokeBedrock: null, env });
  const failed = await call(h1, "/api/notifications/mark-failed",
    { notificationId: item.id, reason: "unreachable" }, auth);
  assert.equal(failed.status, 200);
  assert.equal(failed.body.notification.status, "retry_queued_manual_send");
  // ...must be visible to a fresh instance (i.e. it was saved), then retry.
  const h2 = createHandler({ persistence, invokeBedrock: null, env });
  const retry = await call(h2, "/api/notifications/retry", { notificationId: item.id }, auth);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.state.production.whatsappQueue.retryQueued, 1);
  const persisted = JSON.parse(persistence.saved.payload);
  const queue = persisted.notifications || persisted.whatsappQueue || [];
  assert.equal(queue.find((n) => n.id === item.id)?.attempts, 1);

  // OTP verify: register, request, verify — phoneVerifiedAt must persist.
  const reg = await call(h2, "/api/auth/register",
    { role: "salon", name: "Salon One", email: "salon@example.com", phone: "9812345680",
      area: "Banjara Hills", password: "salon-password-123", shopName: "Salon One",
      dayRate: 6000, proofLink: "https://www.instagram.com/example" });
  assert.equal(reg.status, 201);
  const salonAuth = { authorization: `Bearer ${reg.body.token}` };
  const otp = await call(h2, "/api/auth/otp/request", { phone: "9812345680", purpose: "verify-phone" });
  assert.equal(otp.status, 200);
  assert.ok(otp.body.devCode, "dev code enabled for test");
  const verified = await call(h2, "/api/auth/otp/verify",
    { phone: "9812345680", purpose: "verify-phone", code: otp.body.devCode }, salonAuth);
  assert.equal(verified.status, 200);
  const h3 = createHandler({ persistence, invokeBedrock: null, env });
  const me = await h3({ rawPath: "/api/auth/me", requestContext: { http: { method: "GET" } },
    headers: salonAuth }).then((r) => JSON.parse(r.body));
  assert.equal(me.user.phoneVerified, true, "phoneVerified persisted after otp/verify");
  // Consumed OTP cannot be replayed from the persisted snapshot.
  const replay = await call(h3, "/api/auth/otp/verify",
    { phone: "9812345680", purpose: "verify-phone", code: otp.body.devCode }, salonAuth);
  assert.equal(replay.status, 401);
});
