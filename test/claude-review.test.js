import test from "node:test";
import { DEMO_DATE } from "../src/api.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStore, seedDemoVendors, addBooking, cancelBooking, commitShare, splitFee } from "../src/rules.js";
import { createApi } from "../src/api.js";
import { STRINGS } from "../public/i18n.js";
import { createDemoApi } from "../public/demo-engine.js";

const bk = (count, pricePer = 5000) => ({ count, pricePer });

test("splitFee by bookings: 6/6 is ₹750/booking, demo numbers unchanged", () => {
  assert.deepEqual(splitFee([bk(2), bk(2), bk(2)], 4500), [1500, 1500, 1500]);
  assert.deepEqual(splitFee([bk(2), bk(2), bk(2)], 4800), [1600, 1600, 1600]);
});

test("splitFee rounding sums exactly: ₹4,700 -> 1567/1567/1566", () => {
  const shares = splitFee([bk(2), bk(2), bk(2)], 4700);
  assert.deepEqual(shares, [1567, 1567, 1566]);
  assert.equal(shares.reduce((a, b) => a + b, 0), 4700);
});

test("splitFee partial pool 5/6: ₹900/booking, 1800/1800/900, after fee 8200/8200/4100", () => {
  const bookings = [bk(2), bk(2), bk(1)];
  const shares = splitFee(bookings, 4500);
  assert.deepEqual(shares, [1800, 1800, 900]);
  assert.deepEqual(bookings.map((b, i) => b.count * b.pricePer - shares[i]), [8200, 8200, 4100]);
});

test("split frozen at lock: cancel after 6/6 blocked, split immutable", () => {
  const api = createApi();
  const poolId = api.state().pools[0].id;
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 });
  const a = api.state().pools[0].assignment;
  assert.equal(a.splitFrozen, true);
  assert.ok(Object.isFrozen(a.split) && Object.isFrozen(a.split[0]));
  assert.throws(() => { a.split[0].feeShare = 1; }, TypeError);
  assert.equal(api.handle("POST", "/api/bookings/cancel", { poolId, vendorId: "demo-salon-a" }).status, 422);
  assert.deepEqual(api.state().pools[0].assignment.split.map((x) => x.feeShare), [1500, 1500, 1500]);
});

test("salon commitment tap before lock, idempotent, outsider/locked blocked", () => {
  const api = createApi();
  const poolId = api.state().pools[0].id;
  assert.equal(api.handle("POST", "/api/commit-share", { poolId, vendorId: "demo-salon-a", customerConsent: true }).status, 200);
  api.handle("POST", "/api/commit-share", { poolId, vendorId: "demo-salon-a", customerConsent: true });
  assert.deepEqual(api.state().pools[0].commitments, ["demo-salon-a"]);
  assert.equal(api.handle("POST", "/api/commit-share", { poolId, vendorId: "demo-salon-c" }).body.error, "NOT_IN_POOL");
  assert.ok(api.state().trace.some((x) => x.event === "salon_committed_share" && x.tag === "rules"));
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 });
  assert.equal(api.handle("POST", "/api/commit-share", { poolId, vendorId: "demo-salon-b" }).body.error, "POOL_CLOSED");
});

test("trace tags: chat is ai-language, money events are rules", () => {
  const api = createApi();
  api.handle("POST", "/api/parse", { text: "25 Dec 2 extra makeup Sector 12 4pm 5000 each" });
  const trace = api.state().trace;
  assert.equal(trace.find((x) => x.event === "chat_parsed").tag, "ai-language");
  assert.ok(trace.filter((x) => x.event !== "chat_parsed").every((x) => x.tag === "rules"));
});

test("demo engine parity: commit-share + booking split + trace tag", () => {
  const demo = createDemoApi();
  const poolId = demo.state().pools[0].id;
  assert.equal(demo.handle("POST", "/api/commit-share", { poolId, vendorId: "demo-salon-b", customerConsent: true }).status, 200);
  demo.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", slot: "16:00", count: 2, pricePer: 5000, date: DEMO_DATE, area: "Sector 12" });
  const p = demo.state().pools[0];
  assert.deepEqual(p.assignment.split.map((x) => x.feeShare), [1500, 1500, 1500]);
  assert.equal(p.assignment.splitFrozen, true);
  assert.deepEqual(p.commitments, ["demo-salon-b"]);
});

test("UI: without/with toggle default With pool, assumptions, after-artist-fee wording EN+HI", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /data-pool-mode="without" aria-pressed="false"/);
  assert.match(html, /data-pool-mode="with" aria-pressed="true"/);
  assert.match(html, /id="withoutPoolPanel" hidden/);
  assert.match(html, /id="assumptionsCard"/);
  assert.match(html, /id="poolFeeApproval"/);
  for (const lang of ["en", "hi"]) {
    const s = STRINGS[lang];
    for (const k of ["withoutPool", "withPool", "withoutPoolText", "commitBtn", "commitNote", "assumptionsTitle", "assumptionsText", "traceRules", "traceAi"])
      assert.ok(s[k], `${lang}.${k}`);
    assert.match(s.assumptionsText, /9,000/);
    assert.match(s.withoutPoolText, /₹0/);
  }
  assert.equal(STRINGS.en.keeps, "After artist fee");
  assert.equal(STRINGS.en.moneyKeeps, "After artist fee");
  assert.doesNotMatch(STRINGS.en.feeApprovalText("a", "b", "c", "d", "e", "f"), /salon keeps/);
  assert.match(STRINGS.en.feeApprovalText("a", "b", "c", "d", "e", "f"), /Your share changes c → d/);
  assert.doesNotMatch(STRINGS.en.feeApprovalText("a", "b", "c", "d", "e", "f"), /\+₹100/);
});
