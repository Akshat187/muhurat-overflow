// Browser-level regression checks against the real page handlers.
// Run: node scripts/browser-check.mjs   (needs playwright or playwright-core;
// CI installs playwright + chromium; locally set PLAYWRIGHT_CORE_PATH if needed)
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

let chromium;
try { ({ chromium } = await import("playwright")); }
catch {
  const p = process.env.PLAYWRIGHT_CORE_PATH;
  if (!p) throw new Error("playwright not installed; set PLAYWRIGHT_CORE_PATH to playwright-core index.mjs");
  ({ chromium } = await import(p));
}

const PORT = 8791;
const server = spawn(process.execPath, ["src/server.js"], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  env: { ...process.env, PORT: String(PORT) }, stdio: "ignore",
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/`); if (r.ok) break; } catch {}
    await sleep(200);
  }
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Kolkata" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#demoStartBtn", { force: true });
  const click = (sel) => page.evaluate((s) => document.querySelector(s).click(), sel); // DOM click: sticky overlay intercepts pointer at this scroll pos
  const stage = () => page.evaluate(() => document.querySelector("#demoStages li.on")?.dataset.stage);
  const msg = () => page.evaluate(() => document.querySelector("#demoFlowMsg")?.textContent || "");

  // Start -> Reject: rejection message must survive old timers.
  await click("#demoStartBtn"); await sleep(1200); await click("#demoRejectBtn");
  await sleep(6500);
  assert.match(await msg(), /reject/i, "reject message remains");
  console.log("PASS Start->Reject message remains, stage =", await stage());

  // Start -> Reset: back to collecting, no old stage reappears.
  await click("#demoStartBtn"); await sleep(1200); await click("#demoResetBtn");
  await sleep(6500);
  assert.equal(await stage(), "collecting");
  console.log("PASS Start->Reset stays collecting:", (await msg()).slice(0, 60));

  // Repeated Start: only newest sequence completes, ends awaiting, never confirmed.
  await click("#demoStartBtn"); await sleep(800); await click("#demoStartBtn");
  await sleep(9000);
  assert.equal(await stage(), "awaiting");
  assert.match(await msg(), /Awaiting artist acceptance \+ admin lock/);
  assert.doesNotMatch(await msg(), /^Confirmed/);
  const confirmedStage = await page.evaluate(() => !!document.querySelector('#demoStages li[data-stage="confirmed"]'));
  assert.equal(confirmedStage, false);
  console.log("PASS double Start ends awaiting, no confirmed stage");

  assert.deepEqual(errors, [], "no page errors");
  await browser.close();
  console.log("BROWSER CHECKS ALL PASS");
} finally { server.kill(); }
