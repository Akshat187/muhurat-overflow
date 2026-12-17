import { STRINGS } from "./i18n.js";
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let pool = null, role = "demo-salon-c", lastState = null;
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
  { id: "admin", label: () => t().admin },
];
function renderRoles() {
  $("#roles").innerHTML = roles.map((r) =>
    `<button type="button" data-role="${r.id}" aria-pressed="${r.id === role}">${r.id === role ? "✓ " : ""}${esc(r.label())}</button>`).join("");
  document.querySelectorAll("[data-role]").forEach((b) => b.onclick = () => {
    role = b.dataset.role; renderRoles();
    if (role.startsWith("demo-")) $("#vendorSelect").value = role;
    if (lastState) renderVendors(lastState.vendors || []);
  });
}
function applyLang(next) {
  lang = next === "hi" ? "hi" : "en";
  localStorage.setItem("muhurat-lang", lang);
  document.documentElement.lang = lang;
  document.title = t().title;
  document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t()[el.dataset.i18n]; });
  document.querySelectorAll("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === lang)));
  updateDateHint(); renderRoles();
  if (lastState) render(lastState);
}
document.querySelectorAll("[data-lang]").forEach((b) => b.onclick = () => applyLang(b.dataset.lang));
const api = async (p, body) => {
  const r = await fetch(p, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.message || d.error || "Request failed");
  return d;
};
const setMsg = (m) => { $("#msg").textContent = m || ""; };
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
function renderVendors(vendors) {
  const bookable = vendors.filter((v) => v.status === "approved" || v.status === "demo");
  const sel = $("#vendorSelect"), keep = sel.value;
  sel.innerHTML = bookable.map((v) =>
    `<option value="${esc(v.id)}">${esc(v.shopName)}${v.verified ? " ✓" : ""}</option>`).join("");
  if (bookable.some((v) => v.id === keep)) sel.value = keep;
  else if (bookable.some((v) => v.id === role)) sel.value = role;
  $("#adminHint").hidden = role === "admin";
  $("#vendorList").innerHTML = vendors.map((v) => `
    <li>
      <div class="vhead"><b>${esc(v.shopName)}</b>${badgeFor(v)}</div>
      <div class="vmeta">${esc(v.area)} · ${esc(v.type)} · ${esc(v.workType)}${v.dayRate ? ` · ${inr(v.dayRate)}${t().perDay}` : ""} · ${t().phoneMasked}: ${esc(v.phoneMasked)}
      ${v.proofLink ? ` · <a href="${esc(v.proofLink)}" target="_blank" rel="noopener noreferrer">Maps/Instagram</a>` : ""}</div>
      ${v.status === "pending" && role === "admin" ? `<div class="vactions">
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
function render(state) {
  lastState = state; pool = state.pools[0] || null;
  $("#trace").textContent = state.trace.map((x) => JSON.stringify(x)).join("\n") || t().noEvents;
  renderVendors(state.vendors || []);
  if (!pool) {
    $("#counterNum").textContent = "0/6"; $("#barFill").style.width = "0";
    $("#bar").setAttribute("aria-valuenow", "0"); $("#bar").setAttribute("aria-label", t().progressLabel(0, 6));
    $("#counterText").textContent = t().poolEmpty; $("#slots").innerHTML = "";
    $("#assignCard").hidden = true; $("#stickySummary").textContent = "0/6"; return;
  }
  $("#counterNum").textContent = `${pool.counter}/${pool.threshold}`;
  $("#barFill").style.width = (pool.counter / pool.threshold * 100) + "%";
  $("#bar").setAttribute("aria-valuemax", pool.threshold);
  $("#bar").setAttribute("aria-valuenow", pool.counter);
  $("#bar").setAttribute("aria-label", t().progressLabel(pool.counter, pool.threshold));
  $("#counterText").textContent = pool.status === "open"
    ? t().needMore(pool.threshold - pool.counter, pool.area, fmtDate(pool.date), inr(4500))
    : t().poolStatusMap[pool.status] || pool.status;
  $("#stickySummary").textContent = `${pool.counter}/${pool.threshold} · ${t().poolStatusMap[pool.status] || pool.status}`;
  $("#slots").innerHTML = ["10:00", "13:00", "16:00"].map((s) => {
    const b = pool.bookings.filter((x) => x.slot === s);
    return `<div class="slot"><b>${s}</b><span>${b.map((x) => `${esc(x.vendor)} ×${x.count}`).join(", ") || t().empty}</span></div>`;
  }).join("");
  const a = pool.assignment;
  $("#assignCard").hidden = !a; if (!a) return;
  const totals = a.split.reduce((s, x) => ({ revenue: s.revenue + x.revenue, feeShare: s.feeShare + x.feeShare, keeps: s.keeps + x.keeps }), { revenue: 0, feeShare: 0, keeps: 0 });
  $("#assign").innerHTML = `
    <p><b>${esc(a.artist.name)}</b> · ${t().status}: <b>${esc(t().assignStatus[a.status] || a.status)}</b> · ${t().fullDayGuarantee} ${inr(a.guaranteeFee)}</p>
    <p><b>${t().route}</b></p>
    <ol class="route">${a.route.map((r) => `<li><b>${esc(r.slot)}</b><span>${esc(r.vendor)} ×${r.count}</span></li>`).join("")}</ol>
    <div class="table-wrap"><table>
      <thead><tr><th scope="col">${t().vendorShort}</th><th scope="col">${t().revenue}</th><th scope="col">${t().feeShare}</th><th scope="col">${t().keeps}</th></tr></thead>
      <tbody>${a.split.map((s) => `<tr>
        <td data-label="${t().vendorShort}"><span>${esc(s.vendor)}<small>${esc(s.slot)} · ×${s.count}</small></span></td>
        <td data-label="${t().revenue}">${inr(s.revenue)}</td>
        <td data-label="${t().feeShare}">${inr(s.feeShare)}</td>
        <td data-label="${t().keeps}"><b>${inr(s.keeps)}</b></td></tr>`).join("")}</tbody>
      <tfoot><tr>
        <td data-label="${t().total}"><span class="total-label">${t().total}</span></td>
        <td data-label="${t().revenue}">${inr(totals.revenue)}</td>
        <td data-label="${t().feeShare}">${inr(totals.feeShare)}</td>
        <td data-label="${t().keeps}">${inr(totals.keeps)}</td></tr></tfoot>
    </table></div>`;
  $("#artistActions").style.display = a.status === "awaiting_accept" ? "flex" : "none";
}
async function refresh() { render(await api("/api/state")); }
async function seed() { render(await api("/api/seed", {})); setMsg(t().seeded); }
$("#seedBtn").onclick = () => seed().catch((e) => setMsg("⚠ " + e.message));
$("#resetBtn").onclick = async () => { render(await api("/api/reset", {})); setMsg(""); };
$("#parseBtn").onclick = async (e) => {
  try {
    const d = await withBusy(e.currentTarget, t().reading, () => api("/api/parse", { text: $("#chat").value }));
    const f = $("#form");
    for (const k of ["date", "area", "slot", "count", "pricePer"]) if (d[k] != null) f.elements[k].value = d[k];
    updateDateHint();
    setMsg(Object.values(d).some((v) => v != null) ? t().chatRead(JSON.stringify(d)) : t().chatFail);
  } catch (err) { setMsg("⚠ " + err.message); }
};
$("#form").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const body = { vendorId: f.get("vendorId"), date: f.get("date"), area: f.get("area"), category: "party-makeup", slot: f.get("slot"), count: Number(f.get("count")), pricePer: Number(f.get("pricePer")), idempotencyKey: crypto.randomUUID() };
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
  try {
    await withBusy(btn, "…", () => api(ok ? "/api/accept" : "/api/reject", { poolId: pool.id, artistId: pool.assignment.artist.id }));
    setMsg(ok ? t().accepted : t().rejected); await refresh();
  } catch (e) { setMsg("⚠ " + e.message); }
};
$("#acceptBtn").onclick = (e) => respond(true, e.currentTarget);
$("#rejectBtn").onclick = (e) => respond(false, e.currentTarget);
function updateDateHint() { $("#dateHint").textContent = fmtDate($("#dateInput").value); }
$("#dateInput").addEventListener("change", updateDateHint);
applyLang(lang);
refresh().catch((e) => setMsg("⚠ " + e.message));
