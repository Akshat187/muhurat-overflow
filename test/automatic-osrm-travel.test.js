import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
import { DEMO_DATE } from "../src/api.js";
import { createApi } from "../src/api.js"; import { routeLegs } from "../src/rules.js";
const html=fs.readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
const app=fs.readFileSync(new URL("../public/app.js",import.meta.url),"utf8");
test("UI has no manual travel guess, shows automatic OSRM source",()=>{
 assert.doesNotMatch(html,/name="travelMins"/); assert.match(html,/Travel time: automatic/);
 assert.match(html,/OSRM from salon locations/); assert.match(html,/area coordinates are used as fallback/);
 assert.doesNotMatch(app,/travelMins: Number\(f\.get/); assert.match(app,/routeTravelSource/);});
test("booking add calls OSRM automatically and ignores guessed travelMins=0",async()=>{
 let urls=[]; const fetchImpl=async(u)=>{urls.push(u);return{ok:true,json:async()=>({code:"Ok",routes:[{distance:5200,duration:1200}]})};}
 const api=createApi({fetch:fetchImpl});
 const r=await api.handleAsync("POST","/api/bookings",{vendorId:"demo-salon-c",date:DEMO_DATE,area:"Sector 12",category:"party-makeup",slot:"16:00",count:2,pricePer:5000,durationMins:60,bufferMins:30,travelMins:0},{});
 assert.equal(r.status,201); assert.ok(urls.length>=2); assert.match(urls[0],/router\.project-osrm\.org\/route\/v1\/driving\//);
 assert.equal(r.body.pool.routeLegs[0].travelMins,20); assert.equal(r.body.pool.routeLegs[0].travelSource,"osrm-road-no-traffic");
 assert.equal(r.body.pool.bookings.at(-1).travelMins,null);});
test("OSRM unavailable falls back to area coordinates, still automatic",async()=>{
 const api=createApi({fetch:async()=>{throw new Error("down")}});
 const r=await api.handleAsync("POST","/api/bookings",{vendorId:"demo-salon-c",date:DEMO_DATE,area:"Sector 12",category:"party-makeup",slot:"16:00",count:2,pricePer:5000,durationMins:60,bufferMins:30,travelMins:0},{});
 assert.equal(r.status,201); assert.ok(r.body.pool.routeLegs.every(l=>l.travelMins>0));
 assert.ok(r.body.pool.routeLegs.some(l=>/fallback|coordinates-estimate/.test(l.travelSource)));
 // Step 3: every non-OSRM leg is provisional; a leg that only fits the old
 // straight-line estimate is flagged as needing route verification.
 assert.ok(r.body.pool.routeLegs.every(l=>l.provisional===true));
 assert.ok(r.body.pool.routeLegs.some(l=>l.needsRouteVerification===true));});
test("routeLegs area fallback when salon coords missing",()=>{
 const legs=routeLegs([{vendor:"A",vendorId:"a",area:"Banjara Hills",slot:"10:00",count:2,durationMins:60},
 {vendor:"B",vendorId:"b",area:"Gachibowli",slot:"13:00",count:2,durationMins:60}]);
 assert.equal(legs[0].travelSource,"area-coordinates-fallback"); assert.ok(legs[0].travelMins>0); assert.ok(legs[0].distanceKm>5);});
