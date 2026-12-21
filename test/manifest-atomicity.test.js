// Manifest-atomicity (saving-safety) tests: generation-keyed entity saves.
// Fake DynamoDB implements Get/BatchGet/BatchWrite/Put with the same
// condition semantics; failures and interleavings are injected directly.
import assert from "node:assert/strict";
import test from "node:test";
import { dynamoPersistence } from "../src/lambda.js";
import { entityChecksum, marshallItem } from "../src/entity-store.js";

const TABLE = "MuhuratOverflow";
class Cmd { constructor(input) { this.input = input; } }
const sdk = {
  GetItemCommand: class extends Cmd {},
  BatchGetItemCommand: class extends Cmd {},
  BatchWriteItemCommand: class extends Cmd {},
  PutItemCommand: class extends Cmd {},
  ScanCommand: class extends Cmd {},
};
const keyOf = (item) => `${item.PK.S}\n${item.SK.S}`;

function fakeDb() {
  const rows = new Map();
  const db = { rows, failBatchWriteOnCall: -1, batchWriteCalls: 0,
    async send(cmd) {
      const input = cmd.input;
      if (cmd instanceof sdk.GetItemCommand)
        return { Item: rows.get(keyOf(input.Key)) };
      if (cmd instanceof sdk.BatchGetItemCommand) {
        const keys = input.RequestItems[TABLE].Keys;
        return { Responses: { [TABLE]: keys.map((k) => rows.get(keyOf(k))).filter(Boolean) },
          UnprocessedKeys: {} };
      }
      if (cmd instanceof sdk.BatchWriteItemCommand) {
        db.batchWriteCalls++;
        if (db.batchWriteCalls === db.failBatchWriteOnCall)
          throw new Error("injected BatchWrite failure");
        for (const req of input.RequestItems[TABLE]) {
          if (req.PutRequest) rows.set(keyOf(req.PutRequest.Item), req.PutRequest.Item);
          if (req.DeleteRequest) rows.delete(keyOf(req.DeleteRequest.Key));
        }
        return { UnprocessedItems: {} };
      }
      if (cmd instanceof sdk.PutItemCommand) {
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
      if (cmd instanceof sdk.ScanCommand)
        return { Items: [...rows.values()].filter((r) => r.SK.S.startsWith("GEN#")) };
      throw new Error("unknown command");
    } };
  return db;
}
const persistence = (db) => dynamoPersistence(TABLE, null, "production", { sdk, db });
const item = (id, value) => ({ PK: `USER#${id}`, SK: "PROFILE", entityType: "USER", id, value });
const many = (n, tag) => Array.from({ length: n }, (_, i) => item(`u${i}`, `${tag}-${i}`));

test("save then load round-trips logical keys; delete honoured by absence", async () => {
  const db = fakeDb(); const p = persistence(db);
  await p.saveEntities([item("a", 1), item("b", 2)], null);
  let loaded = await p.loadEntities();
  assert.equal(loaded.version, 1);
  assert.deepEqual(loaded.items.map((i) => [i.PK, i.SK, i.value]).sort(),
    [["USER#a", "PROFILE", 1], ["USER#b", "PROFILE", 2]]);
  assert.ok(loaded.items.every((i) => !i.genId && !i.origPK));
  await p.saveEntities([item("a", 10)], 1); // b deleted
  loaded = await p.loadEntities();
  assert.equal(loaded.version, 2);
  assert.deepEqual(loaded.items.map((i) => [i.id, i.value]), [["a", 10]]);
  // Old generation rows cleaned up: only manifest + 1 live row remain.
  assert.equal(db.rows.size, 2);
});

test("midway BatchWrite failure leaves old complete version readable", async () => {
  const db = fakeDb(); const p = persistence(db);
  await p.saveEntities(many(30, "old"), null);
  db.failBatchWriteOnCall = db.batchWriteCalls + 2; // 2nd batch of next save
  await assert.rejects(() => p.saveEntities(many(30, "new"), 1), /injected/);
  const loaded = await p.loadEntities();
  assert.equal(loaded.version, 1);
  assert.ok(loaded.items.every((i) => String(i.value).startsWith("old-")));
});

test("concurrent saves: one wins, loser conflicts and cannot corrupt winner", async () => {
  const db = fakeDb(); const p = persistence(db);
  await p.saveEntities([item("a", "v1")], null);
  const results = await Promise.allSettled([
    p.saveEntities([item("a", "writer-1"), item("b", "writer-1")], 1),
    p.saveEntities([item("a", "writer-2")], 1),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const loser = results.find((r) => r.status === "rejected");
  assert.equal(loser.reason.name, "ConditionalCheckFailedException");
  const loaded = await p.loadEntities();
  assert.equal(loaded.version, 2);
  const values = new Set(loaded.items.map((i) => i.value));
  assert.equal(values.size, 1, "loaded state is one writer only, never a mix");
});

test("legacy manifest (pre-fix rows) loads, then migrates on next save", async () => {
  const db = fakeDb(); const p = persistence(db);
  const legacy = [item("a", 1)];
  for (const i of legacy) db.rows.set(`${i.PK}\n${i.SK}`, marshallItem(i));
  db.rows.set("ENTITY#production\nMANIFEST", marshallItem({
    PK: "ENTITY#production", SK: "MANIFEST", entityType: "ENTITY_MANIFEST",
    version: 7, checksum: entityChecksum(legacy), itemCount: 1,
    keys: ["USER#a\nPROFILE"] }));
  let loaded = await p.loadEntities();
  assert.equal(loaded.version, 7);
  assert.equal(loaded.items[0].value, 1);
  await p.saveEntities([item("a", 2)], 7);
  loaded = await p.loadEntities();
  assert.equal(loaded.version, 8);
  assert.equal(loaded.items[0].value, 2);
  assert.equal(db.rows.has("USER#a\nPROFILE"), false, "legacy row cleaned after switch");
});

test("tampered generation row fails checksum instead of serving half state", async () => {
  const db = fakeDb(); const p = persistence(db);
  await p.saveEntities([item("a", 1)], null);
  const genKey = [...db.rows.keys()].find((k) => k.includes("GEN#"));
  db.rows.get(genKey).value = { N: "999" };
  await assert.rejects(() => p.loadEntities(), /checksum mismatch/);
});

test("checksum canonical: attribute order does not matter (DynamoDB round-trip)", async () => {
  const a = [{ PK: "USER#a", SK: "PROFILE", value: 1, nested: { b: 2, a: 1 } }];
  const b = [{ nested: { a: 1, b: 2 }, value: 1, SK: "PROFILE", PK: "USER#a" }];
  assert.equal(entityChecksum(a), entityChecksum(b));
  // Simulate DynamoDB returning attributes in different order on load.
  const db = fakeDb(); const p = persistence(db);
  await p.saveEntities([item("a", 1)], null);
  const genKey = [...db.rows.keys()].find((k) => k.includes("GEN#"));
  db.rows.set(genKey, Object.fromEntries(Object.entries(db.rows.get(genKey)).reverse()));
  const loaded = await p.loadEntities();
  assert.equal(loaded.items[0].value, 1);
});

test("gen-v1 manifest with pre-canonical checksum recovers if generation complete", async () => {
  const db = fakeDb(); const p = persistence(db);
  await p.saveEntities([item("a", 1)], null);
  const manifest = db.rows.get("ENTITY#production\nMANIFEST");
  manifest.format = { S: "gen-v1" };
  manifest.checksum = { S: "0".repeat(64) }; // pre-canonical checksum
  const loaded = await p.loadEntities();
  assert.equal(loaded.items[0].value, 1);
  await p.saveEntities([item("a", 2)], loaded.version); // writes gen-v2
  assert.equal(db.rows.get("ENTITY#production\nMANIFEST").format.S, "gen-v2");
});

test("duplicate logical keys rejected before any write", async () => {
  const db = fakeDb(); const p = persistence(db);
  await assert.rejects(() => p.saveEntities([item("a", 1), item("a", 2)], null),
    /duplicate item keys/);
  assert.equal(db.rows.size, 0);
});

test("orphan sweep deletes only old unreferenced generation rows", async () => {
  const db = fakeDb(); const p = persistence(db);
  await p.saveEntities([item("a", 1)], null);
  const old = { ...item("ghost", 9), genId: "old-gen", genSavedAt: new Date(Date.now() - 7200000).toISOString(), origPK: "USER#ghost", origSK: "PROFILE", SK: "GEN#old-gen#PROFILE" };
  const fresh = { ...old, genId: "new-gen", genSavedAt: new Date().toISOString(), SK: "GEN#new-gen#PROFILE" };
  db.rows.set("USER#ghost\nGEN#old-gen#PROFILE", marshallItem(old));
  db.rows.set("USER#ghost\nGEN#new-gen#PROFILE", marshallItem(fresh));
  const out = await p.sweepOrphanGenerations();
  assert.equal(out.deleted, 1);
  assert.equal(db.rows.has("USER#ghost\nGEN#old-gen#PROFILE"), false);
  assert.equal(db.rows.has("USER#ghost\nGEN#new-gen#PROFILE"), true, "fresh/in-flight kept");
  const loaded = await p.loadEntities();
  assert.equal(loaded.items[0].value, 1, "live generation untouched");
});
