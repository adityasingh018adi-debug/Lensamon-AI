#!/bin/sh
# Runs once when the Postgres container initialises an empty data directory.
set -e
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
  -v migrator_password="$LENSMON_MIGRATOR_PASSWORD" -v app_password="$LENSMON_APP_PASSWORD" \
  -f /docker-entrypoint-initdb.d/init.sql.in
if [ -n "${LENSMON_BACKUP_PASSWORD:-}" ]; then
  psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d lensmon -v backup_password="$LENSMON_BACKUP_PASSWORD" \
    -f /docker-entrypoint-initdb.d/backup-role.sql.in
fi
