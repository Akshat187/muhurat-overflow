import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { poolInviteCopy, isExpiredPool, publicActivityLabel, sanitizePublicCopy } from "../public/ui-state.js";
import { TRACE_SERVICES, pushTrace } from "../src/trace.js";
import { createDemoApi } from "../public/demo-engine.js";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const app = read("public/app.js"), i18n = read("public/i18n.js"), demo = read("public/demo-engine.js");

test("expired demo: only EXPIRED DEMO not-bookable copy, no invitation", () => {
  const expired = { expired: true, status: "open", counter: 4, threshold: 6 };
  assert.equal(isExpiredPool(expired), true);
  const copy = poolInviteCopy(expired);
  assert.equal(copy.stamp, "EXPIRED DEMO");
  assert.match(copy.headline, /EXPIRED DEMO — date passed, not bookable/);
  assert.equal(copy.slotInvite, false);
  for (const inviting of [/SEATS LEFT/i, /more needed/i, /Your salon/i, /Add 2 bookings/i])
    assert.doesNotMatch(`${copy.stamp} ${copy.headline} ${copy.subline}`, inviting);
  // render paths use the expired copy instead of inviting lines
  assert.match(app, /expiredPool \? invite\.stamp : t\(\)\.seatsLeft/);
  assert.match(app, /expiredPool \? invite\.subline : t\(\)\.moreNeeded/);
  assert.match(app, /expiredPool \? invite\.headline/);
  assert.match(app, /EXPIRED DEMO<\/b><small>Not bookable — date passed/);
  assert.match(app, /\$\("#shareBtn"\)\.hidden = expiredPool/);
  // a live pool still invites normally
  assert.equal(poolInviteCopy({ status: "open", counter: 4, threshold: 6 }).slotInvite, true);
});

test("pool activity: no Bedrock/Brevo/Razorpay public names, old entries sanitised", () => {
  assert.equal(publicActivityLabel({ event: "chat_parsed", service: "Bedrock Nova Micro (language only) / local parser fallback" }),
    "Message understood — local parser, rules decide");
  for (const service of Object.values(TRACE_SERVICES))
    assert.doesNotMatch(service, /Bedrock|Brevo|Razorpay/i);
  const store = { trace: [] };
  assert.doesNotMatch(pushTrace(store, "chat_parsed").service, /Bedrock|Brevo|Razorpay/i);
  assert.doesNotMatch(sanitizePublicCopy("Bedrock OFF · Brevo · Razorpay TEST"), /Bedrock|Brevo|Razorpay/i);
  assert.doesNotMatch(app, /esc\(x\.service/); // raw stored service never rendered
  assert.match(app, /publicActivityLabel\(x\)/);
  assert.doesNotMatch(i18n, /Bedrock|Brevo/i);
  assert.doesNotMatch(demo, /Bedrock Nova|Brevo/i);
  const api = createDemoApi();
  api.handle("POST", "/api/parse", { text: "2 extra makeup Hyderabad 4pm 5000 each" });
  const ev = api.handle("GET", "/api/state").body.trace.find((x) => x.event === "chat_parsed");
  assert.match(ev.service, /Message understood — local parser/);
});
