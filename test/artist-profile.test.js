import test from "node:test"; import assert from "node:assert/strict";
import { createStore, joinVendor } from "../src/rules.js";
test("artist profile stores own mehndi numbers, declared not verified", () => {
  const s=createStore();
  const v=joinVendor(s,{shopName:"Rohit Mehndi",ownerName:"Rohit",area:"Hyderabad",phone:"9812345678",type:"artist",workType:"mehndi",dayRate:6000,proofLink:"https://www.instagram.com/rohit_mehandiart_hyd",artistProfile:{category:"mehndi",guestMinutes:20,bridalMinutes:180,guestsPerHour:3,maxGuestsPerDay:20,teamSize:1,perGuestPrice:400,bridalPrice:3100,areas:"All Hyderabad"}});
  assert.equal(v.artistProfile.perGuestPrice,400); assert.equal(v.artistProfile.bridalPrice,3100);
  assert.equal(v.artistProfile.declared,true); assert.deepEqual(v.artistProfile.verifiedBadges,[]);
});
