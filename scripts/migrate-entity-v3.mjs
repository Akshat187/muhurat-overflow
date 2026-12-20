// Muhurat Overflow — snapshot -> DynamoDB entity V3 migration.
//
// Dry run is the default and touches no AWS account:
//   node scripts/migrate-entity-v3.mjs --input <backup-or-snapshot.json> --out <dir>
//   node scripts/migrate-entity-v3.mjs --seed-demo --out <dir>
//
// It writes, into --out:
//   backup.json          verified snapshot backup (checksum + restore-check)
//   entity-items.json    V3 items that would be written
//   reconciliation.json  every V3 reconciliation check + conflicts
//   report.md            human-readable summary
//
// --apply writes to DynamoDB and is deliberately hard to trigger: it needs
// ENTITY_MIGRATION_APPROVED=1, TABLE_NAME set, a passing reconciliation and
// zero conflicts. It backfills with conditional puts (attribute_not_exists)
// so re-running never overwrites existing entity rows. Do not run --apply
// without Akshat's approval + GSI/TTL cost check (docs/entity-storage-v3.md).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createApi } from "../src/api.js";
import { restoreStore } from "../src/persistence.js";
import { entityChecksum, marshallItem, migrationBackup, reconcileEntityMigration,
  storeToEntityItems, verifyMigrationBackup } from "../src/entity-store.js";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback = null) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const outDir = value("--out", "../migration-output-entity-v3");
const apply = flag("--apply");

// Synthetic rich fixture for a local dry run only. Fake accounts, demo pool,
// no real user data, no real money. Real migration must use --input with a
// production backup export instead.
function seedDemoStore() {
  const api = createApi({ mode: "migration-fixture", scope: "production", env: {} });
  api.handle("POST", "/api/seed", {}, {});
  api.handle("POST", "/api/bookings",
    { vendorId: "demo-salon-c", date: "2026-12-25", area: "Sector 12",
      category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 }, {});
  api.handle("POST", "/api/accept", { poolId: "2026-12-25|sector 12|party-makeup", artistId: "priya" }, {});
  api.handle("POST", "/api/pay-simulation",
    { poolId: "2026-12-25|sector 12|party-makeup", vendorId: "demo-salon-a" }, {});
  const salon = api.handle("POST", "/api/auth/register",
    { role: "salon", name: "Fixture Salon Owner", email: "fixture-salon@example.invalid",
      phone: "9811111111", password: "fixture-password-1", area: "Sector 12",
      shopName: "Fixture Salon", dayRate: 6000,
      proofLink: "https://www.instagram.com/fixture-salon" }, {});
  const artist = api.handle("POST", "/api/auth/register",
    { role: "artist", name: "Fixture Artist", email: "fixture-artist@example.invalid",
      phone: "9822222222", password: "fixture-password-2", area: "Sector 12",
      shopName: "Fixture Artist Studio", dayRate: 4500,
      proofLink: "https://www.instagram.com/fixture-artist" }, {});
  const store = api.store;
  // Fixture-only: mark the artist approved so legacy verification rows show
  // the approved/not_recorded path; salon stays pending (queue path).
  const artistVendor = store.vendors.get(artist.body.user.vendorId);
  if (artistVendor) { artistVendor.status = "approved"; artistVendor.reviewedBy = "fixture-admin"; }
  store.payments.push({ id: "pay-fixture-1", poolId: "2026-12-25|sector 12|party-makeup",
    vendorId: salon.body.user.vendorId, vendor: "Fixture Salon", amount: 1500,
    amountPaise: 150000, currency: "INR", provider: "manual_upi",
    status: "paid_manual_upi", utr: "FIXTUREUTR1234", proofLink: null,
    createdAt: new Date().toISOString(), createdBy: salon.body.user.id,
    paidAt: new Date().toISOString(), reviewedBy: "fixture-admin" });
  store.payouts.push({ id: "payout-fixture-1", paymentId: "pay-fixture-1",
    poolId: "2026-12-25|sector 12|party-makeup", artistId: artist.body.user.id,
    artistName: "Fixture Artist", amount: 1500, status: "pending_manual_payout",
    createdAt: new Date().toISOString() });
  return store;
}

async function loadInputStore() {
  if (flag("--seed-demo")) return { store: seedDemoStore(), source: "seed-demo fixture (synthetic)" };
  const input = value("--input");
  if (!input) throw new Error("Pass --input <backup-or-snapshot.json> or --seed-demo");
  const parsed = JSON.parse(await readFile(input, "utf8"));
  if (parsed?.format === "muhurat-overflow-backup-v1") {
    verifyMigrationBackup(parsed);
    return { store: restoreStore(parsed.snapshot), source: `backup file ${input}` };
  }
  return { store: restoreStore(parsed.snapshot || parsed), source: `snapshot file ${input}` };
}

async function applyToDynamo(items) {
  if (process.env.ENTITY_MIGRATION_APPROVED !== "1")
    throw new Error("Refusing --apply: set ENTITY_MIGRATION_APPROVED=1 only after Akshat approves the AWS change");
  const tableName = process.env.TABLE_NAME;
  if (!tableName) throw new Error("Refusing --apply: TABLE_NAME is not set");
  const sdk = await import("@aws-sdk/client-dynamodb");
  const db = new sdk.DynamoDBClient({});
  for (let i = 0; i < items.length; i += 100) {
    const chunk = items.slice(i, i + 100);
    await db.send(new sdk.TransactWriteItemsCommand({
      TransactItems: chunk.map((item) => ({ Put: {
        TableName: tableName, Item: marshallItem(item),
        ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
      } })),
    }));
    console.log(`applied ${Math.min(i + 100, items.length)}/${items.length} items`);
  }
  await db.send(new sdk.PutItemCommand({
    TableName: tableName,
    Item: marshallItem({ PK: "ENTITY#production", SK: "MANIFEST",
      entityType: "ENTITY_MANIFEST", version: 1, checksum: entityChecksum(items),
      itemCount: items.length, keys: items.map((i) => `${i.PK}\n${i.SK}`),
      updatedAt: new Date().toISOString() }),
    ConditionExpression: "attribute_not_exists(PK)",
  }));
}

const { store, source } = await loadInputStore();
const backup = migrationBackup(store, { exportedBy: "entity-v3-migration" });
verifyMigrationBackup(backup);
const { items, conflicts, skipped } = storeToEntityItems(store, { scope: "production" });
const reconciliation = reconcileEntityMigration(store, items);
const checksum = entityChecksum(items);

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, "backup.json"), JSON.stringify(backup, null, 2));
await writeFile(join(outDir, "entity-items.json"), JSON.stringify(items, null, 2));
await writeFile(join(outDir, "reconciliation.json"),
  JSON.stringify({ source, checksum, conflicts, skipped, reconciliation }, null, 2));
const report = [
  "# Muhurat entity V3 migration — dry run report",
  "",
  `- Source: ${source}`,
  `- Mode: ${apply ? "APPLY (guarded)" : "dry run — no AWS account touched"}`,
  `- Backup: backup.json, checksum ${backup.checksumSha256.slice(0, 16)}…, restore-check passed`,
  `- Entity items: ${items.length}, checksum ${checksum.slice(0, 16)}…`,
  `- Conflicts: ${conflicts.length}${conflicts.length ? " — resolve before cutover" : ""}`,
  `- Skipped expired: ${skipped.expiredSessions} sessions, ${skipped.expiredOtps} OTPs`,
  `- Reconciliation: ${reconciliation.ok ? "ALL CHECKS PASS" : "FAILED — do not cut over"}`,
  "",
  "## Checks",
  ...reconciliation.checks.map((c) => `- ${c.ok ? "PASS" : "FAIL"} ${c.name} — ${c.detail}`),
  "",
  "## Honest limits",
  "- Snapshot stays source of truth until STORAGE_MODE is flipped with approval.",
  "- Plain phone/UTR are not in entity items (hash + last-4 only).",
  "- Legacy verification steps are not_recorded, never fabricated passes.",
  "- GSI/TTL table changes still need Akshat approval + cost check.",
  "",
].join("\n");
await writeFile(join(outDir, "report.md"), report);
console.log(report);

if (!reconciliation.ok || conflicts.length) {
  console.error("Migration blocked: reconciliation failed or conflicts exist.");
  process.exit(1);
}
if (apply) {
  await applyToDynamo(items);
  console.log("Entity backfill applied. Snapshot item left untouched as rollback.");
} else {
  console.log(`Dry run complete. Files in ${outDir}. No AWS account was touched.`);
}
