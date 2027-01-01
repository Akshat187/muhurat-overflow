// Isolated backup restore test: verifies checksum and restores into memory.
// Usage: node scripts/restore-backup-check.mjs path/to/backup.json
// Touches no AWS/production data.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { restoreStore, serializeStore } from "../src/persistence.js";
import { ensureAuthStore } from "../src/auth.js";
import { ensureProductionStore, monitoring } from "../src/production.js";
const file = process.argv[2];
if (!file) { console.error("Usage: node scripts/restore-backup-check.mjs backup.json"); process.exit(2); }
const backup = JSON.parse(await readFile(file, "utf8"));
if (backup.format !== "muhurat-overflow-backup-v1") throw new Error("Unknown backup format");
const checksum = createHash("sha256").update(String(backup.snapshot)).digest("hex");
if (checksum !== backup.checksumSha256) throw new Error("Checksum mismatch — backup corrupted/tampered");
const store = ensureProductionStore(ensureAuthStore(restoreStore(backup.snapshot)));
const counts = { users: store.users.size, vendors: store.vendors.size, pools: store.pools.size,
  payments: store.payments.length, payouts: store.payouts.length, refunds: store.refunds.length,
  notifications: store.notifications.length, audit: store.audit.length, waitlist: (store.waitlist || []).length };
// Headline counts are mandatory and exact — missing/invalid counts fail.
if (!backup.counts || typeof backup.counts !== "object" || Array.isArray(backup.counts) ||
    Object.keys(backup.counts).some((k) => !(k in counts)))
  throw new Error("Backup counts missing or invalid");
if (backup.waitlistExport) {
  if (!Number.isInteger(backup.waitlistExport.count) || !Array.isArray(backup.waitlistExport.rows) ||
      backup.waitlistExport.count !== backup.waitlistExport.rows.length)
    throw new Error("Backup waitlistExport count/rows mismatch");
  counts.waitlist = backup.waitlistExport.count;
}
for (const [k, v] of Object.entries(counts)) {
  if (!Number.isInteger(backup.counts[k]) || backup.counts[k] < 0)
    throw new Error(`Backup count ${k} is required as a non-negative integer`);
  if (backup.counts[k] !== v) throw new Error(`Count mismatch ${k}: backup ${backup.counts[k]} restored ${v}`);
}
// Round-trip must serialize without error.
JSON.parse(serializeStore(store));
console.log(JSON.stringify({ ok: true, isolated: true, exportedAt: backup.exportedAt, counts,
  monitoringOk: monitoring(store).ok }, null, 2));
