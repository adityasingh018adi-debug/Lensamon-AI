#!/usr/bin/env bash
# Lensmon AI database backup: pg_dump (custom format) → checked → encrypted with age → object storage.
#
# The server holds only the age *public* key (BACKUP_AGE_RECIPIENT), so a stolen server or bucket
# cannot read old backups. Keep the private key offline (password manager + paper copy).
#
# Environment:
#   DATABASE_BACKUP_URL    postgres://lensmon_backup:…@host:5432/lensmon  (BYPASSRLS read-only role)
#   BACKUP_AGE_RECIPIENT   age1…  (one or more, space-separated)
#   BACKUP_DIR             local folder (default /backups)
#   BACKUP_KEEP_LOCAL      local copies to keep (default 7)
#   BACKUP_S3_BUCKET       bucket for off-site copies (optional; set a lifecycle rule to expire after 35 days)
#   BACKUP_S3_ENDPOINT     for non-AWS S3 (R2, Spaces, B2 …); AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
#   BACKUP_S3_REGION       default ap-south-1
#   BACKUP_PING_URL        optional dead-man's switch (e.g. healthchecks.io): pinged on success, /fail on failure
set -Eeuo pipefail

: "${DATABASE_BACKUP_URL:?DATABASE_BACKUP_URL is required}"
: "${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT (age public key) is required}"
DIR="${BACKUP_DIR:-/backups}"
KEEP="${BACKUP_KEEP_LOCAL:-7}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
NAME="lensmon-${TS}.dump.age"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"; rm -f "$DIR/$NAME.partial"' EXIT

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" >&2; }
fail() {
  log "BACKUP FAILED: $*"
  [ -n "${BACKUP_PING_URL:-}" ] && curl -fsS -m 10 --retry 3 "${BACKUP_PING_URL%/}/fail" >/dev/null 2>&1 || true
  exit 1
}
trap 'fail "line $LINENO"' ERR

mkdir -p "$DIR"
recipients=()
for r in $BACKUP_AGE_RECIPIENT; do recipients+=(-r "$r"); done

# pg_dump must be at least the server's version, minor included. An older pg_dump can read a newer
# server but may copy internal settings an older server rejects on restore (seen in the 2026-12-06
# drill: pg_dump 16.15 against server 16.16 wrote "pg_attver" column options that 16.15 refuses).
ver_num() { awk -F. '{ printf "%d%04d", $1, $2 }' <<< "$1"; }
server_ver=$(psql -X -t -A --no-password -d "$DATABASE_BACKUP_URL" -c "SHOW server_version" | grep -oE '^[0-9]+\.[0-9]+')
dump_ver=$(pg_dump --version | grep -oE '[0-9]+\.[0-9]+' | head -1)
if [ "$(ver_num "$dump_ver")" -lt "$(ver_num "$server_ver")" ]; then
  fail "pg_dump $dump_ver is older than the database server $server_ver: update the backup image (deploy/backup/Dockerfile)"
fi

log "dumping database (server $server_ver, pg_dump $dump_ver)"
# The dump is read twice as it streams: by age to encrypt it, and by pg_restore, which reads and
# decompresses the whole archive (writing the SQL to /dev/null) to prove it is complete and
# readable. Plain-text data never touches the disk.
pg_dump --format=custom --compress=6 --no-password --dbname="$DATABASE_BACKUP_URL" \
  | tee >(pg_restore --verbose --file=/dev/null 2> "$TMP/verify.log"; echo $? > "$TMP/verify.rc") \
  | age "${recipients[@]}" > "$DIR/$NAME.partial"
for _ in $(seq 1 600); do [ -s "$TMP/verify.rc" ] && break; sleep 0.1; done
[ "$(cat "$TMP/verify.rc" 2>/dev/null)" = "0" ] || fail "archive check failed: $(tail -3 "$TMP/verify.log" 2>/dev/null)"
entries=$(grep -c 'processing item\|creating ' "$TMP/verify.log" || true)
tables=$(grep -c 'processing data for table' "$TMP/verify.log" || true)
[ "$tables" -gt 30 ] || fail "archive holds data for only $tables tables (expected the full schema)"
mv "$DIR/$NAME.partial" "$DIR/$NAME"
size=$(stat -c %s "$DIR/$NAME")
sha=$(sha256sum "$DIR/$NAME" | cut -d' ' -f1)
printf '{"file":"%s","bytes":%s,"sha256":"%s","objects":%s,"tables_with_data":%s}\n' "$NAME" "$size" "$sha" "$entries" "$tables" > "$DIR/$NAME.json"
log "wrote $NAME ($size bytes, $tables tables, sha256 $sha)"

if [ -n "${BACKUP_S3_BUCKET:-}" ]; then
  endpoint=()
  [ -n "${BACKUP_S3_ENDPOINT:-}" ] && endpoint=(--endpoint-url "$BACKUP_S3_ENDPOINT")
  export AWS_DEFAULT_REGION="${BACKUP_S3_REGION:-ap-south-1}"
  for f in "$NAME" "$NAME.json"; do
    aws "${endpoint[@]}" s3 cp --only-show-errors "$DIR/$f" "s3://$BACKUP_S3_BUCKET/db/$f"
  done
  # Read back the size to make sure the upload is complete.
  remote=$(aws "${endpoint[@]}" s3api head-object --bucket "$BACKUP_S3_BUCKET" --key "db/$NAME" --query ContentLength --output text)
  [ "$remote" = "$size" ] || fail "uploaded size $remote differs from local $size"
  log "uploaded to s3://$BACKUP_S3_BUCKET/db/$NAME"
fi

# Keep the newest $KEEP local copies.
ls -1t "$DIR"/lensmon-*.dump.age 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do rm -f "$old" "$old.json"; done

[ -n "${BACKUP_PING_URL:-}" ] && curl -fsS -m 10 --retry 3 "$BACKUP_PING_URL" >/dev/null 2>&1 || true
log "backup complete"
