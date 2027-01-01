// Serializable store snapshots for DynamoDB persistence.
// Lambda loads one versioned snapshot, runs shared rules, then saves with a
// conditional write. Production accounts live in the same snapshot for the
// Hyderabad pilot; passwords are scrypt digests and session tokens are
// SHA-256 hashes only.
import { defaultAvailability } from "./rules.js";
export function serializeStore(store) {
  return JSON.stringify({
    version: 3,
    pools: [...store.pools.entries()],
    idempotency: [...store.idempotency.entries()],
    trace: store.trace,
    vendors: [...store.vendors.entries()],
    vendorSeq: store.vendorSeq,
    availability: store.availability || {},
    users: [...(store.users || new Map()).entries()],
    sessions: [...(store.sessions || new Map()).entries()],
    mfaChallenges: [...(store.mfaChallenges || new Map()).entries()],
    audit: store.audit || [],
    userSeq: store.userSeq || 0,
    otps: [...(store.otps || new Map()).entries()], payments: store.payments || [],
    payouts: store.payouts || [], refunds: store.refunds || [],
    notifications: store.notifications || [], productionSeq: store.productionSeq || 0,
    webhookEvents: store.webhookEvents || [], backupRecords: store.backupRecords || [], metrics: store.metrics || null,
    rateLimits: store.rateLimits || {},
    waitlist: store.waitlist || [],
    verificationEvidence: store.verificationEvidence || {},
    enquiries: store.enquiries || [], quotes: store.quotes || [],
    commissionLedger: store.commissionLedger || [], foundingEntitlements: store.foundingEntitlements || [], completedBookings: store.completedBookings || [], completionConfirmations: store.completionConfirmations || [], receiptArtefacts: store.receiptArtefacts || [],
    supportTickets: store.supportTickets || [], communicationConsents: store.communicationConsents || {},
    communicationSuppressions: store.communicationSuppressions || [], opsSeq: store.opsSeq || 0,
  });
}
export function restoreStore(payload) {
  const data = typeof payload === "string" ? JSON.parse(payload) : payload;
  if (!data || !Array.isArray(data.pools) || !Array.isArray(data.vendors))
    throw new Error("Invalid Muhurat store snapshot");
  return {
    pools: new Map(data.pools),
    idempotency: new Map(data.idempotency || []),
    trace: Array.isArray(data.trace) ? data.trace : [],
    vendors: new Map(data.vendors),
    vendorSeq: Number(data.vendorSeq) || 0,
    availability: data.availability || defaultAvailability(),
    users: new Map(data.users || []),
    sessions: new Map(data.sessions || []),
    mfaChallenges: new Map(data.mfaChallenges || []),
    audit: Array.isArray(data.audit) ? data.audit : [],
    userSeq: Number(data.userSeq) || 0,
    otps: new Map(data.otps || []), payments: data.payments || [], payouts: data.payouts || [],
    refunds: data.refunds || [], notifications: data.notifications || [],
    productionSeq: Number(data.productionSeq) || 0,
    webhookEvents: data.webhookEvents || [], backupRecords: data.backupRecords || [], metrics: data.metrics || undefined,
    rateLimits: data.rateLimits && typeof data.rateLimits === "object" ? data.rateLimits : {},
    waitlist: Array.isArray(data.waitlist) ? data.waitlist : [],
    verificationEvidence: data.verificationEvidence && typeof data.verificationEvidence === "object" && !Array.isArray(data.verificationEvidence) ? data.verificationEvidence : {},
    enquiries: Array.isArray(data.enquiries) ? data.enquiries : [],
    quotes: Array.isArray(data.quotes) ? data.quotes : [],
    commissionLedger: Array.isArray(data.commissionLedger) ? data.commissionLedger : [],
    foundingEntitlements: Array.isArray(data.foundingEntitlements) ? data.foundingEntitlements : [],
    completedBookings: Array.isArray(data.completedBookings) ? data.completedBookings : [],
    completionConfirmations: Array.isArray(data.completionConfirmations) ? data.completionConfirmations : [],
    receiptArtefacts: Array.isArray(data.receiptArtefacts) ? data.receiptArtefacts : [],
    supportTickets: Array.isArray(data.supportTickets) ? data.supportTickets : [],
    communicationConsents: data.communicationConsents && typeof data.communicationConsents === "object" && !Array.isArray(data.communicationConsents) ? data.communicationConsents : {},
    communicationSuppressions: Array.isArray(data.communicationSuppressions) ? data.communicationSuppressions : [],
    opsSeq: Number(data.opsSeq) || 0,
  };
}

// ---- Snapshot size guard + migration plan (free pilot) ----
// DynamoDB items cap at 400 KB. The whole production state is one snapshot
// item, so we measure it on every monitoring read and refuse a save that
// would cross the hard limit instead of failing obscurely at DynamoDB.
export const SNAPSHOT_DYNAMO_LIMIT_BYTES = 400 * 1024;
export function snapshotLimits(env = process.env) {
  const hard = Number(env.SNAPSHOT_MAX_BYTES) > 0 ? Number(env.SNAPSHOT_MAX_BYTES) : 395 * 1024;
  const warn = Number(env.SNAPSHOT_WARN_BYTES) > 0 ? Number(env.SNAPSHOT_WARN_BYTES) : 300 * 1024;
  return { warnBytes: Math.min(warn, hard), hardBytes: hard, dynamoLimitBytes: SNAPSHOT_DYNAMO_LIMIT_BYTES };
}
export function snapshotSizeInfo(payloadOrStore, env = process.env) {
  const payload = typeof payloadOrStore === "string" ? payloadOrStore : serializeStore(payloadOrStore);
  const bytes = Buffer.byteLength(payload);
  const { warnBytes, hardBytes, dynamoLimitBytes } = snapshotLimits(env);
  const level = bytes >= hardBytes ? "critical" : bytes >= warnBytes ? "warn" : "ok";
  let largest = [];
  try {
    const data = JSON.parse(payload);
    largest = Object.entries(data)
      .map(([key, value]) => ({ key, bytes: Buffer.byteLength(JSON.stringify(value ?? null)) }))
      .sort((a, b) => b.bytes - a.bytes).slice(0, 5);
  } catch { /* payload already validated by restoreStore on load */ }
  return { bytes, kib: Math.round(bytes / 102.4) / 10, warnBytes, hardBytes, dynamoLimitBytes,
    percentOfDynamoLimit: Math.round(bytes / dynamoLimitBytes * 1000) / 10, level,
    headroomBytes: Math.max(0, hardBytes - bytes), largest,
    label: level === "ok" ? "Snapshot size OK for pilot"
      : level === "warn" ? "Snapshot growing — plan per-entity migration"
      : "Snapshot at hard guard — migrate before adding more production data" };
}
export class SnapshotTooLargeError extends Error {
  constructor(info) {
    super(`Snapshot ${info.bytes} bytes exceeds guard ${info.hardBytes} bytes (DynamoDB item limit ${info.dynamoLimitBytes}). Export a backup and migrate to per-entity tables before saving more production data.`);
    this.name = "SnapshotTooLargeError"; this.code = "SNAPSHOT_TOO_LARGE"; this.status = 507; this.info = info;
  }
}
export function assertSnapshotWithinLimit(payload, env = process.env) {
  const info = snapshotSizeInfo(payload, env);
  if (info.bytes >= info.hardBytes) throw new SnapshotTooLargeError(info);
  return info;
}
export const SNAPSHOT_MIGRATION_PLAN = [
  "Trigger: start when monitoring shows warn (>=300 KiB) or pilot passes ~50 real accounts; finish before critical (395 KiB guard).",
  "New tables/items: USER#<id>, VENDOR#<id>, POOL#<id>, PAYMENT#<id>, NOTIFICATION#<id>, AUDIT#<date>#<seq> in the same DynamoDB table (single-table, on-demand, no new cost at pilot scale).",
  "Dual-write: keep snapshot writes, also write per-entity items; reads still from snapshot; compare counts/checksums hourly.",
  "Backfill: one-off script from a verified backup export; verify users/vendors/pools/payments counts and money totals match the snapshot.",
  "Cutover: flip reads to per-entity queries behind env flag; keep snapshot as rollback for 7 days; conditional writes per entity replace whole-snapshot versioning.",
  "Cleanup: prune expired sessions/OTPs, cap audit/trace/notifications, archive old pools to backup export before deleting snapshot item.",
];
