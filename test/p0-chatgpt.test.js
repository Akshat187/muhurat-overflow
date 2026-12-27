import { test } from "node:test";
import { DEMO_DATE } from "../src/api.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read = (f) => readFile(new URL("../public/" + f, import.meta.url), "utf8");

test("ChatGPT P0: pool hero money clarity, fill steps, human activity, EN+HI", async () => {
  const html = await read("index.html"), css = await read("style.css"), js = await read("app.js");
  for (const id of ["seatsLeftBig","poolMeta","moreNeeded","fillSteps","artistStatus","moneyGross","totalsNote","salonPoolStatus","salonArtistStatus","artistCommitments","artistBackupStatus","adminSeedBtn","adminResetBtn","adminActivityBtn"])
    assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /class="subnav"/);
  assert.match(html, /<button type="button" id="stickySummary"/);
  assert.ok(!/Judge Trace|जज ट्रेस/.test(html), "no Judge Trace in user-facing HTML");
  assert.match(css, /env\(safe-area-inset-bottom/);
  assert.match(css, /hero-short\{display:block/);
  assert.match(js, /humanEvent/); assert.match(js, /artistStatusText/);
  assert.match(js, /IntersectionObserver/);
  const { STRINGS } = await import("../public/i18n.js");
  for (const lang of ["en","hi"]) {
    const s = STRINGS[lang];
    for (const k of ["heroShort","whatHappens","fillStep5","moneyGross","moneyNote","salonGross","salonBalance","commitments","adminActivePools","reviewVerification"])
      assert.ok(s[k], `${lang}.${k}`);
    assert.ok(s.eventLabels.booking_added && s.eventLabels.backup_reassigned, `${lang} event labels`);
    assert.ok(!/Judge Trace|जज ट्रेस/.test(JSON.stringify(s)), `${lang} no Judge Trace wording`);
  }
  assert.match(STRINGS.en.heroSub, /Bring salons/);
  assert.equal(STRINGS.en.moreNeeded(2), "2 more needed to complete the route");
  assert.equal(STRINGS.en.artistAccept, "Accept full-day route");
});

test("ChatGPT P0 core: 4/6 -> 6/6, slot-full rejected, backup reject = unfilled, no false confirm", async () => {
  const { createDemoApi } = await import("../public/demo-engine.js");
  const api = createDemoApi();
  let r = api.handle("POST", "/api/seed", {});
  assert.equal(r.body.pools[0].counter, 4);
  r = api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", slot: "10:00", count: 1, pricePer: 5000, idempotencyKey: "p0-full" });
  assert.ok(r.status >= 400, "full slot / 7th-style booking rejected");
  r = api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000, idempotencyKey: "p0-six" });
  assert.equal(r.body.pool.counter, 6);
  assert.equal(r.body.pool.assignment.status, "awaiting_accept", "not confirmed before accept");
  const poolId = r.body.pool.id, first = r.body.pool.assignment.artist.id;
  r = api.handle("POST", "/api/reject", { poolId, artistId: first });
  r = api.handle("GET", "/api/state", {});
  assert.equal(r.body.pools[0].assignment.status, "awaiting_accept", "backup invited, not confirmed");
  const backup = r.body.pools[0].assignment.artist.id;
  assert.notEqual(backup, first);
  api.handle("POST", "/api/reject", { poolId, artistId: backup });
  r = api.handle("GET", "/api/state", {});
  assert.equal(r.body.pools[0].status, "unfilled");
  assert.notEqual(r.body.pools[0].assignment.status, "accepted");
});
