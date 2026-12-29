// Real DynamoDB concurrency gate (V2.1 AWS-CONC-01..03), flag OFF.
// Creates tiny on-demand test table (negligible cost), parallel tests, deletes unless KEEP_TEST_TABLE=1.
// Usage: CONFIRM_AWS_TEST=1 AWS_REGION=ap-southeast-2 node scripts/aws-concurrency-check.mjs
if (process.env.CONFIRM_AWS_TEST !== "1") { console.error("Refusing: set CONFIRM_AWS_TEST=1 with owner approval."); process.exit(2); }
const region = process.env.AWS_REGION || "ap-southeast-2";
const table = process.env.TABLE_NAME || "MuhuratOverflowTest";
if (table === "MuhuratOverflow") { console.error("Refusing production table"); process.exit(2); }
const sdk = await import("@aws-sdk/client-dynamodb");
const endpoint = process.env.DYNAMODB_ENDPOINT; const db = new sdk.DynamoDBClient({ region, endpoint });
const { createReservationService } = await import("../src/reservation.js");
const { createDynamoReservationAdapter } = await import("../src/reservation-dynamo.js");
try {
  await db.send(new sdk.CreateTableCommand({ TableName: table, BillingMode: "PAY_PER_REQUEST",
    AttributeDefinitions: [{ AttributeName: "PK", AttributeType: "S" }, { AttributeName: "SK", AttributeType: "S" }],
    KeySchema: [{ AttributeName: "PK", KeyType: "HASH" }, { AttributeName: "SK", KeyType: "RANGE" }],
    Tags: [{ Key: "project", Value: "muhurat-overflow-test" }] }));
  console.log("created", table);
} catch (e) { if (e.name !== "ResourceInUseException") throw e; console.log("exists", table); }
for (let i = 0; i < 30; i++) {
  const d = await db.send(new sdk.DescribeTableCommand({ TableName: table }));
  if (d.Table.TableStatus === "ACTIVE") break;
  await new Promise(r => setTimeout(r, 2000));
}
const adapter = createDynamoReservationAdapter(sdk, db, table);
const svc = createReservationService(adapter);
const run = Date.now();
for (const id of ["a1", "a2"])
  await adapter.transact([{ type: "put", PK: `RESOURCE#${run}-${id}`, SK: "META", item: { resourceType: "ARTIST", status: "ACTIVE", verified: true } }]);
await adapter.transact([{ type: "put", PK: `RESOURCE#${run}-team`, SK: "META",
  item: { resourceType: "TEAM", memberResourceIds: [`${run}-a1`, `${run}-a2`], status: "ACTIVE", verified: true } }]);
const T = Date.parse("2027-01-25T04:30:00Z");
const rs = await Promise.allSettled(Array.from({ length: 20 }, (_, i) =>
  svc.reserve({ resourceIds: [`${run}-a1`], startAt: T, endAt: T + 3600e3, idempotencyKey: `${run}-k${i}`, bookingRef: "b" + i })));
const ok = rs.filter(r => r.status === "fulfilled");
console.log("parallel overlap: success", ok.length, "conflict", rs.length - ok.length);
if (ok.length !== 1) throw new Error("FAIL AWS-CONC-01 exactly one must succeed");
let teamFailed = false;
try { await svc.reserve({ resourceIds: [`${run}-team`], startAt: T, endAt: T + 3600e3, idempotencyKey: `${run}-team` }); } catch { teamFailed = true; }
const a2idx = await adapter.queryIndex(`${run}-a2`, "2027-01-25");
console.log("team conflict failed:", teamFailed, "a2 index rows:", a2idx.length);
if (!teamFailed || a2idx.length !== 0) throw new Error("FAIL AWS-CONC-02 team all-or-nothing");
const win = rs.findIndex(r => r.status === "fulfilled");
const dup = await svc.reserve({ resourceIds: [`${run}-a1`], startAt: T, endAt: T + 3600e3, idempotencyKey: `${run}-k${win}`, bookingRef: "b" + win });
console.log("idempotent duplicate:", dup.duplicate === true);
if (!dup.duplicate) throw new Error("FAIL idempotency");
console.log("AWS-CONC PASS");
if (process.env.KEEP_TEST_TABLE !== "1") { await db.send(new sdk.DeleteTableCommand({ TableName: table })); console.log("deleted test table", table); }
