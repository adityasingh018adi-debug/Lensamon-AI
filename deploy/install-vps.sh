#!/usr/bin/env bash
# One-step install of Lensmon AI on a single Ubuntu VPS (for example Hostinger KVM 4 or 8) for a pilot.
# The database (--profile db), evidence storage (--profile storage, SeaweedFS) and AI run on the same server.
# Guide: docs/operations/hostinger-vps.md
#
#   cd /opt/lensmon && sudo bash deploy/install-vps.sh
#
# On an on-site Windows PC instead (Docker Desktop + WSL Ubuntu + Tailscale; guide docs/operations/windows-pc-server.md):
#   cd ~/lensmon && bash deploy/install-vps.sh --pc
#
# Safe to run again: answers you gave are asked again, generated secrets are kept.
# It never prints a password or key. Type passwords only into this script, never into a chat.
#
# Settings can come from the environment instead of questions (the questions are skipped):
#   LENSMON_BASE_DOMAIN  (default lensmonai.com)   ACME_EMAIL   PUBLIC_IP   SSH_ALLOW_FROM
#   SMTP_USER  SMTP_PASSWORD  SMTP_HOST (default smtp.hostinger.com)  SMTP_PORT (default 465)
#   BACKUP_AGE_RECIPIENT  WITH_AI (1/0, default 1)
#   The mailbox and the backup key are required: without a terminal, the script stops early if either is missing.
#   SKIP_SYSTEM=1   do not install packages or change the firewall
#   SKIP_START=1    write the settings only; do not build or start anything
#   SKIP_ADMIN=1    do not ask to create the Super Admin
#   PC mode only: TS_NAME (the PC's name.tailnet.ts.net) and TS_IP (its 100.x address), detected when possible
set -euo pipefail
MODE=vps
case "${1:-}" in --pc) MODE=pc ;; "") ;; *) echo "Usage: install-vps.sh [--pc]"; exit 1 ;; esac

DEPLOY_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DEPLOY_DIR"
[ -f docker-compose.prod.yml ] || { echo "Run this from the Lensmon repository (deploy/docker-compose.prod.yml not found)."; exit 1; }

say()  { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }
ok()   { printf '   \033[32mOK\033[0m  %s\n' "$*"; }
warn() { printf '   \033[33m!!\033[0m  %s\n' "$*"; }
die()  { printf '\n\033[31mStopped:\033[0m %s\n' "$*"; exit 1; }
interactive() { [ -t 0 ]; }

# ask VAR "Question" "default" [secret]: keeps an environment value; otherwise asks (when there is a terminal).
ask() {
  local var="$1" q="$2" def="${3:-}" secret="${4:-}" ans=""
  if [ -n "${!var:-}" ]; then return; fi
  interactive || { printf -v "$var" '%s' "$def"; return; }
  if [ -n "$secret" ]; then read -r -s -p "   $q: " ans; echo; else read -r -p "   $q${def:+ [$def]}: " ans; fi
  printf -v "$var" '%s' "${ans:-$def}"
}

# ---- .env helpers. Values pass through the environment to awk, so no character needs escaping. ----
envget() { grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/^[[:space:]]+//; s/[[:space:]]+$//' || true; }
envset() { # envset KEY VALUE: replaces "KEY=..." or "# KEY=...", else appends
  K="$1" V="$2" awk 'BEGIN{k=ENVIRON["K"]; v=ENVIRON["V"]; done=0}
    { if (!done && ($0 ~ "^"k"=" || $0 ~ "^# *"k"=")) { print k"="v; done=1 } else print }
    END{ if (!done) print k"="v }' .env > .env.tmp && cat .env.tmp > .env && rm -f .env.tmp
}
unset_or_placeholder() { local v; v="$(envget "$1")"; [ -z "$v" ] || [[ "$v" == *CHANGE_ME* ]] || [[ "$v" == *example.* ]]; }
envkeep() { unset_or_placeholder "$1" && envset "$1" "$2" || true; } # set only if empty or a placeholder
secret() { openssl rand -hex "${1:-24}"; }                            # hex: safe inside URLs
urlenc() { V="$1" python3 -c 'import os, urllib.parse; print(urllib.parse.quote(os.environ["V"], safe=""))'; }

# ---------------------------------------------------------------------------------------------------
say "1/8 System packages and Docker"
if [ "$MODE" = pc ]; then
  docker info >/dev/null 2>&1 || die "Docker is not reachable. Start Docker Desktop and turn on Settings → Resources → WSL integration for this Ubuntu."
  ok "$(docker --version) (Docker Desktop)"
  SKIP_SYSTEM=1
elif [ "${SKIP_SYSTEM:-}" = 1 ]; then
  warn "SKIP_SYSTEM=1: not installing packages"
else
  [ "$(id -u)" = 0 ] || die "run with sudo (packages, firewall and Docker need root)"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq git curl openssl age ufw python3 cron unattended-upgrades dnsutils >/dev/null
  ok "packages"
  if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh >/dev/null; fi
  docker compose version >/dev/null || die "Docker Compose plugin missing (apt-get install docker-compose-plugin)"
  systemctl enable --now docker >/dev/null 2>&1 || true
  ok "$(docker --version)"
fi
for c in openssl python3 awk; do command -v "$c" >/dev/null || die "$c is not installed"; done

# ---------------------------------------------------------------------------------------------------
say "2/8 Questions"
detect_ip() { ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<NF;i++) if ($i=="src") print $(i+1)}' | head -1; }
if [ "$MODE" = pc ]; then
  TSEXE="$(command -v tailscale.exe || true)"
  [ -n "$TSEXE" ] || [ ! -x "/mnt/c/Program Files/Tailscale/tailscale.exe" ] || TSEXE="/mnt/c/Program Files/Tailscale/tailscale.exe"
  if [ -n "$TSEXE" ]; then
    : "${TS_IP:=$("$TSEXE" ip -4 2>/dev/null | tr -d '\r' | head -1 || true)}"
    : "${TS_NAME:=$("$TSEXE" status --json 2>/dev/null | tr -d '\r' | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null || true)}"
  else warn "tailscale.exe not found from WSL: type the PC's Tailscale name and IP (Tailscale app → this device)"; fi
  ask TS_NAME "This PC's Tailscale name (like desktop-ik50q9h.tail1234.ts.net)" ""
  ask TS_IP "This PC's Tailscale IP (starts with 100.)" ""
  [[ "$TS_NAME" == *.ts.net ]] || die "\"$TS_NAME\" is not a Tailscale name (it ends in .ts.net). Turn on MagicDNS and HTTPS in the Tailscale admin console."
  [[ "$TS_IP" =~ ^100\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "\"$TS_IP\" is not a Tailscale IP (100.x.y.z)"
  LENSMON_BASE_DOMAIN="${LENSMON_BASE_DOMAIN:-lensmonai.com}"; PUBLIC_IP="$TS_IP"; SSH_ALLOW_FROM=""
  ask ACME_EMAIL "Your email (for notices)" "$(envget ACME_EMAIL | grep -v example || true)"
else
  ask LENSMON_BASE_DOMAIN "Domain (the app will be app.<domain>, video at video.<domain>)" "lensmonai.com"
  LENSMON_BASE_DOMAIN="${LENSMON_BASE_DOMAIN#app.}"
  ask PUBLIC_IP "This server's public IPv4 address" "$(detect_ip)"
  ask ACME_EMAIL "Your email for HTTPS certificate notices" "$(envget ACME_EMAIL | grep -v example || true)"
  ask SSH_ALLOW_FROM "IP allowed to use SSH (empty = any; your current IP is shown)" "${SSH_CLIENT:+${SSH_CLIENT%% *}}"
fi
echo "   Email for alerts and invitations: a mailbox on your domain (Hostinger email works)."
ask SMTP_USER "Sending mailbox address (e.g. alerts@$LENSMON_BASE_DOMAIN)" "$(envget EMAIL_FROM | sed -nE 's/.*<([^>]+@[^>]+)>.*/\1/p' | grep -v example || true)"
if [ -n "$SMTP_USER" ] && unset_or_placeholder SMTP_URL; then ask SMTP_PASSWORD "Password of that mailbox (not shown)" "" secret; fi
SMTP_HOST="${SMTP_HOST:-smtp.hostinger.com}"; SMTP_PORT="${SMTP_PORT:-465}"
if unset_or_placeholder BACKUP_AGE_RECIPIENT 2>/dev/null; then
  echo "   Backups are encrypted with a key that must NOT live on this server. On your own computer run:"
  echo "     age-keygen -o lensmon-backup-key.txt     (keep that file safe, in two places)"
  ask BACKUP_AGE_RECIPIENT "Paste its public key (starts with age1)" ""
fi
WITH_AI="${WITH_AI:-1}"

[[ "$LENSMON_BASE_DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || die "\"$LENSMON_BASE_DOMAIN\" does not look like a domain"
[[ "$PUBLIC_IP" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die "\"$PUBLIC_IP\" is not an IPv4 address"
[[ "$ACME_EMAIL" == *@*.* ]] || die "an email address for certificate notices is needed"
[ -z "${BACKUP_AGE_RECIPIENT:-}" ] || [[ "$BACKUP_AGE_RECIPIENT" == age1* ]] || die "the backup key must be the PUBLIC key, starting with age1"
# Production settings refuse to start without these two, so stop here, before the long steps, with a clear reason.
if [ -z "${SMTP_USER:-}" ] && unset_or_placeholder SMTP_URL; then die "a sending mailbox is needed (set SMTP_USER and SMTP_PASSWORD, or run this in a terminal to be asked)"; fi
if [ -n "${SMTP_USER:-}" ] && unset_or_placeholder SMTP_URL && [ -z "${SMTP_PASSWORD:-}" ]; then die "the password of $SMTP_USER is needed (SMTP_PASSWORD, or run this in a terminal to be asked)"; fi
if [ -z "${BACKUP_AGE_RECIPIENT:-}" ] && unset_or_placeholder BACKUP_AGE_RECIPIENT 2>/dev/null; then die "a backup public key (age1...) is needed (BACKUP_AGE_RECIPIENT, or run this in a terminal to be asked)"; fi

# ---------------------------------------------------------------------------------------------------
say "3/8 Settings (deploy/.env)"
[ -f .env ] || cp .env.prod.example .env
chmod 600 .env
if [ "$MODE" = pc ]; then
  # Tailscale serve: https://<name> → Caddy, https://<name>:8443 → live video signalling.
  # Edge agents, on this PC or at a site with Tailscale, send video to this PC's Tailscale address.
  APP="$TS_NAME"; VIDEO="$TS_NAME:8443"
  envset MEDIA_RTSP_INGEST_URL "rtsp://$TS_IP:8554"
else
  APP="app.$LENSMON_BASE_DOMAIN"; VIDEO="video.$LENSMON_BASE_DOMAIN"
  envset MEDIA_RTSP_INGEST_URL "rtsp://$VIDEO:8554"
fi
envset LENSMON_DOMAIN "$APP"
envset LENSMON_MEDIA_DOMAIN "$VIDEO"
envset MEDIA_PUBLIC_HOST "$PUBLIC_IP"
envset ACME_EMAIL "$ACME_EMAIL"

# Database in this compose file. Passwords are generated once and kept on later runs.
for k in POSTGRES_SUPERUSER_PASSWORD LENSMON_MIGRATOR_PASSWORD LENSMON_APP_PASSWORD LENSMON_BACKUP_PASSWORD; do envkeep "$k" "$(secret)"; done
envset DATABASE_URL "postgres://lensmon_app:$(envget LENSMON_APP_PASSWORD)@postgres:5432/lensmon"
envset DATABASE_MIGRATOR_URL "postgres://lensmon_migrator:$(envget LENSMON_MIGRATOR_PASSWORD)@postgres:5432/lensmon"
envset DATABASE_BACKUP_URL "postgres://lensmon_backup:$(envget LENSMON_BACKUP_PASSWORD)@postgres:5432/lensmon"
ok "database: PostgreSQL on this server"

# Evidence snapshots in SeaweedFS on this server.
envset STORAGE_DRIVER s3
envkeep S3_BUCKET lensmon-evidence
envset S3_ENDPOINT "http://seaweedfs:8333"
envset S3_REGION us-east-1
envset S3_FORCE_PATH_STYLE true
envset S3_SERVER_SIDE_ENCRYPTION ""
envkeep S3_ACCESS_KEY_ID "lm$(secret 10)"
envkeep S3_SECRET_ACCESS_KEY "$(secret 24)"
K="$(envget S3_ACCESS_KEY_ID)" S="$(envget S3_SECRET_ACCESS_KEY)" python3 - <<'PY' > seaweedfs-s3.json
import json, os
print(json.dumps({"identities": [{"name": "lensmon", "credentials": [{"accessKey": os.environ["K"], "secretKey": os.environ["S"]}],
                                  "actions": ["Read", "Write", "List"]}]}))
PY
chmod 644 seaweedfs-s3.json   # read by the storage container; the folder below is closed to other users
chmod 750 "$DEPLOY_DIR"
ok "evidence storage: SeaweedFS on this server (bucket $(envget S3_BUCKET))"

if [ -n "$SMTP_USER" ]; then
  envset EMAIL_FROM "Lensmon AI <$SMTP_USER>"
  if [ -n "${SMTP_PASSWORD:-}" ]; then
    envset SMTP_URL "smtps://$(urlenc "$SMTP_USER"):$(urlenc "$SMTP_PASSWORD")@$SMTP_HOST:$SMTP_PORT"
    unset SMTP_PASSWORD
  fi
  ok "email: $SMTP_USER via $SMTP_HOST"
fi
[ -z "${BACKUP_AGE_RECIPIENT:-}" ] || envset BACKUP_AGE_RECIPIENT "$BACKUP_AGE_RECIPIENT"
CPUS="$(nproc)"
if [ "$MODE" = pc ]; then envset AI_CPUS "$(( CPUS > 3 ? CPUS / 2 : 1 ))"   # leave room for Windows and SmartPSS
else envset AI_CPUS "$(( CPUS > 2 ? CPUS - 2 : 1 ))"; fi
ok "AI may use $(envget AI_CPUS) of $CPUS CPU cores"

./setup.sh || die "fix the settings listed above in deploy/.env (nano deploy/.env), then run this script again"

# ---------------------------------------------------------------------------------------------------
say "4/8 DNS"
if [ "$MODE" = pc ]; then ok "Tailscale provides the name $APP (no DNS records needed)"; else
for h in "$APP" "$VIDEO"; do
  got="$(getent ahostsv4 "$h" 2>/dev/null | awk 'NR==1{print $1}' || true)"
  if [ "$got" = "$PUBLIC_IP" ]; then ok "$h → $got"
  else warn "$h points to '${got:-nothing}', not $PUBLIC_IP. Add an A record for it in hPanel (DNS records). HTTPS will start working once it does."
  fi
done
fi

# ---------------------------------------------------------------------------------------------------
say "5/8 Firewall"
if [ "$MODE" = pc ]; then
  ok "web and video listen on this PC's loopback only; Tailscale serves them over HTTPS"
  serve_ok=0
  if [ -n "${TSEXE:-}" ] && "$TSEXE" serve --bg --https=443 http://127.0.0.1:8080 >/dev/null 2>&1 \
     && "$TSEXE" serve --bg --https=8443 http://127.0.0.1:8889 >/dev/null 2>&1; then serve_ok=1; ok "tailscale serve: https://$APP and https://$VIDEO"; fi
  if [ "$serve_ok" = 0 ]; then
    warn "Run these in PowerShell (as Administrator) on this PC:"
    echo "       tailscale serve --bg --https=443 http://127.0.0.1:8080"
    echo "       tailscale serve --bg --https=8443 http://127.0.0.1:8889"
  fi
  warn "Allow live video and Edge devices on the Tailscale network only, in PowerShell (as Administrator):"
  echo '       New-NetFirewallRule -DisplayName "Lensmon live video" -Direction Inbound -Protocol UDP -LocalPort 8189 -InterfaceAlias Tailscale -Action Allow'
  echo '       New-NetFirewallRule -DisplayName "Lensmon Edge video" -Direction Inbound -Protocol TCP -LocalPort 8554 -InterfaceAlias Tailscale -Action Allow'
elif [ "${SKIP_SYSTEM:-}" = 1 ]; then warn "SKIP_SYSTEM=1: firewall not changed"
else
  ufw --force reset >/dev/null
  ufw default deny incoming >/dev/null && ufw default allow outgoing >/dev/null
  if [ -n "$SSH_ALLOW_FROM" ]; then ufw allow from "$SSH_ALLOW_FROM" to any port 22 proto tcp >/dev/null; ok "SSH only from $SSH_ALLOW_FROM"
  else ufw allow 22/tcp >/dev/null; warn "SSH open to everyone; use key login and disable password login"; fi
  ufw allow 80,443/tcp >/dev/null; ufw allow 443/udp >/dev/null; ufw allow 8189/udp >/dev/null; ufw allow 8554/tcp >/dev/null
  ufw --force enable >/dev/null
  ok "open: 80, 443 (web), 8189/udp (live video), 8554 (Edge devices)"
  warn "Also add the same rules in hPanel → VPS → Security → Firewall"
fi

[ "${SKIP_START:-}" = 1 ] && { say "SKIP_START=1: settings written, nothing started"; exit 0; }

# ---------------------------------------------------------------------------------------------------
FILES=(-f docker-compose.prod.yml); [ "$MODE" = pc ] && FILES+=(-f docker-compose.pc.yml)
PROFILES=(--profile db --profile storage); [ "$WITH_AI" = 1 ] && PROFILES+=(--profile ai)
dc() { docker compose "${FILES[@]}" "${PROFILES[@]}" "$@"; }
dc config -q || die "Docker Compose could not read the configuration (PC mode needs Docker Desktop 4.27 or newer)"

say "6/8 Build (10–20 minutes the first time)"
dc build
ok "images built"

say "7/8 Database, storage and start"
dc up -d postgres seaweedfs
for i in $(seq 1 60); do dc exec -T postgres pg_isready -U postgres >/dev/null 2>&1 && break; sleep 2; [ "$i" = 60 ] && die "PostgreSQL did not start: docker compose -f docker-compose.prod.yml --profile db logs postgres"; done
ok "PostgreSQL ready"
BUCKET="$(envget S3_BUCKET)"
for i in $(seq 1 30); do
  out="$(echo "s3.bucket.list" | dc exec -T seaweedfs weed shell 2>/dev/null || true)"
  if grep -qw "$BUCKET" <<<"$out"; then ok "bucket $BUCKET exists"; break; fi
  echo "s3.bucket.create -name $BUCKET" | dc exec -T seaweedfs weed shell >/dev/null 2>&1 || true
  sleep 3; [ "$i" = 30 ] && die "could not create the storage bucket: docker compose -f docker-compose.prod.yml --profile storage logs seaweedfs"
done
dc --profile tools run --rm migrate || die "migration failed. If it says 'password authentication failed', the database was first created
  with other passwords (an older deploy/.env). Put that older deploy/.env back. Only on a fresh server with no data may you
  instead delete the database (docker compose -f docker-compose.prod.yml --profile db down; docker volume rm <project>_pg_data)."
ok "database migrated"
dc up -d
ok "all services started"

say "8/8 Checks"
health=""
for i in $(seq 1 40); do
  health="$(dc exec -T api node -e 'fetch("http://localhost:4000/api/health").then(r=>r.text()).then(t=>console.log(t)).catch(e=>console.log("ERR "+e.message))' 2>/dev/null || true)"
  [[ "$health" == *'"status":"ok"'* ]] && break; sleep 3
done
if [[ "$health" == *'"status":"ok"'* ]]; then ok "API healthy inside the server"; else warn "API health: ${health:-no answer}. See: docker compose -f docker-compose.prod.yml logs api"; fi
if curl -fsS -m 10 "https://$APP/api/health" >/dev/null 2>&1; then ok "https://$APP is live with a valid certificate"
else warn "https://$APP not reachable yet (DNS or certificate still pending). Caddy keeps retrying."; fi

if [ "${SKIP_ADMIN:-}" != 1 ] && interactive; then
  read -r -p "   Create (or reset) the Super Admin login now? [Y/n] " a
  if [[ ! "$a" =~ ^[Nn] ]]; then dc run --rm -it api node dist/scripts/create-super-admin.js; fi
fi

if [ -n "$(envget BACKUP_S3_ACCESS_KEY_ID)" ] && [ "$MODE" = pc ]; then
  dc --profile backup build backup
  ok "backup image built. Schedule it in Windows (PowerShell as Administrator):"
  echo "       schtasks /Create /TN \"Lensmon backup\" /SC DAILY /ST 02:15 /RU SYSTEM /TR \"wsl.exe -d ${WSL_DISTRO_NAME:-Ubuntu} -u root -- bash -lc 'cd $DEPLOY_DIR && docker compose -f docker-compose.prod.yml -f docker-compose.pc.yml --profile backup run --rm backup'\""
elif [ -n "$(envget BACKUP_S3_ACCESS_KEY_ID)" ]; then
  dc --profile backup build backup
  # Ubuntu's cron follows the server clock (Hostinger VPSs are usually on UTC): 02:15 India time = 20:45 UTC.
  if [ "$(date +%z)" = "+0530" ]; then WHEN="15 2"; else WHEN="45 20"; [ "$(date +%z)" = "+0000" ] || warn "server clock is $(date +%Z), not UTC: check the time in /etc/cron.d/lensmon-backup"; fi
  cat > /etc/cron.d/lensmon-backup <<EOF
$WHEN * * * root cd $DEPLOY_DIR && docker compose -f docker-compose.prod.yml --profile backup run --rm backup >> /var/log/lensmon-backup.log 2>&1
EOF
  ok "nightly backup at 02:15 India time"
else
  warn "No backup bucket yet: fill BACKUP_S3_* in deploy/.env (see the guide, step 8) and run this script again"
fi

if [ "$MODE" = pc ]; then cat <<EOF

Done.
  App:   https://$APP   (from this PC and any device signed in to your Tailscale network)
  Keep a copy of deploy/.env in your password manager now. Without CREDENTIALS_ENCRYPTION_KEYS,
  saved camera passwords cannot be recovered.
  Next (docs/operations/windows-pc-server.md):
    1. Docker Desktop: turn on "Start Docker Desktop when you sign in"; Windows: Sleep = Never.
    2. Install Tailscale on your phone and sign in with the same account; open https://$APP.
    3. Lensmon → Cameras → Edge devices → Add → Windows PC tab. Follow it on a PC on the cameras' network
       (this one, or the site PC with Tailscale signed in to the same network). API address: https://$APP.
    4. Cameras → Import from NVR, using that Edge device.
EOF
exit 0
fi
cat <<EOF

Done.
  App:         https://$APP      (sign in as the Super Admin; two-factor set-up is forced)
  Live video:  https://$VIDEO
  Keep a copy of deploy/.env in your password manager now. Without CREDENTIALS_ENCRYPTION_KEYS,
  saved camera passwords cannot be recovered.
  Next: create the client company, then the Edge device on the SmartPSS PC (docs/operations/hostinger-vps.md, step 7).
EOF
