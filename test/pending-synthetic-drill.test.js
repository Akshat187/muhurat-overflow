import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { CATEGORY_REGISTRY } from "../src/categories.js";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));

test("pending synthetic drill: restore + UPI synthetic + providers/mehndi off", async () => {
  const { stdout } = await exec(process.execPath, [`${root}scripts/pending-synthetic-drill.mjs`]);
  const out = JSON.parse(stdout);
  assert.equal(out.ok, true);
  assert.equal(out.syntheticOnly, true);
  assert.equal(out.realPayment, false);
  assert.equal(out.network, false);
  assert.ok(out.results.length >= 10);
  assert.ok(out.results.every((r) => r.ok), JSON.stringify(out.results));
  assert.equal(CATEGORY_REGISTRY.mehndi.live, false);
});

test("follow-up drafts are unsent, brand-only, exact proof line; provider doc labels OFF", async () => {
  const drafts = await readFile(`${root}docs/artist-registration-followup-drafts.md`, "utf8");
  assert.match(drafts, /DO NOT SEND without Akshat exact-draft approval/);
  assert.match(drafts, /Certificate not required, proof of work required/);
  assert.match(drafts, /never personal Gmail/i);
  const providers = await readFile(`${root}docs/provider-status-off.md`, "utf8");
  for (const name of ["Razorpay", "SMS OTP", "WhatsApp", "Bedrock", "Mehndi"]) {
    assert.match(providers, new RegExp(`${name}[^\\n]*OFF|OFF[^\\n]*${name}`), name);
  }
  assert.match(providers, /Screenshot is never proof/);
});
