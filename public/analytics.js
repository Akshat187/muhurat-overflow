/* Muhurat privacy analytics (PR21). OFF by default.
   No cookies, no localStorage, no fingerprinting, no third-party script.
   Enablement is derived only from the server public config (/healthz):
   explicit valid environment + flags.analytics true +
   analytics.enabled true + a server-published first-party endpoint.
   There is no deploy-time browser switch; setting any
   window.MUHURAT_ANALYTICS_* value cannot enable sending. Until the
   server config loads successfully, and whenever it is absent, invalid
   or OFF, events are dropped (never queued). The visitor must also
   grant consent via MuhuratAnalytics.setConsent(true). Do Not Track
   always wins.
   First-party means same-origin only: the server publishes a
   root-relative path such as "/api/analytics" and the browser
   re-validates it against this page's origin. Any other host
   (including the API host, a CDN or a third-party analytics domain),
   protocol-relative URLs, credentials, query/fragment and non-HTTPS
   absolute URLs are rejected.
   Events tracked before consent or before server config resolves are
   dropped, never flushed later. Events are allowlisted and every
   property value is enum-only: city/category/status/source accept only
   the fixed values below, so free text can never smuggle a name,
   phone, email, id or amount out through an allowed key. Unknown city
   becomes "other"; any other unknown value is dropped. */
(function () {
  "use strict";
  var EVENTS = ["page_view", "city_check", "enquiry_submit", "waitlist_submit", "artist_apply_click", "salon_apply_click"];
  // Enum values only. City list mirrors the server CITY_REGISTRY
  // (src/city-pricing-commission.js); keep both in step.
  var ENUMS = {
    city: ["hyderabad", "bengaluru", "chennai", "mumbai", "pune", "delhi",
      "kolkata", "ahmedabad", "jaipur", "kochi", "other"],
    category: ["party-makeup", "mehndi", "photographer", "dj", "tent",
      "caterer", "pandit", "band"],
    status: ["bookable", "enquiry", "enquiry_open", "waitlist", "waitlist_open"],
    source: ["home", "city-check", "enquiry-form", "waitlist-form",
      "artist", "salon", "direct", "instagram", "google", "referral"]
  };
  var CITY_ALIASES = {
    "bangalore": "bengaluru", "bombay": "mumbai", "madras": "chennai",
    "calcutta": "kolkata", "new-delhi": "delhi"
  };
  var consent = false;
  var serverEnabled = false;
  var serverEndpoint = "";

  function dnt() {
    return navigator.doNotTrack === "1" || window.doNotTrack === "1";
  }
  function slug(value) {
    if (typeof value !== "string") return "";
    return value.toLowerCase().trim().replace(/[^a-z0-9_]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  }
  function sanitise(props) {
    var out = {};
    if (!props || typeof props !== "object") return out;
    Object.keys(ENUMS).forEach(function (key) {
      if (props[key] == null) return;
      var value = slug(props[key]);
      if (key === "city") value = CITY_ALIASES[value] || value;
      if (ENUMS[key].indexOf(value) !== -1) out[key] = value;
      else if (key === "city" && value) out.city = "other";
      // Any other non-enum value is dropped, never sent as free text.
    });
    return out;
  }
  function endpoint() {
    var e = String(serverEndpoint || "").trim();
    if (!/^\/[A-Za-z0-9][A-Za-z0-9/_-]*$/.test(e) || e.indexOf("//") !== -1) return "";
    var origin = String((window.location && window.location.origin) || "");
    try {
      var url = new URL(e, origin || undefined);
      if (!origin || url.origin !== origin) return "";
      if (url.username || url.password || url.search || url.hash) return "";
      var local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
      if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return "";
      return url.href;
    } catch (err) { return ""; }
  }
  function enabled() {
    return serverEnabled === true && !!endpoint();
  }
  function deriveServerConfig(data) {
    serverEnabled = false;
    serverEndpoint = "";
    if (!data || typeof data !== "object") return false;
    var envOk = ["development", "staging", "production"].indexOf(data.environment) !== -1 &&
      data.environmentExplicit === true && data.environmentValid === true;
    var flagOk = !!(data.flags && data.flags.analytics === true);
    var analytics = data.analytics;
    if (!envOk || !flagOk || !analytics || analytics.enabled !== true) return false;
    serverEndpoint = String(analytics.endpoint || "");
    serverEnabled = !!endpoint();
    if (!serverEnabled) serverEndpoint = "";
    return serverEnabled;
  }
  function apiBase() {
    var configured = String(window.MUHURAT_API_BASE || "").trim().replace(/\/$/, "");
    return window.location && window.location.hostname === "muhurat.amplify.app"
      ? "https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com"
      : configured;
  }
  var ready = Promise.resolve(false);
  try {
    ready = fetch(apiBase() + "/healthz", {
      method: "GET", credentials: "omit", cache: "no-store",
      headers: { accept: "application/json" }
    }).then(function (r) {
      if (!r || r.ok !== true) return false;
      return r.json();
    }).then(function (data) {
      return deriveServerConfig(data);
    }).catch(function () {
      serverEnabled = false;
      serverEndpoint = "";
      return false;
    });
  } catch (err) {
    ready = Promise.resolve(false);
  }
  function send(event) {
    var url = endpoint();
    if (!enabled() || !url || !consent || dnt()) return false;
    try {
      fetch(url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(event), keepalive: true, credentials: "omit" }).catch(function () {});
      return true;
    } catch (err) { return false; }
  }
  window.MuhuratAnalytics = {
    setConsent: function (granted) {
      consent = granted === true && !dnt();
      return consent;
    },
    track: function (name, props) {
      // Pre-consent, pre-server-config, server OFF, no first-party
      // endpoint or DNT: drop the event. It is never buffered.
      if (EVENTS.indexOf(name) === -1 || !enabled() || dnt() || !consent || !endpoint()) return false;
      return send({ event: name, props: sanitise(props) });
    },
    _ready: ready,
    _queueLength: function () { return 0; },
    _enabled: enabled,
    _sanitise: sanitise,
    _endpoint: endpoint
  };
})();
