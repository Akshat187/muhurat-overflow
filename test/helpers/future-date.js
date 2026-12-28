// Single future-date source for tests: never hard-code a calendar date that
// will pass. DEMO_DATE is Asia/Kolkata today + 14 days (src/rules.js).
import { DEMO_DATE } from "../../src/api.js";
export const FUTURE_DATE = DEMO_DATE;
export const futureDate = (days = 14) => {
  const d = new Date(DEMO_DATE + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + Math.max(0, days - 14));
  return d.toISOString().slice(0, 10);
};
