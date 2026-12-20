// Gate test — run ONLY with Akshat approval (creates/uses test table, negligible cost).
// Usage: TABLE_NAME=MuhuratOverflowTest AWS_REGION=ap-southeast-2 node scripts/aws-concurrency-test.mjs
// TODO before Mehndi enable: Dynamo adapter implementing get/queryIndex/transact
// via GetItem/Query(ConsistentRead)/TransactWriteItems, then parallel reserve
// asserting exactly one success. Refuses to run without explicit env.
if (!process.env.TABLE_NAME || process.env.CONFIRM_AWS_TEST !== "1") {
  console.error("Refusing: set TABLE_NAME and CONFIRM_AWS_TEST=1 with owner approval."); process.exit(2);
}
console.error("Adapter wiring pending — do not enable Mehndi until this passes."); process.exit(2);
