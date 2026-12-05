# Backup & Recovery

## What must be backed up
| Data | Where | Method |
|---|---|---|
| All business data | PostgreSQL | Managed PITR + nightly logical dump |
| Evidence snapshots/clips (Phase 4+) | Object storage | Bucket versioning + lifecycle rules |
| Secrets (`SESSION_SECRET`, encryption keys) | Secret manager | Stored separately; **losing encryption keys makes stored camera credentials unrecoverable** |

## PostgreSQL
1. **Point-in-time recovery**: enable on the managed database (retain 7–35 days).
2. **Nightly logical dump** to a separate account/bucket, encrypted, kept 30 days:
   ```bash
   pg_dump --format=custom --no-owner "$DATABASE_MIGRATOR_URL" | gpg --encrypt -r backups@your-domain > lensmon-$(date +%F).dump.gpg
   ```
3. Redis holds only rate-limit counters and (later) transient queues; it needs no backup.

## Restore drill (monthly, record the result)
1. Create a scratch database and run `infra/postgres/init.sql` for the roles.
2. Restore the dump:
   ```bash
   pg_restore --no-owner --role=lensmon_migrator -d lensmon_restore lensmon-YYYY-MM-DD.dump
   ```
3. Point a staging API at it, run `node dist/scripts/migrate.js` (should report "up to date"), sign in as the Super Admin and check the client count.

## Incident: accidental client deletion
Client deletion is soft. Use **Super Admin → Clients → filter "Deleted" → Restore** within
the restore window (`data.tenant_restore_window_days`). After that, restore from PITR into a
scratch database and copy the tenant's rows back.
