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
for (const [k, v] of Object.entries(counts))
  if (backup.counts?.[k] !== undefined && backup.counts[k] !== v) throw new Error(`Count mismatch ${k}: backup ${backup.counts[k]} restored ${v}`);
// Round-trip must serialize without error.
JSON.parse(serializeStore(store));
console.log(JSON.stringify({ ok: true, isolated: true, exportedAt: backup.exportedAt, counts,
  monitoringOk: monitoring(store).ok }, null, 2));
