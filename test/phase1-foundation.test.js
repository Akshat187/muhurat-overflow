import test from "node:test"; import assert from "node:assert/strict";
import { createApi } from "../src/api.js";
import { CATEGORIES } from "../src/rules.js";
import { InMemoryReservationAdapter, createReservationService, assertManifestSafe } from "../src/reservation.js";

const setup=async()=>{ const a=new InMemoryReservationAdapter();
  for(const id of ["a1","a2"]) await a.transact([{type:"put",PK:`RESOURCE#${id}`,SK:"META",item:{resourceType:"ARTIST",vendorId:`VENDOR#${id}`,status:"ACTIVE",verified:true}}]);
  await a.transact([{type:"put",PK:"RESOURCE#team1",SK:"META",item:{resourceType:"TEAM",memberResourceIds:["a1","a2"],status:"ACTIVE",verified:true}}]);
  return {a,svc:createReservationService(a)}; };
const T=Date.parse("2026-12-25T04:30:00Z"); // 10:00 IST

test("FLAG-01 disabled categories 403, registry honest",()=>{
  assert.equal(CATEGORIES.mehndi.live,false); assert.equal(CATEGORIES.mehndi.placeholder,true);
  assert.equal(CATEGORIES.mehndi.guaranteeFee,null);
  const api=createApi(); const r=api.handle("POST","/api/bookings",{category:"mehndi",vendorId:"demo-salon-a"});
  assert.equal(r.status,403); assert.equal(r.body.error,"CATEGORY_NOT_LIVE");
  const cat=api.handle("GET","/api/catalog/categories"); assert.equal(cat.status,200);
  const m=cat.body.categories.find(c=>c.id==="mehndi");
  assert.equal(m.cta,"Join waitlist"); assert.equal(m.pricingLabel,"Pricing not available yet"); assert.ok(!("guaranteeFee" in m));
});
test("WAIT-01 consent/email/duplicate/phone hash",()=>{
  const api=createApi();
  assert.equal(api.handle("POST","/api/waitlist",{categoryId:"dj",email:"a@b.in"}).body.error,"CONSENT_REQUIRED");
  const ok=api.handle("POST","/api/waitlist",{categoryId:"dj",email:"a@b.in",phone:"9876543210",consent:true});
  assert.equal(ok.status,201); assert.ok(!JSON.stringify(ok.body).includes("9876543210"));
  assert.equal(api.handle("POST","/api/waitlist",{categoryId:"dj",email:"a@b.in",consent:true}).body.duplicate,true);
  assert.equal(api.store.waitlist[0].phoneLast4,"3210"); assert.ok(!api.store.waitlist[0].phone);
  assert.equal(api.handle("GET","/api/admin/waitlist").status,401);
});
test("DB-02/TEAM concurrent overlap exactly one, team all-or-nothing",async()=>{
  const {a,svc}=await setup();
  const rs=await Promise.allSettled(Array.from({length:10},(_,i)=>
    svc.reserve({resourceIds:["a1"],startAt:T,endAt:T+3600e3,idempotencyKey:"k"+i,bookingRef:"b"+i})));
  assert.equal(rs.filter(r=>r.status==="fulfilled").length,1);
  await assert.rejects(svc.reserve({resourceIds:["team1"],startAt:T,endAt:T+3600e3,idempotencyKey:"team"}),/busy/);
  const idx=await a.queryIndex("a2","2026-12-25"); assert.equal(idx.length,0);
});
test("DB-03 idempotency + confirm/release exactly once",async()=>{
  const {svc}=await setup();
  const r=await svc.reserve({resourceIds:["a1"],startAt:T,endAt:T+3600e3,idempotencyKey:"same",bookingRef:"b"});
  const dup=await svc.reserve({resourceIds:["a1"],startAt:T,endAt:T+3600e3,idempotencyKey:"same",bookingRef:"b"});
  assert.equal(dup.reservationId,r.reservationId);
  await assert.rejects(svc.reserve({resourceIds:["a1"],startAt:T+7200e3,endAt:T+9000e3,idempotencyKey:"same",bookingRef:"b"}),/reused/);
  assert.equal((await svc.confirm(r.reservationId)).state,"CONFIRMED");
  assert.equal((await svc.confirm(r.reservationId)).duplicate,true);
  assert.equal((await svc.release(r.reservationId)).state,"RELEASED");
  assert.equal((await svc.release(r.reservationId)).duplicate,true);
  // released slot reusable
  await svc.reserve({resourceIds:["a1"],startAt:T,endAt:T+3600e3,idempotencyKey:"again",bookingRef:"b2"});
});
test("ME-01 buffer zero-gap, DEDUP, midnight, MANIFEST-01, saga reconcile",async()=>{
  const {svc}=await setup();
  await svc.reserve({resourceIds:["a1"],startAt:T,endAt:T+3600e3,bufferAfterMin:30,idempotencyKey:"x1"});
  await assert.rejects(svc.reserve({resourceIds:["a1"],startAt:T+3600e3,endAt:T+7200e3,idempotencyKey:"x2"}),/busy/);
  await svc.reserve({resourceIds:["a1"],startAt:T+5400e3,endAt:T+7200e3,idempotencyKey:"x3"});
  await assert.rejects(svc.reserve({resourceIds:["a1","a1"],startAt:T,endAt:T+1,idempotencyKey:"x4"}),/Duplicate/);
  assert.throws(()=>assertManifestSafe([{PK:"WAITLIST#dj",SK:"LEAD#1"}]),/Manifest/);
  assert.equal(svc.reconcile({bookingState:"RESERVATION_PENDING"},null),"mark_reservation_lost");
  assert.equal(svc.reconcile({bookingState:"RESERVATION_PENDING"},{state:"CONFIRMED"}),"mark_booking_confirmed");
});
test("hold expiry sweep frees capacity, confirm-after-expiry fails",async()=>{
  let now=T; const a=new InMemoryReservationAdapter();
  await a.transact([{type:"put",PK:"RESOURCE#a1",SK:"META",item:{resourceType:"ARTIST",status:"ACTIVE",verified:true}}]);
  const svc=createReservationService(a,{now:()=>now});
  const r=await svc.reserve({resourceIds:["a1"],startAt:T+86400e3,endAt:T+90000e3,idempotencyKey:"h"});
  now+=11*60e3; await assert.rejects(svc.confirm(r.reservationId),/expired/);
  assert.equal((await svc.sweepExpired()).length,1);
  await svc.reserve({resourceIds:["a1"],startAt:T+86400e3,endAt:T+90000e3,idempotencyKey:"h2"});
});
test("DB-01 typed booking additive, vendor categories",()=>{
  const api=createApi(); const pool=[...api.store.pools.values()][0];
  assert.equal(pool.bookings[0].categoryId,"party-makeup"); assert.equal(pool.bookings[0].schemaVersion,1);
  assert.deepEqual(api.handle("GET","/api/state").body.vendors[0].categories,["party-makeup"]);
});
import { readFileSync } from "node:fs";
import { adminWaitlistLead } from "../src/waitlist.js";
import { createDynamoReservationAdapter } from "../src/reservation-dynamo.js";
test("admin waitlist strips phoneHash, lambda queries WAITLIST partitions",()=>{
  const lead=adminWaitlistLead({id:"1",categoryId:"dj",email:"a@b.in",phoneHash:"secret",phoneLast4:"3210",status:"NEW",createdAt:"x",consent:{version:"v1"}});
  assert.ok(!JSON.stringify(lead).includes("secret")); assert.equal(lead.phoneLast4,"3210");
  const src=readFileSync(new URL("../src/lambda.js",import.meta.url),"utf8");
  assert.match(src,/WAITLIST#\$\{categoryId\}/); assert.match(src,/Admin only/);
});
test("dynamo adapter transact translation + cancelled mapping",async()=>{
  let sent; const sdk={TransactWriteItemsCommand:class{constructor(i){Object.assign(this,i)}},
    GetItemCommand:class{constructor(i){Object.assign(this,i)}},QueryCommand:class{constructor(i){Object.assign(this,i)}}};
  const db={send:async(c)=>{sent=c; const e=new Error("x"); e.name="TransactionCanceledException"; e.CancellationReasons=[{Code:"ConditionalCheckFailed"}]; throw e;}};
  const a=createDynamoReservationAdapter(sdk,db,"T");
  await assert.rejects(a.transact([{type:"bump",PK:"RESDAY#a",SK:"2027-01-25",expected:0,now:1},
    {type:"put",PK:"RESERVATION#1",SK:"META",condition:"notExists",item:{state:"HOLD"}}]),/cancelled/);
  assert.equal(sent.TransactItems[0].Update.ConditionExpression,"attribute_not_exists(PK) OR version = :expected");
  assert.equal(sent.TransactItems[1].Put.ConditionExpression,"attribute_not_exists(PK)");
});
test("UI fixes: join artist preselect, pale button scope, map probe removed",()=>{
  const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
  const css=readFileSync(new URL("../public/style.css",import.meta.url),"utf8");
  const js=readFileSync(new URL("../public/app.js",import.meta.url),"utf8");
  assert.match(html,/data-join-type="artist"/); assert.match(js,/data-join-type/);
  assert.match(css,/\.hero \.hero-cta button/); assert.ok(!/^\.hero-cta button\{background:transparent/m.test(css));
  assert.ok(!js.includes("probeOk"));
});
