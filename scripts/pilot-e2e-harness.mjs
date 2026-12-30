// Step 9 — supervised pilot evidence harness (LOCAL ONLY).
// Runs the full pool journey on labelled demo data + a last-seat
// concurrency race, and prints a JSON report. This is NOT real pilot
// evidence: no real salon, booking, artist or payment is involved.
// Real evidence stays PENDING until a supervised Hyderabad pilot run is
// recorded in docs/pilot-evidence-checklist.md by a human.
import { createApi, DEMO_DATE } from "../src/api.js";
import { createHandler } from "../src/lambda.js";

export async function runPilotHarness() {
  const checks = [];
  const check = (name, ok, detail = "") => {
    checks.push({ name, ok: Boolean(ok), detail });
    if (!ok) throw new Error(`harness check failed: ${name} ${detail}`);
  };

  // 1) Supervised E2E on labelled demo pool (simulation only).
  const api = createApi({ mode: "test" });
  const poolId = api.state().pools[0].id;
  check("seed_collecting_4_of_6", api.state().pools[0].routeState === "collecting");
  api.handle("POST", "/api/bookings", { vendorId: "demo-salon-c", date: DEMO_DATE,
    area: "Sector 12", category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 });
  check("pool_6_of_6_artist_invited", api.state().pools[0].routeState === "invited");
  api.handle("POST", "/api/reject", { poolId, artistId: "priya" });
  check("reject_backup_invited_fee_approval",
    api.state().pools[0].routeState === "backup_invited" &&
    api.state().pools[0].assignment.feeApprovalRequired === true);
  api.handle("POST", "/api/accept", { poolId, artistId: "neha" });
  check("accept_pending_fee_not_confirmed",
    api.state().pools[0].routeState === "accepted_pending_fee_approval");
  api.handle("POST", "/api/approve-fee", { poolId });
  check("fee_approved_route_confirmed", api.state().pools[0].routeState === "confirmed");
  const pay = api.handle("POST", "/api/pay-simulation", { poolId, vendorId: "demo-salon-a" });
  check("payment_simulation_only_labelled",
    pay.body.assignment.payments.find((x) => x.vendorId === "demo-salon-a")?.lifecycleState === "simulation_paid");

  // 2) Concurrency: two last-seat requests race; exactly one wins, 6/6 once.
  let saved = null;
  const persistence = {
    async load() { return saved; },
    async save(payload, expectedVersion) {
      const current = saved ? saved.version : null;
      if (current !== expectedVersion) {
        const e = new Error("conflict"); e.name = "ConditionalCheckFailedException"; throw e;
      }
      saved = { payload, version: expectedVersion === null ? 1 : expectedVersion + 1 };
    },
  };
  const event = (body) => ({ rawPath: "/api/bookings",
    requestContext: { http: { method: "POST" } },
    headers: { "x-demo-session": "11111111-1111-4111-8111-111111111111" },
    body: JSON.stringify(body) });
  const booking = { vendorId: "demo-salon-c", date: DEMO_DATE, area: "Sector 12",
    category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000 };
  const h1 = createHandler({ persistence, invokeBedrock: null });
  const h2 = createHandler({ persistence, invokeBedrock: null });
  await h1({ rawPath: "/api/state", requestContext: { http: { method: "GET" } }, headers: {} });
  const [r1, r2] = await Promise.all([
    h1(event({ ...booking, idempotencyKey: "harness-race-1" })),
    h2(event({ ...booking, idempotencyKey: "harness-race-2" })),
  ]);
  const statuses = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
  check("concurrent_last_seat_one_wins", statuses[0] === 201 && statuses[1] >= 400,
    `statuses=${statuses.join(",")}`);
  const fresh = createHandler({ persistence, invokeBedrock: null });
  const state = JSON.parse((await fresh({ rawPath: "/api/state",
    requestContext: { http: { method: "GET" } }, headers: {} })).body);
  check("capacity_exactly_6_of_6_once",
    state.pools[0].counter === 6 && state.pools[0].triggerCount === 1);

  return {
    harness: "pilot-e2e-harness (local, labelled demo/simulation only)",
    runAt: new Date().toISOString(),
    checks,
    allPassed: checks.every((c) => c.ok),
    // Honest evidence status: a local harness pass is not pilot evidence.
    evidenceStatus: "PENDING_REAL_SUPERVISED_PILOT",
    realPilotEvidence: null,
    limits: [
      "No real salon, artist, booking or payment was involved in this run.",
      "Payment above is simulation only; manual UPI needs a real supervised run.",
      "Razorpay/SMS/WhatsApp/Bedrock OFF; Mehndi pooling OFF (live:false).",
      "Supervised Hyderabad pilot only — not general production-ready.",
    ],
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runPilotHarness()
    .then((report) => { console.log(JSON.stringify(report, null, 2)); })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
