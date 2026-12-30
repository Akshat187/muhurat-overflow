import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { STRINGS } from "../public/i18n.js";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const html = read("public/index.html"), app = read("public/app.js"), redesign = read("public/redesign.js");

// Load the exact browser helper (classic script, window global) in a vm.
const sandbox = { window: {} };
vm.runInNewContext(read("public/salon-journey.js"), sandbox);
const J = sandbox.window.MuhuratSalonJourney;

test("step5: salon registration is 3 steps, artist keeps 4", () => {
  assert.deepEqual([...J.registerStepsForRole("salon")], [0, 1, 3]);
  assert.deepEqual([...J.registerStepsForRole("artist")], [0, 1, 2, 3]);
  assert.deepEqual([...J.registerStepsForRole(undefined)], [0, 1, 3]);
  // Forward: salon proof step goes straight to review, never capacity.
  assert.equal(J.nextRegisterStep(0, "salon"), 1);
  assert.equal(J.nextRegisterStep(1, "salon"), 3);
  assert.equal(J.nextRegisterStep(3, "salon"), 3);
  assert.equal(J.nextRegisterStep(1, "artist"), 2);
  assert.equal(J.nextRegisterStep(2, "artist"), 3);
  // Back: salon review returns to proof, artist review to capacity.
  assert.equal(J.prevRegisterStep(3, "salon"), 1);
  assert.equal(J.prevRegisterStep(1, "salon"), 0);
  assert.equal(J.prevRegisterStep(3, "artist"), 2);
  assert.equal(J.prevRegisterStep(0, "artist"), 0);
});

test("step5: wizard navigation, progress and validation use role steps", () => {
  assert.match(redesign, /nextRegisterStep\(i, roleSelect/);
  assert.match(redesign, /prevRegisterStep\(i, roleSelect/);
  assert.match(redesign, /for \(const step of window\.MuhuratSalonJourney\.registerStepsForRole/);
  // Optional salon day rate moves to proof step; no field removed.
  assert.match(redesign, /fieldsets\[isArtist \? 2 : 1\]/);
  assert.match(redesign, /li\.hidden = !isArtist && j === 2/);
  assert.match(html, /name="dayRate"/);
  for (const name of ["artistCategory", "guestMinutes", "maxGuestsPerDay", "perGuestPrice", "areasCovered"])
    assert.match(html, new RegExp(`name="${name}"`), name);
});

test("step5: booking area follows salon until hand-edited", () => {
  assert.equal(J.areaForVendor("Banjara Hills", "Sector 12", false), "Banjara Hills");
  assert.equal(J.areaForVendor("Madhapur", "Banjara Hills", false), "Madhapur");
  assert.equal(J.areaForVendor("Madhapur", "My Area", true), "My Area", "hand edit never overwritten");
  assert.equal(J.areaForVendor("", "Sector 12", false), "Sector 12");
  assert.equal(J.areaForVendor(null, "Sector 12", false), "Sector 12");
  assert.match(app, /areaForVendor\(chosenVendor\.area, areaInput\.value, areaEdited\)/);
  assert.match(app, /if \(e\.target\?\.name === "area"\) areaEdited = true/);
});

test("step5: slot and exact start time are one choice", () => {
  assert.equal(J.slotForStartTime("10:00", "16:00"), "10:00");
  assert.equal(J.slotForStartTime("13:00", "16:00"), "13:00");
  assert.equal(J.slotForStartTime("16:30", "16:00"), "16:00", "off-slot start keeps pool slot");
  assert.equal(J.slotForStartTime("", "13:00"), "13:00");
  assert.match(app, /slotForStartTime\(e\.target\.value, slotEl\.value\)/);
});

test("step5: essentials first — chat and route timing collapsed, fields kept", () => {
  assert.match(html, /<details class="chat-shortcut">/);
  assert.doesNotMatch(html, /<details class="chat-shortcut" open>/);
  assert.match(html, /<details class="route-panel"/);
  assert.doesNotMatch(html, /<details class="route-panel" open>/);
  // Every booking field still present and submittable.
  for (const name of ["vendorId", "date", "area", "slot", "count", "pricePer",
    "startTime", "durationMins", "bufferMins", "lat", "lng", "customerConsent"])
    assert.match(html, new RegExp(`name="${name}"`), name);
  assert.match(html, /id="chat"/);
  assert.match(html, /id="parseBtn"/);
  assert.match(html, /id="bookingSummary"/);
  // Helper loads before the app module that uses it.
  assert.ok(html.indexOf("salon-journey.js") < html.indexOf('type="module" src="app.js'));
});

test("step5: plain summary + hints in English and Hindi", () => {
  for (const lang of ["en", "hi"]) {
    for (const k of ["addBookingsHint", "chatShortcut", "routeTimingTitle", "routeTimingHint"])
      assert.equal(typeof STRINGS[lang][k], "string", `${lang}.${k}`);
    assert.equal(typeof STRINGS[lang].bookingSummary, "function", `${lang}.bookingSummary`);
  }
  const en = STRINGS.en.bookingSummary(2, "Sat, 25 Dec", "16:00", "Banjara Hills", "₹5,000");
  assert.match(en, /2 extra booking\(s\) · Sat, 25 Dec · 16:00 · Banjara Hills · ₹5,000 each/);
  assert.match(en, /Tick customer consent, then tap Add to pool/);
  assert.match(STRINGS.hi.bookingSummary(2, "25 Dec", "16:00", "Banjara Hills", "₹5,000"), /बंजारा|Banjara Hills/);
  assert.match(app, /t\(\)\.bookingSummary\(/);
});
