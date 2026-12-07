# Deployment (production runbook)

Phase 8. This is the procedure for the first production server and for every update. Each step
says what to check. Everything referenced here is in the repository:

- `deploy/docker-compose.prod.yml`: the production stack
- `deploy/setup.sh`: generates secrets and checks settings
- `deploy/Caddyfile`: TLS and routing
- `deploy/backup/`: backups and restore drills
- `infra/monitoring/`: Prometheus, Alertmanager and Grafana

**Owner decisions needed before launch** (not things code can do):
- a domain;
- a cloud account in an India region;
- a managed PostgreSQL;
- an email provider (with SPF/DKIM/DMARC);
- Razorpay live keys;
- legal review of the drafts in `docs/legal/`;
- an external penetration test.

See `launch-checklist.md`.

## 1. Recommended layout

| Part | Recommendation (India) | Why |
|---|---|---|
| App server | One VM, 4–8 vCPU / 16 GB, Ubuntu 24.04, e.g. AWS EC2 `ap-south-1` (Mumbai), DigitalOcean BLR1, E2E Networks | Runs Caddy, web, API, worker, Redis and MediaMTX from `docker-compose.prod.yml`. The load test reached ~450 req/s on 4 vCPU with the database on the same box (`load-test-2026-12.md`). |
| Database | **Managed PostgreSQL 16** with **point-in-time recovery** (7–35 days), private networking, TLS: AWS RDS `ap-south-1`, DigitalOcean Managed PG BLR1, Azure Central India | PITR, patching and failover are not worth running yourself. `--profile db` (self-hosted) is for small pilots only. |
| Evidence | S3-compatible bucket, **private**, same region: AWS S3, Cloudflare R2, DO Spaces BLR1. Or `--profile storage` (SeaweedFS) on a separate disk for pilots | See `object-storage.md` |
| Backups | A **different** bucket, ideally a different account, plus the age private key **offline** | See `backup-recovery.md` |
| AI | `--profile ai` on the app server for a few cameras; a separate CPU or GPU node as cameras grow | Sizing in `docs/ai-evaluation.md`: ~4 cameras per CPU core with YOLOX-Tiny |
| Monitoring | `--profile monitoring` on the app server (Prometheus, Alertmanager, Grafana on 127.0.0.1:3001, node and blackbox exporters), plus an **outside** uptime check | See `monitoring.md` |

Data residency: keep the database, evidence bucket and backups in India regions. Then fill the hosting
provider and region placeholder in the privacy policy draft (`docs/legal/privacy-policy.md`,
`[[cloud hosting provider, region]]`) to match.

## 2. DNS and network

1. Create A (and AAAA) records for `LENSMON_DOMAIN` (e.g. `app.example.in`) and `LENSMON_MEDIA_DOMAIN`
   (e.g. `video.example.in`) pointing to the server, **before** the first start: Caddy requests
   Let's Encrypt certificates on start-up.
2. Firewall (cloud security group): allow **80/tcp, 443/tcp, 443/udp** (HTTP/3), **8189/udp**
   (WebRTC media) and **8554/tcp** (Edge devices publishing RTSP; use 8322 with RTSPS). Allow SSH only
   from your IP. Nothing else: Grafana listens on 127.0.0.1 (reach it with
   `ssh -L 3001:127.0.0.1:3001 server`), metrics and the database stay on the private network.
3. The database must accept connections only from the app server (private network or IP allow-list), with TLS.

## 3. Database roles

On the managed database, as its admin user, run these (fill the passwords from a password generator):

```bash
psql "$ADMIN_URL" -v migrator_password="…" -v app_password="…" -f infra/postgres/init.sql
```

```bash
psql "$ADMIN_URL/lensmon" -v backup_password="…" -f infra/postgres/backup-role.sql
```

You get three roles:
- `lensmon_migrator` owns the schema and runs migrations.
- `lensmon_app` is the runtime role. It has no superuser rights, cannot bypass RLS and cannot
  change or delete audit logs.
- `lensmon_backup` is read-only and may bypass RLS, which `pg_dump` needs.

The restore drill checks all three properties.

## 4. Configure

```bash
git clone … lensmon && cd lensmon/deploy && ./setup.sh
```

The first run creates `deploy/.env` from `.env.prod.example`. Fill in:
- the domains;
- the three database URLs (`?sslmode=require`);
- `EMAIL_FROM` and `SMTP_URL`;
- the S3 bucket and its keys;
- `BACKUP_AGE_RECIPIENT`. Run `age-keygen -o lensmon-backup-key.txt` **on your own computer**, then put
  only the public key on the server.

Then run `./setup.sh` again. It generates every empty secret, refuses obvious mistakes (`CHANGE_ME`,
example domains, a missing backup key), writes the monitoring target and creates the Alertmanager
config for you to edit. `deploy/.env` is `chmod 600` and git-ignored.

**Secrets from files.** Any setting can be given as `NAME_FILE=/run/secrets/name` instead of
`NAME=value`, for Docker or Kubernetes secrets or a secrets manager agent. Keep a copy of
`CREDENTIALS_ENCRYPTION_KEYS` and `SESSION_SECRET` **outside** the server (password manager). Losing the
encryption key makes every stored camera password and 2FA secret unrecoverable.

## 5. Email (SMTP) and sender reputation

Use a transactional provider: Amazon SES `ap-south-1`, Zoho ZeptoMail, Postmark or Brevo. For the
sending domain:
- **SPF**: `v=spf1 include:<provider> -all`
- **DKIM**: the provider's CNAME/TXT records
- **DMARC**: `v=DMARC1; p=quarantine; rua=mailto:dmarc@<domain>`

Then check Super Admin → System status → *Email delivery (SMTP)* reads **Healthy**. The API logs in to
the SMTP server; it does not just assume it works. Send a test invitation to a Gmail and an Outlook
address and confirm it is not in spam.

## 6. Build, migrate, create the owner, start

```bash
docker compose -f docker-compose.prod.yml build
```

```bash
docker compose -f docker-compose.prod.yml --profile tools run --rm migrate
```

```bash
docker compose -f docker-compose.prod.yml run --rm -it api node dist/scripts/create-super-admin.js
```

```bash
docker compose -f docker-compose.prod.yml --profile monitoring up -d
```

Add `--profile ai` when AI is used and `--profile db --profile storage` for a self-hosted pilot. Check:
1. `https://<domain>/api/health` returns `"status":"ok"` with every dependency `ok`
   (`ai_service` `not_configured` is fine when AI is off).
2. `http://<domain>` redirects to HTTPS. The response has HSTS, CSP and `X-Frame-Options`, and no
   `Server` header. `https://<domain>/api/internal/ai/assignments` returns 404.
3. Sign in as the Super Admin. Two-factor set-up is forced on the first sign-in. Save the recovery codes offline.
4. Super Admin → **System status**: all dependencies healthy, migrations at the latest file, every
   queue *On schedule* within a few minutes.
5. Grafana (through the SSH tunnel): the *Lensmon overview* dashboard has data. Prometheus → Alerts has
   no firing alerts except ones you expect.

All containers run read-only, as a non-root user, with no Linux capabilities (Redis keeps three), log
rotation and health checks.

## 7. Backups (do this on day one)

Cron on the host, nightly at 02:15 India time:

```bash
15 2 * * * cd /opt/lensmon/deploy && docker compose -f docker-compose.prod.yml --profile backup run --rm backup >> /var/log/lensmon-backup.log 2>&1
```

Set `BACKUP_PING_URL` (healthchecks.io or similar) so a missed backup alerts you. Add a lifecycle rule
on the backup bucket to delete objects after 35 days. **Run a restore drill before launch** and monthly
after (`backup-recovery.md`; the first recorded drill is `restore-drills/2026-12-06.md`). The backup
refuses to run with a `pg_dump` older than the database server; rebuild the backup image when the
database's minor version changes.

## 8. Updating

```bash
git pull && docker compose -f docker-compose.prod.yml build
```

```bash
docker compose -f docker-compose.prod.yml --profile tools run --rm migrate && docker compose -f docker-compose.prod.yml up -d
```

- Migrations are forward-only and checksummed. A changed, already-applied migration file aborts the run.
- Take a backup (or note the PITR time) before migrating.
- Set `LENSMON_VERSION` to the release tag so error reports and System status show the release.
- Rolling back means redeploying the previous images; a migration is not undone.

## 9. Rotating the encryption key

`CREDENTIALS_ENCRYPTION_KEYS` encrypts camera passwords and two-factor secrets (AES-256-GCM, versioned).
Rotate it yearly, or at once if the key may have leaked:

1. Generate a key: `openssl rand -base64 32`. Append it as the next version and **keep the old one**:
   `CREDENTIALS_ENCRYPTION_KEYS=1:<old>,2:<new>`. Restart api and worker. New data now uses version 2.
2. Re-encrypt what exists. Check the counts first, then run it, then check again:

   ```bash
   docker compose -f docker-compose.prod.yml run --rm api node dist/scripts/rotate-encryption-key.js --dry-run
   ```

   ```bash
   docker compose -f docker-compose.prod.yml run --rm api node dist/scripts/rotate-encryption-key.js
   ```

3. When a dry run reports 0 and 0, remove version 1 from the setting and restart. Backups taken before
   the rotation still need the old key, so keep it offline until they expire (35 days).

Other secrets can be replaced and the service restarted:
- `SESSION_SECRET`: everyone signs in again.
- `MEDIA_TOKEN_SECRET`: open live views reconnect.
- `AI_SERVICE_TOKEN`, `MEDIA_HOOK_SECRET`, `MEDIAMTX_API_PASSWORD`: restart every service that uses them.

## 10. GPU inference node (optional)

`deploy/docker-compose.gpu.yml` builds the AI image with `onnxruntime-gpu` (CUDA 12, cuDNN 9) and
reserves an NVIDIA GPU:

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.gpu.yml --profile ai up -d --build ai
```

It needs the NVIDIA driver and the NVIDIA Container Toolkit on the host. `GET /health` on the AI
service lists `model.providers`; it must start with `CUDAExecutionProvider`, otherwise it fell back to
CPU. **Not tested yet** (no GPU was available in Phase 8); measure it before selling GPU-based plans.

## Live video (media gateway)
1. Generate three secrets (`openssl rand -base64 32`) for `MEDIAMTX_API_PASSWORD`, `MEDIA_HOOK_SECRET`
   and `MEDIA_TOKEN_SECRET`, and set `MEDIA_GATEWAY_ENABLED=true`.
2. Set `MEDIA_PUBLIC_WEBRTC_URL` to the public HTTPS origin of the gateway's WebRTC port. For example, proxy
   `https://video.example.com` → `mediamtx:8889`. Set `MEDIA_PUBLIC_HOST` to the server's public IP and open
   **8189/udp** for media.
3. Set `MEDIA_RTSP_INGEST_URL` to the public address Edge devices publish to (`rtsp://video.example.com:8554`).
   For production, enable RTSPS in `infra/mediamtx/mediamtx.yml` (`rtspEncryption: "strict"` with a
   certificate) and use `rtsps://…:8322`.
4. **Never** publish the gateway's control API (9997) or the API's `/api/internal/*` path.
5. Viewers behind strict NATs (some mobile networks, corporate firewalls) need a TURN server. Run
   coturn or use a managed TURN service, and add it under `webrtcICEServers2` in the gateway config.
6. Start the worker too (`docker compose up -d worker`). Without it, camera health is not checked.

## Online payments (Razorpay)
1. Follow `docs/billing.md` §7: create keys and a webhook pointing to
   `https://<domain>/api/webhooks/razorpay`, with the events listed there.
2. Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` in `.env`. The API
   **and the worker** both read them; the worker uses them for reconciliation. Restart both.
3. Super Admin → Billing → Set-up: enter the seller invoice details.
4. Make a test-mode payment, then check the invoice, Billing → Webhooks, and a refund. Then switch to
   live keys and a live webhook.
5. The worker must run: it moves unpaid subscriptions to past due and suspended, sends reminders
   and reconciles payments.

## AI analysis (AI service)
1. Generate a token (`openssl rand -base64 36`). Set it as `AI_SERVICE_TOKEN` in `.env`; the API and
   the AI service read the same value. Without it, AI stays off and the app says so.
2. `docker compose --profile ai up -d --build ai`. The image downloads the YOLOX model at build time
   and checks its SHA-256. Choose the model with the `AI_MODELS` build argument and `AI_MODEL`:
   `yolox_tiny` (default), `yolox_nano` (cheapest), or `yolox_s` (best on small people, about 3×
   the CPU).
3. The service is not published to the host. It reads streams from `mediamtx:8554` as user `ai`
   (the gateway hook allows that only for cameras with AI on) and talks to `api:4000`. The API checks
   its health through `AI_SERVICE_URL`, and Super Admin → Overview → Platform health shows it.
4. Size the host from the lab measurement in `docs/ai-evaluation.md`: about 15% of a core per camera
   at 2 frames/s with YOLOX-Tiny. Plan 4 cameras per core until a load test says otherwise.
   `AI_MAX_CAMERAS` caps one instance.
5. Start the worker (`docker compose up -d worker`). It sends alert emails and deletes expired
   snapshots. Alert emails need a real email provider (`EMAIL_PROVIDER=smtp`).

Image builds checked on 2026-12-06:
- API and web images: built, run under `docker-compose.prod.yml` behind Caddy, migrated a fresh
  database, passed the smoke test (TLS, headers, read-only filesystem, non-root user, `/api/internal`
  refused) and the load test.
- AI, Edge and backup images: not built in the build sandbox, because their Debian package layers
  (`ffmpeg`, `age`, `awscli`) cannot be downloaded there. Build them on the server or in CI.
- GPU variant (`docker-compose.gpu.yml`): written, **not tested** (no GPU available).

## Edge agent image
Build and push the image to a registry your customers can pull from, then set
`NEXT_PUBLIC_EDGE_DOCKER_IMAGE` (web build argument) so the enrolment instructions show it:
```bash
docker build -f apps/edge/Dockerfile -t ghcr.io/your-org/lensmon-edge:1.0.0 .
```
```bash
docker push ghcr.io/your-org/lensmon-edge:1.0.0
```
The site computer needs Docker, 64-bit Linux, and outbound access to the app (443) and the gateway (8554/8322).

## Camera lab (development)
`infra/lab/camera-sim.yml` runs a second MediaMTX on port 18554. Publishing an ffmpeg test pattern to it
(`ffmpeg -re -f lavfi -i testsrc2=size=1280x720:rate=25 -c:v libx264 -bf 0 -f rtsp rtsp://127.0.0.1:18554/Streaming/Channels/101`)
gives a fake "Hikvision" camera for the wizard, the Edge agent and `e2e/cameras.cjs`. It is a test
pattern, not a camera feed.

For the AI lab, publish a looped clip that contains a person instead
(`ffmpeg -re -stream_loop -1 -i clip.mp4 -c:v copy -f rtsp …/Channels/101` and `…/102`).
- Encode it as H.264 **without B-frames** (`-bf 0`); browsers cannot play B-frames over WebRTC.
- Keep main at 1280×720 and sub at 640×360 so `e2e/cameras.cjs` still passes.
- Run the AI service from `services/ai`:
  `AI_SERVICE_TOKEN=… .venv/bin/uvicorn lensmon_ai.app:app --port 8100`.
- Then run `e2e/ai-alerts.cjs`. The clip used for the recorded run is described in `docs/ai-evaluation.md` §4.

