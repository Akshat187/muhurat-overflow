#!/usr/bin/env node
// Claim a pre-fix browser-snapshot admin into shared production.
// Secrets come from env only and are never printed.
const { API_BASE, DEMO_SESSION, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_BOOTSTRAP_SECRET } = process.env;
if (!API_BASE || !DEMO_SESSION || !ADMIN_EMAIL || !ADMIN_PASSWORD || !ADMIN_BOOTSTRAP_SECRET) {
  console.error("Set API_BASE, DEMO_SESSION, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_BOOTSTRAP_SECRET in env.");
  process.exit(2);
}
const res = await fetch(`${API_BASE.replace(/\/$/, "")}/api/admin/claim-production`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-demo-session": DEMO_SESSION },
  body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD, bootstrapSecret: ADMIN_BOOTSTRAP_SECRET }),
});
const data = await res.json().catch(() => ({}));
if (!res.ok) {
  console.error(`Claim failed (${res.status}): ${data.error || "unknown"} ${data.message || ""}`.trim());
  process.exit(1);
}
console.log(`Claimed production admin: ${data.user?.email} (${data.user?.role}). Log in normally with email + password.`);
