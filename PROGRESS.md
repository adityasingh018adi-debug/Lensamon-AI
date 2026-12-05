# Lensmon AI — Progress Checklist

Last updated: 2026-12-05 · Current phase: **2 complete → next: Phase 3 (Camera system)**

Legend: ✅ done and tested · 🟡 built, not fully tested · ⬜ not started · ⛔ blocked on owner input

## Phase 1 — Audit & design ✅
- ⛔→✅ Audit of the Duty Watch AI HTML: **skipped by owner decision.** No file was supplied, the repo was empty, and none was found on the owner's GitHub. If it turns up, add it to `legacy/duty-watch/` and audit it.
- ✅ Architecture (`docs/01-architecture.md`), database design (`docs/02-database.md`), roadmap (`docs/03-roadmap.md`), dependencies & costs (`docs/04-dependencies-and-costs.md`)

## Phase 2 — Commercial foundation ✅
- ✅ Brand: Lensmon AI logo (eye + lens + scan line), dark navy / electric-blue design system
- ✅ Public website: Home, Features, AI Monitoring, Camera Compatibility, Pricing (live from DB), About, Contact (demo request), Register (trial request), Privacy & Terms (**drafts pending legal review**)
- ✅ Authentication: login, logout, sessions, idle + absolute expiry, lockout, rate limiting, CSRF, forgot/reset password, invitations, change password
- ✅ Super Admin: overview (clients, subscriptions, MRR/ARR, cameras, AI events, payments, usage, renewals, health, activity), client directory with search/filters, create/edit/suspend/activate/delete/restore, invitations, assign/change/extend subscriptions, camera limits, trials, plans & pricing editor, platform settings, demo requests, payments list, audit log
- ✅ Client Admin: dashboard (real data, honest empty states), company profile, branches, users & permissions, subscription view, activity log, change password
- ✅ Client Viewer: read-only, restricted navigation, explicit permission grants
- ✅ Multi-tenant database: 34 tables, tenant_id everywhere, composite FKs, forced RLS, append-only audit, migrations with checksums
- ✅ Tests: 68 API tests (incl. tenant isolation at API and DB level) + 18-step browser smoke test, all passing
- ✅ Docker (API, web, Postgres, Redis), `.env.example`, README, API docs, security checklist, testing, deployment, backup/recovery, admin & user manuals
- 🟡 SMTP email provider: implemented, **not tested against a real provider** (needs credentials)
- 🟡 Docker images: Dockerfiles and compose written, **not built in this session**

### Known limitations of Phase 2
- Self-service sign-up creates a *trial request*; the Super Admin creates the account. This is deliberate until Phase 5 payments exist.
- Subscription expiry is computed when read (`effective_status`). The automatic grace period, suspension and reminder emails need the Phase 5 worker.
- Client-side plan changes and online payment are not available yet; the UI says so.

## Phase 3 — Camera system ⬜ (next)
- ⬜ Camera CRUD enforcing subscription camera limits; encrypted credentials (vault ready); never returned by the API
- ⬜ Connection wizard: SSRF-checked (guard ready) RTSP/ONVIF probing with clear error codes (unreachable, auth failed, invalid URL, unsupported, network, no video)
- ⬜ MediaMTX gateway + signed WebRTC playback tokens; live grid 1/4/9/16, full screen, filters, favourites, reconnection
- ⬜ Health checker worker (BullMQ) writing `camera_health`; health dashboard (green/yellow/red/grey)
- ⬜ Lensmon Edge agent v1 (MediaMTX + agent, outbound tunnel)
- ⬜ Viewer camera grants UI
- ⛔ Field test needs real cameras/NVR from the owner

## Phase 4 — AI engine ⬜
- ⬜ FastAPI + ONNX Runtime service (YOLOX / RT-DETR, Apache-2.0), frame sampler, Redis streams
- ⬜ Person, vehicle, intrusion zones, loitering, tamper/obstruction; rule engine with schedule, min duration, cooldown
- ⬜ Alerts centre with grouping/dedup, acknowledge/resolve/verify, in-app + email notifications
- ⛔ Evaluation footage (with consent) from the owner for measured precision/recall

## Phase 5 — SaaS billing ⬜
- ⬜ Razorpay orders/subscriptions, signature + webhook verification, idempotency, invoices with GST, coupons, upgrades/downgrades, extra cameras, grace/suspension worker, renewal reminders, reconciliation
- ⛔ Razorpay test/live keys, GSTIN and invoice details from the owner

## Phase 6 — Reporting ⬜ · Phase 7 — Security hardening ⬜ · Phase 8 — Production deployment ⬜
See `docs/03-roadmap.md`.

## How to resume
1. `pnpm install`, then start Postgres and Redis and create `.env` (see README).
2. `pnpm migrate && pnpm test` should show 68 passing tests.
3. Continue with the first unchecked item of the current phase above.
