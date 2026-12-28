// Phase 1 reservation service prototype (V2.1), flag OFF: no live category
// uses it. Storage adapter interface mirrors DynamoDB TransactWriteItems:
// adapter.get(key), adapter.queryIndex(member,date), adapter.transact(ops)
// where ops are conditional; a cancelled transaction throws {code:"TX_CANCELLED",reasons}.
// InMemoryReservationAdapter faithfully enforces conditions atomically
// (single-threaded critical section) for CI; real DynamoDB test is the gate
// before enabling (see docs/phase1-foundation.md, scripts/aws-concurrency-test.mjs).
import { createHash, randomUUID } from "node:crypto";
export const RESERVED_PREFIXES = ["RESERVATION#","RESDAY#","RESRESOURCE#","RESOURCE#","WAITLIST#","WAITLISTLOCK#"];
export const assertManifestSafe = (items=[]) => {
  for (const i of items) if (RESERVED_PREFIXES.some(p=>String(i.PK||"").startsWith(p))) {
    const e=new Error(`Manifest save must not include ${i.PK}`); e.code="MANIFEST_PREFIX_GUARD"; throw e; }
  return true;
};
export class ReservationError extends Error { constructor(code,msg,status=409){super(msg);this.code=code;this.status=status;} }
const hash = s => createHash("sha256").update(String(s)).digest("hex");
export const istDates = (startMs, endMs) => {
  if (!(endMs > startMs)) return [];
  const dayStr = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
  const first = dayStr(startMs);
  const last = dayStr(endMs - 1);
  const dates = [];
  let cur = new Date(first + "T00:00:00Z").getTime();
  const stop = new Date(last + "T00:00:00Z").getTime();
  while (cur <= stop) { dates.push(new Date(cur).toISOString().slice(0, 10)); cur += 86400e3; }
  return dates;
};
export class InMemoryReservationAdapter {
  constructor(){ this.items=new Map(); }
  key(pk,sk){return pk+"\n"+sk;}
  async get(pk,sk){ const v=this.items.get(this.key(pk,sk)); return v?structuredClone(v):null; }
  async queryIndex(member,date){ return [...this.items.values()]
    .filter(i=>i.PK===`RESRESOURCE#${member}`&&i.SK.startsWith(date+"#")).map(i=>structuredClone(i)); }
  async transact(ops){ // atomic: validate all, then apply all
    const seen=new Set();
    for(const op of ops){ const k=this.key(op.PK,op.SK);
      if(seen.has(k)) throw new ReservationError("TX_DUPLICATE_ITEM","Duplicate item in transaction",400); seen.add(k);
      const cur=this.items.get(k);
      if(op.condition==="notExists"&&cur) throw txCancel(op);
      if(op.condition==="version"&&((cur?.version??0)!==op.expected)) throw txCancel(op);
      if(op.condition==="state"&&(!cur||!op.states.includes(cur.state)||(op.holdValid&&!(cur.holdExpiresAt>op.now)))) throw txCancel(op);
    }
    for(const op of ops){ const k=this.key(op.PK,op.SK);
      if(op.type==="delete") this.items.delete(k);
      else if(op.type==="bump"){ const cur=this.items.get(k)||{PK:op.PK,SK:op.SK,version:0};
        this.items.set(k,{...cur,version:cur.version+1,updatedAt:op.now}); }
      else this.items.set(k,{...structuredClone(op.item),PK:op.PK,SK:op.SK});
    }
    return true;
  }
}
const txCancel = op => { const e=new ReservationError("TX_CANCELLED","Transaction cancelled"); e.reasons=[op.PK]; return e; };

export function createReservationService(adapter,{holdMin=10,now=()=>Date.now()}={}) {
  const audit=[];
  async function expand(resourceIds){
    if(!Array.isArray(resourceIds)||!resourceIds.length) throw new ReservationError("BAD_RESOURCE","resourceIds required",422);
    if(new Set(resourceIds).size!==resourceIds.length) throw new ReservationError("DUPLICATE_RESOURCE","Duplicate resource id",422);
    const members=[];
    for(const id of resourceIds){ const r=await adapter.get(`RESOURCE#${id}`,"META");
      if(!r) throw new ReservationError("NO_RESOURCE",`Resource ${id} not found`,404);
      if(r.status!=="ACTIVE"||r.verified!==true) throw new ReservationError("RESOURCE_NOT_ACTIVE",`Resource ${id} not active/verified`);
      if(r.resourceType==="TEAM"){ if(!Array.isArray(r.memberResourceIds)||!r.memberResourceIds.length)
          throw new ReservationError("BAD_TEAM","Team requires non-empty memberResourceIds",422);
        if(new Set(r.memberResourceIds).size!==r.memberResourceIds.length)
          throw new ReservationError("DUPLICATE_TEAM_MEMBER","Team lists a member twice",422);
        for(const m of r.memberResourceIds){ const mr=await adapter.get(`RESOURCE#${m}`,"META");
          if(!mr||mr.status!=="ACTIVE"||mr.verified!==true) throw new ReservationError("RESOURCE_NOT_ACTIVE",`Team member ${m} not active/verified`);
          members.push(m); } }
      else members.push(id);
    }
    if(new Set(members).size!==members.length) throw new ReservationError("DUPLICATE_RESOURCE","Overlapping team/solo members",422);
    return members;
  }
  async function reserve({resourceIds,startAt,endAt,bufferBeforeMin=0,bufferAfterMin=0,bookingRef=null,idempotencyKey}){
    if(!idempotencyKey) throw new ReservationError("IDEMPOTENCY_REQUIRED","idempotencyKey required",422);
    const members=await expand(resourceIds);
    if(Number(bufferBeforeMin)<0||Number(bufferAfterMin)<0) throw new ReservationError("BAD_BUFFER","Buffers must be non-negative",422);
    const effStart=startAt-bufferBeforeMin*60e3, effEnd=endAt+bufferAfterMin*60e3;
    if(!(effEnd>effStart)) throw new ReservationError("BAD_INTERVAL","Interval must be positive",422);
    const dates=istDates(effStart,effEnd);
    const requestHash=hash(JSON.stringify({op:"RESERVE",bookingRef,members:[...members].sort(),effStart,effEnd}));
    const idemPk=`IDEMPOTENCY#${hash(idempotencyKey)}`;
    const prior=await adapter.get(idemPk,"RESERVE");
    if(prior){ if(prior.requestHash!==requestHash) throw new ReservationError("IDEMPOTENCY_KEY_REUSED","Key reused with different payload");
      return {...await adapter.get(`RESERVATION#${prior.reservationId}`,"META"),duplicate:true}; }
    const itemCount=2*members.length*dates.length+2;
    if(itemCount>90) throw new ReservationError("RESERVATION_TOO_LARGE","Too large; manual handling",422);
    for(let attempt=0;attempt<3;attempt++){
      const t=now(), holdExpiresAt=t+holdMin*60e3, id=randomUUID();
      const ops=[]; let conflict=null;
      for(const m of members) for(const d of dates){
        const gate=await adapter.get(`RESDAY#${m}`,d);
        ops.push({type:"bump",PK:`RESDAY#${m}`,SK:d,condition:"version",expected:gate?.version??0,now:t});
        for(const row of await adapter.queryIndex(m,d)){
          if(["RELEASED","EXPIRED"].includes(row.state)) continue;
          if(row.state==="HOLD"&&row.holdExpiresAt<=t) continue;
          if(effStart<row.endAtMs&&row.startAtMs<effEnd) conflict={startAtMs:row.startAtMs,endAtMs:row.endAtMs};
        }
      }
      if(conflict) throw new ReservationError("RESOURCE_UNAVAILABLE",`Resource busy ${new Date(conflict.startAtMs).toISOString()}–${new Date(conflict.endAtMs).toISOString()}`);
      const reservation={reservationId:id,memberIds:members,bookingRef,startAtMs:effStart,endAtMs:effEnd,
        state:"HOLD",holdExpiresAt,createdAt:t,schemaVersion:1};
      ops.push({type:"put",PK:`RESERVATION#${id}`,SK:"META",condition:"notExists",item:reservation});
      for(const m of members) for(const d of dates) ops.push({type:"put",PK:`RESRESOURCE#${m}`,SK:`${d}#${effStart}#${id}`,
        condition:"notExists",item:{startAtMs:effStart,endAtMs:effEnd,state:"HOLD",holdExpiresAt,bookingRef,updatedAt:t}});
      ops.push({type:"put",PK:idemPk,SK:"RESERVE",condition:"notExists",
        item:{reservationId:id,requestHash,createdAt:t,expiresAt:Math.floor(t/1000)+7*86400}});
      try{ await adapter.transact(ops); audit.push({type:"reserve",id,at:t}); return reservation; }
      catch(e){ if(e.code!=="TX_CANCELLED") throw e;
        const p=await adapter.get(idemPk,"RESERVE");
        if(p){ if(p.requestHash!==requestHash) throw new ReservationError("IDEMPOTENCY_KEY_REUSED","Key reused with different payload");
          return {...await adapter.get(`RESERVATION#${p.reservationId}`,"META"),duplicate:true}; }
        if(attempt===2) throw new ReservationError("RESOURCE_CONFLICT_RETRY","Concurrent change; retry");
      }
    }
  }
  async function transition(id,to){
    const r=await adapter.get(`RESERVATION#${id}`,"META");
    if(!r) throw new ReservationError("NO_RESERVATION","Reservation not found",404);
    if(r.state===to) return {...r,duplicate:true};
    if(["RELEASED","EXPIRED"].includes(r.state)) {
      if(to==="CONFIRMED") throw new ReservationError("INVALID_TRANSITION",`Cannot confirm ${r.state} reservation`);
      return {...r,duplicate:true};
    }
    const t=now();
    if(to==="CONFIRMED"&&!(r.state==="HOLD"&&r.holdExpiresAt>t))
      throw new ReservationError("HOLD_EXPIRED","Hold expired; re-reserve required");
    const dates=istDates(r.startAtMs,r.endAtMs), ops=[];
    for(const m of r.memberIds) for(const d of dates){
      const gate=await adapter.get(`RESDAY#${m}`,d);
      ops.push({type:"bump",PK:`RESDAY#${m}`,SK:d,condition:"version",expected:gate?.version??0,now:t}); }
    ops.push({type:"put",PK:`RESERVATION#${id}`,SK:"META",condition:"state",
      states:to==="CONFIRMED"?["HOLD"]:["HOLD","CONFIRMED"],holdValid:to==="CONFIRMED",now:t,
      item:{...r,state:to,updatedAt:t}});
    for(const m of r.memberIds) for(const d of dates) ops.push({type:"put",PK:`RESRESOURCE#${m}`,SK:`${d}#${r.startAtMs}#${id}`,
      item:{startAtMs:r.startAtMs,endAtMs:r.endAtMs,state:to,holdExpiresAt:r.holdExpiresAt,bookingRef:r.bookingRef,updatedAt:t}});
    await adapter.transact(ops); audit.push({type:to.toLowerCase(),id,at:t});
    return {...r,state:to};
  }
  return { reserve,
    confirm:id=>transition(id,"CONFIRMED"),
    release:id=>transition(id,"RELEASED"),
    async sweepExpired(){ const t=now(),out=[];
      for(const i of adapter.items?.values?.()||[]) if(i.PK?.startsWith("RESERVATION#")&&i.state==="HOLD"&&i.holdExpiresAt<=t)
        out.push(await transition(i.reservationId,"EXPIRED"));
      return out; },
    audit,
    // Saga reconciliation: booking pending + reservation state -> action
    reconcile(booking,reservation){
      if(booking.bookingState==="CONFIRMED") return (!reservation||["RELEASED","EXPIRED"].includes(reservation.state))?"flag_confirmed_without_reservation":"none";
      if(!reservation||["RELEASED","EXPIRED"].includes(reservation.state)) return "mark_reservation_lost";
      if(reservation.state==="CONFIRMED") return "mark_booking_confirmed";
      if(reservation.state==="HOLD"&&reservation.holdExpiresAt<=now()) return "mark_reservation_lost";
      return "retry_confirm";
    },
  };
}
export const phoneHashLast4 = phone => { const d=String(phone||"").replace(/\D/g,"").slice(-10);
  return d.length===10?{phoneHash:hash(d),phoneLast4:d.slice(-4)}:{phoneHash:null,phoneLast4:null}; };
