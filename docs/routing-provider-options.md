# Travel/routing: prototype now, provider later
Current travelMatch is a labelled prototype estimate: Hyderabad area
coordinates + haversine distance + assumed speed/buffer. It is NOT live
traffic, NOT road distance, and must stay labelled estimate in UI/docs.

## Provider options when pilot needs real routes
- Google Maps Routes/Distance Matrix: best Hyderabad traffic data, needs
  Google Cloud billing + API key restrictions; pay per element/request,
  verify current India pricing and free tier before enabling.
- Mapbox Directions/Matrix: good API, verify India road/traffic quality and
  per-request pricing.
- OSRM self-hosted / OpenRouteService: cheaper/open data, no live traffic,
  hosting/ops cost if self-hosted.
- Manual salon-to-salon minutes entered by admin: zero API cost, good enough
  for 5-10 salon pilot, stale risk.

## Recommendation
Pilot: manual minutes + haversine estimate. Add Google Routes only after
real pools show travel errors, with server-side key, cache by area pair,
daily quota cap, and fallback to estimate labelled as such.
