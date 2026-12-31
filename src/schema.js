// PR3+PR4: real-production schema, migration framework, data classification.
// Framework only: no real-data migration runs from this module. Migrations
// are dry-run plans until a separately approved production migration PR.
import { createHmac, timingSafeEqual } from "node:crypto";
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
// Declared field types. Every declared field is required unless listed in
// OPTIONAL_FIELDS (nullable); unknown fields are rejected. This is a
// fail-closed boundary for imports/API records, not a partial shape check.
const OPTIONAL_FIELDS = new Set(["phoneHash","cityId","verificationId","effectiveTo","expiresAt","withdrawnAt","providerRef","consentId","assigneeId","suppressionReason","bookingId","commissionId"]);
const ARRAY_FIELDS = new Set(["areaIds","proofRefs","inclusions","exclusions"]);
const INT_FIELDS = new Set(["schemaVersion","version","durationMins","capacity","bookedCount","guestCount","threshold","counter","cohortSlot","completedFreeBookings","rateBps","travelRadiusKm"]);
const DATE_FIELDS = new Set(["date"]);
const DATETIME_FIELDS = new Set(["createdAt","updatedAt","consentAt","decidedAt","effectiveFrom","effectiveTo","startAt","endAt","expiresAt","approvedAt","capturedAt","withdrawnAt"]);
function fieldType(entity, field, schema) {
  if (schema.moneyPaise.includes(field)) return "paise";
  if (field === "status") return "status";
  if (field === "dataClass") return "dataClass";
  if (ARRAY_FIELDS.has(field)) return "string[]";
  if (INT_FIELDS.has(field)) return "integer";
  if (DATE_FIELDS.has(field)) return "date";
  if (DATETIME_FIELDS.has(field)) return "datetime";
  if (field === "metadata") return "object";
  return "string";
}
export function validateRecord(entity, record = {}) {
  const schema = ENTITY_SCHEMAS[entity];
  if (!schema) return { ok: false, errors: [`unknown entity ${entity}`] };
  if (!record || typeof record !== "object" || Array.isArray(record))
    return { ok: false, errors: ["record must be an object"] };
  const errors = [];
  const declared = new Set([...schema.fields, ...schema.moneyPaise]);
  for (const f of Object.keys(record)) if (!declared.has(f)) errors.push(`${f} is not a declared field`);
  for (const f of declared) {
    const v = record[f];
    if (v === undefined || v === null) {
      if (!OPTIONAL_FIELDS.has(f)) errors.push(`${f} is required`);
      continue;
    }
    const t = fieldType(entity, f, schema);
    if (t === "paise") { try { assertPaise(v, f); } catch (e) { errors.push(e.message); } }
    else if (t === "dataClass" && !DATA_CLASSES.includes(v)) errors.push("dataClass invalid");
    else if (t === "status" && (!schema.states.length || !schema.states.includes(v))) errors.push("status invalid");
    else if (t === "string[]" && (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !x.trim()))) errors.push(`${f} must be an array of non-empty strings`);
    else if (t === "integer" && (!Number.isSafeInteger(v) || v < 0 || (["version","schemaVersion","durationMins","capacity","guestCount","threshold","cohortSlot"].includes(f) && v < 1))) errors.push(`${f} must be a valid integer`);
    else if (t === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) errors.push(`${f} must be YYYY-MM-DD`);
    else if (t === "datetime" && (typeof v !== "string" || !Number.isFinite(Date.parse(v)))) errors.push(`${f} must be an ISO datetime`);
    else if (t === "object" && (typeof v !== "object" || Array.isArray(v))) errors.push(`${f} must be an object`);
    else if (t === "string" && (typeof v !== "string" || !v.trim())) errors.push(`${f} must be a non-empty string`);
  }
  if (record.schemaVersion !== undefined && record.schemaVersion !== SCHEMA_VERSION) errors.push("schemaVersion invalid");
  if (record.rateBps !== undefined && Number.isSafeInteger(record.rateBps) && record.rateBps > 10000) errors.push("rateBps must be <= 10000");
  if (record.idempotencyKey !== undefined && record.idempotencyKey !== null) {
    try { assertIdempotencyKey(record.idempotencyKey); } catch (e) { errors.push(e.message); }
  }
  return { ok: errors.length === 0, errors };
}

// PR4 trust boundary. Caller-supplied evidence objects, source strings and
// actor roles are NEVER trusted. REAL_VERIFIED requires a branded verifier
// created server-side by createTrustVerifier(): evidence is fetched through
// its DB lookup abstraction (or verified from a server-signed token), never
// taken from the record or a plain caller object. A forged plain object
// cannot enter the WeakSet brand.
const TRUSTED_SOURCES = new Set(["server_verification","admin"]);
const TRUSTED_ROLES = new Set(["admin","system"]);
const EVIDENCE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
const verifierBrand = new WeakSet();
function evidencePayload(e) {
  return JSON.stringify({status:e.status,artistId:e.artistId||null,vendorId:e.vendorId||null,subjectId:e.subjectId||null,reviewerId:e.reviewerId,proofRefs:e.proofRefs,consentAt:e.consentAt,decidedAt:e.decidedAt,expiresAt:e.expiresAt||null});
}
export function signEvidence(evidence, secret) {
  if (!secret || String(secret).length < 16) throw new Error("evidence signing secret must be server-side and at least 16 chars");
  return createHmac("sha256", String(secret)).update(evidencePayload(evidence)).digest("hex");
}
// lookup(subjectId) -> evidence record from DB (sync), OR secret + signed
// token presented by server code. source/actorRole are bound at creation
// by trusted server code, not per-call by the caller.
export function createTrustVerifier({ source, actorRole, lookup = null, secret = null, now = null } = {}) {
  if (!TRUSTED_SOURCES.has(source) || !TRUSTED_ROLES.has(actorRole))
    throw new Error("trust verifier requires trusted server source and role");
  if (typeof lookup !== "function" && !secret)
    throw new Error("trust verifier requires a DB lookup or signing secret");
  const verifier = Object.freeze({ source, actorRole,
    resolve(subjectId, presented = null) {
      let e = null;
      if (typeof lookup === "function") e = lookup(subjectId);
      else if (presented?.evidence && presented?.signature && secret) {
        const expected = signEvidence(presented.evidence, secret);
        const a = Buffer.from(expected), b = Buffer.from(String(presented.signature));
        if (a.length === b.length && timingSafeEqual(a, b)) e = presented.evidence;
      }
      return e || null;
    },
    nowMs: () => now ? new Date(now).getTime() : Date.now(),
  });
  verifierBrand.add(verifier);
  return verifier;
}
function validEvidence(record, trust = {}) {
  const verifier = trust?.verifier;
  if (!verifier || !verifierBrand.has(verifier)) return false;
  const subjects = [record.id, record.artistId, record.vendorId].filter(Boolean);
  let e = null;
  for (const subject of subjects) { e = verifier.resolve(subject, trust.presented || null); if (e) break; }
  if (!e || e.status !== "approved") return false;
  if (!e.reviewerId || !Array.isArray(e.proofRefs) || !e.proofRefs.length || e.proofRefs.some((p) => !String(p || "").trim())) return false;
  const subject = e.artistId || e.vendorId || e.subjectId;
  if (!subject || !subjects.includes(subject)) return false;
  const now = verifier.nowMs();
  const decided = new Date(e.decidedAt || "").getTime();
  const consent = new Date(e.consentAt || "").getTime();
  if (!Number.isFinite(decided) || !Number.isFinite(consent)) return false;
  if (decided > now || consent > now || now - decided > EVIDENCE_MAX_AGE_MS) return false;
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
export function assignDataClass(record = {}, trust = {}) {
  if (!trust?.verifier || !verifierBrand.has(trust.verifier))
    throw new Error("dataClass assignment requires a server-created trust verifier");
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
