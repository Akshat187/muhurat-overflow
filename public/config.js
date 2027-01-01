// Deploy-time configuration. Local development keeps this empty so the
// browser calls the same origin. The deploy package replaces this value with
// the API Gateway URL before the Amplify upload.
window.MUHURAT_API_BASE = "";
// Optional: owner may set a Google Maps Embed API key at deploy time.
// Empty = keyless Google Maps embed (real map tiles, no key needed).
window.MUHURAT_GOOGLE_MAPS_API_KEY = "";
// Analytics browser flag: fail closed. Deploy may set exactly true only
// when server FEATURE_ANALYTICS=1 in an explicit environment, a same-origin
// endpoint and consent UI are ready. Absent/false/"1"/1 never send.
window.MUHURAT_ANALYTICS_ENABLED = false;
window.MUHURAT_ANALYTICS_ENDPOINT = "";
