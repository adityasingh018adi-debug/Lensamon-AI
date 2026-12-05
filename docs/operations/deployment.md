# Deployment

> Phase 8 hardens this into a full production runbook. This version covers deploying what
> exists today (API + web + Postgres + Redis).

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

## Updating
```bash
git pull && docker compose build && docker compose run --rm api node dist/scripts/migrate.js && docker compose up -d
```
Migrations are forward-only; a changed, already-applied migration file aborts the run.
