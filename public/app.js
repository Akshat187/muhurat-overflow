import { STRINGS } from "./i18n.js";
import { createDemoApi, backendLooksUnreachable } from "./demo-engine.js";
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let pool = null, role = "demo-salon-c", lastState = null;
let currentUser = null;
let demoRole = sessionStorage.getItem("muhurat-demo-role") || "";
let offlineDemo = false;
let authToken = localStorage.getItem("muhurat-auth-token") || "";
const qLang = new URLSearchParams(location.search).get("lang");
let lang = qLang === "hi" || qLang === "en" ? qLang : (localStorage.getItem("muhurat-lang") === "hi" ? "hi" : "en");
const t = () => STRINGS[lang];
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
  document.title = t().title;
  document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t()[el.dataset.i18n]; });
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
// Live Amplify safety net: if config.js is empty/stale on the production host,
// still call the Sydney API instead of silently falling back to demo mode.
const API_BASE = CONFIG_API_BASE || (location.hostname === "muhurat.amplify.app"
  ? "https://1eopxtx3pi.execute-api.ap-southeast-2.amazonaws.com" : "");
// Backend first; if it is unreachable (static Amplify hosting), fall back to
// the in-browser demo engine so judges can always complete 4/6 -> 6/6.
// The mode is labelled honestly in the Pool activity panel.
let demoApi = null;
const demoCall = (p, body) => {
  demoApi = demoApi || createDemoApi();
  const r = demoApi.handle(body ? "POST" : "GET", p, body || {});
  if (r.status >= 400) throw new Error(r.body.message || r.body.error || "Request failed");
  return r.body;
};
const needsLiveBackend = (p) => p.startsWith("/api/auth/") || p.startsWith("/api/admin/") || Boolean(authToken || currentUser);
// Demo-session isolation is ONLY for unauthenticated demo actions. Real
// accounts must never send it, so every browser shares production state.
const isProductionPath = (p) => /^\/api\/(auth|admin|payments|payouts|notifications)\//.test(p) || /^\/api\/vendors\/[^/]+\/(approve|reject)$/.test(p) || p === "/api/vendors" || p === "/api/vendors/find";
const humanError = (e) => /fetch|network|abort|unreachable|required for real/i.test(e?.message || "") ? t().humanError : (e?.message || t().humanError);
function setOfflineDemo(on) { offlineDemo = on; const b = $("#offlineBanner"); if (b) b.hidden = !on; document.body.classList.toggle("offline-demo", on); }
const api = async (p, body, opts = {}) => {
  if (demoApi) {
    // Fail-safe: a real signed-in account must never act on demo data.
    if (needsLiveBackend(p)) throw new Error("Live backend required for real accounts. Demo mode cannot perform this action.");
    return demoCall(p, body);
  }
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    let r;
    try {
      const sendDemoSession = opts.demoSession || (!authToken && !currentUser && !isProductionPath(p));
      r = await fetch(API_BASE + p, { method: body ? "POST" : "GET", headers: { ...(body ? { "content-type": "application/json" } : {}), ...(sendDemoSession ? { "x-demo-session": demoSession } : {}), ...(authToken && !opts.demoSession ? { authorization: `Bearer ${authToken}` } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
    } finally { clearTimeout(timer); }
    const d = await r.json().catch(() => null);
    // Static hosting (Amplify zip, no backend yet): /api/* is 403/404/405,
    // or 200 with index.html. Switch once to the labelled demo engine and
    // replay THIS request so the first click also works, not only refresh.
    if (backendLooksUnreachable(p, r.status, d)) { if (needsLiveBackend(p)) throw new Error("Live backend required for real accounts. Please retry when it is reachable."); setOfflineDemo(true); setOfflineDemo(true); return demoCall(p, body); }
    if (!r.ok) throw new Error(d?.message || d?.error || "Request failed");
    return d;
  } catch (e) {
    if (e.name === "AbortError" || e instanceof TypeError) { if (needsLiveBackend(p)) throw new Error("Live backend required for real accounts. Please retry when it is reachable."); setOfflineDemo(true); return demoCall(p, body); }
    throw e;
  }
};
const toast = (m) => {
  if (!m) return;
  const box = $("#toastRegion"); if (!box) return;
  const el = document.createElement("div"); el.className = "toast"; el.textContent = m;
  box.appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 380); }, 3600);
};
const setMsg = (m) => {
  const el = $("#msg"); el.textContent = m || "";
  const isError = /^(⚠|🔒)/.test(m || "");
  el.className = m ? (isError ? "msg-error" : "msg-success") : "";
  el.setAttribute("role", isError ? "alert" : "status");
  if (!isError) toast(m); // errors stay beside the form; no duplicate toast covering it
};
async function withBusy(btn, busyLabel, fn) {
  const old = btn.textContent; btn.disabled = true; btn.textContent = busyLabel;
  try { return await fn(); } finally { btn.disabled = false; btn.textContent = old; }
}
function badgeFor(v) {
  if (v.status === "approved") return `<span class="vbadge verified">${t().badgeVerified}</span>`;
  if (v.status === "pending") return `<span class="vbadge pending">${t().badgePending}</span>`;
  if (v.status === "rejected") return `<span class="vbadge rejected">${t().badgeRejected}</span>`;
  return `<span class="vbadge demo">${t().badgeDemo}</span>`;
}
const humanEvent = (x) => t().eventLabels?.[x.event] || x.event;
function artistStatusText(p) {
  if (!p) return t().collectingNext;
  const a = p.assignment;
  if (!a) return t().collectingNext;
  if (a.status === "accepted") return `${a.artist.name} — ${t().phaseConfirmed}. ${t().artistConfirmedNext}`;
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
  let bookable = vendors.filter((v) => v.status === "approved" || v.status === "demo");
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
  const vendorImgs=["assets/salon-room.webp","assets/bride-detail.webp","assets/kit.webp"];
  $("#vendorList").innerHTML = vendors.map((v,i) => `
    <li class="salon-card"><img class="salon-photo" src="${vendorImgs[i%vendorImgs.length]}" alt="Beauty salon and makeup work">
      <div class="vhead"><b>${esc(v.shopName)}</b>${badgeFor(v)}</div>
      <div class="vmeta">${esc(v.area)} · ${esc(v.type)} · ${esc(v.workType)}${v.dayRate ? ` · ${inr(v.dayRate)}${t().perDay}` : ""} · ${t().phoneMasked}: ${esc(v.phoneMasked)}
      ${v.proofLink ? ` · <a href="${esc(v.proofLink)}" target="_blank" rel="noopener noreferrer">Maps/Instagram</a>` : ""}${v.duplicateProof && currentUser?.role === "admin" ? ` · <span class="status-badge bad">⚠ Duplicate proof link — check before approving</span>` : ""}</div>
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
  const oldShare = a.feeApproval.previousSplit?.[0] || { feeShare: 1500, keeps: 8500 };
  const newShare = a.split?.[0] || { feeShare: 1600, keeps: 8400 };
  return `<div class="fee-approval" role="alert"><b>⚠ ${esc(t().feeApprovalTitle)}</b>
    <p>${esc(t().feeApprovalText(inr(a.feeApproval.previousFee), inr(a.guaranteeFee), inr(oldShare.feeShare), inr(newShare.feeShare), inr(oldShare.keeps), inr(newShare.keeps)))}</p>
    <button type="button" class="primary" data-approve-fee="1">${esc(t().approveFeeBtn)}</button></div>`;
}
function bindFeeApproval() {
  document.querySelectorAll("[data-approve-fee]").forEach((b) => b.onclick = async () => {
    try {
      await withBusy(b, "…", () => api("/api/approve-fee", { poolId: pool.id, vendorId: currentUser?.role === "salon" ? currentUser.vendorId : undefined }));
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
  const date = p?.date || "2026-12-25";
  const [y, mo, d] = date.split("-").map(Number);
  const days = new Date(y, mo, 0).getDate();
  const first = (new Date(y, mo - 1, 1).getDay() + 6) % 7;
  const cells = Array.from({ length: first }, () => "<span></span>").join("") +
    Array.from({ length: days }, (_, i) => `<span class="${i + 1 === d ? "pool-day" : [24, 26].includes(i + 1) ? "route-day" : ""}">${i + 1}</span>`).join("");
  const rows = (split?.length ? split : [
    { vendor: "Salon A (demo)", feeShare: 1500 }, { vendor: "Salon B (demo)", feeShare: 1500 }, { vendor: "Salon C (demo)", feeShare: 1500 },
  ]).map((x) => `<div class="fee-row"><span>${esc(x.vendor.replace(" (demo)", ""))}</span><span class="fee-track"><i style="width:${Math.max(8, Math.min(100, x.feeShare / Math.max(fee, 1) * 100))}%"></i></span><b>${inr(x.feeShare)}</b></div>`).join("");
  const a = p?.assignment;
  const stage = !p || p.counter < p.threshold ? 1 : a?.status === "accepted" ? 4 : a?.status === "accepted_pending_fee_approval" ? 3 : 2;
  const steps = [
    ["Pool collecting", p ? `${p.counter}/${p.threshold} bookings · ${p.area}` : "Waiting for bookings"],
    ["Artist invited", a?.artist ? `${a.artist.name} · ${t().assignStatus[a.status] || a.status}` : a ? "No eligible artist yet" : "At 6/6, an approved available artist is invited"],
    ["Backup ready", (a?.rejectedBy || []).length ? "Backup stepped in · fee approval protects salons" : "Backup ready if the first artist rejects"],
    ["Confirmed route", a?.status === "accepted" ? "10 AM → 1 PM → 4 PM" : "Confirmed after artist accepts"],
  ].map(([title, sub], i) => `<div class="assign-step ${i < stage ? "done" : ""}"><span class="assign-dot">${i < stage ? "✓" : i + 1}</span><div><b>${esc(title)}</b><small>${esc(sub)}</small></div></div>`).join("");
  return `<div class="live-box"><h3>Pool calendar</h3><div class="calendar-head"><span>${esc(fmtDate(date))}</span><span>${p ? p.counter + "/" + p.threshold : "0/6"}</span></div><div class="calendar-grid">${cells}</div></div>
  <div class="live-box"><h3>Artist fee split · ${inr(fee)}</h3>${rows}<p class="hint">Rules decide the split. No advance payment in demo.</p></div>
  <div class="live-box"><h3>Assignment</h3><div class="assign-flow">${steps}</div></div>`;
}
function accountHtml() {
  if (demoRole && !currentUser) return `<p><b>Demo ${esc(demoRole)}</b> · ${esc(t().demoIsolated)}</p>`;
  if (!currentUser) return `<p><b>Not logged in.</b> Login or register for the Hyderabad pilot. Demo seed remains labelled.</p><button type="button" class="primary" data-account-go="auth">Login / Register</button>`;
  return `<p><b>${esc(currentUser.name)}</b> · ${esc(currentUser.role)} · ${esc(currentUser.area)}, Hyderabad<br>
    <small>${esc(currentUser.email)} · ${esc(currentUser.phoneMasked)}${currentUser.vendorId ? ` · Profile: ${esc(currentUser.vendorStatus || "pending")}` : ""}</small></p>
    <div class="hero-cta"><button type="button" class="primary" data-account-go="${currentUser.role === "admin" ? "admin" : currentUser.role}">Open my dashboard</button>
    <button type="button" data-logout="1">Logout</button></div>`;
}
function renderAccount() {
  ["#accountPanel", "#salonAccount", "#artistAccount", "#adminAccount"].forEach((sel) => { const el = $(sel); if (el) el.innerHTML = accountHtml(); });
  const btn = $("#accountBtn");
  if (btn) btn.textContent = currentUser ? `${currentUser.name.split(" ")[0]} · ${currentUser.role}` : t().loginDemo;
  document.querySelectorAll("[data-account-go]").forEach((b) => b.onclick = () => showView(b.dataset.accountGo));
  document.querySelectorAll("[data-logout]").forEach((b) => b.onclick = async () => {
    try { const r = await api("/api/auth/logout", {}); authToken = ""; localStorage.removeItem("muhurat-auth-token"); currentUser = null; render(r.state); setMsg("Logged out."); showView("auth"); }
    catch (e) { setMsg("⚠ " + e.message); }
  });
}

function routeTimelineHtml(p) {
  const a = p?.assignment;
  const stops = a?.route?.length ? a.route : [...(p?.bookings || [])].sort((x, y) => x.slot.localeCompare(y.slot));
  if (!stops.length) return `<p class="hint">Route timeline appears when the first salon adds bookings. Stops will show time, salon, makeups, travel estimate and buffer.</p>`;
  const legs = stops.map((r, i) => {
    const leg = (p.routeLegs || [])[i - 1];
    const travel = i === 0 ? "Start here" : leg ? `Auto travel ${leg.travelMins} min · ${leg.travelSource} · ${leg.distanceKm ?? "?"} km · no live traffic` : "Auto travel by OSRM · area fallback · no live traffic";
    return `<li class="route-stop ${a?.status === "accepted" ? "confirmed" : "reserved"}"><span class="route-dot">${i + 1}</span><div><b>${esc(r.startTime || r.slot)}–${esc(r.endTime || "")} · ${esc(r.vendor)}</b><small>${r.count} party makeups · ${r.count * (r.durationMins || 60)} min work · ${travel} · ${r.bufferMins ?? 15} min buffer</small></div><span class="route-state">${a?.status === "accepted" ? "Confirmed" : a ? "Reserved" : "Collecting"}</span></li>`;
  }).join("");
  return `<ol class="route-timeline" aria-label="Artist route timeline">${legs}</ol><p class="hint">How to read: each appointment end + travel estimate + safety buffer must be before the next salon start. Estimate only, not live traffic; confirm salon locations. Artist: ${esc(a?.artist?.name || "invited at 6/6")} · ${esc(a ? (t().assignStatus[a.status] || a.status) : "Collecting " + p.counter + "/" + p.threshold)}</p>`;
}
function paymentTrackingHtml(state, p, salonId, fee, myShare) {
  const payment = (state.payments || []).find((x) => x.poolId === p?.id && x.vendorId === salonId)
    || p?.assignment?.payments?.find((x) => x.vendorId === salonId);
  const refund = (state.refunds || []).find((x) => x.paymentId === payment?.id || (x.poolId === p?.id && x.vendorId === salonId));
  const payout = (state.payouts || []).find((x) => x.poolId === p?.id);
  const rows = [
    ["Artist fee (full route)", inr(fee)],
    ["Your salon contribution", inr(payment?.amount ?? myShare)],
    ["Payment status", payment?.status === "PAID_SIMULATION" ? "SIMULATED — no money moved / no gateway / no settlement" : payment?.status || (p?.status === "confirmed" ? "Awaiting payment" : "Opens after confirmation")],
    ["Transaction ID", payment?.status === "PAID_SIMULATION" ? payment.id ? payment.id ? `Simulation ledger ID ${payment.id} (not a gateway transaction)` : "Simulation ledger only (not a gateway transaction)" : "Simulation ledger only (not a gateway transaction)" : payment?.razorpayPaymentId || payment?.id || "Not created yet"],
    ["Refund status", refund ? `${refund.status}${refund.razorpayRefundId ? " · " + refund.razorpayRefundId : ""}` : "No refund"],
    ["Artist settlement", payment?.status === "PAID_SIMULATION" ? "No settlement — SIMULATED payment only" : payout ? `${payout.status} · ${inr(payout.amount)}` : "Manual settlement after route"],
  ];
  const rz = state.backend?.providers?.razorpay;
  const upi = state.backend?.providers?.manualUpi;
  const manualPayment = (state.payments || []).find((x) => x.poolId === p?.id && x.vendorId === salonId && x.provider === "manual_upi");
  const manualHtml = !upi?.configured
    ? `<p class="hint"><span class="status-badge pending">Manual UPI disabled</span> Owner sets MANUAL_UPI_ID to enable UPI proof + admin verification (free pilot, not a gateway).</p>`
    : p?.status !== "confirmed"
      ? `<p class="hint"><span class="status-badge ok">Manual UPI ready</span> After the pool is CONFIRMED, pay your exact share to <b>${esc(upi.upiId)}</b> (${esc(upi.payeeName)}) in your UPI app and submit the UTR here. Admin verifies manually — not a payment gateway.</p>`
      : manualPayment?.status === "paid_manual_upi"
        ? `<p class="hint">✓ <span class="status-badge ok">Manual UPI verified</span> ${inr(manualPayment.amount)} · UTR ••••${esc(String(manualPayment.utr || "").slice(-4))} · verified by admin, not a gateway.</p>`
        : manualPayment?.status === "manual_upi_pending_verification"
          ? `<p class="hint"><span class="status-badge pending">UPI proof pending admin verification</span> ${inr(manualPayment.amount)} · UTR ••••${esc(String(manualPayment.utr || "").slice(-4))}. Do not pay again.</p>`
          : currentUser?.role === "salon"
            ? `<div class="manual-upi"><p class="hint"><span class="status-badge ok">Manual UPI (not a gateway)</span> Pay <b>${inr(myShare)}</b> to <b>${esc(upi.upiId)}</b> (${esc(upi.payeeName)}) in your UPI app, then submit proof. Admin verifies in the receiving app before marking paid.</p>${manualPayment?.status === "manual_upi_rejected" ? `<p class="hint">⚠ Previous proof rejected${manualPayment.reviewNote ? ": " + esc(manualPayment.reviewNote) : ""}. Check UTR/amount; do not pay again unless admin asks.</p>` : ""}<label>UTR / reference<input id="manualUpiUtr" maxlength="24" placeholder="UPI UTR number"></label><label>Proof link (optional https)<input id="manualUpiProof" type="url" placeholder="https://…"></label><button type="button" class="primary" data-manual-upi-submit="${esc(salonId)}">Submit UPI proof for admin verification</button></div>`
            : `<p class="hint"><span class="status-badge ok">Manual UPI ready</span> Login as the salon to pay ${inr(myShare)} to ${esc(upi.upiId)} and submit UTR proof for admin verification.</p>`;
  return `<div class="table-wrap"><table class="payment-table"><tbody>${rows.map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</tbody></table></div>` + manualHtml +
    (rz?.configured ? `<p class="hint"><span class="status-badge ok">Razorpay configured</span> Real checkout opens only for a confirmed pool.</p>`
      : `<p class="hint"><span class="status-badge pending">Gateway payment disabled</span> Owner Razorpay keys pending — SIMULATED payment only: no money moved, no gateway, no settlement.</p><button type="button" disabled aria-disabled="true" title="Owner Razorpay keys pending">Gateway payment disabled — keys pending</button>`);
}
function availabilityCalendarHtml(state, artist, pools) {
  const base = pools[0]?.date || "2026-12-25";
  const [y, mo] = base.split("-").map(Number);
  const days = new Date(y, mo, 0).getDate();
  const first = (new Date(y, mo - 1, 1).getDay() + 6) % 7;
  const cells = Array.from({ length: first }, () => "<span class=\"cal-empty\"></span>").join("") +
    Array.from({ length: days }, (_, i) => {
      const date = `${y}-${String(mo).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`;
      const slots = state.availability?.[artist.id]?.[date] || (artist.demo && date === "2026-12-25" ? ["10:00", "13:00", "16:00"] : []);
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

function renderDashboards(state) {
  const pools = state.pools || [], vendors = state.vendors || [], trace = state.trace || [];
  const p = pools[0] || null;
  const card = (v, label) => `<div class="dash-card"><b>${esc(v)}</b><span>${esc(label)}</span></div>`;
  // Salon: show the selected demo salon, else first salon with bookings (real state).
  const salonId = currentUser?.role === "salon" ? currentUser.vendorId : (p && p.bookings.some((x) => x.vendorId === role) ? role : (p?.bookings[0]?.vendorId || role));
  const mine = p ? p.bookings.filter((x) => x.vendorId === salonId) : [];
  const myCount = mine.reduce((n, x) => n + x.count, 0);
  const myGross = mine.reduce((n, x) => n + x.count * x.pricePer, 0);
  const mySplit = p?.assignment?.split?.find((x) => x.vendorId === salonId);
  const totalGross = p ? p.bookings.reduce((n, x) => n + x.count * x.pricePer, 0) : 0;
  const fee = p?.assignment?.guaranteeFee ?? 4500;
  const myShare = mySplit ? mySplit.feeShare : (totalGross ? Math.round(fee * myGross / Math.max(p.counter ? totalGross / p.counter * p.threshold : totalGross, myGross, 1)) : 0);
  const myKeeps = mySplit ? mySplit.keeps : myGross - myShare;
  $("#salonWho").textContent = mine.length ? t().salonWho(mine[0].vendor) : "";
  const activePools = pools.filter((x) => ["open", "assigned", "confirmed"].includes(x.status) && x.bookings.some((b) => b.vendorId === salonId)).length;
  const pendingActions = [
    p?.status === "open" && mine.length && !(p.commitments || []).includes(salonId) ? "Commit share" : "",
    p?.assignment?.feeApprovalRequired && !p.assignment.feeApproval?.approved ? "Approve revised fee" : "",
    p?.status === "confirmed" && p.assignment?.payments?.find((x) => x.vendorId === salonId)?.status !== "PAID_SIMULATION" ? "Payment" : "",
  ].filter(Boolean);
  $("#salonSummary").innerHTML =
    card(activePools || (p && mine.length ? 1 : 0), "Active pools") + card(myCount, "Bookings pooled") +
    card(inr(myKeeps), "Expected after artist fee") + card(pendingActions.length ? pendingActions.join(", ") : "None", "Pending actions");
  const salonRoute = $("#salonRouteTimeline"); if (salonRoute) salonRoute.innerHTML = routeTimelineHtml(p);
  const salonPayTrack = $("#salonPaymentTracking"); if (salonPayTrack) salonPayTrack.innerHTML = paymentTrackingHtml(state, p, salonId, fee, myShare);
  document.querySelectorAll("[data-manual-upi-submit]").forEach((b) => b.onclick = async () => {
    try { await withBusy(b, "…", () => api("/api/payments/manual-upi/submit",
      { poolId: p.id, vendorId: b.dataset.manualUpiSubmit, amount: myShare,
        utr: $("#manualUpiUtr")?.value, proofLink: $("#manualUpiProof")?.value || undefined }));
      setMsg("UPI proof submitted. Admin will verify manually."); await refresh(); }
    catch (e) { setMsg("⚠ " + e.message); }
  });
  $("#salonFeeApproval").innerHTML = feeApprovalBanner(p);
  $("#adminFeeApproval").innerHTML = feeApprovalBanner(p);
  const poolBanner = $("#poolFeeApproval"); if (poolBanner) poolBanner.innerHTML = feeApprovalBanner(p);
  bindFeeApproval();
  const committed = p?.commitments || [];
  $("#salonCommit").innerHTML = p
    ? `<p class="hint">${esc(t().commitmentsLabel)}: ${committed.length}/3</p>` +
      (committed.includes(salonId)
        ? `<p class="hint">✓ ${esc(t().committedNote)}</p>`
        : p.status === "open" && mine.length
          ? `<button type="button" class="primary" data-commit-share="${esc(salonId)}">${esc(t().commitBtn)}</button>`
          : "")
    : "";
  document.querySelectorAll("[data-commit-share]").forEach((b) => b.onclick = async () => {
    try { await withBusy(b, "…", () => api("/api/commit-share", { poolId: pool.id, vendorId: b.dataset.commitShare })); await refresh(); }
    catch (e) { setMsg("⚠ " + e.message); }
  });
  $("#salonPoolStatus").innerHTML = p
    ? `<ul class="dash-list"><li><b>${esc(fmtDate(p.date))}</b> · ${esc(p.area)} · ${p.counter}/${p.threshold} · ${esc(t().contributed)}: ${myCount} · ${esc(t().seatsLeftLabel)}: ${Math.max(0, p.threshold - p.counter)} · ${esc(t().poolStatusMap[p.status] || p.status)}</li></ul>`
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
    card(a ? 1 : 0, "Route offers") + card(routeCount, "Makeups") +
    card(a ? inr(a.guaranteeFee) : "—", "Full-day guarantee") +
    card(a?.status === "awaiting_accept" ? "Accept or reject" : a?.status === "accepted" ? "Confirmed" : "Waiting for 6/6", "Pending action");
  const artistRoute = $("#artistRouteTimeline"); if (artistRoute) artistRoute.innerHTML = routeTimelineHtml(p);
  $("#artistOffer").innerHTML = a
    ? `<p><b>${esc(t().artistOfferSummary(routeCount, a.route.length))}</b> · ${esc(fmtDate(p.date))} · ${esc(p.area)}</p>
       <div class="dash-grid">${card(inr(a.guaranteeFee), t().fullDayGuarantee)}${card(routeCount, t().makeupsLabel)}${card(a.route.length, t().locationsLabel)}${card(a.artist?.name || "No artist yet", t().artist)}${card(t().assignStatus[a.status] || a.status, t().status)}${card(fmtDate(p.date), t().date)}</div>
       <ol class="route">${a.route.map((r) => `<li><b>${esc(r.slot)}</b><span>${esc(r.vendor)} ×${r.count}</span></li>`).join("")}</ol>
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
    ? `<ul class="dash-list"><li>${esc(t().phaseConfirmed)} — ${esc(t().commitmentsYes(a.artist?.name || "Artist", inr(a.guaranteeFee)))}</li></ul>`
    : a && a.status === "accepted_pending_fee_approval"
      ? `<ul class="dash-list"><li>${esc(t().acceptedPendingFee)}</li></ul>`
      : `<p class="hint">${esc(t().commitmentsNone)}</p>`;
  $("#artistBackupStatus").innerHTML = `<ul class="dash-list"><li>${esc(artistStatusText(p))}</li></ul>`;
  // TEST payment simulation (no real money): opens only after CONFIRMED.
  const myPayment = p?.assignment?.payments?.find((x) => x.vendorId === salonId);
  $("#salonPaySim").innerHTML = !p?.assignment || p.status !== "confirmed"
    ? `<p class="hint">${esc(t().paySimPending)} · ${esc(t().paySimNote)}</p>`
    : myPayment?.status === "PAID_SIMULATION"
      ? `<p class="hint"><span class="status-badge simulated">SIMULATED</span> ✓ ${esc(t().paySimPaid)} (${inr(myPayment.amount)})</p>`
      : myPayment ? `<button type="button" class="primary" data-pay-sim="${esc(salonId)}">${esc(t().paySimBtn(inr(myPayment.amount)))}</button>` +
        (state.backend?.providers?.razorpay?.configured && currentUser ? ` <button type="button" class="primary" data-pay-real="${esc(salonId)}">Pay ${esc(inr(myPayment.amount))} with Razorpay</button>` : ` <button type="button" disabled aria-disabled="true" title="Owner Razorpay keys pending">Real payment disabled — keys pending</button><p class="hint"><span class="status-badge pending">Disabled</span> Owner Razorpay keys pending — SIMULATED only: no money moved, no gateway, no settlement.</p>`)
      : `<p class="hint">${esc(t().paySimPending)}</p>`;
  document.querySelectorAll("[data-pay-sim]").forEach((b) => b.onclick = async () => {
    try { await withBusy(b, "…", () => api("/api/pay-simulation", { poolId: pool.id, vendorId: b.dataset.paySim })); setMsg(t().paySimPaid); await refresh(); }
    catch (e) { setMsg("⚠ " + e.message); }
  });
  document.querySelectorAll("[data-pay-real]").forEach((b) => b.onclick = async () => {
    try {
      const r = await api("/api/payments/order", { poolId: pool.id, vendorId: b.dataset.payReal });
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
    const date = artist.demo ? "2026-12-25" : "2026-12-27";
    const slots = avail[artist.id]?.[date] || (artist.demo ? ["10:00", "13:00", "16:00"] : []);
    const canEdit = canActAsArtist(artist.id);
    return `<div class="avail-row"><b>${esc(artist.name)}</b>${canEdit ? "" : ` <span class="status-badge pending">🔒 Artist only</span>`}<label class="hint">Date <input type="date" data-avail-date="${esc(artist.id)}" value="${date}" ${canEdit ? "" : "disabled"}></label><div class="avail-slots">${["10:00", "13:00", "16:00"].map((slot) =>
      `<label class="check"><input type="checkbox" data-avail-artist="${esc(artist.id)}" value="${slot}" ${slots.includes(slot) ? "checked" : ""} ${canEdit ? "" : "disabled"}> ${slot}</label>`).join("")}</div>
      <button type="button" data-avail-save="${esc(artist.id)}" ${canEdit ? "" : "disabled aria-disabled=\"true\""}>${esc(t().availSave)}</button></div>`;
  }).join("");
  document.querySelectorAll("[data-avail-save]").forEach((b) => b.onclick = async () => {
    const slots = [...document.querySelectorAll(`[data-avail-artist="${b.dataset.availSave}"]:checked`)].map((x) => x.value);
    try { await withBusy(b, "…", () => api("/api/availability", { artistId: b.dataset.availSave, date: document.querySelector(`[data-avail-date="${b.dataset.availSave}"]`)?.value || "2026-12-27", slots })); setArtistError(""); setMsg(t().availSaved); await refresh(); }
    catch (e) { setArtistError("⚠ " + e.message); setMsg("⚠ " + e.message); await refresh().catch(() => {}); }
  });
  const pending = vendors.filter((v) => v.status === "pending");
  const failed = pools.filter((x) => x.status === "unfilled" || x.assignment?.status === "unfilled").length;
  const active = pools.filter((x) => ["open", "assigned", "confirmed"].includes(x.status)).length;
  $("#adminSummary").innerHTML =
    card(active, t().adminActivePools) + card(p ? `${p.counter}/${p.threshold}` : "—", t().adminCurrentPool) +
    card(pending.length, t().adminPending) + card(failed, t().adminFailed);
  const bars=(vals)=>vals.map((v,i)=>`<div class="bar-col"><span style="height:${Math.max(10,Math.min(120,v*1.2))}px"></span><small>${["10 AM","1 PM","4 PM","Pool","Fee","After"][i]||""}</small><b>${esc(v)}</b></div>`).join("");
  const sc=$("#salonChart"); if(sc) sc.innerHTML=bars([myCount*33,myCount*33,myCount*33,(p?.counter||0)*17,Math.round(myShare/100),Math.round(myKeeps/100)]);
  const ac=$("#adminChart"); if(ac) ac.innerHTML=bars([active*40,(p?.counter||0)*17,pending.length*30,failed*30,trace.length*8,100]);
  const panel = livePanel(p, fee, p?.assignment?.split);
  ["#salonLive", "#artistLive", "#adminLive"].forEach((sel) => { const el = $(sel); if (el) el.innerHTML = panel; });
  animateCounters(document);
  $("#adminPools").innerHTML = pools.length
    ? `<ul class="dash-list">${pools.map((x) => `<li><b>${esc(x.area)}</b> · ${esc(fmtDate(x.date))} · ${x.counter}/${x.threshold} · ${esc(t().poolStatusMap[x.status] || x.status)}<br>${esc(t().primaryArtist)}: ${x.assignment?.artist ? esc(x.assignment.artist.name) + " (" + esc(t().assignStatus[x.assignment.status] || x.assignment.status) + ")" : esc(t().notAssigned)} · ${esc(t().backupArtist)}: ${(x.assignment?.rejectedBy || []).length ? esc(x.assignment.artist?.name || t().notAssigned) + " (" + esc(t().assignStatus[x.assignment.status] || x.assignment.status) + ")" : esc(t().notAssigned)} · ${esc(t().adminGuarantee)}: ${inr(x.assignment?.guaranteeFee ?? 4500)}</li>`).join("")}</ul>`
    : `<p class="hint">${esc(t().poolEmpty)}</p>`;
  const trustChecklist = `<div class="queue-item"><p><b>Manual verification checklist (pilot — not automated KYC)</b></p><ol class="checklist-steps"><li>Call / WhatsApp video-call the registered number; confirm shop or artist name, area and owner.</li><li>Open the Maps/Instagram proof link; it must match the claimed business/work. ⚠ Duplicate proof link = check carefully before approving.</li><li>Same phone/email cannot register twice (blocked in code). One person cannot be salon + artist in the same pool (blocked in code).</li><li>Artist: confirm payout UPI belongs to the artist (₹1 penny-drop or statement name) before first payout.</li><li>Before pool lock: call each salon — real customers? Agree the split?</li><li>Approve only then: badge reads “Verified (manual pilot)”.</li></ol></div>`;
  $("#adminVerify").innerHTML = currentUser?.role !== "admin"
    ? `<p class="hint">Login as admin to approve salon and artist profiles. Verification is manual for the pilot — not automated KYC.</p>`
    : trustChecklist + (pending.length
      ? `<ul class="dash-list">${pending.map((v) => `<li><b>${esc(v.shopName)}</b> · ${esc(v.area)} · ${esc(v.type)} · ${esc(t().badgePending)}${v.duplicateProof ? ` · <span class="status-badge bad">⚠ Duplicate proof link</span>` : ""} <button type="button" class="primary" data-admin-approve="${esc(v.id)}">Approve → Verified (manual pilot)</button> <button type="button" class="danger" data-admin-reject="${esc(v.id)}">Reject</button></li>`).join("")}</ul>`
      : `<p class="hint">No pending Hyderabad pilot applications.</p>`);
  document.querySelectorAll("[data-admin-approve]").forEach((b) => b.onclick = () => review(b.dataset.adminApprove, true, b));
  document.querySelectorAll("[data-admin-reject]").forEach((b) => b.onclick = () => review(b.dataset.adminReject, false, b));
  const payEl=$("#adminPayments");
  if(payEl) payEl.innerHTML = currentUser?.role!=="admin" ? `<p class="hint">Login as admin for payments.</p>` :
    `<p class="hint"><span class="status-badge ${state.backend?.providers?.razorpay?.configured?"ok":"pending"}">${state.backend?.providers?.razorpay?.configured?"Razorpay configured":"Real payment disabled"}</span> ${esc(state.backend?.providers?.razorpay?.label || "Owner Razorpay keys pending — no money taken")} · <span class="status-badge ${state.backend?.providers?.otp?.configured?"ok":"pending"}">${state.backend?.providers?.otp?.configured?"OTP configured":"OTP disabled"}</span> ${esc(state.backend?.providers?.otp?.label || "Owner SMS keys pending")}</p>`+
    `<p class="hint"><span class="status-badge ${state.backend?.providers?.manualUpi?.configured?"ok":"pending"}">${state.backend?.providers?.manualUpi?.configured?"Manual UPI ready":"Manual UPI disabled"}</span> ${esc(state.backend?.providers?.manualUpi?.label || "Owner sets MANUAL_UPI_ID; admin verifies UTR manually, not a gateway.")}</p>`+
    ((state.payments||[]).map(x=>`<div class="queue-item"><p>${esc(x.vendor)} · ${inr(x.amount)} · <b>${esc(x.status)}</b>${x.provider==="manual_upi"?` · Manual UPI (not gateway) · UTR ${esc(x.utr||"")}${x.proofLink?` · <a href="${esc(x.proofLink)}" target="_blank" rel="noopener noreferrer">Proof</a>`:""}`:""}</p>${x.status==="manual_upi_pending_verification"?`<p class="hint">Screenshot is NOT proof. In your bank/UPI statement match all four: UTR, exact amount, payer name/handle, timestamp. Reject reused UTR or amount mismatch.</p><div class="hero-cta"><button type="button" class="primary" data-upi-verify="${esc(x.id)}">Verify UPI payment</button><button type="button" class="danger" data-upi-reject="${esc(x.id)}">Reject proof</button></div>`:""}</div>`).join("")||`<p class="hint">No payment orders yet.</p>`)+
    (state.payouts||[]).map(x=>`<div class="queue-item"><p>Payout ${esc(x.artistName||"artist")} · ${inr(x.amount)} · <b>${esc(x.status)}</b>${x.status==="paid_manual"?` · UTR …${esc(String(x.reference||"").slice(-4))}`:""}</p>${x.status!=="paid_manual"?`<p class="hint">Pay the artist first, then enter the real UTR from your bank/UPI app. No UTR = cannot mark paid.</p><label>Payout UTR / reference<input id="payoutUtr-${esc(x.id)}" maxlength="24" placeholder="Bank/UPI UTR number"></label> <button type="button" class="primary" data-payout-paid="${esc(x.id)}">Mark paid with UTR</button>`:""}</div>`).join("")+
    (state.refunds||[]).map(x=>`<p>Refund ${inr(x.amount)} · <b>${esc(x.status)}</b></p>`).join("");
  document.querySelectorAll("[data-upi-verify]").forEach(b=>b.onclick=async()=>{try{await api("/api/payments/manual-upi/review",{paymentId:b.dataset.upiVerify,decision:"verify"});setMsg("Manual UPI verified.");await refresh();}catch(e){setMsg("⚠ "+e.message);}});
  document.querySelectorAll("[data-upi-reject]").forEach(b=>b.onclick=async()=>{try{await api("/api/payments/manual-upi/review",{paymentId:b.dataset.upiReject,decision:"reject",note:"Admin could not verify UTR/amount"});setMsg("UPI proof rejected.");await refresh();}catch(e){setMsg("⚠ "+e.message);}});
  document.querySelectorAll("[data-payout-paid]").forEach(b=>b.onclick=async()=>{try{const utr=document.getElementById("payoutUtr-"+b.dataset.payoutPaid)?.value||"";await api("/api/payouts/mark-paid",{payoutId:b.dataset.payoutPaid,utr});setMsg("Payout marked paid with UTR.");await refresh();}catch(e){setMsg("⚠ "+e.message);}});
  const waLabel = (x) => ({queued_manual_send:"Queued — manual send",retry_queued_manual_send:"Retry queued — manual send",failed_manual:"Failed — retry limit reached",sent_manual:"Sent manually"}[x.status] || x.status);
  const notEl=$("#adminNotifications");
  if(notEl) notEl.innerHTML = currentUser?.role!=="admin" ? `<p class="hint">Login as admin for WhatsApp queue.</p>` :
    ((state.notifications||[]).map(x=>`<div class="queue-item"><p>${esc(x.template)} · ${esc(x.phoneMasked)} · <span class="status-badge ${x.status==="sent_manual"?"ok":x.status==="failed_manual"?"bad":"pending"}">${esc(waLabel(x))}</span> <a href="${esc(x.waLink)}" target="_blank" rel="noopener noreferrer">Open wa.me</a></p><p class="hint">Attempts ${x.attempts||0}/${x.maxAttempts||3}${x.nextRetryAt?` · next retry ${esc(x.nextRetryAt)}`:""}${x.lastAttemptAt?` · last attempt ${esc(x.lastAttemptAt)}`:""}${x.failureReason?` · failure: ${esc(x.failureReason)}`:""}<br>${esc(x.message)}</p>${x.status!=="sent_manual"?`<div class="hero-cta"><button type="button" data-wa-sent="${esc(x.id)}">Mark sent</button><button type="button" data-wa-failed="${esc(x.id)}">Mark failed</button>${(x.attempts||0)<(x.maxAttempts||3)?`<button type="button" data-wa-retry="${esc(x.id)}">Retry queue</button>`:""}</div>`:""}</div>`).join("")||`<p class="hint">Queue empty. Only opted-in users are queued; nothing auto-sends.</p>`);
  document.querySelectorAll("[data-wa-sent]").forEach(b=>b.onclick=async()=>{await api("/api/notifications/mark-sent",{notificationId:b.dataset.waSent});await refresh();});
  document.querySelectorAll("[data-wa-failed]").forEach(b=>b.onclick=async()=>{await api("/api/notifications/mark-failed",{notificationId:b.dataset.waFailed,reason:"Manual WhatsApp send failed"});await refresh();});
  document.querySelectorAll("[data-wa-retry]").forEach(b=>b.onclick=async()=>{try{await api("/api/notifications/retry",{notificationId:b.dataset.waRetry});await refresh();}catch(e){setMsg("⚠ "+e.message);}});
  const monEl=$("#adminMonitoring");
  if(monEl) monEl.innerHTML = currentUser?.role === "admin" && state.production ? (() => {
    const prod = state.production, q = prod.whatsappQueue || {}, alerts = prod.health?.checks?.alerts || state.backend?.providers?.alerts || {};
    const healthCard = (label, value, cls="") => `<div class="dash-card health-card"><span class="status-badge ${cls}">${esc(label)}</span><b>${esc(value)}</b></div>`;
    return `<div class="dash-grid summary-cards">${healthCard("Store", prod.health?.checks?.store || "ok", "ok")}${healthCard("Backup", prod.lastBackup ? "Recorded" : "Not recorded yet", prod.lastBackup ? "ok" : "pending")}${healthCard("WhatsApp queue", `${q.queued||0} queued · ${q.retryQueued||0} retry · ${q.failed||0} failed`, q.failed ? "bad" : "pending")}${healthCard("Alarm email/SNS", alerts.snsEmailConfigured ? "Configured" : "Owner pending", alerts.snsEmailConfigured ? "ok" : "pending")}${healthCard("Snapshot size", prod.snapshot ? `${prod.snapshot.kib} KiB · ${prod.snapshot.level}` : "—", prod.snapshot?.level === "ok" ? "ok" : prod.snapshot?.level === "warn" ? "pending" : "bad")}</div>
    <p class="hint">${esc(prod.snapshot?.label || "")}${prod.snapshot ? ` · ${prod.snapshot.percentOfDynamoLimit}% of 400 KiB DynamoDB item limit · headroom ${Math.round(prod.snapshot.headroomBytes/1024)} KiB · largest: ${esc((prod.snapshot.largest||[]).map(x=>x.key).join(", "))}` : ""}</p>
    <p class="hint">${esc(alerts.label || "CloudWatch alarms record state; SNS/email notification owner-pending")}</p>
    <p>Users ${prod.counts.users} · Vendors ${prod.counts.vendors} · Pools ${prod.counts.pools} · WhatsApp opt-ins ${prod.whatsappOptIns} · Phone verified ${prod.phoneVerified}</p><p class="hint">Payments ${esc(JSON.stringify(prod.paymentsByStatus))} · Notifications ${esc(JSON.stringify(prod.notificationsByStatus))}</p><p class="hint">Metrics OTP sent ${prod.metrics?.otpSent||0}/failed ${prod.metrics?.otpFailed||0} · Orders ${prod.metrics?.ordersCreated||0} · Webhooks ${prod.metrics?.webhooks||0} (dup ${prod.metrics?.webhookDuplicates||0}) · WhatsApp retries ${prod.metrics?.notificationsRetried||0}/failed ${prod.metrics?.notificationsFailed||0} · OSRM ${prod.metrics?.osrmHits||0}/fallback ${prod.metrics?.osrmFallbacks||0} · Backups ${prod.metrics?.backups||0}${prod.lastBackup?` · Last backup ${esc(prod.lastBackup.at)} checksum ${esc(prod.lastBackup.checksumSha256.slice(0,12))}`:""}</p>`;
  })() : `<p class="hint">Login as admin for monitoring health and backup. SNS/email alarm notification is owner-pending until verified.</p>`;
  const checklistEl=$("#adminProviderChecklist");
  if(checklistEl) checklistEl.innerHTML = currentUser?.role === "admin" && state.production?.providerSetupChecklist
    ? `<ul class="dash-list checklist">${state.production.providerSetupChecklist.map(x=>`<li><span class="status-badge ${x.status==="configured"?"ok":"pending"}">${esc(x.status.replaceAll("_"," "))}</span> <b>${esc(x.title)}</b><br><span class="hint">Owner action: ${esc(x.nextStep)}${x.envVars?.length?`<br>Lambda env names: ${esc(x.envVars.join(", "))}`:""}<br>Until then: ${esc(x.blocks)}</span>${x.steps?.length?`<ol class="checklist-steps">${x.steps.map(step=>`<li>${esc(step)}</li>`).join("")}</ol>`:""}</li>`).join("")}</ul><p class="hint">Checklist shows env var names only — never paste secret values in chat or this page.</p>`
    : `<p class="hint">Login as admin for the provider setup checklist. OTP/Razorpay keys and SNS/email are owner-pending.</p>`;
  const auditEl = $("#adminAudit");
  if (auditEl) auditEl.innerHTML = currentUser?.role === "admin" && state.audit?.length
    ? `<ul class="dash-list">${state.audit.slice(0, 12).map((x) => `<li><b>${esc(x.action)}</b> · ${esc(x.actorRole)} · ${esc(x.target || "")}<br><small>${esc(x.at)}</small></li>`).join("")}</ul>`
    : `<p class="hint">Audit activity is visible only to a logged-in admin.</p>`;
  const controls = $("#poolControls");
  if (controls) {
    controls.innerHTML = !p ? "" : ["cancelled", "released", "unfilled"].includes(p.status)
      ? `<button type="button" class="primary" data-pool-recover="1">Recover pool</button>`
      : p.status !== "confirmed" ? `<button type="button" class="danger" data-pool-cancel="1">Cancel pool</button>` : "";
    const cancelBtn = controls.querySelector("[data-pool-cancel]");
    if (cancelBtn) cancelBtn.onclick = async () => { try { const r = await api("/api/pools/cancel", { poolId: p.id }); render(r.state); setMsg("Pool cancelled."); } catch (e) { setMsg("⚠ " + e.message); } };
    const recoverBtn = controls.querySelector("[data-pool-recover]");
    if (recoverBtn) recoverBtn.onclick = async () => { try { const r = await api("/api/pools/recover", { poolId: p.id }); render(r.state); setMsg("Pool recovered."); } catch (e) { setMsg("⚠ " + e.message); } };
  }
}
function render(state) {
  document.body.classList.remove("is-loading");
  state = { pools: [], vendors: [], trace: [], ...state }; lastState = state; pool = state.pools[0] || null; if ("me" in state) currentUser = state.me; renderAccount();
  const mode = state.backend?.mode || (demoApi ? "demo-browser" : "local");
  $("#backendMode").textContent = mode === "aws" || mode === "aws-lambda-memory" ? "🟢 " + t().backendLive
    : mode === "demo-browser" ? "🟡 " + t().backendDemo : "⚪ " + t().backendLocal;
  $("#traceList").innerHTML = state.trace.length ? state.trace.map((x) =>
    `<li><span class="trace-seq">#${esc(x.seq ?? "")}</span><div><b>${esc(humanEvent(x))}</b> <span class="trace-tag">${esc((x.tag || (x.event === "chat_parsed" ? "ai-language" : "rules")) === "ai-language" ? t().traceAi : t().traceRules)}</span>
     <small>${esc(x.service || "")}${x.counter ? ` · ${esc(x.counter)}` : ""}${x.artist ? ` · ${esc(x.artist)}` : ""}${x.vendor ? ` · ${esc(x.vendor)}` : ""}</small>
     <small>${esc(x.at || "")}</small></div></li>`).join("")
    : `<li>${esc(t().noEvents)}</li>`;
  renderOtpVisibility(state);
  renderVendors(state.vendors || []);
  renderDashboards(state);
  if (typeof updateRoutePreview === "function") updateRoutePreview();
  if (!pool) {
    $("#seatStamp").textContent = t().seatsLeft(6);
    $("#seats").innerHTML = ["A", "B", "C"].flatMap((L) => [1, 2].map((n) => `<div class="seat empty">${L}·${n}</div>`)).join("");
    $("#counterNum").textContent = "0/6"; $("#barFill").style.width = "0"; $("#poolRing").style.setProperty("--pct", 0);
    $("#bar").setAttribute("aria-valuenow", "0"); $("#bar").setAttribute("aria-label", t().progressLabel(0, 6));
    $("#counterText").textContent = t().poolEmpty; $("#slots").innerHTML = "";
    $("#seatsLeftBig").textContent = t().seatsLeft(6); $("#poolMeta").textContent = ""; $("#moreNeeded").textContent = t().moreNeeded(6);
    $("#artistStatus").textContent = t().collectingNext; $("#totalsNote").textContent = t().totalsNote(inr(30000), inr(4500), inr(25500));
    $("#assignCard").hidden = true; $("#stickySummary").textContent = "0/6"; return;
  }
  $("#counterNum").textContent = `${pool.counter}/${pool.threshold}`;
  $("#barFill").style.width = (pool.counter / pool.threshold * 100) + "%";
  $("#poolRing").style.setProperty("--pct", pool.counter / pool.threshold * 100);
  $("#bar").setAttribute("aria-valuemax", pool.threshold);
  $("#bar").setAttribute("aria-valuenow", pool.counter);
  $("#bar").setAttribute("aria-label", t().progressLabel(pool.counter, pool.threshold));
  $("#counterText").textContent = pool.status === "open"
    ? t().needMore(pool.threshold - pool.counter, pool.area, fmtDate(pool.date), inr(4500))
    : t().poolStatusMap[pool.status] || pool.status;
  $("#stickySummary").textContent = `${pool.counter}/${pool.threshold} · ${t().poolStatusMap[pool.status] || pool.status}`;
  $("#seatsLeftBig").textContent = t().seatsLeft(Math.max(0, pool.threshold - pool.counter));
  $("#poolMeta").textContent = t().poolMeta(fmtDate(pool.date), pool.area);
  $("#moreNeeded").textContent = t().moreNeeded(Math.max(0, pool.threshold - pool.counter));
  $("#artistStatus").textContent = artistStatusText(pool);
  const stage = pool.status === "confirmed" ? 3 : pool.assignment ? 2 : pool.counter >= pool.threshold ? 2 : 1;
  $("#timeline").innerHTML = [t().stepPoolCreated, t().stepSixBookings, t().stepArtistInvited, t().stepConfirmation, t().stepCompleted]
    .map((label, i) => `<li class="${i < stage ? "done" : i === stage ? "now" : ""}" ${i === stage ? 'aria-current="step"' : ""}>${i < stage ? "✓ " : ""}${label}</li>`).join("");
  $("#cutoffNote").textContent = pool.cutoffAt ? t().cutoffNote(fmtDate(pool.cutoffAt.slice(0, 10))) : "";
  $("#shareBtn").hidden = pool.status !== "open";
  $("#leaveBtn").hidden = !(pool.status === "open" && pool.bookings.some((x) => x.vendorId === role));
  $("#seatStamp").textContent = t().seatsLeft(Math.max(0, pool.threshold - pool.counter));
  $("#seats").innerHTML = ["10:00", "13:00", "16:00"].flatMap((slot, i) => {
    const taken = pool.bookings.filter((x) => x.slot === slot).reduce((n, x) => n + x.count, 0);
    const letter = "ABC"[i];
    return [1, 2].map((n) => n <= taken
      ? `<div class="seat">${letter}·${n} ✓</div>`
      : `<div class="seat empty">${letter}·${n}</div>`);
  }).join("");
  $("#slots").innerHTML = ["10:00", "13:00", "16:00"].map((s) => {
    const b = pool.bookings.filter((x) => x.slot === s);
    if (!b.length) return `<div class="stop open"><span class="time">${s}</span><span class="dot"></span><div><b>${t().yourSalon}</b><small>${t().addTwo}</small></div><span class="price">${inr(10000)}<small>${t().projectedGross}</small></span></div>`;
    return b.map((x) => `<div class="stop"><span class="time">${s}</span><span class="dot"></span><div><b>${esc(x.vendor)}</b><small>${t().partyMakeups(x.count)}</small></div><span class="price">${inr(x.count * x.pricePer)}<small>${t().grossLabel}</small></span></div>`).join("");
  }).join("");
  const fee = pool.assignment ? pool.assignment.guaranteeFee : 4500;
  const share = pool.assignment && pool.assignment.split[0] ? pool.assignment.split[0] : { feeShare: 1500, keeps: 8500 };
  $("#moneyGross").textContent = inr(pool.assignment?.split?.[0]?.revenue ?? 10000);
  $("#moneyArtist").textContent = inr(fee);
  $("#totalsNote").textContent = pool.assignment
    ? t().totalsNote(inr(pool.assignment.split.reduce((n, x) => n + x.revenue, 0)), inr(fee), inr(pool.assignment.split.reduce((n, x) => n + x.keeps, 0)))
    : t().totalsNote(inr(30000), inr(4500), inr(25500));
  $("#moneyPays").textContent = inr(share.feeShare);
  $("#moneyKeeps").textContent = inr(share.keeps);
  $("#poolReceipt").innerHTML = `<h3>${esc(t().receiptTitle)}</h3><p>${esc(pool.area)} · ${esc(fmtDate(pool.date))} · ${pool.counter}/${pool.threshold} · ${esc(t().poolStatusMap[pool.status] || pool.status)}</p>` +
    (pool.assignment?.artist ? `<p>${esc(pool.assignment.artist.name)} · ${t().fullDayGuarantee} ${inr(pool.assignment.guaranteeFee)}</p>` : "") +
    (pool.assignment ? pool.assignment.split.map((x) => `<p>${esc(x.vendor)}: ${inr(x.revenue)} − ${inr(x.feeShare)} = <b>${inr(x.keeps)}</b> ${esc(t().moneyKeeps)}</p>`).join("")
      : `<p>${inr(10000)} − ${inr(1500)} = <b>${inr(8500)}</b> ${esc(t().moneyKeeps)} (projected)</p>`) +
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
async function refresh() { render(await api("/api/state")); }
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
  u.search = new URLSearchParams({ area: (pool?.area || "Sector 12").replace(/\s+/g, "-"), date: pool?.date || "2026-12-25", slot: openSlot, count: String(Math.min(2, Math.max(1, pool?.seatsLeft ?? 2))), session: demoSession }).toString();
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
$("#form").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const body = { vendorId: f.get("vendorId"), date: f.get("date"), area: f.get("area"), category: "party-makeup", slot: f.get("slot"), count: Number(f.get("count")), pricePer: Number(f.get("pricePer")), durationMins: Number(f.get("durationMins") || 60), startTime: f.get("startTime") || f.get("slot"), bufferMins: Number(f.get("bufferMins") ?? 30), lat: f.get("lat") ? Number(f.get("lat")) : undefined, lng: f.get("lng") ? Number(f.get("lng")) : undefined, idempotencyKey: crypto.randomUUID() };
  try {
    const r = await withBusy($("#addBtn"), t().adding, () => api("/api/bookings", body));
    setMsg(r.triggered ? t().complete : t().added(r.pool.counter, r.pool.threshold));
    await refresh();
  } catch (err) { setMsg("⚠ " + err.message); }
};
$("#joinForm").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const body = Object.fromEntries(["shopName", "ownerName", "area", "phone", "type", "workType", "proofLink"].map((k) => [k, f.get(k)]));
  body.dayRate = Number(f.get("dayRate"));
  try {
    const r = await withBusy($("#joinBtn"), t().joining, () => api("/api/vendors", body));
    render(r.state); setMsg(t().joined); e.target.reset();
  } catch (err) { setMsg("⚠ " + err.message); }
};
const respond = async (ok, btn) => {
  if (!canActAsArtist(pool?.assignment?.artist?.id)) {
    const m = `🔒 Only ${pool?.assignment?.artist?.name || "the assigned artist"} can ${ok ? "accept" : "reject"} this route.`;
    setArtistError(m); setMsg(m); return;
  }
  try {
    setArtistError("");
    await withBusy(btn, "…", () => api(ok ? "/api/accept" : "/api/reject", { poolId: pool.id, artistId: pool.assignment.artist.id }));
    await refresh();
    setMsg(!ok ? t().rejected : pool?.assignment?.status === "accepted_pending_fee_approval" ? t().acceptedPendingFee : t().accepted);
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
$("#form").addEventListener("input", updateRoutePreview);
$("#form").elements.slot.addEventListener("change", (e) => { $("#form").elements.startTime.value = e.target.value; updateRoutePreview(); });
updateRoutePreview();
// ---- Pool-first views: pool is home; vendor + find are separate pages ----
let view = "pool", budget = 15000, lastFind = null;
function setAuthTab(tab) {
  const tabs = ["login", "register", "demo", "claim"];
  const active = tabs.includes(tab) ? tab : "login";
  document.querySelectorAll("[data-auth-tab]").forEach((b) => {
    const on = b.dataset.authTab === active;
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll("[data-auth-panel]").forEach((p) => { p.hidden = p.dataset.authPanel !== active; });
  return active;
}
function showView(name, push = true) {
  // Dedicated auth page deep links: #auth, #auth-register, #auth-demo. #auth-claim is a hidden owner-recovery route, never shown in nav/tabs.
  if (typeof name === "string" && name.startsWith("auth-")) { setAuthTab(name.slice(5)); name = "auth"; }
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
    () => { $("#locStatus").textContent = t().locationOn; },
    () => { $("#locStatus").textContent = t().locationOff; },
    { timeout: 8000 });
};
let shortlist = [];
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
  try { await navigator.clipboard.writeText(text); $("#findMsg").textContent = t().shortlistCopied; }
  catch { $("#findMsg").textContent = text; }
};
function renderFind(vendors) {
  lastFind = vendors;
  const svc = $("#findService")?.value || "party-makeup";
  const shown = vendors.filter((v) => (v.workType || "party-makeup") === svc && (!$("#verifiedOnly")?.checked || v.status === "approved"));
  $("#findResults").innerHTML = shown.length ? shown.map((v,i) => `
    <li class="salon-card"><img class="salon-photo" src="${["assets/salon-room.webp","assets/party.webp","assets/artist-close.webp"][i%3]}" alt="Salon, party makeup guests and makeup artist">
      <div class="vhead"><b>${esc(v.shopName)}</b>${badgeFor(v)}</div>
      <div class="price">${inr(v.dayRate)}${t().perDay}</div>
      <div class="vmeta">${esc(v.area)} · ${esc(v.type)} · ${esc(v.workType)}<br>${esc(t().noReviews)}${pool && pool.area === v.area ? `<br>${esc(t().poolAvail(pool.counter, pool.threshold))}` : ""}</div>
      <div class="vactions">
        <button type="button" class="primary" data-choose="${esc(v.id)}" data-name="${esc(v.shopName)}">${t().chooseVendor}</button>
        <button type="button" data-call="1">${t().callVendor}</button>
        <button type="button" data-call="1">${t().whatsappVendor}</button>
        <button type="button" data-shortlist="${esc(v.id)}" aria-pressed="${shortlist.includes(v.id)}">${shortlist.includes(v.id) ? t().shortlisted : t().shortlist}</button>
      </div>
    </li>`).join("") : `<li>${t().noVendors}</li>`;
  document.querySelectorAll("[data-choose]").forEach((b) => b.onclick = () => {
    showView("pool");
    if ([...$("#vendorSelect").options].some((o) => o.value === b.dataset.choose)) $("#vendorSelect").value = b.dataset.choose;
    setMsg(t().chosen(b.dataset.name));
    $("#addCard").scrollIntoView({ behavior: "smooth" });
  });
  document.querySelectorAll("[data-call]").forEach((b) => b.onclick = () => { $("#findMsg").textContent = t().sampleCallNote; });
  document.querySelectorAll("[data-shortlist]").forEach((b) => b.onclick = () => {
    const id = b.dataset.shortlist;
    shortlist = shortlist.includes(id) ? shortlist.filter((x) => x !== id) : [...shortlist, id].slice(-3);
    renderFind(lastFind);
  });
  renderCompare();
}
async function runFind() {
  $("#findResults").innerHTML = `<li class="skeleton-card"></li><li class="skeleton-card"></li><li class="skeleton-card"></li>`;
  const d = await withBusy($("#findBtn"), t().finding, () => api("/api/vendors/find", { budget, area: $("#findArea").value }));
  renderFind(d.vendors || []);
}
$("#verifiedOnly").onchange = () => { if (lastFind) renderFind(lastFind); };
$("#findService").onchange = () => { if (lastFind) renderFind(lastFind); };
$("#findBtn").onclick = () => runFind().catch((e) => { $("#findMsg").textContent = "⚠ " + e.message; });
$("#stickySummary").onclick = () => { showView("pool"); $("#poolCard").scrollIntoView({ behavior: "smooth" }); };
$("#adminSeedBtn").onclick = () => seed().catch((e) => setMsg("⚠ " + e.message));
$("#adminResetBtn").onclick = async () => { render(await api("/api/reset", {})); setMsg(""); };
const otpIdentityInput = () => {
  const otp = lastState?.backend?.providers?.otp || {};
  return otp.emailConfigured && $("#otpEmail")?.value
    ? { channel: "email", email: $("#otpEmail").value }
    : otp.smsConfigured ? { channel: "sms", phone: $("#otpPhone").value }
    : { channel: "email", email: $("#otpEmail")?.value || "" };
};
$("#otpRequestBtn") && ($("#otpRequestBtn").onclick = async () => { try { const r = await api("/api/auth/otp/request", { ...otpIdentityInput(), purpose: "login" }); $("#otpMsg").textContent = r.message + (r.devCode ? " Dev code: " + r.devCode : ""); } catch(e){ $("#otpMsg").textContent = "⚠ " + e.message; } });
$("#otpLoginBtn") && ($("#otpLoginBtn").onclick = async () => { try { await finishAuth(await api("/api/auth/otp/login", { ...otpIdentityInput(), code: $("#otpCode").value }), "OTP login successful."); } catch(e){ authMsg("⚠ " + e.message); } });
$("#adminBackupBtn") && ($("#adminBackupBtn").onclick = async () => { if (currentUser?.role !== "admin") { setMsg(t().demoIsolated); return; } try { const r = await api("/api/admin/backup"); const blob = new Blob([JSON.stringify(r,null,2)],{type:"application/json"}); const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download="muhurat-backup.json"; a.click(); setMsg("Backup downloaded · checksum " + r.checksumSha256.slice(0,12)); } catch(e){ setMsg("⚠ "+e.message); } });
$("#adminTravelBtn") && ($("#adminTravelBtn").onclick = async () => { try { const r = await api("/api/travel/match", { poolId: pool?.id }); $("#adminTravel").innerHTML = `<p><b>${r.feasible?"Route feasible on estimate":"Route needs check"}</b> · <span class="status-badge pending">Estimate only</span> ${esc(r.estimateLabel || "Travel estimate only — not live traffic")} · source ${esc(r.routingSource||"estimate")}</p><p class="hint">${esc(r.note || "")} Total travel estimate ${r.summary?.totalTravelMins ?? "?"} min · minimum spare ${r.summary?.minSlackMins ?? "unknown"} min · tight legs ${r.summary?.tightLegs ?? 0} · unknown legs ${r.summary?.unknownLegs ?? 0}</p>` + r.legs.map(l=>`<div class="queue-item"><p><b>${esc(l.from)} → ${esc(l.to)}</b> <span class="status-badge ${l.risk==="comfortable"?"ok":l.risk==="tight"?"pending":"bad"}">${esc((l.risk||"unknown").replaceAll("_"," "))}</span></p><p class="hint">${l.distanceKm ?? "unknown"} km · travel estimate ${l.travelMins ?? "unknown"} min · spare ${l.slackMins ?? "unknown"} min · work ends ${esc(l.workEndsAt || "?")} · latest leave ${esc(l.latestLeaveAt || "unknown")}<br>${esc(l.formula || "")}<br>${esc(l.assumptions || "")}</p></div>`).join(""); } catch(e){ setMsg("⚠ "+e.message); } });
$("#adminActivityBtn").onclick = () => { showView("pool"); $("#traceCard").scrollIntoView({ behavior: "smooth" }); };
if ("IntersectionObserver" in window) {
  new IntersectionObserver(([e]) => { $("#stickySummary").classList.toggle("hide", e.isIntersecting); }, { threshold: 0.25 }).observe($("#poolCard"));
}
$("#copyTraceBtn").onclick = async () => {
  const text = (lastState?.trace || []).map((x) => `#${x.seq} ${humanEvent(x)} — ${x.service || ""} ${x.counter || ""} ${x.at || ""}`).join("\n");
  try { await navigator.clipboard.writeText(text); setMsg(t().traceCopied); } catch { setMsg(text); }
};
document.querySelectorAll("[data-pool-mode]").forEach((b) => b.onclick = () => {
  const without = b.dataset.poolMode === "without";
  document.querySelectorAll("[data-pool-mode]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  $("#withoutPoolPanel").hidden = !without;
  $("#withPoolText").hidden = without;
});
// Shareable pool link prefill: ?area=Sector-12&date=2026-12-25&slot=16:00&count=2&session=<uuid>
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
    if (chat) chat.value = `${date || "25 Dec"} ${count === 1 || count === 2 ? count : 2} extra makeup ${area || "Sector 12"} ${slot || "16:00"} 5000 each`;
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
  currentUser = result.user; render(result.state); authMsg(message);
  showView(currentUser.role === "admin" ? "admin" : currentUser.role);
}
$("#loginForm").onsubmit = async (e) => {
  e.preventDefault(); const f = new FormData(e.target);
  try { await finishAuth(await api("/api/auth/login", { email: f.get("email"), password: f.get("password") }), "Login successful."); }
  catch (err) { authMsg("⚠ " + err.message); }
};
$("#registerForm").onsubmit = async (e) => {
  e.preventDefault(); const f = new FormData(e.target);
  const body = Object.fromEntries(["role", "name", "email", "phone", "area", "shopName", "proofLink", "password"].map((k) => [k, f.get(k)])); body.whatsappOptIn = f.get("whatsappOptIn") === "on";
  body.dayRate = Number(f.get("dayRate"));
  try { await finishAuth(await api("/api/auth/register", body), "Account created. Profile is Pending admin approval."); }
  catch (err) { authMsg("⚠ " + err.message); }
};

$("#claimAdminForm") && ($("#claimAdminForm").onsubmit = async (e) => {
  e.preventDefault(); const f = new FormData(e.target);
  try { await finishAuth(await api("/api/admin/claim-production", { email: f.get("email"), password: f.get("password"), bootstrapSecret: f.get("bootstrapSecret") }, { demoSession: true }), "Production admin claimed. This admin now works in every browser."); }
  catch (err) { authMsg("\u26a0 " + err.message); }
});
$("#recoverAdminForm") && ($("#recoverAdminForm").onsubmit = async (e) => {
  e.preventDefault(); const f = new FormData(e.target);
  const body = Object.fromEntries(["name", "email", "phone", "area", "password", "bootstrapSecret"].map((k) => [k, f.get(k)]));
  try { await finishAuth(await api("/api/admin/recover-production", body), "Production admin created. Save this email and password — recovery is now closed."); }
  catch (err) { authMsg("\u26a0 " + err.message); }
});
function renderDemoBanner() {
  const b = $("#demoAccountBanner"); if (!b) return;
  b.hidden = !demoRole;
  if (demoRole) $("#demoAccountText").textContent = `Demo ${demoRole} \u00b7 ${t().demoIsolated}`;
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
document.querySelectorAll("[data-judge-demo]").forEach((b) => b.onclick = () => {
  showView("pool");
  const path = $("#judgeDemoPath");
  path?.scrollIntoView({ behavior: "smooth", block: "center" });
  path?.querySelector('[data-demo-role="salon"]')?.focus({ preventScroll: true });
});
$("#exitDemoBtn") && ($("#exitDemoBtn").onclick = () => { demoRole = ""; sessionStorage.removeItem("muhurat-demo-role"); renderDemoBanner(); showView("pool"); refresh().catch((e) => setMsg("\u26a0 " + humanError(e))); });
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
    [0.93, "₹4,500 shared fairly. Every salon keeps its guests."],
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
  document.querySelectorAll(".particles").forEach((box) => {
    for (let i = 0; i < 22; i++) {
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
    addEventListener("scroll", () => { if (ticking) return; ticking=true;
      requestAnimationFrame(() => { ticking=false;
        document.documentElement.style.setProperty("--par", (scrollY * 0.08) + "px"); }); }, { passive:true });
  }
})();

// Salon / Artist role cards: login cards jump to register with role chosen; register cards sync the role select.
function syncRegisterRole(role) {
  const sel = $("#registerRole"); if (sel) sel.value = role;
  document.querySelectorAll("[data-register-role]").forEach((b) => {
    const on = b.dataset.registerRole === role;
    b.classList.toggle("is-selected", on); b.setAttribute("aria-pressed", String(on));
  });
}
document.querySelectorAll("[data-register-role]").forEach((b) => b.onclick = () => syncRegisterRole(b.dataset.registerRole));
document.querySelectorAll("[data-role-choice]").forEach((b) => b.onclick = () => {
  syncRegisterRole(b.dataset.roleChoice);
  setAuthTab("register"); history.replaceState(null, "", "#auth-register"); window.scrollTo({ top: 0 });
});
