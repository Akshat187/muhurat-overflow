import test from "node:test";
import assert from "node:assert/strict";
import { buildSha, featureEnabled, publicConfig, resolveEnvironment, resolveFlags } from "../src/config.js";
import { createApi } from "../src/api.js";
import { manualUpiConfig, providerStatus } from "../src/production.js";

test("all real-production flags default OFF and only exact 1 enables", () => {
  assert.ok(Object.values(resolveFlags({})).every((v) => v === false));
  const flags = resolveFlags({ FEATURE_COMMISSION: "1", FEATURE_MEHNDI: "true", FEATURE_SMS: "yes", FEATURE_REVIEWS: "0" });
  assert.equal(flags.commission, true);
  assert.equal(flags.mehndi, false);
  assert.equal(flags.sms, false);
  assert.equal(flags.reviews, false);
});

test("environment resolution: unset is pilot-legacy, invalid enables nothing", () => {
  assert.equal(resolveEnvironment({}).name, "pilot-legacy");
  assert.equal(resolveEnvironment({ MUHURAT_ENV: "production" }).realProduction, true);
  assert.equal(resolveEnvironment({ MUHURAT_ENV: "staging" }).name, "staging");
  assert.equal(resolveEnvironment({ MUHURAT_ENV: "banana" }).valid, false);
  assert.equal(featureEnabled({ FEATURE_COMMISSION: "1" }, "commission"), false);
  assert.equal(featureEnabled({ MUHURAT_ENV: "banana", FEATURE_COMMISSION: "1" }, "commission"), false);
  assert.equal(featureEnabled({ MUHURAT_ENV: "production", FEATURE_COMMISSION: "1" }, "commission"), true);
});

test("build SHA validated, public config exposes no secrets", () => {
  assert.equal(buildSha({ BUILD_SHA: "A176EE08E0B23CB3" }), "a176ee08e0b23cb3");
  assert.equal(buildSha({ BUILD_SHA: "not-a-sha; rm" }), "unknown");
  const cfg = publicConfig({ MUHURAT_ENV: "production", BUILD_SHA: "a176ee0", RAZORPAY_KEY_SECRET: "secret-value" });
  assert.equal(JSON.stringify(cfg).includes("secret-value"), false);
  assert.equal(cfg.buildSha, "a176ee0");
});

test("explicit production: provider keys alone do not enable manual UPI/Razorpay/SMS/Bedrock", () => {
  const env = { MUHURAT_ENV: "production", MANUAL_UPI_ID: "owner@okhdfcbank",
    RAZORPAY_KEY_ID: "rzp_live_k", RAZORPAY_KEY_SECRET: "s", USE_BEDROCK: "1",
    OTP_PROVIDER: "msg91", OTP_API_KEY: "k", OTP_TEMPLATE_ID: "t" };
  assert.equal(manualUpiConfig(env).configured, false);
  const st = providerStatus(env);
  assert.equal(st.manualUpi.configured, false);
  assert.equal(st.razorpay.configured, false);
  assert.equal(st.otp.smsConfigured, false);
  assert.equal(st.bedrock.configured, false);
  const on = providerStatus({ ...env, FEATURE_MANUAL_UPI: "1", FEATURE_LIVE_PAYMENTS: "1", FEATURE_SMS: "1", FEATURE_BEDROCK: "1" });
  assert.equal(on.manualUpi.configured, true);
  assert.equal(on.razorpay.configured, true);
  assert.equal(on.otp.smsConfigured, true);
  assert.equal(on.bedrock.configured, true);
});

test("pilot-legacy compatibility preserved and health exposes build/config", () => {
  assert.equal(manualUpiConfig({ MANUAL_UPI_ID: "owner@okhdfcbank" }).configured, true);
  const api = createApi({ env: { BUILD_SHA: "a176ee0" } });
  const health = api.handle("GET", "/healthz");
  assert.equal(health.status, 200);
  assert.equal(health.body.buildSha, "a176ee0");
  assert.equal(health.body.environment, "pilot-legacy");
  assert.ok(Object.values(health.body.flags).every((v) => v === false));
  const state = api.handle("GET", "/api/state");
  assert.equal(state.body.backend.config.environment, "pilot-legacy");
  assert.equal(state.body.categoryRegistry.find((c) => c.id === "mehndi").live, false);
});
