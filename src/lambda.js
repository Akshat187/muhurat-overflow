// AWS Lambda entry point (API Gateway HTTP API + EventBridge Scheduler).
//
// On AWS, state is a versioned snapshot in DynamoDB. Each request loads the
// snapshot, runs the shared deterministic rules, then conditionally saves the
// next version. Bedrock is optional and language-only: invalid/unavailable
// model output falls back to the local Hinglish parser in src/api.js.
import { randomUUID } from "node:crypto";
import { createApi } from "./api.js";
import { audit, authenticate, createSession, publicUser, secretMatches, verifyPassword } from "./auth.js";
import { SnapshotTooLargeError, assertSnapshotWithinLimit } from "./persistence.js";
import { assertManifestSafe } from "./reservation.js";
import { validateWaitlist, waitlistItems, publicWaitlistLead, adminWaitlistLead, WAITLIST_CATEGORY_IDS, WAITLIST_STATUSES, waitlistLockKey } from "./waitlist.js";
import { RuleError } from "./rules.js";
import { entityChecksum, entityItemsToStore, marshallItem, phoneHashOf, storageMode,
  storeToEntityItems, unmarshallItem } from "./entity-store.js";
import { resolveEnvironment } from "./config.js";
import { getDualWriteStatus, hydrateDualWriteStatus, markBackupFailed, markBackupStored, recordDualWriteError, recordDualWriteOk } from "./production.js";

const json = (statusCode, value, headers = {}) => ({
  statusCode,
  headers: {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "strict-transport-security": "max-age=31536000; includeSubDomains",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    "vary": "Origin",
    "access-control-allow-origin": process.env.ALLOWED_ORIGIN || "https://muhurat.amplify.app",
    ...headers,
  },
  body: JSON.stringify(value),
});

// Browser CORS preflight: API Gateway ANY /{proxy+} routes OPTIONS here.
// Answer directly, before any persistence/Bedrock work, so preflight never
// mutates state. Origin stays restricted to the Amplify site.
const corsPreflight = () => ({
  statusCode: 200,
  headers: {
    "cache-control": "no-store",
    "vary": "Origin",
    "access-control-allow-origin": process.env.ALLOWED_ORIGIN || "https://muhurat.amplify.app",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type,idempotency-key,x-demo-session,authorization,x-razorpay-signature",
    "access-control-max-age": "300",
  },
  body: "",
});

export const MUTATING = new Set([
  "/api/auth/register", "/api/auth/login", "/api/auth/logout", "/api/auth/mfa/verify", "/api/auth/mfa/enrol", "/api/auth/mfa/confirm", "/api/auth/mfa/disable", "/api/auth/sessions/revoke-all", "/api/auth/otp/request", "/api/auth/otp/verify", "/api/auth/otp/login", "/api/auth/whatsapp-opt-in", "/api/payments/order", "/api/payments/checkout-verify", "/api/payments/webhook", "/api/payments/refund", "/api/refunds/mark-refunded", "/api/payments/manual-upi/submit", "/api/payments/manual-upi/review", "/api/payouts/mark-paid", "/api/notifications/mark-sent", "/api/notifications/mark-failed", "/api/notifications/retry",
  "/api/admin/claim-production", "/api/admin/recover-production", "/api/admin/waitlist/status", "/api/admin/waitlist/delete", "/api/admin/waitlist/export", "/api/bookings", "/api/bookings/cancel", "/api/pools/cancel", "/api/pools/recover", "/api/assignments/artist-cancel", "/api/seed", "/api/reset",
  "/api/vendors", "/api/waitlist", "/api/enquiries", "/api/city-waitlist", "/api/admin/enquiries/status", "/api/profile/pricing", "/api/profile/commission-terms", "/api/quotes", "/api/quotes/accept", "/api/admin/founding/assign", "/api/admin/commission/record", "/api/admin/commission/adjust", "/api/admin/bookings/complete", "/api/bookings/completion-confirmation", "/api/bookings/lifecycle", "/api/profile/payout-upi", "/api/payments/manual-upi/artist-confirm", "/api/communications/consent", "/api/communications/stop", "/api/support/tickets", "/api/admin/backup/verify", "/api/profile/day-rate", "/api/accept", "/api/reject", "/api/approve-fee", "/api/admin/backup-fee/propose", "/api/commit-share", "/api/pay-simulation", "/api/availability", "/api/jobs/run", "/api/parse",
]);
export const isMutating = (method, path) =>
  method === "POST" && (MUTATING.has(path) ||
    /^\/api\/vendors\/[^/]+\/(approve|reject)$/.test(path) ||
    /^\/api\/admin\/vendors\/[^/]+\/(contact\/reveal|verification)$/.test(path) ||
    /^\/api\/vendors\/[^/]+\/terms\/accept$/.test(path) ||
    /^\/api\/admin\/users\/[^/]+\/status$/.test(path) ||
    /^\/api\/support\/tickets\/[^/]+\/message$/.test(path) ||
    /^\/api\/admin\/support\/tickets\/[^/]+\/status$/.test(path));

export function sanitizeSessionId(v) {
  const s = String(v || "").trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s) ? s : null;
}
export const PRODUCTION_PK = "STATE#production";
export const sessionKey = (v, scope = "demo") => {
  const id = sanitizeSessionId(v);
  return { PK: { S: scope === "production" ? PRODUCTION_PK : (id ? `STATE#demo#${id}` : "STATE#demo") }, SK: { S: "SNAPSHOT" } };
};
// CRITICAL routing: x-demo-session isolates ONLY unauthenticated demo actions.
// Real accounts are one shared production snapshot for every browser. Any
// Authorization header, auth/admin/payment route, vendor application/approval,
// webhook, or scheduler tick therefore ignores x-demo-session completely.
export function chooseSnapshotScope(method, path, headers = {}, body = {}, scheduled = false) {
  const h = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [String(k).toLowerCase(), v]));
  if (scheduled || h.authorization) return "production";
  if (/^\/api\/(auth|admin|payments|payouts|notifications|profile|communications|support)\//.test(path)) return "production";
  if (/^\/api\/vendors\/[^/]+\/(approve|reject)$/.test(path)) return "production";
  if (/^\/api\/vendors\/[^/]+\/terms\/accept$/.test(path)) return "production";
  if (path === "/api/vendors" && method === "POST") return "production"; // real application, admin must see it
  if (path === "/api/vendors/find") return "production";
  if (["/api/waitlist", "/api/enquiries", "/api/city-waitlist", "/api/serviceability", "/api/quotes", "/api/quotes/accept", "/api/bookings/completion-confirmation", "/api/bookings/lifecycle"].includes(path) || path.startsWith("/api/catalog/") || path === "/api/admin/waitlist") return "production";
  // Travel: real-pool access needs production auth; only an explicit demo
  // session may read the labelled demo pool from its isolated snapshot.
  if (path === "/api/travel/match" && !h["x-demo-session"]) return "production";
  const demoVendor = /^demo-/.test(String(body?.vendorId || ""));
  const demoArtist = ["priya", "neha"].includes(String(body?.artistId || ""));
  if (["/api/bookings", "/api/bookings/cancel", "/api/commit-share", "/api/pay-simulation", "/api/approve-fee"].includes(path) && body?.vendorId && !demoVendor) return "production";
  if (["/api/accept", "/api/reject", "/api/availability"].includes(path) && body?.artistId && !demoArtist) return "production";
  return "demo";
}
// Exported for tests: `injected` = { sdk, db } fake DynamoDB client.
export function dynamoPersistence(tableName, sessionId, scope = "demo", injected = null) {
  let clientPromise;
  const client = async () => {
    if (injected) return injected;
    if (!clientPromise) {
      clientPromise = import("@aws-sdk/client-dynamodb").then((sdk) => ({
        sdk,
        db: new sdk.DynamoDBClient({}),
      }));
    }
    return clientPromise;
  };
  const key = sessionKey(sessionId, scope);
  return {
    async load() {
      const { sdk, db } = await client();
      const out = await db.send(new sdk.GetItemCommand({
        TableName: tableName,
        Key: key,
        ConsistentRead: true,
      }));
      if (!out.Item) return null;
      return {
        payload: out.Item.payload.S,
        version: Number(out.Item.version.N),
      };
    },
    async save(payload, expectedVersion) {
      const { sdk, db } = await client();
      const creating = expectedVersion === null || expectedVersion === undefined;
      await db.send(new sdk.PutItemCommand({
        TableName: tableName,
        Item: {
          ...key,
          payload: { S: payload },
          version: { N: String(creating ? 1 : expectedVersion + 1) },
          updatedAt: { S: new Date().toISOString() },
        },
        ConditionExpression: creating
          ? "attribute_not_exists(PK)"
          : "version = :expected",
        ExpressionAttributeValues: creating
          ? undefined
          : { ":expected": { N: String(expectedVersion) } },
      }));
    },
    // Entity V3 storage (STORAGE_MODE=dual|entity, production scope only).
    // Items are proper per-entity rows; a manifest item lists the live key
    // set + version + checksum so load is BatchGet (no table Scan) and
    // deletions are honoured. GSI attributes are on the items for the V3
    // access patterns once GSIs are added to the table with approval.
    async loadEntityManifestMeta() {
      const { sdk, db } = await client();
      const manifestKey = { PK: { S: `ENTITY#${scope}` }, SK: { S: "MANIFEST" } };
      const manifestOut = await db.send(new sdk.GetItemCommand({
        TableName: tableName, Key: manifestKey, ConsistentRead: true }));
      if (!manifestOut.Item) return null;
      const manifest = unmarshallItem(manifestOut.Item);
      return {
        version: Number(manifest.version) || 0,
        snapshotVersion: manifest.snapshotVersion != null ? Number(manifest.snapshotVersion) : null,
      };
    },
    async loadEntities() {
      const { sdk, db } = await client();
      const manifestKey = { PK: { S: `ENTITY#${scope}` }, SK: { S: "MANIFEST" } };
      const manifestOut = await db.send(new sdk.GetItemCommand({
        TableName: tableName, Key: manifestKey, ConsistentRead: true }));
      if (!manifestOut.Item) return null;
      const manifest = unmarshallItem(manifestOut.Item);
      const keys = (manifest.keys || []).map((k) => {
        const [PK, SK] = String(k).split("\n");
        return { PK: { S: PK }, SK: { S: SK } };
      });
      const rawItems = [];
      for (let i = 0; i < keys.length; i += 100) {
        let batch = keys.slice(i, i + 100);
        for (let retry = 0; retry < 5 && batch.length; retry++) {
          const out = await db.send(new sdk.BatchGetItemCommand({
            RequestItems: { [tableName]: { Keys: batch, ConsistentRead: true } } }));
          for (const raw of out.Responses?.[tableName] || []) rawItems.push(unmarshallItem(raw));
          batch = out.UnprocessedKeys?.[tableName]?.Keys || [];
        }
        if (batch.length) throw new Error("Entity BatchGet incomplete after retries");
      }
      if (rawItems.length !== keys.length) {
        // TTL deletes expired SESSION/RATELIMIT rows that manifest still lists.
        const present = new Set(rawItems.map((i) => `${i.PK}\n${i.SK}`));
        const missing = keys.filter((k) => !present.has(`${k.PK.S}\n${k.SK.S}`));
        const onlyExpiring = missing.every((k) => /^(SESSION|RATELIMIT|OTP|IDEMPOTENCY)#/.test(k.PK.S));
        if (!onlyExpiring)
          throw new Error(`Entity manifest lists ${keys.length} items but ${rawItems.length} were readable`);
        console.error("Entity manifest expired rows missing", missing.length);
      }
      // Generation rows carry their logical key; restore it so callers and
      // the checksum only ever see logical items. Legacy rows pass through.
      const items = rawItems.map((item) => {
        if (!item.genId) return item;
        const { genId, origPK, origSK, genSavedAt, ...rest } = item;
        return { ...rest, PK: origPK, SK: origSK };
      });
      if (manifest.checksum && entityChecksum(items) !== manifest.checksum) {
        // gen-v1 checksums were computed before canonical key ordering and
        // cannot match after a real DynamoDB round-trip. Accept a gen-v1
        // manifest only when the generation is provably complete (every
        // listed key readable, same genId); next save writes gen-v2.
        const completeGenV1 = manifest.format === "gen-v1" && manifest.genId &&
          rawItems.length === keys.length &&
          rawItems.every((i) => i.genId === manifest.genId);
        const expiredOnly = rawItems.length !== keys.length;
        if (expiredOnly) {
          // TTL expiry may delete SESSION/RATELIMIT/OTP/IDEMPOTENCY rows,
          // so the aggregate checksum cannot match. Still verify genId and
          // per-item SHA-256 hashes for every present item when recorded.
          if (manifest.genId && rawItems.some((r) => r.genId && r.genId !== manifest.genId))
            throw new Error("Entity manifest checksum mismatch: refusing half-saved state");
          if (manifest.itemHashes && typeof manifest.itemHashes === "object") {
            for (const item of items) {
              const expectedHash = manifest.itemHashes[`${item.PK}\n${item.SK}`];
              if (!expectedHash || entityChecksum([item]) !== expectedHash)
                throw new Error("Entity manifest checksum mismatch: refusing half-saved state");
            }
          }
        } else if (!completeGenV1) {
          throw new Error("Entity manifest checksum mismatch: refusing half-saved state");
        }
      }
      return { items, version: Number(manifest.version) || 0, checksum: manifest.checksum || null };
    },
    // Manifest-atomic save (saving-safety fix, 21 Dec 2026):
    // DynamoDB BatchWrite is not atomic across batches, so writing rows
    // in place before the conditional manifest switch let a crashed or
    // losing save mutate/delete rows the old manifest still pointed at.
    // Now every save writes a fresh, uniquely-keyed generation
    // (SK = GEN#<uuid>#<logical SK>), then switches the manifest with a
    // version condition as the single atomic step. Readers therefore see
    // one complete old or new generation, never a mix. Old/loser/orphan
    // generation rows are deleted best-effort after the switch/failure;
    // anything left behind is unreferenced by the manifest and ignored.
    async saveEntities(items, expectedVersion, meta = {}) {
      assertManifestSafe(items);
      const logicalKeys = items.map((i) => `${i.PK}\n${i.SK}`);
      if (new Set(logicalKeys).size !== logicalKeys.length)
        throw new Error("Entity save contains duplicate item keys");
      // Per-item canonical hashes let loadEntities still verify every live
      // row strictly when TTL deletes expired SESSION/RATELIMIT/OTP rows.
      const itemHashes = Object.fromEntries(items.map((item) => [`${item.PK}\n${item.SK}`, entityChecksum([item])]));
      const { sdk, db } = await client();
      const manifestKey = { PK: { S: `ENTITY#${scope}` }, SK: { S: "MANIFEST" } };
      const current = await db.send(new sdk.GetItemCommand({
        TableName: tableName, Key: manifestKey, ConsistentRead: true }));
      const currentVersion = current.Item ? Number(current.Item.version.N) : null;
      const expected = expectedVersion === undefined ? null : expectedVersion;
      if (currentVersion !== expected) {
        const e = new Error("Entity manifest version conflict");
        e.name = "ConditionalCheckFailedException"; throw e;
      }
      const oldKeys = current.Item
        ? (unmarshallItem(current.Item).keys || []).map(String) : [];
      const genId = randomUUID();
      const genSavedAt = new Date().toISOString();
      const genItems = items.map((item) => ({ ...item, genId, genSavedAt,
        origPK: item.PK, origSK: item.SK, SK: `GEN#${genId}#${item.SK}` }));
      const newKeys = genItems.map((i) => `${i.PK}\n${i.SK}`);
      const batchWrite = async (requests) => {
        for (let i = 0; i < requests.length; i += 25) {
          let batch = requests.slice(i, i + 25);
          for (let retry = 0; retry < 5 && batch.length; retry++) {
            const out = await db.send(new sdk.BatchWriteItemCommand({
              RequestItems: { [tableName]: batch } }));
            batch = out.UnprocessedItems?.[tableName] || [];
          }
          if (batch.length) throw new Error("Entity BatchWrite incomplete after retries");
        }
      };
      const deleteKeys = async (keys) => {
        // Best-effort cleanup only: correctness never depends on it.
        try {
          await batchWrite(keys.map((k) => {
            const [PK, SK] = k.split("\n");
            return { DeleteRequest: { Key: { PK: { S: PK }, SK: { S: SK } } } };
          }));
        } catch { /* unreferenced rows are ignored on load */ }
      };
      try {
        await batchWrite(genItems.map((item) => ({ PutRequest: { Item: marshallItem(item) } })));
      } catch (error) {
        await deleteKeys(newKeys);
        throw error;
      }
      const creating = expected === null;
      try {
        await db.send(new sdk.PutItemCommand({
          TableName: tableName,
          Item: marshallItem({ PK: `ENTITY#${scope}`, SK: "MANIFEST",
            entityType: "ENTITY_MANIFEST", format: "gen-v2", genId,
            version: creating ? 1 : expected + 1,
            ...(meta?.snapshotVersion != null ? { snapshotVersion: Number(meta.snapshotVersion) } : {}),
            checksum: entityChecksum(items), itemHashes, itemCount: items.length,
            keys: newKeys, updatedAt: new Date().toISOString() }),
          ConditionExpression: creating ? "attribute_not_exists(PK)" : "version = :expected",
          ExpressionAttributeValues: creating ? undefined
            : { ":expected": { N: String(expected) } },
        }));
      } catch (error) {
        // Lost the race or switch failed: our generation was never
        // referenced, so the winner/old state is untouched. Clean up.
        await deleteKeys(newKeys);
        throw error;
      }
      // Switch committed. Deletions are honoured by absence from the new
      // manifest; removing the old generation is cleanup only.
      await deleteKeys(oldKeys.filter((k) => !newKeys.includes(k)));
      return { version: creating ? 1 : expected + 1, itemCount: items.length };
    },
    // Orphan sweep: delete generation rows no manifest references and
    // older than maxAgeMs (in-flight saves are never touched). Scan is
    // acceptable at pilot table size; run from the hourly scheduled job.
    async sweepOrphanGenerations(maxAgeMs = 3600000, now = Date.now()) {
      const { sdk, db } = await client();
      const manifestKey = { PK: { S: `ENTITY#${scope}` }, SK: { S: "MANIFEST" } };
      const manifestOut = await db.send(new sdk.GetItemCommand({
        TableName: tableName, Key: manifestKey, ConsistentRead: true }));
      if (!manifestOut.Item) return { scanned: 0, deleted: 0, skipped: "no-manifest" };
      const live = new Set((unmarshallItem(manifestOut.Item).keys || []).map(String));
      const orphans = []; let scanned = 0, startKey;
      do {
        const out = await db.send(new sdk.ScanCommand({ TableName: tableName,
          ConsistentRead: true,
          FilterExpression: "begins_with(SK, :gen)",
          ExpressionAttributeValues: { ":gen": { S: "GEN#" } },
          ProjectionExpression: "PK, SK, genSavedAt",
          ExclusiveStartKey: startKey }));
        for (const raw of out.Items || []) {
          scanned++;
          const row = unmarshallItem(raw);
          const key = `${row.PK}\n${row.SK}`;
          const savedAt = row.genSavedAt ? Date.parse(row.genSavedAt) : NaN;
          if (!live.has(key) && Number.isFinite(savedAt) && now - savedAt > maxAgeMs)
            orphans.push(key);
        }
        startKey = out.LastEvaluatedKey;
      } while (startKey);
      for (let i = 0; i < orphans.length; i += 25) {
        let batch = orphans.slice(i, i + 25).map((k) => {
          const [PK, SK] = k.split("\n");
          return { DeleteRequest: { Key: { PK: { S: PK }, SK: { S: SK } } } };
        });
        for (let retry = 0; retry < 5 && batch.length; retry++) {
          const out = await db.send(new sdk.BatchWriteItemCommand({
            RequestItems: { [tableName]: batch } }));
          batch = out.UnprocessedItems?.[tableName] || [];
        }
        if (batch.length) throw new Error("Orphan sweep BatchWrite incomplete after retries");
      }
      return { scanned, deleted: orphans.length };
    },
    // Independent backup artifact: separate S3 object when BACKUP_BUCKET is
    // configured, otherwise a separate DynamoDB item (BACKUP#<scope>) that
    // is never part of, or overwritten by, the main STATE snapshot item.
    async saveBackup(artifact) {
      if (!artifact?.content || !artifact?.fileName) throw new Error("backup artifact missing");
      if (process.env.BACKUP_BUCKET && scope === "production") {
        const sdk = await import("@aws-sdk/client-s3");
        const s3 = new sdk.S3Client({});
        const key = `backups/${artifact.fileName}`;
        await s3.send(new sdk.PutObjectCommand({ Bucket: process.env.BACKUP_BUCKET, Key: key,
          Body: artifact.content, ContentType: "application/json",
          Metadata: { checksumSha256: artifact.checksumSha256 } }));
        return `s3://${process.env.BACKUP_BUCKET}/${key}`;
      }
      const { sdk, db } = await client();
      const pk = `BACKUP#${scope}`;
      await db.send(new sdk.PutItemCommand({
        TableName: tableName,
        Item: {
          PK: { S: pk }, SK: { S: artifact.fileName },
          payload: { S: artifact.content },
          checksumSha256: { S: artifact.checksumSha256 },
          bytes: { N: String(artifact.bytes) },
          counts: { S: JSON.stringify(artifact.counts) },
          createdAt: { S: new Date().toISOString() },
          expiresAt: { N: String(Math.floor(Date.now() / 1000) + 30 * 86400) },
        },
      }));
      return `dynamodb://${tableName}/${pk}/${artifact.fileName}`;
    },
    // Persistent dual-write health item in the existing table (no extra AWS
    // resources or IAM). Read/written only when STORAGE_MODE=dual so current
    // snapshot mode incurs zero extra DynamoDB calls ($0/mo).
    async loadDualWriteStatus() {
      const { sdk, db } = await client();
      const out = await db.send(new sdk.GetItemCommand({
        TableName: tableName,
        Key: { PK: { S: `HEALTH#${scope}` }, SK: { S: "DUALWRITE" } },
        ConsistentRead: true,
      }));
      if (!out.Item) return null;
      const row = unmarshallItem(out.Item);
      return {
        ok: row.ok !== false,
        failures: Math.max(0, Number(row.failures) || 0),
        lastError: row.lastError || null,
        lastErrorAt: row.lastErrorAt || null,
        lastOkAt: row.lastOkAt || null,
        persisted: true,
        storage: "dynamodb-health-item",
      };
    },
    async saveDualWriteStatus(status) {
      const { sdk, db } = await client();
      const item = {
        PK: `HEALTH#${scope}`,
        SK: "DUALWRITE",
        entityType: "DUAL_WRITE_HEALTH",
        ok: status.ok !== false,
        failures: Math.max(0, Number(status.failures) || 0),
        lastError: status.lastError ? String(status.lastError).slice(0, 80) : null,
        lastErrorAt: status.lastErrorAt || null,
        lastOkAt: status.lastOkAt || null,
        updatedAt: new Date().toISOString(),
      };
      await db.send(new sdk.PutItemCommand({ TableName: tableName, Item: marshallItem(item) }));
      return { ...item, persisted: true, storage: "dynamodb-health-item" };
    },
  };
}

async function bedrockModelOutput(text) {
  const { BedrockRuntimeClient, InvokeModelCommand } = await import("@aws-sdk/client-bedrock-runtime");
  const client = new BedrockRuntimeClient({});
  const prompt = [
    "Extract one party-makeup booking from this Hinglish/Hindi/English text.",
    "Return ONLY one JSON object, no markdown, with exactly these keys:",
    "date (YYYY-MM-DD or null), category (party-makeup or null), count (1, 2, or null),",
    "slot (10:00, 13:00, 16:00, or null), area (string or null),",
    "pricePer (number or null), confidence (0 to 1).",
    "Never calculate money, fees, assignments, or vendor status.",
    `Text: ${String(text || "").slice(0, 500)}`,
  ].join("\n");
  const out = await client.send(new InvokeModelCommand({
    modelId: process.env.BEDROCK_MODEL_ID || "amazon.nova-micro-v1:0",
    contentType: "application/json",
    accept: "application/json",
    body: JSON.stringify({
      messages: [{ role: "user", content: [{ text: prompt }] }],
      inferenceConfig: { maxTokens: 220, temperature: 0 },
    }),
  }));
  const decoded = JSON.parse(new TextDecoder().decode(out.body));
  return decoded.output?.message?.content?.map((part) => part.text || "").join("") || "";
}

async function queryWaitlistRows(sdk, db, tableName) {
  const pages = await Promise.all(WAITLIST_CATEGORY_IDS.map(async (categoryId) => {
    const rows = [];
    let startKey;
    do {
      const params = {
        TableName: tableName,
        ConsistentRead: true,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
        ExpressionAttributeValues: { ":pk": { S: `WAITLIST#${categoryId}` }, ":sk": { S: "LEAD#" } },
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      };
      const out = await db.send(new sdk.QueryCommand(params));
      for (const raw of out.Items || []) rows.push(adminWaitlistLead(unmarshallItem(raw)));
      startKey = out.LastEvaluatedKey;
    } while (startKey);
    return rows;
  }));
  const leads = pages.flat();
  leads.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return leads;
}
async function resolveWaitlistDb(options) {
  if (options.waitlistDb) return options.waitlistDb;
  const sdk = await import("@aws-sdk/client-dynamodb");
  if (!globalThis.__muhuratWaitlistDb) globalThis.__muhuratWaitlistDb = new sdk.DynamoDBClient({});
  return { sdk, db: globalThis.__muhuratWaitlistDb };
}
export function createHandler(options = {}) {
  const useDynamo = process.env.TABLE_NAME && process.env.DISABLE_DYNAMODB !== "1";
  const env = options.env || process.env;
  let dualWriteHydratedAt = 0;
  const persistenceFor = (scope, sessionId) => options.persistenceFor ? options.persistenceFor(scope, sessionId) :
    (options.persistence ?? (useDynamo ? dynamoPersistence(process.env.TABLE_NAME, sessionId, scope) : null));
  const invokeBedrock = options.invokeBedrock ??
    (process.env.USE_BEDROCK === "1" ? bedrockModelOutput : null);
  const memoryApi = (options.persistence || options.persistenceFor || useDynamo) ? null : createApi({ mode: "aws-lambda-memory", env, fetch: options.fetch, kms: options.kms||globalThis.__muhuratKms||null, kmsKeyId: process.env.CONTACT_KMS_KEY_ID||"alias/muhurat-contact-vault", hmacSecret: options.hmacSecret||null, hmacKeyId: process.env.CONTACT_HMAC_KEY_ID||null });

  async function claimProductionAdmin(headers, body) {
    const environment = resolveEnvironment(env);
    if (environment.explicit && environment.valid && environment.name === "production")
      return json(403, { error: "ADMIN_BOOTSTRAP_DISABLED", message: "Claim-production is disabled in explicit production" });
    // Migration for an admin created before this fix inside a browser demo
    // snapshot. Requires BOTH the admin password and ADMIN_BOOTSTRAP_SECRET
    // (Lambda env, set by Akshat only); neither is stored or logged.
    if (!env.ADMIN_BOOTSTRAP_SECRET) return json(503, { error: "CLAIM_NOT_CONFIGURED", message: "Set ADMIN_BOOTSTRAP_SECRET in Lambda env first" });
    if (!secretMatches(body.bootstrapSecret, env.ADMIN_BOOTSTRAP_SECRET))
      return json(403, { error: "ADMIN_BOOTSTRAP_SECRET_REQUIRED", message: "Valid admin bootstrap secret required" });
    const demoId = sanitizeSessionId(headers["x-demo-session"]);
    if (!demoId) return json(422, { error: "DEMO_SESSION_REQUIRED", message: "Open this in the same browser that created the admin" });
    const demoPersistence = persistenceFor("demo", demoId);
    const prodPersistence = persistenceFor("production", null);
    if (!demoPersistence || !prodPersistence) return json(503, { error: "PERSISTENCE_REQUIRED", message: "Claim needs DynamoDB persistence" });
    const demoLoaded = await demoPersistence.load();
    if (!demoLoaded) return json(404, { error: "DEMO_SNAPSHOT_NOT_FOUND", message: "No demo snapshot for this browser" });
    const demoApi = createApi({ snapshot: demoLoaded.payload, mode: "aws", scope: "demo", env, fetch: options.fetch, kms: options.kms||globalThis.__muhuratKms||null, kmsKeyId: process.env.CONTACT_KMS_KEY_ID||"alias/muhurat-contact-vault", hmacSecret: options.hmacSecret||null, hmacKeyId: process.env.CONTACT_HMAC_KEY_ID||null });
    const email = String(body.email || "").trim().toLowerCase();
    const source = [...demoApi.store.users.values()].find((u) => u.email === email && u.role === "admin");
    if (!source || !verifyPassword(body.password || "", source.password))
      return json(401, { error: "BAD_CREDENTIALS", message: "Admin email or password is incorrect for this browser snapshot" });
    const prodMode = storageMode(env);
    if (prodMode !== "snapshot" &&
        (typeof prodPersistence.loadEntities !== "function" ||
         typeof prodPersistence.saveEntities !== "function"))
      return json(503, { error: "STORAGE_MODE_NOT_SUPPORTED",
        message: `STORAGE_MODE=${prodMode} needs entity persistence; refusing to guess` });
    const sourcePhoneHash = source.phoneHash || phoneHashOf(source.phone);
    for (let attempt = 0; attempt < 3; attempt++) {
      const prodLoadedEntities = prodMode === "entity" ? await prodPersistence.loadEntities() : null;
      const prodLoaded = prodLoadedEntities ? null : await prodPersistence.load();
      const prodApi = prodLoadedEntities
        ? createApi({ store: entityItemsToStore(prodLoadedEntities.items), mode: "aws", scope: "production", env, fetch: options.fetch, kms: options.kms||globalThis.__muhuratKms||null, kmsKeyId: process.env.CONTACT_KMS_KEY_ID||"alias/muhurat-contact-vault", hmacSecret: options.hmacSecret||null, hmacKeyId: process.env.CONTACT_HMAC_KEY_ID||null })
        : prodLoaded ? createApi({ snapshot: prodLoaded.payload, mode: "aws", scope: "production", env, fetch: options.fetch, kms: options.kms||globalThis.__muhuratKms||null, kmsKeyId: process.env.CONTACT_KMS_KEY_ID||"alias/muhurat-contact-vault", hmacSecret: options.hmacSecret||null, hmacKeyId: process.env.CONTACT_HMAC_KEY_ID||null })
        : createApi({ mode: "aws", scope: "production", env, fetch: options.fetch, kms: options.kms||globalThis.__muhuratKms||null, kmsKeyId: process.env.CONTACT_KMS_KEY_ID||"alias/muhurat-contact-vault", hmacSecret: options.hmacSecret||null, hmacKeyId: process.env.CONTACT_HMAC_KEY_ID||null });
      let user = [...prodApi.store.users.values()].find((u) => u.email === email);
      if (user && (user.role !== "admin" || !verifyPassword(body.password || "", user.password)))
        return json(409, { error: "EMAIL_EXISTS", message: "Production already has a different account with this email" });
      if (!user) {
        if ([...prodApi.store.users.values()].some((u) => u.role === "admin"))
          return json(403, { error: "ADMIN_BOOTSTRAP_CLOSED", message: "Production already has an admin account" });
        const phoneOwner = [...prodApi.store.users.values()].find((u) => {
          const uHash = u.phoneHash || phoneHashOf(u.phone);
          return (source.phone && u.phone && u.phone === source.phone) ||
            (sourcePhoneHash && uHash && uHash === sourcePhoneHash);
        });
        if (phoneOwner) return json(409, { error: "PHONE_EXISTS", message: "Production already has an account with this phone" });
        user = { ...structuredClone(source), vendorId: null };
        if (prodApi.store.users.has(user.id)) user.id = `user-${++prodApi.store.userSeq}`;
        else prodApi.store.userSeq = Math.max(prodApi.store.userSeq || 0, Number(String(user.id).split("-")[1]) || 0);
        prodApi.store.users.set(user.id, user);
        audit(prodApi.store, user, "admin_claimed_from_demo_snapshot", user.id, { migrated: true });
      }
      const session = createSession(prodApi.store, user);
      try {
        if (prodMode === "entity") {
          const { items } = storeToEntityItems(prodApi.store, { scope: "production" });
          await prodPersistence.saveEntities(items, prodLoadedEntities ? prodLoadedEntities.version : null);
        } else {
          const snap = prodApi.snapshot(); assertSnapshotWithinLimit(snap, env);
          await prodPersistence.save(snap, prodLoaded ? prodLoaded.version : null);
        }
      } catch (error) { if (error?.name === "ConditionalCheckFailedException" && attempt < 2) continue; throw error; }
      return json(200, { claimed: true, user: publicUser(user, prodApi.store), token: session.token, expiresAt: session.expiresAt, state: prodApi.state(user) });
    }
    return json(409, { error: "STATE_CONFLICT", message: "Please retry the request" });
  }

  return async function handler(event = {}) {
    if(!options.kms && !globalThis.__muhuratKms && process.env.CONTACT_KMS_KEY_ID){ try{globalThis.__muhuratKms=await kmsClient()}catch{globalThis.__muhuratKms=null} }
    try {
      const scheduled = event.source === "muhurat.scheduler" || event["detail-type"] === "Scheduled Event";
      const method = scheduled ? "POST" :
        (event.requestContext?.http?.method || event.httpMethod || "GET").toUpperCase();
      const rawPath = scheduled ? "/api/jobs/run" : (event.rawPath || event.path || "/");
      const path = !scheduled && rawPath === "/api/admin/backup" && event.rawQueryString
        ? `${rawPath}?${event.rawQueryString}` : rawPath;
      if (!scheduled && method === "OPTIONS") return corsPreflight();
      let body = scheduled ? { now: event.time || undefined } : {};
      // Preserve exact request bytes for Razorpay webhook HMAC verification.
      const rawBody = scheduled ? null : (event.body
        ? (event.isBase64Encoded ? Buffer.from(event.body, "base64") : Buffer.from(event.body, "utf8"))
        : null);
      if (!scheduled && event.body) {
        try {
          body = JSON.parse(rawBody.toString("utf8"));
          if (!body || typeof body !== "object" || Array.isArray(body)) body = {};
        } catch {
          return json(400, { error: "BAD_JSON", message: "Request was not valid JSON" });
        }
        // Never trust client-supplied clock overrides on live AWS HTTP requests.
        delete body._today;
      }
      let headers = Object.fromEntries(
        Object.entries(event.headers || {}).map(([k, v]) => [k.toLowerCase(), v]),
      );
      // Real source IP from API Gateway; overwrites any client-supplied
      // value so rate limiting cannot be spoofed with a header.
      const sourceIp = event.requestContext?.http?.sourceIp || event.requestContext?.identity?.sourceIp;
      if (sourceIp) headers["x-source-ip"] = sourceIp; else delete headers["x-source-ip"];

      if (path === "/api/parse" && invokeBedrock && body.modelOutput === undefined) {
        try { body = { ...body, modelOutput: await invokeBedrock(body.text || "") }; }
        catch (error) {
          console.error("Bedrock parse failed", error?.name || "Error", String(error?.message || "").slice(0, 300));
          /* Local parser fallback is intentional and labelled in the response. */
        }
      }

      if (scheduled) headers = { ...headers, "x-scheduler": "muhurat" };
      else delete headers["x-scheduler"]; // never trust client-supplied scheduler header
      if (!scheduled && method === "POST" && path === "/api/admin/claim-production")
        return claimProductionAdmin(headers, body);
      if (!scheduled && method === "POST" && path === "/api/waitlist" && useDynamo && !options.persistence && !options.persistenceFor) {
        try {
          const lead = validateWaitlist(body, RuleError);
          const { sdk, db } = await resolveWaitlistDb(options);
          const waitlistTable = env.TABLE_NAME || process.env.TABLE_NAME;
          await db.send(new sdk.TransactWriteItemsCommand({ TransactItems: waitlistItems(lead).map(item => ({
            Put: { TableName: waitlistTable, Item: marshallItem(item), ConditionExpression: "attribute_not_exists(PK)" } })) }));
          return json(201, publicWaitlistLead(lead));
        } catch (e) {
          if (e instanceof RuleError) return json(e.status || 422, { error: e.code, message: e.message });
          if (e?.name === "TransactionCanceledException") return json(200, { duplicate: true, message: "Already on the waitlist for this category." });
          throw e;
        }
      }
      if (!scheduled && ((method === "GET" && path === "/api/admin/waitlist") || (method === "POST" && ["/api/admin/waitlist/status", "/api/admin/waitlist/delete", "/api/admin/waitlist/export"].includes(path))) && ((useDynamo && !options.persistence && !options.persistenceFor) || options.waitlistDb)) {
        // Admin waitlist lives outside manifest (WAITLIST# rows): verify admin
        // directly (without building full state payload), then Query each
        // category partition in parallel.
        const prodPersistence = persistenceFor("production", null);
        const mode0 = storageMode(env);
        const loadedE = mode0 === "entity" && prodPersistence ? await prodPersistence.loadEntities() : null;
        const loadedS = loadedE || !prodPersistence ? null : await prodPersistence.load();
        const authApi = loadedE ? createApi({ store: entityItemsToStore(loadedE.items), mode: "aws", scope: "production", env, fetch: options.fetch, kms: options.kms||globalThis.__muhuratKms||null, kmsKeyId: process.env.CONTACT_KMS_KEY_ID||"alias/muhurat-contact-vault", hmacSecret: options.hmacSecret||null, hmacKeyId: process.env.CONTACT_HMAC_KEY_ID||null })
          : loadedS ? createApi({ snapshot: loadedS.payload, mode: "aws", scope: "production", env, fetch: options.fetch, kms: options.kms||globalThis.__muhuratKms||null, kmsKeyId: process.env.CONTACT_KMS_KEY_ID||"alias/muhurat-contact-vault", hmacSecret: options.hmacSecret||null, hmacKeyId: process.env.CONTACT_HMAC_KEY_ID||null })
          : createApi({ mode: "aws", scope: "production", env, fetch: options.fetch, kms: options.kms||globalThis.__muhuratKms||null, kmsKeyId: process.env.CONTACT_KMS_KEY_ID||"alias/muhurat-contact-vault", hmacSecret: options.hmacSecret||null, hmacKeyId: process.env.CONTACT_HMAC_KEY_ID||null });
        const actor = authenticate(authApi.store, headers);
        if (!actor) return json(401, { error: "AUTH_REQUIRED", message: "Login required" });
        if (actor.role !== "admin") return json(403, { error: "FORBIDDEN", message: "Admin only" });
        const { sdk, db } = await resolveWaitlistDb(options);
        const waitlistTable = env.TABLE_NAME || process.env.TABLE_NAME;
        if (method === "POST") {
          // Audited admin actions on WAITLIST# rows (outside manifest).
          const auditRow = (action, details) => db.send(new sdk.PutItemCommand({ TableName: waitlistTable,
            Item: marshallItem({ PK: "AUDIT#waitlist", SK: `${new Date().toISOString()}#${randomUUID()}`,
              entityType: "AUDIT", action, actorId: actor.id, ...details }) }));
          if (path.endsWith("/export")) {
            const leads = await queryWaitlistRows(sdk, db, waitlistTable);
            const count = leads.length;
            await auditRow("waitlist_exported", { count });
            return json(200, { exported: count, audited: true });
          }
          if (!WAITLIST_CATEGORY_IDS.includes(body.categoryId) || !/^[0-9a-f-]{36}$/i.test(String(body.id || "")))
            return json(422, { error: "BAD_LEAD", message: "Valid categoryId and lead id required" });
          const key = { PK: { S: `WAITLIST#${body.categoryId}` }, SK: { S: `LEAD#${body.id}` } };
          if (path.endsWith("/delete")) {
            const found = await db.send(new sdk.GetItemCommand({ TableName: waitlistTable, Key: key, ConsistentRead: true }));
            if (!found.Item) return json(404, { error: "WAITLIST_LEAD_NOT_FOUND", message: "Waitlist lead not found" });
            const lead = unmarshallItem(found.Item), lock = waitlistLockKey(lead);
            await db.send(new sdk.TransactWriteItemsCommand({ TransactItems: [
              { Delete: { TableName: waitlistTable, Key: key } },
              { Delete: { TableName: waitlistTable, Key: { PK: { S: lock.PK }, SK: { S: lock.SK } } } }] }));
            await auditRow("waitlist_lead_deleted", { categoryId: body.categoryId, leadId: body.id });
            return json(200, { deleted: true, id: body.id });
          }
          if (!WAITLIST_STATUSES.has(body.status))
            return json(422, { error: "BAD_STATUS", message: "Status must be NEW, CONTACTED or CLOSED" });
          try {
            await db.send(new sdk.UpdateItemCommand({ TableName: waitlistTable, Key: key,
              UpdateExpression: "SET #s = :s, statusUpdatedAt = :at, statusUpdatedBy = :by",
              ExpressionAttributeNames: { "#s": "status" },
              ExpressionAttributeValues: { ":s": { S: body.status }, ":at": { S: new Date().toISOString() }, ":by": { S: actor.id } },
              ConditionExpression: "attribute_exists(PK)" }));
          } catch (e) {
            if (e?.name === "ConditionalCheckFailedException")
              return json(404, { error: "WAITLIST_LEAD_NOT_FOUND", message: "Waitlist lead not found" });
            throw e;
          }
          await auditRow("waitlist_status_updated", { categoryId: body.categoryId, leadId: body.id, status: body.status });
          return json(200, { updated: true, id: body.id, status: body.status });
        }
        const leads = await queryWaitlistRows(sdk, db, waitlistTable);
        return json(200, { waitlist: leads });
      }
      const scope = chooseSnapshotScope(method, path, headers, body, scheduled);
      const persistence = persistenceFor(scope, headers["x-demo-session"]);
      if (!persistence) {
        const result = await memoryApi.handleAsync(method, path, body, headers, rawBody);
        if (result.backupArtifact && result.body?.backup) {
          result.body.backup.independentStored = false;
          result.body.backup.storage = "not-stored-memory-mode";
        }
        return json(result.status, result.body, result.headers || {});
      }

      // STORAGE_MODE: snapshot (default, unchanged) | dual | entity.
      // Only the shared production scope migrates; demo sessions keep
      // their isolated snapshot so judges never touch production rows.
      const mode = scope === "production" ? storageMode(env) : "snapshot";
      if (mode !== "snapshot" &&
          (typeof persistence.loadEntities !== "function" ||
           typeof persistence.saveEntities !== "function"))
        return json(503, { error: "STORAGE_MODE_NOT_SUPPORTED",
          message: `STORAGE_MODE=${mode} needs entity persistence; refusing to guess` });
      if (mode === "dual" && typeof persistence.loadDualWriteStatus === "function" &&
          (scheduled || (method === "GET" && path === "/api/state" && !!headers.authorization)) &&
          (scheduled || Date.now() - dualWriteHydratedAt > 60_000)) {
        try {
          const persistedHealth = await persistence.loadDualWriteStatus();
          if (persistedHealth) hydrateDualWriteStatus(persistedHealth);
          dualWriteHydratedAt = Date.now();
        } catch (healthErr) {
          console.error(JSON.stringify({ event: "dual_write_health_load_failed", name: healthErr?.name || "Error", at: new Date().toISOString() }));
        }
      }
      for (let attempt = 0; attempt < 8; attempt++) {
        let loaded = null, loadedEntities = null;
        if (mode === "entity") loadedEntities = await persistence.loadEntities();
        if (!loadedEntities) loaded = await persistence.load();
        const api = loadedEntities
          ? createApi({ store: entityItemsToStore(loadedEntities.items), mode: "aws", scope, env, fetch: options.fetch, kms: options.kms||globalThis.__muhuratKms||null, kmsKeyId: process.env.CONTACT_KMS_KEY_ID||"alias/muhurat-contact-vault", hmacSecret: options.hmacSecret||null, hmacKeyId: process.env.CONTACT_HMAC_KEY_ID||null })
          : loaded ? createApi({ snapshot: loaded.payload, mode: "aws", scope, env, fetch: options.fetch, kms: options.kms||globalThis.__muhuratKms||null, kmsKeyId: process.env.CONTACT_KMS_KEY_ID||"alias/muhurat-contact-vault", hmacSecret: options.hmacSecret||null, hmacKeyId: process.env.CONTACT_HMAC_KEY_ID||null })
          : createApi({ mode: "aws", scope, env, fetch: options.fetch, kms: options.kms||globalThis.__muhuratKms||null, kmsKeyId: process.env.CONTACT_KMS_KEY_ID||"alias/muhurat-contact-vault", hmacSecret: options.hmacSecret||null, hmacKeyId: process.env.CONTACT_HMAC_KEY_ID||null });
        // Waitlist leads live in WAITLIST# rows outside the snapshot/entity
        // manifest. For backup export / scheduled backup only, load them
        // into the in-memory store so the backup includes them, then
        // restore the prior value before any persistence save below so
        // they are not duplicated into snapshot/entity state.
        const wantsBackup = scheduled || (method === "GET" && path.startsWith("/api/admin/backup"));
        const priorWaitlist = api.store.waitlist;
        if (wantsBackup && (options.waitlistDb || (useDynamo && !options.persistence && !options.persistenceFor))) {
          const { sdk, db } = await resolveWaitlistDb(options);
          const waitlistTable = env.TABLE_NAME || process.env.TABLE_NAME;
          const pages = await Promise.all(WAITLIST_CATEGORY_IDS.map(async (categoryId) => {
            const rows = []; let startKey;
            do {
              const out = await db.send(new sdk.QueryCommand({
                TableName: waitlistTable, ConsistentRead: true,
                KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
                ExpressionAttributeValues: { ":pk": { S: `WAITLIST#${categoryId}` }, ":sk": { S: "LEAD#" } },
                ...(startKey ? { ExclusiveStartKey: startKey } : {}),
              }));
              for (const raw of out.Items || []) {
                const { PK, SK, entityType, ...lead } = unmarshallItem(raw);
                rows.push(lead);
              }
              startKey = out.LastEvaluatedKey;
            } while (startKey);
            return rows;
          }));
          api.store.waitlist = pages.flat();
        }
        let result;
        try {
          result = await api.handleAsync(method, path, body, headers, rawBody);
        } finally {
          api.store.waitlist = priorWaitlist;
        }
        const scrubConflicts = (list) => list.map((c) => ({ type: c.type || "conflict", id: c.id || null }));
        let savedEntityVersion = null;
        let savedSnapshotVersion = null;
        let dualEntityVersion = null;
        if ((!loaded && !loadedEntities) ? (method !== "GET" || path !== "/healthz") : isMutating(method, path)) {
          try {
            if (mode === "entity") {
              const { items, conflicts } = storeToEntityItems(api.store, { scope });
              if (conflicts.length)
                console.error("Entity save conflicts", JSON.stringify(scrubConflicts(conflicts)).slice(0, 500));
              const expectedV = loadedEntities ? loadedEntities.version : null;
              await persistence.saveEntities(items, expectedV);
              savedEntityVersion = expectedV == null ? 1 : expectedV + 1;
            } else {
              const snap = api.snapshot();
              assertSnapshotWithinLimit(snap, env);
              const expectedSnapV = loaded ? loaded.version : null;
              await persistence.save(snap, expectedSnapV);
              savedSnapshotVersion = expectedSnapV == null ? 1 : expectedSnapV + 1;
              if (mode === "dual") {
                // Snapshot is source of truth in dual mode: an entity
                // write failure is logged for reconciliation, never a
                // reason to repeat a provider side effect or fail a
                // request whose snapshot save already succeeded.
                try {
                  const { items, conflicts } = storeToEntityItems(api.store, { scope });
                  if (conflicts.length)
                    console.error("Dual-write entity conflicts", JSON.stringify(scrubConflicts(conflicts)).slice(0, 500));
                  // Prefer lightweight manifest GetItem over full BatchGetItem,
                  // and skip stale writes when a newer snapshot version already landed.
                  const priorMeta = typeof persistence.loadEntityManifestMeta === "function"
                    ? await persistence.loadEntityManifestMeta()
                    : (typeof persistence.loadEntities === "function" ? await persistence.loadEntities() : null);
                  const stale = priorMeta?.snapshotVersion != null && savedSnapshotVersion <= priorMeta.snapshotVersion;
                  if (!stale) {
                    const expectedEntV = priorMeta ? priorMeta.version : null;
                    const saved = await persistence.saveEntities(items, expectedEntV, { snapshotVersion: savedSnapshotVersion });
                    dualEntityVersion = saved?.version ?? (expectedEntV == null ? 1 : expectedEntV + 1);
                  }
                  const prevDualOk = getDualWriteStatus().ok;
                  const nextHealth = recordDualWriteOk();
                  if ((!prevDualOk || scheduled) && typeof persistence.saveDualWriteStatus === "function") {
                    try {
                      const savedHealth = await persistence.saveDualWriteStatus(nextHealth);
                      hydrateDualWriteStatus(savedHealth || { ...nextHealth, persisted: true });
                    } catch (healthErr) {
                      console.error(JSON.stringify({ event: "dual_write_health_save_failed", name: healthErr?.name || "Error", at: new Date().toISOString() }));
                    }
                  }
                } catch (dualError) {
                  if (!dualWriteHydratedAt && typeof persistence.loadDualWriteStatus === "function") {
                    try {
                      const persistedHealth = await persistence.loadDualWriteStatus();
                      if (persistedHealth) hydrateDualWriteStatus(persistedHealth);
                      dualWriteHydratedAt = Date.now();
                    } catch { /* keep in-memory state */ }
                  }
                  const nextHealth = recordDualWriteError(dualError);
                  if (typeof persistence.saveDualWriteStatus === "function") {
                    try {
                      const savedHealth = await persistence.saveDualWriteStatus(nextHealth);
                      hydrateDualWriteStatus(savedHealth || { ...nextHealth, persisted: true });
                    } catch (healthErr) {
                      console.error(JSON.stringify({ event: "dual_write_health_save_failed", name: healthErr?.name || "Error", at: new Date().toISOString() }));
                    }
                  }
                  console.error(JSON.stringify({ event: "dual_write_failed", name: dualError?.name || "Error", at: new Date().toISOString() }));
                }
              }
            }
          } catch (error) {
            if (error?.name === "ConditionalCheckFailedException") {
              // Provider side effects (Razorpay order/refund, OTP SMS) must
              // never be repeated by a snapshot-conflict retry: the first
              // call may already have succeeded at the provider while its
              // local record was lost. Surface a reconcile conflict instead.
              if (["/api/payments/order", "/api/payments/refund", "/api/auth/otp/request"].includes(path))
                return json(409, { error: "STATE_CONFLICT_PROVIDER_RECONCILE",
                  message: "State changed during the provider call. Do not retry blindly; check the provider/dashboard first." });
              if (attempt >= 7)
                return json(409, { error: "STATE_CONFLICT", message: "Please retry the request" });
              // Jittered backoff desynchronises concurrent Lambdas racing
              // the same conditional snapshot write (commission/founding).
              await new Promise((r) => setTimeout(r, Math.min(5 * (attempt + 1), 25) + Math.random() * 10));
              continue;
            }
            throw error;
          }
        }
        // Write independent backup AFTER state persistence succeeds so retries
        // never create orphan backups and backup outages cannot drop job state.
        // Never persist unbounded backup artifacts from unauthenticated demo runs.
        if (result.backupArtifact && result.body?.backup && (scheduled || scope === "production")) {
          if (typeof persistence.saveBackup === "function") {
            try {
              const storage = await persistence.saveBackup(result.backupArtifact);
              result.body.backup.storage = storage;
              result.body.backup.independentStored = true;
              markBackupStored(api.store, result.body.backup.id, storage);
            } catch (backupErr) {
              markBackupFailed(api.store, result.body.backup.id, backupErr?.name || "Error");
              result.body.backup.independentStored = false;
              result.body.backup.storage = "backup-write-failed";
              console.error(JSON.stringify({ event: "backup_write_failed", name: backupErr?.name || "Error", at: new Date().toISOString() }));
            }
          } else {
            markBackupFailed(api.store, result.body.backup.id, "no-backup-writer");
            result.body.backup.independentStored = false;
            result.body.backup.storage = "not-stored-no-backup-writer";
          }
          // Best-effort follow-up save so monitoring reflects the final backup
          // storage outcome instead of staying at pending-storage-write.
          if (savedEntityVersion != null || savedSnapshotVersion != null) {
            try {
              if (mode === "entity" && savedEntityVersion != null) {
                const { items } = storeToEntityItems(api.store, { scope });
                await persistence.saveEntities(items, savedEntityVersion);
              } else if (savedSnapshotVersion != null) {
                const followSnap = api.snapshot();
                assertSnapshotWithinLimit(followSnap, env);
                await persistence.save(followSnap, savedSnapshotVersion);
                if (mode === "dual" && dualEntityVersion != null) {
                  const { items } = storeToEntityItems(api.store, { scope });
                  await persistence.saveEntities(items, dualEntityVersion, { snapshotVersion: savedSnapshotVersion + 1 });
                }
              }
            } catch (statusErr) {
              console.error(JSON.stringify({ event: "backup_status_persist_failed", name: statusErr?.name || "Error", at: new Date().toISOString() }));
            }
          }
        }
        if (scheduled && mode !== "snapshot" && typeof persistence.sweepOrphanGenerations === "function") {
          try { result.body.orphanSweep = await persistence.sweepOrphanGenerations(); }
          catch (e) { console.error("Orphan sweep failed", e?.name || "Error"); }
        }
        if (!scheduled && method === "GET" && (rawPath === "/api/admin/backup") && result.status === 200 &&
            ((useDynamo && !options.persistence && !options.persistenceFor) || options.waitlistDb)) {
          try {
            const { sdk, db } = await resolveWaitlistDb(options);
            const rawLeads = await queryWaitlistRows(sdk, db, env.TABLE_NAME || process.env.TABLE_NAME);
            const redacted = !!result.body?.redacted;
            const maskEmail = (v) => { const s = String(v || ""); const i = s.indexOf("@"); return i > 0 ? `${s.slice(0, Math.min(2, i))}•••${s.slice(i)}` : (s ? "[redacted]" : ""); };
            const rows = redacted ? rawLeads.map((l) => ({ ...l, name: l.name ? "[redacted]" : null, email: maskEmail(l.email), phoneLast4: l.phoneLast4 ? "••••" : null })) : rawLeads;
            result.body.waitlistExport = { included: true, outsideSnapshotManifest: true, count: rows.length, rows };
            if (result.body.counts) result.body.counts.waitlist = rows.length;
          } catch (wlErr) {
            result.body.waitlistExport = { included: false, outsideSnapshotManifest: true, error: wlErr?.name || "Error" };
            console.error(JSON.stringify({ event: "backup_waitlist_export_failed", name: wlErr?.name || "Error", at: new Date().toISOString() }));
          }
        }
        return json(result.status, result.body, result.headers || {});
      }
      return json(409, { error: "STATE_CONFLICT", message: "Please retry the request" });
    } catch (error) {
      if (error instanceof SnapshotTooLargeError)
        return json(507, { error: error.code, message: error.message, snapshot: error.info });
      console.error("Muhurat Lambda error", error?.name || "Error", String(error?.message || "").slice(0, 200));
      return json(500, { error: "INTERNAL_ERROR", message: "Something went wrong. Please retry." });
    }
  };
}

export const handler = createHandler();

export async function kmsClient(){
  const {KMSClient,GenerateDataKeyCommand,DecryptCommand}=await import("@aws-sdk/client-kms");
  const c=new KMSClient({region:process.env.AWS_REGION||"ap-southeast-2"});
  const {GenerateMacCommand}=await import("@aws-sdk/client-kms"); return {generateDataKey:(i)=>c.send(new GenerateDataKeyCommand(i)),decrypt:(i)=>c.send(new DecryptCommand(i)),generateMac:(i)=>c.send(new GenerateMacCommand(i))};
}
