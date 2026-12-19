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
    audit: store.audit || [],
    userSeq: store.userSeq || 0,
    otps: [...(store.otps || new Map()).entries()], payments: store.payments || [],
    payouts: store.payouts || [], refunds: store.refunds || [],
    notifications: store.notifications || [], productionSeq: store.productionSeq || 0,
    webhookEvents: store.webhookEvents || [], backupRecords: store.backupRecords || [], metrics: store.metrics || null,
    rateLimits: store.rateLimits || {},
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
    audit: Array.isArray(data.audit) ? data.audit : [],
    userSeq: Number(data.userSeq) || 0,
    otps: new Map(data.otps || []), payments: data.payments || [], payouts: data.payouts || [],
    refunds: data.refunds || [], notifications: data.notifications || [],
    productionSeq: Number(data.productionSeq) || 0,
    webhookEvents: data.webhookEvents || [], backupRecords: data.backupRecords || [], metrics: data.metrics || undefined,
    rateLimits: data.rateLimits && typeof data.rateLimits === "object" ? data.rateLimits : {},
  };
}
