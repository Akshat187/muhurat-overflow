// PR3+PR4: real-production schema, migration framework, data classification.
// Framework only: no real-data migration runs from this module. Migrations
// are dry-run plans until a separately approved production migration PR.
export const SCHEMA_VERSION = 1;
export const DATA_CLASSES = Object.freeze(["REAL_VERIFIED","REAL_UNVERIFIED","TEST","DEMO","UNKNOWN"]);

const E = (fields, states = [], money = []) => Object.freeze({ fields: Object.freeze(fields), states: Object.freeze(states), moneyPaise: Object.freeze(money) });
const base = ["id","dataClass","schemaVersion","createdAt","updatedAt","version"];
export const ENTITY_SCHEMAS = Object.freeze({
  users: E([...base,"role","status","emailHash","phoneHash","cityId"],["active","suspended","deleted"]),
  artists: E([...base,"userId","cityId","areaIds","status","verificationId","travelRadiusKm"],["invited","applied","identity_pending","proof_pending","terms_pending","verified","approved_for_listing","suspended","rejected"]),
  verification: E([...base,"artistId","status","proofRefs","consentAt","reviewerId","decidedAt"],["pending","approved","rejected","expired"]),
  services: E([...base,"artistId","categoryId","status","inclusions","exclusions","durationMins","capacity"],["draft","active","paused","archived"]),
  prices: E([...base,"serviceId","artistId","unit","effectiveFrom","effectiveTo"],["draft","active","superseded"],["serviceSubtotalPaise","minimumPaise","extraPersonPaise","travelPaise","addOnsPaise","taxPaise"]),
  availability: E([...base,"artistId","date","startAt","endAt","capacity","bookedCount"],["open","blocked","full"]),
  cities: E([...base,"name","state","status","areaIds"],["coming_soon","applications_open","enquiry_open","bookable","paused"]),
  waitlist: E([...base,"cityId","categoryId","contactHash","consentAt","status"],["waiting","contacted","converted","opted_out"]),
  enquiry: E([...base,"customerId","cityId","areaId","categoryId","date","guestCount","status","idempotencyKey"],["new","quoted","accepted","declined","expired","cancelled"]),
  pools: E([...base,"cityId","areaId","categoryId","date","threshold","counter","status","idempotencyKey"],["collecting","invited","backup_invited","accepted_pending_fee_approval","confirmed","unfilled","cancelled","released","completed"]),
  bookings: E([...base,"poolId","enquiryId","quoteId","customerId","salonId","artistId","slot","guestCount","status","idempotencyKey"],["held","confirmed","completed","cancelled","no_show","disputed"],["serviceSubtotalPaise","travelPaise","addOnsPaise","taxPaise","totalPaise"]),
  quotes: E([...base,"enquiryId","artistId","status","expiresAt","policyVersion","idempotencyKey"],["draft","sent","accepted","declined","expired","superseded"],["serviceSubtotalPaise","travelPaise","addOnsPaise","taxPaise","totalPaise","commissionPaise"]),
  founding: E([...base,"artistId","cohortSlot","approvedAt","expiresAt","completedFreeBookings","status"],["reserved","active","exhausted","expired","revoked"]),
  commission: E([...base,"bookingId","artistId","rateBps","status","idempotencyKey"],["accrued","invoiced","paid","reversed","waived"],["serviceSubtotalPaise","commissionPaise","artistNetPaise"]),
  payments: E([...base,"bookingId","payerId","payeeId","method","providerRef","status","idempotencyKey"],["initiated","pending","succeeded","failed","unknown","refunded","partially_refunded"],["amountPaise"]),
  refunds: E([...base,"paymentId","bookingId","reason","status","idempotencyKey"],["requested","approved","processing","succeeded","failed","rejected"],["amountPaise"]),
  cancellations: E([...base,"bookingId","actorId","reason","policyVersion","status","idempotencyKey"],["requested","approved","completed","rejected"],["refundDuePaise","feePaise"]),
  payouts: E([...base,"artistId","bookingId","status","providerRef","idempotencyKey"],["pending","processing","paid","failed","blocked"],["amountPaise"]),
  invoices: E([...base,"issuerId","recipientId","bookingId","commissionId","number","status"],["draft","issued","paid","void","credit_note"],["subtotalPaise","taxPaise","totalPaise"]),
  notifications: E([...base,"userId","channel","template","status","consentId","idempotencyKey"],["queued","sent","delivered","failed","suppressed"]),
  consent: E([...base,"subjectHash","channel","purpose","status","source","capturedAt","withdrawnAt"],["granted","withdrawn","expired"]),
  outreach: E([...base,"prospectHash","channel","campaignId","messageVersion","status","suppressionReason"],["identified","approved_to_contact","contacted","interested","declined","suppressed","converted"]),
  audit: E([...base,"actorId","action","entityType","entityId","reason","metadata"]),
  support: E([...base,"requesterId","bookingId","category","priority","status","assigneeId"],["open","acknowledged","in_progress","resolved","closed"]),
});

export function assertPaise(value, field = "amountPaise") {
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`${field} must be a non-negative integer paise amount`);
  return value;
}
export const rupeesToPaise = (rupees) => {
  if (!Number.isFinite(rupees) || rupees < 0) throw new TypeError("rupees must be non-negative");
  return Math.round(rupees * 100); // single rounding rule: half up for positive money
};
export function assertIdempotencyKey(key) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(String(key || "")))
    throw new TypeError("Idempotency-Key must be 8-128 safe characters");
  return String(key);
}
export function canTransition(entity, from, to) {
  const states = ENTITY_SCHEMAS[entity]?.states || [];
  return states.includes(from) && states.includes(to) && from !== to;
}
export function validateRecord(entity, record = {}) {
  const schema = ENTITY_SCHEMAS[entity];
  if (!schema) return { ok: false, errors: [`unknown entity ${entity}`] };
  const errors = [];
  if (!DATA_CLASSES.includes(record.dataClass)) errors.push("dataClass invalid");
  if (record.schemaVersion !== SCHEMA_VERSION) errors.push("schemaVersion invalid");
  for (const f of schema.moneyPaise) if (record[f] !== undefined) {
    try { assertPaise(record[f], f); } catch (e) { errors.push(e.message); }
  }
  if (schema.states.length && record.status !== undefined && !schema.states.includes(record.status))
    errors.push("status invalid");
  if (record.idempotencyKey !== undefined) {
    try { assertIdempotencyKey(record.idempotencyKey); } catch (e) { errors.push(e.message); }
  }
  return { ok: errors.length === 0, errors };
}

// PR4 classification. Explicit dataClass wins; otherwise fail closed.
// Demo/test/unknown can never be promoted by migration or approval code.
export function classifyRecord(record = {}) {
  if (DATA_CLASSES.includes(record.dataClass)) return record.dataClass;
  const text = `${record.id || ""} ${record.name || ""} ${record.shopName || ""}`.toLowerCase();
  if (record.demo === true || record.simulation === true || ["priya","neha"].includes(record.id) || String(record.id||"").startsWith("demo-") || /\bdemo\b/.test(text)) return "DEMO";
  if (record.test === true || /(^|[-_ ])test($|[-_ ])|test delete/.test(text)) return "TEST";
  if (record.status === "approved" && record.verified === true && record.consentAt) return "REAL_VERIFIED";
  if (record.ownerUserId || record.status === "pending" || record.status === "approved") return "REAL_UNVERIFIED";
  return "UNKNOWN";
}
export const isRealClass = (c) => c === "REAL_VERIFIED" || c === "REAL_UNVERIFIED";
export function canPromoteToReal(record = {}) {
  return classifyRecord(record) === "REAL_UNVERIFIED";
}
export function isPublicRealRecord(record = {}) {
  return classifyRecord(record) === "REAL_VERIFIED" && record.status === "approved";
}

// Versioned, idempotent migration framework. planMigration is pure/dry-run:
// it classifies and counts, never writes, never promotes demo/test/unknown.
export const MIGRATIONS = Object.freeze([
  Object.freeze({ id: "0001-classify-existing", from: 0, to: 1, reversible: true,
    description: "Add dataClass/schemaVersion; demo/test/unknown stay non-real" }),
]);
export function planMigration(recordsByEntity = {}, migrationId = "0001-classify-existing") {
  const migration = MIGRATIONS.find((m) => m.id === migrationId);
  if (!migration) throw new TypeError(`unknown migration ${migrationId}`);
  const counts = Object.fromEntries(DATA_CLASSES.map((c) => [c, 0]));
  const entities = {};
  for (const [entity, records] of Object.entries(recordsByEntity)) {
    entities[entity] = { total: records.length, counts: Object.fromEntries(DATA_CLASSES.map((c) => [c, 0])) };
    for (const r of records) { const c = classifyRecord(r); counts[c]++; entities[entity].counts[c]++; }
  }
  return { migration, dryRun: true, writes: 0, counts, entities,
    blockedFromReal: counts.DEMO + counts.TEST + counts.UNKNOWN };
}
export function assertMigrationApproved({ approvedByAkshat, backupVerified, stagingRehearsed } = {}) {
  if (!approvedByAkshat || !backupVerified || !stagingRehearsed)
    throw new Error("Real migration blocked: Akshat approval, verified backup and staging rehearsal required");
  return true;
}
