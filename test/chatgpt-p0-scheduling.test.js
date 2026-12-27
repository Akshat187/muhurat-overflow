import test from "node:test"; import assert from "node:assert/strict"; import { readFileSync } from "node:fs";
import { DEMO_DATE } from "../src/api.js";
import { createStore, seedDemoVendors, addBooking, routeLegs, appointmentInterval, joinVendor } from "../src/rules.js";
import { travelMatch, travelMatchAsync } from "../src/production.js";
import { createDemoApi } from "../public/demo-engine.js";
const base={date:DEMO_DATE,area:"Sector 12",category:"party-makeup",count:2,pricePer:5000,_today:"2026-12-20"};
const seeded=()=>{const s=createStore();seedDemoVendors(s);return s;};
test("P0 actual interval: end derived from start + count*duration",()=>{
 assert.deepEqual(appointmentInterval({slot:"10:00",startTime:"10:15",count:2,durationMins:75}),
 {startTime:"10:15",startMins:615,workMins:150,endMins:765,endTime:"12:45"});});
test("P0 zero-gap and overlap at different salons rejected with earliest start",()=>{
 const s=seeded();addBooking(s,{...base,vendorId:"demo-salon-a",slot:"10:00",startTime:"10:00",durationMins:90,bufferMins:30});
 assert.throws(()=>addBooking(s,{...base,vendorId:"demo-salon-b",slot:"13:00",startTime:"13:00",durationMins:60,bufferMins:30}),/earliest possible start 13:41/);
 assert.throws(()=>addBooking(s,{...base,vendorId:"demo-salon-b",slot:"13:00",startTime:"12:30",durationMins:60}),/Route too tight/);});
test("P0 coordinates drive travel, not declared zero",()=>{
 const legs=routeLegs([{vendor:"A",slot:"10:00",count:2,durationMins:60,travelMins:0,lat:17.4156,lng:78.4347},
 {vendor:"B",slot:"13:00",count:2,durationMins:60,travelMins:0,lat:17.4239,lng:78.4738}]);
 assert.equal(legs[0].travelSource,"coordinates-estimate-no-live-traffic");assert.ok(legs[0].travelMins>0);assert.ok(legs[0].distanceKm>4);});
test("P0 vendor coordinates validated and stored",()=>{
 const s=seeded();const v=joinVendor(s,{shopName:"Coord Salon",ownerName:"Owner",area:"Banjara Hills",phone:"9876543210",type:"salon",dayRate:6000,proofLink:"https://instagram.com/coord",lat:17.41,lng:78.43});
 assert.equal(v.lat,17.41);assert.throws(()=>joinVendor(s,{shopName:"Bad Salon",ownerName:"Owner",area:"X",phone:"9876543211",type:"salon",dayRate:1,proofLink:"https://instagram.com/bad",lat:999,lng:78}),/coordinates/);});
test("P0 travelMatch uses actual start/end and async OSRM vendor coords",async()=>{
 const s=seeded();addBooking(s,{...base,vendorId:"demo-salon-a",slot:"10:00",startTime:"10:15",durationMins:60});
 addBooking(s,{...base,vendorId:"demo-salon-b",slot:"13:00",startTime:"13:30",durationMins:60});
 const pool=[...s.pools.values()][0];const r=travelMatch(s,{poolId:pool.id});
 assert.equal(r.legs[0].startTime,"10:15");assert.equal(r.legs[0].endTime,"12:15");assert.equal(r.legs[0].nextStartTime,"13:30");
 let url="";const fetchImpl=async(u)=>{url=u;return{ok:true,json:async()=>({code:"Ok",routes:[{distance:5200,duration:1200}]})};};
 const a=await travelMatchAsync(s,{poolId:pool.id}, {}, fetchImpl);
 assert.match(url,/78\.4347,17\.4156;78\.4738,17\.4239/);assert.equal(a.routingSource,"osrm-road-no-traffic");assert.equal(a.legs[0].travelMins,20);});
test("P0 demo mirror + UI actual time/buffer/coords",()=>{
 const demo=createDemoApi();const r=demo.handle("POST","/api/bookings",{vendorId:"demo-salon-c",slot:"16:00",startTime:"15:00",count:2,pricePer:5000,date:DEMO_DATE,area:"Sector 12",bufferMins:30});
 assert.equal(r.status,422);assert.match(r.body.message,/earliest possible start/);
 const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
 assert.match(html,/name="startTime"/);assert.match(html,/name="bufferMins"/);assert.match(html,/name="lat"/);assert.match(html,/actual times/);});
