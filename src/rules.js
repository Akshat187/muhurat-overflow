// Muhurat Overflow Trimmed V2 — deterministic rules engine.
// Rules decide money and assignment. AI (Bedrock) only parses language.
import { createHash } from "node:crypto";
import { pushTrace } from "./trace.js";
export const MAX_BOOKINGS_PER_POOL = 6;
export const MAX_SALONS_PER_POOL = 3;
export const CATEGORIES = {
  "party-makeup": { label: "Party Makeup", threshold: MAX_BOOKINGS_PER_POOL, guaranteeFee: 4500, slotCapacity: 2, slots: ["10:00", "13:00", "16:00"], live: true },
  // Config-only proof of extensibility (not built end-to-end in hackathon):
  "mehndi": { label: "Mehndi", threshold: 8, guaranteeFee: 6000, slotCapacity: 3, slots: ["09:00", "13:00", "17:00"], live: false },
  "room-heaters": { label: "Room Heaters", threshold: 20, guaranteeFee: 8000, slotCapacity: 10, slots: ["12:00", "18:00"], live: false },
};
export const ARTISTS = [
  { id: "priya", name: "Priya (demo artist)", area: "Sector 12", guaranteeFee: 4500 },
  { id: "neha", name: "Neha (demo backup)", area: "Sector 12", guaranteeFee: 4800 },
];
export const DEMO_SLOTS = ["10:00", "13:00", "16:00"];
export function defaultAvailability() {
  return { priya: { "2026-12-25": [...DEMO_SLOTS] }, neha: { "2026-12-25": [...DEMO_SLOTS] } };
}
export class RuleError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

export function createStore() {
  return { pools: new Map(), idempotency: new Map(), trace: [], vendors: new Map(), vendorSeq: 0, availability: defaultAvailability(), users: new Map(), sessions: new Map(), audit: [], userSeq: 0 };
}
const key = (b) => `${b.date}|${b.area.trim().toLowerCase()}|${b.category}`;


// ---- Vendor verification (Level 2 hackathon build) ----
// Join -> Pending -> admin Approve/Reject -> Verified badge. Only approved
// (or clearly-labelled demo) vendors can add bookings. Phone stays masked in
// every public view; OTP/photo/location checks are real-launch steps, not claimed here.
export const DEMO_VENDORS = [
  { id: "demo-salon-a", shopName: "Salon A (demo)", area: "Sector 12", type: "salon", dayRate: 9000, lat: 17.4156, lng: 78.4347 },
  { id: "demo-salon-b", shopName: "Salon B (demo)", area: "Sector 12", type: "salon", dayRate: 11000, lat: 17.4239, lng: 78.4738 },
  { id: "demo-salon-c", shopName: "Salon C (demo)", area: "Sector 12", type: "salon", dayRate: 14000, lat: 17.4483, lng: 78.3915 },
];
export function seedDemoVendors(store) {
  for (const v of DEMO_VENDORS)
    store.vendors.set(v.id, { ...v, ownerName: "Demo", phone: "", workType: "party-makeup", dayRate: v.dayRate || 0, proofLink: "", status: "demo", demo: true });
  // One labelled sample application so the admin approve flow is demoable.
  store.vendors.set("sample-glow", { id: "sample-glow", shopName: "Glow Studio (sample application)", ownerName: "Sample Owner", area: "Sector 12", phone: "9800000001", type: "salon", workType: "party-makeup", dayRate: 6000, proofLink: "https://www.instagram.com/", status: "pending", demo: true });
  return store;
}
export function maskPhone(phone) {
  const d = String(phone || "").replace(/\D/g, "");
  return d.length >= 4 ? "••••••" + d.slice(-4) : "—";
}
export const normalizeProofLink = (link) => {
  try { const u = new URL(String(link || "").trim());
    return (u.hostname.toLowerCase().replace(/^www\./, "") + u.pathname.replace(/\/+$/, "").toLowerCase());
  } catch { return String(link || "").trim().toLowerCase().replace(/\/+$/, ""); }
};
export function publicVendor(v, store = null) {
  const proofKey = normalizeProofLink(v.proofLink);
  const duplicateProof = !!(store && proofKey && [...store.vendors.values()].some((x) =>
    x.id !== v.id && x.status !== "rejected" && normalizeProofLink(x.proofLink) === proofKey));
  return { id: v.id, shopName: v.shopName, area: v.area, city: v.city || "Hyderabad", type: v.type, workType: v.workType,
    dayRate: v.dayRate, proofLink: v.proofLink, status: v.status, demo: !!v.demo,
    ownerUserId: v.ownerUserId || null, duplicateProof,
    verified: v.status === "approved",
    verifiedLabel: v.status === "approved" ? "Verified (manual pilot)" : null, lat: v.lat ?? null, lng: v.lng ?? null,
    phoneMasked: v.phone ? maskPhone(v.phone) : (v.phoneMasked || "—") };
}
export function joinVendor(store, input) {
  const shopName = String(input.shopName || "").trim();
  const ownerName = String(input.ownerName || "").trim();
  const area = String(input.area || "").trim();
  const phone = String(input.phone || "").replace(/[\s-]/g, "");
  const type = input.type === "artist" ? "artist" : "salon";
  const workType = String(input.workType || "party-makeup").trim();
  const dayRate = Number(input.dayRate);
  const proofLink = String(input.proofLink || "").trim();
  const lat = input.lat === "" || input.lat == null ? null : Number(input.lat);
  const lng = input.lng === "" || input.lng == null ? null : Number(input.lng);
  if ((lat === null) !== (lng === null) || (lat !== null && (!(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180))))
    throw new RuleError("BAD_COORDS", "Salon coordinates must be a valid latitude/longitude pair");
  if (shopName.length < 2 || shopName.length > 80) throw new RuleError("BAD_SHOP", "Shop / artist name required (2–80 characters)");
  if (ownerName.length < 2) throw new RuleError("BAD_OWNER", "Owner name required");
  if (!area) throw new RuleError("BAD_AREA", "Area required");
  if (!/^[6-9]\d{9}$/.test(phone)) throw new RuleError("BAD_PHONE", "Enter a valid 10-digit Indian mobile number");
  let proofUrl = null;
  try { proofUrl = new URL(proofLink); } catch { /* handled below */ }
  if (!proofUrl || proofUrl.protocol !== "https:" || !proofUrl.hostname.includes("."))
    throw new RuleError("BAD_PROOF", "Add a Google Maps or Instagram link (https://…)");
  if (!(dayRate > 0) || dayRate > 1000000) throw new RuleError("BAD_RATE", "Day rate must be positive");
  for (const v of store.vendors.values())
    if ((v.phone === phone || (v.phoneHash && v.phoneHash === createHash("sha256").update(phone).digest("hex"))) && v.status !== "rejected")
      throw new RuleError("DUPLICATE_VENDOR", "This phone number has already applied");
  const id = "vendor-" + (++store.vendorSeq);
  const vendor = { id, shopName, ownerName, area, city: "Hyderabad", phone, type, workType, dayRate, proofLink, lat, lng, status: "pending", demo: false, ownerUserId: input.ownerUserId || null };
  store.vendors.set(id, vendor);
  pushTrace(store, "vendor_applied_pending", { vendor: id });
  return publicVendor(vendor, store);
}
export function reviewVendor(store, vendorId, approve) {
  const v = store.vendors.get(vendorId);
  if (!v) throw new RuleError("NO_VENDOR", "Vendor not found");
  if (v.status !== "pending") throw new RuleError("ALREADY_REVIEWED", `Vendor is already ${v.status}`);
  v.status = approve ? "approved" : "rejected";
  pushTrace(store, approve ? "vendor_approved_verified" : "vendor_rejected", { vendor: vendorId });
  return publicVendor(v, store);
}
export function requireBookableVendor(store, vendorId) {
  const v = store.vendors.get(vendorId);
  if (!v) throw new RuleError("NO_VENDOR", "Vendor not found — join and get verified first");
  if (v.status === "pending") throw new RuleError("VENDOR_PENDING", "Vendor is pending admin approval and cannot add bookings yet");
  if (v.status === "rejected") throw new RuleError("VENDOR_REJECTED", "Vendor application was rejected and cannot add bookings");
  return v; // approved (verified) or demo (labelled sample)
}

export function validateBooking(b, today = new Date().toISOString().slice(0, 10)) {
  const cfg = CATEGORIES[b.category];
  if (!cfg) throw new RuleError("BAD_CATEGORY", "Unknown category");
  if (!cfg.live) throw new RuleError("CATEGORY_NOT_LIVE", `${cfg.label} is config-only in this demo`);
  if (!b.vendor?.trim()) throw new RuleError("BAD_VENDOR", "Vendor name required");
  const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(b.date || "") ? new Date(b.date + "T00:00:00Z") : null;
  if (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== b.date || b.date < today)
    throw new RuleError("BAD_DATE", "Date must be a real date, today or later (YYYY-MM-DD)");
  if (!b.area?.trim()) throw new RuleError("BAD_AREA", "Area required");
  if (!cfg.slots.includes(b.slot)) throw new RuleError("BAD_SLOT", `Slot must be one of ${cfg.slots.join(", ")}`);
  if (!Number.isInteger(b.count) || b.count < 1 || b.count > cfg.slotCapacity)
    throw new RuleError("BAD_COUNT", `Count must be 1–${cfg.slotCapacity} per slot`);
  if (!(b.pricePer > 0) || b.pricePer > 100000) throw new RuleError("BAD_PRICE", "Price per booking must be positive");
  if (b.durationMins !== undefined && (!Number.isFinite(Number(b.durationMins)) || Number(b.durationMins) < 15 || Number(b.durationMins) > 180))
    throw new RuleError("BAD_DURATION", "Makeup duration must be 15–180 minutes per booking");
  // travelMins from a client is IGNORED: travel is calculated automatically
  // from salon coordinates via OSRM (area-coordinate fallback), never guessed.
  if (b.startTime !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.startTime))
    throw new RuleError("BAD_START_TIME", "Appointment start time must be HH:MM (24-hour)");
  if (b.bufferMins !== undefined && (!Number.isFinite(Number(b.bufferMins)) || Number(b.bufferMins) < 15 || Number(b.bufferMins) > 90))
    throw new RuleError("BAD_BUFFER", "Safety buffer must be 15–90 minutes");
  const hasLat = b.lat !== undefined && b.lat !== null && b.lat !== "", hasLng = b.lng !== undefined && b.lng !== null && b.lng !== "";
  if (hasLat !== hasLng || (hasLat && (!(Number(b.lat) >= -90 && Number(b.lat) <= 90) || !(Number(b.lng) >= -180 && Number(b.lng) <= 180))))
    throw new RuleError("BAD_COORDS", "Salon coordinates must be a valid latitude/longitude pair");
  return cfg;
}

// ChatGPT P0: real appointment intervals are enforced, not advisory.
// Each stop: startTime + count*durationMins = endTime. Next stop must start
// at/after prevEnd + travel + safety buffer. Travel uses salon coordinates
// (haversine planning estimate, 25 km/h, no live traffic) when both stops
// have them, otherwise the declared travel estimate. Zero-gap and overlaps
// at different salons are rejected at booking add AND artist accept.
export const AREA_COORDS = {
  "banjara hills":[17.4156,78.4347],"jubilee hills":[17.4239,78.4738],"madhapur":[17.4483,78.3915],
  "hitech city":[17.4435,78.3772],"gachibowli":[17.4401,78.3489],"kondapur":[17.4622,78.3568],
  "kukatpally":[17.4948,78.3996],"secunderabad":[17.4399,78.4983],"begumpet":[17.4447,78.4664],
  "ameerpet":[17.4375,78.4483],"dilsukhnagar":[17.3688,78.5247],"lb nagar":[17.3457,78.5522],
  "sector 12":[17.4156,78.4347],"hyderabad":[17.3850,78.4867],
};
export function coordsFor(area, lat, lng) {
  if (lat!==null&&lat!==undefined&&lat!==""&&lng!==null&&lng!==undefined&&lng!==""&&Number.isFinite(Number(lat))&&Number.isFinite(Number(lng)))
    return { lat:Number(lat), lng:Number(lng), source:"salon-coordinates" };
  const c=AREA_COORDS[String(area||"").trim().toLowerCase()]||AREA_COORDS.hyderabad;
  return { lat:c[0], lng:c[1], source:"area-coordinates-fallback" };
}
export const timeMins = (t) => Number(String(t).slice(0,2))*60 + Number(String(t).slice(3,5)||0);
export const minsTime = (m) => `${String(Math.floor(m/60)).padStart(2,"0")}:${String(m%60).padStart(2,"0")}`;
export function appointmentInterval(b) {
  const startTime = b.startTime || b.slot;
  const startMins = timeMins(startTime);
  const workMins = b.count * Number(b.durationMins || 60);
  return { startTime, startMins, workMins, endMins: startMins + workMins, endTime: minsTime(startMins + workMins) };
}
function coordTravelMins(a,b) {
  const ca=coordsFor(a.area,a.lat,a.lng), cb=coordsFor(b.area,b.lat,b.lng);
  const rad=d=>d*Math.PI/180, dLat=rad(cb.lat-ca.lat), dLng=rad(cb.lng-ca.lng);
  const h=Math.sin(dLat/2)**2+Math.cos(rad(ca.lat))*Math.cos(rad(cb.lat))*Math.sin(dLng/2)**2;
  const km=6371*2*Math.asin(Math.sqrt(h));
  const fallback=ca.source!=="salon-coordinates"||cb.source!=="salon-coordinates";
  return { travelMins: Math.max(1,Math.ceil(km/25*60)), distanceKm: Math.round(km*10)/10,
    source: fallback?"area-coordinates-fallback":"coordinates-estimate-no-live-traffic" };
}
export function routeLegs(bookings) {
  const stops=[...bookings].map(b=>({...b,...appointmentInterval(b)})).sort((a,b)=>a.startMins-b.startMins);
  const overrides=new Map();
  for(const b of bookings) for(const l of (b.routeTravelLegs||[])) overrides.set(`${l.fromVendorId}|${l.toVendorId}`,l);
  const legs=[];
  for(let i=0;i<stops.length-1;i++){
    const a=stops[i], b=stops[i+1];
    const auto=overrides.get(`${a.vendorId}|${b.vendorId}`)||coordTravelMins(a,b);
    const travelMins=auto.travelMins;
    const bufferMins=Math.max(Number(a.bufferMins??15),Number(b.bufferMins??15),15);
    const earliestStartMins=a.endMins+travelMins+bufferMins;
    legs.push({fromSlot:a.slot,toSlot:b.slot,fromVendor:a.vendor,toVendor:b.vendor,fromVendorId:a.vendorId||null,toVendorId:b.vendorId||null,
      startTime:a.startTime,endTime:a.endTime,nextStartTime:b.startTime,workMins:a.workMins,
      travelMins,bufferMins,gapMins:b.startMins-a.startMins,slackMins:b.startMins-earliestStartMins,
      earliestStartTime:minsTime(earliestStartMins),distanceKm:auto.distanceKm??null,
      travelSource:auto.source,durationMins:Number(a.durationMins||60)});
  }
  return legs;
}
export function routeConflict(bookings) {
  return routeLegs(bookings).find(l=>l.slackMins<0)||null;
}
export function assertRouteFeasible(bookings) {
  const c=routeConflict(bookings);
  if(c) throw new RuleError("ROUTE_TOO_TIGHT",
    `Route too tight — impossible route ${c.startTime}–${c.endTime} at ${c.fromVendor} → next starts ${c.nextStartTime} at ${c.toVendor}: need ${c.travelMins} min travel + ${c.bufferMins} min buffer, earliest possible start ${c.earliestStartTime} (short by ${-c.slackMins} min). Move the appointment later or reduce makeup duration. Travel was calculated automatically (${c.travelSource}), not guessed.`);
  return true;
}
const bookingFingerprint = (b) => JSON.stringify({
  vendorId: b.vendorId || null, vendor: b.vendor || null, date: b.date, area: b.area,
  category: b.category, slot: b.slot, count: b.count, pricePer: b.pricePer,
  durationMins: Number(b.durationMins || 60), startTime:b.startTime||b.slot, bufferMins:Number(b.bufferMins??15), lat:b.lat??null,lng:b.lng??null,
});
export function addBooking(store, b, idempotencyKey) {
  const fingerprint = bookingFingerprint(b);
  // Entity V3 stores idempotency keys hashed; check raw (snapshot) and
  // hashed (migrated) forms so replay protection survives cutover.
  const hashedKey = idempotencyKey
    ? createHash("sha256").update(String(idempotencyKey)).digest("hex") : null;
  if (idempotencyKey && (store.idempotency.has(idempotencyKey) || store.idempotency.has(hashedKey))) {
    const prior = store.idempotency.get(idempotencyKey) || store.idempotency.get(hashedKey);
    // Backwards-compatible with any in-memory result saved by older code.
    if (prior.fingerprint && prior.fingerprint !== fingerprint)
      throw new RuleError("IDEMPOTENCY_CONFLICT", "Same idempotency key was used for a different booking");
    return { ...(prior.result || prior), duplicate: true };
  }
  const vendorRecord = b.vendorId ? requireBookableVendor(store, b.vendorId) : null;
  if (vendorRecord) b = { ...b, vendor: vendorRecord.shopName, area: b.area || vendorRecord.area,
    lat: b.lat ?? vendorRecord.lat ?? null, lng: b.lng ?? vendorRecord.lng ?? null,
    coordArea: vendorRecord.area };
  const cfg = validateBooking(b, b._today);
  const coords=coordsFor(b.coordArea||b.area,b.lat,b.lng);
  b = { ...b, startTime: b.startTime || b.slot, durationMins: Number(b.durationMins || 60),
    travelMins: null, travelSource: "automatic-osrm-or-area-fallback", bufferMins: Number(b.bufferMins ?? 15),
    lat: coords.lat, lng: coords.lng, coordSource: coords.source, routeTravelLegs: Array.isArray(b.routeTravelLegs)?b.routeTravelLegs:[] };
  b.endTime = appointmentInterval(b).endTime;
  const k = key(b);
  let pool = store.pools.get(k);
  if (!pool) {
    pool = { id: k, date: b.date, area: b.area.trim(), category: b.category, bookings: [], commitments: [], ledger: [], status: "open", assignment: null, triggerCount: 0 };
    store.pools.set(k, pool);
  }
  if (pool.status !== "open") throw new RuleError("POOL_CLOSED", `Pool is ${pool.status}`);
  const salonIds = new Set(pool.bookings.map((x) => x.vendorId || x.vendor));
  if (!salonIds.has(b.vendorId || b.vendor.trim()) && salonIds.size >= MAX_SALONS_PER_POOL)
    throw new RuleError("POOL_SALON_LIMIT", `Only ${MAX_SALONS_PER_POOL} salons per pool — one artist route covers 3 nearby salons. Start a new pool for another area/date.`);
  const slotUsed = pool.bookings.filter(x => x.slot === b.slot).reduce((s, x) => s + x.count, 0);
  if (slotUsed + b.count > cfg.slotCapacity)
    throw new RuleError("SLOT_FULL", `${b.slot} slot full (${slotUsed}/${cfg.slotCapacity}). Pick another slot — one artist cannot be in two salons at once.`);
  const total = pool.bookings.reduce((s, x) => s + x.count, 0);
  if (total + b.count > cfg.threshold)
    throw new RuleError("OVER_THRESHOLD", `Only ${cfg.threshold - total} places left in this pool`);
  assertRouteFeasible([...pool.bookings, b]);
  pool.bookings.push({ vendor: b.vendor.trim(), vendorId: b.vendorId || null, ownerUserId: b.ownerUserId || store.vendors.get(b.vendorId)?.ownerUserId || null, demo: !!store.vendors.get(b.vendorId)?.demo, slot: b.slot, startTime:b.startTime, endTime:b.endTime, count: b.count, pricePer: b.pricePer, durationMins: b.durationMins, travelMins: null, travelSource:b.travelSource, bufferMins:b.bufferMins, lat:b.lat, lng:b.lng, coordSource:b.coordSource, area:b.area, routeTravelLegs:b.routeTravelLegs });
  const newTotal = total + b.count;
  pushTrace(store, "booking_added", { pool: k, counter: `${newTotal}/${cfg.threshold}` });
  let triggered = false;
  if (newTotal === cfg.threshold && pool.triggerCount === 0) { // atomic trigger: exactly once (DynamoDB conditional write on Day 2)
    pool.triggerCount++; triggered = true;
    assignArtist(store, pool);
    pushTrace(store, "threshold_triggered_once", { pool: k, artist: pool.assignment.artist?.id || "unfilled" });
  }
  const result = { pool: publicPool(pool, cfg), triggered };
  if (idempotencyKey) store.idempotency.set(idempotencyKey, { fingerprint, result });
  return result;
}

// Fee split by number of bookings, not equally by salon and not by revenue:
// ₹4,500 / 6 bookings = ₹750 per booking, so 2 bookings pay ₹1,500.
// Largest-remainder rounding (ties: earlier salon first) makes shares sum
// exactly to the fee, e.g. ₹4,700 over 2+2+2 -> 1567 / 1567 / 1566.
// Works for a partial pool too: 5 bookings -> ₹900 each, 2+2+1 -> 1800/1800/900.
export function splitFee(bookings, guaranteeFee) {
  const total = bookings.reduce((s, x) => s + x.count, 0);
  if (!total) return bookings.map(() => 0);
  const exact = bookings.map((x) => guaranteeFee * x.count / total);
  const shares = exact.map(Math.floor);
  let remainder = guaranteeFee - shares.reduce((s, n) => s + n, 0);
  const order = bookings.map((_, i) => i)
    .sort((a, b) => (exact[b] - shares[b]) - (exact[a] - shares[a]) || a - b);
  for (const i of order) { if (remainder <= 0) break; shares[i]++; remainder--; }
  return shares;
}


// Artist occupancy claim (T22): an artist who has ACCEPTED a route for a
// date — confirmed, or accepted while salons approve a higher backup fee —
// is committed for that date. Invited-only is not a claim yet; the first
// accept claims the date, and no second pool may invite/accept/confirm them.
export function artistCommittedElsewhere(store, pool, artistId) {
  return [...store.pools.values()].find((other) =>
    other.id !== pool.id && other.date === pool.date &&
    other.assignment?.artist?.id === artistId &&
    (other.status === "confirmed" ||
     ["accepted", "accepted_pending_fee_approval"].includes(other.assignment?.status))) || null;
}
export function eligibleArtists(store, pool, rejectedBy = []) {
  const demoPool = pool.bookings.length > 0 && pool.bookings.every((x) => x.demo || String(x.vendorId || "").startsWith("demo-"));
  if (demoPool) return ARTISTS.filter((a) => !rejectedBy.includes(a.id) &&
      !artistCommittedElsewhere(store, pool, a.id));
  const routeSlots = [...new Set(pool.bookings.map((x) => x.slot))];
  const poolOwnerIds = new Set(pool.bookings.map((x) => x.ownerUserId).filter(Boolean));
  const poolSalons = pool.bookings.map((x) => store.vendors.get(x.vendorId)).filter(Boolean);
  const poolPhones = new Set(poolSalons.map((x) => x.phone).filter(Boolean));
  // Generic placeholder links (instagram.com/example) are not identity;
  // only a specific proof link counts for the self-dealing block.
  const specificProof = (link) => { const k = normalizeProofLink(link);
    const last = k.split("/").pop();
    return k.includes("/") && last.length >= 3 && !["example", "yourshop", "your-shop", "shop", "salon", "artist"].includes(last) ? k : null; };
  const poolProofs = new Set(poolSalons.map((x) => specificProof(x.proofLink)).filter(Boolean));
  return [...store.vendors.values()]
    .filter((v) => v.type === "artist" && v.status === "approved" && v.ownerUserId && !rejectedBy.includes(v.ownerUserId))
    // Admin trust SOP: same person cannot be salon + artist in same pool
    // (self-dealing / fake pool), matched by owner id, phone, or proof link.
    .filter((v) => !poolOwnerIds.has(v.ownerUserId) && !poolPhones.has(v.phone) &&
      !poolProofs.has(specificProof(v.proofLink)))
    .filter((v) => {
      const slots = store.availability?.[v.ownerUserId]?.[pool.date];
      return Array.isArray(slots) && routeSlots.every((slot) => slots.includes(slot));
    })
    .filter((v) => !artistCommittedElsewhere(store, pool, v.ownerUserId))
    .sort((a, b) => a.dayRate - b.dayRate || a.shopName.localeCompare(b.shopName))
    .map((v) => ({ id: v.ownerUserId, userId: v.ownerUserId, vendorId: v.id, name: v.shopName, area: v.area, guaranteeFee: v.dayRate }));
}
export function assignArtist(store, pool, previous = null) {
  const cfg = CATEGORIES[pool.category];
  const rejectedBy = previous?.rejectedBy || [];
  const artist = eligibleArtists(store, pool, rejectedBy)[0];
  if (!artist) {
    pool.status = "unfilled";
    pool.assignment = { artist: null, status: "unfilled", phase: "UNFILLED", route: [...pool.bookings].sort((a,b)=>a.slot.localeCompare(b.slot)).map(x=>({slot:x.slot,vendor:x.vendor,vendorId:x.vendorId||null,count:x.count})), split: [], guaranteeFee: cfg.guaranteeFee, rejectedBy, payments: [], feeApprovalRequired: false, feeApproval: { required:false, approved:true, previousFee:null, newFee:cfg.guaranteeFee, previousSplit:[], approvedBy:[] } };
    pushTrace(store, "artist_unfilled", { pool: pool.id });
    return pool.assignment;
  }
  pool.status = "assigned";
  pool.assignment = buildAssignment(pool, cfg, artist, previous);
  pool.assignment.rejectedBy = rejectedBy;
  return pool.assignment;
}
export function cancelPool(store, poolId) {
  const pool = store.pools.get(poolId);
  if (!pool) throw new RuleError("NO_POOL", "Pool not found");
  if (["cancelled", "confirmed"].includes(pool.status))
    throw new RuleError("POOL_NOT_CANCELLABLE", `A ${pool.status} pool cannot be cancelled here`);
  pool.previousStatus = pool.status;
  pool.status = "cancelled";
  pool.cancelledAt = new Date().toISOString();
  if (pool.assignment) { pool.assignment.status = "cancelled"; pool.assignment.phase = "CANCELLED"; }
  pushTrace(store, "pool_cancelled", { pool: poolId });
  return publicPool(pool, CATEGORIES[pool.category]);
}
export function recoverPool(store, poolId, today = new Date().toISOString().slice(0, 10)) {
  const pool = store.pools.get(poolId);
  if (!pool) throw new RuleError("NO_POOL", "Pool not found");
  if (!["cancelled", "released", "unfilled"].includes(pool.status))
    throw new RuleError("POOL_NOT_RECOVERABLE", `A ${pool.status} pool does not need recovery`);
  if (pool.date < today) throw new RuleError("POOL_EXPIRED", "Pool date has passed and cannot be recovered");
  const total = pool.bookings.reduce((sum, x) => sum + x.count, 0);
  pool.cancelledAt = null;
  if (total >= CATEGORIES[pool.category].threshold) {
    pool.triggerCount = Math.max(1, pool.triggerCount || 0);
    const previous = pool.assignment?.artist ? pool.assignment : null;
    assignArtist(store, pool, previous);
  } else {
    pool.status = "open"; pool.assignment = null; pool.triggerCount = 0;
  }
  pushTrace(store, "pool_recovered", { pool: poolId });
  return publicPool(pool, CATEGORIES[pool.category]);
}
export function buildAssignment(pool, cfg, artist, previous = null) {
  const route = [...pool.bookings].sort((a, b) => a.slot.localeCompare(b.slot))
    .map(x => ({ slot: x.slot, startTime:x.startTime||x.slot, endTime:x.endTime||appointmentInterval(x).endTime, vendor: x.vendor, vendorId: x.vendorId || null, count: x.count, durationMins: x.durationMins || 60, travelMins: null, travelSource:"automatic-osrm-or-area-fallback", bufferMins:x.bufferMins??15, lat:x.lat??null, lng:x.lng??null, coordSource:x.coordSource||null }));
  const guaranteeFee = artist.guaranteeFee || cfg.guaranteeFee;
  const shares = splitFee(pool.bookings, guaranteeFee);
  // Split is frozen at lock: a later cancel is blocked (POOL_CLOSED) and the
  // committed share stays owed unless the waitlist refills the seat.
  const split = Object.freeze(pool.bookings.map((x, i) => {
    const revenue = x.count * x.pricePer;
    return Object.freeze({ vendor: x.vendor, vendorId: x.vendorId || null, slot: x.slot, count: x.count, revenue, feeShare: shares[i], keeps: revenue - shares[i], lowMargin: revenue - shares[i] <= 0 });
  }));
  // Backup artist may cost more (Priya ₹4,500 -> Neha ₹4,800). Salons agreed
  // the old share, so a higher fee needs their explicit approval before the
  // assignment can be CONFIRMED. Artist accept alone is not enough.
  const previousFee = previous ? previous.guaranteeFee : null;
  const feeApprovalRequired = previousFee !== null && guaranteeFee > previousFee;
  return { artist, status: "awaiting_accept", phase: "INVITED", route, split, splitFrozen: true, guaranteeFee, rejectedBy: [],
    // TEST payment simulation only: no real money, no gateway, no settlement.
    payments: split.map((x) => ({ vendor: x.vendor, vendorId: x.vendorId, amount: x.feeShare, status: "PENDING_SIMULATION", simulation: true })),
    feeApprovalRequired,
    feeApproval: { required: feeApprovalRequired, approved: !feeApprovalRequired,
      previousFee, newFee: guaranteeFee,
      previousSplit: previous ? previous.split.map((x) => ({ vendor: x.vendor, vendorId: x.vendorId || null, feeShare: x.feeShare, keeps: x.keeps })) : [],
      approvedBy: [] } };
}

// Salon commitment tap, before lock: "I commit my share." A real recorded
// action, not a payment — payment is not handled in this prototype.
export function commitShare(store, poolId, vendorId) {
  const pool = store.pools.get(poolId);
  if (!pool) throw new RuleError("NO_POOL", "Pool not found");
  if (pool.status !== "open") throw new RuleError("POOL_CLOSED", "Pool already locked — commitment is taken before lock");
  if (!pool.bookings.some((x) => (x.vendorId || x.vendor) === vendorId))
    throw new RuleError("NOT_IN_POOL", "Only a salon in this pool can commit its share");
  pool.commitments = pool.commitments || [];
  if (!pool.commitments.includes(vendorId)) {
    pool.commitments.push(vendorId);
    pushTrace(store, "salon_committed_share", { pool: poolId, vendor: vendorId });
  }
  return publicPool(pool, CATEGORIES[pool.category]);
}

// A salon can leave while the pool is still open (before 6/6). After the
// artist is assigned, leaving would break the route, so it is blocked.
export function cancelBooking(store, poolId, vendorId) {
  const pool = store.pools.get(poolId);
  if (!pool) throw new RuleError("NO_POOL", "Pool not found");
  if (pool.status !== "open") throw new RuleError("POOL_CLOSED", "Pool already reached 6/6 — bookings cannot be removed now");
  const i = pool.bookings.findIndex((x) => x.vendorId === vendorId);
  if (i < 0) throw new RuleError("NO_BOOKING", "No booking from this vendor in the pool");
  const [removed] = pool.bookings.splice(i, 1);
  pushTrace(store, "booking_removed", { pool: poolId, vendor: vendorId, count: removed.count });
  return publicPool(pool, CATEGORIES[pool.category]);
}

// INVITED -> ACCEPTED -> CONFIRMED. Invitation is never confirmation.
// With a costlier backup, ACCEPTED waits for salon fee approval, then CONFIRMED.
export function respondAssignment(store, poolId, artistId, accept) {
  const pool = store.pools.get(poolId);
  if (!pool?.assignment) throw new RuleError("NO_ASSIGNMENT", "No assignment for this pool");
  if (pool.assignment.artist.id !== artistId) throw new RuleError("WRONG_ARTIST", "Only the assigned artist can respond");
  const a = pool.assignment;
  if (accept && (a.status === "accepted" || a.status === "accepted_pending_fee_approval"))
    return publicPool(pool, CATEGORIES[pool.category]); // duplicate accept: idempotent, no second assignment
  if (a.status !== "awaiting_accept") throw new RuleError("ALREADY_DECIDED", "Assignment already decided");
  if (accept) {
    if (pool.bookings.some((x) => x.ownerUserId && x.ownerUserId === artistId))
      throw new RuleError("SELF_DEALING_BLOCKED", "Same person cannot be salon and artist in the same pool (manual pilot trust rule)");
    assertArtistCanAccept(store, pool, artistId);
    assertRouteFeasible(pool.bookings);
    pushTrace(store, "artist_accepted", { pool: poolId, artist: artistId });
    if (a.feeApprovalRequired && !a.feeApproval.approved) {
      a.status = "accepted_pending_fee_approval"; a.phase = "ACCEPTED"; pool.status = "assigned";
      pushTrace(store, "accepted_pending_fee_approval", { pool: poolId, artist: artistId });
    } else {
      a.status = "accepted"; a.phase = "CONFIRMED"; pool.status = "confirmed";
      pushTrace(store, "assignment_confirmed", { pool: poolId, artist: artistId });
    }
  } else {
    a.rejectedBy.push(artistId); pushTrace(store, "artist_rejected", { pool: poolId, artist: artistId });
    const backup = eligibleArtists(store, pool, a.rejectedBy)[0];
    if (backup) {
      assignArtist(store, pool, a);
      pushTrace(store, "backup_reassigned", { pool: poolId, artist: backup.id });
      if (pool.assignment.feeApprovalRequired)
        pushTrace(store, "fee_approval_required", { pool: poolId, artist: backup.id });
    } else { a.status = "unfilled"; a.phase = "UNFILLED"; pool.status = "unfilled"; }
  }
  return publicPool(pool, CATEGORIES[pool.category]);
}

// Salons approve the revised (higher) backup fee. No vendorId = approve for
// all pool salons (demo/admin action); with vendorId, that salon only, and
// approval completes when every pool salon has approved. Idempotent.
export function approveRevisedFee(store, poolId, vendorId = null) {
  const pool = store.pools.get(poolId);
  if (!pool?.assignment) throw new RuleError("NO_ASSIGNMENT", "No assignment for this pool");
  const a = pool.assignment;
  if (!a.feeApprovalRequired) throw new RuleError("NO_FEE_APPROVAL", "No revised fee approval is needed for this assignment");
  if (a.feeApproval.approved) return publicPool(pool, CATEGORIES[pool.category]);
  const salonIds = [...new Set(pool.bookings.map((x) => x.vendorId || x.vendor))];
  if (vendorId && !salonIds.includes(vendorId))
    throw new RuleError("NOT_IN_POOL", "Only a salon in this pool can approve the revised fee");
  // Occupancy re-check at confirmation time: fee approval must never
  // confirm an artist already committed to another pool that date.
  if (a.status === "accepted_pending_fee_approval" && artistCommittedElsewhere(store, pool, a.artist.id))
    throw new RuleError("ARTIST_DOUBLE_BOOKED", "Artist already accepted another pool on this date — double-booking blocked, fee approval not recorded");
  for (const id of vendorId ? [vendorId] : salonIds)
    if (!a.feeApproval.approvedBy.includes(id)) a.feeApproval.approvedBy.push(id);
  if (salonIds.every((id) => a.feeApproval.approvedBy.includes(id))) {
    a.feeApproval.approved = true;
    pushTrace(store, "revised_fee_approved", { pool: poolId, artist: a.artist.id });
    if (a.status === "accepted_pending_fee_approval") {
      a.status = "accepted"; a.phase = "CONFIRMED"; pool.status = "confirmed";
      pushTrace(store, "assignment_confirmed", { pool: poolId, artist: a.artist.id });
    }
  }
  return publicPool(pool, CATEGORIES[pool.category]);
}

// ---- Judge demo: availability, payment simulation, calculators ----
// Availability calendar (demo): artist toggles date/slots. Accept is blocked
// if a route slot is unavailable or artist already CONFIRMED same date.
export function setAvailability(store, artistId, date, slots) {
  const realArtist = [...store.vendors.values()].some((v) => v.type === "artist" && v.ownerUserId === artistId);
  if (!ARTISTS.some((a) => a.id === artistId) && !realArtist) throw new RuleError("NO_ARTIST", "Artist not found");
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date || "") ? new Date(date + "T00:00:00Z") : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date)
    throw new RuleError("BAD_DATE", "Date must be a real YYYY-MM-DD date");
  // TC-08: reserved (invited/accepted-pending) slots are protected too,
  // not only CONFIRMED — removing one silently broke the pending accept.
  const conflict = [...store.pools.values()].find((pool) => pool.date === date &&
    ["assigned", "confirmed"].includes(pool.status) &&
    (pool.status === "confirmed" || ["awaiting_accept", "accepted_pending_fee_approval", "accepted"].includes(pool.assignment?.status)) &&
    pool.assignment?.artist?.id === artistId && pool.assignment.route.some((r) => !slots.includes(r.slot)));
  if (conflict) throw new RuleError(conflict.status === "confirmed" ? "ARTIST_DOUBLE_BOOKED" : "RESERVED_SLOT_LOCKED",
    `Reserved route slot cannot be removed: you are ${conflict.assignment.status === "accepted" ? "CONFIRMED" : "invited/reserved"} for ${conflict.area} on ${date}. Reject the route first if you cannot do it.`);
  if (!Array.isArray(slots) || slots.some((x) => !DEMO_SLOTS.includes(x)))
    throw new RuleError("BAD_SLOT", `Slots must be from ${DEMO_SLOTS.join(", ")}`);
  store.availability = store.availability || defaultAvailability();
  store.availability[artistId] = store.availability[artistId] || {};
  store.availability[artistId][date] = [...new Set(slots)].sort();
  pushTrace(store, "artist_availability_updated", { artist: artistId });
  return { artistId, date, slots: store.availability[artistId][date] };
}
export function assertArtistCanAccept(store, pool, artistId) {
  const avail = store.availability?.[artistId]?.[pool.date];
  if (!ARTISTS.some((a) => a.id === artistId) && !avail)
    throw new RuleError("ARTIST_UNAVAILABLE", `Artist has not opened availability on ${pool.date}`);
  if (avail) {
    const missing = pool.assignment.route.map((r) => r.slot).filter((slot) => !avail.includes(slot));
    if (missing.length) throw new RuleError("ARTIST_UNAVAILABLE", `Artist unavailable at ${missing.join(", ")} on ${pool.date} — reject to invite backup`);
  }
  const committed = artistCommittedElsewhere(store, pool, artistId);
  if (committed)
    throw new RuleError("ARTIST_DOUBLE_BOOKED",
      `Artist already ${committed.status === "confirmed" ? "CONFIRMED" : "accepted (waiting for salon fee approval)"} for another pool on this date — double-booking blocked`);
}
// TEST payment simulation: records a ledger entry only. No gateway, no real
// money, no settlement. Idempotent per salon.
export function payShareSimulation(store, poolId, vendorId) {
  const pool = store.pools.get(poolId);
  if (!pool?.assignment) throw new RuleError("NO_ASSIGNMENT", "No assignment for this pool");
  if (pool.status !== "confirmed" || pool.assignment.phase !== "CONFIRMED")
    throw new RuleError("NOT_CONFIRMED", "Payment simulation opens only after assignment is CONFIRMED");
  const payment = (pool.assignment.payments || []).find((x) => x.vendorId === vendorId);
  if (!payment) throw new RuleError("NOT_IN_POOL", "Only a salon in this pool can pay its share (simulation)");
  if (payment.status === "PAID_SIMULATION") return publicPool(pool, CATEGORIES[pool.category]);
  payment.status = "PAID_SIMULATION"; payment.paidAt = new Date().toISOString();
  pool.ledger = pool.ledger || [];
  pool.ledger.push({ id: `sim-${pool.ledger.length + 1}`, type: "payment_simulation", simulation: true,
    vendorId, vendor: payment.vendor, amount: payment.amount, status: "PAID_SIMULATION", at: payment.paidAt });
  pushTrace(store, "payment_simulation_paid", { pool: poolId, vendor: vendorId });
  return publicPool(pool, CATEGORIES[pool.category]);
}
// Route feasibility with MANUAL estimates only (no maps): work + travel + buffer vs slot gap.
export function routeFeasibility({ counts = [2, 2, 2], durationMins = 60, distancesKm = [3, 3], speedKmh = 25, bufferMins = 15, gapMins = 180 } = {}) {
  const nums = [...counts, durationMins, ...distancesKm, speedKmh, bufferMins, gapMins];
  if (nums.some((n) => !(Number(n) >= 0)) || !(speedKmh > 0) || !(durationMins > 0))
    throw new RuleError("BAD_ROUTE_INPUT", "Route inputs must be positive numbers");
  const legs = distancesKm.map((km, i) => {
    const workMins = counts[i] * durationMins;
    const travelMins = Math.ceil(km / speedKmh * 60);
    const slackMins = gapMins - workMins - travelMins - bufferMins;
    return { from: DEMO_SLOTS[i], to: DEMO_SLOTS[i + 1], workMins, travelMins, bufferMins, gapMins, slackMins, feasible: slackMins >= 0 };
  });
  return { feasible: legs.every((l) => l.feasible), legs, manualEstimate: true };
}
// Savings calculator: alone (full fee / reject) vs pool share.
export function savingsCalculator({ bookings = 2, pricePer = 5000, artistFeeAlone = 4500, poolFee = 4500, poolBookings = 6 } = {}) {
  if ([bookings, pricePer, artistFeeAlone, poolFee, poolBookings].some((n) => !(Number(n) > 0)) || bookings > poolBookings)
    throw new RuleError("BAD_CALC_INPUT", "Calculator inputs must be positive and bookings within pool");
  const revenue = bookings * pricePer;
  const poolShare = Math.round(poolFee * bookings / poolBookings);
  return { revenue, aloneFee: artistFeeAlone, aloneAfterFee: revenue - artistFeeAlone,
    rejectAfter: 0, poolShare, poolAfterFee: revenue - poolShare,
    savingVsAlone: (revenue - poolShare) - (revenue - artistFeeAlone) };
}

// EventBridge Scheduler job on Day 2; pure function here for tests.
export function checkCutoff(store, now = new Date()) {
  const released = [];
  for (const pool of store.pools.values()) {
    if (pool.status !== "open") continue;
    const cutoff = new Date(pool.date + "T00:00:00Z"); cutoff.setUTCHours(cutoff.getUTCHours() - 48);
    if (now >= cutoff) { pool.status = "released"; released.push(pool.id); }
  }
  return released;
}

// EventBridge Scheduler calls this on AWS; /api/jobs/run calls it locally.
// 48h: release an incomplete pool. 24h: one reminder for an assigned/confirmed
// route. Reminder is logged in-app only; no SMS/WhatsApp is claimed.
export function runScheduledJobs(store, now = new Date()) {
  const jobs = [];
  for (const pool of store.pools.values()) {
    const eventAt = new Date(pool.date + "T00:00:00Z");
    const cutoffAt = new Date(eventAt.getTime() - 48 * 3600e3);
    const reminderAt = new Date(eventAt.getTime() - 24 * 3600e3);
    if (pool.status === "open" && now >= cutoffAt) {
      pool.status = "released";
      const job = { type: "pool_released_48h", pool: pool.id, at: now.toISOString() };
      jobs.push(job); pushTrace(store, job.type, { pool: job.pool, ...(job.artist ? { artist: job.artist } : {}) });
    } else if ((pool.status === "assigned" || pool.status === "confirmed") && now >= reminderAt && !pool.reminderSentAt) {
      pool.reminderSentAt = now.toISOString();
      const job = { type: "route_reminder_24h", pool: pool.id, artist: pool.assignment?.artist?.id || null, at: now.toISOString() };
      jobs.push(job); pushTrace(store, job.type, { pool: job.pool, ...(job.artist ? { artist: job.artist } : {}) });
    }
  }
  return jobs;
}

export function publicPool(pool, cfg = CATEGORIES[pool.category]) {
  const total = pool.bookings.reduce((s, x) => s + x.count, 0);
  const cutoff = new Date(pool.date + "T00:00:00Z"); cutoff.setUTCHours(cutoff.getUTCHours() - 48);
  const openSlots = cfg.slots.filter((s) => pool.bookings.filter((x) => x.slot === s).reduce((n, x) => n + x.count, 0) < cfg.slotCapacity);
  return { id: pool.id, date: pool.date, area: pool.area, category: pool.category, status: pool.status,
    counter: total, threshold: cfg.threshold, bookings: pool.bookings, commitments: pool.commitments || [], ledger: pool.ledger || [], assignment: pool.assignment, triggerCount: pool.triggerCount,
    seatsLeft: Math.max(0, cfg.threshold - total), openSlots, cutoffAt: cutoff.toISOString(), routeLegs: routeLegs(pool.bookings),
    timeline: ["open", "assigned", "confirmed"] };
}

// Local Hinglish parser (Day 1). Day 2: Bedrock Nova Micro returns same JSON shape; form is fallback.
export function parseChat(text, year = new Date().getFullYear()) {
  const t = " " + text.toLowerCase() + " ";
  const months = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };
  const dm = t.match(/(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/);
  const count = t.match(/(\d+)\s*(extra|booking|makeup|client)/);
  const slot = t.match(/(10|1|4)\s*(am|pm|:00)?/) ;
  const price = t.match(/(\d{3,5})\s*(each|rs|₹|\/-)?\s*$/);
  const area = text.match(/sector\s*\d+/i);
  let slotVal = null;
  if (/\b10\s*(am|:00)?\b/.test(t)) slotVal = "10:00";
  else if (/\b1\s*(pm|:00)?\b/.test(t) || /\b13:00\b/.test(t)) slotVal = "13:00";
  else if (/\b4\s*(pm|:00)?\b/.test(t) || /\b16:00\b/.test(t)) slotVal = "16:00";
  return {
    date: dm ? `${year}-${String(months[dm[2]]).padStart(2,"0")}-${String(dm[1]).padStart(2,"0")}` : null,
    category: /makeup/.test(t) ? "party-makeup" : null,
    count: count ? Number(count[1]) : null,
    slot: slotVal,
    area: area ? area[0].replace(/\s+/g, " ").replace(/sector/i, "Sector") : null,
    pricePer: price ? Number(price[1]) : null,
  };
}

// ---- Find a vendor (support page, pool stays the hero) ----
// Only verified or clearly-labelled demo vendors, inside budget, cheapest first.
// Pending/rejected never appear. No phone number is exposed here.
export function findVendors(vendors, { budget = 0, area = "" } = {}) {
  const want = String(area || "").trim().toLowerCase();
  return vendors
    .filter((v) => v.status === "approved" || v.status === "demo")
    .filter((v) => v.dayRate > 0 && (!budget || v.dayRate <= budget))
    .filter((v) => !want || v.area.toLowerCase().includes(want) || want.includes(v.area.toLowerCase()))
    .sort((a, b) => a.dayRate - b.dayRate)
    .map((v) => publicVendor(v));
}
