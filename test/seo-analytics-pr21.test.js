import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { resolveFlags, featureEnabled } from "../src/config.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const html = read("public/index.html");

test("PR21 SEO: honest title/description/canonical/OG, Hyderabad first", () => {
  assert.match(html, /<title>Muhurat Overflow — Preparing Party Makeup pooling, Hyderabad first<\/title>/);
  assert.match(html, /property="og:title" content="Muhurat Overflow — Preparing Party Makeup pooling, Hyderabad first"/);
  assert.match(html, /name="twitter:title" content="Muhurat Overflow — Preparing Party Makeup pooling, Hyderabad first"/);
  assert.doesNotMatch(html, /Muhurat Overflow — Party Makeup pooling, Hyderabad first/);
  assert.match(html, /name="description" content="[^"]*Hyderabad first; other Indian cities can send an enquiry or join the waitlist/);
  assert.match(html, /rel="canonical" href="https:\/\/muhurat\.amplify\.app\/"/);
  assert.match(html, /property="og:url" content="https:\/\/muhurat\.amplify\.app\/"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.doesNotMatch(html, /book now in (mumbai|delhi|bangalore|chennai|kolkata|pune)/i);
  // Honest tense: booking is not open yet; no present-tense pooling claim.
  assert.match(html, /Booking is not open yet/);
  assert.doesNotMatch(html, /Muhurat pools compatible|Nearby salons pool compatible|Party Makeup booking pooling/);
});

test("PR21 SEO: sitemap one URL, robots points to it, no thin city pages", () => {
  const sitemap = read("public/sitemap.xml");
  assert.equal((sitemap.match(/<loc>/g) || []).length, 1);
  assert.match(sitemap, /<loc>https:\/\/muhurat\.amplify\.app\/<\/loc>/);
  assert.doesNotMatch(sitemap, /(hyderabad|mumbai|delhi|bangalore|chennai|pune)/i);
  assert.match(read("public/robots.txt"), /Sitemap: https:\/\/muhurat\.amplify\.app\/sitemap\.xml/);
});

test("PR21 SEO: JSON-LD WebSite only, no fake rating/price/offer/address", () => {
  const m = html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/);
  assert.ok(m, "JSON-LD present");
  const data = JSON.parse(m[1]);
  assert.equal(data["@type"], "WebSite");
  assert.equal(data.url, "https://muhurat.amplify.app/");
  for (const banned of ["aggregateRating", "review", "offers", "priceRange", "address", "openingHours", "telephone"]) {
    assert.equal(data[banned], undefined, banned);
  }
});

test("PR21 analytics: flag OFF by default, exact 1 + explicit env only", () => {
  assert.equal(resolveFlags({}).analytics, false);
  assert.equal(resolveFlags({ FEATURE_ANALYTICS: "true" }).analytics, false);
  assert.equal(featureEnabled({ FEATURE_ANALYTICS: "1" }, "analytics"), false);
  assert.equal(featureEnabled({ MUHURAT_ENV: "production", FEATURE_ANALYTICS: "1" }, "analytics"), true);
  assert.match(read(".env.example"), /^FEATURE_ANALYTICS=$/m);
});

function loadAnalytics(extra = {}) {
  const sent = [];
  const sandbox = {
    window: { location: { origin: "https://muhurat.amplify.app" }, MUHURAT_ANALYTICS_ENABLED: true }, navigator: {}, URL,
    fetch: (url, opts) => { sent.push({ url, body: JSON.parse(opts.body) }); return Promise.resolve({}); },
    ...extra,
  };
  sandbox.window = sandbox.window || {};
  vm.createContext(sandbox);
  vm.runInContext(read("public/analytics.js"), sandbox);
  return { api: sandbox.window.MuhuratAnalytics, sent, sandbox };
}

test("PR21 analytics: browser flag fail-closed unless exactly boolean true", () => {
  const { api, sent, sandbox } = loadAnalytics();
  sandbox.window.MUHURAT_ANALYTICS_ENDPOINT = "/api/analytics";
  api.setConsent(true);
  for (const flag of [undefined, false, "1", 1, "true", null]) {
    sandbox.window.MUHURAT_ANALYTICS_ENABLED = flag;
    assert.equal(api._enabled(), false, String(flag));
    assert.equal(api.track("page_view", {}), false, String(flag));
  }
  assert.equal(sent.length, 0);
  sandbox.window.MUHURAT_ANALYTICS_ENABLED = true;
  assert.equal(api._enabled(), true);
  assert.equal(api.track("page_view", {}), true);
  assert.equal(sent.length, 1);
  // Shipped deploy config defaults OFF with no endpoint.
  const config = read("public/config.js");
  assert.match(config, /window\.MUHURAT_ANALYTICS_ENABLED = false;/);
  assert.match(config, /window\.MUHURAT_ANALYTICS_ENDPOINT = "";/);
});

test("PR21 analytics: pre-consent events dropped, never flushed; PII stripped", () => {
  const { api, sent, sandbox } = loadAnalytics();
  sandbox.window.MUHURAT_ANALYTICS_ENDPOINT = "https://muhurat.amplify.app/api/analytics";
  // Before consent: dropped, not queued.
  assert.equal(api.track("city_check", { city: "Pune", phone: "9999999999", name: "X" }), false);
  assert.equal(api.track("enquiry_submit", { city: "Pune" }), false);
  assert.equal(api.track("waitlist_submit", { city: "Pune" }), false);
  assert.equal(sent.length, 0);
  assert.equal(api._queueLength(), 0);
  // Granting consent later must NOT flush the pre-consent events.
  api.setConsent(true);
  assert.equal(sent.length, 0);
  assert.equal(api._queueLength(), 0);
  // Only events tracked after consent are sent.
  assert.equal(api.track("city_check", { city: "Pune", phone: "9999999999", name: "X" }), true);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body, { event: "city_check", props: { city: "pune" } });
  assert.equal(api.track("not_a_real_event", {}), false);
  assert.equal(api.track("enquiry_submit", { city: "Hyderabad", email: "a@b.c", amount: 5000 }), true);
  assert.deepEqual(sent[1].body, { event: "enquiry_submit", props: { city: "hyderabad" } });
  assert.equal(api.track("waitlist_submit", { city: "Pune", phone: "9999999999" }), true);
  assert.deepEqual(sent[2].body, { event: "waitlist_submit", props: { city: "pune" } });
  // Revoking consent drops again immediately.
  api.setConsent(false);
  assert.equal(api.track("page_view", {}), false);
  assert.equal(sent.length, 3);
});

test("PR21 analytics: enquiry/waitlist submit use their own event names", () => {
  const ui = read("public/production-ui.js");
  // City check keeps city_check; the enquiry/waitlist form must not reuse it.
  assert.equal((ui.match(/track\("city_check"/g) || []).length, 1);
  assert.match(ui, /track\(kind === "waitlist" \? "waitlist_submit" : "enquiry_submit"/);
  assert.match(ui, /city: body\.city/);
});

test("PR21 analytics: Do Not Track wins over consent", () => {
  const { api, sent } = loadAnalytics({ navigator: { doNotTrack: "1" } });
  assert.equal(api.setConsent(true), false);
  assert.equal(api.track("page_view", {}), false);
  assert.equal(sent.length, 0);
  const src = read("public/analytics.js");
  assert.doesNotMatch(src, /document\.cookie\s*=|localStorage\.|sessionStorage\.|window\.localStorage/);
});

test("PR21 analytics: endpoint must be first-party same-origin", () => {
  const { api, sent, sandbox } = loadAnalytics();
  api.setConsent(true);
  const rejected = [
    "https://evil.example.com/collect",
    "https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com/analytics",
    "//evil.example.com/collect",
    "http://muhurat.amplify.app/api/analytics",
    "https://user:pass@muhurat.amplify.app/api/analytics",
    "javascript:alert(1)",
    "",
  ];
  for (const endpoint of rejected) {
    sandbox.window.MUHURAT_ANALYTICS_ENDPOINT = endpoint;
    assert.equal(api._endpoint(), "", endpoint);
    assert.equal(api.track("page_view", {}), false, endpoint);
  }
  assert.equal(sent.length, 0);
  for (const endpoint of ["/api/analytics", "https://muhurat.amplify.app/api/analytics"]) {
    sandbox.window.MUHURAT_ANALYTICS_ENDPOINT = endpoint;
    assert.equal(api.track("page_view", {}), true, endpoint);
  }
  assert.equal(sent.length, 2);
  assert.ok(sent.every((r) => r.url.startsWith("https://muhurat.amplify.app/")));
});

test("PR21 analytics: enum-only properties, PII cannot smuggle via allowed keys", () => {
  const { api, sent, sandbox } = loadAnalytics();
  sandbox.window.MUHURAT_ANALYTICS_ENDPOINT = "/api/analytics";
  api.setConsent(true);
  // PII typed into allowed keys: city collapses to other, rest dropped.
  assert.equal(api.track("city_check", {
    city: "9999999999", category: "a@b.c", status: "Akshat 9999999999",
    source: "https://evil.example.com/?phone=9999999999",
  }), true);
  assert.deepEqual(sent[0].body, { event: "city_check", props: { city: "other" } });
  assert.equal(api.track("enquiry_submit", {
    city: "Some Unlisted Town", category: "party-makeup", status: "enquiry",
  }), true);
  assert.deepEqual(sent[1].body.props,
    { city: "other", category: "party-makeup", status: "enquiry" });
  // Registry city + alias + valid enums survive; non-strings dropped.
  assert.equal(api.track("waitlist_submit", {
    city: "Bangalore", category: "mehndi", status: "waitlist_open",
    source: "instagram",
  }), true);
  assert.deepEqual(sent[2].body.props, {
    city: "bengaluru", category: "mehndi", status: "waitlist_open",
    source: "instagram",
  });
  assert.equal(JSON.stringify(api._sanitise({ city: 5000, status: ["enquiry"], source: null })), "{}");
  assert.equal(JSON.stringify(api._sanitise({ city: "Hyderabad" })), '{"city":"hyderabad"}');
});

test("PR21 doc: events table, first-party rule, SentinelTrace separation", () => {
  const doc = read("docs/seo-analytics-pr21.md");
  for (const event of ["page_view", "city_check", "enquiry_submit",
    "waitlist_submit", "artist_apply_click", "salon_apply_click"]) {
    assert.match(doc, new RegExp("`" + event + "`"), event);
  }
  assert.match(doc, /same-origin/);
  assert.match(doc, /SentinelTrace is separate from analytics/);
  assert.match(doc, /do \*\*not\*\* enable, disable or govern/);
  assert.match(doc, /MUHURAT_ANALYTICS_ENABLED/);
  assert.match(doc, /do\s+not claim it is consent-first/);
  // Truth gate: script tag loads async, so copy must not claim consent-first.
  assert.match(html, /SentinelTrace security telemetry script loads async/);
  assert.doesNotMatch(html, /SentinelTrace telemetry is consent-first/);
});
