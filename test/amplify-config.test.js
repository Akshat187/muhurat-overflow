import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const yml = readFileSync(new URL("../amplify.yml", import.meta.url), "utf8");

test("amplify.yml publishes public/ as static artifacts", () => {
  assert.match(yml, /baseDirectory:\s*public/);
  assert.match(yml, /'\*\*\/\*'/);
});

test("amplify.yml bakes Sydney API base into config.js at build", () => {
  assert.match(yml, /MUHURAT_API_BASE = "https:\/\/1eopxtx3pi\.execute-api\.ap-southeast-2\.amazonaws\.com"/);
  assert.match(yml, /> public\/config\.js/);
});

test("amplify.yml contains no secrets or paid keys", () => {
  assert.doesNotMatch(yml, /AKIA|SECRET|PASSWORD|api[_-]?key\s*=\s*["'][^"']/i);
});
