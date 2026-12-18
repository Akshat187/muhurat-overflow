import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHandler } from "../src/lambda.js";

const event = (method, path, body) => ({
  rawPath: path,
  requestContext: { http: { method } },
  headers: { origin: "https://muhurat.amplify.app" },
  body: body ? JSON.stringify(body) : undefined,
});

test("CORS preflight OPTIONS returns 200 with restricted headers and no state change", async () => {
  let loads = 0, saves = 0, bedrockCalls = 0;
  const persistence = {
    async load() { loads++; return null; },
    async save() { saves++; },
  };
  const handler = createHandler({
    persistence,
    invokeBedrock: async () => { bedrockCalls++; return "{}"; },
  });
  const res = await handler(event("OPTIONS", "/api/state"));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, "");
  assert.equal(res.headers["access-control-allow-origin"], "https://muhurat.amplify.app");
  assert.equal(res.headers["access-control-allow-methods"], "GET,POST,OPTIONS");
  assert.equal(res.headers["access-control-allow-headers"], "content-type,idempotency-key,x-demo-session,authorization,x-razorpay-signature");
  assert.equal(res.headers["access-control-max-age"], "300");
  // Preflight must not touch persistence or Bedrock.
  assert.equal(loads, 0);
  assert.equal(saves, 0);
  assert.equal(bedrockCalls, 0);

  // State is untouched: a fresh in-memory handler still seeds 4/6 after OPTIONS.
  const memory = createHandler({ persistence: null, invokeBedrock: null });
  assert.equal((await memory(event("OPTIONS", "/api/bookings"))).statusCode, 200);
  const state = await memory(event("GET", "/api/state"));
  assert.equal(state.statusCode, 200);
  assert.equal(JSON.parse(state.body).pools[0].counter, 4);
  assert.equal(state.headers["access-control-allow-origin"], "https://muhurat.amplify.app");
});

test("frontend sends content-type only on POST plus demo-session header", () => {
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(js, /"x-demo-session": demoSession/);
  assert.match(js, /sessionStorage/);
  assert.doesNotMatch(js, /method: body \? "POST" : "GET", headers: \{ "content-type"/);
  // Demo fallback stays for true static hosting; mode label remains honest.
  assert.match(js, /backendLooksUnreachable/);
  assert.match(js, /demo-browser/);
});
