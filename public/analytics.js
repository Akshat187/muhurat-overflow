/* Muhurat privacy analytics (PR21). OFF by default.
   No cookies, no localStorage, no fingerprinting, no third-party script.
   Nothing is sent unless BOTH are true: the visitor granted analytics
   consent via MuhuratAnalytics.setConsent(true), and a first-party
   endpoint is configured in window.MUHURAT_ANALYTICS_ENDPOINT.
   Do Not Track always wins. Events are allowlisted and properties are
   sanitised: only coarse funnel fields survive, never names, phone,
   email, free text, ids or amounts. */
(function () {
  "use strict";
  var EVENTS = ["page_view", "city_check", "enquiry_submit", "waitlist_submit", "artist_apply_click", "salon_apply_click"];
  var ALLOWED_KEYS = ["city", "category", "status", "source"];
  var consent = false;
  var queue = [];

  function dnt() {
    return navigator.doNotTrack === "1" || window.doNotTrack === "1";
  }
  function clean(value) {
    return String(value == null ? "" : value).toLowerCase().replace(/[^a-z0-9 _-]/g, "").trim().slice(0, 40);
  }
  function sanitise(props) {
    var out = {};
    if (!props || typeof props !== "object") return out;
    ALLOWED_KEYS.forEach(function (key) {
      if (props[key] != null) out[key] = clean(props[key]);
    });
    return out;
  }
  function endpoint() {
    var e = String(window.MUHURAT_ANALYTICS_ENDPOINT || "").trim();
    return /^https:\/\//.test(e) ? e : "";
  }
  function send(event) {
    var url = endpoint();
    if (!url || !consent || dnt()) return false;
    try {
      fetch(url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(event), keepalive: true, credentials: "omit" }).catch(function () {});
      return true;
    } catch (err) { return false; }
  }
  window.MuhuratAnalytics = {
    setConsent: function (granted) {
      consent = granted === true && !dnt();
      if (consent) { queue.splice(0).forEach(send); }
      else queue.length = 0;
      return consent;
    },
    track: function (name, props) {
      if (EVENTS.indexOf(name) === -1 || dnt()) return false;
      var event = { event: name, props: sanitise(props) };
      if (consent && endpoint()) return send(event);
      if (queue.length < 20) queue.push(event);
      return false;
    },
    _queueLength: function () { return queue.length; },
    _sanitise: sanitise
  };
})();
