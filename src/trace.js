// Judge Trace: every important backend decision becomes one readable event.
// `service` names the AWS service that owns the step on AWS, so the demo
// video can show the same event in the UI and in the AWS Console.
export const TRACE_SERVICES = {
  booking_added: "API Gateway + Lambda → DynamoDB",
  threshold_triggered_once: "DynamoDB conditional write (exactly once)",
  booking_removed: "API Gateway + Lambda → DynamoDB",
  artist_accepted: "API Gateway + Lambda → DynamoDB",
  artist_rejected: "API Gateway + Lambda → DynamoDB",
  backup_reassigned: "Lambda rules engine (backup artist)",
  vendor_applied_pending: "API Gateway + Lambda → DynamoDB",
  vendor_approved_verified: "Admin review → DynamoDB",
  vendor_rejected: "Admin review → DynamoDB",
  pool_released_48h: "EventBridge Scheduler (48h cut-off)",
  route_reminder_24h: "EventBridge Scheduler (24h reminder)",
  chat_parsed: "Bedrock Nova Micro (language only) / local parser fallback",
  fee_approval_required: "Lambda rules engine (backup fee approval)",
  revised_fee_approved: "Lambda rules engine (salons approved revised fee)",
  accepted_pending_fee_approval: "Lambda rules engine (accepted, not confirmed)",
  assignment_confirmed: "Lambda rules engine (assignment confirmed)",
  pool_cancelled: "Lambda rules engine (pool cancelled)",
  pool_recovered: "Lambda rules engine (pool recovered)",
  artist_unfilled: "Lambda rules engine (no eligible artist)",
  salon_committed_share: "Lambda rules engine (salon committed its share)",
};
// Trace tag: AI only reads language; every money/assignment event is rules.
export const traceTag = (event) => event === "chat_parsed" ? "ai-language" : "rules";

export function pushTrace(store, event, fields = {}) {
  const entry = {
    seq: store.trace.length + 1,
    at: new Date().toISOString(),
    event,
    tag: traceTag(event),
    service: TRACE_SERVICES[event] || "Lambda rules engine",
    ...fields,
  };
  store.trace.push(entry);
  return entry;
}
