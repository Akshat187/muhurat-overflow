// Muhurat Overflow Trimmed V2 — deterministic rules engine.
// Rules decide money and assignment. AI (Bedrock, Day 2) only parses language.
export const CATEGORIES = {
  "party-makeup": { label: "Party Makeup", threshold: 6, guaranteeFee: 4500, slotCapacity: 2, slots: ["10:00", "13:00", "16:00"], live: true },
  // Config-only proof of extensibility (not built end-to-end in hackathon):
  "mehndi": { label: "Mehndi", threshold: 8, guaranteeFee: 6000, slotCapacity: 3, slots: ["09:00", "13:00", "17:00"], live: false },
  "room-heaters": { label: "Room Heaters", threshold: 20, guaranteeFee: 8000, slotCapacity: 10, slots: ["12:00", "18:00"], live: false },
};
export const ARTISTS = [
  { id: "priya", name: "Priya (demo artist)", area: "Sector 12" },
  { id: "neha", name: "Neha (demo backup)", area: "Sector 12" },
];
export class RuleError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

export function createStore() {
  return { pools: new Map(), idempotency: new Map(), trace: [], vendors: new Map(), vendorSeq: 0 };
}
const key = (b) => `${b.date}|${b.area.trim().toLowerCase()}|${b.category}`;


// ---- Vendor verification (Level 2 hackathon build) ----
// Join -> Pending -> admin Approve/Reject -> Verified badge. Only approved
// (or clearly-labelled demo) vendors can add bookings. Phone stays masked in
// every public view; OTP/photo/location checks are real-launch steps, not claimed here.
export const DEMO_VENDORS = [
  { id: "demo-salon-a", shopName: "Salon A (demo)", area: "Sector 12", type: "salon" },
  { id: "demo-salon-b", shopName: "Salon B (demo)", area: "Sector 12", type: "salon" },
  { id: "demo-salon-c", shopName: "Salon C (demo)", area: "Sector 12", type: "salon" },
];
export function seedDemoVendors(store) {
  for (const v of DEMO_VENDORS)
    store.vendors.set(v.id, { ...v, ownerName: "Demo", phone: "", workType: "party-makeup", dayRate: 0, proofLink: "", status: "demo", demo: true });
  // One labelled sample application so the admin approve flow is demoable.
  store.vendors.set("sample-glow", { id: "sample-glow", shopName: "Glow Studio (sample application)", ownerName: "Sample Owner", area: "Sector 12", phone: "9800000001", type: "salon", workType: "party-makeup", dayRate: 6000, proofLink: "https://www.instagram.com/", status: "pending", demo: true });
  return store;
}
export function maskPhone(phone) {
  const d = String(phone || "").replace(/\D/g, "");
  return d.length >= 4 ? "••••••" + d.slice(-4) : "—";
}
export function publicVendor(v) {
  return { id: v.id, shopName: v.shopName, area: v.area, type: v.type, workType: v.workType,
    dayRate: v.dayRate, proofLink: v.proofLink, status: v.status, demo: !!v.demo,
    verified: v.status === "approved", phoneMasked: maskPhone(v.phone) };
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
  if (shopName.length < 2 || shopName.length > 80) throw new RuleError("BAD_SHOP", "Shop / artist name required (2–80 characters)");
  if (ownerName.length < 2) throw new RuleError("BAD_OWNER", "Owner name required");
  if (!area) throw new RuleError("BAD_AREA", "Area required");
  if (!/^[6-9]\d{9}$/.test(phone)) throw new RuleError("BAD_PHONE", "Enter a valid 10-digit Indian mobile number");
  if (!/^https:\/\//.test(proofLink)) throw new RuleError("BAD_PROOF", "Add a Google Maps or Instagram link (https://…)");
  if (!(dayRate > 0) || dayRate > 1000000) throw new RuleError("BAD_RATE", "Day rate must be positive");
  for (const v of store.vendors.values())
    if (v.phone === phone && v.status !== "rejected")
      throw new RuleError("DUPLICATE_VENDOR", "This phone number has already applied");
  const id = "vendor-" + (++store.vendorSeq);
  const vendor = { id, shopName, ownerName, area, phone, type, workType, dayRate, proofLink, status: "pending", demo: false };
  store.vendors.set(id, vendor);
  store.trace.push({ at: new Date().toISOString(), event: "vendor_applied_pending", vendor: id });
  return publicVendor(vendor);
}
export function reviewVendor(store, vendorId, approve) {
  const v = store.vendors.get(vendorId);
  if (!v) throw new RuleError("NO_VENDOR", "Vendor not found");
  if (v.status !== "pending") throw new RuleError("ALREADY_REVIEWED", `Vendor is already ${v.status}`);
  v.status = approve ? "approved" : "rejected";
  store.trace.push({ at: new Date().toISOString(), event: approve ? "vendor_approved_verified" : "vendor_rejected", vendor: vendorId });
  return publicVendor(v);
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
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || "") || b.date < today)
    throw new RuleError("BAD_DATE", "Date must be today or later (YYYY-MM-DD)");
  if (!b.area?.trim()) throw new RuleError("BAD_AREA", "Area required");
  if (!cfg.slots.includes(b.slot)) throw new RuleError("BAD_SLOT", `Slot must be one of ${cfg.slots.join(", ")}`);
  if (!Number.isInteger(b.count) || b.count < 1 || b.count > cfg.slotCapacity)
    throw new RuleError("BAD_COUNT", `Count must be 1–${cfg.slotCapacity} per slot`);
  if (!(b.pricePer > 0) || b.pricePer > 100000) throw new RuleError("BAD_PRICE", "Price per booking must be positive");
  return cfg;
}

export function addBooking(store, b, idempotencyKey) {
  if (idempotencyKey && store.idempotency.has(idempotencyKey))
    return { ...store.idempotency.get(idempotencyKey), duplicate: true };
  if (b.vendorId) b = { ...b, vendor: requireBookableVendor(store, b.vendorId).shopName };
  const cfg = validateBooking(b, b._today);
  const k = key(b);
  let pool = store.pools.get(k);
  if (!pool) {
    pool = { id: k, date: b.date, area: b.area.trim(), category: b.category, bookings: [], status: "open", assignment: null, triggerCount: 0 };
    store.pools.set(k, pool);
  }
  if (pool.status !== "open") throw new RuleError("POOL_CLOSED", `Pool is ${pool.status}`);
  const slotUsed = pool.bookings.filter(x => x.slot === b.slot).reduce((s, x) => s + x.count, 0);
  if (slotUsed + b.count > cfg.slotCapacity)
    throw new RuleError("SLOT_FULL", `${b.slot} slot full (${slotUsed}/${cfg.slotCapacity}). Pick another slot — one artist cannot be in two salons at once.`);
  const total = pool.bookings.reduce((s, x) => s + x.count, 0);
  if (total + b.count > cfg.threshold)
    throw new RuleError("OVER_THRESHOLD", `Only ${cfg.threshold - total} places left in this pool`);
  pool.bookings.push({ vendor: b.vendor.trim(), vendorId: b.vendorId || null, slot: b.slot, count: b.count, pricePer: b.pricePer });
  const newTotal = total + b.count;
  store.trace.push({ at: new Date().toISOString(), event: "booking_added", pool: k, counter: `${newTotal}/${cfg.threshold}` });
  let triggered = false;
  if (newTotal === cfg.threshold && pool.triggerCount === 0) { // atomic trigger: exactly once (DynamoDB conditional write on Day 2)
    pool.triggerCount++; pool.status = "assigned"; triggered = true;
    pool.assignment = buildAssignment(pool, cfg, ARTISTS[0]);
    store.trace.push({ at: new Date().toISOString(), event: "threshold_triggered_once", pool: k, artist: ARTISTS[0].id });
  }
  const result = { pool: publicPool(pool, cfg), triggered };
  if (idempotencyKey) store.idempotency.set(idempotencyKey, result);
  return result;
}

export function buildAssignment(pool, cfg, artist) {
  const route = [...pool.bookings].sort((a, b) => a.slot.localeCompare(b.slot))
    .map(x => ({ slot: x.slot, vendor: x.vendor, count: x.count }));
  let assigned = 0;
  const split = pool.bookings.map((x, i) => {
    const revenue = x.count * x.pricePer;
    const feeShare = i === pool.bookings.length - 1
      ? cfg.guaranteeFee - assigned
      : Math.round(cfg.guaranteeFee * x.count / cfg.threshold);
    assigned += feeShare;
    return { vendor: x.vendor, slot: x.slot, count: x.count, revenue, feeShare, keeps: revenue - feeShare };
  });
  return { artist, status: "awaiting_accept", route, split, guaranteeFee: cfg.guaranteeFee, rejectedBy: [] };
}

export function respondAssignment(store, poolId, artistId, accept) {
  const pool = store.pools.get(poolId);
  if (!pool?.assignment) throw new RuleError("NO_ASSIGNMENT", "No assignment for this pool");
  if (pool.assignment.artist.id !== artistId) throw new RuleError("WRONG_ARTIST", "Only the assigned artist can respond");
  if (pool.assignment.status !== "awaiting_accept") throw new RuleError("ALREADY_DECIDED", "Assignment already decided");
  if (accept) { pool.assignment.status = "accepted"; pool.status = "confirmed"; }
  else {
    pool.assignment.rejectedBy.push(artistId);
    const backup = ARTISTS.find(a => !pool.assignment.rejectedBy.includes(a.id));
    if (backup) {
      const cfg = CATEGORIES[pool.category];
      const rejectedBy = pool.assignment.rejectedBy;
      pool.assignment = buildAssignment(pool, cfg, backup);
      pool.assignment.rejectedBy = rejectedBy;
      store.trace.push({ at: new Date().toISOString(), event: "backup_reassigned", pool: poolId, artist: backup.id });
    } else { pool.assignment.status = "unfilled"; pool.status = "unfilled"; }
  }
  return publicPool(pool, CATEGORIES[pool.category]);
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

export function publicPool(pool, cfg = CATEGORIES[pool.category]) {
  const total = pool.bookings.reduce((s, x) => s + x.count, 0);
  return { id: pool.id, date: pool.date, area: pool.area, category: pool.category, status: pool.status,
    counter: total, threshold: cfg.threshold, bookings: pool.bookings, assignment: pool.assignment, triggerCount: pool.triggerCount };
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
