import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createStore, seedDemoVendors, findVendors, joinVendor } from "../src/rules.js";

test("find vendors: budget + area filter, cheapest first, pending hidden", () => {
  const store = seedDemoVendors(createStore());
  const all = findVendors([...store.vendors.values()], { budget: 15000, area: "Sector 12" });
  assert.deepEqual(all.map((v) => v.dayRate), [9000, 11000, 14000]);
  assert.ok(all.every((v) => v.status === "demo" && !v.verified), "sample vendors never verified");
  assert.ok(!all.some((v) => v.id === "sample-glow"), "pending application hidden");
  assert.deepEqual(findVendors([...store.vendors.values()], { budget: 10000, area: "" }).map((v) => v.id), ["demo-salon-a"]);
  assert.equal(findVendors([...store.vendors.values()], { budget: 40000, area: "Nowhere" }).length, 0);
  joinVendor(store, { shopName: "Glow Studio", ownerName: "Riya", area: "Sector 12", phone: "9812345678", type: "salon", dayRate: 5000, proofLink: "https://www.instagram.com/glow" });
  assert.ok(!findVendors([...store.vendors.values()], { budget: 40000 }).some((v) => v.shopName === "Glow Studio"), "new pending vendor hidden until approved");
});

test("pool-first page: pool before services/vendor/find, coming-next honest, no fake call links", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const at = (id) => html.indexOf(id);
  assert.ok(at('id="view-pool"') < at('id="view-vendor"') && at('id="view-vendor"') < at('id="view-find"'));
  assert.ok(at('id="poolCard"') < at('id="servicesCard"'), "live pool above services");
  assert.ok(at('id="poolCard"') < at('id="joinCard"') && at('id="poolCard"') < at('id="findCard"'));
  assert.equal((html.match(/data-i18n="comingNext"/g) || []).length, 7, "7 categories coming next, only makeup live");
  assert.equal((html.match(/data-i18n="livePool"/g) || []).length, 1);
  assert.ok(!html.includes("tel:") && !html.includes("wa.me"), "no fake real call/WhatsApp links");
  assert.match(html, /id="locBtn"/); assert.match(html, /data-budget="15000"/);
  const js = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(js, /navigator\.geolocation/);
  assert.match(js, /\/api\/vendors\/find/);
  assert.match(js, /sampleCallNote/);
});
