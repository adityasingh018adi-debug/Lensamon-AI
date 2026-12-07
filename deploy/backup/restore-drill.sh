#!/usr/bin/env bash
# Lensmon AI restore drill: restores a backup into a scratch database and proves it is usable.
# Run monthly and after any change to backups; record the output in docs/operations/restore-drills/.
#
#   AGE_IDENTITY_FILE=~/lensmon-backup-key.txt \
#   DRILL_ADMIN_URL=postgres://postgres:…@scratch-host:5432/postgres \
#   SOURCE_URL=postgres://lensmon_backup:…@prod-host:5432/lensmon \   # optional: compare row counts
#   MIGRATIONS_DIR=apps/api/migrations \                              # optional: check migration checksums
#   ./restore-drill.sh lensmon-20261206T020000Z.dump.age            # or s3://bucket/db/<file>
#
# DRILL_ADMIN_URL must be able to create databases and set object owners (a superuser, or the managed
# database's admin user). The roles lensmon_migrator and lensmon_app must exist on that server
# (infra/postgres/init.sql). Never point it at the production database server's live database:
# the drill creates and drops its own database, lensmon_drill_<time>.
set -Eeuo pipefail

SRC="${1:?usage: restore-drill.sh <backup file or s3:// url>}"
: "${AGE_IDENTITY_FILE:?AGE_IDENTITY_FILE (age private key file) is required}"
: "${DRILL_ADMIN_URL:?DRILL_ADMIN_URL is required}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
DB="lensmon_drill_$(date -u +%Y%m%d%H%M%S)"
TMP="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP"
  if [ "${KEEP_DRILL_DB:-0}" != "1" ]; then
    psql -q "$DRILL_ADMIN_URL" -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
now() { date +%s.%N; }
secs() { awk -v a="$1" -v b="$2" 'BEGIN { printf "%.1f", b - a }'; }
DRILL_URL="$(printf '%s' "$DRILL_ADMIN_URL" | sed -E "s#/[^/?]*(\?|$)#/$DB\1#")"
q() { psql -X -q -t -A -v ON_ERROR_STOP=1 "$DRILL_URL" -c "$1"; }

echo "# Restore drill $TS"
echo
echo "Backup: \`$(basename "$SRC")\`"
t0=$(now)

if [[ "$SRC" == s3://* ]]; then
  endpoint=()
  [ -n "${BACKUP_S3_ENDPOINT:-}" ] && endpoint=(--endpoint-url "$BACKUP_S3_ENDPOINT")
  aws "${endpoint[@]}" s3 cp --only-show-errors "$SRC" "$TMP/backup.age"
  FILE="$TMP/backup.age"
else
  FILE="$SRC"
fi
t1=$(now)
size=$(stat -c %s "$FILE")
echo "Size: $size bytes, sha256 \`$(sha256sum "$FILE" | cut -d' ' -f1)\`"

age -d -i "$AGE_IDENTITY_FILE" -o "$TMP/backup.dump" "$FILE"
t2=$(now)

# The scratch server must run the backup's PostgreSQL version or newer (minor included).
ver_num() { awk -F. '{ printf "%d%04d", $1, $2 }' <<< "$1"; }
from_ver=$(pg_restore -l "$TMP/backup.dump" | sed -nE 's/^; +Dumped from database version: ([0-9]+\.[0-9]+).*/\1/p')
target_ver=$(psql -X -t -A "$DRILL_ADMIN_URL" -c "SHOW server_version" | grep -oE '^[0-9]+\.[0-9]+')
echo "PostgreSQL: backup from $from_ver, restored into $target_ver, pg_restore $(pg_restore --version | grep -oE '[0-9]+\.[0-9]+' | head -1)"
if [ -n "$from_ver" ] && [ "$(ver_num "$target_ver")" -lt "$(ver_num "$from_ver")" ]; then
  echo; echo "**Result: FAILED** (scratch server $target_ver is older than the backup's source $from_ver; use the same image as production)"; exit 1
fi

psql -X -q -v ON_ERROR_STOP=1 "$DRILL_ADMIN_URL" -c "CREATE DATABASE $DB OWNER lensmon_migrator"
pg_restore --exit-on-error --no-password --jobs=4 --dbname="$DRILL_URL" "$TMP/backup.dump"
t3=$(now)

fails=0
check() { # check "description" "sql returning t/f"
  local r
  if ! r=$(q "$2" 2>&1); then r="error: $r"; fi
  if [ "$r" = "t" ]; then echo "| ✅ | $1 |"; else echo "| ❌ | $1 (got: ${r//$'\n'/ }) |"; fails=$((fails + 1)); fi
}

echo
echo "## Checks"
echo
echo "| | Check |"
echo "|---|---|"
check "migrations recorded (schema_migrations has rows)" "SELECT count(*) > 0 FROM schema_migrations"
check "every table with a tenant_id column has RLS enabled and forced" \
  "SELECT bool_and(c.relrowsecurity AND c.relforcerowsecurity) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind = 'r' AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)"
check "runtime role cannot bypass RLS" "SELECT NOT rolbypassrls AND NOT rolsuper FROM pg_roles WHERE rolname = 'lensmon_app'"
check "audit log is append-only for the runtime role" \
  "SELECT NOT has_table_privilege('lensmon_app', 'audit_logs', 'UPDATE') AND NOT has_table_privilege('lensmon_app', 'audit_logs', 'DELETE')"
check "as the runtime role with no tenant context, tenant data is invisible" \
  "BEGIN; SET LOCAL ROLE lensmon_app; SELECT (SELECT count(*) FROM tenant_users WHERE tenant_id IS NOT NULL) = 0 AND (SELECT count(*) FROM cameras) = 0; COMMIT;"
tid=$(q "SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1")
if [ -n "$tid" ]; then
  check "as the runtime role in one tenant's context, only that tenant's rows are visible" \
    "BEGIN; SET LOCAL ROLE lensmon_app; SELECT set_config('app.tenant_id', '$tid', true) IS NOT NULL
       AND (SELECT count(*) FROM tenant_users WHERE tenant_id IS NOT NULL AND tenant_id <> '$tid') = 0
       AND (SELECT count(*) FROM tenant_users WHERE tenant_id = '$tid') > 0
       AND (SELECT count(*) FROM cameras WHERE tenant_id <> '$tid') = 0; COMMIT;"
fi
if [ -n "${MIGRATIONS_DIR:-}" ]; then
  expected=$(cd "$MIGRATIONS_DIR" && for f in *.sql; do printf "%s %s\n" "$f" "$(sha256sum "$f" | cut -d' ' -f1)"; done)
  actual=$(q "SELECT filename || ' ' || checksum FROM schema_migrations ORDER BY filename")
  if [ "$expected" = "$actual" ]; then echo "| ✅ | migrations match this release's files exactly ($(echo "$actual" | wc -l) files, same checksums) |"
  else echo "| ❌ | migrations differ from $MIGRATIONS_DIR: $(diff <(echo "$expected") <(echo "$actual") | grep '^[<>]' | head -3 | tr '\n' ' ') |"; fails=$((fails + 1)); fi
fi
check "a Super Admin account is present" \
  "SELECT count(*) > 0 FROM tenant_users WHERE role = 'super_admin' AND deleted_at IS NULL"
check "billing records present when tenants have paid" \
  "SELECT (SELECT count(*) FROM payments) = 0 OR (SELECT count(*) FROM invoices) > 0"
t4=$(now)

echo
echo "## Row counts"
echo
TABLES="tenants tenant_users cameras alerts ai_events subscriptions invoices payments support_tickets audit_logs media_objects camera_daily_stats"
if [ -n "${SOURCE_URL:-}" ]; then
  echo "| Table | Restored | Source now | Note |"
  echo "|---|---:|---:|---|"
else
  echo "| Table | Restored |"
  echo "|---|---:|"
fi
for t in $TABLES; do
  r=$(q "SELECT count(*) FROM $t")
  if [ -n "${SOURCE_URL:-}" ]; then
    s=$(psql -X -q -t -A "$SOURCE_URL" -c "SELECT count(*) FROM $t")
    note=""; [ "$r" -gt "$s" ] && note="restored has MORE rows than source (retention pruned since the backup?)"
    [ "$r" -lt "$s" ] && note="source grew since the backup"
    echo "| $t | $r | $s | $note |"
  else
    echo "| $t | $r |"
  fi
done
latest=$(q "SELECT filename FROM schema_migrations ORDER BY filename DESC LIMIT 1")
backup_time=$(q "SELECT max(created_at) FROM audit_logs")

echo
echo "## Timing"
echo
echo "| Step | Seconds |"
echo "|---|---:|"
echo "| Fetch | $(secs "$t0" "$t1") |"
echo "| Decrypt | $(secs "$t1" "$t2") |"
echo "| Restore (pg_restore, 4 jobs) | $(secs "$t2" "$t3") |"
echo "| Checks | $(secs "$t3" "$t4") |"
echo "| **Total (recovery time for this size)** | **$(secs "$t0" "$t4")** |"
echo
echo "Latest migration in the backup: \`$latest\`. Newest audit entry: $backup_time."
echo
if [ "$fails" -eq 0 ]; then
  echo "**Result: PASSED** ($DB$( [ "${KEEP_DRILL_DB:-0}" = "1" ] && echo " kept for app checks" || echo " dropped"))"
else
  echo "**Result: FAILED, $fails check(s)**"
  exit 1
fi
