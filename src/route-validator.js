// Route feasibility + capacity validator (ChatGPT Priority 1, 30 Dec 2026).
// Pure function: no store, no I/O. One place that answers "can one artist
// actually do this route?" — pool/slot/salon caps, stop overlaps, travel
// legs (incl. Step 3 provisional semantics) and the artist's own declared
// capacity (max guests/day, guests/hour, guest minutes, working hours).
// Declared limits are enforced; undeclared limits are warnings, never
// silently treated as unlimited proof of capacity.
const num = (x) => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : null; };

export function validateRouteCapacity({
  bookings = [], legs = [], artistProfile = null, stage = "booking",
  threshold = null, slotCapacity = null, maxSalons = null,
} = {}) {
  const errors = [], warnings = [];
  const err = (code, message) => errors.push({ code, message });
  const stops = [...bookings].map((b) => {
    const start = b.startMins ?? (b.startTime || b.slot
      ? Number(String(b.startTime || b.slot).slice(0, 2)) * 60 + Number(String(b.startTime || b.slot).slice(3, 5) || 0) : null);
    const workMins = (Number(b.count) || 0) * Number(b.durationMins || 60);
    return { ...b, startMins: start, workMins, endMins: start === null ? null : start + workMins };
  }).sort((a, b) => (a.startMins ?? 0) - (b.startMins ?? 0));

  const totalGuests = stops.reduce((s, b) => s + (Number(b.count) || 0), 0);
  const salonCount = new Set(stops.map((b) => b.vendorId || b.vendor)).size;
  const totalWorkMins = stops.reduce((s, b) => s + b.workMins, 0);
  const totalTravelMins = legs.reduce((s, l) => s + (Number(l.travelMins) || 0) + (Number(l.bufferMins) || 0), 0);
  const spanMins = stops.length && stops[0].startMins !== null
    ? Math.max(...stops.map((b) => b.endMins)) - stops[0].startMins : 0;

  if (threshold !== null && totalGuests > threshold)
    err("OVER_THRESHOLD", `Pool capacity exceeded: ${totalGuests}/${threshold} guests`);
  if (maxSalons !== null && salonCount > maxSalons)
    err("POOL_SALON_LIMIT", `Only ${maxSalons} salons per pool — route has ${salonCount}`);
  if (slotCapacity !== null) {
    const perSlot = {};
    for (const b of stops) perSlot[b.slot] = (perSlot[b.slot] || 0) + (Number(b.count) || 0);
    for (const [slot, n] of Object.entries(perSlot))
      if (n > slotCapacity) err("SLOT_FULL", `${slot} slot capacity exceeded: ${n}/${slotCapacity}`);
  }
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (a.endMins !== null && b.startMins !== null && b.startMins < a.endMins)
      err("ROUTE_OVERLAP", `Stops overlap: ${a.vendor} ends after ${b.vendor} starts — one artist cannot be in two salons at once`);
  }
  for (const l of legs) {
    if (l.needsManualVerification || l.travelMins === null || l.travelMins === undefined)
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
    if (maxGuests === null && perHour === null && guestMinutes === null && workingHours === null)
      warnings.push({ code: "CAPACITY_UNDECLARED", message: "Artist capacity profile empty — capacity not verified" });
    if (maxGuests !== null && totalGuests > maxGuests)
      err("ARTIST_CAPACITY_EXCEEDED", `Artist capacity exceeded: pool has ${totalGuests} guests, artist declared max ${maxGuests} guests/day`);
    if (workingHours !== null && spanMins > workingHours * 60)
      err("ARTIST_WORKING_HOURS_EXCEEDED", `Route span ${spanMins} min exceeds artist working window ${workingHours}h/day`);
    if (workingHours !== null && totalWorkMins + totalTravelMins > workingHours * 60)
      err("ARTIST_WORKING_HOURS_EXCEEDED", `Work+travel+buffer ${totalWorkMins + totalTravelMins} min exceeds artist working window ${workingHours}h/day`);
    for (const b of stops) {
      const duration = Number(b.durationMins || 60);
      if (perHour !== null && 60 / duration > perHour)
        err("ARTIST_RATE_EXCEEDED", `Booking pace ${Math.round(60 / duration * 10) / 10} guests/hour at ${b.vendor} exceeds artist declared ${perHour} guests/hour`);
      if (guestMinutes !== null && duration * teamSize < guestMinutes)
        err("ARTIST_GUEST_TIME_TOO_SHORT", `Duration ${duration} min/guest at ${b.vendor} is below artist declared ${guestMinutes} min/guest (team ${teamSize})`);
    }
  }
  return { ok: errors.length === 0, errors, warnings,
    metrics: { totalGuests, salonCount, stopCount: stops.length, totalWorkMins, totalTravelMins, spanMins } };
}
