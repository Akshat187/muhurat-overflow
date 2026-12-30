// In-browser demo engine.
//
// Why this exists: the public Amplify site must work for judges the moment
// they open it, even before/without the AWS backend being reachable. When
// the real API (API Gateway + Lambda + DynamoDB) answers, app.js uses it.
// When it does not, this engine runs the SAME demo rules in the browser and
// the UI honestly labels itself "Demo mode (in-browser)".
// Rules decide money/assignment here too; nothing is faked as live AWS.
export function demoDate(now = new Date()) {
  // Same Asia/Kolkata calendar calculation as backend src/rules.js demoDate(),
  // so browser demo and backend agree around midnight IST in any timezone.
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t) => Number(parts.find((x) => x.type === t).value);
  const f = new Date(Date.UTC(get("year"), get("month") - 1, get("day") + 14)).toISOString().slice(0, 10);
  return f > "2026-12-25" ? f : "2026-12-25";
}
const DEMO_DATE = demoDate();
const SLOTS = ["10:00", "13:00", "16:00"];
const ARTISTS = [
  { id: "priya", name: "Priya (demo artist)", area: "Sector 12", guaranteeFee: 4500, demo: true, rateLabel: "Demo example only — ₹4,500" },
  { id: "neha", name: "Neha (demo backup)", area: "Sector 12", guaranteeFee: 4800, demo: true, rateLabel: "Demo example only — ₹4,800" },
];
const SERVICES = {
  booking_added: "Demo engine (browser) — same rules as Lambda",
  threshold_triggered_once: "Demo engine (browser) — DynamoDB conditional write on AWS",
  booking_removed: "Demo engine (browser)",
  artist_accepted: "Demo engine (browser)",
  artist_rejected: "Demo engine (browser)",
  backup_reassigned: "Demo engine (browser) — Lambda rules on AWS",
  fee_approval_required: "Demo engine (browser) — salon approval needed for higher backup fee",
  revised_fee_approved: "Demo engine (browser) — salons approved revised fee",
  accepted_pending_fee_approval: "Demo engine (browser) — accepted, not confirmed yet",
  assignment_confirmed: "Demo engine (browser) — assignment confirmed",
  vendor_applied_pending: "Demo engine (browser)",
  vendor_approved_verified: "Demo engine (browser) — admin review",
  vendor_rejected: "Demo engine (browser) — admin review",
  chat_parsed: "Local Hinglish parser (Bedrock Nova Micro on AWS)",
  salon_committed_share: "Demo engine (browser) — salon committed its share",
  payment_simulation_paid: "Demo engine (browser) — SIMULATED payment, no money moved / no gateway / no settlement",
  artist_availability_updated: "Demo engine (browser) — artist availability updated",
};
const mask = (phone) => {
  const d = String(phone || "").replace(/\D/g, "");
  return d.length >= 4 ? "••••••" + d.slice(-4) : "—";
};

// Decide whether a failed/garbled API answer means "no backend here"
// (static Amplify hosting returns 403/404/405 for /api/*, some hosts return
// 200 + index.html). Domain errors from the real API use 400/409/422 and
// must NOT silently switch modes.
export function backendLooksUnreachable(path, status, body) {
  if ([403, 404, 405, 501].includes(status) || status >= 500) return true;
  if (path === "/api/state" && !(body && Array.isArray(body.pools) && Array.isArray(body.vendors))) return true;
  return false;
}

export function createDemoApi() {
  let vendors, pool, trace, seq, idem, availability;
  const push = (event, fields = {}) =>
    trace.push({ seq: trace.length + 1, at: new Date().toISOString(), event,
      tag: event === "chat_parsed" ? "ai-language" : "rules",
      service: SERVICES[event] || "Demo engine (browser)", ...fields });
  const pubVendor = (v) => ({ id: v.id, shopName: v.shopName, area: v.area, type: v.type, workType: v.workType,
    dayRate: v.dayRate, proofLink: v.proofLink, status: v.status, demo: !!v.demo,
    verified: v.status === "approved", phoneMasked: mask(v.phone) });
  const counter = () => (pool ? pool.bookings.reduce((s, x) => s + x.count, 0) : 0);
  const pubPool = () => {
    if (!pool) return null;
    const total = counter();
    const cutoff = new Date(pool.date + "T00:00:00Z"); cutoff.setUTCHours(cutoff.getUTCHours() - 48);
    const routeState = pool.status === "cancelled" ? "cancelled"
      : pool.status === "unfilled" ? "unfilled"
      : !pool.assignment?.artist ? "collecting"
      : pool.status === "confirmed" ? "confirmed"
      : pool.assignment.status === "accepted_pending_fee_approval" ? "accepted_pending_fee_approval"
      : (pool.assignment.rejectedBy || []).length || pool.assignment.feeApprovalRequired ? "backup_invited" : "invited";
    return { ...pool, routeState, demo: true, notices: pool.notices || [], releasedAt: pool.releasedAt || null,
      unfilledReason: pool.unfilledReason || null,
      bookings: pool.bookings.map((b) => ({ ...b, consentSlipText: b.customerConsent
        ? ["Muhurat Overflow — customer consent slip",
          "Customer consent: I confirm my customer agreed that a verified pooled artist may do this makeup at my salon; my salon remains responsible for the customer booking.",
          `Salon: ${b.vendor}`, `Pool: ${pool.date} · ${pool.area} · ${b.slot} · ${b.count} party makeup booking(s)`,
          `Consent recorded: ${b.customerConsentAt || "not recorded"}`,
          "No customer name or phone is stored in this slip."].join("\n") : null })),
      counter: total, threshold: 6, seatsLeft: Math.max(0, 6 - total),
      openSlots: SLOTS.filter((s) => pool.bookings.filter((x) => x.slot === s).reduce((n, x) => n + x.count, 0) < 2),
      cutoffAt: cutoff.toISOString(), timeline: ["open", "assigned", "confirmed"],
      routeLegs: (() => {
        const sorted = [...pool.bookings].sort((x, y) => timeMins(x.startTime || x.slot) - timeMins(y.startTime || y.slot));
        return sorted.slice(0, -1).map((a, i) => {
          const b = sorted[i + 1];
        if([a.lat,a.lng,b.lat,b.lng].some(x=>x===null||x===undefined))
          return{fromVendor:a.vendor,toVendor:b.vendor,travelMins:null,distanceKm:null,travelSource:"unknown-location",needsManualVerification:true,latestDepartureTime:null};
        const rad=d=>d*Math.PI/180,dLat=rad(b.lat-a.lat),dLng=rad(b.lng-a.lng);const h=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLng/2)**2;const straightKm=6371*2*Math.asin(Math.sqrt(h));const km=Math.round(straightKm*1.35*10)/10;const travel=Math.max(1,Math.ceil(straightKm*1.35/20*60));const buffer=Math.max(Number(a.bufferMins??15),Number(b.bufferMins??15),15);const slack=timeMins(b.startTime||b.slot)-(timeMins(a.startTime||a.slot)+a.count*Number(a.durationMins||60))-travel-buffer;
        return{fromVendor:a.vendor,toVendor:b.vendor,travelMins:travel,distanceKm:km,straightLineKm:Math.round(straightKm*10)/10,slackMins:slack,provisional:true,travelConfidence:"provisional-fallback",needsRouteVerification:slack<0,travelSource:"area-coordinates-fallback",latestDepartureTime:minsTime(timeMins(b.startTime||b.slot)-travel-buffer)};}); })() };
  };
  const state = () => ({
    pools: pool ? [pubPool()] : [],
    vendors: [...vendors.values()].map(pubVendor),
    trace,
    categories: { "party-makeup": { label: "Party Makeup", threshold: 6, guaranteeFee: 4500, slotCapacity: 2, slots: SLOTS, live: true } },
    demoDate: DEMO_DATE,
    availability, artists: ARTISTS,
    me: null, audit: [], pilot: { city: "Hyderabad", salons: "5-10", demoSeedLabelled: true },
    backend: { mode: "demo-browser", bedrock: false, auth: false, payments: false, paymentSimulation: true, services: ["Demo engine in this browser — sample data only, nothing saved to real accounts"] },
  });
  function seed() {
    vendors = new Map(); trace = []; seq = 0; idem = new Map();
    availability = { priya: { [DEMO_DATE]: [...SLOTS] }, neha: { [DEMO_DATE]: [...SLOTS] } };
    for (const v of [
      { id: "demo-salon-a", shopName: "Salon A (demo)", area: "Sector 12", type: "salon", dayRate: 9000, lat:17.4156,lng:78.4347 },
      { id: "demo-salon-b", shopName: "Salon B (demo)", area: "Sector 12", type: "salon", dayRate: 11000, lat:17.4239,lng:78.4738 },
      { id: "demo-salon-c", shopName: "Salon C (demo)", area: "Sector 12", type: "salon", dayRate: 14000, lat:17.4483,lng:78.3915 },
    ]) vendors.set(v.id, { ...v, ownerName: "Demo", phone: "", workType: "party-makeup", proofLink: "", status: "demo", demo: true });
    vendors.set("sample-glow", { id: "sample-glow", shopName: "Glow Studio (sample application)", ownerName: "Sample Owner",
      area: "Sector 12", phone: "9800000001", type: "salon", workType: "party-makeup", dayRate: 6000,
      proofLink: "https://www.instagram.com/", status: "pending", demo: true });
    pool = { id: `${DEMO_DATE}|sector 12|party-makeup`, date: DEMO_DATE, area: "Sector 12",
      category: "party-makeup", bookings: [], commitments: [], ledger: [], notices: [], status: "open", assignment: null, triggerCount: 0 };
    addBooking({ vendorId: "demo-salon-a", slot: "10:00", count: 2, pricePer: 5000, date: pool.date, area: pool.area }, "seed-a");
    addBooking({ vendorId: "demo-salon-b", slot: "13:00", count: 2, pricePer: 5000, date: pool.date, area: pool.area }, "seed-b");
  }
  function buildAssignment(artist, previous = null) {
    const route = [...pool.bookings].sort((a, b) => a.slot.localeCompare(b.slot))
      .map((x) => ({ slot: x.slot, startTime:x.startTime||x.slot, endTime:x.endTime, vendor: x.vendor, vendorId: x.vendorId || null, count: x.count, durationMins: x.durationMins || 60, travelMins: null, travelSource:"automatic-osrm-or-area-fallback", bufferMins:x.bufferMins??15, lat:x.lat??null,lng:x.lng??null }));
    // Same rule as Lambda: split by bookings (₹750/booking at 6/6),
    // largest-remainder rounding, frozen at lock.
    const totalBookings = pool.bookings.reduce((s, x) => s + x.count, 0);
    const exact = pool.bookings.map((x) => artist.guaranteeFee * x.count / totalBookings);
    const shares = exact.map(Math.floor);
    let remainder = artist.guaranteeFee - shares.reduce((s, n) => s + n, 0);
    for (const i of pool.bookings.map((_, i) => i).sort((a, b) => (exact[b] - shares[b]) - (exact[a] - shares[a]) || a - b)) {
      if (remainder <= 0) break; shares[i]++; remainder--;
    }
    const split = Object.freeze(pool.bookings.map((x, i) => {
      const revenue = x.count * x.pricePer;
      return Object.freeze({ vendor: x.vendor, vendorId: x.vendorId || null, slot: x.slot, count: x.count, revenue, feeShare: shares[i], keeps: revenue - shares[i], lowMargin: revenue - shares[i] <= 0 });
    }));
    const previousFee = previous ? previous.guaranteeFee : null;
    const feeApprovalRequired = previousFee !== null && artist.guaranteeFee > previousFee;
    const invitedAt = new Date();
    return { artist, status: "awaiting_accept", phase: "INVITED", route, split, splitFrozen: true, guaranteeFee: artist.guaranteeFee, rejectedBy: [],
      invitedAt: invitedAt.toISOString(),
      inviteExpiresAt: new Date(Math.min(invitedAt.getTime() + 12 * 3600e3,
        Math.max(invitedAt.getTime() + 3600e3, new Date(pool.date + "T00:00:00Z").getTime() - 12 * 3600e3))).toISOString(),
      inviteTimeoutHours: 12, artistRateSource: "demo_example_only",
      payments: split.map((x) => ({ vendor: x.vendor, vendorId: x.vendorId, amount: x.feeShare, status: "PENDING_SIMULATION", simulation: true })),
      feeApprovalRequired,
      feeApproval: { required: feeApprovalRequired, approved: !feeApprovalRequired, previousFee,
        newFee: artist.guaranteeFee, proposedAmount: artist.guaranteeFee,
        amountSource: "demo_example_only", amountPending: false,
        adminApprovalRequired: false, adminApprovedBy: null, proposedBy: null,
        pilotNote: "Pilot is free; no platform fee is fixed. Demo amount is an example only.", 
        previousSplit: previous ? previous.split.map((x) => ({ vendor: x.vendor, vendorId: x.vendorId || null, feeShare: x.feeShare, keeps: x.keeps })) : [],
        approvedBy: [] } };
  }
  const err = (code, message) => Object.assign(new Error(message), { code });
  const timeMins=(t)=>Number(String(t).slice(0,2))*60+Number(String(t).slice(3,5)||0);
  const minsTime=(m)=>`${String(Math.floor(m/60)).padStart(2,"0")}:${String(m%60).padStart(2,"0")}`;
  function assertRouteFeasible(bookings, stage = "booking") {
    const stops=[...bookings].map(b=>{const start=timeMins(b.startTime||b.slot);const work=b.count*Number(b.durationMins||60);return {...b,start,end:start+work,work};}).sort((a,b)=>a.start-b.start);
    for(let i=0;i<stops.length-1;i++){const a=stops[i],b=stops[i+1];let travel=0;
      if(a.vendorId!==b.vendorId&&[a.lat,a.lng,b.lat,b.lng].some(x=>x===null||x===undefined))
        throw err("ROUTE_LOCATION_UNKNOWN",`Route needs manual verification — salon location unknown for ${a.vendor} → ${b.vendor}. Add salon coordinates; travel is not guessed.`);
      let optimistic=travel;
      if([a.lat,a.lng,b.lat,b.lng].every(x=>x!==null&&x!==undefined)){const rad=d=>d*Math.PI/180,dLat=rad(b.lat-a.lat),dLng=rad(b.lng-a.lng);const h=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLng/2)**2;const straightKm=6371*2*Math.asin(Math.sqrt(h));travel=Math.max(1,Math.ceil(straightKm*1.35/20*60));optimistic=Math.max(1,Math.ceil(straightKm/25*60));}
      const buffer=Math.max(Number(a.bufferMins??15),Number(b.bufferMins??15),15),earliest=a.end+travel+buffer;
      // Step 3 mirror: provisional-tight may collect, never confirm.
      if(b.start<earliest && stage==="confirm" && b.start>=a.end+optimistic+buffer)
        throw err("ROUTE_PROVISIONAL_TOO_TIGHT",`Route cannot be confirmed yet — ${a.vendor} → ${b.vendor} travel is a provisional conservative estimate (${travel} min + ${buffer} min buffer, earliest possible start ${minsTime(earliest)}, next starts ${minsTime(b.start)}) with no OSRM road route to verify it.`);
      if(b.start<a.end+optimistic+buffer) throw err("ROUTE_TOO_TIGHT",`Route too tight — impossible route ${minsTime(a.start)}–${minsTime(a.end)} at ${a.vendor} → next starts ${minsTime(b.start)} at ${b.vendor}: need ${travel} min travel + ${buffer} min buffer, earliest possible start ${minsTime(earliest)} (short by ${earliest-b.start} min). Move the appointment later or reduce duration/travel.`);}
  }
  function addBooking(b, key) {
    if (key && idem.has(key)) return { ...idem.get(key), duplicate: true };
    const v = vendors.get(b.vendorId);
    if (!v) throw err("NO_VENDOR", "Vendor not found — join and get verified first");
    if (v.status === "pending") throw err("VENDOR_PENDING", "Vendor is pending admin approval and cannot add bookings yet");
    if (v.status === "rejected") throw err("VENDOR_REJECTED", "Vendor application was rejected and cannot add bookings");
    if (!SLOTS.includes(b.slot)) throw err("BAD_SLOT", `Slot must be one of ${SLOTS.join(", ")}`);
    if (!Number.isInteger(b.count) || b.count < 1 || b.count > 2) throw err("BAD_COUNT", "Count must be 1–2 per slot");
    if (!(b.pricePer > 0)) throw err("BAD_PRICE", "Price per booking must be positive");
    b = { ...b, vendor:v.shopName, startTime:b.startTime||b.slot, durationMins: Number(b.durationMins || 60), travelMins: null, bufferMins:Number(b.bufferMins??15), lat:b.lat??v.lat??null, lng:b.lng??v.lng??null }; b.endTime=minsTime(timeMins(b.startTime)+b.count*b.durationMins);
    if (!(b.durationMins >= 15 && b.durationMins <= 180)) throw err("BAD_DURATION", "Makeup duration must be 15–180 minutes per booking");
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.startTime)) throw err("BAD_START_TIME","Appointment start time must be HH:MM (24-hour)");
    if (!(b.bufferMins>=15&&b.bufferMins<=90)) throw err("BAD_BUFFER","Safety buffer must be 15–90 minutes");
    if (!pool || pool.date !== b.date || pool.area.toLowerCase() !== String(b.area || "").trim().toLowerCase()) {
      if (pool && counter() > 0 && pool.status === "open")
        throw err(pool.date !== b.date ? "BAD_DATE" : "BAD_AREA", `Demo pool is for ${pool.date}, ${pool.area}`);
      pool = { id: `${b.date}|${String(b.area).trim().toLowerCase()}|party-makeup`, date: b.date,
        area: String(b.area).trim(), category: "party-makeup", bookings: [], commitments: [], ledger: [], notices: [], status: "open", assignment: null, triggerCount: 0 };
    }
    if (pool.status !== "open") throw err("POOL_CLOSED", `Pool is ${pool.status}`);
    const salonIds = new Set(pool.bookings.map((x) => x.vendorId || x.vendor));
    if (!salonIds.has(v.id) && salonIds.size >= 3)
      throw err("POOL_SALON_LIMIT", "Only 3 salons per pool — one artist route covers 3 nearby salons. Start a new pool for another area/date.");
    const slotUsed = pool.bookings.filter((x) => x.slot === b.slot).reduce((s, x) => s + x.count, 0);
    if (slotUsed + b.count > 2)
      throw err("SLOT_FULL", `${b.slot} slot full (${slotUsed}/2). Pick another slot — one artist cannot be in two salons at once.`);
    if (counter() + b.count > 6) throw err("OVER_THRESHOLD", `Only ${6 - counter()} places left in this pool`);
    assertRouteFeasible([...pool.bookings, b]);
    pool.bookings.push({ vendor: v.shopName, vendorId: v.id, slot: b.slot, startTime:b.startTime,endTime:b.endTime,count: b.count, pricePer: b.pricePer, durationMins: b.durationMins, travelMins: null, travelSource:"area-coordinates-fallback",bufferMins:b.bufferMins,lat:b.lat,lng:b.lng,
      customerConsent: b.customerConsent === true,
      customerConsentAt: b.customerConsent === true ? new Date().toISOString() : null,
      customerConsentVersion: b.customerConsent === true ? "customer-consent-v1" : null });
    push("booking_added", { pool: pool.id, counter: `${counter()}/6` });
    let triggered = false;
    if (counter() === 6 && pool.triggerCount === 0) {
      pool.triggerCount++; pool.status = "assigned"; triggered = true;
      pool.assignment = buildAssignment(ARTISTS[0]);
      push("threshold_triggered_once", { pool: pool.id, artist: ARTISTS[0].id });
    }
    const result = { pool: pubPool(), triggered };
    if (key) idem.set(key, result);
    return result;
  }
  function markUnfilled(reason) {
    const a = pool.assignment || {};
    pool.status = "unfilled"; pool.releasedAt = new Date().toISOString(); pool.unfilledReason = reason;
    pool.assignment = { ...a, artist: null, lastArtist: a.artist || null,
      status: "unfilled", phase: "UNFILLED", unfilledReason: reason,
      payments: (a.payments || []).map((x) => ({ ...x,
        status: x.status === "PAID_SIMULATION" ? "REFUND_PENDING_SIMULATION" : "REFUND_PENDING" })) };
    pool.notices = pool.notices || [];
    pool.notices.push({ id: `${pool.id}:pool_unfilled`, type: "pool_unfilled", channel: "in_app",
      at: pool.releasedAt, poolId: pool.id,
      message: "No artist could take this pool. The pool is unfilled/released, not confirmed. Any submitted payment is refund-pending; arrange customer cover or join another pool." });
    push("pool_unfilled", { pool: pool.id, reason });
  }
  function parseChat(text) {
    const t = " " + String(text || "").toLowerCase() + " ";
    const months = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };
    const dm = t.match(/(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/);
    const count = t.match(/(\d+)\s*(extra|booking|makeup|client)/);
    const price = t.match(/(\d{3,5})\s*(each|rs|₹|\/-)?\s*$/);
    const area = String(text || "").match(/sector\s*\d+/i);
    let slot = null;
    if (/\b10\s*(am|:00)?\b/.test(t)) slot = "10:00";
    else if (/\b1\s*(pm|:00)?\b/.test(t) || /\b13:00\b/.test(t)) slot = "13:00";
    else if (/\b4\s*(pm|:00)?\b/.test(t) || /\b16:00\b/.test(t)) slot = "16:00";
    const nowD = new Date();
    let year = nowD.getFullYear();
    if (dm && months[dm[2]] < nowD.getMonth() + 1) year += 1;
    const out = { date: dm ? `${year}-${String(months[dm[2]]).padStart(2, "0")}-${String(dm[1]).padStart(2, "0")}` : null,
      category: /makeup/.test(t) ? "party-makeup" : null, count: count ? Number(count[1]) : null, slot,
      area: area ? area[0].replace(/\s+/g, " ").replace(/sector/i, "Sector") : null,
      pricePer: price ? Number(price[1]) : null, source: "local-parser" };
    push("chat_parsed", { source: out.source, slot: out.slot, count: out.count });
    return out;
  }
  seed();
  return {
    state,
    handle(method, path, body = {}) {
      try {
        if (path.startsWith("/api/auth/")) return { status: 503, body: { error: "AUTH_BACKEND_UNAVAILABLE", message: "Accounts need the live backend. Demo mode cannot log you in." } };
        if (path === "/api/state" || path === "/healthz") return { status: 200, body: path === "/healthz" ? { ok: true, service: "muhurat-overflow-demo" } : state() };
        if (path === "/api/seed") { seed(); return { status: 200, body: state() }; }
        if (path === "/api/reset") { seed(); pool.bookings = []; pool.commitments = []; pool.status = "open"; pool.assignment = null; pool.triggerCount = 0; trace = []; return { status: 200, body: state() }; }
        if (path === "/api/bookings") return { status: 201, body: addBooking(body, body.idempotencyKey) };
        if (path === "/api/bookings/cancel") {
          if (pool.status !== "open") throw err("POOL_CLOSED", "Pool already reached 6/6 — bookings cannot be removed now");
          const removed = pool.bookings.filter((x) => x.vendorId === body.vendorId);
          if (!removed.length) throw err("NO_BOOKING", "No booking from this vendor in the pool");
          const removedCount = removed.reduce((s, x) => s + x.count, 0);
          pool.bookings = pool.bookings.filter((x) => x.vendorId !== body.vendorId);
          if (Array.isArray(pool.commitments))
            pool.commitments = pool.commitments.filter((id) => id !== body.vendorId);
          push("booking_removed", { pool: pool.id, vendor: body.vendorId, count: removedCount });
          return { status: 200, body: { pool: pubPool(), state: state() } };
        }
        if (path === "/api/pools/cancel") {
          if (["cancelled", "released", "unfilled", "confirmed"].includes(pool.status))
            throw err("POOL_NOT_CANCELLABLE", `A ${pool.status} pool cannot be cancelled here`);
          pool.previousStatus = pool.status; pool.status = "cancelled"; pool.cancelledAt = new Date().toISOString();
          if (pool.assignment) { pool.assignment.status = "cancelled"; pool.assignment.phase = "CANCELLED"; }
          push("pool_cancelled", { pool: pool.id });
          return { status: 200, body: { pool: pubPool(), state: state() } };
        }
        if (path === "/api/pools/recover") {
          if (!["cancelled", "released", "unfilled"].includes(pool.status))
            throw err("POOL_NOT_RECOVERABLE", `A ${pool.status} pool does not need recovery`);
          if (pool.date < demoDate())
            throw err("POOL_EXPIRED", "Pool date has passed and cannot be recovered");
          pool.cancelledAt = null; pool.releasedAt = null; pool.unfilledReason = null;
          if (counter() >= 6) {
            pool.status = "assigned";
            pool.assignment = pool.assignment?.artist
              ? { ...pool.assignment, status: "awaiting_accept", phase: "INVITED" }
              : buildAssignment(ARTISTS[0], pool.assignment || null);
          } else { pool.status = "open"; pool.assignment = null; pool.triggerCount = 0; }
          push("pool_recovered", { pool: pool.id });
          return { status: 200, body: { pool: pubPool(), state: state() } };
        }
        if (path === "/api/parse") return { status: 200, body: parseChat(body.text || "") };
        if (path === "/api/commit-share") {
          if (pool.status !== "open") throw err("POOL_CLOSED", "Pool already locked — commitment is taken before lock");
          const mine = pool.bookings.filter((x) => (x.vendorId || x.vendor) === body.vendorId);
          if (!mine.length)
            throw err("NOT_IN_POOL", "Only a salon in this pool can commit its share");
          if (!mine.every((x) => x.customerConsent) && body.customerConsent !== true)
            throw err("CUSTOMER_CONSENT_REQUIRED", "Customer consent is required before committing: confirm your customer agreed that a verified pooled artist may do this makeup at your salon.");
          if (!mine.every((x) => x.customerConsent))
            for (const b of mine) { b.customerConsent = true; b.customerConsentAt = new Date().toISOString(); b.customerConsentVersion = "customer-consent-v1"; }
          pool.commitments = pool.commitments || [];
          if (!pool.commitments.includes(body.vendorId)) {
            pool.commitments.push(body.vendorId);
            push("salon_committed_share", { pool: pool.id, vendor: body.vendorId });
          }
          return { status: 200, body: pubPool() };
        }
        if (path === "/api/approve-fee") {
          const a = pool?.assignment;
          if (!a) throw err("NO_ASSIGNMENT", "No assignment for this pool");
          if (!a.feeApprovalRequired) throw err("NO_FEE_APPROVAL", "No revised fee approval is needed for this assignment");
          if (!a.feeApproval.approved) {
            const salonIds = [...new Set(pool.bookings.map((x) => x.vendorId || x.vendor))];
            if (body.vendorId && !salonIds.includes(body.vendorId))
              throw err("NOT_IN_POOL", "Only a salon in this pool can approve the revised fee");
            for (const id of body.vendorId ? [body.vendorId] : salonIds)
              if (!a.feeApproval.approvedBy.includes(id)) a.feeApproval.approvedBy.push(id);
            if (salonIds.every((id) => a.feeApproval.approvedBy.includes(id))) {
              a.feeApproval.approved = true;
              push("revised_fee_approved", { pool: pool.id, artist: a.artist.id });
              if (a.status === "accepted_pending_fee_approval") {
                a.status = "accepted"; a.phase = "CONFIRMED"; pool.status = "confirmed";
                push("assignment_confirmed", { pool: pool.id, artist: a.artist.id });
              }
            }
          }
          return { status: 200, body: pubPool() };
        }
        if (path === "/api/accept" || path === "/api/reject") {
          const a = pool?.assignment;
          if (!a) throw err("NO_ASSIGNMENT", "No assignment for this pool");
          if (a.artist.id !== body.artistId) throw err("WRONG_ARTIST", "Only the assigned artist can respond");
          if (path === "/api/accept" && (a.status === "accepted" || a.status === "accepted_pending_fee_approval"))
            return { status: 200, body: pubPool() };
          if (a.status !== "awaiting_accept") throw err("ALREADY_DECIDED", "Assignment already decided");
          if (path === "/api/accept") {
            const avail = availability?.[body.artistId]?.[pool.date];
            if (avail) { const missing = a.route.map((r) => r.slot).filter((slot) => !avail.includes(slot));
              if (missing.length) throw err("ARTIST_UNAVAILABLE", `Artist unavailable at ${missing.join(", ")} on ${pool.date} — reject to invite backup`); }
            assertRouteFeasible(pool.bookings, "confirm");
            push("artist_accepted", { pool: pool.id, artist: body.artistId });
            if (a.feeApprovalRequired && !a.feeApproval.approved) {
              a.status = "accepted_pending_fee_approval"; a.phase = "ACCEPTED"; pool.status = "assigned";
              push("accepted_pending_fee_approval", { pool: pool.id, artist: body.artistId });
            } else {
              a.status = "accepted"; a.phase = "CONFIRMED"; pool.status = "confirmed";
              push("assignment_confirmed", { pool: pool.id, artist: body.artistId });
            }
          } else {
            a.rejectedBy.push(body.artistId); push("artist_rejected", { pool: pool.id, artist: body.artistId });
            const backup = ARTISTS.find((x) => !a.rejectedBy.includes(x.id));
            if (backup) { const rejectedBy = a.rejectedBy; pool.assignment = buildAssignment(backup, a); pool.assignment.rejectedBy = rejectedBy;
              push("backup_reassigned", { pool: pool.id, artist: backup.id });
              if (pool.assignment.feeApprovalRequired) push("fee_approval_required", { pool: pool.id, artist: backup.id }); }
            else markUnfilled("all_artists_rejected");
          }
          return { status: 200, body: pubPool() };
        }
        if (path === "/api/pay-simulation") {
          const a = pool?.assignment;
          if (!a) throw err("NO_ASSIGNMENT", "No assignment for this pool");
          if (pool.status !== "confirmed" || a.phase !== "CONFIRMED")
            throw err("NOT_CONFIRMED", "Payment simulation opens only after assignment is CONFIRMED");
          const payment = (a.payments || []).find((x) => x.vendorId === body.vendorId);
          if (!payment) throw err("NOT_IN_POOL", "Only a salon in this pool can pay its share (simulation)");
          if (payment.status !== "PAID_SIMULATION") {
            payment.status = "PAID_SIMULATION"; payment.paidAt = new Date().toISOString();
            pool.ledger = pool.ledger || [];
            pool.ledger.push({ id: `sim-${pool.ledger.length + 1}`, type: "payment_simulation", simulation: true, vendorId: body.vendorId, vendor: payment.vendor, amount: payment.amount, status: "PAID_SIMULATION", at: payment.paidAt });
            push("payment_simulation_paid", { pool: pool.id, vendor: body.vendorId });
          }
          return { status: 200, body: pubPool() };
        }
        if (path === "/api/availability") {
          if (!ARTISTS.some((a) => a.id === body.artistId)) throw err("NO_ARTIST", "Artist not found");
          if (!Array.isArray(body.slots) || body.slots.some((x) => !SLOTS.includes(x))) throw err("BAD_SLOT", "Bad slot");
          if (pool && pool.date === body.date && ["assigned", "confirmed"].includes(pool.status) &&
              (pool.status === "confirmed" || ["awaiting_accept", "accepted_pending_fee_approval", "accepted"].includes(pool.assignment?.status)) &&
              pool.assignment?.artist?.id === body.artistId && pool.assignment.route.some((r) => !body.slots.includes(r.slot)))
            throw err("RESERVED_SLOT_LOCKED", `Reserved route slot cannot be removed: you are ${pool.assignment.status === "accepted" ? "CONFIRMED" : "invited/reserved"} for ${pool.area} on ${body.date}. Reject the route first if you cannot do it.`);
          availability[body.artistId] = availability[body.artistId] || {};
          availability[body.artistId][body.date] = [...new Set(body.slots)].sort();
          push("artist_availability_updated", { artist: body.artistId });
          return { status: 200, body: { artistId: body.artistId, date: body.date, slots: availability[body.artistId][body.date], state: state() } };
        }
        if (path === "/api/jobs/run") {
          const now = body.now ? new Date(body.now) : new Date();
          const jobs = [];
          const a = pool?.assignment;
          if (pool?.status === "assigned" && a?.status === "awaiting_accept" && a.artist &&
              a.inviteExpiresAt && now >= new Date(a.inviteExpiresAt)) {
            const timedOut = a.artist.id;
            a.rejectedBy = [...new Set([...(a.rejectedBy || []), timedOut])];
            const backup = ARTISTS.find((x) => !a.rejectedBy.includes(x.id));
            if (backup) { const rejectedBy = a.rejectedBy; pool.assignment = buildAssignment(backup, a); pool.assignment.rejectedBy = rejectedBy;
              jobs.push({ type: "artist_invite_timeout_backup", pool: pool.id, artist: timedOut, backup: backup.id }); }
            else { markUnfilled("all_artists_rejected_or_timed_out");
              jobs.push({ type: "pool_unfilled_artist_timeout", pool: pool.id, artist: timedOut }); }
          }
          return { status: 200, body: { jobs, state: state() } };
        }
        if (path === "/api/vendors") {
          const phone = String(body.phone || "").replace(/[\s-]/g, "");
          if (String(body.shopName || "").trim().length < 2) throw err("BAD_SHOP", "Shop / artist name required");
          if (!/^[6-9]\d{9}$/.test(phone)) throw err("BAD_PHONE", "Enter a valid 10-digit Indian mobile number");
          if (!/^https:\/\//.test(String(body.proofLink || ""))) throw err("BAD_PROOF", "Add a Google Maps or Instagram link (https://…)");
          if (!(Number(body.dayRate) > 0)) throw err("BAD_RATE", "Day rate must be positive");
          for (const v of vendors.values()) if (v.phone === phone && v.status !== "rejected")
            throw err("DUPLICATE_VENDOR", "This phone number has already applied");
          const id = "vendor-" + (++seq);
          const v = { id, shopName: String(body.shopName).trim(), ownerName: body.ownerName || "", area: body.area || "",
            phone, type: body.type === "artist" ? "artist" : "salon", workType: body.workType || "party-makeup",
            dayRate: Number(body.dayRate), proofLink: body.proofLink, status: "pending", demo: false };
          vendors.set(id, v); push("vendor_applied_pending", { vendor: id });
          return { status: 201, body: { vendor: pubVendor(v), state: state() } };
        }
        const review = path.match(/^\/api\/vendors\/([^/]+)\/(approve|reject)$/);
        if (review) return { status: 401, body: { error: "AUTH_REQUIRED", message: "Only a logged-in admin can approve vendors." } };
        if (path === "/api/vendors/find") {
          const want = String(body.area || "").trim().toLowerCase();
          const hasCoords = Number.isFinite(Number(body.lat)) && Number.isFinite(Number(body.lng)) && body.lat != null && body.lng != null;
          const distKm = (v) => { if (!hasCoords || v.lat == null || v.lng == null) return null;
            const rad=d=>d*Math.PI/180,dLat=rad(v.lat-body.lat),dLng=rad(v.lng-body.lng);
            const h=Math.sin(dLat/2)**2+Math.cos(rad(body.lat))*Math.cos(rad(v.lat))*Math.sin(dLng/2)**2;
            return Math.round(6371*2*Math.asin(Math.sqrt(h))*10)/10; };
          const found = [...vendors.values()]
            .filter((v) => v.status === "approved" || v.status === "demo")
            .filter((v) => v.dayRate > 0 && (!body.budget || v.dayRate <= Number(body.budget)))
            .filter((v) => hasCoords || !want || v.area.toLowerCase().includes(want) || want.includes(v.area.toLowerCase()))
            .map((v) => ({ ...pubVendor(v), distanceKm: distKm(v), contactAvailable: false }))
            .sort((a, b) => hasCoords ? ((a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9) || a.dayRate - b.dayRate) : a.dayRate - b.dayRate);
          return { status: 200, body: { vendors: found } };
        }
        return { status: 404, body: { error: "NOT_FOUND", message: "Route not found" } };
      } catch (e) {
        return { status: 422, body: { error: e.code || "ERROR", message: e.message } };
      }
    },
  };
}
