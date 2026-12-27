import test from "node:test"; import assert from "node:assert/strict";
import { randomBytes } from "node:crypto"; import { readFileSync } from "node:fs";
import { createApi } from "../src/api.js";
import { createHandler, isMutating } from "../src/lambda.js";
import { encryptContactKms } from "../src/contact-vault.js";
import { audit } from "../src/auth.js";

const key = randomBytes(32);
const kms = { generateDataKey: async () => ({ Plaintext: key, CiphertextBlob: key }),
  decrypt: async () => ({ Plaintext: key }) };
const env = { ADMIN_BOOTSTRAP_SECRET: "test-bootstrap-secret-123" };

async function seeded() {
  const api = createApi({ scope: "production", env, kms });
  const admin = api.handle("POST", "/api/admin/recover-production",
    { name: "Owner", email: "owner@example.com", phone: "9812345678",
      area: "Banjara Hills", password: "owner-password-123",
      bootstrapSecret: env.ADMIN_BOOTSTRAP_SECRET });
  assert.equal(admin.status, 201);
  const vault = await encryptContactKms("9812345679",
    { kms, keyId: "alias/muhurat-contact-vault", hmacSecret: randomBytes(32) });
  api.store.vendors.set("vendor-1", { id: "vendor-1", shopName: "Test Salon",
    type: "salon", status: "approved", phone: "", contactVault: vault });
  return { api, token: admin.body.token };
}

test("contact reveal is mutating so Lambda persists audit + rate limit", async () => {
  assert.ok(isMutating("POST", "/api/admin/vendors/vendor-1/contact/reveal"));
  const { api, token } = await seeded();
  let saved = { payload: api.snapshot(), version: 1 };
  const persistence = { load: async () => saved,
    save: async (payload, v) => { saved = { payload, version: v + 1 }; } };
  const handler = createHandler({ persistence, env, kms });
  const res = await handler({ rawPath: "/api/admin/vendors/vendor-1/contact/reveal",
    requestContext: { http: { method: "POST" } },
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ purpose: "verification" }) });
  assert.equal(res.statusCode, 200);
  const persisted = JSON.parse(saved.payload);
  const entry = persisted.audit.find((x) => x.action === "contact_revealed");
  assert.ok(entry, "contact_revealed audit must be persisted");
  assert.equal(entry.details.purpose, "verification");
  assert.ok(!JSON.stringify(entry).includes("9812345679"));
});

test("rate-limited reveal is audit-logged without phone", async () => {
  const { api, token } = await seeded();
  const limited = createApi({ store: api.store, scope: "production", env, kms,
    rateLimits: { contactReveal: [0, 3600e3] } });
  const res = await limited.handleAsync("POST",
    "/api/admin/vendors/vendor-1/contact/reveal", { purpose: "support" },
    { authorization: `Bearer ${token}` });
  assert.equal(res.status, 429);
  const entry = api.store.audit.at(-1);
  assert.equal(entry.action, "contact_reveal_denied");
  assert.equal(entry.details.reason, "rate_limited");
  assert.ok(!JSON.stringify(entry).includes("9812345679"));
});

test("audit seq stays unique after 500-entry cap; admin UI shows purpose", () => {
  const store = { audit: Array.from({ length: 500 }, (_, i) =>
    ({ seq: i + 1, at: "2026-12-27T00:00:00Z", action: "x" })) };
  audit(store, { id: "a", role: "admin" }, "contact_revealed", "v1", { purpose: "booking" });
  audit(store, { id: "a", role: "admin" }, "contact_revealed", "v1", { purpose: "booking" });
  const seqs = store.audit.map((x) => x.seq);
  assert.equal(new Set(seqs).size, seqs.length);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /state\.audit\.slice\(0, 50\)/);
  assert.match(app, /purpose: \$\{esc\(x\.details\.purpose\)\}/);
});
