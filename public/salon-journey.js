// Step 5 — simplify the salon journey (single source, browser + tests).
// Salon registration skips the artist capacity/pricing step: for a salon
// that step held only an optional day rate, which now sits on the proof
// step, so no field is removed. Artists keep all four steps.
(function (global) {
  "use strict";
  var SLOTS = ["10:00", "13:00", "16:00"];
  function registerStepsForRole(role) {
    return role === "artist" ? [0, 1, 2, 3] : [0, 1, 3];
  }
  function nextRegisterStep(current, role) {
    var steps = registerStepsForRole(role);
    var i = steps.indexOf(current);
    return i >= 0 && i < steps.length - 1 ? steps[i + 1] : current;
  }
  function prevRegisterStep(current, role) {
    var steps = registerStepsForRole(role);
    var i = steps.indexOf(current);
    return i > 0 ? steps[i - 1] : current;
  }
  // Area follows the chosen salon until the salon edits it by hand;
  // a hand-edited area is never overwritten.
  function areaForVendor(vendorArea, currentArea, areaEdited) {
    if (areaEdited) return currentArea;
    return vendorArea || currentArea;
  }
  // Slot and actual start time are one choice, not two: a start time
  // matching a pool slot selects that slot; other starts keep the slot
  // (route timing still uses the exact start).
  function slotForStartTime(startTime, currentSlot) {
    return SLOTS.indexOf(startTime) >= 0 ? startTime : currentSlot;
  }
  global.MuhuratSalonJourney = {
    SLOTS: SLOTS,
    registerStepsForRole: registerStepsForRole,
    nextRegisterStep: nextRegisterStep,
    prevRegisterStep: prevRegisterStep,
    areaForVendor: areaForVendor,
    slotForStartTime: slotForStartTime,
  };
})(typeof window !== "undefined" ? window : globalThis);
