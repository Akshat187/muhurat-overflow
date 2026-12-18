#!/usr/bin/env node
// Verify a Muhurat deploy package without calling AWS.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2] ? resolve(process.argv[2]) : null;
if (!root) { console.error("Usage: verify-deploy-package.mjs <package-dir>"); process.exit(2); }
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  if (!ok) throw new Error(`FAILED: ${name} ${detail}`);
};
const read = (rel) => readFileSync(join(root, rel), "utf8");
const zipList = (rel) => execFileSync("unzip", ["-Z1", join(root, rel)], { encoding: "utf8" })
  .trim().split("\n").filter(Boolean);

for (const rel of [
  "README-DEPLOY.md", "MANIFEST.json", "backend-template.yaml", "deploy-cloudshell.sh",
  "frontend/index.html", "frontend/style.css", "frontend/app.js", "frontend/i18n.js", "frontend/config.js", "frontend/demo-engine.js",
  "lambda/package.json", "lambda/src/lambda.js", "lambda/src/api.js", "lambda/src/rules.js",
  "lambda/src/persistence.js", "amplify-frontend.zip", "lambda.zip",
]) check(`exists ${rel}`, existsSync(join(root, rel)));

const manifest = JSON.parse(read("MANIFEST.json"));
check("manifest region", manifest.region === "ap-south-1");
check("packaging created no AWS resources", manifest.awsResourcesCreatedByPackaging === false);

const template = read("backend-template.yaml");
for (const needle of ["AWS::DynamoDB::Table", "AWS::Serverless::HttpApi", "AWS::Serverless::Function",
  "CodeUri: ./lambda", "Handler: src/lambda.handler", "bedrock:InvokeModel",
  "amazon.nova-micro-v1:0", "ScheduleV2", "PAY_PER_REQUEST", "USE_BEDROCK"])
  check(`template contains ${needle}`, template.includes(needle));

const frontendZip = zipList("amplify-frontend.zip");
check("amplify zip root has index.html", frontendZip.includes("index.html"), frontendZip.join(","));
check("amplify zip has config.js", frontendZip.includes("config.js"));
check("amplify zip has demo-engine.js (judge fallback)", frontendZip.includes("demo-engine.js"));
const lambdaZip = zipList("lambda.zip");
check("lambda zip root has package.json", lambdaZip.includes("package.json"));
check("lambda zip has handler", lambdaZip.includes("src/lambda.js"));

const html = read("frontend/index.html");
check("config loads before app", html.indexOf("config.js") < html.indexOf("app.js"));
check("frontend uses API base", read("frontend/app.js").includes("MUHURAT_API_BASE"));
check("frontend imports demo fallback", read("frontend/app.js").includes('from "./demo-engine.js"'));
check("frontend fallback trigger present", read("frontend/app.js").includes("backendLooksUnreachable"));
const config = read("frontend/config.js");
check("frontend config is empty or https API", /MUHURAT_API_BASE = "(|https:\/\/[^"]+)"/.test(config), config.trim());

// Secret scan over packaged text files (demo phone-like sample data is not a secret).
const secretPattern = /(AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|aws_secret_access_key\s*=|password\s*[:=]\s*["'][^"']+)/i;
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  return entry.isDirectory() ? walk(path) : [path];
});
for (const file of walk(root).filter((f) => /\.(js|json|md|yaml|yml|html|css|sh)$/.test(f))) {
  check(`no secret pattern in ${file.replace(root.replace(/\/$/, "") + "/", "")}`, !secretPattern.test(readFileSync(file, "utf8")));
}

// Extract the Amplify zip and run the in-browser demo fallback from the
// packaged code: judges must finish 4/6 -> 6/6 even with no backend.
{
  const tmp = mkdtempSync(join(tmpdir(), "muhurat-frontend-"));
  try {
    execFileSync("unzip", ["-q", join(root, "amplify-frontend.zip"), "-d", tmp]);
    const { createDemoApi, backendLooksUnreachable } =
      await import(pathToFileURL(join(tmp, "demo-engine.js")).href);
    check("packaged fallback triggers on static 404", backendLooksUnreachable("/api/state", 404, null) === true);
    check("packaged fallback ignores domain 422", backendLooksUnreachable("/api/bookings", 422, { error: "SLOT_FULL" }) === false);
    const demo = createDemoApi();
    check("packaged demo seeds 4/6", demo.handle("GET", "/api/state").body.pools[0].counter === 4);
    const booked = demo.handle("POST", "/api/bookings",
      { vendorId: "demo-salon-c", date: "2026-12-25", area: "Sector 12", slot: "16:00", count: 2, pricePer: 5000, idempotencyKey: "pkg-1" });
    check("packaged demo triggers 6/6", booked.body.triggered === true && booked.body.pool.counter === 6);
    check("packaged demo split", booked.body.pool.assignment.split.every((x) => x.feeShare === 1500 && x.keeps === 8500));
    demo.handle("POST", "/api/reject", { poolId: booked.body.pool.id, artistId: "priya" });
    check("packaged demo backup artist", demo.handle("GET", "/api/state").body.pools[0].assignment.artist.id === "neha");
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

// Extract Lambda zip and run the real handler flow from the packaged code.
const tmp = mkdtempSync(join(tmpdir(), "muhurat-lambda-"));
try {
  execFileSync("unzip", ["-q", join(root, "lambda.zip"), "-d", tmp]);
  const { handler } = await import(pathToFileURL(join(tmp, "src/lambda.js")).href);
  const call = async (method, path, body) => {
    const out = await handler({
      rawPath: path,
      requestContext: { http: { method } },
      headers: {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: out.statusCode, body: JSON.parse(out.body) };
  };
  const health = await call("GET", "/healthz");
  check("packaged Lambda health", health.status === 200 && health.body.ok === true);
  const state = await call("GET", "/api/state");
  check("packaged Lambda seeds 4/6", state.body.pools[0].counter === 4);
  const booked = await call("POST", "/api/bookings", {
    vendorId: "demo-salon-c", date: "2026-12-25", area: "Sector 12",
    category: "party-makeup", slot: "16:00", count: 2, pricePer: 5000,
  });
  check("packaged Lambda triggers 6/6", booked.status === 201 && booked.body.triggered === true);
  check("packaged Lambda split", booked.body.pool.assignment.split.every((x) => x.feeShare === 1500 && x.keeps === 8500));
  const parsed = await call("POST", "/api/parse", { text: "25 Dec 2 extra makeup Sector 12 4pm 5000 each" });
  check("packaged Lambda Hinglish parse fallback", parsed.body.slot === "16:00" && parsed.body.count === 2);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const sizes = ["amplify-frontend.zip", "lambda.zip"].map((rel) =>
  `${rel} ${(statSync(join(root, rel)).size / 1024).toFixed(1)} KiB`);
console.log("# Muhurat Overflow deploy package verification");
console.log("");
console.log(`Result: PASS (${checks.length} checks)`);
console.log(`Artefacts: ${sizes.join(" · ")}`);
console.log("AWS called: no. Credits used: no.");
console.log("");
for (const item of checks) console.log(`- PASS ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
