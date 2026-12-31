import test from "node:test";
import assert from "node:assert/strict";
import { ENTITY_SCHEMAS, classifyRecord, assignDataClass, canPromoteToReal, canTransition, isPublicRealRecord, planMigration, assertMigrationApproved, validateRecord, rupeesToPaise, assertPaise, createTrustVerifier, signEvidence } from "../src/schema.js";
import { demoEnabled } from "../src/config.js";
import { CATEGORY_REGISTRY, publicCategories } from "../src/categories.js";
import { createApi } from "../src/api.js";

test("schema covers all required entities, paise + idempotency", () => {
  for (const e of ["users","artists","verification","services","prices","availability","cities","waitlist","enquiry","pools","bookings","quotes","founding","commission","payments","refunds","cancellations","payouts","invoices","notifications","consent","outreach","audit","support"])
    assert.ok(ENTITY_SCHEMAS[e], e);
  assert.equal(rupeesToPaise(4500), 450000);
  assert.throws(() => assertPaise(10.5));
  const booking={id:"b1",dataClass:"REAL_UNVERIFIED",schemaVersion:1,createdAt:"2027-01-01T00:00:00Z",updatedAt:"2027-01-01T00:00:00Z",version:1,poolId:"p1",enquiryId:"e1",quoteId:"q1",customerId:"c1",salonId:"s1",artistId:"a1",slot:"10:00",guestCount:2,status:"held",idempotencyKey:"booking-123",serviceSubtotalPaise:100,travelPaise:0,addOnsPaise:0,taxPaise:0,totalPaise:100};
  assert.equal(validateRecord("bookings",booking).ok,true);
  // Negative: missing required, wrong types, unknown field, bad status/date.
  assert.equal(validateRecord("bookings",{dataClass:"REAL_UNVERIFIED",schemaVersion:1}).ok,false);
  assert.equal(validateRecord("bookings",{...booking,totalPaise:1.5}).ok,false);
  assert.equal(validateRecord("bookings",{...booking,guestCount:"2"}).ok,false);
  assert.equal(validateRecord("bookings",{...booking,extra:1}).ok,false);
  assert.equal(validateRecord("bookings",{...booking,status:"bogus"}).ok,false);
  assert.equal(validateRecord("bookings",{...booking,createdAt:"not-a-date"}).ok,false);
  assert.equal(validateRecord("bookings",{...booking,id:123}).ok,false);
  assert.equal(validateRecord("artists",{id:"a1",dataClass:"REAL_UNVERIFIED",schemaVersion:1,createdAt:booking.createdAt,updatedAt:booking.updatedAt,version:1,userId:"u1",cityId:"hyd",areaIds:" Banjara",status:"applied",verificationId:null,travelRadiusKm:10}).ok,false);
});
test("classification fail-closed, demo/test/unknown never promote", () => {
  assert.equal(classifyRecord({id:"priya",name:"Priya (demo artist)"}),"DEMO");
  assert.equal(classifyRecord({name:"TEST DELETE Vault"}),"TEST");
  assert.equal(classifyRecord({}),"UNKNOWN");
  assert.equal(classifyRecord({status:"pending",ownerUserId:"u1"}),"REAL_UNVERIFIED");
  assert.equal(canPromoteToReal({demo:true}),false);
  assert.equal(canPromoteToReal({}),false);
  assert.equal(isPublicRealRecord({dataClass:"DEMO",status:"approved"}),false);
  // Supplied dataClass is never trusted (forged REAL_VERIFIED).
  assert.equal(isPublicRealRecord({dataClass:"REAL_VERIFIED",status:"approved"}),false);
  assert.equal(classifyRecord({dataClass:"REAL_VERIFIED",status:"approved",ownerUserId:"u1",verified:true,consentAt:"2026-01-01"}),"REAL_UNVERIFIED");
  assert.equal(classifyRecord({dataClass:"REAL_VERIFIED",demo:true,status:"approved"}),"DEMO");
  assert.equal(classifyRecord({dataClass:"REAL_VERIFIED"}),"UNKNOWN");
});
test("REAL_VERIFIED only from independently authenticated evidence", () => {
  const rec = {id:"artist-1",status:"approved",ownerUserId:"u1"};
  const evidence = {status:"approved",artistId:"artist-1",reviewerId:"admin-1",proofRefs:["proof/1"],consentAt:"2026-12-01T00:00:00Z",decidedAt:"2026-12-02T00:00:00Z"};
  const db = new Map([["artist-1", evidence]]);
  const verifier = createTrustVerifier({source:"admin",actorRole:"admin",lookup:(id)=>db.get(id)||null,now:"2027-01-01T00:00:00Z"});
  const trust = {verifier};
  assert.equal(classifyRecord(rec,trust),"REAL_VERIFIED");
  assert.equal(assignDataClass(rec,trust),"REAL_VERIFIED");
  assert.equal(isPublicRealRecord(rec,trust),true);
  assert.equal(canPromoteToReal(rec,trust),true);
  // Caller-supplied evidence/source/role alone is insufficient (forgery).
  assert.equal(classifyRecord(rec,{source:"admin",actorRole:"admin",evidence}),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,{verifier:{source:"admin",actorRole:"admin",resolve:()=>evidence}}),"REAL_UNVERIFIED");
  assert.equal(classifyRecord({...rec,evidence}),"REAL_UNVERIFIED");
  assert.throws(() => assignDataClass(rec,{source:"admin",actorRole:"admin",evidence}));
  assert.throws(() => createTrustVerifier({source:"client",actorRole:"admin",lookup:()=>evidence}));
  assert.throws(() => createTrustVerifier({source:"admin",actorRole:"admin"}));
  // DB lookup miss / mismatched / stale / future / expired evidence.
  const mk=(ev)=>({verifier:createTrustVerifier({source:"admin",actorRole:"admin",lookup:()=>ev,now:"2027-01-01T00:00:00Z"})});
  assert.equal(classifyRecord(rec,mk(null)),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,mk({...evidence,proofRefs:[]})),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,mk({...evidence,artistId:"other"})),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,mk({...evidence,decidedAt:"2025-01-01T00:00:00Z"})),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,mk({...evidence,decidedAt:"2028-01-01T00:00:00Z"})),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,mk({...evidence,expiresAt:"2026-12-31T00:00:00Z"})),"REAL_UNVERIFIED");
  assert.equal(classifyRecord({...rec,status:"pending"},trust),"REAL_UNVERIFIED");
  // Server-signed evidence: valid signature passes, tampered fails.
  const secret="server-only-secret-123456";
  const sigVerifier=createTrustVerifier({source:"server_verification",actorRole:"system",secret,now:"2027-01-01T00:00:00Z"});
  assert.equal(classifyRecord(rec,{verifier:sigVerifier,presented:{evidence,signature:signEvidence(evidence,secret)}}),"REAL_VERIFIED");
  assert.equal(classifyRecord(rec,{verifier:sigVerifier,presented:{evidence:{...evidence,reviewerId:"attacker"},signature:signEvidence(evidence,secret)}}),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,{verifier:sigVerifier,presented:{evidence,signature:"00".repeat(32)}}),"REAL_UNVERIFIED");
  assert.equal(canPromoteToReal({demo:true,...rec},trust),false);
  assert.equal(canPromoteToReal({},trust),false);
});
test("canTransition explicit graph only", () => {
  assert.equal(canTransition("pools","collecting","invited"),true);
  assert.equal(canTransition("pools","collecting","confirmed"),false);
  assert.equal(canTransition("pools","completed","collecting"),false);
  assert.equal(canTransition("bookings","confirmed","completed"),true);
  assert.equal(canTransition("bookings","cancelled","confirmed"),false);
  assert.equal(canTransition("payments","succeeded","pending"),false);
  assert.equal(canTransition("artists","applied","approved_for_listing"),false);
  assert.equal(canTransition("unknown","a","b"),false);
  assert.equal(canTransition("pools","collecting","collecting"),false);
});
test("migration dry-run writes nothing, approval gate", () => {
  const plan = planMigration({artists:[{demo:true},{status:"pending",ownerUserId:"u"},{}]});
  assert.equal(plan.dryRun,true); assert.equal(plan.writes,0);
  assert.equal(plan.counts.DEMO,1); assert.equal(plan.blockedFromReal,2);
  assert.throws(() => assertMigrationApproved({}));
  assert.equal(assertMigrationApproved({approvedByAkshat:true,backupVerified:true,stagingRehearsed:true}),true);
});
test("demo hard OFF production, flag needed staging", () => {
  assert.equal(demoEnabled({}),false); // unset env fail-closed
  assert.equal(demoEnabled({FEATURE_DEMO:"1"}),false);
  assert.equal(demoEnabled({NODE_ENV:"test"}),true);
  assert.equal(demoEnabled({MUHURAT_ENV:"development",FEATURE_DEMO:"1"}),true);
  assert.equal(demoEnabled({MUHURAT_ENV:"development"}),false);
  assert.equal(demoEnabled({MUHURAT_ENV:"production",FEATURE_DEMO:"1"}),false);
  assert.equal(demoEnabled({MUHURAT_ENV:"staging"}),false);
  assert.equal(demoEnabled({MUHURAT_ENV:"staging",FEATURE_DEMO:"1"}),true);
  assert.equal(demoEnabled({MUHURAT_ENV:"bogus",FEATURE_DEMO:"1"}),false);
});
test("no fixed 4500 category fee in real paths", () => {
  assert.equal(CATEGORY_REGISTRY["party-makeup"].guaranteeFee,null);
  assert.ok(!("guaranteeFee" in publicCategories().find(c=>c.id==="party-makeup")));
  assert.equal(CATEGORY_REGISTRY.mehndi.live,false);
});
test("seed/reset 403 in production and unset env, no demo seed", async () => {
  for (const env of [{MUHURAT_ENV:"production",FEATURE_DEMO:"1",NODE_ENV:"production"},{FEATURE_DEMO:"1",NODE_ENV:"production"},{MUHURAT_ENV:"bogus",FEATURE_DEMO:"1",NODE_ENV:"production"}]) {
    const api = createApi({ env });
    for (const path of ["/api/seed","/api/reset"]) {
      const r = await api.handle("POST",path,{},{});
      assert.equal(r.status,403,path);
      assert.match(JSON.stringify(r.body),/DEMO_DISABLED/);
    }
    const state = await api.handle("GET","/api/state",{},{});
    assert.ok(!JSON.stringify(state.body).includes("Priya (demo artist)"));
  }
});

test("API boundary: public artist listing only with server evidence", async () => {
  const mkArtist = (id, extra = {}) => ({ id, shopName: `Artist ${id}`, ownerName: "Owner", area: "Madhapur",
    type: "artist", workType: "party-makeup", dayRate: 6000, proofLink: "https://instagram.com/x",
    status: "approved", demo: false, ownerUserId: `u-${id}`, phone: "9811111111",
    appliedAt: "2026-11-30T00:00:00Z", listingConsent: true, listingConsentAt: "2026-12-01T00:00:00Z", listingConsentVersion: "listing-consent-v1", verification: { state: "approved_for_listing", identityVerifiedAt: "2026-12-01T00:00:00Z", identityMethod: "video call", identityEvidenceRef: "identity-check-1", proofVerifiedAt: "2026-12-01T00:00:00Z", proofEvidenceRef: "https://instagram.com/x", termsAcceptedAt: "2026-12-01T00:00:00Z", termsVersion: "vendor-terms-v1", decidedBy: "admin-1", decidedAt: "2026-12-01T00:00:00Z", history: [{action:"verify_identity",actorRole:"admin",evidenceRef:"identity-check-1"},{action:"verify_proof",actorRole:"admin",evidenceRef:"https://instagram.com/x"},{action:"approve_listing",actorRole:"admin"}] }, ...extra });
  const api = createApi({ env: { MUHURAT_ENV: "production", NODE_ENV: "production" }, now: "2027-01-01T00:00:00Z" });
  const now = "2026-12-20T00:00:00Z";
  // Forged: caller/vendor fields only, no server evidence/audit.
  api.store.vendors.set("forged", mkArtist("forged", { dataClass: "REAL_VERIFIED", verified: true,
    reviewedBy: "admin-1", verifiedAt: now, evidence: { status: "approved", artistId: "forged", reviewerId: "admin-1", proofRefs: ["x"], consentAt: now, decidedAt: now } }));
  // Missing evidence entirely.
  api.store.vendors.set("missing", mkArtist("missing"));
  // Expired server evidence.
  api.store.vendors.set("expired", mkArtist("expired"));
  api.store.verificationEvidence.expired = { status: "approved", vendorId: "expired", artistId: "expired",
    reviewerId: "admin-1", proofRefs: ["https://instagram.com/x"], consentAt: "2026-12-01T00:00:00Z",
    decidedAt: "2026-12-20T00:00:00Z", expiresAt: "2026-12-31T00:00:00Z" };
  // Mismatched subject in server evidence.
  api.store.vendors.set("mismatch", mkArtist("mismatch"));
  api.store.verificationEvidence.mismatch = { status: "approved", vendorId: "other", artistId: "other",
    reviewerId: "admin-1", proofRefs: ["https://instagram.com/x"], consentAt: "2026-12-01T00:00:00Z", decidedAt: now };
  // Approved + server evidence but NO explicit listing consent: hidden.
  api.store.vendors.set("noconsent", mkArtist("noconsent", { listingConsent: false, listingConsentAt: null, listingConsentVersion: null }));
  api.store.verificationEvidence.noconsent = { status: "approved", vendorId: "noconsent", artistId: "noconsent",
    reviewerId: "admin-1", proofRefs: ["https://instagram.com/x"], consentAt: "2026-11-30T00:00:00Z", decidedAt: now };
  // Approved + audit approval but consent only implied by appliedAt: hidden.
  api.store.vendors.set("appliedonly", mkArtist("appliedonly", { listingConsent: undefined, listingConsentAt: undefined, listingConsentVersion: undefined }));
  api.store.audit.push({ seq: 2, at: now, actorId: "admin-1", actorRole: "admin", action: "vendor_approved", target: "appliedonly", details: {} });
  // Genuine server evidence.
  api.store.vendors.set("genuine", mkArtist("genuine"));
  api.store.verificationEvidence.genuine = { status: "approved", vendorId: "genuine", artistId: "genuine",
    reviewerId: "admin-1", proofRefs: ["https://instagram.com/x"], consentAt: "2026-12-01T00:00:00Z", decidedAt: now };
  // Legacy: server audit approval only.
  api.store.vendors.set("legacy", mkArtist("legacy"));
  api.store.audit.push({ seq: 1, at: now, actorId: "admin-1", actorRole: "admin", action: "vendor_approved", target: "legacy", details: {} });

  const state = await api.handle("GET", "/api/state", {}, {});
  const artistIds = state.body.artists.map((a) => a.vendorId);
  assert.deepEqual(artistIds.sort(), ["genuine", "legacy"]);
  assert.ok(state.body.artists.every((a) => a.dataClass === "REAL_VERIFIED"));
  const vendorIds = state.body.vendors.map((v) => v.id);
  for (const hidden of ["forged", "missing", "expired", "mismatch", "noconsent", "appliedonly"]) assert.ok(!vendorIds.includes(hidden), hidden);
  const found = await api.handle("POST", "/api/vendors/find", { budget: 10000, area: "Madhapur" }, {});
  assert.deepEqual(found.body.vendors.map((v) => v.id).sort(), ["genuine", "legacy"]);
});

test("API boundary: admin approval writes server evidence, then public", async () => {
  const api = createApi({ env: { MUHURAT_ENV: "staging", NODE_ENV: "production", ADMIN_BOOTSTRAP_SECRET: "test-bootstrap" } });
  const reg = async (role, email, phone, listingConsent) => (await api.handle("POST", "/api/auth/register",
    { role, name: role, email, phone, area: "Madhapur", password: "password1234", dayRate: 6000, shopName: "Trust Artist", proofLink: "https://instagram.com/trust", listingConsent, bootstrapSecret: "test-bootstrap" }, {})).body;
  const admin = await reg("admin", "trust-admin@test.in", "9811111142");
  const artist = await reg("artist", "trust-artist@test.in", "9811111143", true);
  const vendorId = artist.user.vendorId;
  assert.ok(vendorId, "artist registration creates pending vendor");
  let state = await api.handle("GET", "/api/state", {}, {});
  assert.ok(!state.body.artists.some((a) => a.vendorId === vendorId), "pending hidden");
  assert.equal((await api.handle("POST", `/api/vendors/${vendorId}/terms/accept`, { accept: true }, { authorization: `Bearer ${artist.token}` })).status, 200);
  for (const [action, body] of [["request_identity", {}], ["verify_identity", { method: "video call", identityEvidenceRef: "identity-check-1" }], ["verify_proof", { proofEvidenceRef: "https://instagram.com/trust" }]])
    assert.equal((await api.handle("POST", `/api/admin/vendors/${vendorId}/verification`, { action, ...body }, { authorization: `Bearer ${admin.token}` })).status, 200);
  const approved = await api.handle("POST", `/api/vendors/${vendorId}/approve`, {}, { authorization: `Bearer ${admin.token}` });
  assert.equal(approved.status, 200);
  assert.equal(api.store.verificationEvidence[vendorId].reviewerId, admin.user?.id || api.store.verificationEvidence[vendorId].reviewerId);
  state = await api.handle("GET", "/api/state", {}, {});
  const listed = state.body.artists.find((a) => a.vendorId === vendorId);
  assert.ok(listed, "approved with server evidence is public");
  assert.equal(listed.dataClass, "REAL_VERIFIED");
  const raw = api.store.vendors.get(vendorId);
  assert.equal(raw.listingConsent, true);
  assert.ok(raw.appliedAt && raw.listingConsentAt && raw.listingConsentVersion === "listing-consent-v1");
  assert.equal(api.store.verificationEvidence[vendorId].consentAt, raw.listingConsentAt);
  // Approved but no explicit consent: evidence consentAt null, hidden in
  // artists, vendors/state and find.
  const noConsent = await reg("artist", "noconsent-artist@test.in", "9811111144", false);
  const ncId = noConsent.user.vendorId;
  assert.equal(api.store.vendors.get(ncId).listingConsent, false);
  assert.equal(api.store.vendors.get(ncId).listingConsentAt, null);
  assert.ok(api.store.vendors.get(ncId).appliedAt);
  assert.equal((await api.handle("POST", `/api/vendors/${ncId}/approve`, {}, { authorization: `Bearer ${admin.token}` })).status, 200);
  assert.equal(api.store.verificationEvidence[ncId], undefined);
  state = await api.handle("GET", "/api/state", {}, {});
  assert.ok(!state.body.artists.some((a) => a.vendorId === ncId), "approved no-consent artist hidden");
  assert.ok(!state.body.vendors.some((v) => v.id === ncId), "approved no-consent vendor hidden in state");
  const found = await api.handle("POST", "/api/vendors/find", { budget: 10000, area: "Madhapur" }, {});
  assert.ok(!found.body.vendors.some((v) => v.id === ncId), "approved no-consent hidden in find");
  assert.ok(found.body.vendors.some((v) => v.id === vendorId), "consented approved visible in find");
});
