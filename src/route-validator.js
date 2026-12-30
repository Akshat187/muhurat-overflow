// Route feasibility + capacity validator (ChatGPT Priority 1, 30 Dec 2026).
// Pure function: no store, no I/O. One place that answers "can one artist
// actually do this route?" — pool/slot/salon caps, stop overlaps, travel
// legs (incl. Step 3 provisional semantics) and the artist's own declared
// capacity (max guests/day, guests/hour, guest minutes, working hours).
// Declared limits are enforced; undeclared limits are warnings, never
// silently treated as unlimited proof of capacity. Malformed bookings or
// legs fail closed (INVALID_BOOKING / ROUTE_LEG_INVALID) — a validator
// that cannot parse its input must never report a route feasible.
const num = (x) => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : null; };
const parseStart = (b) => {
  if (Number.isFinite(b.startMins)) return b.startMins >= 0 && b.startMins < 1440 ? b.startMins : null;
  const t = String(b.startTime || b.slot || "");
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
// Error codes that are about THIS artist's declared capacity. Eligibility
// filtering must use only these: a route defect (overlap, unknown
// location, pool cap) is not an artist defect and must not silently
// filter out every artist / mask the real error as "no eligible artist".
export const ARTIST_CAPACITY_ERROR_CODES = new Set([
  "ARTIST_CAPACITY_EXCEEDED", "ARTIST_WORKING_HOURS_EXCEEDED",
  "ARTIST_RATE_EXCEEDED", "ARTIST_GUEST_TIME_TOO_SHORT",
]);

export function validateRouteCapacity({
  bookings = [], legs = [], artistProfile = null, stage = "booking",
  threshold = null, slotCapacity = null, maxSalons = null,
} = {}) {
  const errors = [], warnings = [];
  const err = (code, message) => errors.push({ code, message });
  if (!Array.isArray(bookings) || !Array.isArray(legs)) {
    err("INVALID_BOOKING", "Route bookings/legs must be arrays — route cannot be verified");
    bookings = Array.isArray(bookings) ? bookings : [];
    legs = Array.isArray(legs) ? legs : [];
  }
  const stops = [...bookings].map((b) => {
    const start = b && typeof b === "object" ? parseStart(b) : null;
    const count = Number(b?.count);
    const duration = b?.durationMins === undefined ? 60 : Number(b.durationMins);
    const valid = !!b && typeof b === "object" && start !== null &&
      Number.isInteger(count) && count >= 1 &&
      Number.isFinite(duration) && duration >= 5 && duration <= 480 &&
      !!(b.vendorId || b.vendor);
    if (!valid)
      err("INVALID_BOOKING", `Booking at ${b?.vendor || "unknown salon"} is malformed (start/count/duration/vendor) — route cannot be verified`);
    const workMins = valid ? count * duration : 0;
    return { ...b, startMins: start, count: valid ? count : 0, durationMins: duration,
      workMins, endMins: start === null ? null : start + workMins };
  }).sort((a, b) => (a.startMins ?? 0) - (b.startMins ?? 0));

  const totalGuests = stops.reduce((s, b) => s + b.count, 0);
  const salonCount = new Set(stops.map((b) => b.vendorId || b.vendor).filter(Boolean)).size;
  const totalWorkMins = stops.reduce((s, b) => s + b.workMins, 0);
  const totalTravelMins = legs.reduce((s, l) => s + (Number(l?.travelMins) || 0) + (Number(l?.bufferMins) || 0), 0);
  const spanMins = stops.length && stops[0].startMins !== null
    ? Math.max(...stops.map((b) => b.endMins ?? b.startMins)) - stops[0].startMins : 0;

  if (threshold !== null && totalGuests > threshold)
    err("OVER_THRESHOLD", `Pool capacity exceeded: ${totalGuests}/${threshold} guests`);
  if (maxSalons !== null && salonCount > maxSalons)
    err("POOL_SALON_LIMIT", `Only ${maxSalons} salons per pool — route has ${salonCount}`);
  if (slotCapacity !== null) {
    const perSlot = {};
    for (const b of stops) perSlot[b.slot] = (perSlot[b.slot] || 0) + b.count;
    for (const [slot, n] of Object.entries(perSlot))
      if (n > slotCapacity) err("SLOT_FULL", `${slot} slot capacity exceeded: ${n}/${slotCapacity}`);
  }
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (a.endMins !== null && b.startMins !== null && b.startMins < a.endMins)
      err("ROUTE_OVERLAP", `Stops overlap: ${a.vendor} ends after ${b.vendor} starts — one artist cannot be in two salons at once`);
  }
  for (const l of legs) {
    if (!l || typeof l !== "object" ||
        (l.travelMins !== null && l.travelMins !== undefined && !Number.isFinite(Number(l.travelMins))) ||
        (l.slackMins !== null && l.slackMins !== undefined && !Number.isFinite(Number(l.slackMins))))
      err("ROUTE_LEG_INVALID", `Travel leg ${l?.fromVendor} → ${l?.toVendor} is malformed — route cannot be verified`);
    else if (l.needsManualVerification || l.travelMins === null || l.travelMins === undefined)
      err("ROUTE_LOCATION_UNKNOWN", `Route needs manual verification — salon location unknown for ${l.fromVendor} → ${l.toVendor}`);
    else if (l.slackMins < 0 && (!l.provisional || l.definiteSlackMins < 0))
      err("ROUTE_TOO_TIGHT", `Route too tight — ${l.fromVendor} → ${l.toVendor}: need ${l.travelMins} min travel + ${l.bufferMins} min buffer, short by ${-l.slackMins} min`);
    else if (l.slackMins < 0 && l.provisional && stage === "confirm")
      err("ROUTE_PROVISIONAL_TOO_TIGHT", `Route cannot be confirmed yet — ${l.fromVendor} → ${l.toVendor} travel is a provisional conservative estimate with no OSRM road route to verify it`);
    else if (l.provisional)
      warnings.push({ code: "ROUTE_PROVISIONAL", message: `${l.fromVendor} → ${l.toVendor} travel is provisional (no OSRM road route / live traffic)` });
  }

  const p = artistProfile && typeof artistProfile === "object" ? artistProfile : null;
  if (!p) warnings.push({ code: "CAPACITY_UNDECLARED", message: "Artist capacity profile not declared — capacity not verified" });
  else {
    const maxGuests = num(p.maxGuestsPerDay), perHour = num(p.guestsPerHour),
      guestMinutes = num(p.guestMinutes), workingHours = num(p.workingHoursPerDay),
      teamSize = num(p.teamSize) || 1;
    const declared = [maxGuests, perHour, guestMinutes, workingHours].filter((x) => x !== null).length;
    if (declared === 0)
      warnings.push({ code: "CAPACITY_UNDECLARED", message: "Artist capacity profile empty — capacity not verified" });
    else if (declared < 4)
      warnings.push({ code: "CAPACITY_PARTIALLY_DECLARED", message: "Artist capacity profile partially declared — undeclared limits not verified" });
    if (maxGuests !== null && totalGuests > maxGuests)
      err("ARTIST_CAPACITY_EXCEEDED", `Artist capacity exceeded: pool has ${totalGuests} guests, artist declared max ${maxGuests} guests/day`);
    if (workingHours !== null && Math.max(spanMins, totalWorkMins + totalTravelMins) > workingHours * 60)
      err("ARTIST_WORKING_HOURS_EXCEEDED",
        `Route needs ${Math.max(spanMins, totalWorkMins + totalTravelMins)} min (span ${spanMins}, work+travel+buffer ${totalWorkMins + totalTravelMins}) exceeds artist working window ${workingHours}h/day`);
    for (const b of stops) {
      const duration = b.durationMins;
      // Team works guests in parallel (same semantics as joinVendor's
      // guestMinutes*guestsPerHour <= 60*teamSize): a 3-person team at
      // 60 min/guest does 3 guests/hour, not 1.
      const pace = 60 * teamSize / duration;
      if (perHour !== null && pace > perHour)
        err("ARTIST_RATE_EXCEEDED", `Booking pace ${Math.round(pace * 10) / 10} guests/hour at ${b.vendor} exceeds artist declared ${perHour} guests/hour (team ${teamSize})`);
      if (guestMinutes !== null && duration * teamSize < guestMinutes)
        err("ARTIST_GUEST_TIME_TOO_SHORT", `Duration ${duration} min/guest at ${b.vendor} is below artist declared ${guestMinutes} min/guest (team ${teamSize})`);
    }
  }
  return { ok: errors.length === 0, errors, warnings,
    metrics: { totalGuests, salonCount, stopCount: stops.length, totalWorkMins, totalTravelMins, spanMins } };
}
