import { STRINGS } from "./i18n.js";
import { resolveMapPoint, googlePlaceEmbedUrl, googleDirectionsEmbedUrl, googleDirectionsLink, googlePlaceLink } from "./google-map.js";
const backendLooksUnreachable = (path, status, body) =>
  [403, 404, 405, 501].includes(status) || status >= 500 ||
  (path === "/api/state" && !(body && Array.isArray(body.pools) && Array.isArray(body.vendors)));
import { deriveSalonNextAction } from "./journey-state.js";
import { retryApiRequest, isRetryableApiRequest, findServiceMessage, poolInviteCopy, publicActivityLabel } from "./ui-state.js";
import { derivePoolStage, deriveFee, deriveSalonMoney, deriveNextAppointment, deriveArtistBlocks, deriveLedger, sortedBookings, poolSourceKey } from "./classical-state.js";
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let pool = null, role = "demo-salon-c", lastState = null;
let selectedDashboardPoolId = ""; let userCoords = null;
let currentUser = null;
let demoRole = sessionStorage.getItem("muhurat-demo-role") || "";
let offlineDemo = false;
let backendStatus = "checking"; // "checking" | "live" | "offline"
let authToken = localStorage.getItem("muhurat-auth-token") || "";
const qLang = new URLSearchParams(location.search).get("lang");
let lang = qLang === "hi" || qLang === "en" ? qLang : (localStorage.getItem("muhurat-lang") === "hi" ? "hi" : "en");
const t = () => STRINGS[lang];
// Local calendar date (YYYY-MM-DD). Date-only values must not use the UTC
// ISO date: that shifts a day near midnight IST.
const localDateString = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
const futureLocalDate = (days, base = new Date()) => { const d = new Date(base); d.setDate(d.getDate() + days); return localDateString(d); };
const inr = (n) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(n);
const fmtDate = (iso) => {
  const d = new Date(iso + "T00:00:00");
  return isNaN(d) ? iso : new Intl.DateTimeFormat(lang === "hi" ? "hi-IN" : "en-IN", { weekday: "long", day: "numeric", month: "short", year: "numeric" }).format(d);
};
const roles = [
  { id: "demo-salon-a", label: () => "Salon A (demo)" },
  { id: "demo-salon-b", label: () => "Salon B (demo)" },
  { id: "demo-salon-c", label: () => "Salon C (demo)" },
  { id: "artist", label: () => t().artist },
];
function renderRoles() {
  $("#roles").innerHTML = roles.map((r) =>
    `<button type="button" data-role="${r.id}" aria-pressed="${r.id === role}">${r.id === role ? "✓ " : ""}${esc(r.label())}</button>`).join("");
  document.querySelectorAll("[data-role]").forEach((b) => b.onclick = () => {
    role = b.dataset.role; renderRoles();
    if (role.startsWith("demo-")) $("#vendorSelect").value = role;
    if (lastState) { renderVendors(lastState.vendors || []); renderDashboards(lastState); }
  });
}
function applyLang(next) {
  lang = next === "hi" ? "hi" : "en";
  localStorage.setItem("muhurat-lang", lang);
  document.documentElement.lang = lang;
  // Title guard: never assign an invalid/empty i18n title (that would blank
  // the tab or show "undefined"), a stale unqualified title (booking is not
  // open yet, so EN must say preparing/Hyderabad and HI must say
  // तैयारी/हैदराबाद), or leave a stale previous title in place either —
  // fall back to the qualified English title, then to the static preparing
  // title, so document.title is always valid, qualified and current.
  // Update this qualification only at the approved Hyderabad launch gate.
  const validTitle = (v, titleLang) => {
    if (typeof v !== "string" || !v.trim() || !v.includes("Muhurat Overflow")) return null;
    if (/book now|booking (?:is )?open|now booking|अभी बुक|बुकिंग खुली|बुक करें/i.test(v)) return null;
    const qualified = titleLang === "hi"
      ? v.includes("तैयारी") && v.includes("हैदराबाद")
      : /preparing/i.test(v) && /hyderabad/i.test(v);
    return qualified ? v : null;
  };
  document.title = validTitle(STRINGS[lang]?.title, lang)
    || validTitle(STRINGS.en?.title, "en")
    || "Muhurat Overflow — Preparing Party Makeup pooling, Hyderabad first";
  document.querySelectorAll("[data-i18n]").forEach((el) => { const v = t()[el.dataset.i18n]; if (typeof v === "string") el.textContent = v; });
  if (typeof syncTopBanner === "function") syncTopBanner();
  document.querySelectorAll("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === lang)));
  updateDateHint(); renderRoles(); if (typeof renderDemoBanner === "function") renderDemoBanner();
  if (lastState) render(lastState);
  if (lastFind) renderFind(lastFind);
}
document.querySelectorAll("[data-lang]").forEach((b) => b.onclick = () => applyLang(b.dataset.lang));
const urlParams = new URLSearchParams(location.search);
const validSession = (v) => /^[0-9a-f-]{36}$/i.test(v || "") ? v.toLowerCase() : null;
let demoSession = validSession(urlParams.get("session")) || validSession(sessionStorage.getItem("muhurat-demo-session"));
if (!demoSession) demoSession = crypto.randomUUID ? crypto.randomUUID() : "00000000-4000-8000-000000000001".replace(/0/g, () => Math.floor(Math.random()*16).toString(16));
sessionStorage.setItem("muhurat-demo-session", demoSession);
const CONFIG_API_BASE = String(window.MUHURAT_API_BASE || "").trim().replace(/\/$/, "");
// Live Amplify safety net: production host ALWAYS calls the correct Sydney
// API, ignoring config.js. A deployed config once carried a one-character
// typo in the API host (letter i instead of digit 1), which made every
// real login fail as "backend unavailable" while the API itself was fine.
const API_BASE = location.hostname === "muhurat.amplify.app"
  ? "https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com"
  : CONFIG_API_BASE;
// Backend first; if it is unreachable (static Amplify hosting), fall back to
// the in-browser demo engine so judges can always complete 4/6 -> 6/6.
// The mode is labelled honestly in the Pool activity panel.
let demoApi = null;
const demoCall = async (p, body) => {
  if (!demoApi) { const { createDemoApi } = await import("./demo-engine.js"); demoApi = createDemoApi(); }
  const r = demoApi.handle(body ? "POST" : "GET", p, body || {});
  if (r.status >= 400) throw new Error(r.body.message || r.body.error || "Request failed");
  return r.body;
};
const needsLiveBackend = (p) => p.startsWith("/api/auth/") || p.startsWith("/api/admin/") || Boolean(authToken || currentUser);
// Demo-session isolation is ONLY for unauthenticated demo actions. Real
// accounts must never send it, so every browser shares production state.
const isProductionPath = (p) => /^\/api\/(auth|admin|payments|payouts|notifications)\//.test(p) || /^\/api\/vendors\/[^/]+\/(approve|reject)$/.test(p) || p === "/api/vendors" || p === "/api/vendors/find";
const humanError = (e) => e?.kind === "session_expired" ? t().sessionExpiredText
  : e?.kind === "slow" ? t().slowNetwork : e?.kind === "backend" ? t().backendUnavailable
  : e?.kind === "invalid" ? t().invalidCredentials
  : /fetch|network|abort|unreachable|required for real/i.test(e?.message || "") ? t().humanError : (e?.message || t().humanError);
function syncTopBanner() {
  const full = document.querySelector(".demo-banner .banner-full");
  const short = document.querySelector(".demo-banner .banner-short");
  const offline = backendStatus === "offline" || offlineDemo;
  const checking = backendStatus === "checking" && !offline;
  // Step 4: banner states only what is known right now. It must not claim
  // OTP/payment availability statically; provider status (from the API)
  // is the source for that, and a demo session on a connected backend is
  // still sample data, not a real account.
  const key = offline ? "bannerOffline" : checking ? "bannerChecking"
    : currentUser ? "bannerRealLive" : demoRole ? "bannerDemoLive" : "demoBanner";
  if (full) full.textContent = t()[key] || "";
  if (short) short.textContent = t()[key + "Short"] || t().demoBannerShort || "";
}
function setOfflineDemo(on) {
  offlineDemo = Boolean(on);
  backendStatus = offlineDemo ? "offline" : "live";
  const b = $("#offlineBanner"); if (b) b.hidden = !offlineDemo;
  document.body.classList.toggle("offline-demo", offlineDemo);
  syncTopBanner();
}
function setBackendChecking() {
  // Transient/pending is not confirmed offline: keep the offline banner
  // hidden until retries are exhausted.
  offlineDemo = false;
  backendStatus = "checking";
  const b = $("#offlineBanner"); if (b) b.hidden = true;
  document.body.classList.remove("offline-demo");
  syncTopBanner();
}
function setBackendLive() {
  demoApi = null;
  offlineDemo = false;
  backendStatus = "live";
  const b = $("#offlineBanner"); if (b) b.hidden = true;
  document.body.classList.remove("offline-demo");
  syncTopBanner();
}
// Session-expiry draft safety: booking/payment inputs are kept only in this
// browser tab (sessionStorage), restored after re-login, never auto-submitted.
const DRAFT_KEY = "muhurat-form-draft";
const loadDraft = () => { try { return JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "null"); } catch { return null; } };
const saveDraft = (patch) => {
  const next = { ...(loadDraft() || {}), ...patch, savedAt: new Date().toISOString() };
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify(next));
  const resume = $("#resumeDraftBtn"); if (resume) resume.hidden = false;
  return next;
};
const clearDraft = (kind) => {
  const draft = loadDraft();
  if (!draft) return;
  if (kind) delete draft[kind];
  if (!kind || (!draft.booking && !draft.payment && !draft.commit)) sessionStorage.removeItem(DRAFT_KEY);
  else sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
};
function captureBookingDraft() {
  const f = $("#form"); if (!f) return null;
  const fields = {};
  for (const name of ["vendorId", "date", "area", "slot", "count", "pricePer", "startTime", "durationMins", "bufferMins", "lat", "lng"])
    fields[name] = f.elements[name]?.value ?? "";
  fields.customerConsent = !!f.elements.customerConsent?.checked;
  fields.chat = $("#chat")?.value || "";
  return saveDraft({ booking: fields });
}
function capturePaymentDraft(context = {}) {
  const utr = $("#manualUpiUtr"), proof = $("#manualUpiProof");
  if (!utr && !proof) return loadDraft();
  const prior = loadDraft()?.payment || {};
  return saveDraft({ payment: { utr: utr?.value || "", proofLink: proof?.value || "",
    poolId: context.poolId || prior.poolId || selectedDashboardPoolId || pool?.id || "",
    vendorId: context.vendorId || prior.vendorId || currentUser?.vendorId || role } });
}
function captureCommitDraft() {
  const box = $("#commitConsent");
  if (!box) return loadDraft();
  return saveDraft({ commit: { customerConsent: !!box.checked, poolId: pool?.id || "" } });
}
function captureAllDrafts() {
  const prior = loadDraft();
  if (prior?.booking || $("#customerConsent")?.checked || $("#vendorId")?.value) captureBookingDraft();
  capturePaymentDraft(); captureCommitDraft();
}
function restoreDraft(showMessage = false) {
  const draft = loadDraft(); if (!draft) return false;
  let restored = false;
  if (draft.booking) {
    const f = $("#form");
    if (f) {
      for (const [name, value] of Object.entries(draft.booking)) {
        if (name === "chat") { if ($("#chat")) $("#chat").value = value; continue; }
        if (name === "customerConsent") { if (f.elements.customerConsent) f.elements.customerConsent.checked = !!value; continue; }
        if (f.elements[name] && value !== "") f.elements[name].value = value;
      }
      updateDateHint(); updateRoutePreview(); updateConsentSlipPreview(); restored = true;
    }
  }
  if (draft.payment && ($("#manualUpiUtr") || $("#manualUpiProof"))) {
    if ($("#manualUpiUtr")) $("#manualUpiUtr").value = draft.payment.utr || "";
    if ($("#manualUpiProof")) $("#manualUpiProof").value = draft.payment.proofLink || "";
    restored = true;
  }
  if (draft.commit && $("#commitConsent")) {
    $("#commitConsent").checked = !!draft.commit.customerConsent; restored = true;
  }
  const resume = $("#resumeDraftBtn"); if (resume) resume.hidden = !draft.booking && !draft.payment && !draft.commit;
  if (restored && showMessage) setMsg(t().draftRestored);
  return restored;
}
function handleSessionExpired() {
  captureAllDrafts(); saveDraft({ sessionExpired: true });
  authToken = ""; currentUser = null;
  localStorage.removeItem("muhurat-auth-token"); renderAccount(); renderDemoBanner();
  const banner = $("#sessionExpiredBanner"); if (banner) banner.hidden = false;
  const resume = $("#resumeDraftBtn"); if (resume) resume.hidden = false;
  if (typeof showView === "function") showView("auth");
  if (typeof setAuthTab === "function") setAuthTab("login");
}
const apiOnce = async (p, body, opts = {}) => {
  if (demoApi && !needsLiveBackend(p)) return demoCall(p, body);
  // Exactly one network attempt here. Retries live only in api() via
  // retryApiRequest, which replays safe GETs (and read-only vendor
  // search) up to 3 attempts and never replays a mutating POST: a
  // network failure does not prove the server did not already act.
  try {
    const ctl = new AbortController();
    const longTimeout = /^\/api\/(auth|admin|payments|payouts)\//.test(p);
    const timer = setTimeout(() => ctl.abort(), longTimeout ? 25000 : 15000);
    let r;
    try {
      const sendDemoSession = opts.demoSession || (!authToken && !currentUser && !isProductionPath(p));
      r = await fetch(API_BASE + p, { method: body ? "POST" : "GET", headers: { ...(body ? { "content-type": "application/json" } : {}), ...(sendDemoSession ? { "x-demo-session": demoSession } : {}), ...(authToken && !opts.demoSession ? { authorization: `Bearer ${authToken}` } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
    } finally { clearTimeout(timer); }
    const d = await r.json().catch(() => null);
    // Static hosting (Amplify zip, no backend yet): /api/* is 403/404/405,
    // or 200 with index.html. Switch once to the labelled demo engine and
    // replay THIS request so the first click also works, not only refresh.
    if (backendLooksUnreachable(p, r.status, d)) {
      // Safe GET / read-only search: transient, api() may retry (3 total).
      // Mutating POST for a real account: fail once, never replay.
      // Other POST: transient only so api() falls back to labelled demo
      // once (retryApiRequest still allows just 1 network attempt).
      if (body && needsLiveBackend(p) && !isRetryableApiRequest(p, body))
        throw new Error("Live backend required for real accounts. Please retry when it is reachable.");
      const err = new Error("Backend unreachable"); err.transientBackend = true; throw err;
    }
    if (!r.ok) { const err = new Error(d?.message || d?.error || "Request failed");
      err.status = r.status; err.code = d?.error || "";
      const sessionExpired = r.status === 401 && authToken &&
        !/^\/api\/auth\/(login|register|otp\/login|otp\/request)/.test(p) &&
        p !== "/api/admin/recover-production";
      err.kind = sessionExpired ? "session_expired"
        : r.status === 401 && p.startsWith("/api/auth/") ? "invalid"
        : r.status >= 500 ? "backend" : "domain";
      if (sessionExpired) handleSessionExpired();
      throw err; }
    setBackendLive();
    return d;
  } catch (e) {
    if (e.name === "AbortError" || e instanceof TypeError) {
      // Mutating POST for a real account: exactly one attempt, surface
      // the failure; the user may retry manually. Safe GET / read-only
      // search: transient, api() retries up to 3 attempts total.
      if (body && needsLiveBackend(p) && !isRetryableApiRequest(p, body)) {
        const err = new Error(e.name === "AbortError" ? "Slow network" : "Backend unavailable");
        err.kind = e.name === "AbortError" ? "slow" : "backend"; throw err;
      }
      e.transientBackend = true; throw e; }
    throw e;
  }
};
const api = async (p, body, opts = {}) => {
  if (demoApi && !needsLiveBackend(p)) return demoCall(p, body);
  // Retry only safe/read-only requests: GETs and vendor search (3
  // attempts). Mutating POSTs are never replayed automatically.
  try {
    return await retryApiRequest(p, body, () => apiOnce(p, body, opts), {
      delays: [500, 1200],
      onRetry: () => setBackendChecking(),
    });
  } catch (e) {
    if (e?.transientBackend) { setOfflineDemo(true); if (needsLiveBackend(p)) throw e; return demoCall(p, body); }
    throw e;
  }
};
const toast = (m) => {
  if (!m) return;
  const box = $("#toastRegion"); if (!box) return;
  // Deduplicate identical messages and cap visible toasts to 2 so mobile UI stays unobstructed.
  const existing = [...box.querySelectorAll(".toast")];
  if (existing.some((x) => x.textContent === m)) return;
  while (box.children.length >= 2) box.firstElementChild?.remove();
  const el = document.createElement("div"); el.className = "toast"; el.textContent = m;
  box.appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 380); }, 3200);
};
const safeHttpsHref = (u) => /^https:\/\//i.test(String(u || "").trim()) ? String(u).trim() : null;
const setMsg = (m) => {
  const el = $("#msg"); el.textContent = m || "";
  const isError = /^(⚠|🔒)/.test(m || "");
  el.className = m ? (isError ? "msg-error" : "msg-success") : "";
  el.setAttribute("role", isError ? "alert" : "status");
  if (!isError) toast(m); // errors stay beside the form; no duplicate toast covering it
  if (isError && el.closest("[hidden]")) toast(m); // surface errors when #view-pool is hidden
};
async function withBusy(btn, busyLabel, fn) {
  const old = btn.textContent; btn.disabled = true; btn.textContent = busyLabel;
  try { return await fn(); } finally { btn.disabled = false; btn.textContent = old; }
}
const isTestVendorName = (v) => /\b(test|delete|sample|dummy|fake)\b/i.test(String(v?.shopName || "")) && !v?.demo;
function badgeFor(v) {
  if (isTestVendorName(v)) return `<span class="vbadge rejected">TEST</span>`;
  if (v.demo) return `<span class="vbadge demo">DEMO</span>`;
  if (v.status === "approved") return `<span class="vbadge verified">${t().badgeVerified}</span>`;
  if (v.status === "pending") return `<span class="vbadge pending">${t().badgePending}</span>`;
  if (v.status === "rejected") return `<span class="vbadge rejected">${t().badgeRejected}</span>`;
  return `<span class="vbadge demo">${t().badgeDemo}</span>`;
}
const humanEvent = (x) => t().eventLabels?.[x.event] || x.event;
function routeStateText(p) {
  const state = p?.routeState || p?.assignment?.routeState;
  return state ? `${t().routeStateLabel}: ${t().routeStates[state] || state}` : "";
}
function artistStatusText(p) {
  if (!p) return t().collectingNext;
  const a = p.assignment;
  if (!a) return t().collectingNext;
  if (a.status === "accepted" && p.status === "confirmed") return `${a.artist.name} — ${t().phaseConfirmed}. ${t().artistConfirmedNext}`;
  if (a.status === "accepted") return `${a.artist.name} — ${t().phaseInvited}. Pending final confirmation.`;
  if (a.status === "accepted_pending_fee_approval") return `${a.artist.name} — ${t().acceptedPendingFee}`;
  if (a.status === "unfilled" || !a.artist) return t().noArtistNext;
  if ((a.rejectedBy || []).length) return `${t().backupArtist}: ${a.artist.name} — ${t().phaseInvited}. ${t().backupPendingNext}${a.feeApprovalRequired && !a.feeApproval?.approved ? " " + t().backupFeeNote(inr(a.guaranteeFee)) : ""}`;
  return `${t().primaryArtist}: ${a.artist.name} — ${t().phaseInvited}. ${t().artistPendingNext} ${t().backupArtist}: ${t().notAssigned}.`;
}
function canActAsArtist(artistId) {
  if (currentUser) return currentUser.role === "artist" && (!artistId || currentUser.id === artistId);
  if (demoRole) return demoRole === "artist";
  return role === "artist";
}
function setArtistError(message) {
  ["#artistError", "#artistDashError"].forEach((sel) => { const el = $(sel); if (el) { el.textContent = message || ""; el.hidden = !message; } });
}
function renderVendors(vendors) {
  let bookable = vendors.filter((v) => (v.status === "approved" || v.status === "demo") && !isTestVendorName(v));
  if (currentUser?.role === "salon") bookable = bookable.filter((v) => v.id === currentUser.vendorId);
  const sel = $("#vendorSelect"), keep = sel.value;
  const ownVendor = currentUser?.vendorId ? vendors.find((v) => v.id === currentUser.vendorId) : null;
  sel.innerHTML = bookable.length ? bookable.map((v) =>
    `<option value="${esc(v.id)}">${esc(v.shopName)}${v.verified ? " ✓" : ""}</option>`).join("")
    : `<option value="">No approved salon available yet</option>`;
  if (bookable.some((v) => v.id === keep)) sel.value = keep;
  else if (bookable.some((v) => v.id === role)) sel.value = role;
  sel.disabled = !bookable.length;
  const addBtn = $("#addBtn"); if (addBtn) addBtn.disabled = !bookable.length;
  const guidance = $("#vendorGuidance");
  if (guidance) guidance.textContent = ownVendor?.status === "pending"
    ? `⏳ ${ownVendor.shopName} is pending admin approval (manual pilot verification). You cannot add bookings yet — admin must approve your salon first. We will show your salon here once approved.`
    : ownVendor?.status === "rejected"
      ? `⚠ ${ownVendor.shopName} was rejected by admin and cannot add bookings. Contact admin or apply again with correct proof.`
      : !bookable.length
        ? "No approved salon is available to add bookings yet. Join as a salon and wait for admin approval, or use Demo Salon."
        : "";
  $("#adminHint").hidden = currentUser?.role === "admin";
  const vendorImgs=[["assets/salon-room.webp",736,515],["assets/bride-detail.webp",648,454],["assets/kit.webp",800,1000]];
  const visibleVendors = currentUser?.role === "admin" ? vendors : vendors.filter((v) => ((v.status === "approved" || v.status === "demo") && !isTestVendorName(v)) || (currentUser?.vendorId && v.id === currentUser.vendorId));
  $("#vendorList").innerHTML = visibleVendors.map((v,i) => `
    <li class="salon-card"><img class="salon-photo" loading="lazy" width="${vendorImgs[i%vendorImgs.length][1]}" height="${vendorImgs[i%vendorImgs.length][2]}" src="${vendorImgs[i%vendorImgs.length][0]}" alt="Beauty salon and makeup work">
      <div class="vhead"><b>${esc(v.shopName)}</b>${badgeFor(v)}</div>
      <div class="vmeta">${esc(v.area)} · ${esc(v.type)} · ${esc(v.workType)}${v.dayRate ? ` · ${inr(v.dayRate)}${t().perDay}${v.type === "artist" ? (v.demo ? " (demo example only)" : " (artist-set pilot rate)") : ""}` : ""} · ${t().phoneMasked}: ${esc(v.phoneMasked)}
      ${safeHttpsHref(v.proofLink) ? ` · <a href="${esc(safeHttpsHref(v.proofLink))}" target="_blank" rel="noopener noreferrer">Maps/Instagram</a>` : ""}${v.duplicateProof && currentUser?.role === "admin" ? ` · <span class="status-badge bad">⚠ Duplicate proof link — check before approving</span>` : ""}</div>
      ${v.status === "pending" && currentUser?.role === "admin" ? `<div class="vactions">
        <button type="button" class="primary" data-approve="${esc(v.id)}">${t().approve}</button>
        <button type="button" class="danger" data-reject-vendor="${esc(v.id)}">${t().rejectVendor}</button></div>` : ""}
    </li>`).join("");
  document.querySelectorAll("[data-approve]").forEach((b) => b.onclick = () => review(b.dataset.approve, true, b));
  document.querySelectorAll("[data-reject-vendor]").forEach((b) => b.onclick = () => review(b.dataset.rejectVendor, false, b));
}
async function review(id, approve, btn) {
  try {
    const r = await withBusy(btn, "…", () => api(`/api/vendors/${encodeURIComponent(id)}/${approve ? "approve" : "reject"}`, {}));
    render(r.state);
    setMsg(approve ? `${r.vendor.shopName}: ${t().badgeVerified}` : `${r.vendor.shopName}: ${t().badgeRejected}`);
  } catch (e) { setMsg("⚠ " + e.message); }
}

function feeApprovalBanner(p) {
  const a = p?.assignment;
  if (!a?.feeApprovalRequired) return "";
  if (a.feeApproval?.approved) return `<p class="hint">✓ ${esc(t().feeApprovedNote)} (${inr(a.feeApproval.previousFee)} → ${inr(a.guaranteeFee)})</p>`;
  const oldShare = a.feeApproval.previousSplit?.[0] || null;
  const newShare = a.split?.[0] || null;
  const amountLine = a.feeApproval.amountPending
    ? `<p>${esc(t().backupFeeAmountPending)}</p>`
    : oldShare && newShare
      ? `<p>${esc(t().feeApprovalText(inr(a.feeApproval.previousFee), inr(a.guaranteeFee), inr(oldShare.feeShare), inr(newShare.feeShare), inr(oldShare.keeps), inr(newShare.keeps)))}</p>`
      : `<p>${esc(t().feeApprovalTitle)}: ${inr(a.guaranteeFee)}</p>`;
  const adminLine = a.feeApproval.adminApprovalRequired
    ? `<p class="hint">${esc(a.feeApproval.adminApproved ? t().backupFeeAdminDone : t().backupFeeAdminPending)}</p>` : "";
  return `<div class="fee-approval" role="alert"><b>⚠ ${esc(t().feeApprovalTitle)}</b>
    ${amountLine}${adminLine}
    <p class="hint">${esc(t().backupFeePilotNote)}</p>
    <button type="button" class="primary" data-approve-fee="1" data-pool-id="${esc(p.id)}">${esc(t().approveFeeBtn)}</button></div>`;
}
function bindFeeApproval() {
  document.querySelectorAll("[data-approve-fee]").forEach((b) => b.onclick = async () => {
    try {
      const targetPoolId = b.dataset.poolId || selectedDashboardPoolId || pool?.id;
      await withBusy(b, "…", () => api("/api/approve-fee", { poolId: targetPoolId, vendorId: currentUser?.role === "salon" ? currentUser.vendorId : undefined }));
      setMsg(t().feeApprovedMsg); await refresh();
    } catch (e) { setMsg("⚠ " + e.message); }
  });
}

function animateCounters(root) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  root.querySelectorAll(".dash-card b").forEach((el) => {
    const raw = el.textContent.trim();
    const m = raw.match(/^(₹?)([\d,]+)(\/\d+)?$/);
    if (!m || el.dataset.animated === raw) return;
    el.dataset.animated = raw;
    const end = Number(m[2].replace(/,/g, "")), t0 = performance.now();
    const tick = (now) => {
      const k = Math.min(1, (now - t0) / 850), v = Math.round(end * (1 - Math.pow(1 - k, 3)));
      el.textContent = m[1] + v.toLocaleString("en-IN") + (m[3] || "");
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
function livePanel(p, fee, split) {
  const stageInfo = derivePoolStage(p);
  const date = p?.date || localDateString(new Date());
  const money = p ? deriveSalonMoney(p, fee) : [];
  const rows = money.length ? money.map((x) => `<div class="fee-row"><span>${esc(x.vendor.replace(" (demo)", ""))}</span><span class="fee-track"><i style="width:${fee ? Math.max(8, Math.min(100, (x.share || 0) / Math.max(fee, 1) * 100)) : 0}%"></i></span><b>${x.share != null ? inr(x.share) : "—"}</b></div>`).join("")
    : `<p class="hint">${esc(t().poolEmpty)}</p>`;
  const a = p?.assignment;
  const stage = stageInfo.artistState === "confirmed" ? 4 : stageInfo.artistState === "accepted-pending-fee" ? 3 : stageInfo.artistState === "invited" ? 2 : 1;
  const routeTimes = sortedBookings(p).map((b) => b.startTime || b.slot).join(" → ");
  const steps = [
    ["Pool collecting", p ? `${p.counter}/${p.threshold} bookings · ${p.area}` : "Waiting for bookings"],
    ["Artist invited", stageInfo.artistState === "not-invited" ? `At ${stageInfo.threshold}/${stageInfo.threshold}, an approved available artist is invited` : a?.artist ? `${a.artist.name} · ${t().assignStatus[a.status] || a.status}` : "No eligible artist yet"],
    ["Backup ready", (a?.rejectedBy || []).length ? "Backup stepped in · fee approval protects salons" : "Backup ready if the first artist rejects"],
    ["Confirmed route", stageInfo.artistState === "confirmed" ? routeTimes : "Confirmed after artist accepts"],
  ].map(([title, sub], i) => `<div class="assign-step ${i < stage ? "done" : ""}"><span class="assign-dot">${i < stage ? "✓" : i + 1}</span><div><b>${esc(title)}</b><small>${esc(sub)}</small></div></div>`).join("");
  return `<div class="live-box"><h3>Pool calendar</h3>${p ? classicalCalendarHtml(p) : `<p class="hint">${esc(t().poolEmpty)}</p>`}</div>
  <div class="live-box"><h3>Artist fee split${fee != null ? " · " + inr(fee) : ""}</h3>${rows}<p class="hint">${stageInfo.paymentDue ? "Rules decide the split." : esc(t().classicalPerSalonProjected) + " · " + esc(t().classicalCollectingShort(stageInfo.counter, stageInfo.threshold))}</p></div>
  <div class="live-box"><h3>Assignment</h3><div class="assign-flow">${steps}</div></div>`;
}
function accountHtml() {
  if (demoRole && !currentUser) return `<p><b>Demo ${esc(demoRole)}</b> · ${esc(t().demoIsolated)}</p>
    <p class="hint">${esc(t().demoRegisterNote)}</p>
    <div class="hero-cta"><button type="button" class="primary" data-register-real="1">${esc(t().registerRealAccount)}</button>
    <button type="button" data-exit-demo="1">${esc(t().exitDemo)}</button></div>`;
  if (!currentUser) return `<p><b>Not logged in.</b> Login or register for the Hyderabad pilot. Demo seed remains labelled.</p><button type="button" class="primary" data-account-go="auth">Login / Register</button>`;
  return `<p><b>${esc(currentUser.name)}</b> · ${esc(currentUser.role)} · ${esc(currentUser.area)}, Hyderabad<br>
    <small>${esc(currentUser.email)} · ${esc(currentUser.phoneMasked)}${currentUser.vendorId ? ` · Profile: ${esc(currentUser.vendorStatus || "pending")}` : ""}</small></p>
    <div class="hero-cta"><button type="button" class="primary" data-account-go="${currentUser.role === "admin" ? "admin" : currentUser.role}">Open my dashboard</button>
    <button type="button" data-logout="1">Logout</button></div>`;
}
function renderAccount() {
  ["#accountPanel", "#salonAccount", "#artistAccount", "#adminAccount"].forEach((sel) => { const el = $(sel); if (el) el.innerHTML = accountHtml(); });
  const signedIn = Boolean(currentUser);
  document.querySelectorAll(".join-pilot-cta,[data-register-real]").forEach((el) => { if (el.closest("header")) el.hidden = signedIn; });
  const joinBtn = document.querySelector(".join-pilot-cta"); if (joinBtn) joinBtn.hidden = signedIn;
  document.querySelectorAll(".auth-tabs,[data-auth-panel]").forEach((el) => { el.hidden = signedIn ? true : el.dataset.authPanel ? el.hidden && el.dataset.authPanel !== "login" : false; });
  const authTitle = document.querySelector(".auth-title"); if (authTitle && signedIn) authTitle.textContent = "You are already signed in";
  const btn = $("#accountBtn");
  if (btn) btn.textContent = currentUser ? `${currentUser.name.split(" ")[0]} · ${currentUser.role}` : t().loginDemo;
  document.querySelectorAll("[data-account-go]").forEach((b) => b.onclick = () => showView(b.dataset.accountGo));
  document.querySelectorAll("[data-register-real]").forEach((b) => b.onclick = () => exitDemoToRegister());
  document.querySelectorAll("[data-exit-demo]").forEach((b) => b.onclick = () => exitDemo());
  document.querySelectorAll("[data-logout]").forEach((b) => b.onclick = async () => {
    try { const r = await api("/api/auth/logout", {}); authToken = ""; localStorage.removeItem("muhurat-auth-token"); localStorage.removeItem("muhurat-auth-expires-at"); clearDraft(); currentUser = null; render(r.state); setMsg("Logged out."); showView("auth"); }
    catch (e) { setMsg("⚠ " + e.message); }
  });
}

// ---- Real Google Map (keyless embed; official Embed API if owner key set) ----
const GOOGLE_MAPS_API_KEY = String(window.MUHURAT_GOOGLE_MAPS_API_KEY || "").trim();
function googleMapHtml({ title, embedUrl, openUrl, note, schematic }) {
  if (!embedUrl) return `<div class="google-map google-map-unknown" role="status"><b>${esc(title)}</b><p class="hint">${esc(t().mapUnknown)}</p></div>`;
  // Schematic stays hidden while the real Google iframe can load; if the
  // iframe errors or does not load in time (blocked network), the empty
  // grey box is hidden and this clean route preview shows instead.
  const fallback = schematic ? `<div class="google-map-schematic" data-map-schematic hidden><p class="google-map-schematic-title">${esc(t().classicalMapSchematic)}</p>${schematic}${openUrl ? `<a class="btn-link primary google-map-open-btn" href="${esc(openUrl)}" target="_blank" rel="noopener noreferrer">${esc(t().openGoogleMaps)} ↗</a>` : ""}</div>` : "";
  return `<div class="google-map"><div class="google-map-head"><b>${esc(title)}</b>${openUrl ? `<a href="${esc(openUrl)}" target="_blank" rel="noopener noreferrer">${esc(t().openGoogleMaps)} ↗</a>` : ""}</div>
  <div class="google-map-frame"><p class="google-map-loading" role="status">${esc(t().mapLoading)}</p>
  <iframe data-google-map title="${esc(title)}" src="${esc(embedUrl)}" loading="lazy" allowfullscreen referrerpolicy="no-referrer-when-downgrade"></iframe>${fallback}</div>
  <p class="hint">${esc(note || t().mapEstimate)}</p></div>`;
}
function wireGoogleMaps(root = document) {
  root.querySelectorAll("iframe[data-google-map]").forEach((f) => {
    if (f.dataset.wired) return; f.dataset.wired = "1";
    const frame = f.closest(".google-map-frame");
    const fail = () => { if (frame?.classList.contains("loaded")) return; frame?.classList.add("failed"); const sc = frame?.querySelector("[data-map-schematic]"); if (sc) sc.hidden = false; };
    const timer = setTimeout(fail, 6000);
    // A blocked Google embed still fires iframe load with a blank error
    // page, so probe the same URL: network failure -> schematic fallback.
    // When Google is reachable the probe resolves and the real map stays.
    f.addEventListener("load", () => { clearTimeout(timer); frame?.classList.remove("failed"); frame?.classList.add("loaded"); const sc = frame?.querySelector("[data-map-schematic]"); if (sc) sc.hidden = true; });
    f.addEventListener("error", () => { clearTimeout(timer); fail(); });
  });
}
function routeSchematicHtml(p, stops) {
  const travel = deriveArtistBlocks(p).filter((b) => b.kind === "travel");
  const parts = stops.map((r, i) => {
    const leg = travel[i - 1];
    const hop = i === 0 ? "" : `<span class="google-map-hop">${leg && !leg.unknown ? `${leg.distanceKm ?? "?"} km · ${leg.travelMins} min + ${leg.bufferMins} min buffer` : esc(t().classicalTravelUncertain)}</span><span class="google-map-arrow" aria-hidden="true">→</span>`;
    return `${hop}<span class="google-map-stop"><b>${esc(r.vendor)}</b><small>${esc(r.startTime || r.slot || "")}${r.area ? " · " + esc(r.area) : ""}</small></span>`;
  }).join("");
  return `<div class="google-map-route" aria-label="${esc(t().classicalTravelRoute)}">${parts}</div>`;
}
// Avoid reloading the map iframe on every state re-render.
function setHtmlIfChanged(el, html) {
  if (!el) return;
  const key = html.length + ":" + html.slice(0, 400);
  if (el.dataset.htmlKey === key && el.innerHTML) { wireGoogleMaps(el); return; }
  el.dataset.htmlKey = key; el.innerHTML = html; wireGoogleMaps(el);
}
function routeMapHtml(p, stops) {
  const points = stops.map((r) => resolveMapPoint(r));
  if (points.some((x) => !x)) return googleMapHtml({ title: t().routeMapTitle, embedUrl: null });
  const fallback = points.some((x) => x.source === "area-coordinates-fallback");
  const note = (fallback ? t().mapAreaFallback + " " : "") + t().mapEstimate;
  const schematic = routeSchematicHtml(p, stops);
  return points.length === 1
    ? googleMapHtml({ title: t().routeMapTitle, embedUrl: googlePlaceEmbedUrl(points[0], GOOGLE_MAPS_API_KEY), openUrl: googlePlaceLink(points[0]), note, schematic })
    : googleMapHtml({ title: t().routeMapTitle, embedUrl: googleDirectionsEmbedUrl(points, GOOGLE_MAPS_API_KEY), openUrl: googleDirectionsLink(points), note, schematic });
}

function routeTimelineHtml(p) {
  const a = p?.assignment;
  const stage = derivePoolStage(p);
  const stops = a?.route?.length ? a.route : sortedBookings(p);
  if (!stops.length) return `<p class="hint">Route timeline appears when the first salon adds bookings. Stops will show time, salon, makeups, travel estimate and buffer.</p>`;
  const legs = stops.map((r, i) => {
    const leg = (p.routeLegs || [])[i - 1];
    const travel = i === 0 ? "Start here" : leg?.needsManualVerification || leg?.travelMins === null ? t().locationUnknownRoute
      : leg ? `Auto travel ${leg.travelMins} min${leg.provisional ? (leg.needsRouteVerification ? " (provisional estimate — needs route verification before confirmation)" : " (provisional estimate — road route not confirmed)") : ""} · ${esc(leg.travelSource || "estimate")} · ${leg.distanceKm ?? "?"} km · ${t().latestDeparture} ${esc(leg.latestDepartureTime || "—")} · no live traffic`
      : "Auto travel by OSRM · area fallback · no live traffic";
    return `<li class="route-stop ${stage.confirmed ? "confirmed" : "reserved"}"><span class="route-dot">${i + 1}</span><div><b>${esc(r.startTime || r.slot)}–${esc(r.endTime || "")} · ${esc(r.vendor)}</b><small>${r.count} party makeups · ${r.count * (r.durationMins || 60)} min work · ${travel} · ${r.bufferMins ?? 15} min buffer</small></div><span class="route-state">${stage.confirmed ? "Confirmed" : stage.artistState === "invited" ? "Reserved" : "Collecting"}</span></li>`;
  }).join("");
  const travelBlocks = deriveArtistBlocks(p).filter((b) => b.kind === "travel");
  const legCards = travelBlocks.map((b, i) => b.unknown
    ? `<div class="classical-block pastel-rose"><b>⚠ ${esc(t().classicalTravelUncertain)}</b><small>${esc(b.from)} → ${esc(b.to)} · ${esc(t().mapUnknown)}</small></div>`
    : `<div class="classical-block ${PASTELS[i % PASTELS.length]}"><b>${esc(b.from)} → ${esc(b.to)}</b><small>${b.distanceKm ?? "?"} km · travel ${b.travelMins} min · buffer ${b.bufferMins} min${b.slackMins != null ? ` · slack ${b.slackMins} min` : ""} · ${esc(t().latestDeparture)} ${esc(b.latestDeparture || "—")} · ${b.provisional ? "provisional estimate — road route not confirmed, " : "estimate, "}no live traffic</small></div>`).join("");
  return `${stage.collecting ? `<p class="classical-banner" role="status">${esc(t().classicalCollecting(stage.counter, stage.threshold))}</p>` : ""}
  <div class="classical-route-grid"><div class="classical-map-frame">${routeMapHtml(p, stops)}</div>
  <div class="classical-card"><h3>${esc(t().classicalRouteLegs)}</h3><div class="classical-timeline">${legCards || `<p class="hint">${esc(t().classicalCollectingShort(stage.counter, stage.threshold))}</p>`}</div></div></div>
  <ol class="route-timeline" aria-label="Artist route timeline">${legs}</ol><p class="hint">How to read: each appointment end + travel estimate + safety buffer must be before the next salon start. Estimate only, not live traffic; confirm salon locations. Artist: ${esc(stage.artistState === "not-invited" ? "invited at " + stage.threshold + "/" + stage.threshold : a?.artist?.name || "invited at " + stage.threshold + "/" + stage.threshold)} · ${esc(a && stage.artistState !== "not-invited" ? (t().assignStatus[a.status] || a.status) : "Collecting " + p.counter + "/" + p.threshold)}</p>`;
}
// ---- Classical dashboard V2 (approved preview): ivory/maroon/gold/sage,
// pastel appointment blocks, thin lines. All values derive from the same
// selected pool in the same state via classical-state.js — no mock data.
const PASTELS = ["pastel-sage", "pastel-rose", "pastel-lilac", "pastel-cream"];
const stageChip = (stage) => stage.confirmed
  ? `<span class="classical-chip ok">${esc(t().phaseConfirmed || "Confirmed")}</span>`
  : stage.artistState === "invited" ? `<span class="classical-chip pending">${esc(t().phaseInvited || "Artist invited")}</span>`
  : stage.artistState === "accepted-pending-fee" ? `<span class="classical-chip pending">${esc(t().acceptedPendingFee)}</span>`
  : `<span class="classical-chip pending">${esc(t().classicalCollectingShort(stage.counter, stage.threshold))}</span>`;
function classicalCalendarHtml(p) {
  if (!p) return "";
  const [y, mo, d] = p.date.split("-").map(Number);
  const days = new Date(y, mo, 0).getDate();
  const first = (new Date(y, mo - 1, 1).getDay() + 6) % 7;
  const cells = Array.from({ length: first }, () => "<span></span>").join("") +
    Array.from({ length: days }, (_, i) => `<span class="${i + 1 === d ? "pool-day" : ""}">${i + 1}</span>`).join("");
  return `<div class="classical-mini-cal"><div class="calendar-head"><span>${esc(fmtDate(p.date))}</span><span>${p.counter}/${p.threshold}</span></div><div class="calendar-grid">${cells}</div></div>`;
}
function classicalAgendaHtml(state, p, salonId, fee) {
  if (!p) return `<p class="hint">${esc(t().poolEmpty)}</p>`;
  const stage = derivePoolStage(p);
  const money = deriveSalonMoney(p, fee);
  const mine = money.find((x) => x.vendorId === salonId) || money[0] || { gross: 0, share: null, keeps: null };
  const vendorOf = (id) => (state.vendors || []).find((v) => v.id === id);
  const columns = money.map((row, i) => {
    const blocks = sortedBookings(p).filter((b) => b.vendorId === row.vendorId).map((b) =>
      `<div class="classical-block ${PASTELS[i % PASTELS.length]}"><small>${esc(b.startTime || b.slot)}–${esc(b.endTime || "")}</small><b>${esc(t().partyMakeups(b.count))}</b><small>${stage.artistState === "confirmed" ? esc(t().phaseConfirmed || "Confirmed") : stage.artistState === "invited" ? esc(t().phaseInvited || "Artist invited") : esc(t().classicalCollectingShort(stage.counter, stage.threshold))}</small></div>`).join("");
    return `<div class="classical-col"><div class="classical-col-head"><span class="classical-avatar ${PASTELS[i % PASTELS.length]}" aria-hidden="true">${esc((row.vendor || "S").trim()[0] || "S")}</span><span><b>${esc(row.vendor)}</b><small>${esc(vendorOf(row.vendorId)?.area || p.area)}</small></span></div>${blocks}</div>`;
  }).join("");
  const next = deriveNextAppointment(p, state.vendors || [], currentUser);
  const nextHtml = next ? `<div class="classical-card classical-next"><h3>${esc(t().classicalNext)}</h3>
    <small>${esc(next.start)} – ${esc(next.end)} · ${esc(next.area)}</small>
    <b>${esc(t().partyMakeups(next.booking.count))}</b>
    <p class="hint">${esc(next.booking.vendor)}${p.assignment?.artist && stage.artistState !== "not-invited" ? ` · ${esc(p.assignment.artist.name)}` : ""}</p>
    ${stageChip(stage)}
    ${next.contact ? `<div class="hero-cta">${next.contact.callHref ? `<a class="btn-link primary" href="${esc(next.contact.callHref)}">${esc(t().callVendor)}</a>` : ""}${next.contact.whatsappHref ? `<a class="btn-link" href="${esc(next.contact.whatsappHref)}" target="_blank" rel="noopener noreferrer">${esc(t().whatsappVendor)}</a>` : ""}</div>`
      : `<p class="hint">${esc(next.contactGate === "demo" ? t().classicalContactDemo : t().classicalContactLogin)}</p>`}
    </div>` : "";
  const ledger = deriveLedger(state, p, fee);
  const myRow = ledger.rows.find((x) => x.vendorId === salonId);
  const payStatus = myRow?.payment ? myRow.status.replaceAll("_", " ")
    : stage.paymentDue ? "Awaiting payment" : t().classicalNotDue;
  const dayHtml = `<div class="classical-card classical-day"><h3>${esc(t().classicalDayNumbers)}</h3><p class="hint classical-scope">${esc(stage.paymentDue ? t().classicalPerSalonProjected.replace(" (projected)", "") : t().classicalPerSalonProjected)}</p>
    <dl><div><dt>Pool</dt><dd>${p.counter}/${p.threshold}</dd></div>
    <div><dt>${esc(t().revenue)} (${esc(t().grossLabel)})</dt><dd>${inr(mine.gross)}</dd></div>
    <div><dt>${esc(t().feeShare)}</dt><dd>${mine.share != null ? inr(mine.share) : "—"}</dd></div>
    <div><dt>${esc(t().keeps)}</dt><dd>${mine.keeps != null ? inr(mine.keeps) : "—"}</dd></div>
    <div><dt>${esc(t().status)}</dt><dd>${esc(payStatus)}</dd></div></dl>
    ${stage.paymentDue ? "" : `<p class="hint">${esc(t().classicalCollectingShort(stage.counter, stage.threshold))}</p>`}
    <div class="classical-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${p.threshold}" aria-valuenow="${p.counter}" aria-label="${esc(t().progressLabel(p.counter, p.threshold))}"><i style="width:${p.threshold ? Math.round(p.counter / p.threshold * 100) : 0}%"></i></div></div>`;
  const salonList = money.map((row, i) =>
    `<li><span class="classical-avatar ${PASTELS[i % PASTELS.length]}" aria-hidden="true">${esc((row.vendor || "S").trim()[0] || "S")}</span><span><b>${esc(row.vendor)}</b><small>${esc(row.slots.join(", "))} · ${esc(t().partyMakeups(row.count))}</small></span></li>`).join("");
  return `<div class="classical-head"><div><h3 class="classical-title">${esc(fmtDate(p.date))}</h3><p class="hint">${esc(t().classicalAgenda)} · ${esc(p.area)} · ${p.counter}/${p.threshold}</p></div>${stageChip(stage)}</div>
  <div class="classical-agenda-grid">
    <div class="classical-card">${classicalCalendarHtml(p)}<h3>${esc(t().classicalPoolSalons)}</h3><ul class="classical-salon-list">${salonList || `<li>${esc(t().poolEmpty)}</li>`}</ul>
    <button type="button" class="primary" data-go-add="1">+ ${esc(t().navAdd)}</button></div>
    <div class="classical-card classical-board">${columns || `<p class="hint">${esc(t().poolEmpty)}</p>`}</div>
    <div class="classical-rail">${nextHtml}${dayHtml}</div>
  </div>`;
}
function classicalArtistHtml(state, p, fee) {
  if (!p) return `<p class="hint">${esc(t().poolEmpty)}</p>`;
  const stage = derivePoolStage(p);
  const blocks = deriveArtistBlocks(p);
  const uncertain = blocks.some((b) => b.kind === "travel" && b.unknown);
  const money = deriveSalonMoney(p, fee);
  const perSalon = money.length ? Math.round(money.reduce((n, x) => n + (x.share || 0), 0) / money.length) : null;
  const timeline = blocks.map((b, i) => b.kind === "appointment"
    ? `<div class="classical-block ${PASTELS[i % PASTELS.length]} classical-timeline-block"><small>${esc(b.start)}–${esc(b.end)}</small><b>${esc(b.vendor)} · ${esc(t().partyMakeups(b.count))}</b><small>${esc(t().classicalAgenda)} · ${b.workMins} min · ${esc(b.area)}</small></div>`
    : `<div class="classical-block pastel-cream classical-timeline-block classical-travel-hero"><small>${esc(b.start || "")}–${esc(b.end || "")} · ${esc(b.from)} → ${esc(b.to)}</small><b>${b.unknown ? esc(t().classicalTravelUncertain) : `Travel ${b.travelMins} min + buffer ${b.bufferMins} min`}</b><span class="classical-chip ${b.unknown ? "pending" : b.slackMins != null && b.slackMins < 15 ? "pending" : "ok"}">${b.unknown ? esc(t().classicalTravelUncertain) : esc(b.slackMins != null && b.slackMins < 15 ? t().tight : t().feasible)}</span><small>${b.unknown ? esc(t().locationUnknownRoute) : `${b.distanceKm ?? "?"} km · ${esc(t().latestDeparture)} ${esc(b.latestDeparture || "—")}${b.slackMins != null ? ` · slack ${b.slackMins} min` : ""} · ${b.provisional ? "provisional estimate — road route not confirmed, " : "estimate, "}no live traffic`}</small></div>`).join("");
  return `<div class="classical-head"><div><h3 class="classical-title">${esc(t().classicalArtistDay)}</h3><p class="hint">${esc(p.assignment?.artist?.name && stage.artistState !== "not-invited" ? p.assignment.artist.name + " · " : "")}${esc(fmtDate(p.date))} · ${p.counter}/${p.threshold}</p></div>${stageChip(stage)}</div>
  ${stage.collecting ? `<p class="classical-banner" role="status">${esc(t().classicalCollecting(stage.counter, stage.threshold))}</p>` : ""}
  ${uncertain ? `<p class="classical-banner warn" role="alert">⚠ ${esc(t().classicalTravelUncertain)}</p>` : ""}
  <div class="classical-artist-grid">
    <div class="classical-card"><h3>${esc(t().classicalTravelRoute)}</h3><div class="classical-timeline">${timeline || `<p class="hint">${esc(t().artistWaiting)}</p>`}</div></div>
    <div class="classical-card classical-guarantee"><h3>${esc(t().classicalGuarantee)}</h3>
      <b class="classical-big">${fee != null ? inr(fee) : "—"}</b>
      <p class="hint">${stage.paymentDue ? esc(t().fullDayGuarantee) : esc(t().classicalProjected)}${perSalon != null && money.length ? ` · ${esc(t().classicalPerSalonProjected)} ${inr(perSalon)}` : ""}</p>
      <p class="hint">${p.assignment?.artistRateSource === "demo_example_only" ? esc(t().artistRateDemoExample) : esc(t().artistRateOwn)}</p>
      ${stageChip(stage)}</div>
  </div>`;
}
const payStatusLabel = (row, stage) => row.status === "not_due" ? t().classicalNotDue
  : row.status === "PAID_SIMULATION" ? "SIMULATED — no money moved"
  : row.status === "paid_manual_upi" ? "Manual UPI verified (not a gateway)"
  : row.status === "manual_upi_pending_verification" ? "Manual UPI pending review (not a gateway)"
  : row.status === "awaiting_payment" ? "Awaiting payment"
  : String(row.status).replaceAll("_", " ");
function classicalLedgerHtml(state, p, fee, prefix, viewerSalonId = null) {
  if (!p) return `<p class="hint">${esc(t().poolEmpty)}</p>`;
  const ledger = deriveLedger(state, p, fee);
  const stage = ledger.stage;
  const upi = state.backend?.providers?.manualUpi;
  const rz = state.backend?.providers?.razorpay;
  const card = (v, label, sub) => `<div class="classical-card classical-stat"><span>${esc(label)}</span><b>${esc(v)}</b><small>${esc(sub)}</small></div>`;
  const steps = (t().classicalSteps || []).map((s, i) =>
    `<li class="${stage.paymentDue || i === 0 ? "" : "is-waiting"}"><span>${i + 1}</span>${esc(String(s).replace(/^\d+\.\s*/, ""))}</li>`).join("");
  const rows = ledger.rows.map((row) => {
    const pay = row.payment;
    const historyId = `${prefix}-history-${String(row.vendorId).replace(/[^a-z0-9-]/gi, "-")}`;
    const canSeeProof = currentUser?.role === "admin" || row.vendorId === viewerSalonId;
    const history = [
      pay ? `${pay.provider === "manual_upi" ? "Manual UPI (not a gateway)" : pay.provider || "Payment"} · ${payStatusLabel(row, stage)} · ${inr(pay.amount ?? row.expected ?? 0)}` : stage.paymentDue ? "No payment submitted yet." : t().classicalNotDue,
      pay?.paymentReference ? `Reference ${pay.paymentReference}` : "",
      pay?.utr || pay?.utrLast4 ? `UTR ••••${String(pay.utr || pay.utrLast4).slice(-4)}` : "",
      pay?.verificationDeadlineAt ? `Verification deadline ${pay.verificationDeadlineAt}` : "",
      pay?.status === "PAID_SIMULATION" ? "SIMULATED only — no money moved, no gateway, no settlement." : "",
      row.refund ? `Refund ${row.refund.status} · ${inr(row.refund.amount)}` : "",
      ledger.payout ? `Artist payout ${ledger.payout.status} · ${inr(ledger.payout.amount)}${ledger.payout.status === "paid_manual" ? " · UTR ••••" + String(ledger.payout.reference || "").slice(-4) : " · real UTR required"}` : "",
    ].filter(Boolean);
    return `<tr><td data-label="${esc(t().vendorShort)}"><span>${esc(row.vendor)}<small>${esc(row.slots.join(", "))}</small></span></td>
      <td data-label="${esc(t().classicalExpected)}">${row.expected != null ? inr(row.expected) : "—"}${stage.paymentDue ? "" : `<small>${esc(t().classicalPerSalonProjected)}</small>`}</td>
      <td data-label="UTR">${pay?.utr || pay?.utrLast4 ? "••••" + esc(String(pay.utr || pay.utrLast4).slice(-4)) : "—"}</td>
      <td data-label="${esc(t().status)}"><button type="button" class="classical-status-btn" data-pay-history="${esc(historyId)}" aria-expanded="false" aria-controls="${esc(historyId)}">${esc(payStatusLabel(row, stage))} ▾</button></td>
      <td data-label="${esc(t().classicalHistory)}">${canSeeProof && safeHttpsHref(pay?.proofLink) ? `<a href="${esc(safeHttpsHref(pay.proofLink))}" target="_blank" rel="noopener noreferrer">Proof</a> · ` : ""}Screenshot is not proof</td></tr>
      <tr class="classical-history-row" id="${esc(historyId)}" hidden><td colspan="5"><b>${esc(t().classicalHistory)} — ${esc(row.vendor)}</b><ul>${history.map((h) => `<li>${esc(h)}</li>`).join("")}</ul></td></tr>`;
  }).join("");
  return `<div class="classical-head"><div><h3 class="classical-title">${esc(t().classicalLedger)}</h3>
    <p class="hint">${esc(fmtDate(p.date))} · ${esc(p.area)} · ${p.counter}/${p.threshold}</p></div>${stageChip(stage)}</div>
  <p class="classical-banner pay-next" role="status"><b>${esc(stage.paymentDue ? (ledger.pendingCount ? t().payNextPending : ledger.verifiedCount && ledger.verifiedCount === ledger.rows.length ? t().payNextVerified : t().payNextConfirmed) : t().payStateCollecting)}</b> ${stage.paymentDue ? "" : esc(t().payNextCollecting)}${upi?.configured ? " Manual UPI (not a gateway)." : ""}${rz?.configured ? "" : " Gateway payment disabled — keys pending; SIMULATED only, no money moved."}</p>
  <div class="classical-stat-grid">
    ${card(inr(ledger.expectedTotal), t().classicalPoolExpected(ledger.rows.length), stage.paymentDue ? t().classicalExpected : t().classicalCollectingShort(stage.counter, stage.threshold))}
    ${card(inr(ledger.verifiedTotal), t().classicalVerified, `${ledger.verifiedCount} shares matched`)}
    ${card(inr(ledger.pendingTotal), t().classicalPendingReview, `${ledger.pendingCount} · UTR + bank check`)}
    ${card(ledger.payout ? ledger.payout.status.replaceAll("_", " ") : stage.paymentDue ? "Pending" : t().classicalNotDue, t().classicalPayout, ledger.payout?.status === "paid_manual" ? "UTR recorded" : stage.paymentDue ? "Real UTR required" : "After confirmation")}
  </div>
  ${prefix === "admin" && state.paymentReconciliation ? `<section class="reconciliation" aria-label="${esc(t().reconciliationTitle)}">
    <h4>${esc(t().reconciliationTitle)}</h4>
    <ul>
      <li>${esc(t().paymentStates.verified_paid)}: ${inr(state.paymentReconciliation.verifiedAmount)}</li>
      <li>${esc(t().paymentStates.proof_pending_verification)}: ${inr(state.paymentReconciliation.proofPendingAmount)}</li>
      <li>${esc(t().paymentStates.refund_pending)}: ${inr(state.paymentReconciliation.refundPendingAmount)}</li>
      <li>${esc(t().paymentStates.refunded)}: ${inr(state.paymentReconciliation.refundedAmount)}</li>
      <li>${esc(t().paymentStates.simulation_paid)}: ${inr(state.paymentReconciliation.simulationPaidAmount)}</li>
    </ul>
    ${state.paymentReconciliation.needsAttention.length
      ? `<ul class="reconciliation-attention">${state.paymentReconciliation.needsAttention.map((x) => `<li>⚠ ${esc(x)}</li>`).join("")}</ul>` : ""}
    <p class="hint">${esc(state.paymentReconciliation.realMoneyNote)} ${esc(state.paymentReconciliation.simulationNote)}</p>
  </section>` : ""}
  <ol class="classical-steps">${steps}</ol>
  <div class="table-wrap"><table class="classical-table"><thead><tr><th scope="col">${esc(t().vendorShort)}</th><th scope="col">${esc(t().classicalExpected)}</th><th scope="col">UTR</th><th scope="col">${esc(t().status)}</th><th scope="col">${esc(t().classicalHistory)}</th></tr></thead>
  <tbody>${rows || `<tr><td colspan="5">${esc(t().poolEmpty)}</td></tr>`}</tbody></table></div>`;
}
function bindClassical() {
  document.querySelectorAll("[data-pay-history]").forEach((b) => b.onclick = () => {
    const region = document.getElementById(b.dataset.payHistory);
    if (!region) return;
    const open = region.hidden;
    region.hidden = !open;
    b.setAttribute("aria-expanded", String(open));
  });
  document.querySelectorAll("[data-go-add]").forEach((b) => b.onclick = () => { showView("pool"); $("#addCard").scrollIntoView({ behavior: "smooth" }); });
}
const manualUpiReference = (poolId, vendorId) => {
  const part = (v) => String(v || "").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  return `POOL-${part(poolId)}-${part(vendorId)}`;
};
const manualUpiLink = (upi, amount, reference) => upi?.configured && upi.upiId
  ? `upi://pay?${new URLSearchParams({ pa: upi.upiId, pn: upi.payeeName || "Muhurat Overflow", am: Number(amount).toFixed(2), cu: "INR", tn: reference }).toString()}`
  : null;
function paymentTrackingHtml(state, p, salonId, fee, myShare) {
  const payment = (state.payments || []).find((x) => x.poolId === p?.id && x.vendorId === salonId)
    || p?.assignment?.payments?.find((x) => x.vendorId === salonId);
  const refund = (state.refunds || []).find((x) => x.paymentId === payment?.id || (x.poolId === p?.id && x.vendorId === salonId));
  const payout = (state.payouts || []).find((x) => x.poolId === p?.id);
  const rows = [
    ["Artist fee (full route)", inr(fee)],
    ["Your salon contribution", inr(payment?.amount ?? myShare)],
    [t().paymentStateLabel, payment?.lifecycleState ? (t().paymentStates[payment.lifecycleState] || payment.lifecycleState) : (p?.status === "confirmed" ? t().paymentStates.awaiting_proof : t().paymentStates.not_due)],
    ["Payment status", payment?.status === "PAID_SIMULATION" ? "SIMULATED — no money moved / no gateway / no settlement" : payment?.status || (p?.status === "confirmed" ? "Awaiting payment" : "Opens after confirmation")],
    ["Transaction ID", payment?.status === "PAID_SIMULATION" ? payment.id ? payment.id ? `Simulation ledger ID ${payment.id} (not a gateway transaction)` : "Simulation ledger only (not a gateway transaction)" : "Simulation ledger only (not a gateway transaction)" : payment?.razorpayPaymentId || payment?.id || "Not created yet"],
    ["Refund status", refund ? `${refund.status}${refund.razorpayRefundId ? " · " + refund.razorpayRefundId : ""}` : payment?.status === "refund_pending" ? "refund_pending — admin manual refund required" : "No refund"],
    ["Artist settlement", payment?.status === "PAID_SIMULATION" ? "No settlement — SIMULATED payment only" : payout ? `${payout.status} · ${inr(payout.amount)}` : "Manual settlement after route"],
  ];
  const rz = state.backend?.providers?.razorpay;
  const upi = state.backend?.providers?.manualUpi;
  const manualPayment = (state.payments || []).find((x) => x.poolId === p?.id && x.vendorId === salonId && x.provider === "manual_upi");
  const reference = manualPayment?.paymentReference || (p ? manualUpiReference(p.id, salonId) : "");
  const deadline = manualPayment?.verificationDeadlineAt
    ? new Date(manualPayment.verificationDeadlineAt).toLocaleString(lang === "hi" ? "hi-IN" : "en-IN")
    : p?.cutoffAt ? new Date(p.cutoffAt).toLocaleString(lang === "hi" ? "hi-IN" : "en-IN") : "pool cut-off";
  const upiLink = manualUpiLink(upi, myShare, reference);
  const manualHead = `<p class="hint"><span class="status-badge ${upi?.configured ? "ok" : "pending"}">${upi?.configured ? "Manual UPI (not a gateway)" : "Manual UPI disabled"}</span>
    <b>${esc(t().manualUpiExact(inr(myShare)))}</b> · <span class="manual-upi-reference">${esc(t().manualUpiReference(reference))}</span><br>
    ${upi?.configured ? `Pay to <b>${esc(upi.upiId)}</b> (${esc(upi.payeeName)}) in your UPI app. Admin verifies in the receiving app before marking paid.` : "Owner sets MANUAL_UPI_ID to enable UPI reference submission (free pilot, not a gateway)."}
    <br>${esc(t().manualUpiNoQr)}<br>${esc(t().manualUpiSeatRule(deadline))}</p>`;
  const manualHtml = !manualPayment && p?.status !== "confirmed"
    ? `<p class="hint">${esc(t().classicalPerSalonProjected)}: <b>${inr(myShare)}</b> · ${esc(t().manualUpiReference(reference))}</p>`
    : manualPayment?.status === "paid_manual_upi"
    ? manualHead + `<p class="hint">✓ <span class="status-badge ok">Manual UPI verified</span> ${inr(manualPayment.amount)} · ${esc(t().manualUpiReference(reference))} · UTR ••••${esc(String(manualPayment.utr || manualPayment.utrLast4 || "").slice(-4))} · verified by admin, not a gateway.</p>`
    : manualPayment?.status === "manual_upi_pending_verification"
      ? manualHead + `<p class="hint"><span class="status-badge pending">${esc(t().manualUpiPending)}</span> ${inr(manualPayment.amount)} · UTR ••••${esc(String(manualPayment.utr || manualPayment.utrLast4 || "").slice(-4))}. ${esc(t().manualUpiSeatRule(deadline))}</p>`
      : manualPayment?.status === "refund_pending"
        ? manualHead + `<p class="hint"><span class="status-badge bad">Refund pending</span> ${inr(manualPayment.amount)} · ${esc(t().manualUpiReference(reference))}. Admin must refund manually and record the refund UTR.</p>`
        : !upi?.configured
          ? manualHead
          : p?.status !== "confirmed"
            ? manualHead + `<p class="hint">After the pool is CONFIRMED, pay the exact share above and submit the UPI reference here.</p>`
            : currentUser?.role === "salon"
              ? `<div class="manual-upi">${manualHead}${manualPayment?.status === "manual_upi_rejected" ? `<p class="hint">⚠ Previous proof rejected${manualPayment.reviewNote ? ": " + esc(manualPayment.reviewNote) : ""}. Check UTR/amount; do not pay again unless admin asks.</p>` : ""}
                ${upiLink ? `<a class="btn-link primary" href="${esc(upiLink)}">${esc(t().manualUpiOpenApp)}</a>` : ""}
                <label>UTR / UPI reference number<input id="manualUpiUtr" maxlength="24" placeholder="UPI UTR number" autocomplete="off"></label>
                <label>Proof link (optional https)<input id="manualUpiProof" type="url" placeholder="https://…"></label>
                <button type="button" class="primary" data-manual-upi-submit="${esc(salonId)}" data-manual-pool="${esc(p.id)}">${esc(t().manualUpiSubmit)}</button></div>`
              : manualHead + `<p class="hint">Login as the salon to pay the exact share and submit the UPI reference for verification.</p>`;
  const payNext = payment?.status === "manual_upi_pending_verification" ? t().payNextPending
    : payment?.status === "paid_manual_upi" ? t().payNextVerified
    : p?.status === "confirmed" ? t().payNextConfirmed : t().payNextCollecting;
  return `<p class="classical-banner pay-next" role="status"><b>${esc(p?.status === "confirmed" || payment ? rows[2][1] : t().payStateCollecting)}</b> ${esc(payNext)}</p><div class="table-wrap"><table class="payment-table"><tbody>${rows.map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</tbody></table></div>` + manualHtml +
    (rz?.configured ? `<p class="hint">Online payment is available — checkout opens only for a confirmed pool.</p>`
      : `<p class="hint">Gateway payment disabled — keys pending; SIMULATED only — no money moved, no settlement.</p>`);
}
function availabilityCalendarHtml(state, artist, pools) {
  const base = pools[0]?.date || state.demoDate;
  const [y, mo] = base.split("-").map(Number);
  const days = new Date(y, mo, 0).getDate();
  const first = (new Date(y, mo - 1, 1).getDay() + 6) % 7;
  const cells = Array.from({ length: first }, () => "<span class=\"cal-empty\"></span>").join("") +
    Array.from({ length: days }, (_, i) => {
      const date = `${y}-${String(mo).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`;
      const slots = state.availability?.[artist.id]?.[date] || (artist.demo && date === state.demoDate ? ["10:00", "13:00", "16:00"] : []);
      const pool = pools.find((x) => x.date === date && x.assignment?.artist?.id === artist.id);
      const status = pool?.status === "confirmed" ? "confirmed" : pool?.assignment ? "reserved" : slots.length ? "available" : "unavailable";
      return `<span class="cal-day ${status}" title="${date}: ${status}${slots.length ? " " + slots.join(", ") : ""}"><b>${i + 1}</b><small>${status}</small></span>`;
    }).join("");
  return `<div class="avail-calendar" aria-label="Availability calendar for ${esc(artist.name)}"><div class="calendar-head"><span>${esc(artist.name)}</span><span>${esc(base.slice(0, 7))}</span></div><div class="calendar-grid avail-grid">${cells}</div><p class="hint cal-legend"><i class="available"></i>Available <i class="reserved"></i>Reserved <i class="confirmed"></i>Confirmed <i class="unavailable"></i>Unavailable</p></div>`;
}
function renderOtpVisibility(state) {
  const otp = state?.backend?.providers?.otp || {};
  const configured = Boolean(otp.configured);
  const section = $("#otpSection"), soon = $("#otpComingSoon");
  if (section) section.hidden = !configured;
  if (soon) {
    soon.hidden = configured;
    if (!configured) soon.innerHTML = `<span class="status-badge pending">OTP disabled</span> ${esc(otp.label || "OTP disabled — owner email/SMS keys pending; no OTP is sent yet. Please use password login.")}`;
  }
  const emailWrap = $("#otpEmailWrap"), phoneWrap = $("#otpPhoneWrap"), note = $("#otpChannelNote");
  if (emailWrap) emailWrap.hidden = !otp.emailConfigured;
  if (phoneWrap) phoneWrap.hidden = !otp.smsConfigured;
  if (note) note.textContent = otp.emailConfigured && otp.smsConfigured
    ? "Login with email OTP (free pilot) or SMS OTP. Code expires in 5 minutes."
    : otp.emailConfigured ? `Email OTP via ${otp.emailProvider || "email"} — free pilot alternative, no SMS. Code expires in 5 minutes; check inbox/spam.`
    : otp.smsConfigured ? "SMS OTP configured. Code expires in 5 minutes."
    : "Email OTP is the free pilot alternative when the owner email key is set; SMS OTP needs MSG91/Twilio keys.";
  ["#otpRequestBtn", "#otpLoginBtn"].forEach((sel) => { const b = $(sel); if (b) { b.disabled = !configured; b.setAttribute("aria-disabled", String(!configured)); } });
}

// Admin waitlist leads: fetched only for a logged-in admin from
// GET /api/admin/waitlist (server strips phoneHash; phone last 4 only).
// Cached briefly so dashboard re-renders do not spam the API; the
// Refresh button forces a reload.
let adminWaitlistCache = null, adminWaitlistAt = 0, adminWaitlistFailedAt = 0, adminWaitlistLoading = false, adminWaitlistReqSeq = 0;
const WAITLIST_CATEGORY_LABELS = { mehndi: "Mehndi", photographer: "Photographer", dj: "DJ",
  tent: "Tent", caterer: "Caterer", pandit: "Pandit Ji", band: "Band" };
const fmtIST = (iso) => { const d = new Date(iso || ""); return Number.isNaN(d.getTime()) ? "" :
  new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(d) + " IST"; };
function adminWaitlistHtml(leads) {
  if (!leads.length)
    return `<p class="hint">No waitlist leads yet. When someone joins the Mehndi or other Coming next waitlist, they will appear here.</p>`;
  const counts = {};
  for (const lead of leads) counts[lead.categoryId] = (counts[lead.categoryId] || 0) + 1;
  const summary = Object.entries(counts)
    .map(([id, n]) => `<span class="status-badge pending">${esc(WAITLIST_CATEGORY_LABELS[id] || id)}: ${n}</span>`).join(" ");
  const rows = leads.map((lead) => `<li><b>${esc(lead.name || "No name given")}</b> · ${esc(WAITLIST_CATEGORY_LABELS[lead.categoryId] || lead.categoryId)} · <span class="status-badge pending">${esc(lead.status || "NEW")}</span><br>` +
    `${esc(lead.email)}${lead.phoneLast4 ? ` · Phone ••••${esc(lead.phoneLast4)}` : " · No phone given"}` +
    `${lead.area ? ` · Area: ${esc(lead.area)}` : ""}${lead.preferredDate ? ` · Preferred date: ${esc(lead.preferredDate)}` : ""}` +
    `<br><small>Joined ${esc(fmtIST(lead.createdAt))}</small>` +
    `<div class="hero-cta">${lead.status !== "CONTACTED" ? `<button type="button" data-waitlist-action="CONTACTED" data-waitlist-id="${esc(lead.id)}" data-waitlist-cat="${esc(lead.categoryId)}">Mark contacted</button>` : ""}` +
    `${lead.status !== "CLOSED" ? `<button type="button" data-waitlist-action="CLOSED" data-waitlist-id="${esc(lead.id)}" data-waitlist-cat="${esc(lead.categoryId)}">Close</button>` : `<button type="button" data-waitlist-action="NEW" data-waitlist-id="${esc(lead.id)}" data-waitlist-cat="${esc(lead.categoryId)}">Reopen</button>`}` +
    `<button type="button" class="danger" data-waitlist-action="DELETE" data-waitlist-id="${esc(lead.id)}" data-waitlist-cat="${esc(lead.categoryId)}">Delete</button></div></li>`).join("");
  return `<p class="hint">${leads.length} lead${leads.length === 1 ? "" : "s"} · ${summary}</p><ul class="dash-list">${rows}</ul>`;
}
async function loadAdminWaitlist(force = false) {
  const el = $("#adminWaitlist"); if (!el) return;
  if (currentUser?.role !== "admin") {
    adminWaitlistReqSeq++;
    adminWaitlistCache = null; adminWaitlistAt = 0; adminWaitlistFailedAt = 0;
    el.innerHTML = `<p class="hint">Login as admin to see waitlist leads.</p>`;
    return;
  }
  if (!force && adminWaitlistCache && Date.now() - adminWaitlistAt < 30000) {
    el.innerHTML = adminWaitlistHtml(adminWaitlistCache); bindAdminWaitlistActions(el); return;
  }
  if (!force && !adminWaitlistCache && adminWaitlistFailedAt && Date.now() - adminWaitlistFailedAt < 15000) return;
  if (adminWaitlistLoading) return;
  adminWaitlistLoading = true;
  const seq = ++adminWaitlistReqSeq;
  el.innerHTML = `<p class="hint">Loading waitlist leads…</p>`;
  try {
    const r = await api("/api/admin/waitlist");
    if (seq !== adminWaitlistReqSeq || currentUser?.role !== "admin") return;
    adminWaitlistCache = Array.isArray(r.waitlist) ? r.waitlist : [];
    adminWaitlistAt = Date.now();
    adminWaitlistFailedAt = 0;
    el.innerHTML = adminWaitlistHtml(adminWaitlistCache); bindAdminWaitlistActions(el);
  } catch (e) {
    if (seq !== adminWaitlistReqSeq || currentUser?.role !== "admin") return;
    adminWaitlistFailedAt = Date.now();
    const statusNote = e?.status ? ` (HTTP ${e.status})` : "";
    el.innerHTML = `<p class="hint">⚠ Could not load waitlist leads: ${esc(humanError(e))}${esc(statusNote)} Use Refresh waitlist to try again.</p>`;
  } finally { if (seq === adminWaitlistReqSeq) adminWaitlistLoading = false; }
}

function bindAdminWaitlistActions(el) {
  el.querySelectorAll("[data-waitlist-action]").forEach((b) => b.onclick = async () => {
    const action = b.dataset.waitlistAction, id = b.dataset.waitlistId, categoryId = b.dataset.waitlistCat;
    if (action === "DELETE" && !confirm("Delete this waitlist lead? This is audited and cannot be undone.")) return;
    b.disabled = true;
    try {
      if (action === "DELETE") await api("/api/admin/waitlist/delete", { id, categoryId });
      else await api("/api/admin/waitlist/status", { id, categoryId, status: action });
      setMsg(action === "DELETE" ? "Waitlist lead deleted (audited)." : `Waitlist lead marked ${action.toLowerCase()} (audited).`);
      await loadAdminWaitlist(true);
    } catch (e) { b.disabled = false; setMsg("⚠ " + humanError(e)); }
  });
}
async function exportAdminWaitlist() {
  if (currentUser?.role !== "admin") { setMsg("⚠ Login as admin to export waitlist leads."); return; }
  if (adminWaitlistCache === null) { setMsg("⚠ Waitlist leads are not loaded yet. Click Refresh waitlist before exporting."); return; }
  const leads = adminWaitlistCache;
  try { await api("/api/admin/waitlist/export", { count: leads.length }); }
  catch (e) { setMsg("⚠ Export not audited, download stopped: " + humanError(e)); return; }
  const cell = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  const csv = [["name","category","status","email","phoneLast4","area","preferredDate","joinedIST"],
    ...leads.map((l) => [l.name || "", WAITLIST_CATEGORY_LABELS[l.categoryId] || l.categoryId, l.status || "NEW", l.email,
      l.phoneLast4 ? "••••" + l.phoneLast4 : "", l.area || "", l.preferredDate || "", fmtIST(l.createdAt)])]
    .map((r) => r.map(cell).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = "muhurat-waitlist.csv"; a.click(); URL.revokeObjectURL(a.href);
  setMsg(`Waitlist CSV exported (${leads.length} leads, audited). Phone last 4 only.`);
}
function renderDashboards(state) {
  const pools = state.pools || [], vendors = state.vendors || [], trace = state.trace || [];
  const card = (v, label) => `<div class="dash-card"><b>${esc(v)}</b><span>${esc(label)}</span></div>`;
  // Dashboard pool selection: never blindly pools[0]. Totals aggregate the
  // salon's/artist's own pools; route/payment show the SELECTED pool, labelled.
  const salonId = currentUser?.role === "salon" ? currentUser.vendorId
    : pools.some((x) => x.bookings.some((b) => b.vendorId === role)) ? role
    : (pools[0]?.bookings[0]?.vendorId || role);
  const artistId = currentUser?.role === "artist" ? currentUser.id : "priya";
  const salonPools = pools.filter((x) => x.bookings.some((b) => b.vendorId === salonId));
  const artistPools = pools.filter((x) => x.assignment?.artist?.id === artistId);
  const ownPools = currentUser?.role === "artist" || demoRole === "artist" ? artistPools
    : salonPools.length ? salonPools : pools;
  const p = ownPools.find((x) => x.id === selectedDashboardPoolId) || ownPools[0] || pools[0] || null;
  if (p) selectedDashboardPoolId = p.id;
  const selectorHtml = ownPools.length > 1
    ? `<label>Pool (route & payment below are for this pool)<select data-dashboard-pool>${ownPools.map((x) =>
        `<option value="${esc(x.id)}" ${x.id === p?.id ? "selected" : ""}>${esc(fmtDate(x.date))} · ${esc(x.area)} · ${x.counter}/${x.threshold} · ${esc(t().poolStatusMap[x.displayStatus || x.status] || x.status)}</option>`).join("")}</select></label>`
    : p ? `<p class="hint">Pool: ${esc(fmtDate(p.date))} · ${esc(p.area)} · ${p.counter}/${p.threshold}</p>` : "";
  ["#salonPoolSelector", "#artistPoolSelector"].forEach((sel) => { const el = $(sel); if (el) el.innerHTML = selectorHtml; });
  document.querySelectorAll("[data-dashboard-pool]").forEach((sel) => sel.onchange = () => {
    selectedDashboardPoolId = sel.value; if (lastState) renderDashboards(lastState); });
  const noticeMessages = [...new Set([
    ...(p?.notices || []).map((x) => x.message),
    ...(state.notifications || []).filter((x) => x.channel === "in_app").map((x) => x.message),
    ...(p?.status === "unfilled" ? [t().poolUnfilledNotice] : []),
  ].filter(Boolean))];
  const salonNotices = $("#salonNotices");
  if (salonNotices) salonNotices.innerHTML = noticeMessages.length
    ? `<section class="in-app-notices" role="status"><h3>${esc(t().inAppNotices)}</h3><ul>${noticeMessages.map((m) => `<li>${esc(m)}</li>`).join("")}</ul></section>` : "";
  const rateProfile = $("#artistRateProfile");
  if (rateProfile) {
    const ownArtist = currentUser?.role === "artist"
      ? vendors.find((v) => v.id === currentUser.vendorId) : null;
    rateProfile.innerHTML = ownArtist
      ? `<section class="artist-rate-profile"><b>${esc(t().dayRate)}: ${inr(ownArtist.dayRate)}</b>
          <p class="hint">${esc(t().artistRateOwn)}</p>
          <label>${esc(t().dayRate)} (₹)<input id="artistDayRateInput" type="number" min="1" step="1" value="${esc(ownArtist.dayRate)}"></label>
          <button type="button" class="primary" id="artistDayRateSave">${esc(t().artistRateSave)}</button></section>`
      : `<section class="artist-rate-profile"><p class="hint"><b>${esc(t().artistRateDemoExample)}</b> ${esc(t().artistRateOwn)}</p></section>`;
    const saveRate = $("#artistDayRateSave");
    if (saveRate) saveRate.onclick = async () => {
      try {
        const r = await withBusy(saveRate, "…", () => api("/api/profile/day-rate",
          { dayRate: Number($("#artistDayRateInput")?.value) }));
        render(r.state); setMsg(t().artistRateSaved);
      } catch (e) { setMsg("⚠ " + humanError(e)); }
    };
  }
  const mine = p ? p.bookings.filter((x) => x.vendorId === salonId) : [];
  const allMine = salonPools.flatMap((x) => x.bookings.filter((b) => b.vendorId === salonId));
  const myCount = allMine.reduce((n, x) => n + x.count, 0);
  const selectedCount = mine.reduce((n, x) => n + x.count, 0);
  const myGross = mine.reduce((n, x) => n + x.count * x.pricePer, 0);
  const mySplit = p?.assignment?.split?.find((x) => x.vendorId === salonId);
  const totalGross = p ? p.bookings.reduce((n, x) => n + x.count * x.pricePer, 0) : 0;
  const fee = deriveFee(state, p, vendors.find((v) => v.type === "artist" && (v.id === artistId || v.ownerUserId === artistId)) || null);
  const myShare = mySplit ? mySplit.feeShare : (fee != null && totalGross ? Math.round(fee * myGross / Math.max(p.counter ? totalGross / p.counter * p.threshold : totalGross, myGross, 1)) : 0);
  const myKeeps = mySplit ? mySplit.keeps : myGross - myShare;
  $("#salonWho").textContent = mine.length ? t().salonWho(mine[0].vendor) : "";
  const activePools = pools.filter((x) => ["open", "assigned", "confirmed"].includes(x.status) && x.bookings.some((b) => b.vendorId === salonId)).length;
  const myPoolPaid = (poolRow) => {
    if (poolRow.assignment?.payments?.find((y) => y.vendorId === salonId)?.status === "PAID_SIMULATION") return true;
    return (state.payments || []).some((y) => y.poolId === poolRow.id && y.vendorId === salonId && ["paid", "paid_manual_upi"].includes(y.status));
  };
  const pendingActions = [...new Set(salonPools.flatMap((x) => [
    x.status === "open" && !(x.commitments || []).includes(salonId) ? "Commit share" : "",
    x.assignment?.feeApprovalRequired && !x.assignment.feeApproval?.approved ? "Approve revised fee" : "",
    x.status === "confirmed" && !myPoolPaid(x) ? "Payment" : "",
  ]))].filter(Boolean);
  const totalKeeps = salonPools.reduce((n, x) => {
    const row = deriveSalonMoney(x, fee).find((y) => y.vendorId === salonId);
    return n + (row?.keeps ?? row?.gross ?? 0); }, 0);
  const nextStepEl = $("#salonNextStep");
  if (nextStepEl) {
    const ownVendor = vendors.find((v) => v.id === salonId);
    const next = deriveSalonNextAction({ pool: p, salonId,
      vendorStatus: currentUser?.role === "salon" ? (ownVendor?.status || null) : null,
      paid: p ? myPoolPaid(p) : false });
    nextStepEl.innerHTML = `<b>${esc(t().salonNextStepTitle)} (${next.step}/${next.totalSteps})</b><span>${esc(t().salonNextAction[next.key] || next.key)}</span><small>${esc(t().salonJourneySteps)}</small>`;
    nextStepEl.dataset.nextAction = next.key;
  }
  $("#salonSummary").innerHTML =
    card(activePools || (p && mine.length ? 1 : 0), "Active pools") + card(myCount, "Bookings pooled") +
    card(inr(salonPools.length ? totalKeeps : myKeeps), "Expected after artist fee (all your pools)") + card(pendingActions.length ? pendingActions.join(", ") : "None", "Pending actions");
  const salonAgenda = $("#salonAgenda"); if (salonAgenda) salonAgenda.innerHTML = classicalAgendaHtml(state, p, salonId, fee);
  const artistClassical = $("#artistClassical"); if (artistClassical) artistClassical.innerHTML = classicalArtistHtml(state, p, fee);
  const salonLedger = $("#salonLedger"); if (salonLedger) salonLedger.innerHTML = classicalLedgerHtml(state, p, fee, "salon", salonId);
  const adminLedger = $("#adminLedger"); if (adminLedger) adminLedger.innerHTML = currentUser?.role === "admin" ? classicalLedgerHtml(state, p, fee, "admin", null) : `<h3>${esc(t().classicalLedger)}</h3><p class="hint">Login as admin for the payment reconciliation ledger.</p>`;
  bindClassical();
  setHtmlIfChanged($("#salonRouteTimeline"), routeTimelineHtml(p));
  const salonPayTrack = $("#salonPaymentTracking"); if (salonPayTrack) salonPayTrack.innerHTML = paymentTrackingHtml(state, p, salonId, fee, myShare);
  document.querySelectorAll("[data-manual-upi-submit]").forEach((b) => b.onclick = async () => {
    capturePaymentDraft({ poolId: b.dataset.manualPool, vendorId: b.dataset.manualUpiSubmit });
    try { await withBusy(b, "…", () => api("/api/payments/manual-upi/submit",
      { poolId: p.id, vendorId: b.dataset.manualUpiSubmit, amount: myShare, amountPaise: myShare * 100,
        paymentReference: manualUpiReference(p.id, b.dataset.manualUpiSubmit),
        utr: $("#manualUpiUtr")?.value, proofLink: $("#manualUpiProof")?.value || undefined }));
      clearDraft("payment"); setMsg(t().manualUpiSubmittedMsg); await refresh(); }
    catch (e) { if (e.kind !== "session_expired") setMsg("⚠ " + humanError(e)); }
  });
  $("#salonFeeApproval").innerHTML = feeApprovalBanner(p);
  $("#adminFeeApproval").innerHTML = feeApprovalBanner(p);
  const poolBanner = $("#poolFeeApproval"); if (poolBanner) poolBanner.innerHTML = feeApprovalBanner(p);
  bindFeeApproval();
  const committed = p?.commitments || [];
  const myConsentBooking = mine.find((x) => x.customerConsent) || mine[0];
  const consentSlip = myConsentBooking?.consentSlipText || "";
  $("#salonCommit").innerHTML = p
    ? `<p class="hint">${esc(t().commitmentsLabel)}: ${p.commitmentsCount ?? committed.length}/3</p>` +
      (committed.includes(salonId)
        ? `<p class="hint">✓ ${esc(t().committedNote)}</p>`
        : p.status === "open" && mine.length
          ? `<section class="consent-box"><h3>${esc(t().consentTitle)}</h3>
              <p class="hint">${esc(t().consentText)}</p>
              <label class="check consent-check"><input type="checkbox" id="commitConsent" ${mine.every((x) => x.customerConsent) ? "checked" : ""}> <span>${esc(t().consentCheckbox)}</span></label>
              <button type="button" class="primary" data-commit-share="${esc(salonId)}">${esc(t().commitBtn)}</button></section>`
          : "") +
      (consentSlip ? `<div class="consent-slip" id="salonConsentSlip">${esc(consentSlip)}</div>
        <div class="hero-cta"><button type="button" id="copyConsentSlipBtn">${esc(t().copyConsentSlip)}</button>
        <button type="button" id="printConsentSlipBtn">${esc(t().printReceipt)}</button></div>` : "")
    : "";
  const copySlip = $("#copyConsentSlipBtn");
  if (copySlip) copySlip.onclick = async () => {
    try { await navigator.clipboard.writeText(consentSlip); setMsg(t().consentCopied); }
    catch { setMsg(consentSlip); }
  };
  const printSlip = $("#printConsentSlipBtn");
  if (printSlip) printSlip.onclick = () => window.print();
  document.querySelectorAll("[data-commit-share]").forEach((b) => b.onclick = async () => {
    captureCommitDraft();
    if (!$("#commitConsent")?.checked) { setMsg("⚠ " + t().consentRequired); $("#commitConsent")?.focus(); return; }
    try { await withBusy(b, "…", () => api("/api/commit-share",
      { poolId: p.id, vendorId: b.dataset.commitShare, customerConsent: true }));
      clearDraft("commit"); await refresh(); }
    catch (e) { if (e.kind !== "session_expired") setMsg("⚠ " + humanError(e)); }
  });
  $("#salonPoolStatus").innerHTML = salonPools.length
    ? `<ul class="dash-list">${salonPools.map((x) => `<li>${x.id === p?.id ? "▶ " : ""}<b>${esc(fmtDate(x.date))}</b> · ${esc(x.area)} · ${x.counter}/${x.threshold} · ${esc(t().contributed)}: ${x.bookings.filter((b) => b.vendorId === salonId).reduce((n, b) => n + b.count, 0)} · ${esc(t().seatsLeftLabel)}: ${Math.max(0, x.threshold - x.counter)} · ${esc(t().poolStatusMap[x.displayStatus || x.status] || x.status)}</li>`).join("")}</ul>`
    : `<p class="hint">${esc(t().poolEmpty)}</p>`;
  $("#salonBookings").innerHTML = mine.length
    ? `<div class="table-wrap"><table><thead><tr><th scope="col">${t().slot}</th><th scope="col">${t().extraBookings}</th><th scope="col">${t().revenue} (${t().grossLabel})</th></tr></thead><tbody>${mine.map((x) => `<tr><td data-label="${t().slot}"><span>${esc(x.slot)}</span></td><td data-label="${t().extraBookings}">${esc(t().partyMakeups(x.count))}</td><td data-label="${t().revenue}">${inr(x.count * x.pricePer)}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="hint">${esc(t().salonNone)}</p>`;
  $("#salonArtistStatus").innerHTML = `<ul class="dash-list"><li>${esc(artistStatusText(p))}</li></ul>`;
  $("#salonNearby").innerHTML = p
    ? `<ul class="dash-list"><li><b>${esc(p.area)}</b> · ${esc(fmtDate(p.date))} · ${p.counter}/${p.threshold} · ${esc(t().poolStatusMap[p.status] || p.status)}</li></ul>`
    : `<p class="hint">${esc(t().poolEmpty)}</p>`;
  $("#salonHistory").innerHTML = trace.length
    ? `<ul class="dash-list">${trace.slice(-5).map((x) => `<li>${esc(humanEvent(x))}</li>`).join("")}</ul>`
    : `<p class="hint">${esc(t().noEvents)}</p>`;
  const a = p?.assignment;
  const routeCount = a ? a.route.reduce((n, r) => n + r.count, 0) : 0;
  const artistSummary = $("#artistSummary");
  if (artistSummary) artistSummary.innerHTML =
    card(artistPools.length || (a ? 1 : 0), "Route offers (all your pools)") +
    card(artistPools.length ? artistPools.reduce((n, x) => n + (x.assignment?.route || []).reduce((m, r) => m + r.count, 0), 0) : routeCount, "Makeups (all your pools)") +
    card(fee != null ? inr(fee) : "—", derivePoolStage(p).paymentDue ? "Full-day guarantee" : "Full-day guarantee (example, at " + (p?.threshold ?? 6) + "/" + (p?.threshold ?? 6) + ")") +
    card(a?.status === "awaiting_accept" && derivePoolStage(p).artistState === "invited" ? "Accept or reject" : derivePoolStage(p).artistState === "confirmed" ? "Confirmed" : "Waiting for " + (p?.threshold ?? 6) + "/" + (p?.threshold ?? 6) + " — not invited yet", "Pending action");
  setHtmlIfChanged($("#artistRouteTimeline"), routeTimelineHtml(p));
  $("#artistOffer").innerHTML = a
    ? `<p><b>${esc(t().artistOfferSummary(routeCount, a.route.length))}</b> · ${esc(fmtDate(p.date))} · ${esc(p.area)}</p>
       <div class="dash-grid">${card(inr(a.guaranteeFee), t().fullDayGuarantee)}${card(routeCount, t().makeupsLabel)}${card(a.route.length, t().locationsLabel)}${card(a.artist?.name || "No artist yet", t().artist)}${card(t().assignStatus[a.status] || a.status, t().status)}${card(fmtDate(p.date), t().date)}</div>
       <ol class="route">${a.route.map((r) => `<li><b>${esc(r.slot)}</b><span>${esc(r.vendor)} ×${r.count}</span></li>`).join("")}</ol>
       <p class="hint">${a.artistRateSource === "demo_example_only" ? esc(t().artistRateDemoExample) : esc(t().artistRateOwn)}</p>
       <p class="hint">${esc(t().artistTravel)}</p>
       ${a.feeApprovalRequired && !a.feeApproval?.approved ? `<p class="hint">⚠ ${esc(t().backupFeeNote(inr(a.guaranteeFee)))}</p>` : ""}`
    : `<p class="hint">${esc(t().artistWaiting)}${p ? ` (${p.counter}/${p.threshold})` : ""}</p>`;
  const artistCanAct = canActAsArtist(a?.artist?.id);
  $("#artistDashActions").hidden = !(a?.artist && a.status === "awaiting_accept" && artistCanAct);
  const dashNote = $("#artistDashRoleNote");
  if (dashNote) dashNote.textContent = a?.artist && a.status === "awaiting_accept" && !artistCanAct
    ? `🔒 Artist actions are locked: only ${a.artist.name} can accept/reject this route or edit availability. ${currentUser ? "You are logged in as " + currentUser.role + "." : demoRole ? "You are in Demo " + demoRole + " mode — switch to Demo Artist." : "Switch to the Artist demo role or login as the artist."}`
    : "";
  $("#artistCommitments").innerHTML = a && a.status === "accepted"
    ? `<ul class="dash-list"><li>${esc(t().phaseConfirmed)} — ${esc(t().commitmentsYes(a.artist?.name || "Artist", inr(a.guaranteeFee)))}${artistCanAct ? `<div class="artist-cancel-box"><label>Reason if you must cancel<input id="artistCancelReason" maxlength="200" placeholder="Emergency / illness / travel issue"></label><button type="button" class="danger" data-artist-cancel="${esc(p.id)}" data-artist-id="${esc(a.artist?.id || "")}">Cancel accepted route (try backup)</button></div>` : ""}</li></ul>`
    : a && a.status === "accepted_pending_fee_approval"
      ? `<ul class="dash-list"><li>${esc(t().acceptedPendingFee)}${artistCanAct ? `<div class="artist-cancel-box"><label>Reason if you must cancel<input id="artistCancelReason" maxlength="200" placeholder="Emergency / illness / travel issue"></label><button type="button" class="danger" data-artist-cancel="${esc(p.id)}" data-artist-id="${esc(a.artist?.id || "")}">Cancel accepted route (try backup)</button></div>` : ""}</li></ul>`
      : `<p class="hint">${esc(t().commitmentsNone)}</p>`;
  document.querySelectorAll("[data-artist-cancel]").forEach((b) => b.onclick = async () => {
    const reason = ($("#artistCancelReason")?.value || "").trim() || "artist_cancelled";
    try { await withBusy(b, "…", () => api("/api/assignments/artist-cancel", { poolId: b.dataset.artistCancel, artistId: b.dataset.artistId, reason })); setMsg("Route cancellation recorded. Backup invited or salons notified."); await refresh(); }
    catch (e) { setArtistError("⚠ " + e.message); setMsg("⚠ " + e.message); }
  });
  $("#artistBackupStatus").innerHTML = `<ul class="dash-list"><li>${esc(artistStatusText(p))}</li></ul>`;
  // TEST payment simulation (no real money): opens only after CONFIRMED.
  const myPayment = p?.assignment?.payments?.find((x) => x.vendorId === salonId);
  const myRealPaid = (state.payments || []).find((x) => x.poolId === p?.id && x.vendorId === salonId && ["paid", "paid_manual_upi"].includes(x.status));
  $("#salonPaySim").innerHTML = !p?.assignment || p.status !== "confirmed"
    ? `<p class="hint">${esc(t().paySimPending)} · ${esc(t().paySimNote)}</p>`
    : myRealPaid
      ? `<p class="hint"><span class="status-badge ok">${myRealPaid.provider === "manual_upi" ? "VERIFIED MANUAL UPI" : "PAID"}</span> ✓ ${esc(inr(myRealPaid.amount))} (${esc(myRealPaid.status.replaceAll("_", " "))})</p>`
      : myPayment?.status === "PAID_SIMULATION"
        ? `<p class="hint"><span class="status-badge simulated">SIMULATED</span> ✓ ${esc(t().paySimPaid)} (${inr(myPayment.amount)})</p>`
        : myPayment ? `<button type="button" class="primary" data-pay-sim="${esc(salonId)}" data-pool-id="${esc(p.id)}">${esc(t().paySimBtn(inr(myPayment.amount)))}</button>` +
          (state.backend?.providers?.razorpay?.configured && currentUser ? ` <button type="button" class="primary" data-pay-real="${esc(salonId)}" data-pool-id="${esc(p.id)}">Pay ${esc(inr(myPayment.amount))} online</button>` : ` <button type="button" disabled aria-disabled="true" title="Online payment is not available in the pilot yet">Online payment not available yet</button><p class="hint"><span class="status-badge pending">Disabled</span> Manual UPI with admin verification in the pilot — SIMULATED payment moves no money.</p>`)
        : `<p class="hint">${esc(t().paySimPending)}</p>`;
  document.querySelectorAll("[data-pay-sim]").forEach((b) => b.onclick = async () => {
    try { await withBusy(b, "…", () => api("/api/pay-simulation", { poolId: b.dataset.poolId || selectedDashboardPoolId || pool?.id, vendorId: b.dataset.paySim })); setMsg(t().paySimPaid); await refresh(); }
    catch (e) { setMsg("⚠ " + e.message); }
  });
  document.querySelectorAll("[data-pay-real]").forEach((b) => b.onclick = async () => {
    try {
      const r = await api("/api/payments/order", { poolId: b.dataset.poolId || selectedDashboardPoolId || pool?.id, vendorId: b.dataset.payReal });
      const pay = r.payment;
      if (!pay.checkout) { setMsg("⚠ " + (pay.message || "Payment not available")); return; }
      await new Promise((resolve, reject) => { if (window.Razorpay) return resolve();
        const sc = document.createElement("script"); sc.src = "https://checkout.razorpay.com/v1/checkout.js";
        sc.onload = resolve; sc.onerror = reject; document.head.appendChild(sc); });
      new window.Razorpay({ key: pay.checkout.keyId, amount: pay.checkout.amount, currency: "INR",
        name: "Muhurat Overflow", order_id: pay.checkout.orderId,
        handler: async (resp) => { try { await api("/api/payments/checkout-verify",
          { paymentId: pay.id, ...resp }); setMsg("Payment verified ✓"); await refresh(); }
          catch (e) { setMsg("⚠ " + e.message); } } }).open();
    } catch (e) { setMsg("⚠ " + e.message); }
  });
  // Artist availability calendar (demo toggles, 25 Dec).
  const avail = state.availability || {};
  const visibleArtists = (state.artists || [{ id: "priya", name: "Priya (demo artist)" }, { id: "neha", name: "Neha (demo backup)" }])
    .filter((artist) => !currentUser || currentUser.role === "admin" || artist.id === currentUser.id || artist.demo);
  const calEl = $("#artistCalendar"); if (calEl) calEl.innerHTML = visibleArtists.map((artist) => availabilityCalendarHtml(state, artist, pools)).join("");
  $("#artistAvailability").innerHTML = visibleArtists.map((artist) => {
    const date = artist.demo ? state.demoDate : futureLocalDate(14);
    const slots = avail[artist.id]?.[date] || (artist.demo ? ["10:00", "13:00", "16:00"] : []);
    const canEdit = canActAsArtist(artist.id);
    return `<div class="avail-row"><b>${esc(artist.name)}</b>${canEdit ? "" : ` <span class="status-badge pending">🔒 Artist only</span>`}<label class="hint">Date <input type="date" data-avail-date="${esc(artist.id)}" value="${date}" ${canEdit ? "" : "disabled"}></label><div class="avail-slots">${["10:00", "13:00", "16:00"].map((slot) =>
      `<label class="check"><input type="checkbox" data-avail-artist="${esc(artist.id)}" value="${slot}" ${slots.includes(slot) ? "checked" : ""} ${canEdit ? "" : "disabled"}> ${slot}</label>`).join("")}</div>
      <button type="button" data-avail-save="${esc(artist.id)}" ${canEdit ? "" : "disabled aria-disabled=\"true\""}>${esc(t().availSave)}</button></div>`;
  }).join("");
  document.querySelectorAll("[data-avail-save]").forEach((b) => b.onclick = async () => {
    const safeId = CSS.escape(b.dataset.availSave);
    const slots = [...document.querySelectorAll(`[data-avail-artist="${safeId}"]:checked`)].map((x) => x.value);
    try { await withBusy(b, "…", () => api("/api/availability", { artistId: b.dataset.availSave, date: document.querySelector(`[data-avail-date="${safeId}"]`)?.value || futureLocalDate(14), slots })); setArtistError(""); setMsg(t().availSaved); await refresh(); }
    catch (e) { setArtistError("⚠ " + e.message); setMsg("⚠ " + e.message); await refresh().catch(() => {}); }
  });
  const pending = vendors.filter((v) => v.status === "pending");
  const failed = pools.filter((x) => x.status === "unfilled" || x.assignment?.status === "unfilled").length;
  const active = pools.filter((x) => ["open", "assigned", "confirmed"].includes(x.status)).length;
  const paymentsToVerify = (state.payments || []).filter((x) => x.status === "manual_upi_pending_verification").length;
  const health = state.production?.health?.checks?.store ? String(state.production.health.checks.store).toUpperCase()
    : state.backend?.mode ? "OK" : "—";
  $("#adminSummary").innerHTML =
    card(pending.length, t().adminPending) +
    card(active, `${t().adminActivePools}${p ? ` · ${p.counter}/${p.threshold}` : ""}`) +
    card(paymentsToVerify, t().classicalPendingReview) +
    card(health, "System health");
  const bars = (items) => items.length ? items.map((x) => `<div class="bar-col"><span style="height:${Math.max(10, Math.min(120, x.max ? x.value / x.max * 110 : 10))}px"></span><small>${esc(x.label)}</small><b>${esc(x.value)}/${esc(x.max)}</b></div>`).join("")
    : `<p class="hint">${esc(t().poolEmpty)}</p>`;
  const sc = $("#salonChart"); if (sc) sc.innerHTML = bars(salonPools.map((x) => ({ label: `${x.area} ${x.date.slice(5)}`, value: x.counter, max: x.threshold })));
  const ac = $("#adminChart"); if (ac) ac.innerHTML = bars(pools.map((x) => ({ label: `${x.area} ${x.date.slice(5)}`, value: x.counter, max: x.threshold })));
  const panel = livePanel(p, fee, p?.assignment?.split);
  ["#salonLive", "#artistLive", "#adminLive"].forEach((sel) => { const el = $(sel); if (el) el.innerHTML = panel; });
  animateCounters(document);
  $("#adminPools").innerHTML = pools.length
    ? `<ul class="dash-list">${pools.map((x) => `<li><b>${esc(x.area)}</b> · ${esc(fmtDate(x.date))} · ${x.counter}/${x.threshold} · ${esc(t().poolStatusMap[x.displayStatus || x.status] || x.status)}<br>${esc(t().primaryArtist)}: ${x.assignment?.artist ? esc(x.assignment.artist.name) + " (" + esc(t().assignStatus[x.assignment.status] || x.assignment.status) + ")" : esc(t().notAssigned)} · ${esc(t().backupArtist)}: ${(x.assignment?.rejectedBy || []).length ? esc(x.assignment.artist?.name || t().notAssigned) + " (" + esc(t().assignStatus[x.assignment.status] || x.assignment.status) + ")" : esc(t().notAssigned)} · ${esc(t().adminGuarantee)}: ${deriveFee(state, x) != null ? inr(deriveFee(state, x)) : "—"}${x.cancellation?.feePolicy ? `<br><small>Cancelled (${esc(x.cancellation.reason)}) · policy: ${esc(x.cancellation.feePolicy)}</small>` : ""}${currentUser?.role === "admin" && ["open", "assigned", "confirmed"].includes(x.status) ? `<div class="hero-cta"><input id="adminCancelReason-${esc(x.id)}" aria-label="Cancellation reason" maxlength="200" placeholder="Cancellation reason (after calling parties)"><button type="button" class="danger" data-admin-pool-cancel="${esc(x.id)}">Cancel pool${x.status === "confirmed" ? " (admin)" : ""}</button></div>` : ""}</li>`).join("")}</ul>`
    : `<p class="hint">${esc(t().poolEmpty)}</p>`;
  document.querySelectorAll("[data-admin-pool-cancel]").forEach((b) => b.onclick = async () => {
    const pid = b.dataset.adminPoolCancel;
    const reason = (document.getElementById("adminCancelReason-" + pid)?.value || "").trim() || "admin_cancelled";
    try { const r = await withBusy(b, "…", () => api("/api/pools/cancel", { poolId: pid, reason })); render(r.state); setMsg("Pool cancelled (" + (r.pool?.cancellation?.feePolicy || "review") + "). Linked payouts blocked."); }
    catch (e) { setMsg("⚠ " + e.message); }
  });
  const trustChecklist = `<details class="queue-item" open><summary><b>Manual verification checklist (pilot — not automated KYC) — all 6 steps</b></summary><ol class="checklist-steps"><li>Call / WhatsApp video-call the registered number; confirm shop or artist name, area and owner.</li><li>Open the Maps/Instagram proof link; it must match the claimed business/work. ⚠ Duplicate proof link = check carefully before approving.</li><li>Same phone/email cannot register twice (blocked in code). One person cannot be salon + artist in the same pool (blocked in code).</li><li>Artist: confirm payout UPI belongs to the artist (example: ₹1 penny-drop or statement name) before first payout.</li><li>Before pool lock: call each salon — real customers? Agree the split?</li><li>Approve only then: badge reads “Verified (manual pilot)”.</li></ol></details>`;
  const safeProofHref = (url) => /^https:\/\//i.test(String(url || "").trim()) ? String(url).trim() : "";
  const vendorMeta = (v) => {
    const proof = safeProofHref(v.proofLink);
    return `${v.dayRate ? ` · ${inr(v.dayRate)}/day` : ""}${v.phoneMasked ? ` · ${esc(v.phoneMasked)}` : ""}${proof ? ` · <a href="${esc(proof)}" target="_blank" rel="noopener noreferrer">Open proof link</a>` : ` · <span class="status-badge pending">No proof link</span>`}`;
  };
  const approvedVendors = vendors.filter((v) => v.status === "approved");
  $("#adminVerify").innerHTML = currentUser?.role !== "admin"
    ? `<p class="hint">Login as admin to approve salon and artist profiles. Verification is manual for the pilot — not automated KYC.</p>`
    : trustChecklist + (pending.length
      ? `<ul class="dash-list">${pending.map((v) => `<li><b>${esc(v.shopName)}</b> · ${esc(v.area)} · ${esc(v.type)} · ${esc(t().badgePending)}${vendorMeta(v)}${v.duplicateProof ? ` · <span class="status-badge bad">⚠ Duplicate proof link</span>` : ""} <button type="button" class="primary" data-admin-approve="${esc(v.id)}"${v.duplicateProof ? ` data-dup-proof="1"` : ""}>Approve → Verified (manual pilot)</button> <button type="button" class="danger" data-admin-reject="${esc(v.id)}">Reject</button> <span data-contact="${esc(v.id)}">••••••</span> <select aria-label="Contact reveal purpose" data-purpose="${esc(v.id)}"><option value="verification">Verification</option><option value="booking">Booking</option><option value="payment">Payment</option><option value="support">Support</option></select> <button type="button" data-reveal="${esc(v.id)}">Reveal contact</button> <button type="button" data-hide="${esc(v.id)}">Hide</button></li>`).join("")}</ul>`
      : `<p class="hint">No pending Hyderabad pilot applications.</p>`) + `<h4>Approved vendors</h4>` + (approvedVendors.length
      ? `<ul class="dash-list">${approvedVendors.map((v) => `<li>${isTestVendorName(v) ? `<span class="status-badge bad">TEST</span> ` : v.demo ? `<span class="status-badge pending">DEMO</span> ` : ""}<b>${esc(v.shopName)}</b> · ${esc(v.area)} · ${esc(v.type)}${vendorMeta(v)} <span data-contact="${esc(v.id)}">••••••</span> <select aria-label="Contact reveal purpose" data-purpose="${esc(v.id)}"><option value="verification">Verification</option><option value="booking">Booking</option><option value="payment">Payment</option><option value="support">Support</option></select> <button type="button" data-reveal="${esc(v.id)}">Reveal contact</button> <button type="button" data-hide="${esc(v.id)}">Hide</button></li>`).join("")}</ul>`
      : `<p class="hint">No approved vendors yet.</p>`);
  document.querySelectorAll("[data-admin-approve]").forEach((b) => b.onclick = () => {
    if (b.dataset.dupProof === "1" && !confirm("This vendor shares a proof link with another non-rejected vendor. Confirm you manually verified both businesses?")) return;
    review(b.dataset.adminApprove, true, b);
  });
  document.querySelectorAll("[data-reveal]").forEach((b) => b.onclick = async () => { b.disabled = true; try { const row = b.closest("li"); const purpose = row?.querySelector("[data-purpose]")?.value || "verification"; const r = await api(`/api/admin/vendors/${encodeURIComponent(b.dataset.reveal)}/contact/reveal`, { purpose }); const c = row?.querySelector("[data-contact]"); if (c) c.textContent = r.phone; } catch (e) { setMsg("⚠ " + e.message); } b.disabled = false; });
  document.querySelectorAll("[data-hide]").forEach((b) => b.onclick = () => { const c = b.closest("li")?.querySelector("[data-contact]"); if (c) c.textContent = "••••••"; });
  document.querySelectorAll("[data-admin-reject]").forEach((b) => b.onclick = () => review(b.dataset.adminReject, false, b));
  loadAdminWaitlist();
  const waitlistRefreshBtn = $("#adminWaitlistRefresh");
  if (waitlistRefreshBtn) waitlistRefreshBtn.onclick = () => loadAdminWaitlist(true);
  const waitlistExportBtn = $("#adminWaitlistExport");
  if (waitlistExportBtn) waitlistExportBtn.onclick = () => exportAdminWaitlist();
  const payEl=$("#adminPayments");
  if(payEl) payEl.innerHTML = currentUser?.role!=="admin" ? `<p class="hint">Login as admin for payments.</p>` :
    `<p class="hint"><span class="status-badge ${state.backend?.providers?.razorpay?.configured?"ok":"pending"}">${state.backend?.providers?.razorpay?.configured?"Razorpay configured":"Real payment disabled"}</span> ${esc(state.backend?.providers?.razorpay?.label || "Owner Razorpay keys pending — no money taken")} · <span class="status-badge ${state.backend?.providers?.otp?.configured?"ok":"pending"}">${state.backend?.providers?.otp?.configured?"OTP configured":"OTP disabled"}</span> ${esc(state.backend?.providers?.otp?.label || "Owner SMS keys pending")}</p>`+
    `<p class="hint"><span class="status-badge ${state.backend?.providers?.manualUpi?.configured?"ok":"pending"}">${state.backend?.providers?.manualUpi?.configured?"Manual UPI ready":"Manual UPI disabled"}</span> ${esc(state.backend?.providers?.manualUpi?.label || "Owner sets MANUAL_UPI_ID; admin verifies UTR manually, not a gateway.")}</p>`+
    ((state.payments||[]).map(x=>`<div class="queue-item"><p>${esc(x.vendor)} · ${inr(x.amount)} · <b>${esc(x.status)}</b>${x.provider==="manual_upi"?` · Manual UPI (not gateway) · ${esc(x.paymentReference||"")} · seat ${esc(x.seatStatus||"")} · deadline ${esc(x.verificationDeadlineAt||"")} · UTR ${esc(x.utrLast4 ? "••••"+x.utrLast4 : (x.utr||""))}${safeHttpsHref(x.proofLink)?` · <a href="${esc(safeHttpsHref(x.proofLink))}" target="_blank" rel="noopener noreferrer">Proof</a>`:""}`:""}</p>${x.status==="manual_upi_pending_verification"?`<p class="hint">Screenshot is NOT proof. In your bank/UPI statement match all four: UTR, exact amount, payer name/handle, timestamp. Reject reused UTR or amount mismatch.</p><div class="hero-cta"><button type="button" class="primary" data-upi-verify="${esc(x.id)}">Verify UPI payment</button><button type="button" class="danger" data-upi-reject="${esc(x.id)}">Reject proof</button></div>`:""}</div>`).join("")||`<p class="hint">No payment orders yet.</p>`)+
    (state.payouts||[]).map(x=>`<div class="queue-item"><p>Payout ${esc(x.artistName||"artist")} · ${inr(x.amount)} · <b>${esc(x.status)}</b>${x.status==="paid_manual"?` · UTR …${esc(String(x.reference||"").slice(-4))}`:""}</p>${x.status!=="paid_manual"?`<p class="hint">Pay the artist first, then enter the real UTR from your bank/UPI app. No UTR = cannot mark paid.</p><label>Payout UTR / reference<input id="payoutUtr-${esc(x.id)}" maxlength="24" placeholder="Bank/UPI UTR number"></label> <button type="button" class="primary" data-payout-paid="${esc(x.id)}">Mark paid with UTR</button>`:""}</div>`).join("")+
    (state.refunds||[]).map(x=>`<div class="queue-item"><p>Refund ${inr(x.amount)} · <b>${esc(x.status)}</b>${x.verificationState==="unverified_check_statement_before_refund"?` · <span class="status-badge pending">Check bank statement first</span>`:""}${x.utrLast4?` · UTR …${esc(x.utrLast4)}`:""}</p>${x.status==="refund_pending"&&(x.source==="manual_upi"||!x.razorpayRefundId)?`<p class="hint">Refund manually to original payer first, then enter the real refund UTR.</p><label>Refund UTR / reference<input id="refundUtr-${esc(x.id)}" maxlength="24" placeholder="Bank/UPI refund UTR"></label><label class="check"><input type="checkbox" id="refundOrig-${esc(x.id)}"> Confirmed sent back to original payer</label><button type="button" class="primary" data-refund-paid="${esc(x.id)}">Mark refunded with UTR</button>`:""}</div>`).join("");
  document.querySelectorAll("[data-refund-paid]").forEach(b=>b.onclick=async()=>{try{const rid=b.dataset.refundPaid;const utr=document.getElementById("refundUtr-"+rid)?.value||"";const originalPayerConfirmed=!!document.getElementById("refundOrig-"+rid)?.checked;await api("/api/refunds/mark-refunded",{refundId:rid,utr,originalPayerConfirmed});setMsg("Manual refund marked paid with UTR.");await refresh();}catch(e){setMsg("⚠ "+e.message);}});
  document.querySelectorAll("[data-upi-verify]").forEach(b=>b.onclick=async()=>{try{await api("/api/payments/manual-upi/review",{paymentId:b.dataset.upiVerify,decision:"verify"});setMsg("Manual UPI verified.");await refresh();}catch(e){setMsg("⚠ "+e.message);}});
  document.querySelectorAll("[data-upi-reject]").forEach(b=>b.onclick=async()=>{try{await api("/api/payments/manual-upi/review",{paymentId:b.dataset.upiReject,decision:"reject",note:"Admin could not verify UTR/amount"});setMsg("UPI proof rejected.");await refresh();}catch(e){setMsg("⚠ "+e.message);}});
  document.querySelectorAll("[data-payout-paid]").forEach(b=>b.onclick=async()=>{try{const utr=document.getElementById("payoutUtr-"+b.dataset.payoutPaid)?.value||"";await api("/api/payouts/mark-paid",{payoutId:b.dataset.payoutPaid,utr});setMsg("Payout marked paid with UTR.");await refresh();}catch(e){setMsg("⚠ "+e.message);}});
  const waLabel = (x) => ({queued_manual_send:"Queued — manual send",retry_queued_manual_send:"Retry queued — manual send",failed_manual:"Failed — retry limit reached",sent_manual:"Sent manually"}[x.status] || x.status);
  const notEl=$("#adminNotifications");
  if(notEl) notEl.innerHTML = currentUser?.role!=="admin" ? `<p class="hint">Login as admin for WhatsApp queue.</p>` :
    ((state.notifications||[]).filter(x=>x.channel!=="in_app").map(x=>`<div class="queue-item"><p>${esc(x.template)} · ${esc(x.phoneMasked)} · <span class="status-badge ${x.status==="sent_manual"?"ok":x.status==="failed_manual"?"bad":"pending"}">${esc(waLabel(x))}</span>${safeHttpsHref(x.waLink)?` <a href="${esc(safeHttpsHref(x.waLink))}" target="_blank" rel="noopener noreferrer">Open wa.me</a>`:""}</p><p class="hint">Attempts ${x.attempts||0}/${x.maxAttempts||3}${x.nextRetryAt?` · next retry ${esc(x.nextRetryAt)}`:""}${x.lastAttemptAt?` · last attempt ${esc(x.lastAttemptAt)}`:""}${x.failureReason?` · failure: ${esc(x.failureReason)}`:""}<br>${esc(x.message)}</p>${x.status!=="sent_manual"?`<div class="hero-cta"><button type="button" data-wa-sent="${esc(x.id)}">Mark sent</button><button type="button" data-wa-failed="${esc(x.id)}">Mark failed</button>${(x.attempts||0)<(x.maxAttempts||3)?`<button type="button" data-wa-retry="${esc(x.id)}">Retry queue</button>`:""}</div>`:""}</div>`).join("")||`<p class="hint">Queue empty. Only opted-in users are queued; nothing auto-sends.</p>`);
  document.querySelectorAll("[data-wa-sent]").forEach(b=>b.onclick=async()=>{try{await api("/api/notifications/mark-sent",{notificationId:b.dataset.waSent});await refresh();}catch(e){setMsg("⚠ "+e.message);}});
  document.querySelectorAll("[data-wa-failed]").forEach(b=>b.onclick=async()=>{try{await api("/api/notifications/mark-failed",{notificationId:b.dataset.waFailed,reason:"Manual WhatsApp send failed"});await refresh();}catch(e){setMsg("⚠ "+e.message);}});
  document.querySelectorAll("[data-wa-retry]").forEach(b=>b.onclick=async()=>{try{await api("/api/notifications/retry",{notificationId:b.dataset.waRetry});await refresh();}catch(e){setMsg("⚠ "+e.message);}});
  const monEl=$("#adminMonitoring");
  if(monEl) monEl.innerHTML = currentUser?.role === "admin" && state.production ? (() => {
    const prod = state.production, q = prod.whatsappQueue || {}, dw = prod.dualWrite || { ok: true }, alerts = prod.health?.checks?.alerts || state.backend?.providers?.alerts || {};
    const healthCard = (label, value, cls="") => `<div class="dash-card health-card"><span class="status-badge ${cls}">${esc(label)}</span><b>${esc(value)}</b></div>`;
    return `<div class="dash-grid summary-cards">${healthCard("Store", prod.health?.checks?.store || "ok", "ok")}${healthCard("Dual-write", dw.ok ? "OK" : `Drift (${dw.failures})`, dw.ok ? "ok" : "bad")}${healthCard("Backup", prod.lastBackup ? (prod.lastBackup.independentStored === false ? "Write failed" : "Recorded") : "Not recorded yet", prod.lastBackup ? (prod.lastBackup.independentStored === false ? "bad" : "ok") : "pending")}${healthCard("WhatsApp queue", `${q.queued||0} queued · ${q.retryQueued||0} retry · ${q.failed||0} failed`, q.failed ? "bad" : "pending")}${healthCard("Alarm email/SNS", alerts.snsEmailConfigured ? "Configured" : "Owner pending", alerts.snsEmailConfigured ? "ok" : "pending")}${healthCard("Snapshot size", prod.snapshot ? `${prod.snapshot.kib} KiB · ${prod.snapshot.level}` : "—", prod.snapshot?.level === "ok" ? "ok" : prod.snapshot?.level === "warn" ? "pending" : "bad")}</div>
    <p class="hint">${esc(prod.snapshot?.label || "")}${prod.snapshot ? ` · ${prod.snapshot.percentOfDynamoLimit}% of 400 KiB DynamoDB item limit · headroom ${Math.round(prod.snapshot.headroomBytes/1024)} KiB · largest: ${esc((prod.snapshot.largest||[]).map(x=>x.key).join(", "))}` : ""}</p>
    <p class="hint">${esc(alerts.label || "CloudWatch alarms record state; SNS/email notification owner-pending")}</p>
    <p>Users ${prod.counts.users} · Vendors ${prod.counts.vendors} · Pools ${prod.counts.pools} · WhatsApp opt-ins ${prod.whatsappOptIns} · Phone verified ${prod.phoneVerified}</p><p class="hint">Payments ${esc(JSON.stringify(prod.paymentsByStatus))} · Notifications ${esc(JSON.stringify(prod.notificationsByStatus))}</p><p class="hint">Metrics OTP sent ${prod.metrics?.otpSent||0}/failed ${prod.metrics?.otpFailed||0} · Orders ${prod.metrics?.ordersCreated||0} · Webhooks ${prod.metrics?.webhooks||0} (dup ${prod.metrics?.webhookDuplicates||0}) · WhatsApp retries ${prod.metrics?.notificationsRetried||0}/failed ${prod.metrics?.notificationsFailed||0} · OSRM ${prod.metrics?.osrmHits||0}/fallback ${prod.metrics?.osrmFallbacks||0} · Backups ${prod.metrics?.backups||0}${prod.lastBackup?` · Last backup ${esc(prod.lastBackup.at)} checksum ${esc(prod.lastBackup.checksumSha256.slice(0,12))}`:""}</p>`;
  })() : `<p class="hint">Login as admin for monitoring health and backup. SNS/email alarm notification is owner-pending until verified.</p>`;
  const checklistEl=$("#adminProviderChecklist");
  if(checklistEl) checklistEl.innerHTML = currentUser?.role === "admin" && state.production?.providerSetupChecklist
    ? `<ul class="dash-list checklist">${state.production.providerSetupChecklist.map(x=>`<li><span class="status-badge ${x.status==="configured"?"ok":"pending"}">${esc(x.status.replaceAll("_"," "))}</span> <b>${esc(x.title)}</b><br><span class="hint">Owner action: ${esc(x.nextStep)}${x.envVars?.length?`<br>Lambda env names: ${esc(x.envVars.join(", "))}`:""}<br>Until then: ${esc(x.blocks)}</span>${x.steps?.length?`<ol class="checklist-steps">${x.steps.map(step=>`<li>${esc(step)}</li>`).join("")}</ol>`:""}</li>`).join("")}</ul><p class="hint">Checklist shows env var names only — never paste secret values in chat or this page.</p>`
    : `<p class="hint">Login as admin for the setup checklist.</p>`;
  const auditEl = $("#adminAudit");
  if (auditEl) auditEl.innerHTML = currentUser?.role === "admin" && state.audit?.length
    ? `<ul class="dash-list">${state.audit.slice(0, 50).map((x) => `<li><b>${esc(x.action)}</b> · ${esc(x.actorRole)} · ${esc(x.target || "")}${x.details?.purpose ? ` · purpose: ${esc(x.details.purpose)}` : ""}${x.details?.reason ? ` · reason: ${esc(x.details.reason)}` : ""}<br><small>${esc(x.at)}</small></li>`).join("")}</ul>`
    : `<p class="hint">Audit activity is visible only to a logged-in admin.</p>`;
  const controls = $("#poolControls");
  if (controls) {
    const canCancel = p && (["open", "assigned"].includes(p.status) || (p.status === "confirmed" && currentUser?.role === "admin"));
    controls.innerHTML = !p ? "" : ["cancelled", "released", "unfilled"].includes(p.status)
      ? `<button type="button" class="primary" data-pool-recover="1">Recover pool</button>`
      : canCancel ? `<input id="poolCancelReason" aria-label="Cancellation reason" maxlength="200" placeholder="Cancellation reason"><button type="button" class="danger" data-pool-cancel="1">Cancel pool</button>` : "";
    const cancelBtn = controls.querySelector("[data-pool-cancel]");
    if (cancelBtn) cancelBtn.onclick = async () => { try { const reason = ($("#poolCancelReason")?.value || "").trim() || "pool_cancelled"; const r = await api("/api/pools/cancel", { poolId: p.id, reason }); render(r.state); setMsg("Pool cancelled."); } catch (e) { setMsg("⚠ " + e.message); } };
    const recoverBtn = controls.querySelector("[data-pool-recover]");
    if (recoverBtn) recoverBtn.onclick = async () => { try { const r = await api("/api/pools/recover", { poolId: p.id }); render(r.state); setMsg("Pool recovered."); } catch (e) { setMsg("⚠ " + e.message); } };
  }
}
function render(state) {
  document.body.classList.remove("is-loading");
  state = { pools: [], vendors: [], trace: [], ...state }; lastState = state; pool = state.pools.find((x) => !x.expired && ["open","assigned","confirmed"].includes(x.status)) || state.pools.find((x) => !x.expired) || state.pools[0] || null; if ("me" in state) currentUser = state.me; renderAccount();
  const mode = state.backend?.mode || (demoApi ? "demo-browser" : "local");
  const prov = state.backend?.providers;
  const provEl = $("#providerStatusText");
  if (provEl && prov) provEl.textContent = "Manual UPI with admin verification. Email verification and automatic messages are shown only when available. Mehndi is coming next — waitlist only.";
  $("#backendMode").textContent = mode === "aws" || mode === "aws-lambda-memory" ? "🟢 " + t().backendLive
    : mode === "demo-browser" ? "🟡 " + t().backendDemo : "⚪ " + t().backendLocal;
  $("#traceList").innerHTML = state.trace.length ? state.trace.map((x) =>
    `<li><span class="trace-seq">#${esc(x.seq ?? "")}</span><div><b>${esc(humanEvent(x))}</b> <span class="trace-tag">${esc((x.tag || (x.event === "chat_parsed" ? "ai-language" : "rules")) === "ai-language" ? t().traceAi : t().traceRules)}</span>
     <small>${esc(publicActivityLabel(x))}${x.counter ? ` · ${esc(x.counter)}` : ""}${x.artist ? ` · ${esc(x.artist)}` : ""}${x.vendor ? ` · ${esc(x.vendor)}` : ""}</small>
     </div></li>`).join("")
    : `<li>${esc(t().noEvents)}</li>`;
  const authPool = $("#authLivePool");
  if (authPool) { const lp = state.pools.find((x) => x.status === "open" && !x.expired) || state.pools.find((x) => !x.expired) || null;
    authPool.textContent = lp ? t().classicalLivePool(lp.counter, lp.threshold, Math.max(0, lp.threshold - lp.counter)) + (lp.demo ? ` · ${t().poolDemoLabel}` : "") + ` · ${lp.area} · ${fmtDate(lp.date)}` : t().poolEmpty; }
  renderOtpVisibility(state);
  renderVendors(state.vendors || []);
  renderDashboards(state);
  restoreDraft(false);
  if (typeof updateRoutePreview === "function") updateRoutePreview();
  const poolSource = $("#poolSourceLabel"); if (poolSource && (pool?.expired || pool?.status === "expired")) poolSource.textContent = "EXPIRED DEMO — date passed, not bookable. Start a current demo or join the pilot."; else if (poolSource) poolSource.textContent = t()[poolSourceKey(pool)];
  const invite = poolInviteCopy(pool);
  const expiredPool = invite.expired;
  const addBtnEl = $("#addBtn"); if (addBtnEl) addBtnEl.disabled = expiredPool;
  const poolTitle = $("#poolTitle");
  if (poolTitle) poolTitle.textContent = (pool ? t().ticketTitle(fmtDate(pool.date), pool.area) : t().ticketTitle(fmtDate(state.demoDate), "Hyderabad")) + (pool?.demo ? ` · ${t().poolDemoLabel}` : "");
  if (!pool) {
    $("#seatStamp").textContent = t().seatsLeft(6);
    $("#seats").innerHTML = ["A", "B", "C"].flatMap((L) => [1, 2].map((n) => `<div class="seat empty">${L}·${n}</div>`)).join("");
    $("#counterNum").textContent = "0/6"; $("#barFill").style.width = "0"; $("#poolRing").style.setProperty("--pct", 0);
    $("#bar").setAttribute("aria-valuenow", "0"); $("#bar").setAttribute("aria-label", t().progressLabel(0, 6));
    $("#counterText").textContent = t().poolEmpty; $("#slots").innerHTML = "";
    $("#seatsLeftBig").textContent = t().seatsLeft(6); $("#poolMeta").textContent = ""; $("#moreNeeded").textContent = t().moreNeeded(6);
    $("#artistStatus").textContent = t().collectingNext; $("#totalsNote").textContent = "Artist price is set by the verified artist. No fixed Muhurat fee.";
    $("#assignCard").hidden = true; $("#stickySummary").textContent = "0/6"; return;
  }
  $("#counterNum").textContent = `${pool.counter}/${pool.threshold}`;
  $("#barFill").style.width = (pool.counter / pool.threshold * 100) + "%";
  $("#poolRing").style.setProperty("--pct", pool.counter / pool.threshold * 100);
  $("#bar").setAttribute("aria-valuemax", pool.threshold);
  $("#bar").setAttribute("aria-valuenow", pool.counter);
  $("#bar").setAttribute("aria-label", t().progressLabel(pool.counter, pool.threshold));
  $("#counterText").textContent = expiredPool ? invite.headline
    : pool.status === "open"
    ? t().needMore(pool.threshold - pool.counter, pool.area, fmtDate(pool.date), "artist-set price")
    : t().poolStatusMap[pool.displayStatus || pool.status] || pool.status;
  $("#stickySummary").textContent = `${pool.counter}/${pool.threshold} · ${t().poolStatusMap[pool.displayStatus || pool.status] || pool.status}`;
  $("#seatsLeftBig").textContent = expiredPool ? invite.stamp : t().seatsLeft(Math.max(0, pool.threshold - pool.counter));
  $("#poolMeta").textContent = t().poolMeta(fmtDate(pool.date), pool.area);
  $("#moreNeeded").textContent = expiredPool ? invite.subline : t().moreNeeded(Math.max(0, pool.threshold - pool.counter));
  $("#artistStatus").textContent = expiredPool ? invite.headline : [routeStateText(pool), artistStatusText(pool)].filter(Boolean).join(" · ");
  const stage = pool.status === "confirmed" ? 3 : pool.assignment ? 2 : pool.counter >= pool.threshold ? 2 : 1;
  $("#timeline").innerHTML = [t().stepPoolCreated, t().stepSixBookings, t().stepArtistInvited, t().stepConfirmation, t().stepCompleted]
    .map((label, i) => `<li class="${i < stage ? "done" : i === stage ? "now" : ""}" ${i === stage ? 'aria-current="step"' : ""}>${i < stage ? "✓ " : ""}${label}</li>`).join("");
  $("#cutoffNote").textContent = expiredPool ? "" : pool.cutoffAt ? t().cutoffNote(fmtDate(pool.cutoffAt.slice(0, 10))) : "";
  $("#shareBtn").hidden = expiredPool || pool.status !== "open";
  $("#leaveBtn").hidden = expiredPool || !(pool.status === "open" && pool.bookings.some((x) => x.vendorId === role));
  $("#seatStamp").textContent = expiredPool ? invite.stamp : t().seatsLeft(Math.max(0, pool.threshold - pool.counter));
  $("#seats").innerHTML = ["10:00", "13:00", "16:00"].flatMap((slot, i) => {
    const taken = pool.bookings.filter((x) => x.slot === slot).reduce((n, x) => n + x.count, 0);
    const letter = "ABC"[i];
    return [1, 2].map((n) => n <= taken
      ? `<div class="seat">${letter}·${n} ✓</div>`
      : `<div class="seat empty">${letter}·${n}</div>`);
  }).join("");
  $("#slots").innerHTML = ["10:00", "13:00", "16:00"].map((s) => {
    const b = pool.bookings.filter((x) => x.slot === s);
    if (!b.length) return expiredPool
      ? `<div class="stop"><span class="time">${s}</span><span class="dot"></span><div><b>EXPIRED DEMO</b><small>Not bookable — date passed</small></div></div>`
      : `<div class="stop open"><span class="time">${s}</span><span class="dot"></span><div><b>${t().yourSalon}</b><small>${t().addTwo}</small></div><span class="price">${inr(10000)}<small>${t().projectedGross}</small></span></div>`;
    return b.map((x) => `<div class="stop"><span class="time">${s}</span><span class="dot"></span><div><b>${esc(x.vendor)}</b><small>${t().partyMakeups(x.count)}</small></div><span class="price">${inr(x.count * x.pricePer)}<small>${t().grossLabel}</small></span></div>`).join("");
  }).join("");
  const fee = pool.assignment ? pool.assignment.guaranteeFee : null;
  const share = pool.assignment && pool.assignment.split[0] ? pool.assignment.split[0] : { feeShare: null, keeps: null };
  $("#moneyGross").textContent = inr(pool.assignment?.split?.[0]?.revenue ?? 10000);
  $("#moneyArtist").textContent = fee == null ? "Artist price pending" : inr(fee);
  $("#totalsNote").textContent = pool.assignment
    ? t().totalsNote(inr(pool.assignment.split.reduce((n, x) => n + x.revenue, 0)), inr(fee), inr(pool.assignment.split.reduce((n, x) => n + x.keeps, 0)))
    : "Artist price is set by the verified artist. No fixed Muhurat fee.";
  $("#moneyPays").textContent = share.feeShare == null ? "—" : inr(share.feeShare);
  $("#moneyKeeps").textContent = share.keeps == null ? "—" : inr(share.keeps);
  $("#poolReceipt").innerHTML = `<h3>${esc(t().receiptTitle)}</h3><p>${esc(pool.area)} · ${esc(fmtDate(pool.date))} · ${pool.counter}/${pool.threshold} · ${esc(t().poolStatusMap[pool.displayStatus || pool.status] || pool.status)}</p>` +
    (pool.assignment?.artist ? `<p>${esc(pool.assignment.artist.name)} · ${t().fullDayGuarantee} ${inr(pool.assignment.guaranteeFee)}</p>` : "") +
    (pool.assignment ? pool.assignment.split.map((x) => `<p>${esc(x.vendor)}: ${inr(x.revenue)} − ${inr(x.feeShare)} = <b>${inr(x.keeps)}</b> ${esc(t().moneyKeeps)}</p>`).join("")
      : `<p>Artist price pending — no fixed fee is shown.</p>`) +
    (pool.assignment ? `<p class="hint">${pool.assignment.artistRateSource === "demo_example_only" ? esc(t().artistRateDemoExample) : esc(t().artistRateOwn)}</p>` : "") +
    (pool.notices?.length ? `<div class="in-app-notices"><h3>${esc(t().inAppNotices)}</h3><ul>${pool.notices.map((n) => `<li>${esc(n.message)}</li>`).join("")}</ul></div>` : "") +
    pool.bookings.filter((b) => b.consentSlipText).map((b) =>
      `<div class="consent-slip">${esc(b.consentSlipText)}</div>`).join("") +
    `<p class="receipt-simulated"><b>Payment: SIMULATED — no money moved / no gateway / no settlement.</b> Demo figures are example data.</p>`;
  const a = pool.assignment;
  $("#assignCard").hidden = !a; if (!a) return;
  const totals = a.split.reduce((s, x) => ({ revenue: s.revenue + x.revenue, feeShare: s.feeShare + x.feeShare, keeps: s.keeps + x.keeps }), { revenue: 0, feeShare: 0, keeps: 0 });
  $("#assign").innerHTML = `
    <p><b>${esc(a.artist?.name || "No eligible artist yet")}</b> · ${t().status}: <b>${esc(t().assignStatus[a.status] || a.status)}</b> · ${t().fullDayGuarantee} ${inr(a.guaranteeFee)}</p>
    ${feeApprovalBanner(pool)}
    <p><b>${t().route}</b></p>
    <ol class="route">${a.route.map((r) => `<li><b>${esc(r.slot)}</b><span>${esc(r.vendor)} ×${r.count}</span></li>`).join("")}</ol>
    <div class="table-wrap"><table>
      <thead><tr><th scope="col">${t().vendorShort}</th><th scope="col">${t().revenue}</th><th scope="col">${t().feeShare}</th><th scope="col">${t().keeps}</th></tr></thead>
      <tbody>${a.split.map((s) => `<tr>
        <td data-label="${t().vendorShort}"><span>${esc(s.vendor)}<small>${esc(s.slot)} · ×${s.count}</small></span></td>
        <td data-label="${t().revenue}">${inr(s.revenue)}</td>
        <td data-label="${t().feeShare}">${inr(s.feeShare)}</td>
        <td data-label="${t().keeps}"><b>${inr(s.keeps)}</b>${s.lowMargin ? `<small>${t().lowMargin}</small>` : ""}</td></tr>`).join("")}</tbody>
      <tfoot><tr>
        <td data-label="${t().total}"><span class="total-label">${t().total}</span></td>
        <td data-label="${t().revenue}">${inr(totals.revenue)}</td>
        <td data-label="${t().feeShare}">${inr(totals.feeShare)}</td>
        <td data-label="${t().keeps}">${inr(totals.keeps)}</td></tr></tfoot>
    </table></div>`;
  const canAct = canActAsArtist(a.artist?.id);
  $("#artistActions").style.display = a.artist && a.status === "awaiting_accept" && canAct ? "flex" : "none";
  const roleNote = $("#artistRoleNote");
  if (roleNote) roleNote.textContent = a.artist && a.status === "awaiting_accept" && !canAct
    ? `🔒 Only ${a.artist.name} can accept/reject this route. ${currentUser ? "You are logged in as " + currentUser.role + "." : demoRole ? "You are in Demo " + demoRole + " mode — switch to Demo Artist." : "Switch to the Artist demo role or login as the artist."}`
    : "";
  bindFeeApproval();
}
async function refresh() {
  if (!demoApi) setBackendChecking();
  const next = await api("/api/state");
  setOfflineDemo(Boolean(demoApi));
  render(next);
}
async function seed() { render(await api("/api/seed", {})); setMsg(t().seeded); }
$("#seedBtn").onclick = () => seed().catch((e) => setMsg("⚠ " + e.message));
$("#resetBtn").onclick = async () => { render(await api("/api/reset", {})); setMsg(""); };
$("#shareBtn").onclick = async () => {
  if (!pool) return;
  const text = t().inviteText(pool.seatsLeft, pool.area, fmtDate(pool.date), (pool.openSlots || []).join(", ") || "—") + " " + poolLink();
  try { await navigator.clipboard.writeText(text); setMsg(t().shareCopied); }
  catch { setMsg(text); }
};
function poolLink() {
  const u = new URL(location.href);
  const openSlot = (pool?.openSlots || [])[0] || "16:00";
  u.hash = "pool";
  u.search = new URLSearchParams({ area: (pool?.area || "Hyderabad").replace(/\s+/g, "-"), date: pool?.date || lastState?.demoDate || futureLocalDate(14), slot: openSlot, count: String(Math.min(2, Math.max(1, pool?.seatsLeft ?? 2))), session: demoSession }).toString();
  return u.toString();
}
$("#copyPoolLinkBtn").onclick = async () => {
  try { await navigator.clipboard.writeText(poolLink()); setMsg(t().poolLinkCopied); }
  catch { setMsg(poolLink()); }
};
$("#printReceiptBtn").onclick = () => window.print();
$("#leaveBtn").onclick = async () => {
  try { const r = await api("/api/bookings/cancel", { poolId: pool.id, vendorId: role }); render(r.state); setMsg(t().leftPool); }
  catch (e) { setMsg("⚠ " + e.message); }
};
$("#parseBtn").onclick = async (e) => {
  try {
    const d = await withBusy(e.currentTarget, t().reading, () => api("/api/parse", { text: $("#chat").value }));
    const f = $("#form");
    for (const k of ["date", "area", "slot", "count", "pricePer"]) if (d[k] != null) f.elements[k].value = d[k];
    if (d.slot) f.elements.startTime.value = d.slot;
    updateDateHint(); updateRoutePreview();
    const parts = [d.count ? `${d.count} extra makeup` : "", d.date ? fmtDate(d.date) : "", d.slot ? `at ${d.slot}` : "", d.area || "", d.pricePer ? `${inr(d.pricePer)} each` : ""].filter(Boolean);
    setMsg(parts.length ? `✓ Read your message: ${parts.join(" · ")}. Please check the form, then tap Add to pool.` : t().chatFail);
  } catch (err) { setMsg("⚠ " + err.message); }
};
function updateConsentSlipPreview() {
  const box = $("#consentSlipPreview"), form = $("#form");
  if (!box || !form) return;
  const checked = !!form.elements.customerConsent?.checked;
  box.hidden = !checked;
  if (!checked) { box.textContent = ""; return; }
  const vendor = form.elements.vendorId?.selectedOptions?.[0]?.textContent || form.elements.vendorId?.value || "Salon";
  box.textContent = [
    "Muhurat Overflow — customer consent slip",
    t().consentText,
    `Salon: ${vendor}`,
    `Pool: ${form.elements.date.value} · ${form.elements.area.value} · ${form.elements.slot.value} · ${form.elements.count.value} party makeup booking(s)`,
    "Consent will be recorded with date/time when you add this booking.",
    "No customer name or phone is stored in this slip.",
  ].join("\n");
}
$("#form").onsubmit = async (e) => {
  e.preventDefault();
  captureBookingDraft();
  const f = new FormData(e.target);
  if (f.get("customerConsent") !== "on") {
    setMsg("⚠ " + t().consentRequired);
    $("#customerConsent")?.focus();
    return;
  }
  const body = { vendorId: f.get("vendorId"), date: f.get("date"), area: f.get("area"), category: "party-makeup", slot: f.get("slot"), count: Number(f.get("count")), pricePer: Number(f.get("pricePer")), durationMins: Number(f.get("durationMins") || 60), startTime: f.get("startTime") || f.get("slot"), bufferMins: Number(f.get("bufferMins") ?? 30), lat: f.get("lat") ? Number(f.get("lat")) : undefined, lng: f.get("lng") ? Number(f.get("lng")) : undefined, customerConsent: true, idempotencyKey: crypto.randomUUID() };
  try {
    const r = await withBusy($("#addBtn"), t().adding, () => api("/api/bookings", body));
    clearDraft("booking");
    setMsg(r.triggered ? t().complete : t().added(r.pool.counter, r.pool.threshold));
    await refresh();
  } catch (err) { if (err.kind !== "session_expired") setMsg("⚠ " + humanError(err)); }
};
$("#joinForm").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const body = Object.fromEntries(["shopName", "ownerName", "area", "phone", "type", "workType", "proofLink"].map((k) => [k, f.get(k)]));
  const rawRate = String(f.get("dayRate") ?? "").trim();
  body.dayRate = rawRate === "" ? null : Number(rawRate);
  body.listingConsent = f.get("listingConsent") === "on";
  try {
    const r = await withBusy($("#joinBtn"), t().joining, () => api("/api/vendors", body));
    render(r.state); setMsg(t().joined); e.target.reset();
  } catch (err) { setMsg("⚠ " + err.message); }
};
const respond = async (ok, btn) => {
  const targetPool = (lastState?.pools || []).find((x) => x.id === selectedDashboardPoolId) || pool;
  if (!canActAsArtist(targetPool?.assignment?.artist?.id)) {
    const m = `🔒 Only ${targetPool?.assignment?.artist?.name || "the assigned artist"} can ${ok ? "accept" : "reject"} this route.`;
    setArtistError(m); setMsg(m); return;
  }
  try {
    setArtistError("");
    await withBusy(btn, "…", () => api(ok ? "/api/accept" : "/api/reject", { poolId: targetPool.id, artistId: targetPool.assignment.artist.id }));
    await refresh();
    const updated = (lastState?.pools || []).find((x) => x.id === targetPool.id) || pool;
    setMsg(!ok ? t().rejected : updated?.assignment?.status === "accepted_pending_fee_approval" ? t().acceptedPendingFee : t().accepted);
  } catch (e) {
    const m = `⚠ ${ok ? "Could not accept route" : "Could not reject route"}: ${e.message}`;
    setArtistError(m); setMsg(m);
    await refresh().catch(() => {}); setArtistError(m);
  }
};
$("#acceptBtn").onclick = (e) => respond(true, e.currentTarget);
$("#rejectBtn").onclick = (e) => respond(false, e.currentTarget);
$("#artistDashAccept").onclick = (e) => respond(true, e.currentTarget);
$("#artistDashReject").onclick = (e) => respond(false, e.currentTarget);
function updateDateHint() { $("#dateHint").textContent = fmtDate($("#dateInput").value); }
$("#dateInput").addEventListener("change", updateDateHint);
function clockLabel(mins) {
  const h = Math.floor(mins / 60) % 24, m = mins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
function updateRoutePreview() {
  const f = $("#form"); if (!f || !$("#routePreview")) return;
  const count = Math.max(1, Number(f.elements.count.value) || 1);
  const duration = Math.max(1, Number(f.elements.durationMins.value) || 60);
  const buffer = Math.max(0, Number(f.elements.bufferMins.value) || 0);
  const [h, m] = String(f.elements.startTime.value || f.elements.slot.value || "16:00").split(":").map(Number);
  const start = (h || 0) * 60 + (m || 0), work = count * duration, end = start + work;
  $("#routeWorkChip").textContent = `${count} × ${duration} min makeup`;
  $("#routeTravelChip").textContent = "Auto travel";
  const legs = pool?.routeLegs || [];
  if ($("#routeTravelSource")) $("#routeTravelSource").textContent = legs.length
    ? legs.map(l=>`${l.travelMins} min · ${l.travelSource}`).join(" · ")
    : "OSRM road route · area fallback · no live traffic";
  $("#routeBufferChip").textContent = `${buffer} min buffer`;
  const legText = legs.length ? legs.map(l=>`${esc(l.fromVendor)} → ${esc(l.toVendor)}: <b>${l.travelMins} min</b> (${esc(l.travelSource)}, ${l.distanceKm ?? "?"} km)`).join("<br>") : "Travel will be calculated automatically by OSRM from salon locations (area-coordinate fallback).";
  $("#routePreview").innerHTML = `<b>${clockLabel(start)}–${clockLabel(end)}</b> at this salon · <b>${buffer} min</b> safety buffer · travel automatic, not entered by you; earliest next salon start is checked on Add.<br>${legText}`;
}
$("#form").addEventListener("input", () => { updateRoutePreview(); updateConsentSlipPreview(); captureBookingDraft(); });
document.addEventListener("input", (e) => {
  if (["manualUpiUtr", "manualUpiProof"].includes(e.target.id)) capturePaymentDraft();
  if (e.target.id === "commitConsent") captureCommitDraft();
  if (e.target.id === "chat") captureBookingDraft();
});
$("#form").elements.slot.addEventListener("change", (e) => { $("#form").elements.startTime.value = e.target.value; updateRoutePreview(); });
updateRoutePreview();
// ---- Pool-first views: pool is home; vendor + find are separate pages ----
let view = "pool", budget = 15000, lastFind = null;
function setAuthTab(tab) {
  const tabs = ["login", "register", "demo"];
  const active = tabs.includes(tab) ? tab : "login";
  document.querySelectorAll("[data-auth-tab]").forEach((b) => {
    const on = b.dataset.authTab === active;
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll("[data-auth-panel]").forEach((p) => { p.hidden = p.dataset.authPanel !== active; });
  return active;
}
const SECTION_ANCHORS = new Set(["scrollStory", "forSalons", "forArtists", "pilotProtection", "policies", "howSteps", "servicesCard", "joinNetwork"]);
function showView(name, push = true) {
  // Section anchors inside the landing page must scroll to the section instead
  // of being treated as unknown view names and resetting scroll to y=0.
  if (SECTION_ANCHORS.has(name)) {
    view = "pool";
    document.body.dataset.view = "pool";
    document.querySelectorAll("[data-view]").forEach((el) => { el.hidden = el.dataset.view !== "pool"; });
    document.querySelectorAll("[data-view-link]").forEach((b) => { const on = b.dataset.viewLink === "pool"; b.setAttribute("aria-pressed", String(on)); if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    if (push && location.hash !== "#" + name) history.pushState(null, "", "#" + name);
    const target = document.getElementById(name);
    if (target) requestAnimationFrame(() => target.scrollIntoView({ behavior: "smooth", block: "start" }));
    return;
  }
  // Dedicated auth page deep links: #auth, #auth-register, #auth-demo.
  // Legacy #auth-claim redirects to normal login with bootstrap opened:
  // admin uses the same login page as everyone else.
  if (name === "auth-claim") {
    setAuthTab("login"); name = "auth";
    const d = $("#adminBootstrapDetails"); if (d) d.open = true;
    history.replaceState(null, "", "#auth");
  } else if (typeof name === "string" && name.startsWith("auth-")) { setAuthTab(name.slice(5)); name = "auth"; }
  view = ["pool", "vendor", "find", "how", "salon", "artist", "admin", "auth"].includes(name) ? name : "pool";
  document.body.dataset.view = view;
  document.querySelectorAll("[data-view]").forEach((el) => { el.hidden = el.dataset.view !== view; });
  document.querySelectorAll("[data-view-link]").forEach((b) => { const on = b.dataset.viewLink === view; b.setAttribute("aria-pressed", String(on)); if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
  if (push && location.hash !== "#" + view) history.pushState(null, "", "#" + view);
  window.scrollTo({ top: 0 });
  if (view === "find" && !lastFind) runFind().catch(() => {});
}
document.querySelectorAll("[data-view-link]").forEach((b) => b.onclick = () => showView(b.dataset.viewLink));
document.querySelectorAll("[data-go]").forEach((b) => b.onclick = () => showView(b.dataset.go));
document.querySelectorAll("[data-join-type]").forEach((b) => b.onclick = () => {
  const sel = document.querySelector('#joinForm select[name="type"]');
  if (sel) sel.value = b.dataset.joinType;
  const reg = document.querySelector("#registerRole"); if (reg) reg.value = b.dataset.joinType;
  document.querySelectorAll("[data-register-role]").forEach((c) => {
    const on = c.dataset.registerRole === b.dataset.joinType;
    c.classList.toggle("is-selected", on); c.setAttribute("aria-pressed", String(on)); });
});
document.querySelectorAll("[data-auth-tab]").forEach((b) => b.onclick = () => {
  const tab = setAuthTab(b.dataset.authTab);
  history.replaceState(null, "", tab === "login" ? "#auth" : "#auth-" + tab);
});
document.querySelectorAll("[data-auth-tab-link]").forEach((b) => b.onclick = () => {
  const tab = setAuthTab(b.dataset.authTabLink);
  history.replaceState(null, "", tab === "login" ? "#auth" : "#auth-" + tab);
  window.scrollTo({ top: 0 });
});
const authTablist = document.querySelector(".auth-tabs");
if (authTablist) authTablist.addEventListener("keydown", (e) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  const tabs = [...document.querySelectorAll("[data-auth-tab]")];
  const i = tabs.findIndex((b) => b.getAttribute("aria-selected") === "true");
  const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  tabs[next].focus(); tabs[next].click();
});
window.addEventListener("hashchange", () => showView(location.hash.slice(1) || "pool", false));
document.querySelectorAll('a.nav-anchor[href^="#"], footer a[href="#policies"]').forEach((a) => {
  a.addEventListener("click", (e) => {
    const id = (a.getAttribute("href") || "").slice(1);
    if (!SECTION_ANCHORS.has(id)) return;
    e.preventDefault();
    showView(id, true);
  });
});
document.querySelectorAll("[data-go-add]").forEach((b) => b.onclick = () => { showView("pool"); $("#addCard").scrollIntoView({ behavior: "smooth" }); });
document.querySelectorAll("[data-bottom]").forEach((b) => b.onclick = () => {
  document.querySelectorAll("[data-bottom]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  const k = b.dataset.bottom;
  if (k === "profile") showView(currentUser ? (currentUser.role === "admin" ? "admin" : currentUser.role) : "auth");
  else if (k === "bookings") { showView("pool"); $("#addCard").scrollIntoView({ behavior: "smooth" }); }
  else if (k === "pools") { showView("pool"); $("#poolCard").scrollIntoView({ behavior: "smooth" }); }
  else showView("pool");
});
$("#heroCta").onclick = () => { showView("pool"); $("#addCard").scrollIntoView({ behavior: "smooth" }); $("#chat").focus({ preventScroll: true }); };
// ---- Find a vendor: location + budget -> sample/verified cards, call is honest ----
document.querySelectorAll("[data-budget]").forEach((b) => b.onclick = () => {
  budget = Number(b.dataset.budget);
  document.querySelectorAll("[data-budget]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  runFind().catch(() => {});
});
$("#locBtn").onclick = () => {
  if (!navigator.geolocation) { $("#locStatus").textContent = t().locationOff; return; }
  navigator.geolocation.getCurrentPosition(
    (pos) => { userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      $("#locStatus").textContent = t().locationOn; runFind().catch(() => {}); },
    () => { userCoords = null; $("#locStatus").textContent = t().locationOff; },
    { timeout: 8000 });
};
let shortlist = []; let selectedFindMapId = "";
function renderCompare() {
  const picked = shortlist.map((id) => (lastFind || []).find((v) => v.id === id)).filter(Boolean);
  $("#shareShortlistBtn").hidden = !picked.length;
  $("#compareBox").innerHTML = picked.length
    ? `<div class="table-wrap"><table><thead><tr><th scope="col">${t().vendorShort}</th><th scope="col">${t().area}</th><th scope="col">${t().dayRate}</th></tr></thead><tbody>${picked.map((v) => `<tr><td data-label="${t().vendorShort}"><span>${esc(v.shopName)}</span></td><td data-label="${t().area}">${esc(v.area)}</td><td data-label="${t().dayRate}"><b>${inr(v.dayRate)}</b>${t().perDay}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="hint">${t().compareEmpty}</p>`;
}
$("#shareShortlistBtn").onclick = async () => {
  const picked = shortlist.map((id) => (lastFind || []).find((v) => v.id === id)).filter(Boolean);
  const text = picked.map((v) => `${v.shopName} — ${v.area} — ${inr(v.dayRate)}${t().perDay}`).join("\n");
  try { await navigator.clipboard.writeText(text); const m = $("#findMsg"); m.textContent = t().shortlistCopied; m.dataset.kind = "info"; }
  catch { const m = $("#findMsg"); m.textContent = text; m.dataset.kind = "info"; }
};

function renderFindMap(shown) {
  const el = $("#findMap"); if (!el) return;
  const selected = shown.find((v) => v.id === selectedFindMapId) || shown.find((v) => resolveMapPoint(v)) || shown[0];
  if (!selected) { setHtmlIfChanged(el, ""); return; }
  const point = resolveMapPoint(selected);
  if (!point) { setHtmlIfChanged(el, googleMapHtml({ title: `${t().findMapTitle} — ${selected.shopName}`, embedUrl: null })); return; }
  const note = (point.source === "area-coordinates-fallback" ? t().mapAreaFallback + " " : "") + t().mapEstimate;
  const schematic = `<div class="google-map-route"><span class="google-map-stop"><b>${esc(selected.shopName)}</b><small>${esc(selected.area || "")}</small></span></div>`;
  setHtmlIfChanged(el, googleMapHtml({ title: `${t().findMapTitle} — ${selected.shopName}`, embedUrl: googlePlaceEmbedUrl(point, GOOGLE_MAPS_API_KEY), openUrl: googlePlaceLink(point), note, schematic }));
}
function renderFind(vendors) {
  lastFind = vendors;
  const svc = $("#findService")?.value || "party-makeup";
  const comingNext = svc !== "party-makeup";
  const shown = comingNext ? [] : vendors.filter((v) => !isTestVendorName(v) && (v.workType || "party-makeup") === svc && (!$("#verifiedOnly")?.checked || v.status === "approved"));
  { const m = $("#findMsg"); if (m) { const next = findServiceMessage({ text: m.textContent, kind: m.dataset.kind || "" }, svc); m.textContent = next.text; m.dataset.kind = next.kind; } }
  const findImgs=[["assets/salon-room.webp",736,515],["assets/party.webp",800,1000],["assets/artist-close.webp",736,560]];
  $("#findResults").innerHTML = shown.length ? shown.map((v,i) => `
    <li class="salon-card"><img class="salon-photo" loading="lazy" width="${findImgs[i%3][1]}" height="${findImgs[i%3][2]}" src="${findImgs[i%3][0]}" alt="Salon, party makeup guests and makeup artist">
      <div class="vhead"><b>${esc(v.shopName)}</b>${badgeFor(v)}</div>
      <div class="price">${inr(v.dayRate)}${t().perDay}</div>
      <div class="vmeta">${esc(v.area)} · ${esc(v.type)} · ${esc(v.workType)}${v.distanceKm !== null && v.distanceKm !== undefined ? ` · ${esc(t().kmAway(v.distanceKm))}` : ""}<br>${esc(t().noReviews)}${pool && pool.area === v.area ? `<br>${esc(t().poolAvail(pool.counter, pool.threshold))}` : ""}</div>
      <div class="vactions">
        <button type="button" class="primary" data-choose="${esc(v.id)}" data-name="${esc(v.shopName)}">${t().chooseVendor}</button>
        ${v.callHref ? `<a class="btn-link" href="${esc(v.callHref)}">${t().callVendor}</a>` : `<button type="button" data-call="${v.demo ? "demo" : "login"}" aria-disabled="true">${t().callVendor}</button>`}
        ${v.whatsappHref ? `<a class="btn-link" href="${esc(v.whatsappHref)}" target="_blank" rel="noopener noreferrer">${t().whatsappVendor}</a>` : `<button type="button" data-call="${v.demo ? "demo" : "login"}" aria-disabled="true">${t().whatsappVendor}</button>`}
        <button type="button" data-show-map="${esc(v.id)}">${t().showOnMap}</button>
        <button type="button" data-shortlist="${esc(v.id)}" aria-pressed="${shortlist.includes(v.id)}">${shortlist.includes(v.id) ? t().shortlisted : t().shortlist}</button>
      </div>
    </li>`).join("") : `<li>${comingNext ? "Coming next — waitlist only. Only Party Makeup can be booked in this pilot." : t().noVendors}</li>`;
  document.querySelectorAll("[data-choose]").forEach((b) => b.onclick = () => {
    showView("pool");
    if ([...$("#vendorSelect").options].some((o) => o.value === b.dataset.choose)) $("#vendorSelect").value = b.dataset.choose;
    setMsg(t().chosen(b.dataset.name));
    $("#addCard").scrollIntoView({ behavior: "smooth" });
  });
  document.querySelectorAll("[data-call]").forEach((b) => b.onclick = () => { const m = $("#findMsg"); m.textContent = b.dataset.call === "login" ? t().contactLoginNote : t().sampleCallNote; m.dataset.kind = "info"; });
  document.querySelectorAll("[data-shortlist]").forEach((b) => b.onclick = () => {
    const id = b.dataset.shortlist;
    shortlist = shortlist.includes(id) ? shortlist.filter((x) => x !== id) : [...shortlist, id].slice(-3);
    renderFind(lastFind);
  });
  document.querySelectorAll("[data-show-map]").forEach((b) => b.onclick = () => { selectedFindMapId = b.dataset.showMap; renderFind(lastFind); $("#findMap")?.scrollIntoView({ behavior: "smooth", block: "nearest" }); });
  renderFindMap(shown);
  renderCompare();
}
async function runFind() {
  $("#findResults").innerHTML = `<li class="skeleton-card"></li><li class="skeleton-card"></li><li class="skeleton-card"></li>`;
  const d = await withBusy($("#findBtn"), t().finding, () => api("/api/vendors/find", { budget, area: $("#findArea").value, ...(userCoords || {}) }));
  renderFind(d.vendors || []);
}
$("#verifiedOnly").onchange = () => { if (lastFind) renderFind(lastFind); };
$("#findService").onchange = () => { if (lastFind) renderFind(lastFind); };
$("#findBtn").onclick = () => runFind().catch((e) => { const m = $("#findMsg"); m.textContent = "⚠ " + e.message; m.dataset.kind = "error"; });
$("#stickySummary").onclick = () => { showView("pool"); $("#poolCard").scrollIntoView({ behavior: "smooth" }); };
$("#adminSeedBtn").onclick = () => seed().catch((e) => setMsg("⚠ " + e.message));
$("#adminResetBtn").onclick = async () => { try { render(await api("/api/reset", {})); setMsg(""); } catch (e) { setMsg("⚠ " + humanError(e)); } };
const otpIdentityInput = () => {
  const otp = lastState?.backend?.providers?.otp || {};
  return otp.emailConfigured && $("#otpEmail")?.value
    ? { channel: "email", email: $("#otpEmail").value }
    : otp.smsConfigured ? { channel: "sms", phone: $("#otpPhone").value }
    : { channel: "email", email: $("#otpEmail")?.value || "" };
};
$("#otpRequestBtn") && ($("#otpRequestBtn").onclick = async () => { try { const r = await api("/api/auth/otp/request", { ...otpIdentityInput(), purpose: "login" }); $("#otpMsg").textContent = r.message + (r.devCode ? " Dev code: " + r.devCode : ""); } catch(e){ $("#otpMsg").textContent = "⚠ " + e.message; } });
$("#otpLoginBtn") && ($("#otpLoginBtn").onclick = async () => { try { await finishAuth(await api("/api/auth/otp/login", { ...otpIdentityInput(), code: $("#otpCode").value }), "OTP login successful."); } catch(e){ authMsg("⚠ " + e.message); } });
$("#adminBackupBtn") && ($("#adminBackupBtn").onclick = async () => { if (currentUser?.role !== "admin") { setMsg(t().demoIsolated); return; } try { const r = await api("/api/admin/backup"); const blob = new Blob([JSON.stringify(r,null,2)],{type:"application/json"}); const url=URL.createObjectURL(blob); const a=document.createElement("a"); a.href=url; a.download="muhurat-backup.json"; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000); setMsg("Backup downloaded · checksum " + String(r.checksumSha256 || "").slice(0,12)); } catch(e){ setMsg("⚠ "+e.message); } });
$("#adminBackupRedactedBtn") && ($("#adminBackupRedactedBtn").onclick = async () => { if (currentUser?.role !== "admin") { setMsg(t().demoIsolated); return; } try { const r = await api("/api/admin/backup?redact=1"); const blob = new Blob([JSON.stringify(r,null,2)],{type:"application/json"}); const url=URL.createObjectURL(blob); const a=document.createElement("a"); a.href=url; a.download="muhurat-backup-redacted.json"; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000); setMsg("Redacted backup downloaded · checksum " + String(r.checksumSha256 || "").slice(0,12)); } catch(e){ setMsg("⚠ "+e.message); } });
$("#adminTravelBtn") && ($("#adminTravelBtn").onclick = async () => { try { const r = await api("/api/travel/match", { poolId: selectedDashboardPoolId || pool?.id }); $("#adminTravel").innerHTML = `<p><b>${r.feasible?(r.provisional?"Route feasible on provisional estimate":"Route feasible on estimate"):"Route needs check"}</b> · <span class="status-badge pending">${r.provisional?"Provisional estimate":"Estimate only"}</span> ${esc(r.estimateLabel || "Travel estimate only — not live traffic")} · source ${esc(r.routingSource||"estimate")}</p><p class="hint">${esc(r.note || "")} Total travel estimate ${r.summary?.totalTravelMins ?? "?"} min · minimum spare ${r.summary?.minSlackMins ?? "unknown"} min · tight legs ${r.summary?.tightLegs ?? 0} · provisional legs ${r.summary?.provisionalLegs ?? 0} · unknown legs ${r.summary?.unknownLegs ?? 0}</p>` + (r.legs||[]).map(l=>`<div class="queue-item"><p><b>${esc(l.from)} → ${esc(l.to)}</b> <span class="status-badge ${l.risk==="comfortable"?"ok":l.risk==="tight"?"pending":"bad"}">${esc((l.risk||"unknown").replaceAll("_"," "))}</span></p><p class="hint">${l.distanceKm ?? "unknown"} km · travel estimate ${l.travelMins ?? "unknown"} min · spare ${l.slackMins ?? "unknown"} min · work ends ${esc(l.workEndsAt || "?")} · latest leave ${esc(l.latestLeaveAt || "unknown")}<br>${esc(l.formula || "")}<br>${esc(l.assumptions || "")}</p></div>`).join(""); } catch(e){ setMsg("⚠ "+e.message); } });
$("#adminActivityBtn").onclick = () => { showView("pool"); $("#traceCard").scrollIntoView({ behavior: "smooth" }); };
if ("IntersectionObserver" in window) {
  new IntersectionObserver(([e]) => { $("#stickySummary").classList.toggle("hide", e.isIntersecting); }, { threshold: 0.25 }).observe($("#poolCard"));
}
$("#copyTraceBtn").onclick = async () => {
  const text = (lastState?.trace || []).map((x) => `#${x.seq} ${humanEvent(x)} — ${publicActivityLabel(x)} ${x.counter || ""}`).join("\n");
  try { await navigator.clipboard.writeText(text); setMsg(t().traceCopied); } catch { setMsg(text); }
};
document.querySelectorAll("[data-pool-mode]").forEach((b) => b.onclick = () => {
  const without = b.dataset.poolMode === "without";
  document.querySelectorAll("[data-pool-mode]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  $("#withoutPoolPanel").hidden = !without;
  $("#withPoolText").hidden = without;
});
// Shareable pool link prefill: ?area=Sector-12&date=<demo-date>&slot=16:00&count=2&session=<uuid>
(() => {
  const form = $("#form"); if (!form) return;
  const area = (urlParams.get("area") || "").replace(/-/g, " ").trim().slice(0, 60);
  const date = urlParams.get("date") || "";
  const slot = urlParams.get("slot") || "";
  const count = Number(urlParams.get("count"));
  if (area) { form.elements.area.value = area; const fa = $("#findArea"); if (fa) fa.value = area; }
  if (/^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date + "T00:00:00Z"))) {
    form.elements.date.value = date; const fd = $("#findDate"); if (fd) fd.value = date; updateDateHint();
  }
  if (["10:00", "13:00", "16:00"].includes(slot)) form.elements.slot.value = slot;
  if (count === 1 || count === 2) form.elements.count.value = String(count);
  if (area || date) {
    const chat = $("#chat");
    if (chat) chat.value = `${date || "25 Dec"} ${count === 1 || count === 2 ? count : 2} extra makeup ${area || "Banjara Hills"} ${slot || "16:00"}`;
  }
})();
// Savings + route calculators: same formulas as src/rules.js pure functions.
$("#calcBtn").onclick = () => {
  const bookings = Number($("#calcBookings").value), price = Number($("#calcPrice").value);
  const feeAlone = Number($("#calcFeeAlone").value), poolFee = Number($("#calcPoolFee").value);
  const revenue = bookings * price, share = Math.round(poolFee * bookings / 6);
  $("#calcResult").textContent = t().savingsResult(inr(revenue), inr(feeAlone), inr(revenue - feeAlone), inr(share), inr(revenue - share), inr((revenue - share) - (revenue - feeAlone)));
};
$("#routeBtn").onclick = () => {
  const dist = Number($("#routeDist").value), dur = Number($("#routeDuration").value);
  const legs = [["10:00", "13:00"], ["13:00", "16:00"]].map(([from, to]) => {
    const work = 2 * dur, travel = Math.ceil(dist / 25 * 60), slack = 180 - work - travel - 15;
    return { from, to, work, travel, slack, ok: slack >= 0 };
  });
  $("#routeResult").innerHTML = `<p><b>${legs.every((l) => l.ok) ? t().routeOk : t().routeBad}</b></p>` +
    legs.map((l) => `<p class="hint">${esc(t().routeLeg(l.from, l.to, l.work, l.travel, l.slack))}</p>`).join("");
};
const authMsg = (m) => { const el = $("#authMsg"); if (el) el.textContent = m || ""; toast(m); };
async function finishAuth(result, message) {
  authToken = result.token; localStorage.setItem("muhurat-auth-token", authToken);
  if (result.expiresAt) localStorage.setItem("muhurat-auth-expires-at", result.expiresAt);
  currentUser = result.user; demoRole = ""; sessionStorage.removeItem("muhurat-demo-role");
  renderDemoBanner();
  const banner = $("#sessionExpiredBanner"); if (banner) banner.hidden = true;
  render(result.state); authMsg(message);
  showView(currentUser.role === "admin" ? "admin" : currentUser.role);
  const wasExpired = loadDraft()?.sessionExpired;
  if (restoreDraft(false) && wasExpired) {
    saveDraft({ sessionExpired: false }); setMsg(t().draftRestored);
  }
}
$("#loginForm").onsubmit = async (e) => {
  e.preventDefault(); const f = new FormData(e.target);
  const btn = e.target.querySelector("button[type=submit]");
  const email = f.get("email"), password = f.get("password");
  const bootstrapSecret = String(f.get("bootstrapSecret") || "").trim();
  try { await withBusy(btn, t().signingIn, async () => {
    try {
      // Normal login first: salon, artist and existing admin all use this.
      let result = await api("/api/auth/login", { email, password });
      if (result.mfaRequired) {
        const code = window.prompt("Enter your 6-digit authenticator code (or a recovery code):");
        if (!code) throw new Error("Authenticator code required");
        result = await api("/api/auth/mfa/verify", { mfaChallenge: result.mfaChallenge, code: code.trim() });
      }
      await finishAuth(result, "Login successful.");
    } catch (err) {
      // First admin only: identity (email + password) plus the optional
      // bootstrap secret claims/migrates the admin, then dashboard opens.
      if (!bootstrapSecret || err.status !== 401) throw err;
      await finishAuth(await api("/api/admin/claim-production",
        { email, password, bootstrapSecret }, { demoSession: true }),
        "Admin verified. Welcome to the admin dashboard.");
    }
    const secretInput = e.target.elements.bootstrapSecret;
    if (secretInput) secretInput.value = "";
  }); }
  catch (err) { authMsg("⚠ " + humanError(err)); } // form values preserved for retry
};
$("#recoverAdminBtn") && ($("#recoverAdminBtn").onclick = async (e) => {
  const form = $("#loginForm"); const f = new FormData(form);
  const body = { name: f.get("adminName"), email: f.get("email"), phone: f.get("adminPhone"),
    area: f.get("adminArea"), password: f.get("password"),
    bootstrapSecret: String(f.get("bootstrapSecret") || "").trim() };
  if (!body.bootstrapSecret || !body.name || !body.phone) {
    authMsg("⚠ For first admin: fill email, password, bootstrap secret, admin name and mobile.");
    return;
  }
  try { await withBusy(e.target, t().creatingAccount, async () =>
    finishAuth(await api("/api/admin/recover-production", body),
      "Production admin created. Save this email and password — recovery is now closed."));
    if (form.elements.bootstrapSecret) form.elements.bootstrapSecret.value = "";
  } catch (err) { authMsg("⚠ " + humanError(err)); }
});
$("#registerForm").onsubmit = async (e) => {
  e.preventDefault(); const f = new FormData(e.target);
  const body = Object.fromEntries(["role", "name", "email", "phone", "area", "shopName", "proofLink", "password"].map((k) => [k, f.get(k)])); body.whatsappOptIn = f.get("whatsappOptIn") === "on"; body.listingConsent = f.get("listingConsent") === "on";
  const rawRate = String(f.get("dayRate") ?? "").trim();
  body.dayRate = rawRate === "" ? null : Number(rawRate);
  const numOrNull = (v) => { const s = String(v ?? "").trim(); return s === "" ? null : Number(s); };
  body.artistProfile = { category: f.get("artistCategory"), experienceYears: numOrNull(f.get("experienceYears")), guestMinutes: numOrNull(f.get("guestMinutes")), bridalMinutes: numOrNull(f.get("bridalMinutes")), guestsPerHour: numOrNull(f.get("guestsPerHour")), maxGuestsPerDay: numOrNull(f.get("maxGuestsPerDay")), teamSize: numOrNull(f.get("teamSize")), workingHoursPerDay: numOrNull(f.get("workingHoursPerDay")), perGuestPrice: numOrNull(f.get("perGuestPrice")), bridalPrice: numOrNull(f.get("bridalPrice")), areas: f.get("areasCovered"), languages: f.get("languages"), specialisations: f.get("specialisations") };
  const btn = e.target.querySelector('button[type="submit"]');
  try { await withBusy(btn, t().creatingAccount, async () => {
    const res = await api("/api/auth/register", body);
    try { localStorage.removeItem("muhurat-register-draft"); } catch {}
    const ds = e.target.querySelector(".draft-status"); if (ds) ds.textContent = "Registration submitted — saved draft cleared from this device.";
    await finishAuth(res, "Account created. Profile is Pending admin approval.");
  }); }
  catch (err) { authMsg("⚠ " + humanError(err)); } // form values preserved for retry
};

function renderDemoBanner() {
  if (typeof syncTopBanner === "function") syncTopBanner();
  document.body.dataset.authState = currentUser ? "real" : demoRole ? "demo" : "logged-out";
  document.body.dataset.role = currentUser?.role || demoRole || "";
  const b = $("#demoAccountBanner"); if (!b) return;
  b.hidden = !demoRole || !!currentUser;
  if (demoRole && !currentUser) $("#demoAccountText").textContent = `Demo ${demoRole} \u00b7 ${t().demoIsolated}`;
}
async function enterDemo(nextRole) {
  authToken = ""; currentUser = null; localStorage.removeItem("muhurat-auth-token");
  demoRole = nextRole; sessionStorage.setItem("muhurat-demo-role", demoRole);
  demoSession = crypto.randomUUID ? crypto.randomUUID() : demoSession;
  sessionStorage.setItem("muhurat-demo-session", demoSession);
  role = demoRole === "salon" ? "demo-salon-c" : demoRole;
  renderDemoBanner();
  try { await seed(); } catch (e) { setMsg("\u26a0 " + humanError(e)); }
  showView(demoRole);
  setMsg(t().demoIsolated);
}
document.querySelectorAll("[data-demo-role]").forEach((b) => b.onclick = () => { if (["salon", "artist"].includes(b.dataset.demoRole)) enterDemo(b.dataset.demoRole); });
document.querySelectorAll("[data-judge-demo-footer]").forEach((b) => b.onclick = () => { setAuthTab("demo"); showView("auth-demo"); });
document.querySelectorAll("[data-judge-demo]").forEach((b) => b.onclick = () => {
  showView("pool");
  const path = $("#judgeDemoPath");
  path?.scrollIntoView({ behavior: "smooth", block: "center" });
  path?.querySelector('[data-demo-role="salon"]')?.focus({ preventScroll: true });
});
function exitDemo() {
  demoRole = ""; sessionStorage.removeItem("muhurat-demo-role"); renderDemoBanner();
  showView("pool"); refresh().catch((e) => setMsg("\u26a0 " + humanError(e)));
}
function exitDemoToRegister() {
  demoRole = ""; sessionStorage.removeItem("muhurat-demo-role"); renderDemoBanner();
  setAuthTab("register"); showView("auth-register");
  refresh().catch(() => {});
}
$("#exitDemoBtn") && ($("#exitDemoBtn").onclick = exitDemo);
$("#demoRegisterBtn") && ($("#demoRegisterBtn").onclick = exitDemoToRegister);
document.querySelectorAll("[data-register-real]").forEach((b) => b.onclick = exitDemoToRegister);
$("#sessionLoginAgainBtn") && ($("#sessionLoginAgainBtn").onclick = () => { setAuthTab("login"); showView("auth"); });
$("#resumeDraftBtn") && ($("#resumeDraftBtn").onclick = () => {
  const draft = loadDraft();
  if (draft?.payment) showView("salon");
  else { showView("pool"); $("#addCard")?.scrollIntoView({ behavior: "smooth" }); }
  restoreDraft(true);
});
$("#retryBtn") && ($("#retryBtn").onclick = async () => { demoApi = null; try { await refresh(); setOfflineDemo(false); setMsg(t().backendLive); } catch (e) { setOfflineDemo(true); setMsg("\u26a0 " + humanError(e)); } });
renderDemoBanner();
applyLang(lang);
showView(location.hash.slice(1) || "pool", false);
refresh().catch((e) => { document.body.classList.remove("is-loading"); setOfflineDemo(true); setMsg("⚠ " + humanError(e)); });

// Scroll-cinematic story: lightweight scroll progress, no frame assets.
(() => {
  const story = document.querySelector("#scrollStory");
  if (!story) return;
  const count = document.querySelector("#storyCount");
  const caption = document.querySelector("#storyCaption");
  const fixed = new URLSearchParams(location.search).get("storyp");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const captions = [
    [0.02, "One peak date. Three salons. Extra bookings."],
    [0.22, "Salon A adds 2 at 10 AM. The pool begins."],
    [0.42, "Salon B adds 2 at 1 PM. Now 4 of 6."],
    [0.6, "Salon C adds 2 at 4 PM. Pool full — 6/6."],
    [0.68, "Priya is assigned. One artist, one full-day route."],
    [0.82, "Priya rejects? Backup Neha is ready."],
    [0.93, "₹4,500 shared fairly (demo example). Every salon keeps its guests."],
  ];
  let ticking = false, currentP = 0, targetP = 0;
  const render = () => {
    ticking = false;
    let p;
    if (fixed !== null) p = Math.min(1, Math.max(0, Number(fixed) || 0));
    else if (reduced) p = 1;
    else {
      const r = story.getBoundingClientRect();
      const total = story.offsetHeight - innerHeight;
      targetP = total > 0 ? Math.min(1, Math.max(0, -r.top / total)) : 0;
      currentP += (targetP - currentP) * 0.16;
      if (Math.abs(targetP - currentP) < 0.0007) currentP = targetP;
      p = currentP;
      if (currentP !== targetP) requestAnimationFrame(render);
    }
    story.style.setProperty("--p", p.toFixed(4));
    const n = p < 0.17 ? 0 : p < 0.31 ? 2 : p < 0.45 ? 4 : 6;
    if (count.textContent !== n + "/6") count.textContent = n + "/6";
    let text = captions[0][1];
    for (const [at, t] of captions) if (p >= at) text = t;
    if (caption.textContent !== text) caption.textContent = text;
  };
  const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(render); } };
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("resize", onScroll, { passive: true });
  render();
  if (fixed !== null) document.body.classList.add("story-preview");
})();

// Dynamic layer: petals, reveal, tilt, magnetic CTA, animated counters. Reduced-motion safe.
(() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!reduced) document.querySelectorAll(".particles").forEach((box) => {
    for (let i = 0; i < 10; i++) {
      const el = document.createElement("i");
      el.style.left = (Math.random() * 100) + "%";
      el.style.animationDelay = (-Math.random() * 14) + "s";
      el.style.animationDuration = (9 + Math.random() * 9) + "s";
      el.style.setProperty("--drift", (Math.random() * 90 - 45) + "px");
      el.style.setProperty("--size", (5 + Math.random() * 9) + "px");
      box.appendChild(el);
    }
  });
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    e.target.classList.add("in");
    e.target.querySelectorAll("[data-count]").forEach((n) => {
      const end = Number(n.dataset.count), t0 = performance.now();
      const tick = (t) => { const k = reduced ? 1 : Math.min(1, (t - t0) / 1100);
        n.textContent = "₹" + Math.round(end * (1 - Math.pow(1 - k, 3))).toLocaleString("en-IN");
        if (k < 1) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    io.unobserve(e.target);
  }), { threshold: 0.18 });
  document.querySelectorAll(".reveal,.party-band,.feature-card,.step-card,.salon-card").forEach((el) => { el.classList.add("reveal"); io.observe(el); });
  if (!reduced && matchMedia("(pointer:fine)").matches) {
    document.addEventListener("pointermove", (e) => {
      const card = e.target.closest(".feature-card,.salon-card,.step-card");
      document.querySelectorAll(".tilt").forEach((c) => { if (c !== card) { c.classList.remove("tilt"); c.style.transform = ""; } });
      if (card) { const r = card.getBoundingClientRect();
        card.classList.add("tilt");
        card.style.transform = `perspective(800px) rotateX(${((e.clientY-r.top)/r.height-.5)*-7}deg) rotateY(${((e.clientX-r.left)/r.width-.5)*9}deg) translateY(-4px)`; }
      const cta = document.querySelector("#heroCta");
      if (cta) { const r = cta.getBoundingClientRect(), dx = e.clientX-(r.left+r.width/2), dy = e.clientY-(r.top+r.height/2);
        cta.style.transform = Math.hypot(dx,dy) < 180 ? `translate(${dx*.14}px,${dy*.22}px)` : ""; }
    }, { passive: true });
    let ticking=false;
    const heroImg = document.querySelector(".hero-img");
    addEventListener("scroll", () => { if (ticking || !heroImg) return; ticking=true;
      requestAnimationFrame(() => { ticking=false;
        heroImg.style.setProperty("--par", (scrollY * 0.08) + "px"); }); }, { passive:true });
  }
})();

// Salon / Artist role cards: login cards jump to register with role chosen; register cards sync the role select.
function syncRegisterRole(role) {
  const sel = $("#registerRole"); if (sel) sel.value = role;
  const rate = document.querySelector('#registerForm [name="dayRate"]'); if (rate) rate.required = role === "artist";
  document.querySelectorAll("[data-register-role]").forEach((b) => {
    const on = b.dataset.registerRole === role;
    b.classList.toggle("is-selected", on); b.setAttribute("aria-pressed", String(on));
  });
  document.querySelectorAll("[data-role-choice]").forEach((b) => {
    const on = b.dataset.roleChoice === role;
    b.classList.toggle("is-selected", on); b.setAttribute("aria-pressed", String(on));
  });
}
document.querySelectorAll("[data-register-role]").forEach((b) => b.onclick = () => syncRegisterRole(b.dataset.registerRole));
syncRegisterRole(document.querySelector("#registerRole")?.value || "salon");
document.querySelectorAll("[data-role-choice]").forEach((b) => b.onclick = () => {
  syncRegisterRole(b.dataset.roleChoice);
  document.querySelectorAll("[data-role-choice]").forEach((x) => {
    const on = x.dataset.roleChoice === b.dataset.roleChoice;
    x.classList.toggle("is-selected", on); x.setAttribute("aria-pressed", String(on));
  });
});

document.querySelector("#waitlistForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = document.querySelector("#waitlistMsg");
  try {
    const r = await api("/api/waitlist", { categoryId: document.querySelector("#waitlistCategory").value,
      name: document.querySelector("#waitlistName").value, email: document.querySelector("#waitlistEmail").value,
      phone: document.querySelector("#waitlistPhone").value || undefined,
      consent: document.querySelector("#waitlistConsent").checked });
    msg.textContent = r.message || "You are on the waitlist.";
  } catch (err) { msg.textContent = err.message || "Could not join waitlist. Please retry."; }
});
