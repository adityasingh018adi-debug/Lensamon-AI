#!/usr/bin/env bash
# Prepares deploy/.env for docker-compose.prod.yml:
#  - fills every empty random secret (never overwrites a value that is already set),
#  - checks required settings and obvious mistakes,
#  - writes the monitoring target for the public site and the Alertmanager config if missing.
# Safe to run again.
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] || { cp .env.prod.example .env; echo "Created deploy/.env from the example. Fill in the domains, database, email and storage, then run ./setup.sh again."; }
chmod 600 .env
# Docker Compose reads "KEY=   # comment" as the value "# comment", so an empty setting followed by a comment
# would break start-up (e.g. SENTRY_DSN: Invalid URL). Empty such values properly.
if grep -qE '^[A-Z_0-9]+=[[:space:]]+#' .env; then
  sed -i -E 's/^([A-Z_0-9]+)=[[:space:]]+#.*$/\1=/' .env; echo "fixed empty settings that were followed by a comment"
fi

rand() { openssl rand -base64 "$1" | tr -d '\n/+=' | cut -c1-"$2"; }
fill() { # fill KEY VALUE (only when KEY= is empty)
  if grep -qE "^$1=\s*$" .env; then
    sed -i "s|^$1=.*|$1=$2|" .env; echo "generated $1"
  fi
}
fill REDIS_PASSWORD "$(rand 32 40)"
fill SESSION_SECRET "$(rand 48 64)"
fill CREDENTIALS_ENCRYPTION_KEYS "1:$(openssl rand -base64 32)"
fill MEDIAMTX_API_PASSWORD "$(rand 32 40)"
fill MEDIA_HOOK_SECRET "$(rand 32 40)"
fill MEDIA_TOKEN_SECRET "$(rand 32 40)"
fill AI_SERVICE_TOKEN "$(rand 36 48)"
fill GRAFANA_ADMIN_PASSWORD "$(rand 24 28)"

# Read values without executing the file (Compose env files are not shell scripts).
val() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/^[[:space:]]+//; s/[[:space:]]+$//'; }
problems=0
need() { local v; v="$(val "$1")"; if [ -z "$v" ] || [[ "$v" == *CHANGE_ME* ]] || [[ "$v" == *example.com* && "$1" != EMAIL_FROM && "$1" != ACME_EMAIL ]]; then echo "MISSING: $1"; problems=$((problems + 1)); fi; }
for k in LENSMON_DOMAIN LENSMON_MEDIA_DOMAIN ACME_EMAIL DATABASE_URL DATABASE_MIGRATOR_URL DATABASE_BACKUP_URL EMAIL_FROM SMTP_URL; do need "$k"; done
if [ "$(val STORAGE_DRIVER)" != "db" ]; then need S3_BUCKET; fi
[ -n "$(val BACKUP_AGE_RECIPIENT)" ] || { echo "MISSING: BACKUP_AGE_RECIPIENT (run: age-keygen -o lensmon-backup-key.txt on YOUR computer, put the public key here)"; problems=$((problems + 1)); }
db="$(val DATABASE_URL)"
[[ "$db" == *sslmode=* || "$db" == *@postgres:* ]] || echo "WARNING: DATABASE_URL has no sslmode; managed databases should use sslmode=require (or verify-full)"
[[ "$(val RAZORPAY_KEY_ID)" == rzp_test_* ]] && echo "NOTE: Razorpay is in TEST mode"
LENSMON_DOMAIN="$(val LENSMON_DOMAIN)"

mkdir -p ../infra/monitoring/targets secrets
chmod 700 secrets
printf -- '- targets: ["https://%s/api/health"]\n' "${LENSMON_DOMAIN}" > ../infra/monitoring/targets/site.yml
[ -f ../infra/monitoring/alertmanager.yml ] || { cp ../infra/monitoring/alertmanager.yml.example ../infra/monitoring/alertmanager.yml; echo "Created infra/monitoring/alertmanager.yml: set the SMTP server and the address that receives alerts."; }
[ -f secrets/alertmanager_smtp_password ] || { install -m 600 /dev/null secrets/alertmanager_smtp_password; echo "Put the alert email SMTP password in deploy/secrets/alertmanager_smtp_password"; }

if [ "$problems" -gt 0 ]; then echo "$problems setting(s) to fix in deploy/.env"; exit 1; fi
echo "deploy/.env looks complete. Next: docker compose -f docker-compose.prod.yml build && docker compose -f docker-compose.prod.yml run --rm migrate"
