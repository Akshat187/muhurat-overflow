/* Muhurat privacy analytics (PR21). OFF by default.
   No cookies, no localStorage, no fingerprinting, no third-party script.
   Nothing is sent unless ALL are true: the browser flag
   window.MUHURAT_ANALYTICS_ENABLED is exactly boolean true (set at
   deploy time only when server FEATURE_ANALYTICS=1 in an explicit
   environment; absent/false/"1"/1 fail closed), the visitor granted
   analytics consent via MuhuratAnalytics.setConsent(true), and a
   FIRST-PARTY endpoint is configured in
   window.MUHURAT_ANALYTICS_ENDPOINT.
   First-party means same-origin only: a root-relative path such as
   "/api/analytics", or an absolute URL whose origin is exactly this
   page's origin. Any other host (including the API host, a CDN or a
   third-party analytics domain), protocol-relative URLs, credentials
   in the URL, and non-HTTPS absolute URLs are rejected.
   Events tracked before consent are dropped, never queued or flushed
   after consent is granted later. Do Not Track always wins.
   Events are allowlisted and every property value is enum-only:
   city/category/status/source accept only the fixed values below, so
   free text can never smuggle a name, phone, email, id or amount out
   through an allowed key. Unknown city becomes "other"; any other
   unknown value is dropped. */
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
    var e = String(window.MUHURAT_ANALYTICS_ENDPOINT || "").trim();
    if (!e) return "";
    var origin = String((window.location && window.location.origin) || "");
    try {
      // Root-relative path ("/api/analytics") resolves on this origin;
      // protocol-relative "//host/..." resolves off-origin and fails
      // the exact-origin comparison below.
      var url = new URL(e, origin || undefined);
      if (!origin || url.origin !== origin) return "";
      if (url.username || url.password) return "";
      var local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
      if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return "";
      return url.href;
    } catch (err) { return ""; }
  }
  function enabled() {
    return window.MUHURAT_ANALYTICS_ENABLED === true;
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
      // Pre-consent (or no first-party endpoint / DNT): drop the event.
      // It is never buffered, so granting consent later cannot flush
      // earlier activity.
      if (EVENTS.indexOf(name) === -1 || !enabled() || dnt() || !consent || !endpoint()) return false;
      return send({ event: name, props: sanitise(props) });
    },
    _queueLength: function () { return 0; },
    _enabled: enabled,
    _sanitise: sanitise,
    _endpoint: endpoint
  };
})();
