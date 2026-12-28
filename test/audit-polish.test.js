// Remaining audit polish: ticker/banner/safe-area/aria-live/share/receipt,
// rate limiting, PII masking, authz spot checks. Local only, not deployed.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApi } from "../src/api.js";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const i18n = readFileSync(new URL("../public/i18n.js", import.meta.url), "utf8");
const H = { "x-source-ip": "203.0.113.9" };
const reg = (api, n) => api.handle("POST", "/api/auth/register",
  { role: "salon", name: `Salon ${n}`, email: `s${n}@example.com`, phone: `98123456${String(n).padStart(2, "0")}`,
    area: "Banjara Hills", shopName: `Glow ${n}`, proofLink: 'https://www.instagram.com/glow', password: "password-12345" }, H);

test("ticker has real height and is not clipped", () => {
  assert.match(css, /\.marquee\{min-height:54px;display:flex;align-items:center/);
  assert.match(css, /@media\(max-width:640px\)\{[\s\S]*?\.marquee\{min-height:48px/);
});

test("mobile banner shortens, desktop keeps full honesty text", () => {
  assert.match(html, /class="banner-full" data-i18n="demoBanner"/);
  assert.match(html, /class="banner-short" data-i18n="demoBannerShort"/);
  assert.match(css, /@media\(max-width:640px\)\{\s*\.banner-full\{display:none\}/);
  assert.equal((i18n.match(/demoBannerShort:/g) || []).length, 2); // EN + HI
});

test("bottom nav safe-area padding reserves space for last content", () => {
  assert.match(css, /body\{padding-bottom:calc\(124px \+ env\(safe-area-inset-bottom,0px\)\)\}/);
  assert.match(css, /\.bottomnav\{padding-bottom:env\(safe-area-inset-bottom,0px\)\}/);
  assert.match(css, /main\{padding-bottom:calc\(28px \+ env\(safe-area-inset-bottom,0px\)\)\}/);
});

test("pool counter and artist status are aria-live", () => {
  assert.match(html, /id="counterText" role="status" aria-live="polite" aria-atomic="true"/);
  assert.match(html, /id="artistStatus" role="status" aria-live="polite"/);
  assert.match(html, /id="stickySummary"[^>]*aria-live="polite"/);
  assert.match(html, /id="bar" role="progressbar"/);
});

test("shareable pool link carries area/date/slot/count/session and prefills validated", () => {
  assert.match(app, /slot: openSlot, count:/);
  assert.match(app, /\["10:00", "13:00", "16:00"\]\.includes\(slot\)/);
  assert.match(app, /count === 1 \|\| count === 2/);
  assert.match(app, /inviteText\([\s\S]*?poolLink\(\)/);
});

test("printable receipt: print CSS hides chrome, receipt shows status/artist/split", () => {
  assert.match(css, /@media print\{[\s\S]*?\.marquee[\s\S]*?#poolReceipt\{border/);
  assert.match(app, /poolStatusMap\[pool\.displayStatus \|\| pool\.status\]/);
  assert.match(html, /id="printReceiptBtn"/);
  assert.match(app, /printReceiptBtn"\)\.onclick = \(\) => window\.print\(\)/);
});

test("login rate limit: 429 with retry-after, identity hashed in snapshot", () => {
  const api = createApi({ rateLimits: { login: [3, 15 * 60 * 1000] } });
  for (let i = 0; i < 3; i++)
    assert.equal(api.handle("POST", "/api/auth/login", { email: "a@example.com", password: "wrong-password" }, H).status, 401);
  const blocked = api.handle("POST", "/api/auth/login", { email: "a@example.com", password: "wrong-password" }, H);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error, "RATE_LIMITED");
  assert.ok(Number(blocked.headers["retry-after"]) > 0);
  const snap = api.snapshot();
  assert.ok(!snap.includes("203.0.113.9"), "raw IP must not be stored");
  assert.ok(!snap.includes("a@example.com|"), "raw identity must not be stored");
  assert.ok(api.store.audit.some((x) => x.action === "rate_limited" && x.details.bucket === "login"));
});

test("register and anonymous vendor join are rate limited", () => {
  const api = createApi({ rateLimits: { register: [2, 3600e3], vendorJoin: [2, 3600e3] } });
  assert.equal(reg(api, 1).status, 201);
  assert.equal(reg(api, 2).status, 201);
  // different email, same IP: register bucket is IP+email, so use same email domain identity check via login-style repeat
  const again = createApi({ rateLimits: { register: [1, 3600e3] } });
  assert.equal(reg(again, 3).status, 201);
  assert.equal(reg(again, 3).status, 429);
  const join = (n) => api.handle("POST", "/api/vendors",
    { shopName: `Shop ${n}`, ownerName: "Owner", area: "Banjara Hills", phone: "9812345678",
      type: "salon", workType: "party-makeup", dayRate: 6000, proofLink: "https://www.instagram.com/x" }, H);
  join(1); join(2);
  assert.equal(join(3).status, 429);
});

test("parse route is rate limited per session", () => {
  const api = createApi({ rateLimits: { parse: [2, 3600e3] } });
  const h = { ...H, "x-demo-session": "11111111-1111-4111-8111-111111111111" };
  assert.equal(api.handle("POST", "/api/parse", { text: "25 Dec 2 makeup" }, h).status, 200);
  assert.equal(api.handle("POST", "/api/parse", { text: "25 Dec 2 makeup" }, h).status, 200);
  assert.equal(api.handle("POST", "/api/parse", { text: "25 Dec 2 makeup" }, h).status, 429);
});

test("PII: public state masks phones, no full phone/email of others leaks", () => {
  const api = createApi();
  const r = reg(api, 7);
  assert.equal(r.status, 201);
  const anon = api.handle("GET", "/api/state", {}, {}).body;
  const text = JSON.stringify(anon);
  assert.ok(!text.includes("9812345607"), "full phone must not leak");
  assert.ok(!text.includes("5607"), "pending vendor hidden from public state");
  assert.ok(!text.includes("s7@example.com"), "other user email must not leak");
  assert.equal(anon.me, null);
});

test("authz spot checks: salon cannot approve vendor or read admin backup", () => {
  const api = createApi();
  const r = reg(api, 8);
  const auth = { authorization: `Bearer ${r.body.token}` };
  assert.equal(api.handle("POST", `/api/vendors/${r.body.user.vendorId}/approve`, {}, auth).status, 403);
  assert.equal(api.handle("GET", "/api/admin/backup", {}, auth).status, 403);
  assert.equal(api.handle("GET", "/api/admin/backup", {}, {}).status, 401);
});
