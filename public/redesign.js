// Muhurat Overflow — COMPLETE redesign shell (27 Dec 2026, local).
// Presentation + navigation only. Real API/auth/pooling/UPI/vault stays in
// app.js; every existing element ID and handler is preserved and reused.
(function () {
  "use strict";
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];

  /* ---- show / hide password ---- */
  $$('input[type="password"]').forEach(function (inp) {
    if (inp.name === "bootstrapSecret") return;
    const b = document.createElement("button");
    b.type = "button"; b.className = "show-password"; b.textContent = "Show password";
    b.setAttribute("aria-pressed", "false");
    b.onclick = function () {
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      b.textContent = show ? "Hide password" : "Show password";
      b.setAttribute("aria-pressed", String(show));
    };
    inp.insertAdjacentElement("afterend", b);
  });

  /* ---- pooling demo Start / Reset (illustrative, not-confirmed) ---- */
  const start = $("#demoStartBtn"), reset = $("#demoResetBtn"), dots = $("#demoFlowDots"),
    msg = $("#demoFlowMsg"), count = $("#storyCount");
  let timer = null;
  function setDots(n) {
    if (dots) [...dots.children].forEach((d, i) => d.classList.toggle("on", i < n));
    if (count) count.textContent = n + "/6";
  }
  if (start) start.onclick = function () {
    clearTimeout(timer); let n = 0; setDots(0);
    if (msg) msg.textContent = "Adding extra bookings: Salon A, Salon B, Salon C…";
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setDots(6);
      if (msg) msg.textContent = "6/6 pooled (static). Artist route check next — not auto-confirmed.";
      return;
    }
    const step = function () {
      n++; setDots(n);
      if (n < 6) timer = setTimeout(step, 450);
      else if (msg) msg.textContent = "6/6 pooled. Next: artist availability + route check. Not confirmed until artist accepts and admin locks the pool.";
    };
    timer = setTimeout(step, 300);
  };
  function clearDemoVisuals() {
    document.querySelectorAll("#demoStages li").forEach((li) => li.classList.toggle("on", li.dataset.stage === "collecting"));
    document.querySelectorAll(".story-card,.story-artist,.story-backup,.story-money").forEach((el) => el.classList.remove("on","show","active"));
    const artist = document.querySelector(".story-artist"); if (artist) artist.hidden = true;
    const backup = document.querySelector(".story-backup"); if (backup) backup.hidden = true;
  }
  if (reset) reset.onclick = function () {
    clearTimeout(timer); setDots(0); clearDemoVisuals();
    if (msg) msg.textContent = "Demo reset — 0/6 collecting bookings. No artist assigned. Example only: ₹4,500 artist fee = ₹1,500 per salon. Manual UPI, no escrow.";
  };

  /* ---- landing route map: same keyless Google embed style as live app.
         Sample Hyderabad areas only; real route pins come from the pool. ---- */
  const landingMap = $("#landingRouteMap");
  if (landingMap && !landingMap.children.length) {
    const f = document.createElement("iframe");
    f.title = "Sample route map: Banjara Hills to Jubilee Hills to Madhapur, Hyderabad";
    f.loading = "lazy"; f.referrerPolicy = "no-referrer-when-downgrade";
    f.src = "https://www.google.com/maps?saddr=Banjara+Hills,+Hyderabad&daddr=Jubilee+Hills,+Hyderabad+to:Madhapur,+Hyderabad&output=embed";
    const fb=document.createElement("img");fb.className="map-fallback";fb.loading="lazy";fb.width=800;fb.height=600;fb.src="assets/route-map-real.png";fb.alt="Real map of Hyderabad with sample route pins A, B and C";landingMap.appendChild(fb);
    landingMap.appendChild(f);
    const note = document.createElement("p");
    note.className = "hint";
    note.textContent = "Sample areas for illustration. Your real route map uses verified salon locations only — unknown location gets no fake pin.";
    landingMap.appendChild(note);
  }

  /* ---- find salons map fallback: real Hyderabad map until a salon is
         selected (app.js replaces this with the Google embed then) ---- */
  const findMap = $("#findMap");
  if (findMap && !findMap.children.length) {
    const fb = document.createElement("img");
    fb.className = "map-fallback"; fb.loading = "lazy"; fb.width = 840; fb.height = 520;
    fb.src = "assets/find-map-real.png";
    fb.alt = "Real map of Hyderabad salon areas";
    findMap.appendChild(fb);
  }

  /* ---- find salons: name search, sort, distance, clear (real results) ---- */
  const findName = $("#findName"), results = $("#findResults"), findMsg = $("#findMsg"),
    sortSel = $("#findSort"), distInput = $("#findDistance"), clearBtn = $("#findClearBtn");
  // Stamp each result with its original (best-match) position the first time
  // it appears, so Clear filters / "Best match" can restore that order even
  // after a price/name sort. Re-rendered results get fresh stamps in render
  // order, which is the original order again.
  let findOriginalCounter = 0;
  function stampOriginalOrder() {
    if (!results) return;
    $$(":scope > li", results).forEach(function (li) {
      if (li.dataset.findOriginalIndex === undefined)
        li.dataset.findOriginalIndex = String(findOriginalCounter++);
    });
  }
  function restoreOriginalOrder() {
    if (!results) return;
    stampOriginalOrder();
    $$(":scope > li", results)
      .sort((a, b) => Number(a.dataset.findOriginalIndex) - Number(b.dataset.findOriginalIndex))
      .forEach((li) => results.appendChild(li));
  }
  function applyFindFilters() {
    if (!results) return;
    stampOriginalOrder();
    const q = (findName?.value || "").trim().toLowerCase();
    const maxKm = parseFloat(distInput?.value || "");
    let visible = 0;
    $$(":scope > li", results).forEach(function (li) {
      const text = li.textContent.toLowerCase();
      const kmMatch = text.match(/([\d.]+)\s*km/);
      const km = kmMatch ? parseFloat(kmMatch[1]) : null;
      const show = (!q || text.includes(q)) && (Number.isNaN(maxKm) || km === null || km <= maxKm);
      li.hidden = !show; if (show) visible++;
    });
    if (findMsg && (q || !Number.isNaN(maxKm))) {
      findMsg.textContent = visible ? visible + " salon(s) match your filters."
        : "No salon matches. Clear filters to see all results.";
      findMsg.dataset.kind = "info";
    }
  }
  if (findName) findName.addEventListener("input", applyFindFilters);
  if (distInput) distInput.addEventListener("input", applyFindFilters);
  if (sortSel && results) sortSel.addEventListener("change", function () {
    stampOriginalOrder();
    if (sortSel.value === "default") { restoreOriginalOrder(); applyFindFilters(); return; }
    const rate = (li) => { const m = li.textContent.replace(/,/g, "").match(/₹\s*(\d+)/); return m ? +m[1] : Infinity; };
    const items = $$(":scope > li", results);
    if (sortSel.value === "name") items.sort((a, b) => a.textContent.localeCompare(b.textContent));
    else if (sortSel.value === "rate-low") items.sort((a, b) => rate(a) - rate(b));
    else if (sortSel.value === "rate-high") items.sort((a, b) => rate(b) - rate(a));
    items.forEach((li) => results.appendChild(li));
    applyFindFilters();
  });
  if (clearBtn) clearBtn.onclick = function () {
    if (findName) findName.value = "";
    if (distInput) distInput.value = "";
    if (sortSel) sortSel.value = "default";
    const svc = $("#findService"); if (svc) { svc.value = "party-makeup"; svc.dispatchEvent(new Event("change")); }
    const area = $("#findArea"); if (area) area.value = "";
    const date = $("#findDate"); if (date) date.value = "";
    const verified = $("#verifiedOnly"); if (verified) { verified.checked = false; verified.dispatchEvent(new Event("change")); }
    document.querySelectorAll("[data-budget]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.budget === "15000")));
    const budgetBtn = document.querySelector('[data-budget="15000"]'); if (budgetBtn) budgetBtn.click();
    restoreOriginalOrder();
    applyFindFilters();
    if (findMsg) { findMsg.textContent = "Filters cleared — showing Party Makeup in Hyderabad."; findMsg.dataset.kind = "info"; }
  };

  /* ---- OTP resend countdown (UI mirror; server rate limit is truth) ---- */
  const otpBtn = $("#otpRequestBtn");
  if (otpBtn) otpBtn.addEventListener("click", function () {
    if (otpBtn.disabled) return;
    let s = 30; const old = otpBtn.textContent;
    const tick = function () {
      if (s <= 0) { otpBtn.disabled = false; otpBtn.textContent = old; return; }
      otpBtn.disabled = true; otpBtn.textContent = "Resend OTP in " + s + "s"; s--;
      setTimeout(tick, 1000);
    };
    setTimeout(tick, 600);
  });

  /* ---- register 4-step wizard over the SAME form/fields/submit ---- */
  const regForm = $("#registerForm");
  if (regForm && !regForm.dataset.wizard) {
    regForm.dataset.wizard = "1";
    const ARTIST_ONLY = new Set([
      "artistCategory", "experienceYears", "languages", "specialisations",
      "guestMinutes", "bridalMinutes", "guestsPerHour", "maxGuestsPerDay",
      "teamSize", "perGuestPrice", "bridalPrice", "areasCovered",
    ]);
    const FIELD_HINTS = {
      proofLink: "Link to your public Instagram page or Google Maps listing (must start with https://). Certificate not required.",
      guestMinutes: "Average minutes you need for one party-makeup guest (used for route timing).",
      bridalMinutes: "Average minutes for one full bridal look (used to check day capacity).",
      guestsPerHour: "How many guests you or your team realistically complete in 1 hour.",
      maxGuestsPerDay: "Maximum guests your team can take comfortably on one wedding date.",
      teamSize: "Number of artists working together (1 = solo artist).",
      areasCovered: "Hyderabad neighbourhoods you can travel to (e.g. Banjara Hills, Jubilee Hills, Madhapur).",
      dayRate: "Full-day guarantee you want for a pooled route. Set by you — never prefilled.",
    };
    const stepsDef = [
      ["1 · Basic profile", ["name", "email", "phone", "area", "shopName"]],
      ["2 · Experience & verification", ["proofLink", "artistCategory", "experienceYears", "languages", "specialisations", "listingConsent", "whatsappOptIn"]],
      ["3 · Availability, capacity & pricing", ["guestMinutes", "bridalMinutes", "guestsPerHour", "maxGuestsPerDay", "teamSize", "areasCovered", "dayRate", "perGuestPrice", "bridalPrice"]],
      ["4 · Review & submit", ["password"]],
    ];
    const progress = $(".register-progress", regForm);
    if (progress) {
      ["1 Basic profile", "2 Experience & proof", "3 Capacity & pricing", "4 Review & submit"].forEach((txt, i) => {
        if (progress.children[i]) progress.children[i].textContent = txt;
      });
    }
    const roleCards = $(".auth-role-cards", regForm);
    const roleSelect = $("#registerRole");
    const submitBtn = $('button[type="submit"]', regForm);
    const hintParas = $$(":scope > p.hint", regForm);
    const fieldsets = stepsDef.map(function ([title, names], i) {
      const fs = document.createElement("fieldset");
      fs.className = "wiz-step"; fs.dataset.step = i;
      const legend = document.createElement("legend"); legend.textContent = title;
      fs.appendChild(legend);
      if (i === 0 && roleCards) fs.appendChild(roleCards);
      if (i === 0 && roleSelect) fs.appendChild(roleSelect);
      if (i === 2) {
        const salonNote = document.createElement("p");
        salonNote.className = "hint wiz-salon-note";
        salonNote.textContent = "As a salon, setting a day rate is optional — artist fees are set by each artist and split across salons in a pool.";
        salonNote.hidden = true;
        fs.appendChild(salonNote);
      }
      names.forEach(function (name) {
        const input = regForm.elements[name];
        const label = input && input.closest("label");
        if (label) {
          if (ARTIST_ONLY.has(name)) label.dataset.artistOnly = "1";
          if (FIELD_HINTS[name] && !$(".field-help", label)) {
            const help = document.createElement("small");
            help.className = "hint field-help"; help.textContent = FIELD_HINTS[name];
            label.appendChild(help);
          }
          if (!$(".field-error", label)) {
            const fe = document.createElement("span");
            fe.className = "field-error"; fe.setAttribute("role", "alert"); fe.hidden = true;
            label.appendChild(fe);
          }
          fs.appendChild(label);
        }
      });
      if (i === 3) {
        const review = document.createElement("div");
        review.className = "review-summary"; review.id = "registerReview";
        review.setAttribute("aria-label", "Review your details");
        fs.appendChild(review);
        if (submitBtn) fs.appendChild(submitBtn);
      }
      const err = document.createElement("p");
      err.className = "wiz-error"; err.setAttribute("role", "alert");
      fs.appendChild(err);
      const nav = document.createElement("div"); nav.className = "wiz-nav";
      if (i > 0) {
        const back = document.createElement("button");
        back.type = "button"; back.textContent = "Back";
        back.onclick = () => showStep(i - 1);
        nav.appendChild(back);
      }
      if (i < 3) {
        const next = document.createElement("button");
        next.type = "button"; next.className = "primary"; next.textContent = "Continue";
        next.onclick = function () { if (validateStep(i)) showStep(i + 1); };
        nav.appendChild(next);
      }
      fs.appendChild(nav);
      return fs;
    });
    // insert fieldsets after progress, keep hint paragraphs visible at end
    let anchor = progress;
    fieldsets.forEach(function (fs) { anchor.insertAdjacentElement("afterend", fs); anchor = fs; });
    $$(".pair", regForm).forEach((p) => { if (!p.children.length) p.remove(); });
    hintParas.forEach((p) => regForm.appendChild(p));

    function syncWizardRole() {
      const isArtist = (roleSelect?.value || "salon") === "artist";
      $$("[data-artist-only='1']", regForm).forEach((label) => {
        label.hidden = !isArtist;
        $$("input,select,textarea", label).forEach((el) => { el.disabled = !isArtist; });
      });
      const dayRate = regForm.elements.dayRate;
      if (dayRate) {
        dayRate.required = isArtist;
        if (!isArtist && dayRate.dataset.wasArtist === "1") dayRate.value = "";
        dayRate.dataset.wasArtist = isArtist ? "1" : "0";
      }
      const proof = regForm.elements.proofLink;
      if (proof) proof.required = true;
      const salonNote = $(".wiz-salon-note", regForm);
      if (salonNote) salonNote.hidden = isArtist;
    }
    if (roleSelect) roleSelect.addEventListener("change", syncWizardRole);
    $$("[data-register-role]", regForm).forEach((btn) => btn.addEventListener("click", () => setTimeout(syncWizardRole, 0)));
    syncWizardRole();

    function setFieldErr(el, text) {
      const label = el?.closest("label");
      const box = label && $(".field-error", label);
      if (box) { box.textContent = text; box.hidden = !text; }
      if (el) el.setAttribute("aria-invalid", text ? "true" : "false");
    }
    function validateStep(i) {
      const fs = fieldsets[i], err = $(".wiz-error", fs);
      const isArtist = (roleSelect?.value || "salon") === "artist";
      let firstBad = null;
      $$("input,select,textarea", fs).forEach((el) => {
        if (el.disabled) { setFieldErr(el, ""); return; }
        const val = String(el.value || "").trim();
        let msgText = "";
        if (el.required && (el.type === "checkbox" ? !el.checked : !val)) msgText = "This field is required.";
        else if (el.name === "email" && val && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(val)) msgText = "Enter a valid email address.";
        else if (el.name === "phone" && val && !/^[6-9]\d{9}$/.test(val.replace(/[\s-]/g, ""))) msgText = "Enter a valid 10-digit Indian mobile number.";
        else if (el.name === "proofLink" && val && !/^https:\/\/[^.\s]+\.[^\s]+/i.test(val)) msgText = "Proof link must start with https:// (Instagram or Google Maps).";
        else if (el.name === "dayRate" && (isArtist || val) && !(Number(val) > 0)) msgText = isArtist ? "Enter your own positive day rate (₹)." : "Leave blank or enter a positive amount.";
        else if (el.type === "number" && val && el.min !== "" && Number(val) < Number(el.min)) msgText = `Enter a value of at least ${el.min}.`;
        else if (el.name === "password" && val && val.length < 10) msgText = "Use at least 10 characters.";
        setFieldErr(el, msgText);
        if (msgText && !firstBad) firstBad = el;
      });
      if (firstBad) {
        err.textContent = "Please fix the highlighted field(s) above before continuing.";
        firstBad.focus(); return false;
      }
      err.textContent = ""; return true;
    }
    function fillReview() {
      const review = $("#registerReview"); if (!review) return;
      const v = (n) => (regForm.elements[n]?.value || "").trim();
      const phone = v("phone");
      const isArtist = v("role") === "artist";
      const rows = [
        ["I am a", isArtist ? "Freelance Artist" : "Salon"],
        ["Name", v("name") || "—"], ["Email", v("email") || "—"],
        ["Mobile", phone ? "••••••" + phone.slice(-4) : "—"],
        ["Area", v("area") || "—"], ["Shop / artist name", v("shopName") || "—"],
        ["Proof link", v("proofLink") || "Required"],
        ["Day rate (set by you)", v("dayRate") ? "₹" + v("dayRate") : (isArtist ? "Required" : "Optional for salon")],
      ];
      review.innerHTML = "<h3>Review before creating account</h3>" + rows.map(
        ([k, val]) => `<div><span>${k}</span><b></b></div>`).join("") +
        '<p class="hint">Account starts Pending until admin proof review. Proof of work required, certificate not required.</p>';
      $$("b", review).forEach((b, i) => { b.textContent = rows[i][1]; });
    }
    function showStep(i) {
      syncWizardRole();
      fieldsets.forEach((fs, j) => { fs.hidden = j !== i; });
      if (progress) [...progress.children].forEach((li, j) => {
        li.classList.toggle("on", j === i);
        li.classList.toggle("done", j < i);
      });
      if (i === 3) fillReview();
      regForm.dataset.currentStep = String(i);
      const first = $("input:not([disabled]),select:not([disabled]),textarea:not([disabled]),button", fieldsets[i]);
      if (first) first.focus({ preventScroll: true });
    }
    regForm.setAttribute("novalidate", "");
    regForm.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" || e.target.tagName === "TEXTAREA" || e.target.tagName === "BUTTON") return;
      const cur = Number(regForm.dataset.currentStep || 0);
      if (cur < 3) { e.preventDefault(); if (validateStep(cur)) showStep(cur + 1); }
    });
    regForm.addEventListener("submit", function (e) {
      for (let step = 0; step <= 3; step++) {
        if (!validateStep(step)) { e.preventDefault(); e.stopImmediatePropagation(); showStep(step); return; }
      }
    }, true);
    showStep(0);
  }

  /* ---- Public mobile header menu ---- */
  const pubMenuBtn = $("#pubMenuBtn"), topbar = $(".topbar");
  if (pubMenuBtn && topbar) {
    const closePubMenu = () => { topbar.classList.remove("nav-open"); pubMenuBtn.setAttribute("aria-expanded", "false"); };
    pubMenuBtn.onclick = () => {
      const open = topbar.classList.toggle("nav-open");
      pubMenuBtn.setAttribute("aria-expanded", String(open));
    };
    $$("#pubNav a, #pubNav button").forEach((el) => el.addEventListener("click", closePubMenu));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePubMenu(); });
  }

  /* ---- workspace shells: sidebar + next-action over real dashboards ---- */
  const WORKSPACES = {
    salonDash: ["Salon workspace", [
      ["Overview", "salonSummary"], ["Agenda", "salonAgenda"], ["Route map", "salonRouteTimeline"],
      ["Payments", "salonPaymentTracking"], ["Pool status", "salonPoolStatus"],
      ["Bookings", "salonBookings"], ["History", "salonHistory"]]],
    artistDash: ["Artist workspace", [
      ["Overview", "artistSummary"], ["My profile", "artistRateProfile"], ["Route map", "artistRouteTimeline"],
      ["Offer", "artistOffer"], ["Commitments", "artistCommitments"], ["Availability", "artistCalendar"]]],
    adminDash: ["Admin workspace", [
      ["Overview", "adminSummary"], ["Pools", "adminPools"], ["Vendors & Reveal", "adminVerify"],
      ["Waitlist", "adminWaitlist"], ["Payments", "adminPayments"], ["Operations", "adminNotifications"],
      ["Monitoring", "adminMonitoring"], ["Audit", "adminAudit"]]],
  };
  Object.entries(WORKSPACES).forEach(function ([dashId, [label, links]]) {
    const dash = document.getElementById(dashId);
    if (!dash || dash.dataset.shell) return;
    dash.dataset.shell = "1";
    const main = document.createElement("div"); main.className = "ws-main";
    [...dash.children].forEach((child) => main.appendChild(child));
    const sidebar = document.createElement("aside"); sidebar.className = "ws-sidebar";
    sidebar.innerHTML = `<p class="ws-brand">Muhurat Overflow</p><p class="ws-role">${label}</p>`;
    const nav = document.createElement("nav"); nav.setAttribute("aria-label", label);
    links.forEach(function ([text, targetId], i) {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = text; if (i === 0) b.className = "on";
      b.onclick = function () {
        $$("button", nav).forEach((x) => x.classList.toggle("on", x === b));
        dash.classList.remove("drawer-open");
        menuBtn.setAttribute("aria-expanded", "false");
        const scrim = $(".ws-scrim"); if (scrim) scrim.remove();
        const target = document.getElementById(targetId);
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      };
      nav.appendChild(b);
    });
    sidebar.appendChild(nav);
    const next = document.createElement("div"); next.className = "ws-next-action";
    next.innerHTML = `<b>Your next action</b><p data-next-text>Loading your real workspace…</p><small>Details are in the sections below.</small>`;
    const menuBtn = document.createElement("button");
    menuBtn.type = "button"; menuBtn.className = "ws-menu-btn"; menuBtn.textContent = "☰ Menu";
    menuBtn.setAttribute("aria-expanded", "false");
    menuBtn.onclick = function () {
      const open = dash.classList.toggle("drawer-open");
      menuBtn.setAttribute("aria-expanded", String(open));
      $(".ws-scrim")?.remove();
      if (open) {
        const scrim = document.createElement("div"); scrim.className = "ws-scrim";
        scrim.onclick = () => { dash.classList.remove("drawer-open"); menuBtn.setAttribute("aria-expanded", "false"); scrim.remove(); };
        document.body.appendChild(scrim);
      }
    };
    dash.append(sidebar, menuBtn, next, main);

    // Next-action text derives from the real rendered summary (no invented data)
    const summaryId = links[0][1];
    const updateNext = function () {
      const summary = document.getElementById(summaryId);
      const textEl = $("[data-next-text]", next);
      if (!summary || !textEl) return;
      const cards = $$(".dash-card", summary).map((c) => [...c.children].map((x) => x.textContent.trim()).filter(Boolean).join(" — ").replace(/\s+/g, " ").trim()).filter(Boolean);
      // One clear action line, not a wall of dashboard text.
      const first = (cards[0] || summary.textContent.replace(/\s+/g, " ").trim()).slice(0, 140);
      textEl.textContent = first || "Open Overview below. Pending items, pool status and payments appear here from your real account.";
    };
    updateNext();
    const summaryEl = document.getElementById(summaryId);
    if (summaryEl) new MutationObserver(updateNext).observe(summaryEl, { childList: true, subtree: true, characterData: true });
  });

  /* ---- FINAL CORRECTION P0/P1 ---- */
  // Blank section fix: reveal content must never stay hidden
  const showReveals = () => $$(".reveal").forEach((el) => el.classList.add("in", "visible"));
  showReveals(); setTimeout(showReveals, 600);

  // ONE date source everywhere: same Asia/Kolkata demo date as
  // public/demo-engine.js demoDate() and backend src/rules.js demoDate()
  // (Kolkata today + 14 days, floor 2026-12-25). Finder, booking form and
  // workspace pool date therefore agree in every timezone.
  function kolkataDemoDate(now = new Date()) {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
    const get = (t) => Number(parts.find((x) => x.type === t).value);
    const f = new Date(Date.UTC(get("year"), get("month") - 1, get("day") + 14)).toISOString().slice(0, 10);
    return f > "2026-12-25" ? f : "2026-12-25";
  }
  const DEMO_DATE_UI = kolkataDemoDate();
  document.body.dataset.demoDate = DEMO_DATE_UI;
  const dateEls = ["dateInput", "findDate"].map((id) => document.getElementById(id)).filter(Boolean);
  dateEls.forEach(function (el) {
    if (!el.value || el.value < DEMO_DATE_UI) el.value = DEMO_DATE_UI;
    el.min = DEMO_DATE_UI;
    // Keep both date fields on the same chosen date.
    el.addEventListener("change", function () {
      dateEls.forEach((other) => { if (other !== el && el.value) other.value = el.value; });
    });
  });
  const chat = $("#chat");
  if (chat && /25 Dec/.test(chat.value)) {
    const label = new Date(DEMO_DATE_UI + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    chat.value = chat.value.replace("25 Dec", label);
  }

  // Role consistency: drawer/menu/bottom always match active role
  function syncRole() {
    const roleName = document.body.dataset.role || "";
    $$(".workspace").forEach(function (dash) {
      const mine = dash.dataset.workspace;
      const btn = $(".ws-menu-btn", dash);
      if (btn) btn.textContent = "☰ " + mine[0].toUpperCase() + mine.slice(1) + " menu";
      if (roleName && mine !== roleName) { dash.classList.remove("drawer-open"); }
      dash.dataset.roleMatch = !roleName || mine === roleName ? "1" : "0";
    });
    const profile = $('[data-bottom="profile"]');
    if (profile && roleName) {
      const icon = $(".bottom-icon", profile);
      const label = roleName[0].toUpperCase() + roleName.slice(1);
      profile.textContent = label;
      if (icon) profile.prepend(icon);
    }
    // If a workspace view is open that does not match the signed/demo role, go to correct one
    if (["salon", "artist", "admin"].includes(roleName)) {
      ["salon", "artist", "admin"].forEach(function (r) {
        const view = document.getElementById("view-" + r);
        if (view && !view.hidden && r !== roleName && location.hash === "#" + r) location.hash = "#" + roleName;
      });
    }
  }
  syncRole();
  new MutationObserver(syncRole).observe(document.body, { attributes: true, attributeFilter: ["data-role"] });
  window.addEventListener("hashchange", () => setTimeout(syncRole, 50));
  document.addEventListener("click", () => setTimeout(syncRole, 80));

  // Pooling demo complete sequence + reject/backup
  const stages = $$("#demoStages li");
  function setStage(name) { stages.forEach((li) => li.classList.toggle("on", li.dataset.stage === name)); }
  let stageTimers = [];
  function cancelStageTimers() { stageTimers.forEach(clearTimeout); stageTimers = []; }
  const rejectBtn = $("#demoRejectBtn");
  if (rejectBtn) rejectBtn.onclick = function () {
    cancelStageTimers(); clearTimeout(timer);
    setStage("match");
    const assigned = document.querySelector(".story-artist"); if (assigned) assigned.hidden = true;
    const backup = document.querySelector(".story-backup"); if (backup) backup.hidden = false;
    if (msg) msg.textContent = "Artist rejects → backup artist is offered the same route. If backup fee is higher, salons must approve the extra fee first. If no backup, pool is released and verified manual UPI is refund-pending. Never auto-confirmed.";
  };
  if (start) {
    const oldStart = start.onclick;
    start.onclick = function () {
      cancelStageTimers();
      setStage("collecting"); const aEl=document.querySelector(".story-artist"); if(aEl) aEl.hidden=false; const bEl=document.querySelector(".story-backup"); if(bEl) bEl.hidden=true; if (oldStart) oldStart();
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      const seq = [["ready", "6/6 collected — Ready for approval, not confirmed. Salon A 2 + Salon B 2 + Salon C 2."],
        ["match", "Artist match: availability, capacity, team and service area checked."],
        ["route", "Route generated: 10 AM Salon A → travel+buffer → 1 PM Salon B → travel+buffer → 4 PM Salon C."],
        ["fee", "Fee split example: ₹4,500 artist fee ÷ 3 salons = ₹1,500 per salon (₹750 per booking). Manual UPI, no escrow."],
        ["awaiting", "Awaiting artist acceptance + admin lock. This demo never confirms a booking — only the real backend can, after artist accepts AND admin locks the pool."]];
      seq.forEach(function ([stage, text], i) {
        stageTimers.push(setTimeout(function () { setStage(stage); if (msg) msg.textContent = text; }, reduced ? 0 : 2900 + i * 900));
      });
    };
  }
  if (reset) { const oldReset = reset.onclick; reset.onclick = function () { cancelStageTimers(); setStage("collecting"); if (oldReset) oldReset(); }; }

  // Salon result cards: View Profile action (no fake ratings/prices added)
  if (results) {
    const enhance = function () {
      $$(":scope > li", results).forEach(function (li) {
        if (li.classList.contains("skeleton-card") || /no vendor/i.test(li.textContent || "") || $(".view-profile", li)) return;
        const b = document.createElement("button");
        b.type = "button"; b.className = "view-profile"; b.textContent = "View profile";
        b.onclick = function () {
          li.scrollIntoView({ behavior: "smooth", block: "center" });
          if (findMsg) findMsg.textContent = "Profile details are in this card: area, distance/availability and verification as returned by the API. Shortlist to compare. No ratings are shown unless real reviews exist.";
        };
        const actions = $(".vactions", li);
        (actions || li).appendChild(b);
      });
    };
    enhance(); new MutationObserver(enhance).observe(results, { childList: true });
  }

  // Artist today panel + admin ops panel (navigation to real sections).
  // Static markup lives in index.html to avoid post-paint prepend CLS; wire clicks here.
  function addPanel(dashId, cls, title, items) {
    const dash = document.getElementById(dashId); if (!dash) return;
    const existing = $("." + cls, dash);
    if (existing) {
      $$("button[data-scroll-target]", existing).forEach(function (b) {
        b.onclick = () => document.getElementById(b.dataset.scrollTarget)?.scrollIntoView({ behavior: "smooth" });
      });
      return;
    }
    const main = $(".ws-main", dash) || dash;
    const panel = document.createElement("section"); panel.className = cls;
    panel.innerHTML = "<h3>" + title + "</h3>";
    const grid = document.createElement("div"); grid.className = "ops-grid";
    items.forEach(function ([label, target]) {
      const b = document.createElement("button"); b.type = "button"; b.textContent = label;
      b.onclick = () => document.getElementById(target)?.scrollIntoView({ behavior: "smooth" });
      grid.appendChild(b);
    });
    panel.appendChild(grid); main.appendChild(panel);
  }
  addPanel("artistDash", "artist-today-panel", "Today first: next appointment, route stops, accept/reject",
    [["Today's route & stops", "artistRouteTimeline"], ["Accept / reject offer", "artistOffer"],
     ["Availability & conflicts", "artistCalendar"], ["Commitments", "artistCommitments"]]);
  addPanel("adminDash", "admin-ops-panel", "Action required: approvals · conflicts · payments · audit · health",
    [["Vendor approval queue + Reveal", "adminVerify"], ["Pools & route conflicts", "adminPools"],
     ["Payment reconciliation (UTR)", "adminPayments"], ["Cancellations / notifications", "adminNotifications"],
     ["System health", "adminMonitoring"], ["Audit log", "adminAudit"]]);

  // Registration verification states + save draft (no password saved).
  // Draft is device-only (localStorage, never sent anywhere), expires after
  // 7 days, and can be cleared any time with "Clear saved draft".
  if (regForm && !$(".verify-states", regForm)) {
    const DRAFT_KEY = "muhurat-register-draft";
    const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
    const box = document.createElement("section"); box.className = "verify-states";
    box.innerHTML = "<h3>After you submit</h3><ol><li>Submitted</li><li>Pending verification (proof review)</li><li>Approved</li><li>Rejected — reason shown, fix and reapply</li></ol><p>Proof link: Instagram/Maps work link, https only. No file upload in pilot, so no file-size limit.</p><p>Save draft keeps non-password fields <b>on this device only</b> — it is not sent to Muhurat Overflow. A saved draft expires automatically after 7 days. Use Clear saved draft to remove it from this device now.</p>";
    const status = document.createElement("p"); status.className = "draft-status"; status.setAttribute("aria-live", "polite");
    const save = document.createElement("button"); save.type = "button"; save.textContent = "Save draft on this device";
    const clearDraft = document.createElement("button"); clearDraft.type = "button"; clearDraft.textContent = "Clear saved draft";
    function draftExpiryText(expiresAt) {
      return "Draft saved on this device only (password not saved). Expires " +
        new Date(expiresAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) + ".";
    }
    save.onclick = function () {
      const data = {}; new FormData(regForm).forEach((v, k) => { if (k !== "password") data[k] = v; });
      const savedAt = Date.now(), expiresAt = savedAt + DRAFT_TTL_MS;
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({ savedAt, expiresAt, data }));
        status.textContent = draftExpiryText(expiresAt);
      } catch (e) { status.textContent = "Draft could not be saved on this device."; }
    };
    clearDraft.onclick = function () {
      try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* storage unavailable */ }
      status.textContent = "Saved draft cleared from this device.";
    };
    box.appendChild(save); box.appendChild(clearDraft); box.appendChild(status); regForm.appendChild(box);
    try {
      const parsed = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
      // Old drafts had no expiry: do not keep contact details indefinitely.
      if (parsed && (!parsed.expiresAt || Date.now() > parsed.expiresAt)) {
        localStorage.removeItem(DRAFT_KEY);
        status.textContent = "An old saved draft expired and was cleared from this device.";
      } else if (parsed && parsed.data) {
        Object.entries(parsed.data).forEach(([k, v]) => {
          const el = regForm.elements[k];
          if (!el || k === "password") return;
          if (el.type === "checkbox") el.checked = v === "on" || v === true;
          else el.value = v;
        });
        const restoredRole = regForm.elements.role?.value || "salon";
        $$("[data-register-role]", regForm).forEach((c) => {
          const on = c.dataset.registerRole === restoredRole;
          c.classList.toggle("is-selected", on); c.setAttribute("aria-pressed", String(on));
        });
        regForm.elements.role?.dispatchEvent(new Event("change"));
        status.textContent = draftExpiryText(parsed.expiresAt);
      }
    } catch (e) { /* ignore bad draft */ }
  }
})();

/* Production UI polish: skip link, state banners, stage done/current,
   drawer keyboard, next-action CTA, empty find state. Presentation only. */
(function () {
  "use strict";
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const main = $("main");
  if (main && !$(".skip-link")) {
    if (!main.id) main.id = "mainContent";
    main.tabIndex = -1;
    const skip = document.createElement("a");
    skip.className = "skip-link"; skip.href = "#" + main.id; skip.textContent = "Skip to main content";
    document.body.prepend(skip);
  }
  // Next-action: kicker + one clear button to the real overview section.
  $$(".ws-next-action").forEach(function (box) {
    if (!$(".next-kicker", box)) {
      const k = document.createElement("span"); k.className = "next-kicker"; k.textContent = "Do this first";
      box.prepend(k);
    }
    if (!$(".next-cta", box)) {
      const dash = box.closest(".workspace");
      const summary = dash && $(".summary-cards,.dash-grid", dash);
      const cta = document.createElement("button");
      cta.type = "button"; cta.className = "next-cta"; cta.textContent = "Open overview";
      cta.onclick = () => summary && summary.scrollIntoView({ behavior: "smooth", block: "start" });
      box.appendChild(cta);
    }
  });
  // Sidebar current item for keyboard/screen-reader users.
  $$(".ws-sidebar nav").forEach(function (nav) {
    const sync = () => $$("button", nav).forEach((b) =>
      b.classList.contains("on") ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
    sync(); nav.addEventListener("click", () => setTimeout(sync, 0));
  });
  // Escape closes workspace drawer and returns focus to its menu button.
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    $$(".workspace.drawer-open").forEach(function (dash) {
      dash.classList.remove("drawer-open");
      $(".ws-scrim")?.remove();
      const btn = $(".ws-menu-btn", dash);
      if (btn) { btn.setAttribute("aria-expanded", "false"); btn.focus(); }
    });
  });
  // Pooling stages: previous = done, current = aria-current step.
  const stageItems = $$("#demoStages li");
  function syncStages() {
    const current = stageItems.findIndex((li) => li.classList.contains("on"));
    stageItems.forEach(function (li, i) {
      li.classList.toggle("done", current > 0 && i < current);
      if (i === current) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
    });
    const startBtn = $("#demoStartBtn");
    if (startBtn) startBtn.setAttribute("aria-busy", String(current >= 0 && stageItems[current]?.dataset.stage !== "awaiting" && stageItems[current]?.dataset.stage !== "collecting"));
  }
  if (stageItems.length) {
    syncStages();
    new MutationObserver(syncStages).observe($("#demoStages"), { attributes: true, subtree: true, attributeFilter: ["class"] });
  }
  // Message regions get clear success/failure styling from their own text.
  ["msg", "authMsg", "findMsg", "demoFlowMsg"].forEach(function (id) {
    const el = document.getElementById(id); if (!el) return;
    const paint = function () {
      const text = el.textContent.trim();
      el.classList.remove("state-banner", "state-success", "state-error");
      if (!text) return;
      if (/fail|error|invalid|not |no salon|reject|unavailable|expired|please fill/i.test(text) && !/not confirmed|not auto-confirmed/i.test(text))
        el.classList.add("state-banner", "state-error");
      else if (/success|saved|cleared|match|ready|approved|submitted|verified/i.test(text))
        el.classList.add("state-banner", "state-success");
    };
    paint(); new MutationObserver(paint).observe(el, { childList: true, characterData: true, subtree: true });
  });
  // Empty state when salon filters hide every result.
  const results = $("#findResults"), findMsg = $("#findMsg");
  if (results && !$("#findEmpty")) {
    const empty = document.createElement("p");
    empty.id = "findEmpty"; empty.className = "state-empty"; empty.hidden = true;
    empty.textContent = "No salons match yet. Clear filters or try another area — new salons appear here after admin approval.";
    results.insertAdjacentElement("afterend", empty);
    const syncEmpty = function () {
      const items = $$(":scope > li", results).filter((li) => !li.classList.contains("skeleton-card"));
      empty.hidden = !(items.length && items.every((li) => li.hidden));
    };
    syncEmpty(); new MutationObserver(syncEmpty).observe(results, { childList: true, attributes: true, subtree: true, attributeFilter: ["hidden"] });
    if (findMsg) new MutationObserver(syncEmpty).observe(findMsg, { childList: true, characterData: true, subtree: true });
  }
})();

/* Reference-match polish (27 Dec 2026): ivory hero, finder sidebar+cards,
   dashboard date chip, mobile bottom-nav icons. Presentation only; all
   IDs, handlers and backend behaviour preserved. */
(function () {
  "use strict";
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];

  // Hero: keep headline/model/CTAs/steps; move status, next-step, demo and
  // feature cards below the hero so the first screen matches the reference.
  const hero = $(".hero");
  if (hero && !$(".hero-below")) {
    const below = document.createElement("section");
    below.className = "hero-below";
    below.setAttribute("aria-label", "Pilot status and demo");
    [".status-strip", ".next-strip", ".demo-entry", ".feature-cards"].forEach(function (sel) {
      const el = $(sel, hero); if (el) below.appendChild(el);
    });
    hero.insertAdjacentElement("afterend", below);
  }

  // Finder: compact filter sidebar + visual result cards (drawer on mobile).
  const findCard = $("#findCard");
  if (findCard && !$(".find-layout", findCard)) {
    const layout = document.createElement("div"); layout.className = "find-layout";
    const aside = document.createElement("aside"); aside.className = "find-filters";
    aside.setAttribute("aria-label", "Filter search");
    aside.innerHTML = '<h3 class="find-filters-title">Filter Search</h3>';
    const mainCol = document.createElement("div"); mainCol.className = "find-main";
    const head = document.createElement("div"); head.className = "find-results-head";
    head.innerHTML = '<h3 id="findCount">Available Salons</h3>';
    mainCol.appendChild(head);
    const sortLabel = $("#findSort")?.closest("label");
    const kids = [...findCard.children];
    const mainIds = new Set(["findMap", "findResults", "findEmpty", "compareBox", "shareShortlistBtn", "findMsg"]);
    kids.forEach(function (el) {
      if (el.tagName === "H2" || el.classList.contains("hint")) return; // stay as card header
      if (mainIds.has(el.id) || el.tagName === "H3") mainCol.appendChild(el);
      else aside.appendChild(el);
    });
    if (sortLabel) head.appendChild(sortLabel);
    const toggle = document.createElement("button");
    toggle.type = "button"; toggle.className = "find-filter-toggle primary";
    toggle.textContent = "Filters"; toggle.setAttribute("aria-expanded", "false");
    toggle.onclick = function () {
      const open = aside.classList.toggle("open");
      toggle.setAttribute("aria-expanded", String(open));
    };
    layout.append(aside, mainCol);
    findCard.append(toggle, layout);
    const results = $("#findResults"), count = $("#findCount");
    const syncCount = function () {
      if (!results || !count) return;
      const visible = $$(":scope > li", results).filter((li) => !li.hidden && !li.classList.contains("skeleton-card") && !/no vendor/i.test(li.textContent || "")).length;
      count.textContent = visible ? `Available Salons (${visible} result${visible === 1 ? "" : "s"})` : "Available Salons";
    };
    if (results) { syncCount(); new MutationObserver(syncCount).observe(results, { childList: true, attributes: true, subtree: true, attributeFilter: ["hidden"] }); }
    // Long guidance collapses instead of crowding results.
    const note = document.createElement("details"); note.className = "find-policy";
    note.innerHTML = "<summary>How booking and payment work</summary><p>6/6 is ready for approval, not confirmed. A pool is confirmed only after the artist accepts and admin locks the route. Payment is manual UPI with admin UTR verification; no gateway money is taken in the pilot.</p>";
    mainCol.appendChild(note);
  }

  // Dashboard date chip: same one demo-date source as finder/booking.
  const demoDate = document.body.dataset.demoDate;
  if (demoDate) {
    const label = new Date(demoDate + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    $$(".ws-next-action").forEach(function (box) {
      if ($(".ws-date-chip", box)) return;
      const chip = document.createElement("span");
      chip.className = "ws-date-chip"; chip.textContent = "▦ " + label;
      chip.title = "Pool date (one India-local date source)";
      box.appendChild(chip);
    });
  }

  // Mobile bottom nav: icon + label, reference style.
  const icons = { home: "⌂", pools: "▦", bookings: "✦", profile: "◉" };
  $$(".bottomnav button").forEach(function (b) {
    const icon = icons[b.dataset.bottom];
    if (icon && !$(".bottom-icon", b)) {
      const i = document.createElement("span");
      i.className = "bottom-icon"; i.setAttribute("aria-hidden", "true"); i.textContent = icon;
      b.prepend(i);
    }
  });
})();
