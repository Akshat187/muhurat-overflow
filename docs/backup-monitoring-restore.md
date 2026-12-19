# Backup, monitoring, restore drill
- Independent scheduled backup: hourly job writes a full backup JSON
  artifact separate from the main state snapshot — S3 `backups/<file>`
  when `BACKUP_BUCKET` is set (template: private, encrypted, 30-day
  lifecycle), else a separate DynamoDB `BACKUP#production` item; local
  server writes `backups/<file>`. Main snapshot stores only metadata
  records (checksum/counts/bytes/storage, last 48).
- Admin backup: GET /api/admin/backup (admin login) returns snapshot +
  SHA-256 checksum + counts. Download weekly during pilot, store off-AWS.
- Monitoring: GET /api/admin/monitoring (admin) + CloudWatch log retention
  7 days + AWS Budget alert. CloudWatch alarms already live in Sydney
  (19 Dec 2026, all OK, no SNS/email yet): Lambda Errors, API Gateway
  5xx, DynamoDB throttled requests (read+write). Also in
  infra/template.yaml. Check healthz/state after every deploy.
- Restore drill (isolated, never production): save backup JSON, run
  `node scripts/restore-backup-check.mjs backup.json`. It verifies checksum,
  restores into a throwaway in-memory store, prints counts, touches no AWS.
  Covered by automated test on the exact scheduled artifact.
- Real restore: only with Akshat approval, into a new/isolated table first,
  verify counts/login, then decide cutover. Never overwrite prod blindly.
