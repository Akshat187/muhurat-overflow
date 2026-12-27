import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
test("local server serves PNG map assets as image/png", () => {
  const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  assert.ok(server.includes('".png": "image/png"'));
});
