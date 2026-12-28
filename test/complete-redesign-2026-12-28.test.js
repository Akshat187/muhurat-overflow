import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi } from "../src/api.js";
import { createHandler } from "../src/lambda.js";
import { marshallItem } from "../src/entity-store.js";

const exec = promisify(execFile);
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("complete redesign: palette, typography, hero, demo journey, varied photos, clean login, 4-step wizard", () => {
  const html = read("../public/index.html");
  const css = read("../public/redesign.css");
  const js = read("../public/redesign.js");
  const app = read("../public/app.js");

  for (const s of [
    "DM+Serif+Display", "Inter",
    "Don't lose bookings on peak wedding dates.",
    "Three nearby salons. Six extra bookings. One shared makeup artist. One coordinated route.",
    "Join Hyderabad Pilot", "Explore Interactive Demo",
    "Salon contribution", "Salon retained", "Artist fee",
    'id="forSalons"', 'id="forArtists"', 'id="pubMenuBtn"',
    'src="assets/salon.webp"', 'src="assets/kit.webp"', 'src="assets/party.webp"',
    'src="assets/salon-a.webp"', 'src="assets/artist-makeup.webp"',
    "fonts.googleapis.com", "fonts.gstatic.com",
  ]) {
    assert.ok(html.includes(s), `index.html missing: ${s}`);
  }
  // Salon dayRate is optional in HTML & JS (null instead of 0).
  assert.doesNotMatch(html, /name="dayRate"[^>]*required/);
  assert.match(app, /body\.dayRate = rawRate === "" \? null : Number\(rawRate\);/);
  // Clean CSS tokens, hidden OTP noise, forest green trust, 44px mobile lang buttons.
  for (const tok of ["#5B0F1D", "#54252F", "#FFF8EE", "#F7F1E9", "#C99A3C", "#1E5631", "DM Serif Display", "#otpComingSoon{display:none!important}", "min-width:44px;min-height:44px"]) {
    assert.ok(css.includes(tok), `redesign.css missing: ${tok}`);
  }
  // Wizard separates salon vs artist fields and shows inline field errors + explanations.
  for (const s of ["ARTIST_ONLY", "FIELD_HINTS", "syncWizardRole", "field-error", "field-help", "pubMenuBtn"]) {
    assert.ok(js.includes(s), `redesign.js missing: ${s}`);
  }
});

test("backup export includes waitlist safely (no phoneHash, redacted masks PII, restore check stays valid)", async () => {
  const api = createApi();
  const joined = api.handle("POST", "/api/waitlist", {
    categoryId: "mehndi", name: "Ananya Rao", email: "ananya@secret.in", phone: "9876543210", consent: true,
  });
  assert.equal(joined.status, 201);
  const admin = api.handle("POST", "/api/auth/register", {
    role: "admin", name: "Backup Admin", email: "ba@example.in", phone: "9811100001",
    area: "Banjara Hills", password: "password1234",
  });
  const auth = { authorization: `Bearer ${admin.body.token}` };

  const full = api.handle("GET", "/api/admin/backup", {}, auth);
  assert.equal(full.status, 200);
  assert.equal(full.body.waitlistExport.included, true);
  assert.equal(full.body.waitlistExport.outsideSnapshotManifest, true);
  assert.equal(full.body.waitlistExport.count, 1);
  assert.equal(full.body.counts.waitlist, 1);
  assert.equal(full.body.waitlistExport.rows[0].phoneLast4, "3210");
  assert.ok(!JSON.stringify(full.body.waitlistExport).includes("9876543210"));
  assert.ok(!JSON.stringify(full.body.waitlistExport).includes("phoneHash"));

  // Restore drill still validates snapshot checksum & counts cleanly.
  const dir = await mkdtemp(join(tmpdir(), "muhurat-wl-bak-"));
  const file = join(dir, "full.json");
  await writeFile(file, JSON.stringify(full.body));
  const script = fileURLToPath(new URL("../scripts/restore-backup-check.mjs", import.meta.url));
  const { stdout } = await exec(process.execPath, [script, file]);
  assert.equal(JSON.parse(stdout).ok, true);

  // Redacted export masks waitlist PII too.
  const red = api.handle("GET", "/api/admin/backup?redact=1", {}, auth);
  assert.equal(red.status, 200);
  assert.equal(red.body.waitlistExport.count, 1);
  const row = red.body.waitlistExport.rows[0];
  assert.equal(row.name, "[redacted]");
  assert.equal(row.phoneLast4, "••••");
  assert.ok(!JSON.stringify(red.body).includes("ananya@secret.in"));
  assert.ok(!JSON.stringify(red.body).includes("Ananya Rao"));

  // Lambda DynamoDB path also attaches WAITLIST# rows to backup export without mutating manifest.
  const snapshot = api.snapshot();
  const fakeSdk = { QueryCommand: class { constructor(p) { this.params = p; } } };
  const fakeDb = {
    async send(cmd) {
      const pk = cmd.params.ExpressionAttributeValues[":pk"].S;
      if (pk === "WAITLIST#mehndi") {
        return { Items: [marshallItem({ PK: pk, SK: "LEAD#1", id: "1", categoryId: "mehndi", name: "Live Lead", email: "live@secret.in", phoneHash: "deadbeef", phoneLast4: "4455", status: "NEW", createdAt: "2026-12-28T01:00:00Z" })] };
      }
      return { Items: [] };
    },
  };
  const h = createHandler({
    persistenceFor: () => ({ async load() { return { payload: snapshot, version: 1 }; }, async loadEntities() { return null; }, async save() {} }),
    waitlistDb: { sdk: fakeSdk, db: fakeDb },
    env: { TABLE_NAME: "MuhuratOverflow", STORAGE_MODE: "snapshot" },
  });
  const lRes = await h({ requestContext: { http: { method: "GET" } }, rawPath: "/api/admin/backup", rawQueryString: "redact=1", headers: auth });
  assert.equal(lRes.statusCode, 200);
  const parsed = JSON.parse(lRes.body);
  assert.equal(parsed.waitlistExport.included, true);
  assert.equal(parsed.waitlistExport.count, 1);
  assert.equal(parsed.waitlistExport.rows[0].name, "[redacted]");
  assert.ok(!lRes.body.includes("deadbeef") && !lRes.body.includes("live@secret.in"));
});
