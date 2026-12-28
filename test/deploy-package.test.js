import test from "node:test";
import { DEMO_DATE } from "../src/api.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHandler } from "../src/lambda.js";

const event = (method, path, body) => ({
  rawPath: path,
  requestContext: { http: { method } },
  headers: { "x-demo-session": "11111111-1111-4111-8111-111111111111" },
  body: body ? JSON.stringify(body) : undefined,
});

test("deploy Lambda persists state through versioned snapshots", async () => {
  let saved = null;
  const persistence = {
    async load() { return saved; },
    async save(payload, expectedVersion) {
      const current = saved ? saved.version : null;
      if (current !== expectedVersion) {
        const error = new Error("conflict");
        error.name = "ConditionalCheckFailedException";
        throw error;
      }
      saved = { payload, version: expectedVersion === null ? 1 : expectedVersion + 1 };
    },
  };
  const handler = createHandler({ persistence, invokeBedrock: null });
  const initial = await handler(event("GET", "/api/state"));
  assert.equal(JSON.parse(initial.body).pools[0].counter, 4);
  const booked = await handler(event("POST", "/api/bookings", {
    vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12",
    category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000,
  }));
  assert.equal(JSON.parse(booked.body).triggered, true);

  // A fresh handler/container must see 6/6 from persistence, not reseed to 4/6.
  const fresh = createHandler({ persistence, invokeBedrock: null });
  const after = await fresh(event("GET", "/api/state"));
  assert.equal(JSON.parse(after.body).pools[0].counter, 6);
  assert.equal(JSON.parse(after.body).pools[0].status, "assigned");
});

test("deploy Lambda uses Bedrock output only through strict validation", async () => {
  const handler = createHandler({
    persistence: null,
    invokeBedrock: async () => JSON.stringify({
      date: DEMO_DATE, category: "party-makeup", count: 2, slot: "16:00",
      area: "Sector 12", pricePer: 5000, confidence: 0.95,
    }),
  });
  const parsed = await handler(event("POST", "/api/parse", { text: "anything" }));
  assert.equal(JSON.parse(parsed.body).source, "bedrock");
  assert.equal(JSON.parse(parsed.body).needsConfirmation, false);
});

test("deploy frontend can point at API Gateway through config.js", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const config = readFileSync(new URL("../public/config.js", import.meta.url), "utf8");
  assert.ok(html.indexOf("config.js") < html.indexOf("app.js"));
  assert.match(js, /MUHURAT_API_BASE/);
  assert.match(js, /location\.hostname === "muhurat\.amplify\.app"/);
  assert.match(js, /https:\/\/1eopxtx3pi\.execute-api\.ap-southeast-2\.amazonaws\.com/);
  assert.match(config, /window\.MUHURAT_API_BASE = ""/);
});
