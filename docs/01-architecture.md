# Lensmon AI — System Architecture

> Status: **design document**. Sections marked *(Phase N)* are planned and not built yet.
> See `PROGRESS.md` for what is implemented and tested.

## 0. About the existing project audit (Part 1)

No Duty Watch AI HTML file was supplied. The repository was empty when work began, and a
search of the owner's GitHub account found no file containing "Duty Watch". The owner chose
to start fresh, so **Part 1 (audit) was skipped by decision, not by omission**. If the file
turns up later, put it in `legacy/duty-watch/` and audit it against this design. Features
worth keeping can then be ported module by module.

## 1. Guiding decisions

| Decision | Choice | Why |
|---|---|---|
| Backend shape | **Modular monolith** API + separate worker, video and AI processes | One codebase with strict module boundaries is much cheaper to run and debug at 100 tenants than eight network services. Each module owns its tables and routes, so a module can be split into its own service later without a rewrite. The heavy workloads (video, AI) are separate processes from day one, as the brief requires. |
| Tenant isolation | **PostgreSQL row-level security (RLS)** plus server-side role checks | Tenant isolation does not depend on every query remembering a `WHERE tenant_id = …`. The API connects as a role without `BYPASSRLS`, so a forgotten filter returns nothing rather than another company's data. |
| Auth | Own session auth: Argon2id hashes, opaque session tokens in `HttpOnly; Secure; SameSite=Lax` cookies, stored hashed server-side | No vendor lock-in or per-user fees, and sessions can be revoked instantly (suspend a client and their sessions end). Can be swapped for a managed IdP later. |
| Video | **MediaMTX** (MIT licence) as RTSP → WebRTC gateway; on-site **Edge agent** for cameras on private networks | Browsers cannot play RTSP. Most CCTV sits behind NAT on `192.168.x.x`, which a cloud server cannot and must not reach (SSRF). |
| AI | Python **FastAPI + ONNX Runtime**, models with Apache-2.0/MIT licences (YOLOX, RT-DETR) | Runs on CPU or GPU (CUDA/TensorRT execution providers). **Ultralytics YOLOv5/v8/v11 are AGPL-3.0** and must not ship in a closed commercial SaaS without buying an Ultralytics Enterprise licence. |
| Queue/cache | **Redis** + BullMQ (Node) | Rate limiting and background jobs (health checks, alert emails). The AI service keeps only each camera's newest frame in memory, so it needs no frame queue (see §6). |
| Storage | S3-compatible object storage (AWS S3, Cloudflare R2, or MinIO self-hosted) | Snapshots, clips, invoices, report exports. Only short-lived signed URLs reach the browser. |
| Payments | **Razorpay** Orders + Checkout, server-side orders, verified callbacks and webhooks, reconciliation | Razorpay Subscriptions (auto-debit) deferred; plans are prepaid with reminders. |

## 2. Component diagram

```
                         ┌──────────────────────────── Cloud ─────────────────────────────┐
 Browser ──HTTPS──▶  [ apps/web  Next.js ] ──/api proxy──▶ [ apps/api  Fastify (Node) ]   │
   │                     public site + app UI               auth · tenants · users ·      │
   │                                                        branches · cameras · alerts · │
   │                                                        billing · reports · audit     │
   │                                                          │        │         │        │
   │                                                    PostgreSQL   Redis   Object store │
   │                                                     (RLS)       (queue)  (S3/R2)     │
   │                                                          │        │                  │
   │                                       [ apps/worker ] ◀──┘        └──▶ [ services/ai ]│
   │                                       health checks, notifications,    FastAPI + ONNX │
   │                                       renewals, report exports,        frame sampler, │
   │                                       Razorpay reconciliation          inference      │
   │                                                                             ▲        │
   └──WebRTC (WHEP, signed token)──▶ [ services/gateway  MediaMTX ] ─────frames──┘        │
                                            ▲              ▲                               │
                          RTSP pull (public,│              │ outbound push (SRT/RTSP)      │
                          allow-listed only)│              │ over TLS / WireGuard          │
                                            │              │                               │
                         └──────────────────┼──────────────┼───────────────────────────────┘
                                            │              │
                       Camera with public IP│     [ Lensmon Edge agent ]  ◀── Customer LAN
                       (rare, discouraged)  │     mini-PC / NVR-side box     RTSP/ONVIF to
                                                  MediaMTX + agent           cameras & NVRs
                                                  optional local AI
```

## 3. Modules (inside `apps/api`)

| Module | Owns tables | Responsibilities |
|---|---|---|
| `auth` | `tenant_users` (credentials), `user_sessions`, `password_reset_tokens`, `login_attempts` | Login, logout, sessions, password reset, lockout, TOTP 2FA with recovery codes and required-2FA policy *(Phase 7, built)* |
| `platform` (Super Admin) | `tenants`, `subscription_plans`, `system_settings` | Client lifecycle, plans, platform metrics |
| `tenant` (Client Admin) | `branches`, `tenant_users`, `user_roles` | Company profile, branches, users, permissions |
| `cameras` *(Phase 3)* | `cameras`, `camera_credentials`, `camera_streams`, `camera_health` | CRUD, connection wizard, health, limits |
| `ai` | `ai_models`, `ai_rules`, `detection_zones`, `ai_events` | Rule config; receives events from `services/ai` |
| `alerts` | `alerts`, `notifications` | Workflow, dedup/cooldown, delivery |
| `billing` (`src/billing`, `routes/billing.ts`, `workers/billing.ts`) | `subscriptions`, `billing_orders`, `payments`, `invoices`, `invoice_series`, `coupons`, `coupon_redemptions`, `billing_profile`, `billing_reminders`, `webhook_events` | Razorpay, GST invoices, upgrades, renewals, grace period, reminders, reconciliation |
| `reports` *(Phase 6, built)* | `camera_daily_stats`, `usage_records` (rollup job every 10 min) | Summaries, branch/camera history, PDF/XLSX/CSV exports (`docs/reports.md`) |
| `audit` | `audit_logs` | Append-only log of security-relevant actions |
| `support` *(Phase 6, built)* | `support_tickets`, `support_ticket_messages` | Tickets between clients and platform, internal notes, emails |
| `privacy` *(Phase 7, built)* (`src/privacy`, `routes/privacy.ts`, hourly `privacy` worker queue) | `mfa_recovery_codes`, `mfa_challenges`, retention settings | Company and personal data exports, deletion requests, tenant purge, user anonymisation, retention (`docs/security-and-privacy.md`) |

## 4. Tenant isolation — how it actually works

1. Every tenant-owned table has `tenant_id uuid NOT NULL REFERENCES tenants(id)` and RLS enabled with `FORCE ROW LEVEL SECURITY`.
2. The API connects as `lensmon_app`, which is **not** the table owner and does **not** have `BYPASSRLS`.
3. Each request runs inside a transaction that first sets
   `app.tenant_id` (from the server-side session, never from the URL or body) and
   `app.is_platform_admin` (true only for Super Admin sessions).
4. Policies: `USING (tenant_id = current_setting('app.tenant_id')::uuid OR app_is_platform_admin())`.
5. Route handlers also check the role (`client_admin`, `client_viewer`, `super_admin`) and, for viewers, per-camera grants.
6. Tests log in as Client A and try to read, update and delete Client B's records by ID, both through the API and directly against the DB as `lensmon_app` with A's tenant context set.

Login itself must look up a user before any tenant is known. This goes through a
`SECURITY DEFINER` function, `auth_find_user_by_email(email)`, which returns only the fields
login needs. The app role never gets general cross-tenant read access.

## 5. Video delivery *(Phase 3, built; details in `cameras-and-video.md`)*

**What is technically possible and what isn't:**

* Browsers cannot play `rtsp://` URLs. Every RTSP stream must pass through a gateway that
  repackages it as WebRTC (sub-second latency) or HLS (2–10 s latency).
* A cloud server **cannot reach** a camera at `192.168.1.64` on the customer's LAN, and must
  not try: letting tenants enter arbitrary internal addresses is a server-side request forgery
  (SSRF) hole that would expose our own cloud network.
* So there are two connection modes:
  1. **Edge mode (recommended, default).** A small Lensmon Edge agent runs on-site (a mini-PC
     or a Raspberry Pi 5-class box, about ₹8–25k). It discovers cameras with ONVIF,
     pulls RTSP locally, and pushes **outbound** to the cloud gateway over an authenticated
     tunnel. No port forwarding, and camera passwords never leave the site if the customer
     prefers. It can also run AI locally, which removes most of the cloud GPU and bandwidth
     cost (see `04-dependencies-and-costs.md`).
  2. **Direct mode.** For cameras or NVRs with a public, static address. The API validates the
     host (DNS resolved; private, loopback, link-local, CGNAT and metadata ranges rejected;
     ports restricted to 554/8554/80/443/8000-8999), then MediaMTX pulls it.
* Browser playback: the API issues a short-lived signed token (use within 120 s, session capped at
  30 min) bound to user, tenant and stream path. MediaMTX calls the API's
  `/api/internal/media/auth` hook for every read, publish and API call; the hook re-checks the
  database before allowing a read. RTSP URLs and credentials never reach the browser.
* As built, the Edge agent v1 relays streams to the gateway with `ffmpeg -c copy` and sends health reports; on-device AI is
  a later option. In v1, camera credentials are delivered to the owning Edge device over HTTPS so it can log in to
  the cameras.
* The UI keeps these clearly separate: **Live** (WebRTC), **Recorded playback**, **AI analysis
  status** and **Cloud recording**. Each is shown as available only when that camera and
  plan actually support it.

## 6. AI pipeline *(Phase 4, built; evaluation in `ai-evaluation.md`)*

```
API ── GET /api/internal/ai/assignments (every 30 s) ──▶ services/ai  (FastAPI, one process per host)
                                                          │ one CameraWorker per AI-enabled camera:
MediaMTX  rtsp://ai:<token>@gateway/cam/<id>/sub ──────▶ │  ffmpeg → latest JPEG only (≈2 fps, no backlog)
 (hook allows user "ai" only for AI-enabled cameras)      │  → YOLOX ONNX (person, vehicle) → IoU tracker
                                                          │  → tamper analyser (classical CV)
                                                          │  → rule engine: zones (feet point), ignore zones,
                                                          │    min hits, min duration, dwell, cooldown, schedule
                                                          ▼
                     POST /api/internal/ai/events (Bearer AI_SERVICE_TOKEN, event id, JPEG snapshot)
                                                          │  in-memory queue, retries with backoff
API: plan check → idempotent insert (unique client_event_id) → group into the open alert for
     (camera, rule) unless quiet for alerts.grouping_window_minutes → in-app notifications to everyone
     who can see the camera → email rows for users whose preference covers the priority
Worker: "notifications" queue every 15 s sends due emails (SKIP LOCKED, retries 1/5/15/60 min);
        prunes expired snapshots and old AI events.
```

* **Pull, not push, for configuration.** The AI service asks the API what to analyse. Rules are
  filtered by plan features at that point, so a downgrade takes effect within a sync interval.
  Turning AI off removes the camera at the next sync, and the gateway hook also stops letting the
  service read it.
* **No Redis stream for frames.** This differs from the original design. Each camera keeps only its
  newest frame, which is analysed by the same process. A slow model therefore drops frames instead of
  building a backlog, and there is no frame queue to size or lose. Horizontal scaling (later) splits
  cameras between AI hosts by camera id. It does not share a queue.
* **Event delivery:** the API's internal endpoints are authenticated with a shared Bearer token,
  compared in constant time, and only on the private network. They are never proxied by the web app.
  Every event has a client-generated UUID, so retries cannot duplicate alerts.
* **Evidence:** a snapshot JPEG with the zone and boxes drawn on is stored in `media_objects`.
  That table is in PostgreSQL with RLS, like every other table. Snapshots expire after
  `evidence.default_snapshot_retention_days`, and raw AI events after `ai.event_retention_days`.
  Alerts are kept.
* **Models:** each model is registered in `ai_models` (name, version, licence, SHA-256) when the
  service starts, and every event records `model_id`. Unregistered or non-allow-listed models are
  refused by both the service and the API.
* Tampering and obstruction use classical CV with no learned model:
  * covered: low variance or dark frame;
  * defocused: edge energy has collapsed;
  * moved: edge-map correlation with the learned scene;
  * obstructed: textured cells lost while the rest of the scene still matches.
* Smoke and fire need a dedicated model trained on a licensed dataset. They are not offered and
  stay "experimental" on the web site until evaluated on real footage.
* Each event stores its confidence. Alerts offer **Yes, real event / False alarm**, and the alerts
  centre shows the false-alarm rate. A detection is never presented as proof of wrongdoing.
* No facial recognition or biometric matching.
* Metrics: `/health` (JSON) and `/metrics` (Prometheus text) on the AI service, which is not
  published to the internet. Frames analysed are metered daily per tenant (`usage_records.ai_frames`).

## 7. Billing *(Phase 5, built; details in `billing.md`)*

* Plans live in `subscription_plans` (editable by Super Admin). Camera limits come from
  `subscriptions.camera_limit + extra_cameras`. Nothing is hard-coded.
* **Prepaid Razorpay Orders.** The API prices every choice on the server, stores a
  `billing_orders` row and creates the Razorpay order for that amount. The browser runs Checkout.
  Activation is idempotent (the order row is locked). Three paths can trigger it:
  - the signature-checked callback, after the payment is re-read from Razorpay;
  - the HMAC-verified webhook (de-duplicated in `webhook_events`);
  - the reconciliation job.
* **Not using Razorpay Subscriptions.** Auto-debit mandates are not built. Plans renew by
  payment, after reminder emails.
* **GST invoices.** Issued in the paying transaction, with gap-free numbers per financial year.
  Seller and buyer details are copied onto each invoice.
* **States.** `trialing → active → past_due (grace, service continues) → suspended`;
  trials and cancelled plans end as `expired`. The billing worker applies them every minute;
  `current_subscriptions` computes them too, so they hold if the worker is late.
  Data is kept for `data.retention_days_after_expiry` before scheduled deletion.

## 8. Security controls (summary; full checklist in `docs/security-checklist.md`)

Argon2id password hashing · hashed session tokens · idle and absolute session expiry ·
login rate limiting per IP and per account with lockout · CSRF protection (SameSite cookies,
Origin check, and a double-submit token on state-changing requests) · strict CSP and security
headers · parameterised SQL only · input validation with zod · AES-256-GCM encryption for
camera credentials with key versioning · SSRF guard · HMAC-verified webhooks · append-only
audit log · least-privilege DB roles (`lensmon_migrator` owns the schema, `lensmon_app` runs
queries) · secrets only in environment or secret manager.

## 9. Scaling plan

* API and web are stateless and scale horizontally behind a load balancer. PgBouncer handles
  DB pooling.
* MediaMTX: shard cameras across gateway nodes (`camera_streams.gateway_node`). Live viewing
  is on demand: streams are only pulled to the cloud while someone is watching, or when cloud
  AI is enabled for that camera.
* AI: about 15% of a CPU core per camera at 2 frames/s with YOLOX-Tiny (lab measurement, one camera;
  see `ai-evaluation.md`). One AI host serves up to `AI_MAX_CAMERAS`. More hosts will split cameras by
  id (not built yet; one host is enough at launch). GPU hosts can use the ONNX Runtime CUDA provider.
* Partition `ai_events`, `alerts` and `camera_health` by month once volume justifies it.
* **Measured (Phase 8 lab, one 4-core box with everything on it):** 300 companies, 2,400 cameras,
  a year of history. 200 mixed users gave 468 requests/s, p95 529 ms, 0 errors; ingest from AI
  ~500 events/s. See `operations/load-test-2026-12.md`. Treat these as a floor for a dedicated
  server, not a guarantee.

## 10. Repository layout

```
apps/
  api/        Fastify + TypeScript API (modular monolith), SQL migrations, tests
  web/        Next.js + Tailwind: public website + application UI
  worker/     background jobs (Phase 3+)
services/
  ai/         Python FastAPI inference service (YOLOX ONNX, tracker, rules, tamper analyser)
  gateway/    MediaMTX configuration (Phase 3)
  edge/       on-site edge agent (Phase 3)
infra/        docker-compose, Postgres init, deployment notes
docs/         architecture, database, roadmap, costs, security, manuals
```
