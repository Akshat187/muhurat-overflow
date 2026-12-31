// DynamoDB Local atomicity evidence for PR #14 (Step 2 manual-UPI deadline).
//
// test/pr14-production-atomicity.test.js proves the handler logic against a
// fake conditional persistence. This file proves the same invariants against
// a REAL DynamoDB engine (DynamoDB Local): real ConditionExpression
// evaluation, real ConditionalCheckFailedException /
// TransactionCanceledException, real BatchWrite/BatchGet marshalling and the
// real manifest conditional switch. No fake can prove those.
//
// Zero new dependencies: the repo ships with no npm deps (AWS SDK v3 comes
// from the Lambda runtime), so this test speaks the DynamoDB JSON API over
// HTTP directly and injects it through the existing { sdk, db } seam in
// dynamoPersistence()/createHandler(). Command stubs carry the same input
// shape the SDK commands do; only the transport differs.
//
// Run it (CI does this in the `dynamodb-local` job):
//   docker run -p 8000:8000 amazon/dynamodb-local
//   DYNAMODB_LOCAL_ENDPOINT=http://localhost:8000 \
//     node --test test/dynamodb-local-atomicity.test.js
// Without DYNAMODB_LOCAL_ENDPOINT every test here is skipped, so the normal
// `npm test` suite stays hermetic. When the endpoint IS set, an unreachable
// or broken DynamoDB Local fails the tests instead of skipping.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApi, DEMO_DATE } from "../src/api.js";
import { createHandler, dynamoPersistence } from "../src/lambda.js";
import { submitManualUpiProof } from "../src/production.js";
import { approveRevisedFee, commitShare, addBooking, respondAssignment } from "../src/rules.js";
import { storeToEntityItems, entityItemsToStore } from "../src/entity-store.js";
import { completionReceiptRef } from "../src/city-pricing-commission.js";

const ENDPOINT = process.env.DYNAMODB_LOCAL_ENDPOINT || "";
const skip = ENDPOINT ? false : "DYNAMODB_LOCAL_ENDPOINT not set (DynamoDB Local not running)";

// --- Minimal DynamoDB JSON-API client with the SDK command shape ---------
class Command { constructor(input) { this.input = input; } }
const sdk = Object.fromEntries(
  ["GetItem", "PutItem", "UpdateItem", "DeleteItem", "BatchGetItem",
   "BatchWriteItem", "Query", "Scan", "TransactWriteItems",
   "CreateTable", "DescribeTable", "DeleteTable"]
    .map((op) => [`${op}Command`, class extends Command {
      constructor(input) { super(input); this.op = op; }
    }]));

async function dynamo(op, input) {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/x-amz-json-1.0",
      "x-amz-target": `DynamoDB_20120810.${op}`,
      // DynamoDB Local accepts any well-formed Authorization header.
      authorization: "AWS4-HMAC-SHA256 Credential=local/20260101/ap-southeast-2/dynamodb/aws4_request, SignedHeaders=host, Signature=local",
    },
    body: JSON.stringify(input),
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const e = new Error(body.message || body.Message || `${op} failed (${res.status})`);
    e.name = String(body.__type || "DynamoDBError").split("#").pop();
    e.$metadata = { httpStatusCode: res.status };
    throw e;
  }
  return body;
}
const db = { send: (command) => dynamo(command.op, command.input) };
const injected = { sdk, db };

// Fresh table per test: same PK/SK key schema as infra/template.yaml.
async function makeTable(t) {
  const tableName = `MuhuratAtomicity-${randomUUID().slice(0, 8)}`;
  await dynamo("CreateTable", {
    TableName: tableName,
    AttributeDefinitions: [
      { AttributeName: "PK", AttributeType: "S" },
      { AttributeName: "SK", AttributeType: "S" },
    ],
    KeySchema: [
      { AttributeName: "PK", KeyType: "HASH" },
      { AttributeName: "SK", KeyType: "RANGE" },
    ],
    BillingMode: "PAY_PER_REQUEST",
  });
  for (let i = 0; i < 50; i++) {
    const { Table } = await dynamo("DescribeTable", { TableName: tableName });
    if (Table.TableStatus === "ACTIVE") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  t.after(() => dynamo("DeleteTable", { TableName: tableName }).catch(() => {}));
  return tableName;
}

// --- Seeded confirmed pool + pending manual-UPI proof (as in PR #14 test) -
const env = { MANUAL_UPI_ID: "test-pilot@upi", MANUAL_UPI_PAYEE_NAME: "Test Only", MUHURAT_ENV: "development", FEATURE_DEMO: "1", FEATURE_MANUAL_UPI: "1", ADMIN_BOOTSTRAP_SECRET: "ddb-test-bootstrap" };
const admin = { id: "admin-ddb-local", role: "admin" };
const dayMs = 24 * 3600e3;
const submitAt = new Date(new Date(DEMO_DATE + "T00:00:00Z").getTime() - 10 * dayMs);

function seededState({ expired = false } = {}) {
  const api = createApi({ env });
  const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
  commitShare(api.store, poolId, "demo-salon-a", { customerConsent: true });
  addBooking(api.store, {
    vendorId: "demo-salon-c", vendor: "Salon C (demo)", date: DEMO_DATE,
    area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000,
  }, "ddb-local-c");
  respondAssignment(api.store, poolId, "priya", false);
  for (const v of ["demo-salon-a", "demo-salon-b", "demo-salon-c"])
    approveRevisedFee(api.store, poolId, v);
  respondAssignment(api.store, poolId, "neha", true);
  const pool = api.store.pools.get(poolId);
  assert.equal(pool.status, "confirmed");
  // Real artist fixture with consented payout UPI: explicit-env manual UPI
  // is artist-direct and must resolve this artist, never a platform UPI.
  let artistUser = api.handle("POST", "/api/auth/register", {
    role: "artist", name: "Neha Artist", email: "ddb-local-artist@test.in", phone: "9811111142",
    area: "Sector 12", password: "password1234", shopName: "Neha Artist",
    proofLink: "https://instagram.com/nehaartist", listingConsent: true, dayRate: 4800,
  });
  assert.equal(artistUser.status, 201, JSON.stringify(artistUser.body));
  artistUser = artistUser.body;
  assert.ok(artistUser.token);
  const artistVendor = api.store.vendors.get(artistUser.user.vendorId);
  Object.assign(artistVendor, { demo: false, status: "approved",
    payoutUpiId: "nehaartist@okbank", payoutPayeeName: "Neha Artist",
    payoutUpiConsentAt: submitAt.toISOString(), payoutUpiUpdatedAt: submitAt.toISOString() });
  pool.assignment.artist = { ...pool.assignment.artist, id: artistUser.user.id,
    vendorId: artistVendor.id, name: "Neha Artist" };
  // The real artist above replaces demo "neha" in this fixture. Record the
  // demo alias as already rejected, otherwise cancelling the real Neha
  // re-invites demo "neha" as her own backup: the pool then stays assigned
  // with the proof still pending instead of going unfilled/refund_pending,
  // which made the artist-cancel race outcome depend on who saved first.
  pool.assignment.rejectedBy = [...new Set([...(pool.assignment.rejectedBy || []), "neha"])];
  const share = pool.assignment.split.find((x) => x.vendorId === "demo-salon-a");
  // PR14 seeded proof exercises the legacy pilot admin-verify/payout path;
  // the artist-direct explicit-env path is covered separately below.
  const payment = submitManualUpiProof(api.store, admin, {
    poolId, vendorId: "demo-salon-a", amount: share.feeShare, amountPaise: share.feeShare * 100, utr: "DDBLOCALUTR12345",
  }, { MANUAL_UPI_ID: env.MANUAL_UPI_ID, MANUAL_UPI_PAYEE_NAME: env.MANUAL_UPI_PAYEE_NAME }, submitAt);
  if (expired) payment.verificationDeadlineAt = new Date(Date.now() - 3600e3).toISOString();
  const adminUser = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "Admin", email: "ddb-local-admin@test.in", phone: "9811111141",
    area: "Madhapur", password: "password1234", bootstrapSecret: "ddb-test-bootstrap",
  }).body;
  assert.ok(adminUser.token);
  return { api, pool, payment, auth: { authorization: `Bearer ${adminUser.token}` },
    artistAuth: { authorization: `Bearer ${artistUser.token}` },
    artistId: artistUser.user.id, artistVendorId: artistVendor.id };
}

const review = (handler, paymentId, auth, decision = "verify") => handler({
  rawPath: "/api/payments/manual-upi/review",
  requestContext: { http: { method: "POST", sourceIp: "127.0.0.1" } },
  headers: auth, body: JSON.stringify({ paymentId, decision }),
}).then((r) => ({ status: r.statusCode, body: JSON.parse(r.body) }));

// Two handler instances with SEPARATE persistence objects over one table:
// two warm Lambdas, no shared in-memory state. Only DynamoDB arbitrates.
const twoHandlers = (tableName, handlerEnv = env) => [1, 2].map(() => createHandler({
  persistence: dynamoPersistence(tableName, null, "production", injected),
  invokeBedrock: null, env: handlerEnv,
}));

test("dynamodb-local: conditional save race has exactly one winner (real ConditionExpression)", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const p1 = dynamoPersistence(tableName, null, "production", injected);
  const p2 = dynamoPersistence(tableName, null, "production", injected);
  // Create race: attribute_not_exists(PK) admits exactly one creator.
  const creates = await Promise.allSettled([p1.save("{}", null), p2.save("{}", null)]);
  assert.equal(creates.filter((r) => r.status === "fulfilled").length, 1);
  const createLoser = creates.find((r) => r.status === "rejected");
  assert.equal(createLoser.reason.name, "ConditionalCheckFailedException");
  // Version race: both writers expect version 1, exactly one lands version 2.
  const writes = await Promise.allSettled([
    p1.save(JSON.stringify({ writer: 1 }), 1),
    p2.save(JSON.stringify({ writer: 2 }), 1),
  ]);
  assert.equal(writes.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(writes.find((r) => r.status === "rejected").reason.name,
    "ConditionalCheckFailedException");
  const loaded = await p1.load();
  assert.equal(loaded.version, 2, "loser's write never landed");
});

test("dynamodb-local: concurrent Lambda verify persists exactly one payout", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const { api, payment, auth } = seededState();
  await dynamoPersistence(tableName, null, "production", injected).save(api.snapshot(), null);
  const [h1, h2] = twoHandlers(tableName);
  const results = await Promise.all([
    review(h1, payment.id, auth), review(h2, payment.id, auth),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(results.find((r) => r.status === 409).body.error, "NOT_PENDING");
  // Read back through a brand-new persistence object (fresh Lambda view).
  const loaded = await dynamoPersistence(tableName, null, "production", injected).load();
  const state = JSON.parse(loaded.payload);
  assert.equal(state.payments.find((p) => p.id === payment.id).status, "paid_manual_upi");
  assert.equal(state.payouts.filter((x) => x.paymentId === payment.id).length, 1);
  assert.equal(state.audit.filter((a) => a.action === "manual_upi_verified").length, 1);
  assert.equal(state.metrics.manualUpiVerified, 1);
  assert.equal(state.refunds.length, 0);
});

test("dynamodb-local: late review 409 expiry is persisted, one refund, no payout", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const { api, pool, payment, auth } = seededState({ expired: true });
  await dynamoPersistence(tableName, null, "production", injected).save(api.snapshot(), null);
  const [h1, h2] = twoHandlers(tableName);
  // Both Lambdas review the expired proof at once: expiry must happen once.
  const results = await Promise.all([
    review(h1, payment.id, auth), review(h2, payment.id, auth),
  ]);
  assert.deepEqual(results.map((r) => r.status), [409, 409]);
  assert.deepEqual(results.map((r) => r.body.error).sort(),
    ["NOT_PENDING", "VERIFICATION_DEADLINE_PASSED"]);
  const loaded = await dynamoPersistence(tableName, null, "production", injected).load();
  const state = JSON.parse(loaded.payload);
  const savedPayment = state.payments.find((p) => p.id === payment.id);
  assert.equal(savedPayment.status, "refund_pending");
  assert.equal(savedPayment.seatStatus, "released_refund_pending");
  assert.equal(new Map(state.pools).get(pool.id).status, "unfilled");
  assert.equal(state.refunds.filter((r) => r.paymentId === payment.id).length, 1);
  assert.equal(state.payouts.filter((x) => x.paymentId === payment.id).length, 0);
  assert.equal(state.audit.filter((a) => a.action === "manual_upi_verification_expired").length, 1);
});

test("dynamodb-local entity mode: manifest switch race persists exactly one payout", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const { api, payment, auth } = seededState();
  const { items } = storeToEntityItems(api.store, { scope: "production" });
  const seed = dynamoPersistence(tableName, null, "production", injected);
  await seed.saveEntities(items, null);
  const entityEnv = { ...env, STORAGE_MODE: "entity" };
  const [h1, h2] = twoHandlers(tableName, entityEnv);
  const results = await Promise.all([
    review(h1, payment.id, auth), review(h2, payment.id, auth),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  // Full round-trip: BatchGet + checksum verification inside loadEntities.
  const loaded = await dynamoPersistence(tableName, null, "production", injected).loadEntities();
  const store = entityItemsToStore(loaded.items);
  assert.equal(store.payments.find((p) => p.id === payment.id).status, "paid_manual_upi");
  assert.equal(store.payouts.filter((x) => x.paymentId === payment.id).length, 1);
  assert.equal(store.audit.filter((a) => a.action === "manual_upi_verified").length, 1);
  assert.equal(store.refunds.length, 0);
});

test("dynamodb-local: concurrent duplicate waitlist TransactWriteItems writes one lead + one lock", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const previousTable = process.env.TABLE_NAME;
  process.env.TABLE_NAME = tableName;
  t.after(() => {
    if (previousTable === undefined) delete process.env.TABLE_NAME;
    else process.env.TABLE_NAME = previousTable;
  });
  const handler = createHandler({
    waitlistDb: injected, invokeBedrock: null,
    env: { ...env, TABLE_NAME: tableName },
  });
  const submit = () => handler({
    rawPath: "/api/waitlist",
    requestContext: { http: { method: "POST", sourceIp: "127.0.0.1" } },
    headers: {},
    body: JSON.stringify({
      categoryId: "mehndi", name: "Atomicity Test",
      email: "atomicity-waitlist@test.in", area: "Madhapur", consent: true,
    }),
  }).then((r) => ({ status: r.statusCode, body: JSON.parse(r.body) }));
  const results = await Promise.all([submit(), submit(), submit()]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 201]);
  assert.equal(results.filter((r) => r.body.duplicate).length, 2);
  // All-or-nothing: exactly the winner's LEAD + LOCK rows exist, no partial
  // transaction from either loser.
  const scan = await dynamo("Scan", { TableName: tableName, ConsistentRead: true });
  assert.equal(scan.Items.length, 2);
  assert.deepEqual(scan.Items.map((i) => i.entityType.S).sort(),
    ["WAITLIST", "WAITLIST_LOCK"]);
});

// --- Remaining ChatGPT-required races (separate handlers, final DB state) -
async function loadState(tableName) {
  const loaded = await dynamoPersistence(tableName, null, "production", injected).load();
  return JSON.parse(loaded.payload);
}
const poolOf = (state, poolId) => new Map(state.pools).get(poolId);
const call = (handler, path, body, auth) => handler({
  rawPath: path,
  requestContext: { http: { method: "POST", sourceIp: "127.0.0.1" } },
  headers: auth, body: JSON.stringify(body),
}).then((r) => ({ status: r.statusCode, body: JSON.parse(r.body) }));

test("dynamodb-local: approval vs rejection race settles exactly one decision", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const { api, pool, payment, auth } = seededState();
  await dynamoPersistence(tableName, null, "production", injected).save(api.snapshot(), null);
  const [h1, h2] = twoHandlers(tableName);
  const results = await Promise.all([
    review(h1, payment.id, auth, "verify"),
    review(h2, payment.id, auth, "reject"),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(results.find((r) => r.status === 409).body.error, "NOT_PENDING");
  const state = await loadState(tableName);
  const saved = state.payments.find((p) => p.id === payment.id);
  const payouts = state.payouts.filter((x) => x.paymentId === payment.id);
  const refunds = state.refunds.filter((x) => x.paymentId === payment.id);
  const savedPool = poolOf(state, pool.id);
  assert.equal(savedPool.status, "confirmed");
  assert.equal(savedPool.assignment.split.reduce((s, x) => s + x.feeShare, 0),
    savedPool.assignment.guaranteeFee, "ledger split still sums to guarantee fee");
  assert.ok(Array.isArray(savedPool.ledger));
  if (saved.status === "paid_manual_upi") {
    assert.equal(payouts.length, 1); assert.equal(payouts[0].amount, payment.amount);
    assert.equal(state.metrics.manualUpiVerified, 1);
    assert.equal(state.metrics.manualUpiRejected, 0);
    assert.equal(state.audit.filter((a) => a.action === "manual_upi_verified").length, 1);
    assert.equal(state.audit.filter((a) => a.action === "manual_upi_rejected").length, 0);
  } else {
    assert.equal(saved.status, "manual_upi_rejected");
    assert.equal(payouts.length, 0);
    assert.equal(state.metrics.manualUpiVerified, 0);
    assert.equal(state.metrics.manualUpiRejected, 1);
    assert.equal(state.audit.filter((a) => a.action === "manual_upi_verified").length, 0);
    assert.equal(state.audit.filter((a) => a.action === "manual_upi_rejected").length, 1);
  }
  assert.equal(refunds.length, 0, "neither decision creates a refund");
});

test("dynamodb-local: scheduler expiry vs approval race expires once, no payout", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const { api, pool, payment, auth } = seededState({ expired: true });
  await dynamoPersistence(tableName, null, "production", injected).save(api.snapshot(), null);
  const [h1, h2] = twoHandlers(tableName);
  const [scheduled, approval] = await Promise.all([
    h1({ source: "muhurat.scheduler", time: new Date().toISOString() })
      .then((r) => ({ status: r.statusCode, body: JSON.parse(r.body) })),
    review(h2, payment.id, auth, "verify"),
  ]);
  assert.equal(scheduled.status, 200);
  assert.equal(approval.status, 409);
  assert.ok(["NOT_PENDING", "VERIFICATION_DEADLINE_PASSED"].includes(approval.body.error),
    approval.body.error);
  const state = await loadState(tableName);
  const saved = state.payments.find((p) => p.id === payment.id);
  assert.equal(saved.status, "refund_pending");
  assert.equal(saved.seatStatus, "released_refund_pending");
  const savedPool = poolOf(state, pool.id);
  assert.equal(savedPool.status, "unfilled");
  assert.deepEqual(savedPool.unfilledDetails.expiredUnverifiedPaymentIds, [payment.id]);
  assert.equal(savedPool.assignment.split.reduce((s, x) => s + x.feeShare, 0),
    savedPool.assignment.guaranteeFee);
  assert.ok(Array.isArray(savedPool.ledger));
  const refunds = state.refunds.filter((x) => x.paymentId === payment.id);
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].amount, payment.amount);
  assert.equal(refunds[0].amountPaise, payment.amountPaise);
  assert.equal(state.payouts.filter((x) => x.paymentId === payment.id).length, 0);
  assert.equal(state.metrics.manualUpiVerified, 0);
  assert.ok(state.audit.filter((a) => a.action === "manual_upi_verification_expired").length <= 1);
});

test("dynamodb-local: pool/share modification (artist cancel) vs stale approval", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const { api, pool, payment, auth, artistId } = seededState();
  await dynamoPersistence(tableName, null, "production", injected).save(api.snapshot(), null);
  const [h1, h2] = twoHandlers(tableName);
  const [approval, cancel] = await Promise.all([
    review(h1, payment.id, auth, "verify"),
    call(h2, "/api/assignments/artist-cancel",
      { poolId: pool.id, artistId, reason: "race_test" }, auth),
  ]);
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  const state = await loadState(tableName);
  const saved = state.payments.find((p) => p.id === payment.id);
  const savedPool = poolOf(state, pool.id);
  const payouts = state.payouts.filter((x) => x.paymentId === payment.id);
  assert.ok(Array.isArray(savedPool.ledger));
  // Deterministic invariant, whichever handler wins the conditional save:
  // Priya already rejected and Neha (real artist, demo alias recorded in
  // seededState) is the cancelling artist, so no backup remains. The pool
  // must end unfilled and the payment refund_pending exactly once — never
  // left manual_upi_pending_verification against a dead pool, and never
  // paid out to the withdrawn artist.
  assert.equal(savedPool.status, "unfilled", "artist cancel always lands, no backup left");
  assert.equal(saved.status, "refund_pending",
    "unfilled pool closes the payment refund-pending in both race orders");
  assert.equal(saved.seatStatus, "released_refund_pending");
  const refunds = state.refunds.filter((x) => x.paymentId === payment.id);
  assert.equal(refunds.length, 1, "exactly one refund record");
  assert.equal(refunds[0].status, "refund_pending");
  assert.equal(refunds[0].amount, payment.amount);
  assert.ok(payouts.every((x) => x.status !== "pending_manual_payout" &&
    x.status !== "paid_manual"), "no payable payout survives the cancel");
  if (approval.status === 200) {
    // Approval won the conditional save first; the retried cancel must then
    // block that payout instead of leaving it payable to the withdrawn artist.
    assert.equal(payouts.length, 1);
    assert.equal(payouts[0].amount, payment.amount);
    assert.equal(payouts[0].status, "cancelled_artist_withdrew");
    assert.equal(state.metrics.manualUpiVerified, 1);
  } else {
    // Cancel won first; the retried approval re-reads the modified pool and
    // must refuse instead of approving against the stale confirmed share.
    assert.equal(approval.status, 409);
    assert.ok(["NOT_PENDING", "POOL_NOT_CONFIRMED", "SHARE_MISMATCH"].includes(approval.body.error),
      approval.body.error);
    assert.equal(payouts.length, 0);
    assert.equal(state.metrics.manualUpiVerified, 0);
  }
});

test("dynamodb-local: save failure injection leaves no side effect; retry settles once", { skip }, async (t) => {
  // Failure between the in-memory financial transition and its durable
  // side effect (the conditional snapshot PutItem): nothing may persist,
  // and the admin retry must produce exactly one payout / one refund.
  for (const expired of [false, true]) {
    const tableName = await makeTable(t);
    const { api, pool, payment, auth } = seededState({ expired });
    await dynamoPersistence(tableName, null, "production", injected).save(api.snapshot(), null);
    let failuresLeft = 1;
    const flakyDb = { send: (command) => {
      if (command.op === "PutItem" && failuresLeft > 0) {
        failuresLeft--;
        const e = new Error("injected DynamoDB failure");
        e.name = "InternalServerError";
        return Promise.reject(e);
      }
      return db.send(command);
    } };
    const handler = createHandler({
      persistence: dynamoPersistence(tableName, null, "production", { sdk, db: flakyDb }),
      invokeBedrock: null, env,
    });
    const failed = await review(handler, payment.id, auth, "verify");
    assert.equal(failed.status, 500, `expired=${expired}`);
    let state = await loadState(tableName);
    assert.equal(state.payments.find((p) => p.id === payment.id).status,
      "manual_upi_pending_verification", "failed save persisted no transition");
    assert.equal(poolOf(state, pool.id).status, "confirmed");
    assert.equal(state.payouts.filter((x) => x.paymentId === payment.id).length, 0);
    assert.equal(state.refunds.filter((x) => x.paymentId === payment.id).length, 0);
    assert.equal(state.metrics.manualUpiVerified, 0);
    assert.equal(state.audit.filter((a) =>
      ["manual_upi_verified", "manual_upi_verification_expired"].includes(a.action)).length, 0);

    const retry = await review(handler, payment.id, auth, "verify");
    state = await loadState(tableName);
    const saved = state.payments.find((p) => p.id === payment.id);
    const savedPool = poolOf(state, pool.id);
    assert.ok(Array.isArray(savedPool.ledger));
    if (!expired) {
      assert.equal(retry.status, 200);
      assert.equal(saved.status, "paid_manual_upi");
      assert.equal(savedPool.status, "confirmed");
      assert.equal(state.payouts.filter((x) => x.paymentId === payment.id).length, 1);
      assert.equal(state.refunds.filter((x) => x.paymentId === payment.id).length, 0);
      assert.equal(state.metrics.manualUpiVerified, 1);
      assert.equal(state.audit.filter((a) => a.action === "manual_upi_verified").length, 1);
    } else {
      assert.equal(retry.status, 409);
      assert.equal(retry.body.error, "VERIFICATION_DEADLINE_PASSED");
      assert.equal(saved.status, "refund_pending");
      assert.equal(savedPool.status, "unfilled");
      assert.equal(state.payouts.filter((x) => x.paymentId === payment.id).length, 0);
      assert.equal(state.refunds.filter((x) => x.paymentId === payment.id).length, 1);
      assert.equal(state.metrics.manualUpiVerified, 0);
      assert.equal(state.audit.filter((a) => a.action === "manual_upi_verification_expired").length, 1);
    }
  }
});

// --- PR30: real concurrent Lambda commission / founding races ------------
// Separate handler instances (separate persistence objects, no shared
// in-memory state) over one DynamoDB Local table. Only the conditional
// snapshot write + handler replay arbitrates, exactly as warm Lambdas do.
const PR30_ENV = { MUHURAT_ENV: "staging", FEATURE_CITY_BOOKING: "1", FEATURE_REAL_BOOKING: "1",
  FEATURE_COMMISSION: "1", FEATURE_FOUNDING_OFFER: "1", ADMIN_BOOTSTRAP_SECRET: "ddb-test-bootstrap" };
function pr30Seed({ artists = 1, assignFirst = 0, completedBookings = 0, spendFree = 0 } = {}) {
  const api = createApi({ env: PR30_ENV });
  const register = (role, email, phone) => {
    const r = api.handle("POST", "/api/auth/register", { role, name: "DDB Test", email, phone,
      password: "password-1234", area: "Madhapur", shopName: "Glow Studio", dayRate: 6000,
      proofLink: "https://instagram.com/glowtest", listingConsent: true,
      bootstrapSecret: "ddb-test-bootstrap" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const authOf = (u) => ({ authorization: `Bearer ${u.token}` });
  const admin = register("admin", "pr30-admin@test.in", "9817777701");
  const salon = register("salon", "pr30-salon@test.in", "9817777702");
  const vids = [];
  for (let i = 0; i < artists; i++) {
    const artist = register("artist", `pr30-artist${i}@test.in`, `98177778${String(i).padStart(2, "0")}`);
    const vid = artist.user.vendorId;
    const step = (action, body = {}) => api.handle("POST", `/api/admin/vendors/${vid}/verification`,
      { action, ...body }, authOf(admin));
    assert.equal(step("request_identity").status, 200);
    assert.equal(step("verify_identity", { method: "video call", identityEvidenceRef: `id-${vid}` }).status, 200);
    assert.equal(step("verify_proof", { proofEvidenceRef: "https://instagram.com/glowtest" }).status, 200);
    assert.equal(api.handle("POST", `/api/vendors/${vid}/terms/accept`, { accept: true }, authOf(artist)).status, 200);
    assert.equal(step("verify").status, 200);
    assert.equal(step("approve_listing").status, 200);
    assert.equal(api.handle("POST", "/api/profile/pricing",
      { perGuestPricePaise: 150000, travelFeePaise: 50000 }, authOf(artist)).status, 200);
    assert.equal(api.handle("POST", "/api/profile/commission-terms",
      { accept: true, termsVersion: "commission-terms-v1" }, authOf(artist)).status, 200);
    vids.push(vid);
  }
  for (let i = 0; i < assignFirst; i++)
    assert.equal(api.handle("POST", "/api/admin/founding/assign",
      { artistVendorId: vids[i] }, authOf(admin)).status, 201);
  const lifecycle = () => {
    const q = api.handle("POST", "/api/quotes",
      { artistVendorId: vids[0], guests: 4, date: new Date().toISOString().slice(0, 10), city: "Hyderabad" },
      authOf(salon));
    assert.equal(q.status, 201, JSON.stringify(q.body));
    const quoteId = q.body.quote.id;
    assert.equal(api.handle("POST", "/api/quotes/accept", { quoteId }, authOf(salon)).status, 200);
    const confirmation = api.handle("POST", "/api/bookings/completion-confirmation",
      { quoteId, serviceCompleted: true, receiptArtefact: { fileName: "receipt.pdf",
        contentType: "application/pdf",
        dataBase64: Buffer.from(`%PDF-1.4\nMuhurat receipt ${quoteId}\n%%EOF\n`).toString("base64") } },
      authOf(salon));
    assert.equal(confirmation.status, 201, JSON.stringify(confirmation.body));
    const done = api.handle("POST", "/api/admin/bookings/complete",
      { quoteId, serviceCompleted: true, evidenceId: confirmation.body.confirmation.id }, authOf(admin));
    assert.equal(done.status, 201, JSON.stringify(done.body));
    return { quoteId, bookingRef: done.body.booking.id };
  };
  const bookings = Array.from({ length: completedBookings }, lifecycle);
  for (let i = 0; i < spendFree; i++) {
    const b = lifecycle();
    const r = api.handle("POST", "/api/admin/commission/record", b, authOf(admin));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.entry.rateBps, 0);
  }
  return { api, adminAuth: authOf(admin), vids, bookings };
}
const pr30Handlers = (tableName, n) => Array.from({ length: n }, () => createHandler({
  persistence: dynamoPersistence(tableName, null, "production", injected),
  invokeBedrock: null, env: PR30_ENV,
}));

test("dynamodb-local PR30: concurrent Lambda commission same booking records exactly once", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const { api, adminAuth, bookings } = pr30Seed({ assignFirst: 1, completedBookings: 1 });
  await dynamoPersistence(tableName, null, "production", injected).save(api.snapshot(), null);
  const handlers = pr30Handlers(tableName, 4);
  const results = await Promise.all(handlers.map((h) =>
    call(h, "/api/admin/commission/record", bookings[0], adminAuth)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 200, 201],
    JSON.stringify(results.map((r) => r.body)));
  assert.equal(new Set(results.map((r) => r.body.entry.id)).size, 1);
  assert.ok(results.every((r) => r.body.entry.rateBps === 0));
  const state = await loadState(tableName);
  assert.equal(state.commissionLedger.filter((x) => x.kind === "commission").length, 1);
  assert.equal(state.foundingEntitlements[0].freeBookingsUsed, 1);
  assert.equal(state.completedBookings.length, 1);
  assert.equal(state.completionConfirmations.length, 1);
  assert.equal(state.receiptArtefacts.length, 1);
});

test("dynamodb-local PR30: concurrent Lambda commission different bookings same quote records exactly once", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const { api, adminAuth, bookings } = pr30Seed({ assignFirst: 1, completedBookings: 1 });
  // Duplicate completed-booking row for the SAME quote, with its own
  // server confirmation whose SHA-256 receiptRef binds that booking id,
  // the artist and the quote. Either booking is individually valid; the
  // quote may still fund commission only once across both.
  const originalBooking = api.store.completedBookings[0];
  const originalConfirmation = api.store.completionConfirmations[0];
  const duplicateBooking = { ...originalBooking, id: `${originalBooking.id}-duplicate` };
  const duplicateConfirmation = { ...originalConfirmation,
    id: `${originalConfirmation.id}-duplicate`, bookingId: duplicateBooking.id,
    consumedByBookingId: duplicateBooking.id };
  const originalArtefact = api.store.receiptArtefacts[0];
  const duplicateArtefact = { ...originalArtefact, id: `${originalArtefact.id}-duplicate`,
    bookingId: duplicateBooking.id };
  duplicateConfirmation.receiptArtefactId = duplicateArtefact.id;
  duplicateConfirmation.receiptRef = completionReceiptRef(duplicateConfirmation);
  api.store.receiptArtefacts.push(duplicateArtefact);
  duplicateBooking.completionEvidenceId = duplicateConfirmation.id;
  duplicateBooking.completionEvidenceRef = duplicateConfirmation.id;
  duplicateBooking.receiptRef = duplicateConfirmation.receiptRef;
  duplicateBooking.completionReceiptRef = duplicateConfirmation.receiptRef;
  duplicateBooking.receiptArtefactId = duplicateArtefact.id;
  duplicateBooking.receiptSha256 = duplicateArtefact.sha256;
  api.store.completionConfirmations.push(duplicateConfirmation);
  api.store.completedBookings.push(duplicateBooking);
  await dynamoPersistence(tableName, null, "production", injected).save(api.snapshot(), null);
  const [h1, h2] = pr30Handlers(tableName, 2);
  const results = await Promise.all([
    call(h1, "/api/admin/commission/record", bookings[0], adminAuth),
    call(h2, "/api/admin/commission/record",
      { bookingRef: duplicateBooking.id, quoteId: bookings[0].quoteId }, adminAuth),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409],
    JSON.stringify(results.map((r) => r.body)));
  const loser = results.find((r) => r.status === 409);
  assert.equal(loser.body.error, "QUOTE_ALREADY_USED");
  const winner = results.find((r) => r.status === 201);
  assert.equal(winner.body.entry.quoteId, bookings[0].quoteId);
  assert.ok([bookings[0].bookingRef, duplicateBooking.id].includes(winner.body.entry.bookingRef));
  assert.match(winner.body.entry.receiptRef, /^sha256:[0-9a-f]{64}$/);
  const state = await loadState(tableName);
  assert.equal(state.completedBookings.length, 2);
  assert.equal(state.completionConfirmations.length, 2);
  assert.equal(state.receiptArtefacts.length, 2);
  assert.equal(state.commissionLedger.filter((x) => x.kind === "commission").length, 1);
  assert.equal(state.commissionLedger[0].quoteId, bookings[0].quoteId);
  assert.equal(state.foundingEntitlements[0].freeBookingsUsed, 1);
});

test("dynamodb-local PR30: concurrent Lambda commission races for last founding free slot", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const { api, adminAuth, bookings } = pr30Seed({ assignFirst: 1, completedBookings: 2, spendFree: 2 });
  await dynamoPersistence(tableName, null, "production", injected).save(api.snapshot(), null);
  const [h1, h2] = pr30Handlers(tableName, 2);
  const results = await Promise.all([
    call(h1, "/api/admin/commission/record", bookings[0], adminAuth),
    call(h2, "/api/admin/commission/record", bookings[1], adminAuth),
  ]);
  assert.deepEqual(results.map((r) => r.status), [201, 201], JSON.stringify(results.map((r) => r.body)));
  assert.deepEqual(results.map((r) => r.body.entry.rateBps).sort((a, b) => a - b), [0, 1000]);
  const state = await loadState(tableName);
  assert.equal(state.commissionLedger.filter((x) => x.kind === "commission").length, 4);
  assert.equal(state.commissionLedger.filter((x) => x.foundingApplied).length, 3);
  assert.equal(state.foundingEntitlements[0].freeBookingsUsed, 3);
});

test("dynamodb-local PR30: concurrent Lambda founding assign last slot, 11th rejected", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const { api, adminAuth, vids } = pr30Seed({ artists: 11, assignFirst: 9 });
  await dynamoPersistence(tableName, null, "production", injected).save(api.snapshot(), null);
  const handlers = pr30Handlers(tableName, 3);
  // Two Lambdas race to assign the 10th eligible artist; a third tries the
  // 11th at the same time. Exactly one slot-10 assignment may land.
  const results = await Promise.all([
    call(handlers[0], "/api/admin/founding/assign", { artistVendorId: vids[9] }, adminAuth),
    call(handlers[1], "/api/admin/founding/assign", { artistVendorId: vids[9] }, adminAuth),
    call(handlers[2], "/api/admin/founding/assign", { artistVendorId: vids[10] }, adminAuth),
  ]);
  const tenth = results.slice(0, 2);
  assert.deepEqual(tenth.map((r) => r.status).sort(), [200, 201],
    JSON.stringify(results.map((r) => r.body)));
  assert.ok(tenth.every((r) => r.body.entitlement.slot === 10 && r.body.entitlement.artistVendorId === vids[9]));
  assert.equal(results[2].status, 422);
  assert.ok(["FOUNDING_FULL", "FOUNDING_QUEUE_ORDER"].includes(results[2].body.error), results[2].body.error);
  const state = await loadState(tableName);
  assert.equal(state.foundingEntitlements.length, 10);
  assert.deepEqual(state.foundingEntitlements.map((x) => x.slot).sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(new Set(state.foundingEntitlements.map((x) => x.artistVendorId)).size, 10);
  assert.ok(!state.foundingEntitlements.some((x) => x.artistVendorId === vids[10]));
});

test("dynamodb-local PR12: concurrent artist-direct confirm once, no payout", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const { api, pool, artistAuth, artistVendorId } = seededState();
  const share = pool.assignment.split.find((x) => x.vendorId === "demo-salon-b");
  const payment = submitManualUpiProof(api.store, admin, {
    poolId: pool.id, vendorId: "demo-salon-b", amount: share.feeShare,
    amountPaise: share.feeShare * 100, utr: "DDBARTISTUTR123",
  }, env, submitAt);
  assert.equal(payment.recipientType, "artist_direct");
  assert.equal(payment.payeeUpiId, "nehaartist@okbank");
  assert.equal(payment.artistVendorId, artistVendorId);
  await dynamoPersistence(tableName, null, "production", injected).save(api.snapshot(), null);
  const [h1, h2] = twoHandlers(tableName);
  const body = { paymentId: payment.id, utr: "DDBARTISTUTR123",
    amountPaise: share.feeShare * 100 };
  const results = await Promise.all([
    call(h1, "/api/payments/manual-upi/artist-confirm", body, artistAuth),
    call(h2, "/api/payments/manual-upi/artist-confirm", body, artistAuth),
  ]);
  assert.deepEqual(results.map((r) => r.status), [200, 200],
    JSON.stringify(results.map((r) => r.body)));
  const state = await loadState(tableName);
  assert.equal(state.payments.find((x) => x.id === payment.id).status, "paid_manual_upi");
  assert.equal(state.payouts.filter((x) => x.paymentId === payment.id).length, 0);
  assert.equal(state.audit.filter((a) => a.action === "manual_upi_artist_receipt_confirmed").length, 1);
});

test("dynamodb-local PR10: concurrent Lambda last-seats join reaches 6/6 exactly once", { skip }, async (t) => {
  const tableName = await makeTable(t);
  const poolEnv = { ...env, MUHURAT_ENV: "staging", FEATURE_REAL_BOOKING: "1",
    FEATURE_CITY_BOOKING: "1", FEATURE_REAL_POOLING: "1" };
  const api = createApi({ env: poolEnv });
  const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
  // Seeded pool is 4/6. Two authenticated real salon owners race for the
  // last 2 seats (3-flag gate ON); conditional snapshot write + replay
  // must admit exactly one, trigger exactly once, never exceed 6/6.
  const salons = [1, 2].map((i) => {
    const r = api.handle("POST", "/api/auth/register", {
      role: "salon", name: `Race Salon ${i}`, email: `race-salon${i}@test.in`,
      phone: `981111115${i}`, area: "Sector 12", password: "password1234",
      shopName: `Race Salon ${i}`, proofLink: `https://instagram.com/racesalon${i}`,
      listingConsent: true,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    api.store.vendors.get(r.body.user.vendorId).status = "approved";
    return r.body;
  });
  // A real salon joining makes this a real (mixed) pool: demo artists are
  // no longer eligible, so seed a real approved artist with declared
  // capacity + availability, else the 6/6 trigger correctly marks the
  // pool unfilled and every booking lifecycle becomes cancelled.
  const artist = api.handle("POST", "/api/auth/register", {
    role: "artist", name: "Race Artist", email: "race-artist@test.in",
    phone: "9811111159", area: "Sector 12", password: "password1234",
    shopName: "Race Artist", proofLink: "https://instagram.com/raceartist",
    listingConsent: true, dayRate: 4800,
  });
  assert.equal(artist.status, 201, JSON.stringify(artist.body));
  Object.assign(api.store.vendors.get(artist.body.user.vendorId), { status: "approved",
    artistProfile: { maxGuestsPerDay: 6, guestsPerHour: 2, guestMinutes: 30,
      bridalMinutes: 180, workingHoursPerDay: 12, teamSize: 1 } });
  api.store.availability[artist.body.user.id] =
    { [DEMO_DATE]: ["10:00", "13:00", "16:00"] };
  await dynamoPersistence(tableName, null, "production", injected).save(api.snapshot(), null);
  const handlers = [1, 2].map(() => createHandler({
    persistence: dynamoPersistence(tableName, null, "production", injected),
    invokeBedrock: null, env: poolEnv,
  }));
  const joinBody = (salon, key) => ({
    vendorId: salon.user.vendorId, date: DEMO_DATE, area: "Sector 12",
    category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000,
    customerConsent: true, idempotencyKey: key,
  });
  // Unauthenticated join for a real salon is refused before the race.
  const anon = await call(handlers[0], "/api/bookings", joinBody(salons[0], "race-anon"), {});
  assert.ok([401, 403].includes(anon.status), JSON.stringify(anon.body));
  const results = await Promise.all([
    call(handlers[0], "/api/bookings", joinBody(salons[0], "race-seat-1"),
      { authorization: `Bearer ${salons[0].token}` }),
    call(handlers[1], "/api/bookings", joinBody(salons[1], "race-seat-2"),
      { authorization: `Bearer ${salons[1].token}` }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 422],
    JSON.stringify(results.map((r) => r.body)));
  const loser = results.find((r) => r.status === 422);
  assert.ok(["POOL_CLOSED", "OVER_THRESHOLD", "SLOT_FULL", "POOL_SALON_LIMIT"].includes(loser.body.error), loser.body.error);
  const state = await loadState(tableName);
  const pool = new Map(state.pools).get(poolId);
  assert.equal(pool.bookings.reduce((n, b) => n + b.count, 0), 6);
  assert.equal(pool.triggerCount, 1);
  assert.ok(Number.isInteger(pool.version) && pool.version >= 3);
  assert.equal(pool.bookings.filter((b) => salons.some((x) => x.user.vendorId === b.vendorId)).length, 1);
  // Lifecycle stamps survive the DynamoDB snapshot round-trip: invited
  // (not yet accepted) pool keeps every booking held, with history.
  assert.equal(pool.status, "assigned");
  assert.equal(pool.assignment.artist.id, artist.body.user.id);
  assert.ok(pool.bookings.every((b) => b.lifecycleState === "held" &&
    Number.isInteger(b.lifecycleVersion) && Array.isArray(b.lifecycleHistory) &&
    b.lifecycleHistory.length >= 1), JSON.stringify(pool.bookings.map((b) => b.lifecycleState)));
});
