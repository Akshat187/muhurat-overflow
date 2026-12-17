const $=s=>document.querySelector(s);let pool=null,role="Salon C (demo)";
const roles=["Salon A (demo)","Salon B (demo)","Salon C (demo)","Artist","Judge Reset"];
$("#roles").innerHTML=roles.map(r=>`<button data-role="${r}" aria-pressed="${r===role}">${r}</button>`).join("");
document.querySelectorAll("[data-role]").forEach(b=>b.onclick=()=>{role=b.dataset.role;document.querySelectorAll("[data-role]").forEach(x=>x.setAttribute("aria-pressed",x===b));if(role.startsWith("Salon"))document.querySelector('[name=vendor]').value=role;if(role==="Judge Reset")seed();});
const api=async(p,body)=>{const r=await fetch(p,{method:body?"POST":"GET",headers:{"content-type":"application/json"},body:body?JSON.stringify(body):undefined});const d=await r.json();if(!r.ok)throw new Error(d.message||d.error);return d;};
const inr=n=>"₹"+n.toLocaleString("en-IN");
function render(state){pool=state.pools[0]||null;$("#trace").textContent=state.trace.map(t=>JSON.stringify(t)).join("\n")||"no events yet";
 if(!pool){$("#counterNum").textContent="0/6";$("#barFill").style.width="0";$("#counterText").textContent="Pool empty. Seed the demo.";$("#slots").innerHTML="";$("#assignCard").hidden=true;return;}
 $("#counterNum").textContent=`${pool.counter}/${pool.threshold}`;$("#barFill").style.width=(pool.counter/pool.threshold*100)+"%";
 $("#counterText").textContent=pool.status==="open"?`Need ${pool.threshold-pool.counter} more bookings in ${pool.area} on ${pool.date}. Artist guarantee ${inr(4500)}.`:`Pool ${pool.status}.`;
 $("#slots").innerHTML=["10:00","13:00","16:00"].map(s=>{const b=pool.bookings.filter(x=>x.slot===s);return `<div class="slot"><b>${s}</b><span>${b.map(x=>`${x.vendor} ×${x.count}`).join(", ")||"empty"}</span></div>`}).join("");
 const a=pool.assignment;$("#assignCard").hidden=!a;if(!a)return;
 $("#assign").innerHTML=`<p><b>${a.artist.name}</b> · status: ${a.status} · full-day guarantee ${inr(a.guaranteeFee)}</p>
 <p>Route: ${a.route.map(r=>`${r.slot} ${r.vendor} ×${r.count}`).join(" → ")}</p>
 <table><tr><th>Vendor</th><th>Revenue</th><th>Fee share</th><th>Keeps</th></tr>
 ${a.split.map(s=>`<tr><td>${s.vendor} (${s.slot})</td><td>${inr(s.revenue)}</td><td>${inr(s.feeShare)}</td><td><b>${inr(s.keeps)}</b></td></tr>`).join("")}</table>`;
 $("#artistActions").style.display=a.status==="awaiting_accept"?"block":"none";}
async function refresh(){render(await api("/api/state"));}
async function seed(){render(await api("/api/seed",{}));$("#msg").textContent="Seeded 4/6. Salon C adds 2 at 16:00 to trigger 6/6.";}
$("#seedBtn").onclick=seed;$("#resetBtn").onclick=async()=>render(await api("/api/reset",{}));
$("#parseBtn").onclick=async()=>{const d=await api("/api/parse",{text:$("#chat").value});const f=$("#form");
 for(const k of["date","area","slot","count","pricePer"])if(d[k]!=null)f.elements[k].value=d[k];
 $("#msg").textContent="Chat read: "+JSON.stringify(d)+" — confirm, then Add to pool.";};
$("#form").onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);
 const body={vendor:f.get("vendor"),date:f.get("date"),area:f.get("area"),category:"party-makeup",slot:f.get("slot"),count:Number(f.get("count")),pricePer:Number(f.get("pricePer")),idempotencyKey:crypto.randomUUID()};
 try{const r=await api("/api/bookings",body);$("#msg").textContent=r.triggered?"🎉 6/6 complete! Artist booked, route and split ready.":`Added. Counter ${r.pool.counter}/${r.pool.threshold}.`;await refresh();}
 catch(err){$("#msg").textContent="⚠ "+err.message;}};
const respond=async(ok)=>{try{await api(ok?"/api/accept":"/api/reject",{poolId:pool.id,artistId:pool.assignment.artist.id});$("#msg").textContent=ok?"Artist accepted. Pool confirmed.":"Artist rejected — backup auto-assigned.";await refresh();}catch(e){$("#msg").textContent="⚠ "+e.message;}};
$("#acceptBtn").onclick=()=>respond(true);$("#rejectBtn").onclick=()=>respond(false);
refresh();
