// AWS Lambda entry point (API Gateway HTTP API + EventBridge Scheduler).
//
// On AWS, state is a versioned snapshot in DynamoDB. Each request loads the
// snapshot, runs the shared deterministic rules, then conditionally saves the
// next version. Bedrock is optional and language-only: invalid/unavailable
// model output falls back to the local Hinglish parser in src/api.js.
import { createApi } from "./api.js";

const json = (statusCode, value, headers = {}) => ({
  statusCode,
  headers: {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "access-control-allow-origin": process.env.ALLOWED_ORIGIN || "https://muhurat.amplify.app",
    ...headers,
  },
  body: JSON.stringify(value),
});

// Browser CORS preflight: API Gateway ANY /{proxy+} routes OPTIONS here.
// Answer directly, before any persistence/Bedrock work, so preflight never
// mutates state. Origin stays restricted to the Amplify site.
const corsPreflight = () => ({
  statusCode: 200,
  headers: {
    "cache-control": "no-store",
    "access-control-allow-origin": process.env.ALLOWED_ORIGIN || "https://muhurat.amplify.app",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type,idempotency-key,x-demo-session,authorization,x-razorpay-signature",
    "access-control-max-age": "300",
  },
  body: "",
});

const MUTATING = new Set([
  "/api/auth/register", "/api/auth/login", "/api/auth/logout", "/api/auth/otp/request", "/api/auth/otp/login", "/api/auth/whatsapp-opt-in", "/api/payments/order", "/api/payments/checkout-verify", "/api/payments/webhook", "/api/payments/refund", "/api/payouts/mark-paid", "/api/notifications/mark-sent",
  "/api/bookings", "/api/bookings/cancel", "/api/pools/cancel", "/api/pools/recover", "/api/seed", "/api/reset",
  "/api/vendors", "/api/accept", "/api/reject", "/api/approve-fee", "/api/commit-share", "/api/pay-simulation", "/api/availability", "/api/jobs/run", "/api/parse",
]);
const isMutating = (method, path) =>
  method === "POST" && (MUTATING.has(path) || /^\/api\/vendors\/[^/]+\/(approve|reject)$/.test(path));

export function sanitizeSessionId(v) {
  const s = String(v || "").trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s) ? s : null;
}
export const sessionKey = (v) => {
  const id = sanitizeSessionId(v);
  return { PK: { S: id ? `STATE#demo#${id}` : "STATE#demo" }, SK: { S: "SNAPSHOT" } };
};
function dynamoPersistence(tableName, sessionId) {
  let clientPromise;
  const client = async () => {
    if (!clientPromise) {
      clientPromise = import("@aws-sdk/client-dynamodb").then((sdk) => ({
        sdk,
        db: new sdk.DynamoDBClient({}),
      }));
    }
    return clientPromise;
  };
  const key = sessionKey(sessionId);
  return {
    async load() {
      const { sdk, db } = await client();
      const out = await db.send(new sdk.GetItemCommand({
        TableName: tableName,
        Key: key,
        ConsistentRead: true,
      }));
      if (!out.Item) return null;
      return {
        payload: out.Item.payload.S,
        version: Number(out.Item.version.N),
      };
    },
    async save(payload, expectedVersion) {
      const { sdk, db } = await client();
      const creating = expectedVersion === null || expectedVersion === undefined;
      await db.send(new sdk.PutItemCommand({
        TableName: tableName,
        Item: {
          ...key,
          payload: { S: payload },
          version: { N: String(creating ? 1 : expectedVersion + 1) },
          updatedAt: { S: new Date().toISOString() },
        },
        ConditionExpression: creating
          ? "attribute_not_exists(PK)"
          : "version = :expected",
        ExpressionAttributeValues: creating
          ? undefined
          : { ":expected": { N: String(expectedVersion) } },
      }));
    },
  };
}

async function bedrockModelOutput(text) {
  const { BedrockRuntimeClient, InvokeModelCommand } = await import("@aws-sdk/client-bedrock-runtime");
  const client = new BedrockRuntimeClient({});
  const prompt = [
    "Extract one party-makeup booking from this Hinglish/Hindi/English text.",
    "Return ONLY one JSON object, no markdown, with exactly these keys:",
    "date (YYYY-MM-DD or null), category (party-makeup or null), count (1, 2, or null),",
    "slot (10:00, 13:00, 16:00, or null), area (string or null),",
    "pricePer (number or null), confidence (0 to 1).",
    "Never calculate money, fees, assignments, or vendor status.",
    `Text: ${String(text || "").slice(0, 500)}`,
  ].join("\n");
  const out = await client.send(new InvokeModelCommand({
    modelId: process.env.BEDROCK_MODEL_ID || "amazon.nova-micro-v1:0",
    contentType: "application/json",
    accept: "application/json",
    body: JSON.stringify({
      messages: [{ role: "user", content: [{ text: prompt }] }],
      inferenceConfig: { maxTokens: 220, temperature: 0 },
    }),
  }));
  const decoded = JSON.parse(new TextDecoder().decode(out.body));
  return decoded.output?.message?.content?.map((part) => part.text || "").join("") || "";
}

export function createHandler(options = {}) {
  const useDynamo = process.env.TABLE_NAME && process.env.DISABLE_DYNAMODB !== "1";
  const persistenceFor = (sessionId) => options.persistence ??
    (useDynamo ? dynamoPersistence(process.env.TABLE_NAME, sessionId) : null);
  const invokeBedrock = options.invokeBedrock ??
    (process.env.USE_BEDROCK === "1" ? bedrockModelOutput : null);
  const memoryApi = (options.persistence || useDynamo) ? null : createApi({ mode: "aws-lambda-memory" });

  return async function handler(event = {}) {
    try {
      const scheduled = event.source === "muhurat.scheduler" || event["detail-type"] === "Scheduled Event";
      const method = scheduled ? "POST" :
        (event.requestContext?.http?.method || event.httpMethod || "GET").toUpperCase();
      const path = scheduled ? "/api/jobs/run" : (event.rawPath || event.path || "/");
      if (!scheduled && method === "OPTIONS") return corsPreflight();
      let body = scheduled ? { now: event.time || undefined } : {};
      // Preserve exact request bytes for Razorpay webhook HMAC verification.
      const rawBody = scheduled ? null : (event.body
        ? (event.isBase64Encoded ? Buffer.from(event.body, "base64") : Buffer.from(event.body, "utf8"))
        : null);
      if (!scheduled && event.body) {
        try {
          body = JSON.parse(rawBody.toString("utf8"));
        } catch {
          return json(400, { error: "BAD_JSON", message: "Request was not valid JSON" });
        }
      }
      let headers = Object.fromEntries(
        Object.entries(event.headers || {}).map(([k, v]) => [k.toLowerCase(), v]),
      );

      if (path === "/api/parse" && invokeBedrock && body.modelOutput === undefined) {
        try { body = { ...body, modelOutput: await invokeBedrock(body.text || "") }; }
        catch (error) {
          console.error("Bedrock parse failed", error?.name || "Error", String(error?.message || "").slice(0, 300));
          /* Local parser fallback is intentional and labelled in the response. */
        }
      }

      if (scheduled) headers = { ...headers, "x-scheduler": "muhurat" };
      const persistence = scheduled ? persistenceFor(null) : persistenceFor(headers["x-demo-session"]);
      if (!persistence) {
        const result = await memoryApi.handleAsync(method, path, body, headers, rawBody);
        return json(result.status, result.body, result.headers || {});
      }

      for (let attempt = 0; attempt < 3; attempt++) {
        const loaded = await persistence.load();
        const api = loaded ? createApi({ snapshot: loaded.payload, mode: "aws" }) : createApi({ mode: "aws" });
        const result = await api.handleAsync(method, path, body, headers, rawBody);
        if (!loaded || isMutating(method, path)) {
          try {
            await persistence.save(api.snapshot(), loaded ? loaded.version : null);
          } catch (error) {
            if (error?.name === "ConditionalCheckFailedException" && attempt < 2) continue;
            throw error;
          }
        }
        return json(result.status, result.body, result.headers || {});
      }
      return json(409, { error: "STATE_CONFLICT", message: "Please retry the request" });
    } catch (error) {
      console.error("Muhurat Lambda error", error?.name || "Error");
      return json(500, { error: "INTERNAL_ERROR", message: "Something went wrong. Please retry." });
    }
  };
}

export const handler = createHandler();
