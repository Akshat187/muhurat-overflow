/* Muhurat production UI PR18: city check + enquiry/waitlist wiring.
   Uses only existing server APIs. No booking, payment, provider, city or
   category is enabled here: the server decides bookable/enquiry/waitlist
   status from its flags, and success is shown only after the server replies. */
(function () {
  "use strict";
  var configured = String(window.MUHURAT_API_BASE || "").trim().replace(/\/$/, "");
  var apiBase = location.hostname === "muhurat.amplify.app"
    ? "https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com"
    : configured;

  function post(path, body) {
    return fetch(apiBase + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) throw new Error(data.message || data.error || ("Request failed (" + r.status + ")"));
        return data;
      });
    });
  }
  function setStatus(el, text, kind) {
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || "";
    el.className = "mu-notice" + (kind ? " " + kind : "");
  }

  var cityForm = document.getElementById("cityCheckForm");
  if (cityForm) {
    cityForm.addEventListener("submit", function (event) {
      event.preventDefault();
      var city = document.getElementById("cityCheckCity").value.trim();
      var locality = document.getElementById("cityCheckArea").value.trim();
      var status = document.getElementById("cityCheckStatus");
      var btn = document.getElementById("cityCheckBtn");
      if (!city) { setStatus(status, "Enter your city first.", "bad"); return; }
      btn.disabled = true;
      setStatus(status, "Checking…", "");
      post("/api/serviceability", { city: city, locality: locality, categoryId: "party-makeup" })
        .then(function (data) {
          if (window.MuhuratAnalytics) window.MuhuratAnalytics.track("city_check", { city: city, category: "party-makeup", status: data.bookable ? "bookable" : "enquiry" });
          setStatus(status, data.message || "Enquiries are open. Booking is not open here yet.",
            data.bookable ? "ok" : "warn");
        })
        .catch(function () {
          setStatus(status, "Could not check right now. Hyderabad opens first; other cities can send an enquiry below — booking is not open until verified artists are ready.", "bad");
        })
        .finally(function () { btn.disabled = false; });
    });
  }

  var enquiryForm = document.getElementById("cityEnquiryForm");
  if (enquiryForm) {
    enquiryForm.addEventListener("submit", function (event) {
      event.preventDefault();
      var status = document.getElementById("cityEnquiryStatus");
      var btn = document.getElementById("cityEnquiryBtn");
      var kind = document.getElementById("enquiryKind").value;
      var consent = document.getElementById("enquiryConsent").checked;
      if (!consent) {
        setStatus(status, "Tick the consent box so we may contact you about this enquiry.", "bad");
        return;
      }
      var body = {
        city: document.getElementById("enquiryCity").value.trim(),
        locality: document.getElementById("enquiryArea").value.trim(),
        name: document.getElementById("enquiryName").value.trim(),
        email: document.getElementById("enquiryEmail").value.trim(),
        phone: document.getElementById("enquiryPhone").value.trim(),
        preferredDate: document.getElementById("enquiryDate").value || undefined,
        guests: document.getElementById("enquiryGuests").value
          ? Number(document.getElementById("enquiryGuests").value) : undefined,
        categoryId: "party-makeup",
        consent: true,
      };
      btn.disabled = true;
      setStatus(status, "Sending…", "");
      post(kind === "waitlist" ? "/api/city-waitlist" : "/api/enquiries", body)
        .then(function (data) {
          if (window.MuhuratAnalytics) window.MuhuratAnalytics.track(kind === "waitlist" ? "waitlist_submit" : "enquiry_submit", { city: body.city, category: "party-makeup", status: kind === "waitlist" ? "waitlist" : "enquiry" });
          setStatus(status, data.message || "Received. This is not a booking and no payment is taken.", "ok");
          enquiryForm.reset();
        })
        .catch(function (err) {
          setStatus(status, err.message || "Could not send. Please check the details and try again.", "bad");
        })
        .finally(function () { btn.disabled = false; });
    });
  }
})();
