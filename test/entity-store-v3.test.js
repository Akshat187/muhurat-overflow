// Entity V3 storage: snapshot -> proper DynamoDB rows -> back, with
// STORAGE_MODE snapshot|dual|entity. No AWS account is touched here;
// Lambda persistence is an in-memory fake implementing the same interface.
import assert from "node:assert/strict";
import { DEMO_DATE } from "../src/api.js";
import test from "node:test";
import { createApi } from "../src/api.js";
import { createHandler } from "../src/lambda.js";
import { entityChecksum, entityItemsToStore, marshallItem, migrationBackup,
  reconcileEntityMigration, storageMode, storeToEntityItems, unmarshallItem,
  verifyMigrationBackup } from "../src/entity-store.js";

function richStore() {
  const api = createApi({ mode: "test", scope: "production", env: {} });
  api.handle("POST", "/api/seed", {}, {});
  api.handle("POST", "/api/bookings",
    { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12",
      category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 }, {});
  api.handle("POST", "/api/accept",
    { poolId: `${DEMO_DATE}|sector 12|party-makeup`, artistId: "priya" }, {});
  const salon = api.handle("POST", "/api/auth/register",
    { role: "salon", name: "Test Salon Owner", email: "salon@example.invalid",
      phone: "9811111111", password: "test-password-1", area: "Sector 12",
      shopName: "Test Salon", dayRate: 6000,
      proofLink: "https://www.instagram.com/test-salon" }, {});
  const artist = api.handle("POST", "/api/auth/register",
    { role: "artist", name: "Test Artist", email: "artist@example.invalid",
      phone: "9822222222", password: "test-password-2", area: "Sector 12",
      shopName: "Test Artist Studio", dayRate: 4500,
      proofLink: "https://www.instagram.com/test-artist" }, {});
  const store = api.store;
  store.vendors.get(artist.body.user.vendorId).status = "approved";
  store.payments.push({ id: "pay-1", poolId: `${DEMO_DATE}|sector 12|party-makeup`,
    vendorId: salon.body.user.vendorId, amount: 1500, amountPaise: 150000,
    currency: "INR", provider: "manual_upi", status: "paid_manual_upi",
    utr: "TESTUTR12345", createdAt: new Date().toISOString(),
    createdBy: salon.body.user.id });
  store.payouts.push({ id: "payout-1", paymentId: "pay-1",
    poolId: `${DEMO_DATE}|sector 12|party-makeup`, artistId: artist.body.user.id,
    amount: 1500, status: "pending_manual_payout", createdAt: new Date().toISOString() });
  return { api, store, salon, artist };
}
const byType = (items, type) => items.filter((i) => i.entityType === type);

test("storage mode defaults to snapshot and rejects unknown modes", () => {
  assert.equal(storageMode({}), "snapshot");
  assert.equal(storageMode({ STORAGE_MODE: "dual" }), "dual");
  assert.equal(storageMode({ STORAGE_MODE: "entity" }), "entity");
  assert.throws(() => storageMode({ STORAGE_MODE: "banana" }), /snapshot\|dual\|entity/);
});

test("V3 rows: booking SK has slot, locks, GSIs, ledger, claim, verification", () => {
  const { store } = richStore();
  const { items, conflicts } = storeToEntityItems(store);
  assert.deepEqual(conflicts, []);
  const bookings = byType(items, "BOOKING");
  assert.equal(bookings.length, 3);
  assert.ok(bookings.every((b) => /^BOOKING#.+#(10:00|13:00|16:00)$/.test(b.SK)));
  assert.ok(bookings.every((b) => b.GSI3PK.startsWith("VENDOR#")));
  const pool = byType(items, "POOL")[0];
  assert.equal(pool.totalBookings, 6);
  assert.match(pool.GSI1PK, new RegExp(`^POOL_DATE#${DEMO_DATE}#`));
  assert.equal(byType(items, "LEDGER").reduce((s, l) => s + l.feeShareInr, 0), 4500);
  assert.equal(byType(items, "ARTIST_CLAIM")[0].status, "confirmed");
  assert.ok(items.some((i) => i.PK.startsWith("EMAIL#salon@example.invalid")));
  assert.ok(items.some((i) => i.PK.startsWith("PHONE#") && i.SK === "LOCK"));
  assert.ok(items.some((i) => i.PK.startsWith("UTR#") && i.utrLast4 === "2345"));
  assert.ok(items.some((i) => i.GSI5PK === "QUEUE#pending_payout"));
  assert.ok(items.some((i) => i.GSI5PK === "QUEUE#pending_verification"));
  // Verification: approved artist = legacy case, steps not_recorded (never
  // fabricated passes); pending salon = pending case + pending steps.
  const cases = byType(items, "VERIFICATION");
  assert.equal(cases.length, 2);
  const steps = byType(items, "VERIFICATION_STEP");
  assert.ok(steps.some((s) => s.step === "penny_drop" && s.status === "not_recorded"));
  assert.ok(steps.some((s) => s.step === "penny_drop" && s.status === "not_applicable"));
  assert.ok(steps.some((s) => s.step === "call_video" && s.status === "pending"));
});

test("entity items never contain plain phone, UTR, password or token", () => {
  const { store } = richStore();
  const { items } = storeToEntityItems(store);
  const text = JSON.stringify(items);
  assert.ok(!text.includes("9811111111") && !text.includes("9822222222"));
  assert.ok(!text.includes("TESTUTR12345"));
  assert.ok(!text.includes("test-password"));
  const user = byType(items, "USER")[0];
  assert.ok(user.phoneHash && user.phoneMasked.endsWith("1111"));
  assert.ok(user.password.salt && user.password.digest);
});

test("round trip rebuilds pool 6/6, users, payments; reconciliation passes", () => {
  const { store } = richStore();
  const { items } = storeToEntityItems(store);
  const rebuilt = entityItemsToStore(items);
  assert.equal(rebuilt.users.size, 2);
  const pool = [...rebuilt.pools.values()][0];
  assert.equal(pool.bookings.reduce((s, b) => s + b.count, 0), 6);
  assert.equal(pool.assignment.phase, "CONFIRMED");
  assert.equal(rebuilt.payments[0].utr, null);
  assert.ok(rebuilt.payments[0].utrHash);
  const report = reconcileEntityMigration(store, items);
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => !c.ok)));
  assert.equal(report.checks.length, 16);
});

test("duplicate email/phone/UTR surface as conflicts, never silent overwrite", () => {
  const { store } = richStore();
  const [first] = store.users.values();
  store.users.set("user-dup", { ...first, id: "user-dup" });
  store.payments.push({ id: "pay-dup", poolId: "x", vendorId: "y", amount: 1500,
    provider: "manual_upi", status: "paid_manual_upi", utr: "TESTUTR12345",
    createdAt: new Date().toISOString() });
  const { conflicts } = storeToEntityItems(store);
  const types = conflicts.map((c) => c.type);
  assert.ok(types.includes("duplicate_email_lock"));
  assert.ok(types.includes("duplicate_phone_lock"));
  assert.ok(types.includes("duplicate_utr_lock"));
});

test("same salon two slots kept; OTP purpose separated; expired rows skipped", () => {
  const api = createApi({ mode: "test", scope: "production", env: {} });
  api.handle("POST", "/api/seed", {}, {});
  const store = api.store;
  const pool = [...store.pools.values()][0];
  pool.bookings.push({ ...pool.bookings[0], slot: "16:00", startTime: "16:00", endTime: "18:00" });
  const now = Date.now();
  store.otps.set("email|a@example.invalid|login", { channel: "email", purpose: "login",
    identity: "a@example.invalid", salt: "s1", codeHash: "h1", sentAt: now,
    expiresAt: now + 300e3, attempts: 0, history: [] });
  store.otps.set("email|a@example.invalid|register", { channel: "email", purpose: "register",
    identity: "a@example.invalid", salt: "s2", codeHash: "h2", sentAt: now,
    expiresAt: now + 300e3, attempts: 0, history: [] });
  store.otps.set("email|old@example.invalid|login", { channel: "email", purpose: "login",
    identity: "old@example.invalid", salt: "s3", codeHash: "h3", sentAt: now - 600e3,
    expiresAt: now - 300e3, attempts: 0, history: [] });
  store.sessions.set("expiredhash", { userId: "u1", createdAt: new Date(now - 9e8).toISOString(),
    expiresAt: new Date(now - 1000).toISOString() });
  const { items, skipped } = storeToEntityItems(store);
  const salonA = byType(items, "BOOKING").filter((b) => b.vendorId === "demo-salon-a");
  assert.deepEqual(salonA.map((b) => b.slot).sort(), ["10:00", "16:00"]);
  const otps = byType(items, "OTP");
  assert.equal(otps.length, 2);
  assert.ok(otps.some((o) => o.PK.endsWith("#login")));
  assert.ok(otps.some((o) => o.PK.endsWith("#register")));
  assert.ok(otps.every((o) => typeof o.expiresAt === "number"));
  assert.equal(skipped.expiredOtps, 1);
  assert.equal(skipped.expiredSessions, 1);
});

test("DynamoDB marshalling round-trips V3 items", () => {
  const { store } = richStore();
  const { items } = storeToEntityItems(store);
  for (const item of items) {
    const back = unmarshallItem(marshallItem(item));
    assert.equal(back.PK, item.PK);
    assert.equal(back.SK, item.SK);
    assert.equal(back.entityType, item.entityType);
  }
  assert.match(entityChecksum(items), /^[0-9a-f]{64}$/);
});

test("migration backup checksum verifies and tampering is refused", () => {
  const { store } = richStore();
  const backup = migrationBackup(store);
  assert.equal(verifyMigrationBackup(backup), true);
  assert.throws(() => verifyMigrationBackup({ ...backup, snapshot: backup.snapshot + " " }),
    /checksum mismatch/);
});

// In-memory persistence implementing snapshot + entity interfaces.
function fakePersistence() {
  const state = { snapshot: null, version: 0, entities: null, entityVersion: null,
    snapshotSaves: 0, entitySaves: 0 };
  return { state,
    async load() { return state.snapshot ? { payload: state.snapshot, version: state.version } : null; },
    async save(payload, expected) {
      if ((expected ?? null) !== (state.snapshot ? state.version : null)) {
        const e = new Error("conflict"); e.name = "ConditionalCheckFailedException"; throw e;
      }
      state.snapshot = payload; state.version += 1; state.snapshotSaves++;
    },
    async loadEntities() {
      return state.entities ? { items: state.entities, version: state.entityVersion } : null;
    },
    async saveEntities(items, expected) {
      if ((expected ?? null) !== state.entityVersion) {
        const e = new Error("conflict"); e.name = "ConditionalCheckFailedException"; throw e;
      }
      state.entities = items;
      state.entityVersion = (state.entityVersion || 0) + 1;
      state.entitySaves++;
      return { version: state.entityVersion };
    },
    async saveBackup() { return "fake://backup"; } };
}
const registerEvent = (email, phone) => ({
  requestContext: { http: { method: "POST" } }, rawPath: "/api/auth/register",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ role: "salon", name: "Mode Salon", email, phone,
    password: "mode-password-1", area: "Sector 12", shopName: "Mode Salon",
    dayRate: 6000, proofLink: "https://www.instagram.com/mode-salon" }) });

test("Lambda dual mode: snapshot source of truth + entity rows written", async () => {
  const persistence = fakePersistence();
  const handler = createHandler({ persistence, env: { STORAGE_MODE: "dual" } });
  const out = await handler(registerEvent("dual@example.invalid", "9833333333"));
  assert.equal(out.statusCode, 201, out.body);
  assert.ok(persistence.state.snapshotSaves >= 1);
  assert.ok(persistence.state.entitySaves >= 1);
  assert.ok(persistence.state.entities.some((i) => i.entityType === "USER"));
  assert.ok(persistence.state.entities.some((i) => i.entityType === "VERIFICATION"));
});

test("Lambda entity mode: register then login reads back from entity rows", async () => {
  const persistence = fakePersistence();
  const handler = createHandler({ persistence, env: { STORAGE_MODE: "entity" } });
  const registered = await handler(registerEvent("entity@example.invalid", "9844444444"));
  assert.equal(registered.statusCode, 201, registered.body);
  assert.equal(persistence.state.snapshotSaves, 0);
  assert.ok(persistence.state.entitySaves >= 1);
  const login = await handler({
    requestContext: { http: { method: "POST" } }, rawPath: "/api/auth/login",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "entity@example.invalid", password: "mode-password-1" }) });
  assert.equal(login.statusCode, 200, login.body);
  assert.ok(JSON.parse(login.body).token);
  // Duplicate phone still blocked after entity reload (hash comparison).
  const dup = await handler(registerEvent("entity2@example.invalid", "9844444444"));
  assert.equal(dup.statusCode, 422, dup.body);
});

test("Lambda snapshot mode unchanged: no entity writes by default", async () => {
  const persistence = fakePersistence();
  const handler = createHandler({ persistence, env: {} });
  const out = await handler(registerEvent("snap@example.invalid", "9855555555"));
  assert.equal(out.statusCode, 201, out.body);
  assert.equal(persistence.state.entitySaves, 0);
  assert.ok(persistence.state.snapshotSaves >= 1);
});
