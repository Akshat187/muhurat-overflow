import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read = (f) => readFile(new URL("../public/" + f, import.meta.url), "utf8");
test("review fixes: textarea chat, progressbar, join vendor, sticky summary", async () => {
  const html = await read("index.html");
  assert.match(html, /<textarea id="chat" rows="2"/);
  assert.match(html, /role="progressbar"/);
  assert.match(html, /id="joinForm"/);
  assert.match(html, /id="vendorList"/);
  assert.match(html, /id="stickySummary"/);
  assert.match(html, /aria-live="polite"/);
  assert.ok(!html.includes("Judge Reset"), "admin role replaces Judge Reset chip");
});
test("review fixes: CSS guards, 44px targets, mobile table cards, desktop two-column", async () => {
  const css = await read("style.css");
  assert.match(css, /box-sizing:border-box/);
  assert.match(css, /min-height:44px/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /attr\(data-label\)/);
  assert.match(css, /@media\(min-width:1024px\)/);
  assert.match(css, /grid-template-areas:"pool add"/);
  assert.match(css, /font:inherit/);
});
test("app escapes user text, human status, totals row, vendorId booking", async () => {
  const js = await read("app.js");
  assert.match(js, /const esc =/);
  assert.match(js, /assignStatus\[a\.status\]/);
  assert.match(js, /<tfoot>/);
  assert.match(js, /vendorId: f\.get\("vendorId"\)/);
  assert.match(js, /Intl\.NumberFormat\("en-IN"/);
});

test("ChatGPT final design: Style 1 homepage + Style 3 dashboards, ring, bottom nav", async () => {
  const html = await read("index.html");
  const css = await read("style.css");
  const js = await read("app.js");
  assert.match(html, /class="card ticket" id="poolCard"/);
  assert.match(html, /id="seatStamp"/); assert.match(html, /id="seats"/);
  assert.match(html, /id="moneyStrip"/); assert.match(html, /id="howSteps"/);
  assert.match(html, /id="poolRing"/); assert.match(html, /class="bottomnav"/);
  assert.match(html, /id="navHow"/); assert.match(html, /id="faq"/); assert.match(html, /id="joinNetwork"/);
  assert.match(css, /--maroon:#651D32/); assert.match(css, /--ivory:#F8F4EC/);
  assert.match(css, /--gold:#C49A55/); assert.match(css, /--sage:#7B8972/);
  assert.match(css, /Playfair Display/); assert.match(css, /conic-gradient/);
  assert.match(css, /\.seat\.empty/); assert.match(css, /\.bottomnav/);
  assert.ok(!css.includes("#ffcf3f"), "Design C turmeric removed");
  assert.match(js, /seatsLeft/); assert.match(js, /yourSalon/); assert.match(js, /--pct/);
  const { STRINGS } = await import("../public/i18n.js");
  assert.match(STRINGS.en.heroTitle, /Pool\. Plan\. Prosper\./);
  assert.ok(STRINGS.hi.ticketTitle.length > 0);
  assert.ok(STRINGS.hi.faq1Q.length > 0 && STRINGS.en.bottomPools === "Pools");
});

test("ChatGPT all-pages plan: how/salon/artist/admin views + find filters, real login, no fake payment", async () => {
  const html = await read("index.html");
  const js = await read("app.js");
  for (const v of ["pool", "how", "find", "vendor", "salon", "artist", "admin"])
    assert.match(html, new RegExp(`data-view="${v}"`), `view ${v}`);
  for (const id of ["salonDash", "artistDash", "adminDash", "salonSummary", "artistOffer", "adminSummary", "findService", "verifiedOnly", "traceCard", "addCard", "poolCard", "joinCard"])
    assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(js, /renderDashboards/);
  assert.match(html, /id="loginForm"/); assert.match(html, /id="registerForm"/); assert.ok(!/card number|pay now/i.test(html), "no fake payment");
  const { STRINGS } = await import("../public/i18n.js");
  for (const k of ["navSalon", "navArtist", "navAdmin", "salonDashTitle", "artistDashTitle", "adminDashTitle", "verifiedOnly"])
    assert.ok(STRINGS.en[k] && STRINGS.hi[k], k);
});
