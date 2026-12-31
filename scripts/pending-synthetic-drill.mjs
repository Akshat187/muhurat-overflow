// Synthetic-only pending drill: local restore + manual UPI. No network,
// no AWS, no real payment, no outreach. Run: node scripts/pending-synthetic-drill.mjs
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createApi, DEMO_DATE } from "../src/api.js";
import { CATEGORY_REGISTRY } from "../src/categories.js";
import { serializeStore } from "../src/persistence.js";
import { createIndependentBackup, submitManualUpiProof, reviewManualUpiProof } from "../src/production.js";
import { createRazorpayOrder, sendOtpSms } from "../src/providers.js";
import { addBooking, approveRevisedFee, commitShare, respondAssignment } from "../src/rules.js";

const exec = promisify(execFile);
const results = [];
const check = (id, ok, detail) => results.push({ id, ok: !!ok, detail });

const api = createApi();
const env = { MANUAL_UPI_ID: "test-pilot@upi", MANUAL_UPI_PAYEE_NAME: "Muhurat Test Only" };
const admin = api.handle("POST", "/api/auth/register", {
  role: "admin", name: "Drill Admin", email: "drill@example.in", phone: "9810000099",
  area: "Banjara Hills", password: "password1234",
});
check("setup-admin", admin.status === 201, admin.status);

const poolId = `${DEMO_DATE}|sector 12|party-makeup`;
commitShare(api.store, poolId, "demo-salon-a", { customerConsent: true });
addBooking(api.store, { vendorId: "demo-salon-c", vendor: "Salon C (demo)", date: DEMO_DATE,
  area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 }, "drill-c");
respondAssignment(api.store, poolId, "priya", false);
for (const s of ["demo-salon-a", "demo-salon-b", "demo-salon-c"]) approveRevisedFee(api.store, poolId, s);
respondAssignment(api.store, poolId, "neha", true);

// UPI synthetic: disabled, amount mismatch, valid, duplicate, verify.
let code = "";
try { submitManualUpiProof(api.store, admin.body.user, { poolId, vendorId: "demo-salon-a", amount: 1600, amountPaise: 1600 * 100, utr: "TESTUTR11223344" }, {}, new Date()); }
catch (e) { code = e.code || e.message; }
check("U-01-manual-upi-disabled", /DISABLED/.test(code), code);
code = "";
try { submitManualUpiProof(api.store, admin.body.user, { poolId, vendorId: "demo-salon-a", amount: 1, amountPaise: 1 * 100, utr: "TESTUTR11223344" }, env, new Date()); }
catch (e) { code = e.code || e.message; }
check("U-04-amount-mismatch", /AMOUNT/.test(code), code);
const pay = submitManualUpiProof(api.store, admin.body.user,
  { poolId, vendorId: "demo-salon-a", amount: 1600, amountPaise: 1600 * 100, utr: "TESTUTR11223344" }, env, new Date("2026-12-20T00:00:00Z"));
check("U-08-valid-pending", pay.status === "manual_upi_pending_verification", pay.status);
code = "";
try { submitManualUpiProof(api.store, admin.body.user, { poolId, vendorId: "demo-salon-a", amount: 1600, amountPaise: 1600 * 100, utr: "TESTUTR11223344" }, env, new Date()); }
catch (e) { code = e.code || e.message; }
check("U-09-double-submit-blocked", /PENDING|DUPLICATE/.test(code), code);
const verified = reviewManualUpiProof(api.store, admin.body.user, { paymentId: pay.id, decision: "verify" });
check("U-13-admin-verify", verified.status === "paid_manual_upi" || verified.payment?.status === "paid_manual_upi", verified.status || verified.payment?.status);

// Restore drill local isolated.
const artifact = createIndependentBackup(api.store, serializeStore, new Date("2026-12-20T01:00:00Z"));
const dir = await mkdtemp(join(tmpdir(), "muhurat-drill-"));
const file = join(dir, "backup.json");
await writeFile(file, artifact.content);
const restoreScript = fileURLToPath(new URL("./restore-backup-check.mjs", import.meta.url));
const { stdout } = await exec(process.execPath, [restoreScript, file]);
const restored = JSON.parse(stdout);
check("restore-local-ok", restored.ok && restored.isolated && restored.monitoringOk, restored.counts);
const tampered = JSON.parse(artifact.content);
tampered.snapshot = tampered.snapshot.replace("TESTUTR11223344", "TESTUTR00000000");
await writeFile(file, JSON.stringify(tampered));
let tamperBlocked = false;
try { await exec(process.execPath, [restoreScript, file]); }
catch { tamperBlocked = true; }
check("restore-tamper-fails-closed", tamperBlocked, "checksum");

// Providers OFF + Mehndi OFF (no env keys, fetch must not be called).
const noFetch = async () => { throw new Error("network must not be called"); };
const rz = await createRazorpayOrder({ amountPaise: 100, receipt: "test", env: {}, fetchImpl: noFetch });
check("razorpay-off-labelled", rz.ok === false && rz.status === "provider_disabled", rz.status);
const sms = await sendOtpSms({ phone: "9810000001", code: "000000", env: {}, fetchImpl: noFetch });
check("sms-off-labelled", sms.sent === false && sms.delivery === "provider_not_configured", sms.delivery);
check("mehndi-off", CATEGORY_REGISTRY.mehndi.live === false, "live:false until Akshat enables");

const ok = results.every((r) => r.ok);
console.log(JSON.stringify({ ok, syntheticOnly: true, realPayment: false, network: false, results }, null, 2));
if (!ok) process.exit(1);
