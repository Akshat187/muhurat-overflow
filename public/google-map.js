// Real Google Maps embeds. No API key is hardcoded or required: without a
// key we use Google's keyless embed (output=embed), which loads real Google
// map tiles. If the owner later sets GOOGLE_MAPS_API_KEY at deploy time
// (window.MUHURAT_GOOGLE_MAPS_API_KEY in config.js), the official Maps
// Embed API directions/place modes are used instead. Never paste a key
// into source control.
export const AREA_COORDS = {
  "banjara hills": [17.4156, 78.4347], "jubilee hills": [17.4239, 78.4738], "madhapur": [17.4483, 78.3915],
  "hitech city": [17.4435, 78.3772], "gachibowli": [17.4401, 78.3489], "kondapur": [17.4622, 78.3568],
  "kukatpally": [17.4948, 78.3996], "secunderabad": [17.4399, 78.4983], "begumpet": [17.4447, 78.4664],
  "ameerpet": [17.4375, 78.4483], "dilsukhnagar": [17.3688, 78.5247], "lb nagar": [17.3457, 78.5522],
  "sector 12": [17.4156, 78.4347], "hyderabad": [17.3850, 78.4867],
};
export function validCoord(lat, lng) {
  if (typeof lat === "boolean" || typeof lng === "boolean") return false;
  return lat !== null && lat !== undefined && lat !== "" && lng !== null && lng !== undefined && lng !== ""
    && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))
    && Number(lat) >= -90 && Number(lat) <= 90 && Number(lng) >= -180 && Number(lng) <= 180;
}
// Resolve a map point honestly: real salon coordinates first, known-area
// coordinates labelled as fallback, unknown location -> null (no fake pin).
export function resolveMapPoint({ lat, lng, area, coordArea, coordSource } = {}) {
  if (coordSource === "unknown-location") return null;
  if (validCoord(lat, lng)) return { lat: Number(lat), lng: Number(lng), source: coordSource || "salon-coordinates" };
  const c = AREA_COORDS[String(coordArea || area || "").trim().toLowerCase()];
  if (!c) return null;
  return { lat: c[0], lng: c[1], source: "area-coordinates-fallback" };
}
const cs = (p) => `${Number(p.lat).toFixed(6)},${Number(p.lng).toFixed(6)}`;
const okPoints = (points) => Array.isArray(points) && points.length > 0 && points.every((p) => p && validCoord(p.lat, p.lng));
export function googlePlaceEmbedUrl(point, apiKey = "") {
  if (!okPoints([point])) return null;
  if (apiKey) return `https://www.google.com/maps/embed/v1/place?${new URLSearchParams({ key: apiKey, q: cs(point) })}`;
  return `https://www.google.com/maps?${new URLSearchParams({ q: cs(point), output: "embed" })}`;
}
export function googleDirectionsEmbedUrl(points, apiKey = "") {
  if (!okPoints(points) || points.length < 2) return null;
  const origin = cs(points[0]), destination = cs(points[points.length - 1]);
  const waypoints = points.slice(1, -1).map(cs);
  if (apiKey) {
    const params = { key: apiKey, origin, destination, mode: "driving" };
    if (waypoints.length) params.waypoints = waypoints.join("|");
    return `https://www.google.com/maps/embed/v1/directions?${new URLSearchParams(params)}`;
  }
  // Keyless directions embed: intermediate stops ride in daddr as "to:" hops.
  const daddr = [...waypoints, destination].join(" to:");
  return `https://www.google.com/maps?${new URLSearchParams({ saddr: origin, daddr, output: "embed" })}`;
}
export function googleDirectionsLink(points) {
  if (!okPoints(points) || points.length < 2) return null;
  const params = { api: "1", origin: cs(points[0]), destination: cs(points[points.length - 1]), travelmode: "driving" };
  const waypoints = points.slice(1, -1).map(cs);
  if (waypoints.length) params.waypoints = waypoints.join("|");
  return `https://www.google.com/maps/dir/?${new URLSearchParams(params)}`;
}
export function googlePlaceLink(point) {
  if (!okPoints([point])) return null;
  return `https://www.google.com/maps/search/?${new URLSearchParams({ api: "1", query: cs(point) })}`;
}
