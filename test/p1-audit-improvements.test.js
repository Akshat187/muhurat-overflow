import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
import { DEMO_DATE } from "../src/api.js";
import { createStore, seedDemoVendors, addBooking, respondAssignment, eligibleArtists } from "../src/rules.js";
const html=fs.readFileSync("public/index.html","utf8"), js=fs.readFileSync("public/app.js","utf8"), css=fs.readFileSync("public/style.css","utf8");
test("P1 homepage has no Admin nav or Demo Admin; admin uses normal login",()=>{
  assert.ok(!html.includes('data-view-link="admin"'));
  assert.ok(!html.includes('data-demo-role="admin"'));
  assert.ok(!js.includes('{ id: "admin"'));
  assert.ok(!html.includes('id="authPanel-claim"')); assert.match(html,/Admin first-time setup/); assert.match(html,/Create first production admin/);
});
test("OTP hidden until provider configured with coming-soon label",()=>{
  assert.match(html,/id="otpSection" hidden/);
  assert.match(html,/OTP disabled — owner email\/SMS keys pending/);
  assert.match(js,/providers\?\.otp\?\.configured/);
  assert.match(js,/section\.hidden = !configured/);
});
test("dashboard summary cards salon and artist",()=>{
  for(const id of ["salonSummary","artistSummary"]) assert.ok(html.includes(`id="${id}"`));
  for(const label of ["Active pools","Bookings pooled","Expected after artist fee","Pending actions","Route offers","Full-day guarantee","Pending action"]) assert.ok(js.includes(label),label);
});
test("availability calendar statuses and route timeline",()=>{
  assert.ok(html.includes('id="artistCalendar"'));
  for(const s of ["available","reserved","confirmed","unavailable"]) assert.ok(js.includes(s)&&css.includes("."+s));
  assert.ok(html.includes('id="salonRouteTimeline"')&&html.includes('id="artistRouteTimeline"'));
  assert.match(js,/route-timeline/); assert.match(js,/min buffer/); assert.match(js,/not live traffic/);
});
test("payment tracking breakdown separates fee contribution status ids refund settlement",()=>{
  assert.ok(html.includes('id="salonPaymentTracking"'));
  for(const label of ["Artist fee (full route)","Your salon contribution","Payment status","Transaction ID","Refund status","Artist settlement"]) assert.ok(js.includes(label),label);
  assert.match(js,/Gateway payment disabled/); assert.match(js,/Manual UPI/);
});
test("conflict prevention: confirmed artist excluded and second accept blocked",()=>{
  const store=createStore(); seedDemoVendors(store);
  const mk=(area)=>{ let pool; for(const [vendorId,slot] of [["demo-salon-a","10:00"],["demo-salon-b","13:00"],["demo-salon-c","16:00"]])
    pool=addBooking(store,{vendorId,date:DEMO_DATE,area,category:"party-makeup",slot,count:2,pricePer:5000}).pool; return pool; };
  const first=mk("Sector 12"), second=mk("Sector 13");
  assert.equal(first.assignment.artist.id,"priya"); assert.equal(second.assignment.artist.id,"priya");
  respondAssignment(store,first.id,"priya",true);
  assert.equal(store.pools.get(first.id).status,"confirmed");
  assert.throws(()=>respondAssignment(store,second.id,"priya",true),/double-booking blocked/i);
  assert.ok(!eligibleArtists(store,store.pools.get(second.id)).some(a=>a.id==="priya"));
});
