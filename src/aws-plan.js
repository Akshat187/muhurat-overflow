// Claude P0 AWS-ready contracts, implemented and tested locally.
// Nothing here calls AWS. Deploy needs Akshat's explicit under-$1 approval.
import { CATEGORIES, RuleError } from "./rules.js";

export const AWS_REGION = "ap-southeast-2";
export const BEDROCK_MODEL_ID = "amazon.nova-micro-v1:0";
const PARSE_KEYS = new Set(["date", "category", "count", "slot", "area", "pricePer", "confidence"]);

// Bedrock may read language only. It must never return money splits,
// assignments, vendor verification, or any extra instruction-like field.
export function validateBedrockJson(input) {
  let value = input;
  if (typeof input === "string") {
    try { value = JSON.parse(input); }
    catch { throw new RuleError("BAD_MODEL_JSON", "Bedrock output was not strict JSON"); }
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new RuleError("BAD_MODEL_JSON", "Bedrock output must be one JSON object");
  for (const k of Object.keys(value))
    if (!PARSE_KEYS.has(k)) throw new RuleError("BAD_MODEL_FIELD", `Bedrock field not allowed: ${k}`);
  const out = {
    date: value.date ?? null, category: value.category ?? null,
    count: value.count ?? null, slot: value.slot ?? null,
    area: value.area ?? null, pricePer: value.pricePer ?? null,
    confidence: value.confidence ?? null,
  };
  if (out.date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(out.date))
    throw new RuleError("BAD_MODEL_DATE", "Bedrock date must be YYYY-MM-DD or null");
  if (out.category !== null && !CATEGORIES[out.category]?.live)
    throw new RuleError("BAD_MODEL_CATEGORY", "Bedrock category is not live");
  if (out.count !== null && (!Number.isInteger(out.count) || out.count < 1 || out.count > 2))
    throw new RuleError("BAD_MODEL_COUNT", "Bedrock count must be 1 or 2");
  if (out.slot !== null && !CATEGORIES["party-makeup"].slots.includes(out.slot))
    throw new RuleError("BAD_MODEL_SLOT", "Bedrock slot is not a route slot");
  if (out.area !== null && (typeof out.area !== "string" || out.area.length > 80))
    throw new RuleError("BAD_MODEL_AREA", "Bedrock area is invalid");
  if (out.pricePer !== null && (!(out.pricePer > 0) || out.pricePer > 100000))
    throw new RuleError("BAD_MODEL_PRICE", "Bedrock price is invalid");
  if (out.confidence !== null && (!(out.confidence >= 0) || out.confidence > 1))
    throw new RuleError("BAD_MODEL_CONFIDENCE", "Bedrock confidence must be 0–1");
  const missing = ["date", "category", "count", "slot", "area", "pricePer"].filter((k) => out[k] === null);
  return { ...out, source: "bedrock", missing, needsConfirmation: missing.length > 0 || (out.confidence ?? 0) < 0.8 };
}

export function parseWithFallback(text, modelOutput, localParser) {
  if (modelOutput !== undefined && modelOutput !== null && modelOutput !== "") {
    try { return validateBedrockJson(modelOutput); }
    catch (e) {
      const local = localParser(text || "");
      return { ...local, source: "local-fallback", modelError: e.code || "BAD_MODEL_JSON",
        missing: Object.keys(local).filter((k) => local[k] === null), needsConfirmation: true };
    }
  }
  const local = localParser(text || "");
  return { ...local, source: "local", missing: Object.keys(local).filter((k) => local[k] === null), needsConfirmation: true };
}

// DynamoDB single-table design (one table, PK/SK):
// POOL#<date>#<area>#<category> / META | BOOKING#<vendorId>#<slot>
// VENDOR#<vendorId> / PROFILE ; IDEMPOTENCY#<key> / RESULT
export const poolPk = ({ date, area, category }) =>
  `POOL#${date}#${String(area).trim().toLowerCase()}#${category}`;
export const vendorPk = (vendorId) => `VENDOR#${vendorId}`;
export const idempotencyPk = (key) => `IDEMPOTENCY#${key}`;

export function poolItem(pool) {
  return { PK: poolPk(pool), SK: "META", entity: "pool", date: pool.date, area: pool.area,
    category: pool.category, status: pool.status, counter: pool.counter ?? 0,
    threshold: CATEGORIES[pool.category].threshold, triggerCount: pool.triggerCount ?? 0 };
}
export function bookingItem(pool, booking) {
  return { PK: poolPk(pool), SK: `BOOKING#${booking.vendorId || booking.vendor}#${booking.slot}`,
    entity: "booking", vendorId: booking.vendorId || null, vendor: booking.vendor,
    slot: booking.slot, count: booking.count, pricePer: booking.pricePer };
}
export function vendorItem(vendor) {
  return { PK: vendorPk(vendor.id), SK: "PROFILE", entity: "vendor", shopName: vendor.shopName,
    area: vendor.area, type: vendor.type, workType: vendor.workType, dayRate: vendor.dayRate,
    status: vendor.status, demo: !!vendor.demo };
}

// The 6/6 write is one transaction: booking + counter + optional trigger +
// idempotency record either all land or none land. Conditions make a second
// trigger impossible even if two Lambda invocations race.
export function buildBookingTransaction({ pool, booking, idempotencyKey, tableName = "MuhuratOverflow" }) {
  const cfg = CATEGORIES[pool.category];
  const before = pool.counter ?? 0;
  const after = before + booking.count;
  if (after > cfg.threshold) throw new RuleError("OVER_THRESHOLD", "Booking exceeds pool threshold");
  const items = [
    { Put: { TableName: tableName, Item: bookingItem(pool, booking),
      ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)" } },
    { Update: { TableName: tableName, Key: { PK: poolPk(pool), SK: "META" },
      UpdateExpression: after === cfg.threshold
        ? "SET #counter = :after, #status = :assigned, triggerCount = :one"
        : "SET #counter = :after",
      ConditionExpression: "#status = :open AND #counter = :before AND triggerCount = :zero",
      ExpressionAttributeNames: { "#counter": "counter", "#status": "status" },
      ExpressionAttributeValues: { ":before": before, ":after": after, ":open": "open",
        ":assigned": "assigned", ":zero": 0, ":one": 1 } } },
  ];
  if (idempotencyKey) items.push({ Put: { TableName: tableName,
    Item: { PK: idempotencyPk(idempotencyKey), SK: "RESULT", entity: "idempotency", poolPk: poolPk(pool) },
    ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)" } });
  return { TransactItems: items, triggered: after === cfg.threshold, counterAfter: after };
}
