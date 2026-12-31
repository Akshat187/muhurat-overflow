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
// Explicit allowed-transition graph. Anything not listed is denied,
// including terminal-state exits and same-state "transitions".
const T = (map) => Object.freeze(Object.fromEntries(Object.entries(map).map(([k,v]) => [k, Object.freeze(v)])));
export const TRANSITIONS = Object.freeze({
  users: T({active:["suspended","deleted"],suspended:["active","deleted"],deleted:[]}),
  artists: T({invited:["applied","rejected"],applied:["identity_pending","rejected"],identity_pending:["proof_pending","rejected"],proof_pending:["terms_pending","rejected"],terms_pending:["verified","rejected"],verified:["approved_for_listing","suspended"],approved_for_listing:["suspended"],suspended:["verified","rejected"],rejected:[]}),
  verification: T({pending:["approved","rejected","expired"],approved:["expired"],rejected:[],expired:[]}),
  services: T({draft:["active","archived"],active:["paused","archived"],paused:["active","archived"],archived:[]}),
  prices: T({draft:["active"],active:["superseded"],superseded:[]}),
  availability: T({open:["blocked","full"],blocked:["open"],full:["open","blocked"]}),
  cities: T({coming_soon:["applications_open","enquiry_open","paused"],applications_open:["enquiry_open","paused"],enquiry_open:["bookable","paused"],bookable:["paused"],paused:["applications_open","enquiry_open"]}),
  waitlist: T({waiting:["contacted","opted_out"],contacted:["converted","opted_out"],converted:[],opted_out:[]}),
  enquiry: T({new:["quoted","declined","expired","cancelled"],quoted:["accepted","declined","expired","cancelled"],accepted:["cancelled"],declined:[],expired:[],cancelled:[]}),
  pools: T({collecting:["invited","unfilled","cancelled"],invited:["backup_invited","accepted_pending_fee_approval","unfilled","cancelled"],backup_invited:["accepted_pending_fee_approval","unfilled","cancelled"],accepted_pending_fee_approval:["confirmed","cancelled","released"],confirmed:["completed","cancelled"],unfilled:[],cancelled:[],released:[],completed:[]}),
  bookings: T({held:["confirmed","cancelled"],confirmed:["completed","cancelled","no_show","disputed"],completed:["disputed"],cancelled:[],no_show:["disputed"],disputed:[]}),
  quotes: T({draft:["sent","superseded"],sent:["accepted","declined","expired","superseded"],accepted:[],declined:[],expired:[],superseded:[]}),
  founding: T({reserved:["active","revoked"],active:["exhausted","expired","revoked"],exhausted:[],expired:[],revoked:[]}),
  commission: T({accrued:["invoiced","reversed","waived"],invoiced:["paid","reversed"],paid:["reversed"],reversed:[],waived:[]}),
  payments: T({initiated:["pending","failed","unknown"],pending:["succeeded","failed","unknown"],unknown:["succeeded","failed"],succeeded:["refunded","partially_refunded"],partially_refunded:["refunded"],failed:[],refunded:[]}),
  refunds: T({requested:["approved","rejected"],approved:["processing"],processing:["succeeded","failed"],failed:["processing"],succeeded:[],rejected:[]}),
  cancellations: T({requested:["approved","rejected"],approved:["completed"],completed:[],rejected:[]}),
  payouts: T({pending:["processing","blocked"],processing:["paid","failed"],failed:["pending","blocked"],blocked:["pending"],paid:[]}),
  invoices: T({draft:["issued","void"],issued:["paid","void","credit_note"],paid:["credit_note"],void:[],credit_note:[]}),
  notifications: T({queued:["sent","failed","suppressed"],sent:["delivered","failed"],delivered:[],failed:["queued"],suppressed:[]}),
  consent: T({granted:["withdrawn","expired"],withdrawn:[],expired:[]}),
  outreach: T({identified:["approved_to_contact","suppressed"],approved_to_contact:["contacted","suppressed"],contacted:["interested","declined","suppressed","converted"],interested:["converted","declined","suppressed"],declined:[],suppressed:[],converted:[]}),
  audit: T({}),
  support: T({open:["acknowledged"],acknowledged:["in_progress"],in_progress:["resolved"],resolved:["closed","in_progress"],closed:[]}),
});
export function canTransition(entity, from, to) {
  return Boolean(TRANSITIONS[entity]?.[from]?.includes(to));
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

// PR4 trust boundary. A supplied record.dataClass is NEVER trusted: it may
// be forged by a client/import. REAL_VERIFIED is assigned only from trusted
// server-side verification/admin evidence passed separately in `trust`
// ({source:"server_verification"|"admin", actorRole:"admin"|"system",
// evidence:{...}, now?}), never from fields on the record itself.
const TRUSTED_SOURCES = new Set(["server_verification","admin"]);
const TRUSTED_ROLES = new Set(["admin","system"]);
const EVIDENCE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
function validEvidence(record, trust = {}) {
  if (!TRUSTED_SOURCES.has(trust.source) || !TRUSTED_ROLES.has(trust.actorRole)) return false;
  const e = trust.evidence;
  if (!e || e.status !== "approved") return false;
  if (!e.reviewerId || !Array.isArray(e.proofRefs) || !e.proofRefs.length || e.proofRefs.some((p) => !String(p || "").trim())) return false;
  const subject = e.artistId || e.vendorId || e.subjectId;
  if (!subject || ![record.id, record.artistId, record.vendorId].filter(Boolean).includes(subject)) return false;
  const now = trust.now ? new Date(trust.now).getTime() : Date.now();
  const decided = new Date(e.decidedAt || "").getTime();
  const consent = new Date(e.consentAt || "").getTime();
  if (!Number.isFinite(decided) || !Number.isFinite(consent)) return false;
  if (decided > now || consent > now || now - decided > EVIDENCE_MAX_AGE_MS) return false; // future/stale
  if (e.expiresAt && !(new Date(e.expiresAt).getTime() > now)) return false;
  return true;
}
function nonRealClass(record) {
  const text = `${record.id || ""} ${record.name || ""} ${record.shopName || ""}`.toLowerCase();
  if (record.demo === true || record.simulation === true || ["priya","neha"].includes(record.id) || String(record.id||"").startsWith("demo-") || /\bdemo\b/.test(text)) return "DEMO";
  if (record.test === true || /(^|[-_ ])test($|[-_ ])|test delete/.test(text)) return "TEST";
  return null;
}
export function classifyRecord(record = {}, trust = {}) {
  const nonReal = nonRealClass(record);
  if (nonReal) return nonReal;
  const approved = ["approved","approved_for_listing"].includes(record.status);
  if (approved && validEvidence(record, trust)) return "REAL_VERIFIED";
  if (record.ownerUserId || record.userId || ["pending","approved","approved_for_listing","applied","verified"].includes(record.status)) return "REAL_UNVERIFIED";
  return "UNKNOWN";
}
// Only trusted server verification/admin may assign a class for storage.
export function assignDataClass(record = {}, trust = {}) {
  if (!TRUSTED_SOURCES.has(trust.source) || !TRUSTED_ROLES.has(trust.actorRole))
    throw new Error("dataClass assignment requires trusted server verification or admin");
  return classifyRecord(record, trust);
}
export const isRealClass = (c) => c === "REAL_VERIFIED" || c === "REAL_UNVERIFIED";
// Promotion to REAL_VERIFIED: only a real-unverified record, only with
// trusted valid evidence. Demo/test/unknown/already-verified never promote.
export function canPromoteToReal(record = {}, trust = {}) {
  return classifyRecord(record) === "REAL_UNVERIFIED" && classifyRecord(record, trust) === "REAL_VERIFIED";
}
export function isPublicRealRecord(record = {}, trust = {}) {
  return classifyRecord(record, trust) === "REAL_VERIFIED" &&
    ["approved","approved_for_listing"].includes(record.status);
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
