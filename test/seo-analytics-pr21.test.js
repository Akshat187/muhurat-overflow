import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { resolveFlags, featureEnabled, publicConfig, analyticsEndpoint } from "../src/config.js";
import { STRINGS } from "../public/i18n.js";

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
  // Runtime title: applyLang overwrites document.title from i18n, so the
  // EN/HI runtime titles must carry the same preparing qualification.
  assert.equal(STRINGS.en.title, "Muhurat Overflow — Preparing Party Makeup pooling, Hyderabad first");
  assert.equal(STRINGS.hi.title, "Muhurat Overflow — पार्टी मेकअप पूलिंग की तैयारी, पहले हैदराबाद");
  assert.doesNotMatch(read("public/i18n.js"), /peak wedding date, no booking wasted|शादी की सबसे व्यस्त तारीख/);
});

test("PR21 runtime title: actual public/app.js sets EN/HI/invalid titles", async () => {
  // Execute the whole shipped app.js module body (imports supplied from the
  // real i18n module / inert map+state helpers), including its initial
  // applyLang(lang) call and the real [data-lang] click handlers. Extracting
  // applyLang alone would pass even if initial load left a stale title or the
  // buttons were never wired.
  const app = read("public/app.js").replace(/^import[\s\S]*?;$/gm, "");
  assert.doesNotMatch(app, /^import /m);

  const boot = ({ search = "", storedLang = null, strings = STRINGS } = {}) => {
    const cache = new Map();
    const makeEl = (selector = "") => {
      const el = {
        selector, dataset: {}, value: "", textContent: "", innerHTML: "",
        hidden: false, disabled: false, checked: false, offsetHeight: 1000,
        style: { setProperty() {} },
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        elements: new Proxy({}, { get: (target, key) =>
          target[key] ??= { value: key === "slot" ? "10:00" : "", addEventListener() {} } }),
        setAttribute(name, value) { this[name] = value; },
        getAttribute() { return null; },
        addEventListener() {}, appendChild() {}, append() {}, remove() {},
        focus() {}, scrollIntoView() {}, closest: () => null,
        getBoundingClientRect: () => ({ top: 0 }),
        querySelector: (sel) => getEl(sel), querySelectorAll: () => [],
      };
      return el;
    };
    const getEl = (sel) => cache.get(sel) ?? cache.set(sel, makeEl(sel)).get(sel);
    const langButtons = ["en", "hi"].map((lang) => {
      const el = makeEl(); el.dataset.lang = lang; return el;
    });
    const i18nEl = makeEl(); i18nEl.dataset.i18n = "howTitle";
    const stored = storedLang ? { "muhurat-lang": storedLang } : {};
    const storage = {
      getItem: (k) => stored[k] ?? null,
      setItem: (k, v) => { stored[k] = String(v); },
      removeItem: (k) => { delete stored[k]; },
    };
    const document = {
      title: "stale title", documentElement: makeEl(), body: makeEl(),
      querySelector: getEl,
      querySelectorAll: (sel) =>
        sel === "[data-lang]" ? langButtons : sel === "[data-i18n]" ? [i18nEl] : [],
      addEventListener() {}, createElement: () => makeEl(),
    };
    const sandbox = {
      console, STRINGS: strings, document,
      localStorage: storage,
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      location: { search, hash: "", hostname: "localhost", origin: "http://localhost" },
      navigator: {}, URLSearchParams, Intl, AbortController,
      crypto: { randomUUID: () => "00000000-4000-4000-8000-000000000001" },
      fetch: () => Promise.reject(new Error("offline")),
      matchMedia: () => ({ matches: true, addEventListener() {} }),
      requestAnimationFrame: () => 0, addEventListener() {}, scrollTo() {}, performance: { now: () => 0 },
      innerHeight: 800, scrollY: 0,
      IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
      setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
      resolveMapPoint: () => null, googlePlaceEmbedUrl: () => "",
      googleDirectionsEmbedUrl: () => "", googleDirectionsLink: () => "",
      googlePlaceLink: () => "", deriveSalonNextAction: () => ({}),
      retryApiRequest: async (fn) => fn(), isRetryableApiRequest: () => false,
      findServiceMessage: () => "", poolInviteCopy: () => "",
      publicActivityLabel: () => "", derivePoolStage: () => "",
      deriveFee: () => 0, deriveSalonMoney: () => ({}),
      deriveNextAppointment: () => null, deriveArtistBlocks: () => [],
      deriveLedger: () => ({}), sortedBookings: () => [], poolSourceKey: () => "",
    };
    sandbox.window = sandbox; sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(app, sandbox, { filename: "public/app.js" });
    return { document, langButtons, i18nEl, stored };
  };

  // Initial load replaces the stale static title in both languages, an
  // invalid ?lang= falls back to English, and a stored Hindi choice is used.
  for (const [opts, lang] of [
    [{ search: "?lang=en" }, "en"],
    [{ search: "?lang=hi" }, "hi"],
    [{ search: "?lang=xx" }, "en"],
    [{ storedLang: "hi" }, "hi"],
    [{ storedLang: "xx" }, "en"],
  ]) {
    const { document, stored } = boot(opts);
    assert.equal(document.title, STRINGS[lang].title, JSON.stringify(opts));
    assert.equal(document.documentElement.lang, lang);
    assert.equal(stored["muhurat-lang"], lang);
  }

  // The shipped buttons switch the actual title both ways.
  const { document, langButtons, i18nEl, stored } = boot({ search: "?lang=en" });
  assert.equal(typeof langButtons[1].onclick, "function");
  langButtons[1].onclick();
  assert.equal(document.title, STRINGS.hi.title);
  assert.equal(document.documentElement.lang, "hi");
  assert.equal(stored["muhurat-lang"], "hi");
  assert.equal(i18nEl.textContent, STRINGS.hi.howTitle);
  assert.deepEqual(langButtons.map((b) => b["aria-pressed"]), ["false", "true"]);
  langButtons[0].onclick();
  assert.equal(document.title, STRINGS.en.title);
  assert.equal(document.documentElement.lang, "en");
  assert.deepEqual(langButtons.map((b) => b["aria-pressed"]), ["true", "false"]);

  // Title guard: an invalid/undefined/empty i18n title must never blank the
  // tab, show "undefined", or leave the stale previous title in place.
  const clone = () => JSON.parse(JSON.stringify(STRINGS));
  for (const bad of [undefined, null, "", "   ", 0, 123, {}, []]) {
    const strings = clone(); strings.hi.title = bad;
    const booted = boot({ search: "?lang=hi", strings });
    assert.equal(booted.document.title, STRINGS.en.title, `hi title ${String(bad)}`);
    assert.ok(booted.document.title.trim(), "nonempty");
    assert.notEqual(booted.document.title, "stale title");
  }
  // Missing language entry entirely also falls back, not stale/undefined.
  const missing = clone(); delete missing.hi.title;
  assert.equal(boot({ search: "?lang=hi", strings: missing }).document.title, STRINGS.en.title);
  // Both titles invalid: static preparing fallback replaces the stale title.
  const bothBad = clone(); bothBad.en.title = ""; bothBad.hi.title = undefined;
  for (const search of ["?lang=en", "?lang=hi"]) {
    const booted = boot({ search, strings: bothBad });
    assert.equal(booted.document.title,
      "Muhurat Overflow — Preparing Party Makeup pooling, Hyderabad first", search);
  }
  // Switching language onto an invalid title replaces a stale title too.
  const switchBad = clone(); switchBad.hi.title = "";
  const switched = boot({ search: "?lang=en", strings: switchBad });
  switched.document.title = "stale title";
  switched.langButtons[1].onclick();
  assert.equal(switched.document.title, STRINGS.en.title);
  assert.equal(switched.document.documentElement.lang, "hi");

  // Stale unqualified titles are rejected at runtime in both languages: a
  // nonempty string is not enough while booking is not open yet. EN must
  // carry preparing/Hyderabad and HI तैयारी/हैदराबाद, with no booking claim.
  const staleEn = [
    "Muhurat Overflow — Party Makeup pooling, Hyderabad first",
    "Muhurat Overflow — Party Makeup pooling in Hyderabad",
    "Muhurat Overflow",
    "Muhurat Overflow — Preparing Party Makeup pooling, Hyderabad first — Book now",
    "Muhurat Overflow — Booking open in Hyderabad",
  ];
  for (const stale of staleEn) {
    const strings = clone(); strings.en.title = stale;
    assert.equal(boot({ search: "?lang=en", strings }).document.title,
      "Muhurat Overflow — Preparing Party Makeup pooling, Hyderabad first", stale);
  }
  const staleHi = [
    "Muhurat Overflow — पार्टी मेकअप पूलिंग, पहले हैदराबाद",
    "Muhurat Overflow — पार्टी मेकअप पूलिंग हैदराबाद",
    "Muhurat Overflow — हैदराबाद में पार्टी मेकअप",
    "Muhurat Overflow — पार्टी मेकअप पूलिंग की तैयारी, पहले हैदराबाद — अभी बुक करें",
    "Muhurat Overflow — हैदराबाद में बुकिंग खुली है",
  ];
  for (const stale of staleHi) {
    const strings = clone(); strings.hi.title = stale;
    assert.equal(boot({ search: "?lang=hi", strings }).document.title,
      STRINGS.en.title, stale);
  }
  // Both stale: static qualified fallback, never either stale title.
  const bothStale = clone();
  bothStale.en.title = staleEn[0]; bothStale.hi.title = staleHi[0];
  for (const search of ["?lang=en", "?lang=hi"]) {
    assert.equal(boot({ search, strings: bothStale }).document.title,
      "Muhurat Overflow — Preparing Party Makeup pooling, Hyderabad first", search);
  }
  // Switching onto a stale HI title replaces the current title with the
  // qualified EN fallback; switching onto a stale EN title uses static.
  const switchStaleHi = clone(); switchStaleHi.hi.title = staleHi[0];
  const switchedHi = boot({ search: "?lang=en", strings: switchStaleHi });
  switchedHi.document.title = "stale title";
  switchedHi.langButtons[1].onclick();
  assert.equal(switchedHi.document.title, STRINGS.en.title);
  const switchStaleEn = clone(); switchStaleEn.en.title = staleEn[0];
  const switchedEn = boot({ search: "?lang=hi", strings: switchStaleEn });
  switchedEn.document.title = "stale title";
  switchedEn.langButtons[0].onclick();
  assert.equal(switchedEn.document.title,
    "Muhurat Overflow — Preparing Party Makeup pooling, Hyderabad first");
  // Qualified wording is accepted (guard is semantic, not an exact pin).
  const qualified = clone();
  qualified.en.title = "Muhurat Overflow — Preparing Party Makeup pooling in Hyderabad first";
  qualified.hi.title = "Muhurat Overflow — हैदराबाद पहले, पार्टी मेकअप पूलिंग की तैयारी";
  assert.equal(boot({ search: "?lang=en", strings: qualified }).document.title, qualified.en.title);
  assert.equal(boot({ search: "?lang=hi", strings: qualified }).document.title, qualified.hi.title);
  await new Promise((resolve) => setImmediate(resolve));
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
  assert.match(read(".env.example"), /^ANALYTICS_ENDPOINT=$/m);
  // Server public config is the browser source of truth.
  assert.deepEqual(publicConfig({}).analytics, { enabled: false, endpoint: "" });
  assert.deepEqual(publicConfig({ FEATURE_ANALYTICS: "1", ANALYTICS_ENDPOINT: "/api/analytics" }).analytics,
    { enabled: false, endpoint: "" });
  assert.deepEqual(publicConfig({ MUHURAT_ENV: "production", FEATURE_ANALYTICS: "1", ANALYTICS_ENDPOINT: "/api/analytics" }).analytics,
    { enabled: true, endpoint: "/api/analytics" });
  for (const bad of ["https://evil.example.com/collect", "//evil.example.com/collect",
    "/api/analytics?x=1", "/api/analytics#x", "api/analytics", "/api//analytics", ""])
    assert.equal(analyticsEndpoint({ ANALYTICS_ENDPOINT: bad }), "", bad);
});

const SERVER_ON = {
  environment: "production", environmentExplicit: true, environmentValid: true,
  flags: { analytics: true }, analytics: { enabled: true, endpoint: "/api/analytics" },
};
function loadAnalytics(extra = {}) {
  const sent = [];
  const serverConfig = "serverConfig" in extra ? extra.serverConfig : SERVER_ON;
  const sandbox = {
    window: { location: { origin: "https://muhurat.amplify.app", hostname: "muhurat.amplify.app" } },
    navigator: {}, URL, Promise,
    fetch: (url, opts = {}) => {
      if (String(url).endsWith("/healthz")) {
        if (serverConfig instanceof Error) return Promise.reject(serverConfig);
        return Promise.resolve({ ok: true, json: () => Promise.resolve(serverConfig) });
      }
      sent.push({ url, body: JSON.parse(opts.body) });
      return Promise.resolve({ ok: true });
    },
    ...extra,
  };
  delete sandbox.serverConfig;
  sandbox.window = sandbox.window || {};
  vm.createContext(sandbox);
  vm.runInContext(read("public/analytics.js"), sandbox);
  return { api: sandbox.window.MuhuratAnalytics, sent, sandbox };
}

test("PR21 analytics: browser derives enablement only from server config", async () => {
  // Manual deploy-time browser values cannot enable sending.
  const manual = loadAnalytics({ serverConfig: { ...SERVER_ON, flags: { analytics: false }, analytics: { enabled: false, endpoint: "" } } });
  manual.sandbox.window.MUHURAT_ANALYTICS_ENABLED = true;
  manual.sandbox.window.MUHURAT_ANALYTICS_ENDPOINT = "/api/analytics";
  manual.api.setConsent(true);
  assert.equal(await manual.api._ready, false);
  assert.equal(manual.api._enabled(), false);
  assert.equal(manual.api.track("page_view", {}), false);
  assert.equal(manual.sent.length, 0);

  // Absent/invalid/non-explicit server config all fail closed, even with consent.
  const invalid = [null, {}, { ...SERVER_ON, environmentExplicit: false },
    { ...SERVER_ON, environmentValid: false }, { ...SERVER_ON, environment: "pilot-legacy" },
    { ...SERVER_ON, flags: { analytics: "1" } },
    { ...SERVER_ON, analytics: { enabled: "true", endpoint: "/api/analytics" } },
    { ...SERVER_ON, analytics: { enabled: true, endpoint: "" } }, new Error("offline")];
  for (const serverConfig of invalid) {
    const { api, sent } = loadAnalytics({ serverConfig });
    api.setConsent(true);
    assert.equal(await api._ready, false);
    assert.equal(api.track("page_view", {}), false);
    assert.equal(sent.length, 0);
  }

  // Valid server config enables only after it resolves; pre-config events drop.
  const { api, sent } = loadAnalytics();
  api.setConsent(true);
  assert.equal(api.track("page_view", {}), false);
  assert.equal(await api._ready, true);
  assert.equal(api._enabled(), true);
  assert.equal(api.track("page_view", {}), true);
  assert.equal(sent.length, 1);
  // Shipped browser config has no analytics switch/endpoint to drift.
  const config = read("public/config.js");
  assert.doesNotMatch(config, /MUHURAT_ANALYTICS_ENABLED|MUHURAT_ANALYTICS_ENDPOINT/);
  assert.doesNotMatch(read("public/analytics.js"), /window\.MUHURAT_ANALYTICS_ENABLED ===|window\.MUHURAT_ANALYTICS_ENDPOINT/);
});

test("PR21 analytics: pre-consent events dropped, never flushed; PII stripped", async () => {
  const { api, sent } = loadAnalytics();
  await api._ready;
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

test("PR21 analytics: Do Not Track wins over consent", async () => {
  const { api, sent } = loadAnalytics({ navigator: { doNotTrack: "1" } });
  await api._ready;
  assert.equal(api.setConsent(true), false);
  assert.equal(api.track("page_view", {}), false);
  assert.equal(sent.length, 0);
  const src = read("public/analytics.js");
  assert.doesNotMatch(src, /document\.cookie\s*=|localStorage\.|sessionStorage\.|window\.localStorage/);
});

test("PR21 analytics: server endpoint must be first-party same-origin", async () => {
  const rejected = [
    "https://evil.example.com/collect",
    "https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com/analytics",
    "https://muhurat.amplify.app/api/analytics",
    "//evil.example.com/collect",
    "http://muhurat.amplify.app/api/analytics",
    "https://user:pass@muhurat.amplify.app/api/analytics",
    "/api/analytics?phone=9999999999", "/api/analytics#x", "javascript:alert(1)", "",
  ];
  for (const endpoint of rejected) {
    const { api, sent } = loadAnalytics({
      serverConfig: { ...SERVER_ON, analytics: { enabled: true, endpoint } } });
    api.setConsent(true);
    assert.equal(await api._ready, false, endpoint);
    assert.equal(api._endpoint(), "", endpoint);
    assert.equal(api.track("page_view", {}), false, endpoint);
    assert.equal(sent.length, 0, endpoint);
  }
  const { api, sent } = loadAnalytics();
  api.setConsent(true);
  assert.equal(await api._ready, true);
  assert.equal(api.track("page_view", {}), true);
  assert.equal(sent[0].url, "https://muhurat.amplify.app/api/analytics");
});

test("PR21 analytics: enum-only properties, PII cannot smuggle via allowed keys", async () => {
  const { api, sent } = loadAnalytics();
  await api._ready;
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
  assert.match(doc, /server\s+public config/);
  assert.match(doc, /ANALYTICS_ENDPOINT/);
  assert.match(doc, /do\s+not claim it is consent-first/);
  // Truth gate: script tag loads async, so copy must not claim consent-first.
  assert.match(html, /SentinelTrace security telemetry script loads async/);
  assert.doesNotMatch(html, /SentinelTrace telemetry is consent-first/);
});
