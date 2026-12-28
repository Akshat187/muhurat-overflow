import test from "node:test";
import { DEMO_DATE } from "../src/api.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStore, seedDemoVendors, addBooking, respondAssignment, runScheduledJobs, validateBooking } from "../src/rules.js";
import { buildBookingTransaction, parseWithFallback, poolItem, validateBedrockJson, vendorItem } from "../src/aws-plan.js";
import { createApi } from "../src/api.js";
import { handler } from "../src/lambda.js";

const at = (h) => new Date(new Date(DEMO_DATE+"T00:00:00Z").getTime()+h*3600e3);
const base = { date: DEMO_DATE, area: "Sector 12", category: "party-makeup", _today: "2026-12-17" };
function seeded() {
  const s = seedDemoVendors(createStore());
  addBooking(s, { ...base, vendorId: "demo-salon-a", vendor: "A", slot: "10:00", count: 2, pricePer: 5000 }, "a");
  addBooking(s, { ...base, vendorId: "demo-salon-b", vendor: "B", slot: "13:00", count: 2, pricePer: 5000 }, "b");
  return s;
}

test("P0 backup artist guarantee is ₹4,800 and split follows it", () => {
  const s = seeded();
  const r = addBooking(s, { ...base, vendorId: "demo-salon-c", vendor: "C", slot: "16:00", count: 2, pricePer: 5000 }, "c");
  assert.equal(r.pool.assignment.guaranteeFee, 4500);
  const after = respondAssignment(s, r.pool.id, "priya", false);
  assert.equal(after.assignment.artist.id, "neha");
  assert.equal(after.assignment.guaranteeFee, 4800);
  assert.deepEqual(after.assignment.split.map((x) => x.feeShare), [1600, 1600, 1600]);
  assert.deepEqual(after.assignment.split.map((x) => x.keeps), [8400, 8400, 8400]);
});

test("P0 idempotency key reuse with different booking is a conflict", () => {
  const s = seeded();
  const again = addBooking(s, { ...base, vendorId: "demo-salon-a", vendor: "A", slot: "10:00", count: 2, pricePer: 5000 }, "a");
  assert.equal(again.duplicate, true);
  assert.throws(
    () => addBooking(s, { ...base, vendorId: "demo-salon-a", vendor: "A", slot: "10:00", count: 1, pricePer: 5000 }, "a"),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("P0 impossible calendar dates are rejected", () => {
  assert.throws(() => validateBooking({ ...base, vendor: "A", date: "2027-02-31", slot: "10:00", count: 1, pricePer: 5000 }, "2026-12-17"), /real date/);
});

test("P0 DynamoDB single-table items and 6/6 transaction are conditional", () => {
  const pool = { date: DEMO_DATE, area: "Sector 12", category: "party-makeup", status: "open", counter: 4, triggerCount: 0 };
  assert.equal(poolItem(pool).PK, `POOL#${DEMO_DATE}#sector 12#party-makeup`);
  assert.equal(vendorItem({ id: "v1", shopName: "Glow", area: "Sector 12", type: "salon", workType: "party-makeup", dayRate: 6000, status: "approved" }).PK, "VENDOR#v1");
  const tx = buildBookingTransaction({ pool, booking: { vendorId: "demo-salon-c", vendor: "C", slot: "16:00", count: 2, pricePer: 5000 }, idempotencyKey: "c" });
  assert.equal(tx.triggered, true);
  assert.equal(tx.counterAfter, 6);
  assert.equal(tx.TransactItems.length, 3);
  const update = tx.TransactItems[1].Update;
  assert.match(update.ConditionExpression, /triggerCount = :zero/);
  assert.equal(update.ExpressionAttributeValues[":assigned"], "assigned");
  assert.match(tx.TransactItems[0].Put.ConditionExpression, /attribute_not_exists/);
});

test("P0 Bedrock JSON is strict and cannot set money or assignment", () => {
  const good = validateBedrockJson(`{"date":"${DEMO_DATE}","category":"party-makeup","count":2,"slot":"16:00","area":"Sector 12","pricePer":5000,"confidence":0.95}`);
  assert.equal(good.source, "bedrock");
  assert.equal(good.needsConfirmation, false);
  assert.throws(() => validateBedrockJson({ date: DEMO_DATE, feeShare: 1 }), /not allowed/);
  assert.throws(() => validateBedrockJson("not json"), /strict JSON/);
  const fallback = parseWithFallback("25 dec 2 extra makeup sector 12 4pm 5000", "{bad", (t) => ({ date: DEMO_DATE, category: "party-makeup", count: 2, slot: "16:00", area: "Sector 12", pricePer: 5000 }));
  assert.equal(fallback.source, "local-fallback");
  assert.equal(fallback.needsConfirmation, true);
});

test("P0 scheduled jobs release at 48h and remind once at 24h", () => {
  const open = seeded();
  assert.deepEqual(runScheduledJobs(open, at(-48)).map((j) => j.type), ["pool_released_48h"]);
  assert.deepEqual(runScheduledJobs(open, at(-47)), []);
  const assigned = seeded();
  const assignedPool = addBooking(assigned, { ...base, vendorId: "demo-salon-c", vendor: "C", slot: "16:00", count: 2, pricePer: 5000 }, "c").pool;
  respondAssignment(assigned, assignedPool.id, "priya", true); // accepted before invite timeout
  assert.deepEqual(runScheduledJobs(assigned, at(-24)).map((j) => j.type), ["route_reminder_24h"]);
  assert.deepEqual(runScheduledJobs(assigned, at(-22)), []);
});

test("P0 API method guard and parse fallback", () => {
  const api = createApi();
  assert.equal(api.handle("GET", "/api/bookings").status, 405);
  assert.equal(api.handle("POST", "/api/state", {}).status, 405);
  assert.equal(api.handle("GET", "/nope").status, 404);
  const parsed = api.handle("POST", "/api/parse", { text: "25 dec 2 extra makeup sector 12 4pm 5000", modelOutput: "{bad" });
  assert.equal(parsed.body.source, "local-fallback");
  assert.equal(parsed.body.slot, "16:00");
});

test("P0 Lambda handler runs the same booking flow and scheduler event", async () => {
  const state = await handler({ rawPath: "/api/state", requestContext: { http: { method: "GET" } } });
  assert.equal(state.statusCode, 200);
  assert.equal(JSON.parse(state.body).pools[0].counter, 4);
  const booked = await handler({
    rawPath: "/api/bookings", requestContext: { http: { method: "POST" } },
    headers: { "Idempotency-Key": "lambda-c", "x-demo-session": "11111111-1111-4111-8111-111111111111" },
    body: JSON.stringify({ vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 }),
  });
  assert.equal(booked.statusCode, 201);
  assert.equal(JSON.parse(booked.body).triggered, true);
  await handler({
    rawPath: "/api/accept", requestContext: { http: { method: "POST" } },
    body: JSON.stringify({ poolId: JSON.parse(booked.body).pool.id, artistId: "priya" }),
  });
  const tick = await handler({ source: "muhurat.scheduler", time: at(-24).toISOString() });
  assert.equal(JSON.parse(tick.body).jobs[0].type, "route_reminder_24h");
  const bad = await handler({ rawPath: "/api/bookings", requestContext: { http: { method: "POST" } }, body: "{bad" });
  assert.equal(bad.statusCode, 400);
});

test("P0 SAM template is approval-gated and contains the five AWS services", () => {
  const yml = readFileSync(new URL("../infra/template.yaml", import.meta.url), "utf8");
  for (const needle of ["AWS::DynamoDB::Table", "AWS::Serverless::HttpApi", "AWS::Serverless::Function",
    "bedrock:InvokeModel", "amazon.nova-micro-v1:0", "ScheduleV2", "ap-southeast-2", "DO NOT DEPLOY"])
    assert.ok(yml.includes(needle), needle);
});
