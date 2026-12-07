# Backup and recovery

Phase 8. Tools are in `deploy/backup/`. The first recorded drill is `restore-drills/2026-12-06.md`.

## What must be backed up

| Data | Where | Method |
|---|---|---|
| All business data | PostgreSQL | **Managed PITR** (7–35 days) **and** a nightly encrypted logical dump to a separate bucket (`backup.sh`) |
| Evidence snapshots | Object storage | Bucket versioning with non-current expiry, or replication (`object-storage.md`) |
| Secrets (`CREDENTIALS_ENCRYPTION_KEYS`, `SESSION_SECRET`, the age **private** key) | Password manager plus an offline copy | **Losing the encryption key makes stored camera passwords and 2FA secrets unrecoverable**, even from backups |
| Redis | — | Holds only rate limits, queues and heartbeats. Not backed up. |

## Nightly dump (`backup.sh`)

1. Runs as `lensmon_backup`: read-only, and allowed to bypass RLS. The owner role cannot dump
   tables with FORCE RLS.
2. `pg_dump` custom format. While streaming, the archive is read back in full by `pg_restore` (proves it
   is complete) and encrypted with `age` to the public key. **The server never holds the private key.**
3. The backup fails if the archive holds data for fewer than 30 tables, or if `pg_dump` is older than
   the server (a mismatch found by the first drill).
4. Uploads the backup and a JSON manifest (size, sha256, table count) to `BACKUP_S3_BUCKET`, then
   reads back the size. Keeps 7 local copies. Pings `BACKUP_PING_URL` on success and on failure.

Schedule and bucket lifecycle: `deployment.md` §7. A 443 MB database took 7 s and produced a 63 MB file.

## Restore drill (monthly; record each one)

On your own computer, or any machine with Docker, never the production database server:

```bash
docker run -d --name drillpg -e POSTGRES_PASSWORD=… -p 127.0.0.1:55432:5432 postgres:16
```

```bash
psql "postgres://postgres:…@127.0.0.1:55432/postgres" -c "CREATE ROLE lensmon_migrator NOLOGIN; CREATE ROLE lensmon_app NOLOGIN; CREATE ROLE lensmon_backup NOLOGIN;"
```

```bash
AGE_IDENTITY_FILE=~/lensmon-backup-key.txt DRILL_ADMIN_URL=postgres://postgres:…@127.0.0.1:55432/postgres SOURCE_URL=<lensmon_backup URL, optional> MIGRATIONS_DIR=apps/api/migrations deploy/backup/restore-drill.sh s3://<backup bucket>/db/<file>.dump.age > docs/operations/restore-drills/<date>.md
```

The scratch server must run the same PostgreSQL version as production or newer; the drill refuses
an older one. The report checks:
- migrations, and their checksums against this release;
- RLS enabled and forced on every tenant table;
- the runtime role cannot bypass RLS;
- the audit log is append-only;
- no-context and single-tenant visibility;
- the Super Admin and billing records are present.

It also lists row counts against the source and the time each step took. Commit the report.

## Restoring for real

1. **Choose the point.** For "something was deleted or broken at 14:05", use the managed database's
   **PITR** to 14:04 into a **new** instance. For total loss of the provider account, use the latest
   nightly dump (up to 24 h of data lost).
2. Restore into a new database: PITR in the provider console, or `pg_restore` as in the drill.
3. Run the drill checks against it (`restore-drill.sh` with `KEEP_DRILL_DB=1`).
4. Either point `DATABASE_URL`, `DATABASE_MIGRATOR_URL` and `DATABASE_BACKUP_URL` at the new database
   and restart api and worker, or copy back only the affected rows (for one client: rows with that
   `tenant_id`, in dependency order).
5. Run the migrations (they should report "up to date"). Sign in and check System status.

## Accidental client deletion

Client deletion is soft. Use **Super Admin → Clients → filter "Deleted" → Restore** within the restore
window (`data.tenant_restore_window_days`). After the window, the client is erased, and only a backup
from before the erasure has the data. Restoring it can conflict with the client's erasure request:
check with the client first.
