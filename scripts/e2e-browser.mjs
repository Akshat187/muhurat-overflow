// Zero-dependency browser E2E test suite using Node 22 WebSocket + Chrome DevTools Protocol (CDP).
// Tests real page handlers in Chrome/Chromium/Edge without adding npm dependencies.
// Usage: node scripts/e2e-browser.mjs   (optional: CHROME_PATH=/path/to/chrome)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Demo is fail-closed unless explicit development/staging + FEATURE_DEMO=1.
process.env.MUHURAT_ENV ||= "development";
process.env.FEATURE_DEMO ||= "1";
const { server } = await import("../src/server.js");

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!chromePath) {
  console.error("No Chrome/Chromium/Edge binary found. Set CHROME_PATH.");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { baseUrl: `http://127.0.0.1:${port}`, port };
}

async function launchChrome(userDataDir) {
  const proc = spawn(chromePath, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => reject(new Error(`Chrome DevTools timeout: ${stderr}`)), 15000);
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Chrome exited early (${code}): ${stderr}`)); });
  });

  const debugOrigin = new URL(wsUrl).origin.replace(/^ws:/, "http:");
  const target = await fetch(`${debugOrigin}/json/new?about:blank`, { method: "PUT" }).then((r) => r.json());
  return { proc, pageWsUrl: target.webSocketDebuggerUrl };
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.listeners = new Map();
  }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error)})`));
        else p.resolve(msg.result);
      } else if (msg.method) {
        const list = this.listeners.get(msg.method) || [];
        for (const fn of list) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  once(method, fn) {
    const wrapper = (params) => {
      this.listeners.set(method, (this.listeners.get(method) || []).filter((x) => x !== wrapper));
      fn(params);
    };
    this.on(method, wrapper);
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error(`JS error: ${d.text} ${d.exception?.description || ""}`);
    }
    return res.result?.value;
  }
  async close() {
    try { this.ws.close(); } catch {}
  }
}

async function setViewport(cdp, width, height, mobile = false) {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width, height, deviceScaleFactor: mobile ? 2 : 1, mobile,
  });
}

async function waitLoaded(cdp, loadedPromise) {
  await Promise.race([loadedPromise, sleep(12000)]);
  await cdp.eval(`new Promise((r) => {
    const check = () => !document.body.classList.contains("is-loading") ? r() : setTimeout(check, 50);
    setTimeout(r, 8000);
    check();
  })`);
  await sleep(300);
}

async function navigate(cdp, url) {
  const cur = await cdp.eval(`location.href`).catch(() => "");
  const curBase = cur ? cur.split("#")[0] : "";
  const nextBase = url.split("#")[0];
  if (cur && curBase === nextBase) {
    // Same document: reload so localStorage/init logic actually re-runs (hash navigation does not reload).
    const hash = url.includes("#") ? url.slice(url.indexOf("#")) : "";
    await cdp.eval(`history.replaceState(null, "", ${JSON.stringify(hash || "#pool")})`);
    return reload(cdp);
  }
  const loaded = new Promise((resolve) => cdp.once("Page.loadEventFired", resolve));
  await cdp.send("Page.navigate", { url });
  await waitLoaded(cdp, loaded);
}

async function reload(cdp) {
  const loaded = new Promise((resolve) => cdp.once("Page.loadEventFired", resolve));
  await cdp.send("Page.reload", { ignoreCache: true });
  await waitLoaded(cdp, loaded);
}

const results = [];
async function runTest(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0, detail: detail || "" });
    console.log(`PASS ${name} (${Date.now() - t0}ms)${detail ? " — " + detail : ""}`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - t0, error: err.message });
    console.error(`FAIL ${name} (${Date.now() - t0}ms) — ${err.message}`);
  }
}

const userDataDir = mkdtempSync(join(tmpdir(), "muhurat-e2e-"));
let chromeProc = null;
let cdp = null;
const pageErrors = [];
const cspViolations = [];
const consoleErrors = [];

try {
  const { baseUrl } = await startServer();
  const launched = await launchChrome(userDataDir);
  chromeProc = launched.proc;
  cdp = new CdpClient(launched.pageWsUrl);
  await cdp.connect();

  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "Asia/Kolkata" });

  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      window.__e2eCsp = [];
      window.__e2eCls = 0;
      window.__e2eClsEntries = [];
      window.__e2eLcp = null;
      window.__e2eFcp = null;
      document.addEventListener("securitypolicyviolation", (e) => {
        window.__e2eCsp.push({ directive: e.violatedDirective, blocked: e.blockedURI, source: e.sourceFile, line: e.lineNumber });
      });
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            if (!e.hadRecentInput) {
              window.__e2eCls += e.value;
              window.__e2eClsEntries.push({
                value: Number(e.value.toFixed(4)),
                startTime: Math.round(e.startTime),
                sources: (e.sources || []).map((s) => s.node ? (s.node.tagName + (s.node.id ? "#" + s.node.id : "") + (s.node.className && typeof s.node.className === "string" ? "." + s.node.className.trim().split(/\\s+/)[0] : "")) : "unknown"),
              });
            }
          }
        }).observe({ type: "layout-shift", buffered: true });
      } catch {}
      try {
        new PerformanceObserver((list) => {
          const entries = list.getEntries();
          const last = entries[entries.length - 1];
          if (last) window.__e2eLcp = { startTime: Math.round(last.startTime), size: last.size, element: last.element ? last.element.tagName + (last.element.id ? "#" + last.element.id : "") + (last.element.className ? "." + String(last.element.className).trim().split(/\\s+/)[0] : "") : null, url: last.url || null };
        }).observe({ type: "largest-contentful-paint", buffered: true });
      } catch {}
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) if (e.name === "first-contentful-paint") window.__e2eFcp = Math.round(e.startTime);
        }).observe({ type: "paint", buffered: true });
      } catch {}
    `,
  });

  cdp.on("Runtime.exceptionThrown", (p) => {
    pageErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || "unknown exception");
  });
  cdp.on("Runtime.consoleAPICalled", (p) => {
    if (p.type === "error") consoleErrors.push((p.args || []).map((a) => a.value ?? a.description ?? "").join(" "));
  });

  const stage = () => cdp.eval(`document.querySelector("#demoStages li.on")?.dataset.stage || null`);
  const flowMsg = () => cdp.eval(`document.querySelector("#demoFlowMsg")?.textContent || ""`);
  const click = (sel) => cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error("Missing element: " + ${JSON.stringify(sel)}); el.click(); return true; })()`);

  // ---- Desktop load + baseline perf/CLS/CSP telemetry ----
  await setViewport(cdp, 1280, 900, false);
  await navigate(cdp, `${baseUrl}/`);
  const desktopPerf = await cdp.eval(`({
    cls: Number((window.__e2eCls || 0).toFixed(4)),
    clsEntries: window.__e2eClsEntries,
    lcp: window.__e2eLcp,
    fcp: window.__e2eFcp,
    csp: window.__e2eCsp,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    imgsMissingDims: [...document.querySelectorAll("img")].filter((i) => !i.getAttribute("width") || !i.getAttribute("height")).length,
    totalImgs: document.querySelectorAll("img").length,
  })`);
  cspViolations.push(...(desktopPerf.csp || []).map((v) => ({ view: "desktop-home", ...v })));

  // ---- 1. Awaiting stage invariants ----
  await runTest("awaiting stage exists and confirmed stage does not", async () => {
    const info = await cdp.eval(`({
      hasAwaiting: !!document.querySelector('#demoStages li[data-stage="awaiting"]'),
      awaitingText: document.querySelector('#demoStages li[data-stage="awaiting"]')?.textContent?.trim() || "",
      hasConfirmed: !!document.querySelector('#demoStages li[data-stage="confirmed"]'),
      allStages: [...document.querySelectorAll("#demoStages li")].map((li) => li.dataset.stage),
    })`);
    assert.equal(info.hasAwaiting, true, "awaiting stage must exist");
    assert.match(info.awaitingText, /Awaiting artist acceptance \+ admin lock/);
    assert.equal(info.hasConfirmed, false, "confirmed stage must not exist");
    assert.deepEqual(info.allStages, ["collecting", "ready", "match", "route", "fee", "awaiting"]);
    return info.awaitingText;
  });

  // ---- 2. Start -> Reject ----
  await runTest("Start -> Reject preserves rejection state past old timers", async () => {
    await click("#demoStartBtn");
    await sleep(1200);
    await click("#demoRejectBtn");
    await sleep(6800);
    const st = await stage();
    const m = await flowMsg();
    assert.equal(st, "match", `expected match stage after Reject, got ${st}`);
    assert.match(m, /reject/i, `expected rejection message to survive, got: ${m}`);
    assert.doesNotMatch(m, /Awaiting artist acceptance/i, "stale awaiting timer overwrote rejection");
    return `stage=${st}`;
  });

  // ---- 3. Start -> Reset ----
  await runTest("Start -> Reset stays collecting at 0/6 past old timers", async () => {
    await click("#demoStartBtn");
    await sleep(1200);
    await click("#demoResetBtn");
    await sleep(6800);
    const st = await stage();
    const m = await flowMsg();
    const dotsOn = await cdp.eval(`document.querySelectorAll("#demoFlowDots i.on").length`);
    const cnt = await cdp.eval(`document.querySelector("#storyCount")?.textContent?.trim() || ""`);
    assert.equal(st, "collecting", `expected collecting after Reset, got ${st}`);
    assert.match(m, /Demo reset/i, `expected reset message, got: ${m}`);
    assert.equal(dotsOn, 0, `expected 0 lit dots, got ${dotsOn}`);
    assert.equal(cnt, "0/6", `expected 0/6 counter, got ${cnt}`);
    return `stage=${st}, dots=${dotsOn}, count=${cnt}`;
  });

  // ---- 4. Double Start ----
  await runTest("Double Start finishes on awaiting stage, never confirmed", async () => {
    await click("#demoStartBtn");
    await sleep(800);
    await click("#demoStartBtn");
    await sleep(8500);
    const st = await stage();
    const m = await flowMsg();
    const dotsOn = await cdp.eval(`document.querySelectorAll("#demoFlowDots i.on").length`);
    assert.equal(st, "awaiting", `expected awaiting after double Start, got ${st}`);
    assert.match(m, /Awaiting artist acceptance \+ admin lock/);
    assert.doesNotMatch(m, /^Confirmed/i);
    assert.equal(dotsOn, 6, `expected 6 lit dots, got ${dotsOn}`);
    return `stage=${st}, dots=${dotsOn}`;
  });

  // ---- 5. Registration draft (save, exclude password, reload restore, clear, expired/legacy) ----
  await runTest("Registration draft saves without password, restores on reload, clears, and expires", async () => {
    await cdp.eval(`localStorage.removeItem("muhurat-register-draft")`);
    await navigate(cdp, `${baseUrl}/#auth-register`);
    const saved = await cdp.eval(`(() => {
      const f = document.querySelector("#registerForm");
      if (!f) throw new Error("Missing #registerForm");
      f.elements.name.value = "Asha Salon Owner";
      f.elements.email.value = "asha.e2e@example.com";
      f.elements.phone.value = "9876543210";
      f.elements.area.value = "Madhapur";
      f.elements.shopName.value = "Asha Bridal Studio";
      f.elements.proofLink.value = "https://www.instagram.com/ashastudio";
      f.elements.dayRate.value = "7500";
      f.elements.password.value = "SuperSecretPwd99";
      const btns = [...f.querySelectorAll("button")];
      const saveBtn = btns.find((b) => /Save draft on this device/i.test(b.textContent));
      if (!saveBtn) throw new Error("Missing Save draft button");
      saveBtn.click();
      return {
        raw: localStorage.getItem("muhurat-register-draft"),
        status: f.querySelector(".draft-status")?.textContent || "",
      };
    })()`);
    assert.ok(saved.raw, "draft must be written to localStorage");
    assert.doesNotMatch(saved.raw, /SuperSecretPwd99/, "password must NEVER be stored in draft");
    const parsed = JSON.parse(saved.raw);
    assert.equal(parsed.data.password, undefined, "password key must be absent");
    assert.equal(parsed.data.name, "Asha Salon Owner");
    assert.equal(parsed.data.dayRate, "7500");
    const ttlDays = (parsed.expiresAt - parsed.savedAt) / (24 * 60 * 60 * 1000);
    assert.ok(ttlDays > 6.9 && ttlDays < 7.1, `expected ~7d TTL, got ${ttlDays}`);
    assert.match(saved.status, /this device only/i);
    assert.match(saved.status, /password not saved/i);

    // Reload and verify restoration with empty password.
    await reload(cdp);
    const restored = await cdp.eval(`(() => {
      const f = document.querySelector("#registerForm");
      return {
        name: f.elements.name.value,
        email: f.elements.email.value,
        phone: f.elements.phone.value,
        area: f.elements.area.value,
        shopName: f.elements.shopName.value,
        proofLink: f.elements.proofLink.value,
        dayRate: f.elements.dayRate.value,
        password: f.elements.password.value,
      };
    })()`);
    assert.equal(restored.name, "Asha Salon Owner");
    assert.equal(restored.email, "asha.e2e@example.com");
    assert.equal(restored.phone, "9876543210");
    assert.equal(restored.area, "Madhapur");
    assert.equal(restored.shopName, "Asha Bridal Studio");
    assert.equal(restored.proofLink, "https://www.instagram.com/ashastudio");
    assert.equal(restored.dayRate, "7500");
    assert.equal(restored.password, "", "password input must stay empty after restore");

    // Clear saved draft.
    const cleared = await cdp.eval(`(() => {
      const f = document.querySelector("#registerForm");
      const clearBtn = [...f.querySelectorAll("button")].find((b) => /Clear saved draft/i.test(b.textContent));
      if (!clearBtn) throw new Error("Missing Clear saved draft button");
      clearBtn.click();
      return { raw: localStorage.getItem("muhurat-register-draft"), status: f.querySelector(".draft-status")?.textContent || "" };
    })()`);
    assert.equal(cleared.raw, null, "draft must be removed from localStorage");
    assert.match(cleared.status, /cleared/i);

    // Legacy draft without expiresAt must be auto-cleared on load.
    await cdp.eval(`localStorage.setItem("muhurat-register-draft", JSON.stringify({ data: { name: "Legacy User" } }))`);
    await reload(cdp);
    const legacy = await cdp.eval(`({
      raw: localStorage.getItem("muhurat-register-draft"),
      name: document.querySelector("#registerForm")?.elements.name.value || "",
      status: document.querySelector("#registerForm .draft-status")?.textContent || "",
    })`);
    assert.equal(legacy.raw, null, "legacy draft without expiresAt must be removed");
    assert.notEqual(legacy.name, "Legacy User");
    assert.match(legacy.status, /expired/i);

    // Expired draft must be auto-cleared on load.
    await cdp.eval(`localStorage.setItem("muhurat-register-draft", JSON.stringify({ savedAt: 1, expiresAt: Date.now() - 5000, data: { name: "Expired User" } }))`);
    await reload(cdp);
    const expired = await cdp.eval(`({
      raw: localStorage.getItem("muhurat-register-draft"),
      name: document.querySelector("#registerForm")?.elements.name.value || "",
      status: document.querySelector("#registerForm .draft-status")?.textContent || "",
    })`);
    assert.equal(expired.raw, null, "expired draft must be removed");
    assert.notEqual(expired.name, "Expired User");
    assert.match(expired.status, /expired/i);
    return "save/restore/no-password/clear/legacy/expired OK";
  });

  // ---- 6. Salon / Artist / Admin desktop (1280x900) & mobile (390x844) ----
  const viewTelemetry = [];
  for (const vp of [
    { label: "desktop", width: 1280, height: 900, mobile: false },
    { label: "mobile", width: 390, height: 844, mobile: true },
  ]) {
    await setViewport(cdp, vp.width, vp.height, vp.mobile);
    for (const view of ["salon", "artist", "admin"]) {
      await runTest(`View #${view} on ${vp.label} (${vp.width}x${vp.height})`, async () => {
        await navigate(cdp, `${baseUrl}/#${view}`);
        const info = await cdp.eval(`(() => {
          const sec = document.querySelector("#view-${view}");
          const dash = document.querySelector("#${view}Dash");
          const sidebar = dash?.querySelector(".ws-sidebar");
          const menuBtn = dash?.querySelector(".ws-menu-btn");
          const main = dash?.querySelector(".ws-main");
          const next = dash?.querySelector(".ws-next-action");
          const sr = sidebar ? sidebar.getBoundingClientRect() : null;
          const mr = menuBtn ? menuBtn.getBoundingClientRect() : null;
          return {
            visible: !!sec && !sec.hidden,
            hasShell: !!(sidebar && main && next),
            sidebarW: sr ? Math.round(sr.width) : 0,
            sidebarX: sr ? Math.round(sr.x) : 0,
            menuBtnVisible: !!(mr && mr.width > 0 && mr.height > 0),
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            cls: Number((window.__e2eCls || 0).toFixed(4)),
            clsEntries: window.__e2eClsEntries || [],
            csp: window.__e2eCsp || [],
          };
        })()`);
        viewTelemetry.push({ view, vp: vp.label, ...info });
        cspViolations.push(...info.csp.map((v) => ({ view: `${vp.label}-${view}`, ...v })));
        assert.equal(info.visible, true, `#view-${view} should be visible`);
        assert.equal(info.hasShell, true, `#${view}Dash workspace shell missing`);
        if (vp.mobile) {
          assert.equal(info.menuBtnVisible, true, `mobile menu button must be visible in #${view}`);
          // Open and close drawer
          const drawerCheck = await cdp.eval(`(() => {
            const dash = document.querySelector("#${view}Dash");
            const btn = dash.querySelector(".ws-menu-btn");
            btn.click();
            const opened = dash.classList.contains("drawer-open") && btn.getAttribute("aria-expanded") === "true";
            const scrim = document.querySelector(".ws-scrim");
            const hasScrim = !!scrim;
            if (scrim) scrim.click();
            const closed = !dash.classList.contains("drawer-open");
            return { opened, hasScrim, closed };
          })()`);
          assert.equal(drawerCheck.opened, true, `mobile drawer did not open in #${view}`);
          assert.equal(drawerCheck.hasScrim, true, `mobile scrim missing in #${view}`);
          assert.equal(drawerCheck.closed, true, `mobile scrim click did not close drawer in #${view}`);
        } else {
          assert.ok(info.sidebarW >= 200 && info.sidebarX >= 0, `desktop sidebar invalid: w=${info.sidebarW}, x=${info.sidebarX}`);
        }
        assert.ok(info.overflow <= 1, `horizontal overflow on ${vp.label} #${view}: scrollWidth=${info.scrollWidth} > innerWidth=${info.innerWidth}`);
        return `shell OK, overflow=${info.overflow}px, cls=${info.cls}`;
      });
    }
  }

  // ---- 7. Demo Salon & Demo Artist role switching ----
  await setViewport(cdp, 1280, 900, false);
  await runTest("Demo Salon and Demo Artist role switching isolated + exit", async () => {
    await navigate(cdp, `${baseUrl}/`);
    await click('[data-demo-role="salon"]');
    await sleep(600);
    const salonState = await cdp.eval(`({
      authState: document.body.dataset.authState,
      role: document.body.dataset.role,
      bannerVisible: !document.querySelector("#demoAccountBanner")?.hidden,
      viewVisible: !document.querySelector("#view-salon")?.hidden,
    })`);
    assert.equal(salonState.authState, "demo");
    assert.equal(salonState.role, "salon");
    assert.equal(salonState.bannerVisible, true);
    assert.equal(salonState.viewVisible, true);

    await navigate(cdp, `${baseUrl}/`);
    await click('[data-demo-role="artist"]');
    await sleep(600);
    const artistState = await cdp.eval(`({
      authState: document.body.dataset.authState,
      role: document.body.dataset.role,
      bannerVisible: !document.querySelector("#demoAccountBanner")?.hidden,
      viewVisible: !document.querySelector("#view-artist")?.hidden,
    })`);
    assert.equal(artistState.authState, "demo");
    assert.equal(artistState.role, "artist");
    assert.equal(artistState.bannerVisible, true);
    assert.equal(artistState.viewVisible, true);

    await click("#exitDemoBtn");
    await sleep(400);
    const exited = await cdp.eval(`({
      authState: document.body.dataset.authState,
      bannerHidden: !!document.querySelector("#demoAccountBanner")?.hidden,
    })`);
    assert.equal(exited.authState, "logged-out");
    assert.equal(exited.bannerHidden, true);
    return "salon->artist->exit OK";
  });

  // ---- 8. Mobile home perf/CLS check ----
  await setViewport(cdp, 390, 844, true);
  await navigate(cdp, `${baseUrl}/`);
  const mobilePerf = await cdp.eval(`({
    cls: Number((window.__e2eCls || 0).toFixed(4)),
    clsEntries: window.__e2eClsEntries,
    lcp: window.__e2eLcp,
    fcp: window.__e2eFcp,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  })`);

  // ---- 9. Check no uncaught JS page errors ----
  await runTest("No uncaught page errors during E2E suite", async () => {
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(" | ")}`);
    return "0 page errors";
  });

  console.log("\n=== E2E TELEMETRY ===");
  console.log(JSON.stringify({
    chromePath,
    desktopPerf,
    mobilePerf,
    viewTelemetry: viewTelemetry.map(({ csp, ...r }) => r),
    cspViolationCount: cspViolations.length,
    cspViolations: cspViolations.slice(0, 10),
    consoleErrorCount: consoleErrors.length,
    consoleErrors: consoleErrors.slice(0, 10),
  }, null, 2));

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\nE2E SUMMARY: ${passed}/${results.length} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
} finally {
  if (cdp) await cdp.close();
  if (chromeProc) try { chromeProc.kill(); } catch {}
  server.closeAllConnections?.();
  server.close();
  try { rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}
