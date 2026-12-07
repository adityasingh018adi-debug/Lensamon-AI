# Load test report: December 2026

**Summary.** The production compose stack ran on one 4-vCPU / 15 GB machine, with the load generator on
the same machine. Seeded with a realistic data set, it sustained:

- **~420–470 API requests/second**: signed-in dashboard browsing, AI event ingest and video access checks
  together, with p95 under ~550 ms and **zero errors**;
- **~180 requests/second** at p95 ≈ 60 ms (low load, every page fast).

PostgreSQL is the limit: it uses about 2.2 of the 4 cores at saturation.
The test found **three real performance bugs, now fixed**. The worst made 365-day reports scan the whole
statistics table for every client: p95 was **6.8 s with only 5 users** before the fix.

These figures describe one shared box and are a floor, not a promise. Production splits the database
onto its own managed server (`deployment.md`), which roughly doubles the CPU available to each side.

## Set-up

| | |
|---|---|
| Machine | 4 vCPU (Intel Xeon @ 2.30 GHz), 15 GB RAM, one Linux host. API, worker, web, Caddy, PostgreSQL 16.16, Redis, MediaMTX, SeaweedFS **and the load generator** all shared it. |
| Software | Images built from this commit (`lensmon/api`, `lensmon/web`) running `deploy/docker-compose.prod.yml`: read-only containers, Caddy TLS. PostgreSQL defaults (`shared_buffers` 512 MB, API pool 20 connections). `pg_stat_statements` was on for profiling (a few % overhead). |
| Data (`deploy/loadtest/seed.sql`) | 300 client companies, 600 users, 600 branches, **2,400 cameras** (1,200 with AI), **878k daily camera statistics** (one year), **73k alerts** and 167k AI events, 463k recent health checks, 12k evidence snapshots in S3 (764 MB). Database 443 MB. |
| Background work | The worker kept running its real jobs during every test, including health checks of all 2,400 cameras every minute (each times out, because the seed uses unroutable TEST-NET addresses). |
| Tool | `deploy/loadtest/run.mjs` (no dependencies). Virtual users (VUs) loop request → 125–375 ms pause. Browsing VUs use real sessions (client admins and viewers) and each sends its own client address, as separate customer sites would. The API's per-address limit (300/min) stayed on, and no request hit it. |
| Paths | Browsers reach the API as Caddy → web (Next.js rewrites `/api`) → API. Browsing was measured both through the web container (the real path, with each site's address forwarded) and straight to the API. Internal scenarios (ingest, video checks) went straight to the API, as in production, because `/api/internal/*` is not reachable through Caddy or the web container. The `web` scenario went through Caddy and TLS. Caddy's TLS cost for API calls was not separated out (it used under 20% of a core in the `web` run). |

## Results (after the fixes)

| Scenario | VUs | Requests/s | p50 | p95 | p99 | Errors | CPU (avg): api / postgres / web |
|---|---:|---:|---:|---:|---:|---:|---|
| Dashboard browsing | 50 | 176.4 | 12 ms | 62 ms | 132 ms | 0 | 52% / 102% / 0% |
| Dashboard browsing | 150 | 357.6 | 84 ms | 483 ms | 704 ms | 0 | 74% / 211% / 1% |
| Dashboard browsing (overload) | 300 | 421.2 | 378 ms | 829 ms | 1183 ms | 0 | 78% / 227% / 1% |
| Dashboard browsing **through the web container** (production path: Next.js proxies `/api`) | 50 | 169.7 | 22 ms | 90 ms | 161 ms | 0 | 54% / 108% / 25% |
| Dashboard browsing **through the web container** | 150 | 347.8 | 121 ms | 432 ms | 661 ms | 0 | 65% / 186% / 44% |
| AI event ingest, no snapshot | 20 | 506.3 | 32 ms | 86 ms | 135 ms | 0 | 71% / 206% / 0% |
| AI event ingest + 60 KB snapshot to S3 | 20 | 206.4 | 88 ms | 155 ms | 215 ms | 0 | 87% / 121% / 0% |
| Video access check (MediaMTX → API) | 20 | 1328.7 | 13 ms | 29 ms | 47 ms | 0 | 77% / 150% / 0% |
| Public pages through Caddy + TLS (SSR) | 20 | 128.5 | 139 ms | 272 ms | 378 ms | 0 | 11% / 14% / 134% |
| **Mixed** (60% browse, 30% ingest, 10% video) | 200 | 468.5 | 113 ms | 529 ms | 741 ms | 0 | 77% / 218% / 0% |

CPU is per container; 100% = one core. The machine has 4 cores, and the load generator used the rest.

### Mixed run, per request (200 VUs, 95 s)

| Request | Count | Req/s | p50 ms | p95 ms | p99 ms | max ms | Status codes |
|---|---:|---:|---:|---:|---:|---:|---|
| browse: ai overview | 1288 | 13.5 | 102 | 515 | 617 | 756 | 200×1288 |
| browse: alerts active | 2710 | 28.4 | 102 | 501 | 592 | 748 | 200×2710 |
| browse: alerts all | 2744 | 28.7 | 110 | 512 | 631 | 819 | 200×2744 |
| browse: cameras | 4139 | 43.3 | 92 | 480 | 577 | 698 | 200×4139 |
| browse: me | 4013 | 42.0 | 90 | 494 | 586 | 689 | 200×4013 |
| browse: notifications | 1386 | 14.5 | 89 | 495 | 567 | 687 | 200×1386 |
| browse: overview | 4111 | 43.1 | 148 | 587 | 694 | 890 | 200×4111 |
| browse: report 30d | 2771 | 29.0 | 181 | 788 | 925 | 1099 | 200×2771 |
| browse: report 365d | 2695 | 28.2 | 206 | 830 | 988 | 1240 | 200×2695 |
| ingest: event | 13297 | 139.3 | 116 | 534 | 639 | 881 | 200×13297 |
| media: playback check | 5579 | 58.4 | 53 | 255 | 312 | 378 | 200×5579 |
| **All** | **44733** | **468.5** | **113** | **529** | **741** | **1240** | 100.00% 2xx |

### Dashboard browsing at 150 VUs, per request

| Request | Count | Req/s | p50 ms | p95 ms | p99 ms | max ms | Status codes |
|---|---:|---:|---:|---:|---:|---:|---|
| browse: ai overview | 1099 | 18.2 | 60 | 397 | 495 | 532 | 200×1099 |
| browse: alerts active | 2254 | 37.3 | 64 | 402 | 480 | 617 | 200×2254 |
| browse: alerts all | 2251 | 37.3 | 77 | 432 | 520 | 773 | 200×2251 |
| browse: cameras | 3475 | 57.5 | 52 | 382 | 460 | 636 | 200×3475 |
| browse: me | 3426 | 56.7 | 53 | 388 | 460 | 528 | 200×3426 |
| browse: notifications | 1126 | 18.6 | 53 | 383 | 466 | 523 | 200×1126 |
| browse: overview | 3330 | 55.1 | 103 | 489 | 592 | 829 | 200×3330 |
| browse: report 30d | 2280 | 37.7 | 127 | 671 | 790 | 1012 | 200×2280 |
| browse: report 365d | 2358 | 39.0 | 160 | 724 | 880 | 1251 | 200×2358 |
| **All** | **21599** | **357.6** | **84** | **483** | **704** | **1251** | 100.00% 2xx |

![Grafana during the mixed run](../screenshots/phase8/01-grafana-overview.png)

*Grafana (provisioned dashboard) during a mixed run. "Site reachable" and "TLS certificate" are empty
because the lab could not pull the blackbox exporter (Docker Hub rate limit). "AI service" is empty
because the AI container was not part of this run. The database-pool panel shows requests queueing
for one of the 20 connections at peak.*

## What the test found and fixed

| # | Problem | Effect before | Fix | After |
|---|---|---|---|---|
| 1 | **Row-level security policies defeated every index.** All tenant policies read `app_is_platform_admin() OR tenant_id = app_current_tenant()`. PostgreSQL cannot use an index for that OR, so **every tenant query read the whole table** and filtered it. | 365-day report: read 876k rows to return 2,920. **p50 2.1 s, p95 6.8 s at 5 users.** The cost grows with the number of customers, not with the customer's own data. | Migration `0015_rls_index_friendly.sql` writes the same rule as an index range: `tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi()`. The bounds are the tenant, everything (platform) or an empty range (no context). Platform-only `FOR ALL` policies that leaked into reads now cover writes only. Who can see what is unchanged: all isolation, pentest and security tests pass, and the restore drill re-checks it. `test/rls-plans.test.ts` fails if a new policy brings the OR back. | Daily-stats query **462 ms → 1.7 ms**, alerts **39 → 1.5 ms**. 365-day report **p50 24 ms / p95 251 ms at 50 users**. |
| 2 | **AI ingest's owner lookup** joined the `current_subscriptions` view (`DISTINCT ON`) with a correlated filter, so it rebuilt the view for all tenants on every event. | 7.8 ms of database time per event, growing with the customer count. Ingest 356 events/s. | Split into two lookups: camera → tenant, then the view filtered by that tenant. The AI assignment list uses a plain join. | **0.076 ms** per event. Ingest **506 events/s** sustained (639/s in a quiet 15 s run). |
| 3 | **Camera health check** read recent results by `camera_id` alone, but the index starts with `tenant_id`. | ~9 ms per check, 2,400 times a minute: the worker became the database's biggest consumer. | Filter by tenant and camera, matching the index. | Sub-millisecond. |

Also found:
- The 5xx panel's axis read "10000%" when there were no errors. The dashboard generator now sets a 0–5% soft range.
- Expired video playback tokens were refused at 3,800 checks/s with no error. This is correct
  behaviour: a token is valid for starting a stream for 2 minutes, then refused.

## Reading the numbers

- **Where it saturates.** From 150 to 300 browsing VUs, throughput rose only from 358 to 421 req/s
  while p50 went from 84 ms to 378 ms. The box was full: PostgreSQL used about 2.3 cores, the API about
  0.8 and the load generator the rest. No requests failed; they queued (database pool "waiting" up to
  100).
- **The Next.js hop** in front of the API adds ~10 ms at p50 and ~0.1–0.15 core per 100 req/s. That is
  acceptable. A future option is to route `/api/*` from Caddy straight to the API, which needs the CSP
  and the cookie path re-checked first.
- **What that means in users.** A person on a live dashboard averages well under one API request every
  5 seconds (page loads, 30 s refreshes). 450 req/s is therefore of the order of **2,000+ people using
  dashboards at the same moment**, alongside 140 AI events/s and constant video checks. Treat this as an
  order of magnitude, not a guarantee: real usage patterns will differ.
- **AI events.** 506 events/s without snapshots and 206/s with 60 KB snapshots (12 MB/s into object
  storage). The AI service sends an event only when a rule fires, with cooldowns, so this is far above
  what 1,200 AI cameras generate. GPU inference, not the API, will be the limit (`../ai-evaluation.md`).
- **Public pages** (server-rendered Next.js): 128 pages/s at p95 272 ms used 1.3 cores. Put a CDN in
  front of the marketing pages, or let Caddy cache them, before paid traffic campaigns.

## Recommendations before scaling up

1. **Run PostgreSQL on its own managed server** (2–4 vCPU to start) with PITR. This is in the launch checklist.
2. Run **two API containers** (`docker compose up --scale api=2`, Caddy balances them). Node uses one
   core per process, and the API reached ~0.8–1.0 core here.
3. Keep the **database pool at 20 per API container** unless the database has idle CPU. More
   connections would not help a saturated database.
4. Watch `lensmon_job_duration_seconds{queue="camera-health"}` as cameras grow. At ~10,000 cameras,
   add a second worker or lengthen the health interval (Platform settings).
5. **Re-run this test** after any change to RLS policies, report queries or the ingest path, and
   before each pricing tier that raises camera limits.

## How to repeat it

On a **scratch** copy of the stack, never one with customers:

```bash
psql "$ADMIN_URL" -v confirm=lensmon -f deploy/loadtest/seed.sql
```

```bash
PLAYBACK_TOKENS=40 ADMIN_URL=… API=http://<api-container>:4000 AI_SERVICE_TOKEN=… MEDIA_HOOK_SECRET=… deploy/loadtest/fixtures.sh > /tmp/fixtures.json
```

```bash
node deploy/loadtest/run.mjs mixed --fixtures /tmp/fixtures.json --api http://<api-container>:4000 --vus 200 --duration 95
```

```bash
psql "$ADMIN_URL" -v confirm=lensmon -f deploy/loadtest/cleanup.sql && rm /tmp/fixtures.json
```

Scenarios: `browse`, `ingest` (`--snapshot-kb 60` adds a JPEG), `media`, `web` (`--site https://…`,
set `NODE_EXTRA_CA_CERTS` for a private CA) and `mixed`. The fixtures file holds live session tokens,
so delete it afterwards. `cleanup.sql` removes the companies and their sessions.

## Limits of this test

- One machine for everything, load generator included. Absolute numbers are pessimistic, and the
  relative findings (the three fixes) are the main value.
- No real cameras or video. Streams flow MediaMTX → browser and never pass through the API; only the
  access checks were loaded. MediaMTX bandwidth limits are in `deployment.md`.
- No GPU inference (see the AI evaluation). Email delivery was not under load.
- Browser rendering was not measured: these are server response times.
