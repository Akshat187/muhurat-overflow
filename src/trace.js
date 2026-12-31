// Judge Trace: every important backend decision becomes one readable event.
// `service` is shown in public Pool activity, so it is plain
// user-facing language — never provider/internal service names.
export const TRACE_SERVICES = {
  booking_added: "Muhurat rules",
  threshold_triggered_once: "Pool locked once at 6/6",
  booking_removed: "Muhurat rules",
  artist_accepted: "Muhurat rules",
  artist_rejected: "Muhurat rules",
  backup_reassigned: "Backup artist invited",
  vendor_applied_pending: "Muhurat rules",
  vendor_approved_verified: "Admin verification",
  vendor_rejected: "Admin verification",
  pool_released_48h: "48-hour cut-off",
  route_reminder_24h: "24-hour reminder",
  chat_parsed: "Message understood — local parser, rules decide",
  fee_approval_required: "Salon fee approval",
  revised_fee_approved: "Salon fee approval",
  accepted_pending_fee_approval: "Artist accepted — confirmation pending",
  assignment_confirmed: "Assignment confirmed",
  pool_cancelled: "Pool cancelled",
  pool_recovered: "Pool recovered",
  artist_unfilled: "No eligible artist yet",
  salon_committed_share: "Salon committed its share",
};
// Trace tag: AI only reads language; every money/assignment event is rules.
export const traceTag = (event) => event === "chat_parsed" ? "ai-language" : "rules";

export function pushTrace(store, event, fields = {}) {
  const entry = {
    seq: store.trace.length + 1,
    at: new Date().toISOString(),
    event,
    tag: traceTag(event),
    service: TRACE_SERVICES[event] || "Muhurat rules",
    ...fields,
  };
  store.trace.push(entry);
  return entry;
}
