import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi, DEMO_DATE } from "../src/api.js";
import { createHandler } from "../src/lambda.js";
import { createIndependentBackup, submitManualUpiProof, reviewManualUpiProof } from "../src/production.js";
import { serializeStore } from "../src/persistence.js";
import { approveRevisedFee, commitShare, addBooking, respondAssignment } from "../src/rules.js";
import { marshallItem } from "../src/entity-store.js";

const exec = promisify(execFile);
const scriptPath = fileURLToPath(new URL("../scripts/restore-backup-check.mjs", import.meta.url));

test("P0-4 local backup restore drill: populated store passes, tampered/count-mismatch/redacted fail closed", async () => {
  const api = createApi();
  const env = { MANUAL_UPI_ID: "test-pilot@upi", MANUAL_UPI_PAYEE_NAME: "Test Only" };
  const admin = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "Drill Admin", email: "drill@example.in", phone: "9810000099",
    area: "Banjara Hills", password: "password1234",
  });
  assert.equal(admin.status, 201);
  const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
  commitShare(api.store, poolId, "demo-salon-a", { customerConsent: true });
  addBooking(api.store, {
    vendorId: "demo-salon-c", vendor: "Salon C (demo)", date: DEMO_DATE,
    area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000,
  }, "drill-c");
  respondAssignment(api.store, poolId, "priya", false);
  approveRevisedFee(api.store, poolId, "demo-salon-a");
  approveRevisedFee(api.store, poolId, "demo-salon-b");
  approveRevisedFee(api.store, poolId, "demo-salon-c");
  respondAssignment(api.store, poolId, "neha", true);
  const pay = submitManualUpiProof(api.store, admin.body.user, {
    poolId, vendorId: "demo-salon-a", amount: 1600, amountPaise: 1600 * 100, utr: "TESTUTR99887766",
  }, env, new Date("2026-12-20T00:00:00Z"));
  reviewManualUpiProof(api.store, admin.body.user, { paymentId: pay.id, decision: "verify" });

  const artifact = createIndependentBackup(api.store, serializeStore, new Date("2026-12-20T01:00:00Z"));
  const dir = await mkdtemp(join(tmpdir(), "muhurat-p04-"));
  const goodFile = join(dir, "good.json");
  await writeFile(goodFile, artifact.content);
  const { stdout } = await exec(process.execPath, [scriptPath, goodFile]);
  const out = JSON.parse(stdout);
  assert.equal(out.ok, true);
  assert.equal(out.isolated, true);
  assert.equal(out.monitoringOk, true);
  assert.equal(out.counts.payments, 1);
  assert.equal(out.counts.payouts, 1);
  assert.equal(out.counts.users, 1);

  // Tampered snapshot fails checksum.
  const tampered = JSON.parse(artifact.content);
  tampered.snapshot = tampered.snapshot.replace("TESTUTR99887766", "TESTUTR00000000");
  const badChecksum = join(dir, "tampered.json");
  await writeFile(badChecksum, JSON.stringify(tampered));
  await assert.rejects(() => exec(process.execPath, [scriptPath, badChecksum]), /Checksum mismatch/);

  // Count mismatch fails closed.
  const badCountObj = JSON.parse(artifact.content);
  badCountObj.counts.payments = 99;
  const badCount = join(dir, "bad-count.json");
  await writeFile(badCount, JSON.stringify(badCountObj));
  await assert.rejects(() => exec(process.execPath, [scriptPath, badCount]), /Count mismatch/);

  // Redacted export fails closed.
  const redacted = api.handle("GET", "/api/admin/backup?redact=1", {}, { authorization: `Bearer ${admin.body.token}` });
  const redFile = join(dir, "redacted.json");
  await writeFile(redFile, JSON.stringify(redacted.body));
  await assert.rejects(() => exec(process.execPath, [scriptPath, redFile]), /Unknown backup format/);
});

test("lambda DynamoDB waitlist branch: auth, parallel category Query, pagination, ExclusiveStartKey omitted, no phoneHash", async () => {
  const api = createApi();
  const admin = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "WL Admin", email: "wl-admin@example.in", phone: "9810000088",
    area: "Banjara Hills", password: "password1234",
  });
  const salon = api.handle("POST", "/api/auth/register", {
    role: "salon", name: "WL Salon", email: "wl-salon@example.in", phone: "9810000077",
    area: "Sector 12", shopName: "WL Salon", proofLink: "https://instagram.com/wlsalon", password: "password1234",
  });
  const snapshot = api.snapshot();
  const persistence = {
    async load() { return { payload: snapshot, version: 1 }; },
    async loadEntities() { return null; },
    async save() {},
  };
  const queryCalls = [];
  const auditCalls = [];
  const fakeSdk = {
    QueryCommand: class { constructor(p) { this.type = "query"; this.params = p; } },
    PutItemCommand: class { constructor(p) { this.type = "put"; this.params = p; } },
    GetItemCommand: class { constructor(p) { this.type = "get"; this.params = p; } },
    UpdateItemCommand: class { constructor(p) { this.type = "update"; this.params = p; } },
    TransactWriteItemsCommand: class { constructor(p) { this.type = "tx"; this.params = p; } },
  };
  const rows = {
    "WAITLIST#mehndi": [
      { PK: "WAITLIST#mehndi", SK: "LEAD#11111111-1111-4111-8111-111111111111", id: "11111111-1111-4111-8111-111111111111", categoryId: "mehndi", name: "A", email: "a@x.in", phoneHash: "secret1", phoneLast4: "1234", status: "NEW", createdAt: "2026-12-20T10:00:00Z" },
      { PK: "WAITLIST#mehndi", SK: "LEAD#22222222-2222-4222-8222-222222222222", id: "22222222-2222-4222-8222-222222222222", categoryId: "mehndi", name: "B", email: "b@x.in", phoneHash: "secret2", phoneLast4: "5678", status: "NEW" }, // missing createdAt resilience
    ],
    "WAITLIST#dj": [
      { PK: "WAITLIST#dj", SK: "LEAD#33333333-3333-4333-8333-333333333333", id: "33333333-3333-4333-8333-333333333333", categoryId: "dj", name: "C", email: "c@x.in", status: "CONTACTED", createdAt: "2026-12-21T10:00:00Z" },
    ],
  };
  const fakeDb = {
    async send(cmd) {
      if (cmd.type === "query") {
        queryCalls.push(cmd.params);
        const pk = cmd.params.ExpressionAttributeValues[":pk"].S;
        const list = rows[pk] || [];
        if (pk === "WAITLIST#mehndi" && !cmd.params.ExclusiveStartKey) {
          return { Items: [marshallItem(list[0])], LastEvaluatedKey: { PK: { S: pk }, SK: { S: list[0].SK } } };
        }
        if (pk === "WAITLIST#mehndi" && cmd.params.ExclusiveStartKey) {
          return { Items: [marshallItem(list[1])] };
        }
        return { Items: list.map(marshallItem) };
      }
      if (cmd.type === "put") { auditCalls.push(cmd.params); return {}; }
      if (cmd.type === "update") return {};
      return {};
    },
  };
  const handler = createHandler({
    persistenceFor: () => persistence,
    waitlistDb: { sdk: fakeSdk, db: fakeDb },
    env: { TABLE_NAME: "MuhuratOverflow", STORAGE_MODE: "snapshot" },
  });

  const unauth = await handler({ requestContext: { http: { method: "GET" } }, rawPath: "/api/admin/waitlist", headers: {} });
  assert.equal(unauth.statusCode, 401);
  const forbidden = await handler({ requestContext: { http: { method: "GET" } }, rawPath: "/api/admin/waitlist", headers: { authorization: `Bearer ${salon.body.token}` } });
  assert.equal(forbidden.statusCode, 403);

  const res = await handler({ requestContext: { http: { method: "GET" } }, rawPath: "/api/admin/waitlist", headers: { authorization: `Bearer ${admin.body.token}` } });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.waitlist.length, 3);
  assert.equal(body.waitlist[0].id, "33333333-3333-4333-8333-333333333333");
  assert.ok(!res.body.includes("secret1") && !res.body.includes("phoneHash"));
  // First query for each partition must NOT pass ExclusiveStartKey: undefined.
  for (const q of queryCalls.filter((c) => !c.ExclusiveStartKey)) {
    assert.equal("ExclusiveStartKey" in q, false);
  }
  // Pagination picked up second mehndi lead.
  assert.ok(queryCalls.some((c) => c.ExclusiveStartKey?.PK?.S === "WAITLIST#mehndi"));

  const exp = await handler({
    requestContext: { http: { method: "POST" } }, rawPath: "/api/admin/waitlist/export",
    headers: { authorization: `Bearer ${admin.body.token}` }, body: JSON.stringify({ count: 3 }),
  });
  assert.equal(exp.statusCode, 200);
  assert.equal(auditCalls.length, 1);
  assert.equal(auditCalls[0].Item.PK.S, "AUDIT#waitlist");
});

test("waitlist client fixes and admin verification checklist UI guards", async () => {
  const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /adminWaitlistReqSeq/);
  assert.match(app, /adminWaitlistFailedAt/);
  assert.match(app, /!force && adminWaitlistCache && Date\.now\(\) - adminWaitlistAt < 30000/);
  assert.match(app, /if \(adminWaitlistCache === null\) \{ setMsg\("⚠ Waitlist leads are not loaded yet/);
  assert.match(app, /if \(seq !== adminWaitlistReqSeq \|\| currentUser\?\.role !== "admin"\) return;/);
  assert.match(app, /Open proof link/);
  assert.match(app, /safeProofHref/);
  assert.match(app, /aria-label="Contact reveal purpose"/);
  assert.match(app, /aria-label="Cancellation reason"/);
  assert.match(app, /data-dup-proof="1"/);
  assert.match(app, /No approved vendors yet\./);
});
