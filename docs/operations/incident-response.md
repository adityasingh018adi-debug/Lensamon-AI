# Incident response

Phase 8. Keep this short enough to follow at 3 a.m. Write down times and what you did as you go;
it becomes the incident note.

## Severity

| Level | Meaning | Response |
|---|---|---|
| **SEV1** | Site down, data exposed, or alerts not reaching customers | Start now. Status update to affected customers within 1 hour. |
| **SEV2** | A major feature broken (live view, AI alerts, payments) for many customers | Same working day |
| **SEV3** | Degraded or one customer affected | Next working day |

## Site down
<a id="site-down"></a>

1. **Confirm from outside**: `curl -sS -m 10 https://<domain>/api/health` from your laptop. If it
   works there, it may be the monitor or a regional network problem.
2. **Server reachable?** Try `ssh <server>`. If not, check the cloud console (instance status, disk,
   billing suspension).
3. `cd /opt/lensmon/deploy && docker compose -f docker-compose.prod.yml ps`. Anything not `healthy`?
   - `caddy` down or restarting: `docker compose logs --tail 100 caddy`. Certificate errors mean DNS or port 80.
   - `web` or `api` down: `logs --tail 200 api`. A config error at start-up is printed plainly (the API
     refuses unsafe production settings). Fix `.env`, then `up -d`.
   - The database is unreachable (`/api/health` → `database: down`): check the managed database's
     console (maintenance, storage full, connection limit). The app recovers on its own when the
     database returns.
4. **After a deploy?** Roll back: set `LENSMON_VERSION` to the previous tag and run `up -d`.
   Migrations are not reversed; they are written to be backward compatible for one release.
5. **Disk full:** `df -h` and `docker system df`. Prune old images (`docker image prune -a`), check local
   backups and logs.
6. When it is back, check Super Admin → System status (every queue *On schedule*) and Grafana, then
   write the incident note.

## Suspected data exposure (security incident)

1. **Contain.** Revoke exposed credentials straight away:
   - `SESSION_SECRET` (signs everyone out);
   - the API tokens;
   - the database passwords;
   - the S3 keys.
   If camera passwords may be exposed, rotate the encryption key (`deployment.md` §9) **and tell the
   affected clients to change their camera passwords**.
2. **Preserve evidence.** Copy the logs (`docker compose logs > incident-<date>.log`) and export the
   audit log (Super Admin → Audit log). Do not delete anything.
3. **Assess.** Which clients, what data, from when to when. The audit log records sign-ins, exports,
   live views and settings changes.
4. **Notify.** Under the DPDP Act and Rules, inform affected Data Fiduciaries (clients) and, where
   required, the Data Protection Board of India. Under CERT-In directions, report cyber incidents to
   CERT-In **within 6 hours** of noticing them. Have your lawyer confirm the current timelines
   (`docs/legal/README.md`).
5. **Fix and review.** Fix the root cause, add a test that would have caught it, and write a
   blameless review.

## Lost Super Admin access

A Super Admin whose phone and recovery codes are both gone:

```bash
docker compose -f docker-compose.prod.yml run --rm api node dist/scripts/reset-2fa.js owner@example.com
```

It signs that account out everywhere and is written to the audit log. The person sets up 2FA again
at the next sign-in.

## Data restore

Follow `backup-recovery.md`. Prefer PITR (restore to the minute before the problem into a **new**
database), then move the app to it or copy back the affected rows. Never restore over the live database.
