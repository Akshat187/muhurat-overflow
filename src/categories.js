// Phase 1 category registry (V2.1). Only Party Makeup is live.
// Mehndi is next pooling category but DISABLED until real artist data,
// policies and manifest-atomicity fix. Others waitlist only, no prices.
export const CATEGORY_REGISTRY = {
  "party-makeup": { id:"party-makeup", label:"Party Makeup", mode:"POOL", live:true, threshold:6, guaranteeFee:4500, slotCapacity:2, slots:["10:00","13:00","16:00"] },
  "mehndi": { id:"mehndi", label:"Mehndi", mode:"POOL", live:false, placeholder:true, threshold:null, guaranteeFee:null, slotCapacity:null, slots:[] },
  "photographer": { id:"photographer", label:"Photographer", mode:"WAITLIST", live:false },
  "dj": { id:"dj", label:"DJ", mode:"WAITLIST", live:false },
  "tent": { id:"tent", label:"Tent", mode:"WAITLIST", live:false },
  "caterer": { id:"caterer", label:"Caterer", mode:"WAITLIST", live:false },
  "pandit": { id:"pandit", label:"Pandit Ji", mode:"WAITLIST", live:false },
  "band": { id:"band", label:"Band", mode:"WAITLIST", live:false },
};
export const publicCategories = () => Object.values(CATEGORY_REGISTRY).map(c => c.live
  ? { id:c.id,label:c.label,mode:c.mode,live:true,threshold:c.threshold,guaranteeFee:c.guaranteeFee,slotCapacity:c.slotCapacity,slots:c.slots }
  : { id:c.id,label:c.label,mode:c.mode,live:false,placeholder:!!c.placeholder,
      statusLabel:"Coming next", cta:"Join waitlist", pricingLabel:"Pricing not available yet",
      note:"Not available for booking yet. Illustrative concept — no live listings, prices or reviews." });
export function assertCategoryLive(id, RuleError) {
  const c = CATEGORY_REGISTRY[id];
  if (!c) throw new RuleError("BAD_CATEGORY","Unknown category");
  if (!c.live || c.placeholder) { const e=new RuleError("CATEGORY_NOT_LIVE",`${c.label} is not live yet — join the waitlist`); e.status=403; throw e; }
  return c;
}
// Typed booking payload (additive). Old rows = party-makeup v1.
export const typedBooking = (b={}) => ({
  categoryId: b.categoryId || b.category || "party-makeup",
  schemaVersion: b.schemaVersion || 1,
  // Bridal workload must survive storage: top-level bridalCount/serviceType
  // are folded into detail so cross-pool capacity checks still see them.
  detail: { ...((b.detail && typeof b.detail==="object" && !Array.isArray(b.detail)) ? b.detail : {}),
    ...(b.bridalCount !== undefined ? { bridalCount: b.bridalCount } : {}),
    ...(b.serviceType !== undefined ? { serviceType: b.serviceType } : {}),
    ...(b.bridal !== undefined ? { bridal: b.bridal } : {}) },
  eventId: b.eventId ?? null, ownerCustomerId: b.ownerCustomerId ?? null,
});
export const vendorCategories = (v={}) =>
  Array.isArray(v.categories) && v.categories.length ? v.categories.filter(id=>CATEGORY_REGISTRY[id]) : [v.workType && CATEGORY_REGISTRY[v.workType] ? v.workType : "party-makeup"];
