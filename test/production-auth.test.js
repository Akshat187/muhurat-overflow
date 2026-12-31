import test from "node:test";
import { DEMO_DATE } from "../src/api.js";
import assert from "node:assert/strict";
import { createApi } from "../src/api.js";
import { authenticate, hashPassword, verifyPassword } from "../src/auth.js";
import { restoreStore, serializeStore } from "../src/persistence.js";

const adminBody = { role: "admin", name: "Pilot Admin", email: "admin@pilot.in", phone: "9800000009", password: "admin-password-1", area: "Hyderabad" };
const salonBody = (n) => ({ role: "salon", name: `Salon ${n} Owner`, email: `salon${n}@pilot.in`, phone: `981000000${n}`, password: "salon-password-1", area: "Banjara Hills", shopName: `Hyderabad Salon ${n}`, dayRate: 6000, proofLink: "https://www.instagram.com/example" });
const artistBody = (n, fee = 4500) => ({ role: "artist", name: `Artist ${n}`, email: `artist${n}@pilot.in`, phone: `982000000${n}`, password: "artist-password-1", area: "Banjara Hills", shopName: `Artist ${n}`, dayRate: fee, proofLink: "https://www.instagram.com/example", artistProfile: { maxGuestsPerDay: 6, guestsPerHour: 1, guestMinutes: 60, bridalMinutes: 180, teamSize: 1 } });
const auth = (account) => ({ authorization: `Bearer ${account.token}` });
function register(api, body) {
  const r = api.handle("POST", "/api/auth/register", body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
function approve(api, admin, owner) {
  const vendorId = owner.user.vendorId;
  assert.equal(api.handle("POST", `/api/vendors/${vendorId}/terms/accept`, { accept: true }, auth(owner)).status, 200);
  for (const [action, body] of [["request_identity", {}], ["verify_identity", { method: "video call", identityEvidenceRef: "id-check-test" }], ["verify_proof", { proofEvidenceRef: "https://www.instagram.com/example" }]])
    assert.equal(api.handle("POST", `/api/admin/vendors/${vendorId}/verification`, { action, ...body }, auth(admin)).status, 200);
  const r = api.handle("POST", `/api/vendors/${vendorId}/approve`, {}, auth(admin));
  assert.equal(r.status, 200, JSON.stringify(r.body));
}

test("scrypt password hash verifies and never stores plain password", () => {
  const record = hashPassword("correct horse battery");
  assert.equal(record.algorithm, "scrypt");
  assert.ok(verifyPassword("correct horse battery", record));
  assert.ok(!verifyPassword("wrong password", record));
  assert.ok(!JSON.stringify(record).includes("correct horse"));
});

test("register login logout, token expiry, duplicate and weak password", () => {
  const api = createApi();
  assert.equal(api.handle("POST", "/api/auth/register", { ...adminBody, password: "short" }).status, 422);
  const admin = register(api, adminBody);
  assert.equal(admin.user.role, "admin");
  assert.equal(api.handle("POST", "/api/auth/register", adminBody).body.error, "EMAIL_EXISTS");
  assert.equal(api.handle("POST", "/api/auth/login", { email: adminBody.email, password: "wrong-password" }).status, 401);
  const login = api.handle("POST", "/api/auth/login", { email: adminBody.email, password: adminBody.password });
  assert.equal(login.status, 200);
  assert.equal(api.handle("GET", "/api/auth/me", {}, auth(login.body)).body.user.email, adminBody.email);
  assert.equal(api.handle("POST", "/api/auth/logout", {}, auth(login.body)).status, 200);
  assert.equal(api.handle("GET", "/api/auth/me", {}, auth(login.body)).status, 401);

  const fresh = api.handle("POST", "/api/auth/login", { email: adminBody.email, password: adminBody.password }).body;
  const store = api.store;
  for (const session of store.sessions.values()) session.expiresAt = new Date(Date.now() - 1000).toISOString();
  assert.equal(authenticate(store, auth(fresh)), null);
  assert.ok(!api.snapshot().includes(fresh.token), "plain session token must not persist");
  assert.ok(!api.snapshot().includes(adminBody.password), "plain password must not persist");
});

test("admin bootstrap closes; only admin approves vendors and reads audit", () => {
  const api = createApi();
  const admin = register(api, adminBody);
  const salon = register(api, salonBody(1));
  assert.equal(salon.user.vendorStatus, "pending");
  assert.equal(api.handle("POST", "/api/auth/register", { ...adminBody, email: "second@pilot.in", phone: "9800000008" }).body.error, "ADMIN_BOOTSTRAP_CLOSED");
  assert.equal(api.handle("POST", `/api/vendors/${salon.user.vendorId}/approve`, {}).status, 401);
  assert.equal(api.handle("POST", `/api/vendors/${salon.user.vendorId}/approve`, { identityMethod: "video call", identityEvidenceRef: "id-check-test", proofEvidenceRef: "https://www.instagram.com/example" }, auth(salon)).status, 403);
  approve(api, admin, salon);
  assert.equal(api.handle("GET", "/api/admin/audit", {}, auth(salon)).status, 403);
  const audit = api.handle("GET", "/api/admin/audit", {}, auth(admin));
  assert.equal(audit.status, 200);
  assert.ok(audit.body.audit.some((x) => x.action === "vendor_approved"));
  assert.ok(audit.body.audit.some((x) => x.action === "account_registered"));
});

test("cross-owner salon and artist actions are forbidden", () => {
  const api = createApi();
  const admin = register(api, adminBody);
  const salon1 = register(api, salonBody(1));
  const salon2 = register(api, salonBody(2));
  const artist1 = register(api, artistBody(1));
  const artist2 = register(api, artistBody(2));
  for (const a of [salon1, salon2, artist1, artist2]) approve(api, admin, a);

  const booking = { vendorId: salon1.user.vendorId, date: DEMO_DATE, area: "Banjara Hills", category: "party-makeup", slot: "10:00", count: 2, pricePer: 5000, customerConsent: true };
  assert.equal(api.handle("POST", "/api/bookings", booking).status, 401);
  assert.equal(api.handle("POST", "/api/bookings", booking, auth(salon2)).status, 403);
  assert.equal(api.handle("POST", "/api/bookings", booking, auth(artist1)).status, 403);
  assert.equal(api.handle("POST", "/api/bookings", booking, auth(salon1)).status, 201);

  const availability = { artistId: artist1.user.id, date: DEMO_DATE, slots: ["10:00", "13:00", "16:00"] };
  assert.equal(api.handle("POST", "/api/availability", availability).status, 401);
  assert.equal(api.handle("POST", "/api/availability", availability, auth(artist2)).status, 403);
  assert.equal(api.handle("POST", "/api/availability", availability, auth(salon1)).status, 403);
  assert.equal(api.handle("POST", "/api/availability", availability, auth(artist1)).status, 200);
});

test("real Hyderabad pool assigns approved available artist, backup, fee approval, confirm", () => {
  const api = createApi();
  const admin = register(api, adminBody);
  const salons = [register(api, salonBody(1)), register(api, salonBody(2)), register(api, salonBody(3))];
  const artist1 = register(api, artistBody(1, 4500));
  const artist2 = register(api, artistBody(2, 4800));
  for (const a of [...salons, artist1, artist2]) approve(api, admin, a);
  for (const artist of [artist1, artist2]) {
    assert.equal(api.handle("POST", "/api/availability", { artistId: artist.user.id, date: DEMO_DATE, slots: ["10:00", "13:00", "16:00"] }, auth(artist)).status, 200);
  }
  const slots = ["10:00", "13:00", "16:00"];
  let result;
  salons.forEach((salon, i) => {
    result = api.handle("POST", "/api/bookings", {
      vendorId: salon.user.vendorId, date: DEMO_DATE, area: "Banjara Hills",
      category: "party-makeup", slot: slots[i], count: 2, pricePer: 5000, customerConsent: true,
    }, auth(salon));
    assert.equal(result.status, 201, JSON.stringify(result.body));
  });
  const pool = result.body.pool;
  assert.equal(pool.counter, 6);
  assert.equal(pool.assignment.artist.id, artist1.user.id);
  assert.deepEqual(pool.assignment.split.map((x) => x.feeShare), [1500, 1500, 1500]);

  assert.equal(api.handle("POST", "/api/reject", { poolId: pool.id, artistId: artist1.user.id }, auth(artist2)).status, 403);
  const rejected = api.handle("POST", "/api/reject", { poolId: pool.id, artistId: artist1.user.id }, auth(artist1));
  assert.equal(rejected.body.assignment.artist.id, null); // backup artist id not exposed to rejecting artist
  assert.equal(rejected.body.assignment.feeApprovalRequired, true);
  for (const salon of salons) {
    assert.equal(api.handle("POST", "/api/approve-fee", { poolId: pool.id, vendorId: salon.user.vendorId }, auth(salon)).status, 200);
  }
  // Step 8 (stricter): a real pool also needs admin approval of the backup
  // fee — salon approvals alone no longer confirm it.
  assert.equal(api.handle("POST", "/api/approve-fee", { poolId: pool.id }, auth(admin)).status, 200);
  const accepted = api.handle("POST", "/api/accept", { poolId: pool.id, artistId: artist2.user.id }, auth(artist2));
  assert.equal(accepted.body.status, "confirmed");
  assert.equal(accepted.body.assignment.phase, "CONFIRMED");
});

test("artist availability conflict and confirmed route cannot be removed", () => {
  const api = createApi();
  const admin = register(api, adminBody);
  const artist = register(api, artistBody(1));
  approve(api, admin, artist);
  assert.equal(api.handle("POST", "/api/availability", { artistId: artist.user.id, date: "2026-02-30", slots: ["10:00"] }, auth(artist)).status, 422);
  assert.equal(api.handle("POST", "/api/availability", { artistId: artist.user.id, date: DEMO_DATE, slots: ["10:00"] }, auth(artist)).status, 200);
  // Simulate a confirmed route in the store, then try to remove its slot.
  api.store.pools.set("confirmed", {
    id: "confirmed", date: DEMO_DATE, area: "Banjara Hills", category: "party-makeup",
    bookings: [], commitments: [], ledger: [], status: "confirmed", triggerCount: 1,
    assignment: { artist: { id: artist.user.id }, route: [{ slot: "10:00" }] },
  });
  const blocked = api.handle("POST", "/api/availability", { artistId: artist.user.id, date: DEMO_DATE, slots: ["13:00"] }, auth(artist));
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.error, "ARTIST_DOUBLE_BOOKED");
});

test("pool cancel and recovery are authorized and audited", () => {
  const api = createApi();
  const admin = register(api, adminBody);
  const salon = register(api, salonBody(1));
  const outsider = register(api, salonBody(2));
  approve(api, admin, salon);
  const booked = api.handle("POST", "/api/bookings", {
    vendorId: salon.user.vendorId, date: DEMO_DATE, area: "Banjara Hills",
    category: "party-makeup", slot: "10:00", count: 2, pricePer: 5000, customerConsent: true,
  }, auth(salon)).body;
  assert.equal(api.handle("POST", "/api/pools/cancel", { poolId: booked.pool.id }, auth(outsider)).status, 403);
  const cancelled = api.handle("POST", "/api/pools/cancel", { poolId: booked.pool.id }, auth(salon));
  assert.equal(cancelled.body.pool.status, "cancelled");
  const recovered = api.handle("POST", "/api/pools/recover", { poolId: booked.pool.id, _today: "2026-12-18" }, auth(salon));
  assert.equal(recovered.body.pool.status, "open");
  const audit = api.handle("GET", "/api/admin/audit", {}, auth(admin)).body.audit;
  assert.ok(audit.some((x) => x.action === "pool_cancelled"));
  assert.ok(audit.some((x) => x.action === "pool_recovered"));
});

test("snapshot persistence keeps accounts and old demo snapshots restore", () => {
  const api = createApi();
  const admin = register(api, adminBody);
  const restored = createApi({ snapshot: api.snapshot() });
  assert.equal(restored.handle("GET", "/api/auth/me", {}, auth(admin)).body.user.email, adminBody.email);
  const old = restoreStore(JSON.stringify({ pools: [], vendors: [], trace: [], vendorSeq: 0 }));
  assert.equal(old.users.size, 0);
  assert.equal(old.sessions.size, 0);
  assert.deepEqual(old.audit, []);
  assert.ok(serializeStore(old).includes('"version":3'));
});

test("judge demo seed still works and is labelled", () => {
  const api = createApi();
  const state = api.state();
  assert.equal(state.pools[0].counter, 4);
  assert.equal(state.pilot.demoSeedLabelled, true);
  assert.ok(state.vendors.filter((v) => v.demo).length >= 3);
  const result = api.handle("POST", "/api/bookings", {
    vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12",
    category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000,
  });
  assert.equal(result.status, 201);
  assert.equal(result.body.pool.counter, 6);
  assert.equal(result.body.pool.assignment.artist.id, "priya");
});

test("demo fallback fail-safe: real account actions never run on demo data", async () => {
  const { readFileSync } = await import("node:fs");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /needsLiveBackend = \(p\) => p\.startsWith\("\/api\/auth\/"\) \|\| p\.startsWith\("\/api\/admin\/"\) \|\| Boolean\(authToken \|\| currentUser\)/);
  assert.match(app, /demoApi && !needsLiveBackend\(p\)/); // auth retries live, never demo data
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /Illustration \(example data, not live bookings\)/);
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.match(readme, /caf3cf88/);
  assert.doesNotMatch(readme, /291\/291/); // no stale hard-coded test count
  assert.match(readme, /9g03ws5rdo/);
  assert.match(readme, /STORAGE_MODE=entity/);
});

test("proofLink server validation: https only, javascript: rejected", () => {
  const api = createApi();
  for (const proofLink of ["javascript:alert(1)", "http://example.com", "https://nodot", "not a url"]) {
    const r = api.handle("POST", "/api/auth/register", { ...salonBody(9), proofLink });
    assert.equal(r.status, 422, proofLink);
    assert.match(JSON.stringify(r.body), /BAD_PROOF|Google Maps or Instagram/);
  }
  const join = api.handle("POST", "/api/vendors", { shopName: "Bad Link Salon", ownerName: "Owner", area: "Hyderabad", phone: "9830000001", type: "salon", dayRate: 6000, proofLink: "javascript:alert(1)" });
  assert.equal(join.status, 422);
});
