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
