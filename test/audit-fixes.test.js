import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApi } from "../src/api.js";
import { registerUser } from "../src/auth.js";
import { verifyRazorpayWebhook, handleRazorpayWebhook, backupExport } from "../src/production.js";
import { serializeStore } from "../src/persistence.js";
import { createHandler } from "../src/lambda.js";

const reg = (email, phone, extra = {}) => ({ role: "admin", name: "Admin", email, phone,
  area: "Banjara Hills", password: "password1234", ...extra });

test("admin bootstrap closed: attacker cannot claim second admin", () => {
  const api = createApi();
  const first = api.handle("POST", "/api/auth/register", reg("a@test.in", "9811111111"));
  assert.equal(first.status, 201);
  const attacker = api.handle("POST", "/api/auth/register", reg("evil@test.in", "9822222222"));
  assert.equal(attacker.status, 403);
  assert.equal(attacker.body.error, "ADMIN_BOOTSTRAP_CLOSED");
  assert.equal([...api.store.users.values()].filter((u) => u.role === "admin").length, 1);
  // Existing admin can create another admin.
  const second = api.handle("POST", "/api/auth/register", reg("b@test.in", "9833333333"),
    { authorization: `Bearer ${first.body.token}` });
  assert.equal(second.status, 201);
});

test("ADMIN_BOOTSTRAP_SECRET protects first-admin claim when set", () => {
  const api = createApi();
  const env = { ADMIN_BOOTSTRAP_SECRET: "s3cret-bootstrap" };
  assert.throws(() => registerUser(api.store, reg("a@test.in", "9811111111"), null, env), /bootstrap secret/i);
  assert.throws(() => registerUser(api.store, reg("a@test.in", "9811111111", { bootstrapSecret: "wrong" }), null, env), /bootstrap secret/i);
  assert.equal(api.store.users.size, 0);
  const user = registerUser(api.store, reg("a@test.in", "9811111111", { bootstrapSecret: "s3cret-bootstrap" }), null, env);
  assert.equal(user.role, "admin");
  assert.ok(!JSON.stringify([...api.store.users.values()]).includes("s3cret-bootstrap"));
  assert.ok(api.store.audit.some((x) => x.action === "admin_bootstrap_rejected"));
});

test("Razorpay HMAC is byte-for-byte: whitespace/key order matter, timing-safe shape", () => {
  const raw = '{ "payload": {"payment":{"entity":{"id":"pay_1","notes":{"paymentId":"pay-1"}}}},  "event" : "payment.captured" }';
  const sig = createHmac("sha256", "secret").update(raw).digest("hex");
  assert.equal(verifyRazorpayWebhook(raw, sig, "secret"), true);
  assert.equal(verifyRazorpayWebhook(Buffer.from(raw), sig, "secret"), true);
  // Re-serialized JSON (different bytes) must NOT verify against raw signature.
  assert.equal(verifyRazorpayWebhook(JSON.stringify(JSON.parse(raw)), sig, "secret"), false);
  assert.equal(verifyRazorpayWebhook(raw, sig.toUpperCase(), "secret"), true);
  assert.equal(verifyRazorpayWebhook(raw, "zz" + sig.slice(2), "secret"), false);
  assert.equal(verifyRazorpayWebhook(raw, sig.slice(0, 63), "secret"), false);
  assert.equal(verifyRazorpayWebhook(null, sig, "secret"), false);
});

test("webhook handler rejects when raw body missing even if parsed body matches", () => {
  const api = createApi();
  api.store.payments.push({ id: "pay-1", poolId: "x", vendorId: "v", amount: 1500, amountPaise: 150000, status: "order_ready" });
  const raw = '{ "event":"payment.captured", "payload":{"payment":{"entity":{"id":"pay_1","notes":{"paymentId":"pay-1"}}}} }';
  const sig = createHmac("sha256", "secret").update(raw).digest("hex");
  assert.throws(() => handleRazorpayWebhook(api.store, JSON.parse(raw), sig, { RAZORPAY_WEBHOOK_SECRET: "secret" }), /signature/i);
  const paid = handleRazorpayWebhook(api.store, JSON.parse(raw), sig, { RAZORPAY_WEBHOOK_SECRET: "secret" }, raw);
  assert.equal(paid.status, "paid");
});

test("Lambda preserves raw webhook bytes incl. base64", async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = "secret";
  delete process.env.TABLE_NAME;
  try {
    const handler = createHandler({ persistence: null });
    // Seed a payment via confirmed demo pool through the same handler is heavy;
    // signature failure vs success is proven by 401 vs non-401 on unknown payment.
    const raw = '{ "event" : "payment.captured", "payload":{} }';
    const sig = createHmac("sha256", "secret").update(raw).digest("hex");
    const ev = (body, isBase64Encoded) => ({ rawPath: "/api/payments/webhook",
      requestContext: { http: { method: "POST" } },
      headers: { "x-razorpay-signature": sig }, body, isBase64Encoded });
    const plain = await handler(ev(raw, false));
    assert.equal(plain.statusCode, 404); // signature ok, payment not found
    const b64 = await handler(ev(Buffer.from(raw).toString("base64"), true));
    assert.equal(b64.statusCode, 404);
    const tampered = await handler(ev(raw.replace("captured", "failed"), false));
    assert.equal(tampered.statusCode, 401);
  } finally { delete process.env.RAZORPAY_WEBHOOK_SECRET; }
});

test("backup restore isolated script verifies checksum and counts", () => {
  const api = createApi();
  api.handle("POST", "/api/auth/register", reg("a@test.in", "9811111111"));
  const adminUser = [...api.store.users.values()][0];
  const backup = backupExport(api.store, adminUser, serializeStore);
  const dir = mkdtempSync(join(tmpdir(), "muhurat-backup-"));
  const file = join(dir, "backup.json");
  writeFileSync(file, JSON.stringify(backup));
  const out = JSON.parse(execFileSync("node", ["scripts/restore-backup-check.mjs", file], { encoding: "utf8" }));
  assert.equal(out.ok, true); assert.equal(out.isolated, true); assert.equal(out.counts.users, 1);
  const bad = { ...backup, snapshot: backup.snapshot.replace("9811111111", "9800000000") };
  writeFileSync(file, JSON.stringify(bad));
  assert.throws(() => execFileSync("node", ["scripts/restore-backup-check.mjs", file], { encoding: "utf8", stdio: "pipe" }));
});

test("provider/routing docs honest, no fake live claims", () => {
  const otp = readFileSync("docs/otp-provider-setup.md", "utf8");
  const routing = readFileSync("docs/routing-provider-options.md", "utf8");
  assert.match(otp, /no SMS|not live/i); assert.match(otp, /DLT/);
  assert.match(routing, /prototype estimate/i); assert.match(routing, /NOT live\s+traffic/);
});
