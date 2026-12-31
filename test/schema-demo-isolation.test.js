import test from "node:test";
import assert from "node:assert/strict";
import { ENTITY_SCHEMAS, classifyRecord, assignDataClass, canPromoteToReal, canTransition, isPublicRealRecord, planMigration, assertMigrationApproved, validateRecord, rupeesToPaise, assertPaise } from "../src/schema.js";
import { demoEnabled } from "../src/config.js";
import { CATEGORY_REGISTRY, publicCategories } from "../src/categories.js";
import { createApi } from "../src/api.js";

test("schema covers all required entities, paise + idempotency", () => {
  for (const e of ["users","artists","verification","services","prices","availability","cities","waitlist","enquiry","pools","bookings","quotes","founding","commission","payments","refunds","cancellations","payouts","invoices","notifications","consent","outreach","audit","support"])
    assert.ok(ENTITY_SCHEMAS[e], e);
  assert.equal(rupeesToPaise(4500), 450000);
  assert.throws(() => assertPaise(10.5));
  assert.equal(validateRecord("bookings",{dataClass:"REAL_UNVERIFIED",schemaVersion:1,status:"held",totalPaise:100,idempotencyKey:"booking-123"}).ok,true);
  assert.equal(validateRecord("bookings",{dataClass:"REAL_UNVERIFIED",schemaVersion:1,totalPaise:1.5}).ok,false);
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
test("REAL_VERIFIED only from trusted server/admin evidence", () => {
  const rec = {id:"artist-1",status:"approved",ownerUserId:"u1"};
  const evidence = {status:"approved",artistId:"artist-1",reviewerId:"admin-1",proofRefs:["proof/1"],consentAt:"2026-12-01T00:00:00Z",decidedAt:"2026-12-02T00:00:00Z"};
  const trust = {source:"admin",actorRole:"admin",evidence,now:"2027-01-01T00:00:00Z"};
  assert.equal(classifyRecord(rec,trust),"REAL_VERIFIED");
  assert.equal(assignDataClass(rec,trust),"REAL_VERIFIED");
  assert.equal(isPublicRealRecord(rec,trust),true);
  assert.equal(canPromoteToReal(rec,trust),true);
  // Untrusted source/role, evidence on record only, missing/mismatched/stale/future/expired.
  assert.equal(classifyRecord(rec,{...trust,source:"client"}),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,{...trust,actorRole:"artist"}),"REAL_UNVERIFIED");
  assert.equal(classifyRecord({...rec,evidence}),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,{...trust,evidence:{...evidence,proofRefs:[]}}),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,{...trust,evidence:{...evidence,artistId:"other"}}),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,{...trust,evidence:{...evidence,decidedAt:"2025-01-01T00:00:00Z"}}),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,{...trust,evidence:{...evidence,decidedAt:"2028-01-01T00:00:00Z"}}),"REAL_UNVERIFIED");
  assert.equal(classifyRecord(rec,{...trust,evidence:{...evidence,expiresAt:"2026-12-31T00:00:00Z"}}),"REAL_UNVERIFIED");
  assert.equal(classifyRecord({...rec,status:"pending"},trust),"REAL_UNVERIFIED");
  assert.throws(() => assignDataClass(rec,{}));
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
  assert.equal(demoEnabled({}),true);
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
test("seed/reset 403 in production env", async () => {
  const api = createApi({ env:{ MUHURAT_ENV:"production", FEATURE_DEMO:"1" } });
  const r = await api.handle("POST","/api/seed",{},{});
  assert.equal(r.status,403);
  assert.match(JSON.stringify(r.body),/DEMO_DISABLED/);
});
