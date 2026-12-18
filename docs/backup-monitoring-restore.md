# Backup, monitoring, restore drill
- Admin backup: GET /api/admin/backup (admin login) returns snapshot +
  SHA-256 checksum + counts. Download weekly during pilot, store off-AWS.
- Monitoring: GET /api/admin/monitoring (admin) + CloudWatch log retention
  7 days + AWS Budget alert. Check healthz/state after every deploy.
- Restore drill (isolated, never production): save backup JSON, run
  `node scripts/restore-backup-check.mjs backup.json`. It verifies checksum,
  restores into a throwaway in-memory store, prints counts, touches no AWS.
- Real restore: only with Akshat approval, into a new/isolated table first,
  verify counts/login, then decide cutover. Never overwrite prod blindly.
