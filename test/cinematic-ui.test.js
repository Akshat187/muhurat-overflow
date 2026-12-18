import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
test("cinematic design system and selective glass", () => {
  for (const x of ["--burgundy", "--champagne", "--ivory", "backdrop-filter"]) assert.ok(css.includes(x), x);
  assert.ok(!/Sofia|Marco/i.test(html + css + js));
});
test("story sequence bride salons artist backup fee", () => {
  const order = ["bride-story.webp", "Salon A", "Salon B", "Salon C", "story-artist", "story-backup", "story-money"];
  let at = -1;
  for (const x of order) { const next = html.indexOf(x); assert.ok(next > at, x); at = next; }
  assert.ok(js.includes("currentP += (targetP - currentP)"));
});
test("dashboards alive without obscuring sidebar", () => {
  for (const x of ["salonLive", "artistLive", "adminLive", "toastRegion", "appSkeleton"]) assert.ok(html.includes(x), x);
  for (const x of ["livePanel", "animateCounters", "calendar-grid", "fee-track", "assign-flow"]) assert.ok(js.includes(x) || css.includes(x), x);
  assert.ok(css.includes('content:none!important'));
  assert.ok(css.includes("prefers-reduced-motion"));
  assert.ok(css.includes("section[data-view]>.back"));
  assert.ok(css.includes("margin-left:24px"));
});
test("reference crops differ by section", () => {
  for (const x of ["bride-hero.webp", "bride-story.webp", "salon-artist.webp", "artist-close.webp", "salon-room.webp", "bride-detail.webp"]) assert.ok(html.includes(x) || js.includes(x), x);
});
