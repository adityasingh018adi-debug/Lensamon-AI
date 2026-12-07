#!/usr/bin/env bash
# Writes the load tool's fixtures (sessions, AI cameras and rules, playback tokens) from a database
# seeded with seed.sql. The output holds live session tokens: keep it out of the repository and
# delete it after the test (cleanup.sql revokes the sessions by deleting the load test companies).
#
#   ADMIN_URL=postgres://… API=http://api:4000 AI_SERVICE_TOKEN=… MEDIA_HOOK_SECRET=… \
#     deploy/loadtest/fixtures.sh > /secure/tmp/fixtures.json
set -Eeuo pipefail
: "${ADMIN_URL:?}" "${API:?}" "${AI_SERVICE_TOKEN:?}" "${MEDIA_HOOK_SECRET:?}"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
# ADMIN_URL is the database superuser (or the managed database's admin), which row-level security does not limit.
q() { psql -X -q -t -A -v ON_ERROR_STOP=1 "$ADMIN_URL" -c "$1"; }
q "SELECT json_agg(json_build_object('token', token, 'role', role, 'tenantId', tenant_id)) FROM loadtest.sessions" > "$T/sessions.json"
q "SELECT json_agg(json_build_object('cameraId', r.camera_id, 'ruleId', r.id, 'tenantId', r.tenant_id))
   FROM ai_rules r JOIN tenants t ON t.id = r.tenant_id WHERE t.slug LIKE 'loadtest-%'" > "$T/cams.json"
# Playback tokens: issued by the API exactly as the web app does (session + CSRF), one per client admin.
# A token only allows a stream to START within 2 minutes, so generate them right before a run (PLAYBACK_TOKENS, default 200).
: > "$T/playback.jsonl"
n=0
for tok in $(q "SELECT token FROM loadtest.sessions WHERE role = 'client_admin' ORDER BY token LIMIT ${PLAYBACK_TOKENS:-200}"); do
  n=$((n + 1)); ip="10.200.$((n / 250)).$((n % 250))"
  curl -fsS -H "cookie: lm_session=$tok; __Host-lm_session=$tok" -H "x-forwarded-for: $ip" "$API/api/auth/me" > "$T/me.json"
  csrf=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["csrfToken"])' "$T/me.json")
  tenant=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["user"]["tenantId"])' "$T/me.json")
  cam=$(q "SELECT camera_id FROM ai_rules WHERE tenant_id = '$tenant' LIMIT 1")
  curl -fsS -X POST -H "cookie: lm_session=$tok; __Host-lm_session=$tok" -H "x-csrf-token: $csrf" -H "content-type: application/json" \
    -H "x-forwarded-for: $ip" -d '{}' "$API/api/tenant/cameras/$cam/playback" > "$T/p.json"
  python3 -c 'import json,sys; p=json.load(open(sys.argv[1])); print(json.dumps({"token": p["token"], "path": p["whepUrl"].split("://", 1)[1].split("/", 1)[1].removesuffix("/whep")}))' "$T/p.json" >> "$T/playback.jsonl"
done
AI_SERVICE_TOKEN="$AI_SERVICE_TOKEN" MEDIA_HOOK_SECRET="$MEDIA_HOOK_SECRET" python3 - "$T" <<'PY'
import json, os, sys
t = sys.argv[1]
print(json.dumps({"sessions": json.load(open(f"{t}/sessions.json")), "aiCameras": json.load(open(f"{t}/cams.json")),
  "playback": [json.loads(l) for l in open(f"{t}/playback.jsonl") if l.strip()],
  "aiToken": os.environ["AI_SERVICE_TOKEN"], "mediaHookSecret": os.environ["MEDIA_HOOK_SECRET"]}))
PY
