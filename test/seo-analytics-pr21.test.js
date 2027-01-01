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
  assert.match(html, /<title>Muhurat Overflow — Party Makeup pooling, Hyderabad first<\/title>/);
  assert.match(html, /name="description" content="[^"]*Hyderabad first; other Indian cities can send an enquiry or join the waitlist/);
  assert.match(html, /rel="canonical" href="https:\/\/muhurat\.amplify\.app\/"/);
  assert.match(html, /property="og:url" content="https:\/\/muhurat\.amplify\.app\/"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.doesNotMatch(html, /book now in (mumbai|delhi|bangalore|chennai|kolkata|pune)/i);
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
    window: {}, navigator: {},
    fetch: (url, opts) => { sent.push({ url, body: JSON.parse(opts.body) }); return Promise.resolve({}); },
    ...extra,
  };
  sandbox.window = sandbox.window || {};
  vm.createContext(sandbox);
  vm.runInContext(read("public/analytics.js"), sandbox);
  return { api: sandbox.window.MuhuratAnalytics, sent, sandbox };
}

test("PR21 analytics: nothing sent without consent + endpoint; PII stripped", () => {
  const { api, sent, sandbox } = loadAnalytics();
  assert.equal(api.track("city_check", { city: "Pune", phone: "9999999999", name: "X" }), false);
  assert.equal(sent.length, 0);
  sandbox.window.MUHURAT_ANALYTICS_ENDPOINT = "https://muhurat.amplify.app/api/analytics";
  api.setConsent(true); // flushes queue
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body, { event: "city_check", props: { city: "pune" } });
  assert.equal(api.track("not_a_real_event", {}), false);
  assert.equal(api.track("enquiry_submit", { city: "Hyderabad", email: "a@b.c", amount: 5000 }), true);
  assert.deepEqual(sent[1].body.props, { city: "hyderabad" });
});

test("PR21 analytics: Do Not Track wins over consent", () => {
  const { api, sent } = loadAnalytics({ navigator: { doNotTrack: "1" } });
  assert.equal(api.setConsent(true), false);
  assert.equal(api.track("page_view", {}), false);
  assert.equal(sent.length, 0);
  const src = read("public/analytics.js");
  assert.doesNotMatch(src, /document\.cookie\s*=|localStorage\.|sessionStorage\.|window\.localStorage/);
});
