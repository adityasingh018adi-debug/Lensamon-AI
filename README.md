# Lensmon AI

**See More. Know More. Monitor Smarter.**

Multi-tenant AI camera monitoring SaaS. Each subscribing company gets its own secure account
for cameras, AI alerts, reports and billing. The platform owner manages clients, plans and
revenue from a Super Admin console.

> **Status: Phase 2 of 8 (Commercial Foundation) complete and tested.** Camera connection,
> live video, AI detection and online payments are designed but **not built yet**. See
> [`PROGRESS.md`](PROGRESS.md) for exactly what works and what doesn't.

## What's in the box

| Path | What |
|---|---|
| `apps/api` | Node.js 22 + Fastify + TypeScript API, PostgreSQL migrations with row-level security, tests |
| `apps/web` | Next.js 16 + React 19 + Tailwind 4: public website, Super Admin console, client app |
| `infra/` | Postgres role bootstrap |
| `docs/` | Architecture, database design, roadmap, costs, security checklist, operations, manuals |
| `docker-compose.yml` | Postgres, Redis, API, web |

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
See [`docs/testing.md`](docs/testing.md).

## Documentation

* [Architecture](docs/01-architecture.md): services, tenant isolation, video and AI design
* [Database](docs/02-database.md): entities, RLS, backups
* [Roadmap](docs/03-roadmap.md): the eight phases and what each needs from you
* [Dependencies & costs](docs/04-dependencies-and-costs.md): licences, services, running costs, pricing risk
* [API reference](docs/api.md)
* [Security checklist](docs/security-checklist.md)
* [Deployment](docs/operations/deployment.md) · [Backup & recovery](docs/operations/backup-recovery.md)
* [Admin manual](docs/manuals/admin-manual.md) · [User manual](docs/manuals/user-manual.md)
