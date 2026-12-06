# Deployment

> Phase 8 hardens this into a full production runbook. This version covers deploying what
> exists today (API, worker, web, media gateway, Postgres, Redis, and the Edge agent image).

## Recommended production layout
- **Web + API**: a container platform or VM (e.g. AWS ECS/Lightsail, DigitalOcean, Hetzner) behind a TLS reverse proxy (Caddy, Nginx or a cloud load balancer). Only the web container is public. The API is reached by the web server over the private network (`API_INTERNAL_URL`).
- **PostgreSQL 16**: managed, with point-in-time recovery (AWS RDS, DigitalOcean Managed PG, Neon, Supabase-Postgres). The app needs two roles (see `infra/postgres/init.sql`).
- **Redis 7.2** (or Valkey): managed or self-hosted.
- **Domain**: `lensmon.ai` (marketing + app) or `app.` subdomain; `APP_ORIGIN` must equal the public origin exactly.

## Steps
1. Provision Postgres and run `infra/postgres/init.sql` as an admin user with strong generated passwords.
2. Create `.env` from `.env.example`: `NODE_ENV=production`, `TRUST_PROXY=true` behind a proxy, a real `EMAIL_PROVIDER=smtp` + `SMTP_URL`, fresh `SESSION_SECRET` and `CREDENTIALS_ENCRYPTION_KEYS`, and `DEMO_MODE=false`. Keep it in your platform's secret store.
3. Build and start the containers:
   ```bash
   docker compose up -d --build
   ```
4. Run the migrations (uses `DATABASE_MIGRATOR_URL`):
   ```bash
   docker compose run --rm api node dist/scripts/migrate.js
   ```
5. Create your Super Admin (interactive):
   ```bash
   docker compose run --rm -it api node dist/scripts/create-super-admin.js
   ```
6. Put TLS in front (port 443 → web:3000) and enable HSTS. Check `https://your-domain/api/health` returns `{"status":"ok"}`.

The API refuses to start in production with demo mode, console email or insecure cookies.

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
- API and web images: built and started. The API passed health and migrations, ran as a non-root
  user, and the web image refused `/api/internal`.
- AI image: built and started, apart from its `apt-get install ffmpeg` layer. Debian mirrors are
  blocked in the build sandbox.
- Edge image: not built, because it also needs Debian packages.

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

## Updating
```bash
git pull && docker compose build && docker compose run --rm api node dist/scripts/migrate.js && docker compose up -d
```
Migrations are forward-only; a changed, already-applied migration file aborts the run.
