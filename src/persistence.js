// Serializable demo-store snapshots for DynamoDB persistence.
//
// The rules engine is deliberately synchronous and dependency-free. Lambda
// loads one versioned snapshot, runs the exact same rules locally, then saves
// it back with a conditional write. If two requests race, only one version
// can win; the loser reloads and retries instead of overwriting state.
export function serializeStore(store) {
  return JSON.stringify({
    pools: [...store.pools.entries()],
    idempotency: [...store.idempotency.entries()],
    trace: store.trace,
    vendors: [...store.vendors.entries()],
    vendorSeq: store.vendorSeq, availability: store.availability || {},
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
    vendorSeq: Number(data.vendorSeq) || 0, availability: data.availability || {},
  };
}
