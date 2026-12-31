// Pure UI-state helpers shared by app.js and tests.

export async function retryTransient(operation, {
  maxAttempts = 3,
  delays = [500, 1200],
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  isTransient = () => false,
  onRetry = () => {},
  onConfirmedFailure = () => {},
} = {}) {
  let lastError;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (!isTransient(error) || attempt === maxAttempts - 1) {
        if (isTransient(error)) onConfirmedFailure(error, attempt);
        throw error;
      }
      // A transient failure is still "checking", not confirmed offline.
      onRetry(error, attempt);
      await sleep(delays[Math.min(attempt, delays.length - 1)] ?? 0);
    }
  }
  throw lastError;
}

// Only safe requests may be replayed automatically: GETs (no body in
// app.js api()) and the read-only vendor search. Every other POST —
// auth, admin mutations, bookings, payments — gets exactly one attempt,
// because a network failure does not prove the server did not act.
export const isRetryableApiRequest = (path, body) =>
  !body || path === "/api/vendors/find";

export async function retryApiRequest(path, body, operation, options = {}) {
  return retryTransient(operation, {
    ...options,
    maxAttempts: isRetryableApiRequest(path, body) ? 3 : 1,
    isTransient: (e) => Boolean(e?.transientBackend),
  });
}

export const FIND_CLEARED_MESSAGE = "Filters cleared — showing Party Makeup in Hyderabad.";

export function findServiceMessage(current = { text: "", kind: "" }, service = "party-makeup") {
  if (service !== "party-makeup") {
    return {
      text: service === "mehndi"
        ? "Mehndi is coming next. Join the waitlist to be notified when it becomes available."
        : "This category is coming next. Join the waitlist to be notified when it becomes available.",
      kind: "coming-next",
    };
  }
  // Switching back to the live service clears only the stale coming-next
  // notice. Genuine errors/info from other actions are preserved.
  return current?.kind === "coming-next" ? { text: "", kind: "" } : { text: current?.text || "", kind: current?.kind || "" };
}

// An expired pool is history, not an invitation. Every inviting line
// ("seats left", "more needed", "your salon — add bookings") must be
// replaced by the expired/not-bookable state, never shown alongside it.
export const isExpiredPool = (pool) => Boolean(pool?.expired || pool?.status === "expired" || pool?.displayStatus === "expired");

export function poolInviteCopy(pool) {
  if (!isExpiredPool(pool)) return { expired: false, stamp: null, headline: null, subline: null, slotInvite: true };
  return {
    expired: true,
    stamp: "EXPIRED DEMO",
    headline: "EXPIRED DEMO — date passed, not bookable",
    subline: "Not bookable. Start a current demo or join the pilot.",
    slotInvite: false,
  };
}

// Pool activity is public. Provider/internal names must never reach it,
// including entries saved before this wording existed, so the label is
// derived from the event, not from the stored raw service string.
export function publicActivityLabel(entry = {}) {
  switch (entry.event) {
    case "chat_parsed": return "Message understood — local parser, rules decide";
    case "threshold_triggered_once": return "Pool locked once at 6/6";
    case "vendor_approved_verified":
    case "vendor_rejected": return "Admin verification";
    case "pool_released_48h": return "48-hour cut-off";
    case "route_reminder_24h": return "24-hour reminder";
    default: return "Muhurat rules";
  }
}

export function sanitizePublicCopy(text) {
  return String(text ?? "")
    .replace(/Bedrock(?: Nova Micro)?(?: \(language only\))?(?: \/ local parser fallback)?/gi, "local parser")
    .replace(/Brevo/gi, "email service")
    .replace(/Razorpay/gi, "online payment");
}
