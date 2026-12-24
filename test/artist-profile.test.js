import test from "node:test"; import assert from "node:assert/strict";
import { createStore, joinVendor } from "../src/rules.js";
test("artist profile stores own mehndi numbers, declared not verified", () => {
  const s=createStore();
  const v=joinVendor(s,{shopName:"Rohit Mehndi",ownerName:"Rohit",area:"Hyderabad",phone:"9812345678",type:"artist",workType:"mehndi",dayRate:6000,proofLink:"https://www.instagram.com/rohit_mehandiart_hyd",artistProfile:{category:"mehndi",guestMinutes:20,bridalMinutes:180,guestsPerHour:3,maxGuestsPerDay:20,teamSize:1,perGuestPrice:400,bridalPrice:3100,areas:"All Hyderabad"}});
  assert.equal(v.artistProfile.perGuestPrice,400); assert.equal(v.artistProfile.bridalPrice,3100);
  assert.equal(v.artistProfile.declared,true); assert.deepEqual(v.artistProfile.verifiedBadges,[]);
});
const base={shopName:"Test Artist",ownerName:"Test",area:"Hyderabad",phone:"9812345679",type:"artist",workType:"mehndi",proofLink:"https://www.instagram.com/test"};
test("P0-1 missing/zero artist rate rejected, salon null allowed",()=>{
 assert.throws(()=>joinVendor(createStore(),{...base}),/own positive/);
 assert.throws(()=>joinVendor(createStore(),{...base,dayRate:0}),/own positive/);
 const s=createStore(); const v=joinVendor(s,{...base,type:"salon",phone:"9812345680"}); assert.equal(v.dayRate,null);
});
test("P0-1 capacity impossible rejected, conservative passes",()=>{
 assert.throws(()=>joinVendor(createStore(),{...base,dayRate:5000,artistProfile:{guestMinutes:45,guestsPerHour:4,teamSize:1}}),/impossible/);
 assert.throws(()=>joinVendor(createStore(),{...base,dayRate:5000,artistProfile:{guestMinutes:30,maxGuestsPerDay:100,teamSize:1,workingHoursPerDay:8}}),/exceeds/);
 assert.throws(()=>joinVendor(createStore(),{...base,dayRate:5000,artistProfile:{bridalMinutes:900,workingHoursPerDay:8}}),/Bridal/);
 const v=joinVendor(createStore(),{...base,dayRate:5000,artistProfile:{guestMinutes:45,guestsPerHour:1,maxGuestsPerDay:6,teamSize:1,workingHoursPerDay:8,bridalMinutes:180}});
 assert.equal(v.dayRate,5000);
});
