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
  "ARTIST_BRIDAL_TIME_TOO_SHORT", "CAPACITY_UNDECLARED",
  "CAPACITY_PARTIALLY_DECLARED", "CAPACITY_PROFILE_INVALID",
  "BRIDAL_CAPACITY_UNDECLARED",
]);
const bridalCountOf = (b) => {
  const raw = b?.bridalCount ?? b?.detail?.bridalCount;
  if (raw !== undefined && raw !== null) return Number(raw);
  const type = String(b?.serviceType || b?.detail?.serviceType || "").toLowerCase();
  return (b?.bridal === true || b?.detail?.bridal === true || type === "bridal") ? Number(b?.count) : 0;
};

export function validateRouteCapacity({
  bookings = [], legs = [], artistProfile = null, stage = "booking",
  threshold = null, slotCapacity = null, maxSalons = null, otherBookings = [],
} = {}) {
  const errors = [], warnings = [];
  const err = (code, message) => errors.push({ code, message });
  if (!Array.isArray(bookings) || !Array.isArray(legs) || !Array.isArray(otherBookings)) {
    err("INVALID_BOOKING", "Route bookings/legs must be arrays — route cannot be verified");
    bookings = Array.isArray(bookings) ? bookings : [];
    legs = Array.isArray(legs) ? legs : [];
    otherBookings = Array.isArray(otherBookings) ? otherBookings : [];
  }
  // Duration is never defaulted here: a stored/confirmed booking without an
  // explicit duration (15-180, same bounds as validateBooking) cannot be
  // verified and must fail closed, not silently become 60 minutes.
  const toStop = (b) => {
    const start = b && typeof b === "object" ? parseStart(b) : null;
    const count = Number(b?.count);
    const duration = (b?.durationMins === undefined || b?.durationMins === null || b?.durationMins === "")
      ? NaN : Number(b.durationMins);
    const bridalCount = bridalCountOf(b);
    const workMins = Number.isInteger(count) && count >= 1 && Number.isFinite(duration) ? count * duration : 0;
    const valid = !!b && typeof b === "object" && start !== null &&
      Number.isInteger(count) && count >= 1 &&
      Number.isFinite(duration) && duration >= 15 && duration <= 180 &&
      Number.isInteger(bridalCount) && bridalCount >= 0 && bridalCount <= count &&
      start + workMins <= 1440 &&
      !!(b.vendorId || b.vendor);
    if (!valid)
      err("INVALID_BOOKING", `Booking at ${b?.vendor || "unknown salon"} is malformed (start/count/duration/vendor) — route cannot be verified`);
    return { ...b, startMins: start, count: valid ? count : 0, durationMins: duration, bridalCount,
      workMins: valid ? workMins : 0, endMins: start === null ? null : start + (valid ? workMins : 0) };
  };
  const stops = bookings.map(toStop).sort((a, b) => (a.startMins ?? 0) - (b.startMins ?? 0));
  // Cross-pool: bookings this artist already committed to on the same date
  // count toward capacity/hours/overlap, but not toward this pool's caps.
  const otherStops = otherBookings.map(toStop).sort((a, b) => (a.startMins ?? 0) - (b.startMins ?? 0));
  const allStops = [...stops, ...otherStops].sort((a, b) => (a.startMins ?? 0) - (b.startMins ?? 0));

  const poolGuests = stops.reduce((s, b) => s + b.count, 0);
  const otherGuests = otherStops.reduce((s, b) => s + b.count, 0);
  const totalGuests = poolGuests + otherGuests;
  const salonCount = new Set(stops.map((b) => b.vendorId || b.vendor).filter(Boolean)).size;
  // Allocated elapsed work; upgraded below to required workload (incl.
  // bridal) once the artist's declared minutes are known.
  let totalWorkMins = allStops.reduce((s, b) => s + b.workMins, 0);
  const totalTravelMins = legs.reduce((s, l) => s + (Number(l?.travelMins) || 0) + (Number(l?.bufferMins) || 0), 0);
  const spanMins = allStops.length && allStops[0].startMins !== null
    ? Math.max(...allStops.map((b) => b.endMins ?? b.startMins)) - allStops[0].startMins : 0;

  if (stage === "confirm" && (threshold === null || slotCapacity === null || maxSalons === null))
    err("ROUTE_CAPACITY_CONFIG_MISSING", "Pool capacity configuration missing — route cannot be confirmed");
  if (threshold !== null && poolGuests > threshold)
    err("OVER_THRESHOLD", `Pool capacity exceeded: ${poolGuests}/${threshold} guests`);
  if (maxSalons !== null && salonCount > maxSalons)
    err("POOL_SALON_LIMIT", `Only ${maxSalons} salons per pool — route has ${salonCount}`);
  if (slotCapacity !== null) {
    const perSlot = {};
    for (const b of stops) perSlot[b.slot] = (perSlot[b.slot] || 0) + b.count;
    for (const [slot, n] of Object.entries(perSlot))
      if (n > slotCapacity) err("SLOT_FULL", `${slot} slot capacity exceeded: ${n}/${slotCapacity}`);
  }
  for (let i = 0; i < allStops.length - 1; i++) {
    const a = allStops[i], b = allStops[i + 1];
    if (a.endMins !== null && b.startMins !== null && b.startMins < a.endMins)
      err("ROUTE_OVERLAP", `Stops overlap: ${a.vendor} ends after ${b.vendor} starts — one artist cannot be in two salons at once`);
  }
  for (const l of legs) {
    if (!l || typeof l !== "object" ||
        (l.travelMins !== null && l.travelMins !== undefined &&
          (!Number.isFinite(Number(l.travelMins)) || Number(l.travelMins) < 0 ||
           !Number.isFinite(Number(l.bufferMins)) || Number(l.bufferMins) < 0 ||
           l.slackMins === null || l.slackMins === undefined || !Number.isFinite(Number(l.slackMins)) ||
           (l.provisional && l.definiteSlackMins !== null && l.definiteSlackMins !== undefined &&
            !Number.isFinite(Number(l.definiteSlackMins))))))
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

  let declaredBridalMinutes = null;
  const p = artistProfile && typeof artistProfile === "object" ? artistProfile : null;
  const mustDeclare = stage === "confirm" || stage === "invite";
  const hasBridal = allStops.some((b) => b.bridalCount > 0);
  if (!p) {
    const msg = "Artist capacity profile not declared — capacity not verified";
    if (mustDeclare) err("CAPACITY_UNDECLARED", msg);
    else warnings.push({ code: "CAPACITY_UNDECLARED", message: msg });
    if (hasBridal && mustDeclare)
      err("BRIDAL_CAPACITY_UNDECLARED", "Bridal booking but artist bridal minutes not declared — capacity not verified");
  } else {
    // Present-but-invalid values fail closed at every stage; they are not
    // quietly dropped to "undeclared".
    const fieldOk = {
      maxGuestsPerDay: (n) => Number.isInteger(n) && n <= 500,
      guestsPerHour: (n) => n <= 50,
      guestMinutes: (n) => n >= 5 && n <= 600,
      bridalMinutes: (n) => n >= 15 && n <= 1440,
      workingHoursPerDay: (n) => n <= 16,
      teamSize: (n) => Number.isInteger(n) && n <= 50,
    };
    for (const [k, okFn] of Object.entries(fieldOk)) {
      if (p[k] === undefined || p[k] === null || p[k] === "") continue;
      const n = Number(p[k]);
      if (!Number.isFinite(n) || n <= 0 || !okFn(n))
        err("CAPACITY_PROFILE_INVALID", `Artist capacity profile field ${k} is invalid — capacity cannot be verified`);
    }
    const maxGuests = num(p.maxGuestsPerDay), perHour = num(p.guestsPerHour),
      guestMinutes = num(p.guestMinutes), workingHours = num(p.workingHoursPerDay),
      bridalMinutes = declaredBridalMinutes = num(p.bridalMinutes), teamSize = num(p.teamSize) || 1;
    // Core declaration = the fields the artist form actually collects.
    // workingHoursPerDay is enforced when present but is not collected by
    // the form, so requiring it would block every real artist.
    const declared = [maxGuests, perHour, guestMinutes].filter((x) => x !== null).length;
    if (declared === 0) {
      const msg = "Artist capacity profile empty — capacity not verified";
      if (mustDeclare) err("CAPACITY_UNDECLARED", msg);
      else warnings.push({ code: "CAPACITY_UNDECLARED", message: msg });
    } else if (declared < 3) {
      const msg = "Artist capacity profile partially declared — undeclared limits not verified";
      if (mustDeclare) err("CAPACITY_PARTIALLY_DECLARED", msg);
      else warnings.push({ code: "CAPACITY_PARTIALLY_DECLARED", message: msg });
    }
    if (hasBridal && bridalMinutes === null) {
      const msg = "Bridal booking but artist bridal minutes not declared — capacity not verified";
      if (mustDeclare) err("BRIDAL_CAPACITY_UNDECLARED", msg);
      else warnings.push({ code: "BRIDAL_CAPACITY_UNDECLARED", message: msg });
    }
    // totalWorkMins must include bridal workload: a bride counted in
    // `count` at durationMins (e.g. 60) still needs the declared
    // bridalMinutes (e.g. 180), so allocated count*duration alone
    // undercounts the working-hours check. Per stop, required
    // person-minutes = bridalCount*bridalMinutes +
    // nonBridal*guestMinutes (duration fallback when undeclared, so
    // no double-counting); elapsed = that / teamSize, but one bride's
    // elapsed time is not shortened by team size. Never below the
    // allocated elapsed time actually scheduled.
    const reqGuest = guestMinutes !== null && guestMinutes >= 5 && guestMinutes <= 600 ? guestMinutes : null;
    const reqBridal = bridalMinutes !== null && bridalMinutes >= 15 && bridalMinutes <= 1440 ? bridalMinutes : null;
    totalWorkMins = allStops.reduce((s, b) => {
      if (!b.count || !Number.isFinite(b.durationMins)) return s + b.workMins;
      const requiredPerson = b.bridalCount * (reqBridal ?? b.durationMins) +
        (b.count - b.bridalCount) * (reqGuest ?? b.durationMins);
      const bridalElapsed = b.bridalCount > 0 ? (reqBridal ?? b.durationMins) : 0;
      return s + Math.max(b.workMins, Math.ceil(requiredPerson / teamSize), bridalElapsed);
    }, 0);
    if (maxGuests !== null && totalGuests > maxGuests)
      err("ARTIST_CAPACITY_EXCEEDED", `Artist capacity exceeded: ${totalGuests} guests this date (pool ${poolGuests} + other committed pools ${otherGuests}), artist declared max ${maxGuests} guests/day`);
    if (workingHours !== null && Math.max(spanMins, totalWorkMins + totalTravelMins) > workingHours * 60)
      err("ARTIST_WORKING_HOURS_EXCEEDED",
        `Route needs ${Math.max(spanMins, totalWorkMins + totalTravelMins)} min (span ${spanMins}, work+travel+buffer ${totalWorkMins + totalTravelMins}) exceeds artist working window ${workingHours}h/day`);
    for (const b of allStops) {
      const duration = b.durationMins;
      if (!Number.isFinite(duration)) continue;
      // Team works guests in parallel (same semantics as joinVendor's
      // guestMinutes*guestsPerHour <= 60*teamSize): a 3-person team at
      // 60 min/guest does 3 guests/hour, not 1.
      const pace = 60 * teamSize / duration;
      if (perHour !== null && pace > perHour)
        err("ARTIST_RATE_EXCEEDED", `Booking pace ${Math.round(pace * 10) / 10} guests/hour at ${b.vendor} exceeds artist declared ${perHour} guests/hour (team ${teamSize})`);
      // durationMins is per guest, so a stop allocates count*duration
      // elapsed minutes (count*duration*teamSize person-minutes).
      // Required workload is bridalCount*bridalMinutes +
      // nonBridal*guestMinutes — comparing duration alone to
      // bridalMinutes wrongly rejects a mixed stop whose total time
      // covers the bride, and wrongly passes one whose total does not.
      const allocated = b.count * duration * teamSize;
      const bridalReq = b.bridalCount * (bridalMinutes ?? duration);
      const guestReq = (b.count - b.bridalCount) * (guestMinutes ?? duration);
      if (b.bridalCount > 0 && bridalMinutes !== null &&
          (b.count * duration < bridalMinutes || allocated < bridalReq))
        // One bride's elapsed time is not shortened by team size.
        err("ARTIST_BRIDAL_TIME_TOO_SHORT", `Stop at ${b.vendor} allocates ${allocated} person-min but ${b.bridalCount} bridal look(s) need ${bridalReq} min (artist declared ${bridalMinutes} min/bridal)`);
      // Mixed stop: non-bridal guests still need their declared guest
      // time after the bridal workload; bridal must not mask it.
      if (b.count - b.bridalCount > 0 && guestMinutes !== null && allocated - bridalReq < guestReq)
        err("ARTIST_GUEST_TIME_TOO_SHORT", `Stop at ${b.vendor} leaves ${Math.max(0, allocated - bridalReq)} person-min for ${b.count - b.bridalCount} guest(s) needing ${guestReq} min (artist declared ${guestMinutes} min/guest, team ${teamSize})`);
    }
  }
  return { ok: errors.length === 0, errors, warnings,
    metrics: { totalGuests, poolGuests, otherGuests, salonCount, stopCount: stops.length, totalWorkMins, totalTravelMins, spanMins,
      bridalGuests: allStops.reduce((s, b) => s + b.bridalCount, 0),
      bridalWorkMins: allStops.reduce((s, b) => s + b.bridalCount * (declaredBridalMinutes ?? (Number.isFinite(b.durationMins) ? b.durationMins : 0)), 0) } };
}
