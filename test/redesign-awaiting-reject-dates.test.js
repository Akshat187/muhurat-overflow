import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const redesign = readFileSync(new URL("../public/redesign.js", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("pooling demo final stage is awaiting, never confirmed", () => {
  assert.match(html, /data-stage="awaiting">6 Awaiting artist acceptance \+ admin lock/);
  assert.doesNotMatch(html, /data-stage="confirmed"/);
  assert.match(redesign, /\["awaiting", "Awaiting artist acceptance \+ admin lock\./);
  assert.doesNotMatch(redesign, /\["confirmed",/);
  assert.match(redesign, /6\/6 collected — Ready for approval, not confirmed/);
});

test("Reject cancels stage timers and dot timer before showing rejection", () => {
  assert.match(redesign, /rejectBtn\.onclick = function \(\) \{\s+cancelStageTimers\(\); clearTimeout\(timer\);/);
  // cancelStageTimers defined before reject handler uses it
  assert.ok(redesign.indexOf("function cancelStageTimers") < redesign.indexOf("rejectBtn.onclick"));
});

test("Start then Reject: rejection state cannot be overwritten (simulation)", async () => {
  let stage = "collecting", msg = "";
  let timers = [];
  const cancel = () => { timers.forEach(clearTimeout); timers = []; };
  const start = () => { cancel(); [["ready", "ready msg"], ["awaiting", "awaiting msg"]]
    .forEach(([s, t], i) => timers.push(setTimeout(() => { stage = s; msg = t; }, 20 + i * 20))); };
  const reject = () => { cancel(); stage = "match"; msg = "Artist rejects"; };
  start();
  await new Promise(r => setTimeout(r, 30));
  reject();
  await new Promise(r => setTimeout(r, 80));
  assert.equal(stage, "match");
  assert.equal(msg, "Artist rejects");
  // double Start: only newest sequence finishes, at awaiting (not confirmed)
  start(); start();
  await new Promise(r => setTimeout(r, 90));
  assert.equal(stage, "awaiting");
});

test("app.js date-only paths use local helper, no UTC ISO slice", () => {
  assert.doesNotMatch(app, /toISOString\(\)\.slice/);
  assert.match(app, /const localDateString = \(d\) => d\.getFullYear\(\)/);
  assert.match(app, /const futureLocalDate = \(days, base = new Date\(\)\)/);
  // both reviewed paths: artist availability + pool-link generation
  assert.match(app, /artist\.demo \? state\.demoDate : futureLocalDate\(14\)/);
  assert.match(app, /pool\?\.date \|\| lastState\?\.demoDate \|\| futureLocalDate\(14\)/);
  assert.equal((app.match(/futureLocalDate\(14\)/g) || []).length, 3);
});

test("app.js futureLocalDate Asia/Kolkata near-midnight (explicit TZ, CI-safe)", () => {
  const script = `
    const localDateString=(d)=>d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
    const futureLocalDate=(days,base=new Date())=>{const d=new Date(base);d.setDate(d.getDate()+days);return localDateString(d);};
    const instant=new Date("2026-12-26T19:00:00.000Z"); // 2026-12-27 00:30 IST
    console.log(JSON.stringify({tz:Intl.DateTimeFormat().resolvedOptions().timeZone,today:localDateString(instant),plus14:futureLocalDate(14,instant)}));
  `;
  const out = JSON.parse(execFileSync(process.execPath, ["-e", script], {
    encoding: "utf8", env: { ...process.env, TZ: "Asia/Kolkata" },
  }));
  assert.ok(["Asia/Kolkata", "Asia/Calcutta"].includes(out.tz), out.tz);
  assert.equal(out.today, "2026-12-27");
  assert.equal(out.plus14, "2027-01-10");
});
