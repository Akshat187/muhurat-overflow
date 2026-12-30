import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createApi, DEMO_DATE } from "../src/api.js";
import { audit, recoverProductionAdmin } from "../src/auth.js";
import { eligibleArtists, setAvailability } from "../src/rules.js";
import { entityChecksum, entityItemsToStore, marshallItem, phoneHashOf, storeToEntityItems } from "../src/entity-store.js";
import { createHandler, dynamoPersistence } from "../src/lambda.js";
import { requestOtp } from "../src/production.js";

const sha256 = (v) => createHash("sha256").update(String(v)).digest("hex");
const TABLE = "MuhuratOverflow";
class Cmd { constructor(input) { this.input = input; } }
const fakeSdk = {
  GetItemCommand: class extends Cmd {},
  BatchGetItemCommand: class extends Cmd {},
  BatchWriteItemCommand: class extends Cmd {},
  PutItemCommand: class extends Cmd {},
  ScanCommand: class extends Cmd {},
  QueryCommand: class extends Cmd {},
};
const keyOf = (item) => `${item.PK.S}\n${item.SK.S}`;

function makeFakeDynamo() {
  const rows = new Map();
  let batchGetCalls = 0;
  const db = {
    rows,
    get batchGetCalls() { return batchGetCalls; },
    async send(cmd) {
      const input = cmd.input;
      if (cmd instanceof fakeSdk.GetItemCommand)
        return { Item: rows.get(keyOf(input.Key)) };
      if (cmd instanceof fakeSdk.BatchGetItemCommand) {
        batchGetCalls++;
        const keys = input.RequestItems[TABLE].Keys;
        return { Responses: { [TABLE]: keys.map((k) => rows.get(keyOf(k))).filter(Boolean) }, UnprocessedKeys: {} };
      }
      if (cmd instanceof fakeSdk.BatchWriteItemCommand) {
        for (const req of input.RequestItems[TABLE]) {
          if (req.PutRequest) rows.set(keyOf(req.PutRequest.Item), req.PutRequest.Item);
          if (req.DeleteRequest) rows.delete(keyOf(req.DeleteRequest.Key));
        }
        return { UnprocessedItems: {} };
      }
      if (cmd instanceof fakeSdk.PutItemCommand) {
        const existing = rows.get(keyOf(input.Item));
        const cond = input.ConditionExpression || "";
        const ok = cond.includes("attribute_not_exists") ? !existing
          : cond.includes("version = :expected")
            ? existing && Number(existing.version.N) === Number(input.ExpressionAttributeValues[":expected"].N)
            : true;
        if (!ok) { const e = new Error("conditional"); e.name = "ConditionalCheckFailedException"; throw e; }
        rows.set(keyOf(input.Item), input.Item);
        return {};
      }
      if (cmd instanceof fakeSdk.ScanCommand)
        return { Items: [...rows.values()].filter((r) => r.SK.S.startsWith("GEN#")) };
      throw new Error("unexpected command");
    },
  };
  return db;
}

const person = (role, n, over = {}) => ({
  role, name: `${role} ${n}`, email: `${role}${n}@pilot.in`, phone: `985550000${n}`,
  area: "Banjara Hills", shopName: `${role} shop ${n}`, dayRate: 5000,
  proofLink: `https://www.instagram.com/pilot_${role}_${n}`, password: "long-password-123", artistProfile: { maxGuestsPerDay: 6, guestsPerHour: 1, guestMinutes: 60, bridalMinutes: 180, teamSize: 1 },
  ...over,
});

test("M1: eligibleArtists checks phoneHash after entity restore and ignores empty phone", () => {
  const api = createApi();
  const s = api.handle("POST", "/api/auth/register", person("salon", 1, { phone: "9811111111" }));
  const aSame = api.handle("POST", "/api/auth/register", person("artist", 2, { phone: "9822222222" }));
  const aDiff = api.handle("POST", "/api/auth/register", person("artist", 3, { phone: "9833333333" }));
  assert.equal(s.status, 201);
  assert.equal(aSame.status, 201);
  assert.equal(aDiff.status, 201);
  // Make aSame share salon's phone hash (simulates same person registered across accounts).
  const salonVendor = api.store.vendors.get(s.body.user.vendorId);
  const sameVendor = api.store.vendors.get(aSame.body.user.vendorId);
  const diffVendor = api.store.vendors.get(aDiff.body.user.vendorId);
  salonVendor.status = "approved";
  sameVendor.status = "approved";
  diffVendor.status = "approved";
  sameVendor.phone = salonVendor.phone;
  setAvailability(api.store, aSame.body.user.id, DEMO_DATE, ["10:00"]);
  setAvailability(api.store, aDiff.body.user.id, DEMO_DATE, ["10:00"]);

  const { items } = storeToEntityItems(api.store);
  const rebuilt = entityItemsToStore(items);
  assert.equal(rebuilt.vendors.get(salonVendor.id).phone, "");
  assert.equal(rebuilt.vendors.get(sameVendor.id).phone, "");
  assert.equal(rebuilt.vendors.get(diffVendor.id).phone, "");

  const pool = {
    id: "pool-m1", date: DEMO_DATE, area: "Banjara Hills", category: "party-makeup",
    bookings: [{ vendorId: salonVendor.id, ownerUserId: s.body.user.id, slot: "10:00", count: 2, demo: false, durationMins: 60 }],
  };
  const elig = eligibleArtists(rebuilt, pool);
  assert.deepEqual(elig.map((x) => x.id), [aDiff.body.user.id]);
});

test("M1: otp/verify matches phoneHash after entity restore", () => {
  const api = createApi();
  const reg = api.handle("POST", "/api/auth/register", person("salon", 1, { phone: "9844444444" }));
  assert.equal(reg.status, 201);
  const { items } = storeToEntityItems(api.store);
  const rebuilt = entityItemsToStore(items);
  const api2 = createApi({ store: rebuilt });
  const user = [...api2.store.users.values()].find((u) => u.email === "salon1@pilot.in");
  assert.equal(user.phone, null);
  assert.equal(user.phoneHash, phoneHashOf("9844444444"));
  const sent = requestOtp(api2.store, { phone: "9844444444", purpose: "verify" }, { OTP_DEV_CODE_ENABLED: "1" });
  assert.ok(sent.devCode);
  const verify = api2.handle("POST", "/api/auth/otp/verify",
    { phone: "9844444444", code: sent.devCode, purpose: "verify" },
    { authorization: `Bearer ${reg.body.token}` });
  assert.equal(verify.status, 200);
  assert.ok(user.phoneVerifiedAt);
});

test("M1: recoverProductionAdmin updates phoneHash when promoting existing account", () => {
  const api = createApi({ env: { ADMIN_BOOTSTRAP_SECRET: "sec-123" } });
  const reg = api.handle("POST", "/api/auth/register", person("salon", 1, { email: "owner@pilot.in", phone: "9811111111" }));
  assert.equal(reg.status, 201);
  const user = api.store.users.get(reg.body.user.id);
  user.phoneHash = phoneHashOf("9811111111");
  const { user: promoted } = recoverProductionAdmin(api.store, {
    name: "Owner", email: "owner@pilot.in", phone: "9899999999", area: "Banjara Hills",
    password: "new-admin-password-1", bootstrapSecret: "sec-123",
  }, { ADMIN_BOOTSTRAP_SECRET: "sec-123" });
  assert.equal(promoted.phoneHash, sha256("9899999999"));
});

test("M1 + H10: claimProductionAdmin handles null phones, blocks second admin, and supports entity mode", async () => {
  const SECRET = "owner-secret-value";
  const DEMO_ID = "11111111-1111-4111-8111-111111111111";
  const demoDb = makeFakeDynamo();
  const prodDb = makeFakeDynamo();
  let prodSnapSaves = 0;
  let prodEntSaves = 0;
  let prodSnap = null;
  const demoP = dynamoPersistence(TABLE, DEMO_ID, "demo", { sdk: fakeSdk, db: demoDb });
  const rawProdP = dynamoPersistence(TABLE, null, "production", { sdk: fakeSdk, db: prodDb });
  const prodP = {
    async load() { return prodSnap ? { ...prodSnap } : null; },
    async save(payload, expected) { prodSnapSaves++; prodSnap = { payload, version: (expected ?? 0) + 1 }; },
    loadEntities: () => rawProdP.loadEntities(),
    saveEntities: async (items, expected) => { prodEntSaves++; return rawProdP.saveEntities(items, expected); },
  };
  const persistenceFor = (scope) => (scope === "demo" ? demoP : prodP);

  // Seed demo admin with phone: null to verify null === null never collides.
  const demoSeed = createApi({ env: { ADMIN_BOOTSTRAP_SECRET: SECRET } });
  demoSeed.handle("POST", "/api/auth/register", person("admin", 1, { bootstrapSecret: SECRET }));
  const demoAdmin = [...demoSeed.store.users.values()].find((u) => u.role === "admin");
  demoAdmin.phone = null;
  demoAdmin.phoneHash = phoneHashOf("9855500001");
  await demoP.save(demoSeed.snapshot(), null);

  // Seed production entity store with a salon user whose phone is also null (different phoneHash).
  const prodSeed = createApi({ env: { ADMIN_BOOTSTRAP_SECRET: SECRET } });
  prodSeed.handle("POST", "/api/auth/register", person("salon", 2, { phone: "9877777777" }));
  await rawProdP.saveEntities(storeToEntityItems(prodSeed.store).items, null);

  const handler = createHandler({ persistenceFor, env: { ADMIN_BOOTSTRAP_SECRET: SECRET, STORAGE_MODE: "entity" } });
  const claimRes = await handler({
    rawPath: "/api/admin/claim-production",
    requestContext: { http: { method: "POST" } },
    headers: { "x-demo-session": DEMO_ID },
    body: JSON.stringify({ email: "admin1@pilot.in", password: "long-password-123", bootstrapSecret: SECRET }),
  });
  assert.equal(claimRes.statusCode, 200, claimRes.body);
  assert.equal(prodSnapSaves, 0, "entity mode must not write snapshot");
  assert.equal(prodEntSaves, 1);

  // A second demo admin cannot claim once production already has an admin.
  const demoSeed2 = createApi({ env: { ADMIN_BOOTSTRAP_SECRET: SECRET } });
  demoSeed2.handle("POST", "/api/auth/register", person("admin", 9, { bootstrapSecret: SECRET }));
  await demoP.save(demoSeed2.snapshot(), 1);
  const blocked = await handler({
    rawPath: "/api/admin/claim-production",
    requestContext: { http: { method: "POST" } },
    headers: { "x-demo-session": DEMO_ID },
    body: JSON.stringify({ email: "admin9@pilot.in", password: "long-password-123", bootstrapSecret: SECRET }),
  });
  assert.equal(blocked.statusCode, 403);
  assert.equal(JSON.parse(blocked.body).error, "ADMIN_BOOTSTRAP_CLOSED");
});

test("H8: itemHashes detects tampered live row even after TTL-expired session row disappears", async () => {
  const db = makeFakeDynamo();
  const p = dynamoPersistence(TABLE, null, "production", { sdk: fakeSdk, db });
  const items = [
    { PK: "USER#u1", SK: "PROFILE", entityType: "USER", id: "u1", role: "salon" },
    { PK: "SESSION#s1", SK: "META", entityType: "SESSION", id: "s1", userId: "u1" },
  ];
  await p.saveEntities(items, null);
  const manifest = [...db.rows.entries()].find(([k]) => k.endsWith("\nMANIFEST"))[1];
  assert.ok(manifest.itemHashes, "saveEntities stores per-item hashes");

  // Delete only the expiring session row → load succeeds.
  const sessKey = [...db.rows.keys()].find((k) => k.startsWith("SESSION#s1\n"));
  db.rows.delete(sessKey);
  const loaded = await p.loadEntities();
  assert.equal(loaded.items.length, 1);
  assert.equal(loaded.items[0].id, "u1");

  // Tamper live USER# row while SESSION# row is still missing → MUST fail checksum.
  const userKey = [...db.rows.keys()].find((k) => k.startsWith("USER#u1\n"));
  db.rows.get(userKey).role = { S: "admin" };
  await assert.rejects(() => p.loadEntities(), /checksum mismatch/);

  // Legacy manifest lacking itemHashes still loads when only TTL row is missing.
  db.rows.get(userKey).role = { S: "salon" };
  delete manifest.itemHashes;
  const legacyLoaded = await p.loadEntities();
  assert.equal(legacyLoaded.items.length, 1);
});

test("H4: rotating emails from same IP triggers independent IP-only rate limit", () => {
  const api = createApi();
  const ipHeaders = { "x-source-ip": "203.0.113.10" };
  for (let i = 0; i < 15; i++) {
    const r = api.handle("POST", "/api/auth/register", {
      role: "salon", name: `Salon ${i}`, email: `rot${i}@pilot.in`,
      phone: `985550${String(i).padStart(4, "0")}`, area: "Banjara Hills",
      shopName: `Shop ${i}`, proofLink: `https://www.instagram.com/rot_shop_${i}`,
      password: "long-password-123",
    }, ipHeaders);
    assert.equal(r.status, 201, `attempt ${i}: ${JSON.stringify(r.body)}`);
  }
  const blocked = api.handle("POST", "/api/auth/register", {
    role: "salon", name: "Salon 15", email: "rot15@pilot.in",
    phone: "9855500015", area: "Banjara Hills",
    shopName: "Shop 15", proofLink: "https://www.instagram.com/rot_shop_15",
    password: "long-password-123",
  }, ipHeaders);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error, "RATE_LIMITED");

  // Different IP is unaffected.
  const otherIp = api.handle("POST", "/api/auth/register", {
    role: "salon", name: "Salon Other", email: "other@pilot.in",
    phone: "9855500099", area: "Banjara Hills",
    shopName: "Shop Other", proofLink: "https://www.instagram.com/other_shop_99",
    password: "long-password-123",
  }, { "x-source-ip": "203.0.113.20" });
  assert.equal(otherIp.status, 201);
});

test("M9: adminRecovery lockout survives 500-entry audit ring-buffer eviction", () => {
  const api = createApi({ env: { ADMIN_BOOTSTRAP_SECRET: "sec-123" } });
  const now = new Date("2026-12-29T10:00:00Z");
  for (let i = 0; i < 20; i++) {
    assert.throws(() => recoverProductionAdmin(api.store, {
      name: "Owner", email: "owner@pilot.in", phone: "9811111111", area: "Banjara Hills",
      password: "new-admin-password-1", bootstrapSecret: "wrong",
    }, { ADMIN_BOOTSTRAP_SECRET: "sec-123" }, now), (e) => e.status === 403);
  }
  for (let i = 0; i < 550; i++) audit(api.store, null, "noise_event", null, { i });
  assert.equal(api.store.audit.some((x) => x.action === "admin_recovery_rejected"), false);
  assert.throws(() => recoverProductionAdmin(api.store, {
    name: "Owner", email: "owner@pilot.in", phone: "9811111111", area: "Banjara Hills",
    password: "new-admin-password-1", bootstrapSecret: "sec-123",
  }, { ADMIN_BOOTSTRAP_SECRET: "sec-123" }, now), (e) => e.status === 429 && e.code === "ADMIN_RECOVERY_RATE_LIMITED");
});

test("M14: dual mode uses loadEntityManifestMeta (no BatchGet) and skips stale snapshotVersion", async () => {
  const db = makeFakeDynamo();
  let snap = null;
  let entSaves = 0;
  const raw = dynamoPersistence(TABLE, null, "production", { sdk: fakeSdk, db });
  const persistence = {
    async load() { return snap ? { ...snap } : null; },
    async save(payload, expected) { snap = { payload, version: (expected ?? 0) + 1 }; },
    loadEntityManifestMeta: () => raw.loadEntityManifestMeta(),
    loadEntities: () => raw.loadEntities(),
    saveEntities: async (items, expected, meta) => { entSaves++; return raw.saveEntities(items, expected, meta); },
    async saveBackup() { return "fake://backup"; },
  };
  const handler = createHandler({ persistence, env: { STORAGE_MODE: "dual" } });
  const res1 = await handler({
    rawPath: "/api/auth/register",
    requestContext: { http: { method: "POST" } },
    headers: { "content-type": "application/json" },
    body: JSON.stringify(person("salon", 1)),
  });
  assert.equal(res1.statusCode, 201);
  assert.equal(db.batchGetCalls, 0, "dual mode must read manifest meta with GetItem, not BatchGetItem");
  assert.equal(entSaves, 1);

  // Pretend another writer already persisted snapshotVersion 10 into entity manifest.
  const manifest = [...db.rows.entries()].find(([k]) => k.endsWith("\nMANIFEST"))[1];
  manifest.snapshotVersion = { N: "10" };
  const res2 = await handler({
    rawPath: "/api/auth/register",
    requestContext: { http: { method: "POST" } },
    headers: { "content-type": "application/json" },
    body: JSON.stringify(person("salon", 2)),
  });
  assert.equal(res2.statusCode, 201);
  assert.equal(entSaves, 1, "stale snapshotVersion must not overwrite newer entity manifest");
});

test("M13: scheduled backup persists final storage status and backupArtifacts count", async () => {
  let saved = null;
  const persistence = {
    async load() { return saved ? { ...saved } : null; },
    async save(payload, expected) { saved = { payload, version: (expected ?? 0) + 1 }; },
    async saveBackup() { return "s3://pilot-bucket/backups/b1.json"; },
  };
  const handler = createHandler({ persistence, env: { STORAGE_MODE: "snapshot" } });
  const out = await handler({ source: "muhurat.scheduler", "detail-type": "Scheduled Event", time: "2026-12-29T10:00:00Z" });
  assert.equal(out.statusCode, 200);
  const parsedSnap = JSON.parse(saved.payload);
  assert.equal(parsedSnap.metrics.backupArtifacts, 1);
  assert.equal(parsedSnap.backupRecords.at(-1).independentStored, true);
  assert.equal(parsedSnap.backupRecords.at(-1).storage, "s3://pilot-bucket/backups/b1.json");
});

test("M17: AWS waitlist/export audits actual queried lead count instead of client body.count", async () => {
  const seed = createApi();
  const admin = seed.handle("POST", "/api/auth/register", person("admin", 1));
  assert.equal(admin.status, 201);
  let saved = { payload: seed.snapshot(), version: 1 };
  const persistence = {
    async load() { return { ...saved }; },
    async save(payload, expected) { saved = { payload, version: (expected ?? 0) + 1 }; },
  };
  const auditCalls = [];
  const rows = [
    { PK: "WAITLIST#mehndi", SK: "LEAD#11111111-1111-4111-8111-111111111111", id: "11111111-1111-4111-8111-111111111111", categoryId: "mehndi", email: "a@x.in", createdAt: "2026-12-29T01:00:00Z" },
    { PK: "WAITLIST#mehndi", SK: "LEAD#22222222-2222-4222-8222-222222222222", id: "22222222-2222-4222-8222-222222222222", categoryId: "mehndi", email: "b@x.in", createdAt: "2026-12-29T02:00:00Z" },
  ];
  const waitlistDb = {
    sdk: {
      QueryCommand: class extends Cmd {},
      PutItemCommand: class extends Cmd {},
    },
    db: {
      async send(cmd) {
        if (cmd instanceof waitlistDb.sdk.QueryCommand) {
          const pk = cmd.input.ExpressionAttributeValues[":pk"].S;
          return { Items: rows.filter((r) => r.PK === pk).map(marshallItem) };
        }
        if (cmd instanceof waitlistDb.sdk.PutItemCommand) {
          auditCalls.push(cmd.input);
          return {};
        }
        throw new Error("unexpected waitlist cmd");
      },
    },
  };
  const handler = createHandler({ persistenceFor: () => persistence, waitlistDb, env: { TABLE_NAME: TABLE, STORAGE_MODE: "snapshot" } });
  const res = await handler({
    rawPath: "/api/admin/waitlist/export",
    requestContext: { http: { method: "POST" } },
    headers: { authorization: `Bearer ${admin.body.token}` },
    body: JSON.stringify({ count: 999 }),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).exported, 2);
  assert.equal(auditCalls.length, 1);
  assert.equal(Number(auditCalls[0].Item.count.N), 2);
});

test("UI polish: View profile button sits inside .vactions and dead demo-engine branch removed", () => {
  const js = readFileSync(new URL("../public/redesign.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/redesign.css", import.meta.url), "utf8");
  const demo = readFileSync(new URL("../public/demo-engine.js", import.meta.url), "utf8");
  assert.match(js, /\$\("\.vactions",\s*li\)/);
  assert.match(css, /\.find-results \.vactions \.view-profile\{margin-top:0\}/);
  assert.equal(demo.includes("if (false)"), false);
});
