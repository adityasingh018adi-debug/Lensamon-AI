#!/usr/bin/env bash
# Keeps the website on the server up to date with the deployment branch.
#
#   autodeploy.sh --install   set up the 5-minute schedule, then deploy now
#   autodeploy.sh             (cron) deploy new website changes, if any
#   autodeploy.sh --all       deploy everything by hand, including API, AI and database migrations
#
# The scheduled run only handles website changes (apps/web, apps/edge, docs, tests). Anything else, such as API or database
# changes, waits for --all. A deploy counts as done only after it succeeds, so a failed one is retried.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

REPO=${LENSMON_DIR:-/opt/lensmon}
BRANCH=${LENSMON_BRANCH:-claude/lucid-bardeen-7w5eye}
MARK=${LENSMON_DEPLOY_MARK:-/var/lib/lensmon-deployed}
LOCK=${LENSMON_DEPLOY_LOCK:-/var/lock/lensmon-autodeploy.lock}
CRON=${LENSMON_DEPLOY_CRON:-/etc/cron.d/lensmon-autodeploy}
LOG=/var/log/lensmon-autodeploy.log
MODE=${1:-}
say() { echo "$(date -Is) $*"; }
trap 'say "FAILED at line $LINENO; will retry on the next run"' ERR

if [ "$MODE" = --install ]; then
  echo "*/5 * * * * root /bin/bash $REPO/deploy/autodeploy.sh >> $LOG 2>&1" > "$CRON"
  chmod 644 "$CRON"
  rm -f /usr/local/bin/lensmon-autodeploy
  say "schedule installed"
fi

exec 9>"$LOCK"
if [ -z "$MODE" ]; then flock -n 9 || exit 0
else flock -w 600 9 || { say "another deploy is still running; try again in a few minutes"; exit 1; }; fi

cd "$REPO"
git fetch -q origin "$BRANCH"
new=$(git rev-parse FETCH_HEAD)
old=$(cat "$MARK" 2>/dev/null || true)
if [ "$new" = "$old" ] && [ "$MODE" != --all ]; then [ -z "$MODE" ] || say "already up to date"; exit 0; fi

if [ -n "$old" ] && [ "$MODE" != --all ]; then
  other=$(git diff --name-only "$old" "$new" -- . ':!apps/web' ':!apps/edge' ':!apps/api/test' ':!e2e' ':!docs' ':!*.md' ':!deploy/autodeploy.sh')
  if [ -n "$other" ]; then
    say "waiting: ${new:0:7} changes more than the website. Run: bash $REPO/deploy/autodeploy.sh --all"
    exit 0
  fi
fi

say "deploying ${new:0:7}"
before=$(git rev-parse HEAD)
git merge -q --ff-only "$new"
# Bash still runs the old copy of this file: start the new one when it changed.
git diff --quiet "$before" HEAD -- deploy/autodeploy.sh || exec /bin/bash "$REPO/deploy/autodeploy.sh" $MODE
cd deploy
dc() { docker compose -f docker-compose.prod.yml "$@"; }
if [ "$MODE" = --all ]; then
  # The AI service is in its own profile, so "up" alone leaves it out. Update it when this server runs it.
  AI=$(dc --profile ai ps -aq ai)
  dc build api web
  [ -z "$AI" ] || dc --profile ai build ai
  dc --profile tools run --rm migrate
  dc up -d
  [ -z "$AI" ] || dc --profile ai up -d ai
else
  dc build web
fi
# Counts as deployed only once the website passes its health check.
dc up -d --wait --wait-timeout 180 web
echo "$new" > "$MARK"
say "deployed ${new:0:7}"
