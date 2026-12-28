# P0-4 Backup Restore Drill Plan (Cost First)

Status: **Plan + local isolated drill only. Zero AWS infra changes or production restores.**
Region reference: `ap-southeast-2` (Sydney).

## 1. Cost First (Pilot Scale: 5–10 Salons, < 1 MB Snapshot)

| Layer | Resource | Pilot monthly cost | Notes |
| --- | --- | --- | --- |
| **Local isolated restore drill** | `node scripts/restore-backup-check.mjs <file>` | **\$0.00** | Zero AWS calls, throwaway in-memory store |
| **Hourly independent backup (primary)** | Existing S3 bucket `MuhuratBackupBucket` (AES-256, private, 30-day lifecycle) | **\$0.00** (Free Tier 5 GB) / **< \$0.01/mo** after | ~200 KB × 720/mo ≈ 144 MB max retained |
| **Hourly independent backup (fallback)** | Existing DynamoDB item `BACKUP#production` (30-day `expiresAt` TTL) | **\$0.00** (Free Tier 25 GB) / **< \$0.01/mo** after | Requires TTL enabled on live table |
| **DynamoDB PITR** | Already enabled in `infra/template.yaml` | **< \$0.01/mo** (`~\$0.228`/GB-mo) | Covers accidental table-level delete/corruption |
| **One-off AWS isolated restore drill** *(requires Akshat approval)* | Temporary `MuhuratOverflow-RestoreDrill` on-demand table, deleted immediately after check | **< \$0.01** one-time | ~100 WRU + ~100 RRU + minutes of storage |

**Budget gate:** All local drills cost **\$0.00**. Do **not** create `MuhuratOverflow-RestoreDrill` or restore to AWS without Akshat's explicit approval.

## 2. Targets (Pilot)
- **RPO:** **1 hour** (hourly EventBridge `BACKUP` artifact; < 5 min with PITR if approved).
- **RTO:** **< 30 minutes** for isolated table restore + verification + cutover decision.
- **Safety rule:** Never overwrite `MuhuratOverflow` production directly. Always restore into a throwaway target (memory or temporary table), verify, and only cut over after Akshat signs off.

## 3. Drill Procedure

### A. Local Isolated Drill (Safe Now — \$0.00)
1. Export a full backup JSON (`GET /api/admin/backup` with admin login, OR generate a synthetic store snapshot locally — **never** use `?redact=1` for restore; redacted backups intentionally fail restore).
2. Run:
   ```powershell
   node scripts/restore-backup-check.mjs path/to/backup.json
   ```
3. Verify output JSON has:
   - `"ok": true`
   - `"isolated": true`
   - `"monitoringOk": true`
   - Exact matching `counts`: `users`, `vendors`, `pools`, `payments`, `payouts`, `refunds`, `notifications`, `audit`
4. Negative checks (must ALL fail closed):
   - Tamper 1 byte of `snapshot` → must throw `Checksum mismatch`
   - Pass a `?redact=1` backup → must throw `Unknown backup format`
   - Alter a count in `counts` → must throw `Count mismatch`

### B. Isolated AWS Restore Drill (Approval Required — < \$0.01 one-time)
1. Create temporary table `MuhuratOverflow-RestoreDrill` (`PAY_PER_REQUEST`, `PK`/`SK`).
2. Pull the latest artifact from `MuhuratBackupBucket` (`backups/muhurat-backup-*.json`) and verify SHA-256 locally with `scripts/restore-backup-check.mjs`.
3. Write snapshot (or `entity` items in `dual`/`entity` mode) into `MuhuratOverflow-RestoreDrill` only.
4. Run read-only checks against the drill table: counts match, pool money totals (`feeShare`, `payments`, `payouts`, `refunds`) match, admin login succeeds, `audit` entries readable.
5. Delete `MuhuratOverflow-RestoreDrill` immediately after recording results.
6. Cutover only if an actual prod incident requires it AND Akshat approves switching `TABLE_NAME`.

## 4. Known Gaps & Risks
- `src/persistence.js` `serializeStore()` does **not** include `WAITLIST#` rows (AWS stores waitlist outside the snapshot manifest). A full waitlist backup/restore requires exporting `WAITLIST#` / `WAITLISTLOCK#` / `AUDIT#waitlist` separately.
- `store.backupRecords` metadata is appended prior to `saveBackup` (marked `independentStored: false` on failure); verify `independentStored: true` when selecting a backup artifact.
- `BACKUP#production` 30-day TTL requires TTL enabled on the live DynamoDB table (if not using S3 `BACKUP_BUCKET`).
- Off-AWS weekly download (`GET /api/admin/backup`) is a manual pilot SOP item.
