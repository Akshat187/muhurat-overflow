import { createHash, randomUUID } from "node:crypto";
import { CATEGORY_REGISTRY } from "./categories.js";
import { phoneHashLast4 } from "./reservation.js";
export const WAITLIST_CONSENT_VERSION="waitlist-consent-v1";
const hash=s=>createHash("sha256").update(String(s)).digest("hex");
export function validateWaitlist(body,RuleError){
  const c=CATEGORY_REGISTRY[body.categoryId||body.category];
  if(!c) throw new RuleError("BAD_CATEGORY","Unknown category");
  if(c.live){const e=new RuleError("CATEGORY_LIVE","Category is live; book normally");e.status=422;throw e;}
  const email=String(body.email||"").trim().toLowerCase();
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new RuleError("BAD_EMAIL","Valid email required");
  if(body.consent!==true) throw new RuleError("CONSENT_REQUIRED","Explicit consent required for launch updates");
  const name=String(body.name||"").trim().slice(0,80);
  const phone=body.phone?phoneHashLast4(body.phone):{phoneHash:null,phoneLast4:null};
  if(body.phone&&!phone.phoneHash) throw new RuleError("BAD_PHONE","Enter a valid 10-digit Indian mobile number");
  return {id:randomUUID(),categoryId:c.id,name,email,...phone,
    area:String(body.area||"").trim().slice(0,80)||null,
    preferredDate:/^\d{4}-\d{2}-\d{2}$/.test(body.preferredDate||"")?body.preferredDate:null,
    consent:{given:true,version:WAITLIST_CONSENT_VERSION,at:new Date().toISOString(),purpose:`launch updates for ${c.id}`},
    status:"NEW",createdAt:new Date().toISOString()};
}
export const waitlistItems=lead=>[
  {PK:`WAITLIST#${lead.categoryId}`,SK:`LEAD#${lead.id}`,entityType:"WAITLIST",...lead},
  {PK:`WAITLISTLOCK#${lead.categoryId}#${hash(lead.email)}`,SK:"LOCK",entityType:"WAITLIST_LOCK",leadId:lead.id,createdAt:lead.createdAt},
];
export const publicWaitlistLead=l=>({id:l.id,categoryId:l.categoryId,status:l.status,createdAt:l.createdAt,
  message:"You are on the waitlist. Pricing not available yet; no booking or payment taken."});
export const WAITLIST_STATUSES=new Set(["NEW","CONTACTED","CLOSED"]);
export const waitlistLockKey=lead=>({PK:`WAITLISTLOCK#${lead.categoryId}#${hash(lead.email)}`,SK:"LOCK"});
export const WAITLIST_CATEGORY_IDS=Object.values(CATEGORY_REGISTRY).filter(c=>!c.live).map(c=>c.id);
// Admin view: never expose phoneHash (hash-only storage), only last4.
export const adminWaitlistLead=l=>({id:l.id,categoryId:l.categoryId,name:l.name||null,email:l.email,
  phoneLast4:l.phoneLast4||null,area:l.area||null,preferredDate:l.preferredDate||null,
  status:l.status,createdAt:l.createdAt,consentVersion:l.consent?.version||null});
