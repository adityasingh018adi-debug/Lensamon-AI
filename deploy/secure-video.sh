#!/usr/bin/env bash
# Encrypts camera video from Edge devices (RTSPS). The public port stays 8554, so no firewall change is needed; it
# stops accepting unencrypted video. Edge devices pick up the new address by themselves within about 30 seconds.
# If anything does not work, the previous settings are put back. Safe to run again.
#
#   bash /opt/lensmon/deploy/secure-video.sh
set -euo pipefail
cd "$(dirname "$0")"
say() { echo "== $*"; }
die() { echo "FAILED: $*" >&2; exit 1; }
[ -f .env ] || die "deploy/.env not found"
dc() { docker compose -f docker-compose.prod.yml "$@"; }
envget() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/[[:space:]]+$//' || true; }
envset() { K="$1" V="$2" awk 'BEGIN{k=ENVIRON["K"]; v=ENVIRON["V"]} index($0, k"=")==1 {next} {print} END{print k"="v}' .env > .env.tmp && cat .env.tmp > .env && rm -f .env.tmp; }

VIDEO="$(envget LENSMON_MEDIA_DOMAIN)"; VIDEO="${VIDEO%%:*}"
[ -n "$VIDEO" ] || die "LENSMON_MEDIA_DOMAIN is empty"

# How many cameras are sending video now. $1: rtspsessions (plain) or rtspssessions (encrypted).
count() {
  dc exec -T api node -e '
    const e = process.env, u = e.MEDIAMTX_API_USER || "lensmon-api";
    fetch(`${e.MEDIAMTX_API_URL}/v3/${process.argv[1]}/list?itemsPerPage=1000`, { headers: { authorization: "Basic " + Buffer.from(`${u}:${e.MEDIAMTX_API_PASSWORD}`).toString("base64") } })
      .then((r) => r.ok ? r.json() : { items: [] }).then((d) => console.log(new Set((d.items || []).filter((s) => s.state === "publish").map((s) => s.path.split("/")[1])).size)).catch(() => console.log(0))' "$1" | tr -dc 0-9
}

say "1/3 Finding the certificate of $VIDEO"
crt="$(dc exec -T caddy find /data/caddy/certificates -name "$VIDEO.crt" | tr -d '\r' | head -1)"
[ -n "$crt" ] || die "no certificate found for $VIDEO"
before="$(count rtspsessions)"; already="$(count rtspssessions)"
echo "   cameras sending now: ${before:-0} unencrypted, ${already:-0} encrypted"
want=$(( ${before:-0} + ${already:-0} ))
[ "$want" -gt 0 ] || die "no camera is sending video now, so the change cannot be checked. Start the factory computer and run this again."

umask 077
cp -p .env .env.before-secure-video
rollback() {
  trap - ERR INT TERM
  echo "Something did not work. Putting the previous settings back." >&2
  cat .env.before-secure-video > .env; rm -f .env.before-secure-video
  dc up -d mediamtx api worker || true
  exit 1
}
trap rollback ERR INT TERM

say "2/3 Turning on encryption (video stops for about a minute)"
envset MEDIA_RTSP_ENCRYPTION optional
envset MEDIA_RTSP_CERT "/caddy/${crt#/data/}"
envset MEDIA_RTSP_KEY "/caddy/${crt#/data/}"
sed -i -E 's#^(MEDIA_RTSP_KEY=.*)\.crt$#\1.key#' .env
envset MEDIA_RTSP_PUBLIC_TARGET 8322
dc up -d mediamtx
ok=
for _ in $(seq 15); do
  if echo | timeout 5 openssl s_client -connect "$VIDEO:8554" -servername "$VIDEO" -verify_hostname "$VIDEO" -verify_return_error >/dev/null 2>&1; then ok=1; break; fi
  sleep 2
done
[ -n "$ok" ] || { echo "   port 8554 does not answer with a valid certificate" >&2; false; }

say "3/3 Moving the cameras (up to 4 minutes)"
envset MEDIA_RTSP_INGEST_URL "rtsps://$VIDEO:8554"
dc up -d --wait --wait-timeout 120 api
dc up -d worker
moved=0
for _ in $(seq 24); do
  sleep 10; moved="$(count rtspssessions)"; moved="${moved:-0}"
  echo "   encrypted: $moved of $want"
  [ "$moved" -ge "$want" ] && break
done
# One camera may have been offline by chance; it uses the new address when it returns.
[ $(( moved * 10 )) -ge $(( want * 8 )) ] || { echo "   only $moved of $want cameras moved" >&2; false; }

trap - ERR INT TERM
rm -f .env.before-secure-video
say "DONE: camera video is encrypted."
