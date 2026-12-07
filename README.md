# Lensmon AI

**See More. Know More. Monitor Smarter.**

Multi-tenant AI camera monitoring SaaS. Each subscribing company gets its own secure account
for cameras, AI alerts, reports and billing. The platform owner manages clients, plans and
revenue from a Super Admin console.

> **Status: all 8 phases built and lab-tested; not yet launched.** Built:
> - commercial foundation;
> - cameras, live video and the Edge agent;
> - AI detection with rules, alerts and notifications;
> - SaaS billing with Razorpay and GST invoices (tested against a local Razorpay stand-in);
> - reports with charts, PDF/Excel/CSV exports, branch and camera history, usage rollups and support tickets;
> - security hardening: TOTP two-factor sign-in, strict nonce CSP, privacy controls (exports, deletion, retention), penetration-style test suite, CI with dependency audits, and draft legal documents.
>
> - production readiness: Caddy HTTPS, hardened production compose, evidence in S3-compatible object storage, Prometheus/Grafana/Alertmanager monitoring, Sentry-compatible error reports, secrets from files, key rotation, encrypted nightly backups with a recorded restore drill, and a load test (200 mixed users, 0 errors).
>
> It has **not been deployed to a real server yet**: that needs the owner's domain, cloud account and email provider, and the steps in [`docs/operations/launch-checklist.md`](docs/operations/launch-checklist.md). The legal drafts in `docs/legal/` **need a lawyer's review**, and an external penetration test is recommended before launch.
> AI accuracy on real CCTV footage **has not been measured yet**; see
> [`docs/ai-evaluation.md`](docs/ai-evaluation.md). Real Razorpay keys have not been used yet.
> [`PROGRESS.md`](PROGRESS.md) says exactly what works and what doesn't.

## What's in the box

| Path | What |
|---|---|
| `apps/api` | Node.js 22 + Fastify + TypeScript API, PostgreSQL migrations with row-level security, tests |
| `apps/web` | Next.js 16 + React 19 + Tailwind 4: public website, Super Admin console, client app (cameras, live view, AI set-up, alerts, billing, reports, support) |
| `apps/edge` | Lensmon Edge agent: relays on-site cameras to the gateway |
| `services/ai` | Python AI service: FastAPI + ONNX Runtime, YOLOX (Apache-2.0), tracker, rule engine, tamper analyser |
| `infra/` | Postgres role bootstrap, MediaMTX gateway config, camera lab simulator |
| `e2e/` | Playwright browser tests |
| `docs/` | Architecture, database design, roadmap, costs, security checklist, AI evaluation, operations, manuals |
| `docker-compose.yml` | Postgres, Redis, API, worker, MediaMTX gateway, web; `ai` and `edge` profiles |

## Quick start (local development)

Requirements: Node 22+, pnpm 10+, PostgreSQL 15+ (16 recommended), Redis 7 (optional in dev).

```bash
pnpm install
cp .env.example .env
```

Edit `.env` and generate the secrets (`openssl rand -base64 48` for `SESSION_SECRET`,
`openssl rand -base64 32` for each key in `CREDENTIALS_ENCRYPTION_KEYS`).

Create the database roles and databases (as a Postgres superuser), choosing two passwords and
putting the same ones in `DATABASE_URL` / `DATABASE_MIGRATOR_URL`:

```bash
psql -U postgres -v migrator_password='…' -v app_password='…' -f infra/postgres/init.sql
```

```bash
pnpm migrate
```

Create your private Super Admin account (prompts for email and password; nothing is hard-coded):

```bash
pnpm --filter @lensmon/api create-super-admin
```

Run the API and the web app in two terminals:

```bash
pnpm dev:api
```

```bash
pnpm dev:web
```

Open http://localhost:3000 and sign in at `/login`. The Super Admin lands on `/admin`, client users on `/app`.

Live video needs the MediaMTX gateway and the worker. AI needs the AI service (Python 3.12+, ffmpeg):

```bash
cd services/ai && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && sh scripts/fetch_models.sh
```

```bash
AI_SERVICE_TOKEN=<same value as in .env> .venv/bin/uvicorn lensmon_ai.app:app --port 8100
```

See [`docs/operations/deployment.md`](docs/operations/deployment.md).

### Optional: demo data

With `DEMO_MODE=true` and `DEMO_PASSWORD=…` in `.env`:

```bash
pnpm seed
```

This creates two companies labelled **[DEMO]** with branches and users. It creates **no**
cameras, AI events or payments, and the app shows a "Demo mode" badge. The seed refuses to run
in production.

## Tests

The tests run against a real PostgreSQL database `lensmon_test` (created by `init.sql`), which
is rebuilt from the migrations on every run.

```bash
pnpm test
```

Override the connection with `TEST_DATABASE_URL` / `TEST_DATABASE_MIGRATOR_URL`.
AI service tests: `cd services/ai && .venv/bin/pip install -r requirements-dev.txt && .venv/bin/python -m pytest`.
See [`docs/testing.md`](docs/testing.md).

## Documentation

* [Architecture](docs/01-architecture.md): services, tenant isolation, video and AI design
* [Database](docs/02-database.md): entities, RLS, backups
* [Security and privacy](docs/security-and-privacy.md): 2FA, CSP, data export, deletion and retention
* [Legal drafts](docs/legal/README.md): privacy policy, terms, DPA, CCTV policy template (drafts for legal review)
* [Roadmap](docs/03-roadmap.md): the eight phases and what each needs from you
* [Dependencies & costs](docs/04-dependencies-and-costs.md): licences, services, running costs, pricing risk
* [Cameras and video](docs/cameras-and-video.md) · [AI evaluation](docs/ai-evaluation.md) · [Billing](docs/billing.md)
* [API reference](docs/api.md) · [Testing](docs/testing.md)
* [Security checklist](docs/security-checklist.md)
* [Deployment](docs/operations/deployment.md) · [Launch checklist](docs/operations/launch-checklist.md) · [Backup & recovery](docs/operations/backup-recovery.md) · [Object storage](docs/operations/object-storage.md) · [Monitoring](docs/operations/monitoring.md) · [Incident response](docs/operations/incident-response.md) · [Load test](docs/operations/load-test-2026-12.md)
* [Admin manual](docs/manuals/admin-manual.md) · [User manual](docs/manuals/user-manual.md)
