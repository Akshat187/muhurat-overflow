// Deploy-time configuration. Local development keeps this empty so the
// browser calls the same origin. The deploy package replaces this value with
// the API Gateway URL before the Amplify upload.
window.MUHURAT_API_BASE = "";
// Optional: owner may set a Google Maps Embed API key at deploy time.
// Empty = keyless Google Maps embed (real map tiles, no key needed).
window.MUHURAT_GOOGLE_MAPS_API_KEY = "";
// Analytics has no deploy-time browser switch: public/analytics.js derives
// enablement and endpoint from the server public config (FEATURE_ANALYTICS
// exact "1" in an explicit valid environment) and fails closed otherwise.
