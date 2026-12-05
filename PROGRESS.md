# Lensmon AI — Progress Checklist

Last updated: 2026-12-05 · Current phase: **3 complete (lab-verified; field test blocked on owner cameras) → next: Phase 4 (AI engine)**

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

## Phase 3 — Camera system ✅ (lab-verified)
Details: `docs/cameras-and-video.md`.
- ✅ Camera CRUD with plan camera limits enforced in the DB transaction (per-tenant lock), inactive subscriptions refused, soft delete
- ✅ Credentials AES-256-GCM, bound to tenant + camera, never returned by any API (tested)
- ✅ Connection wizard (3 steps): Edge or direct, vendor templates (Hikvision, Dahua/CP Plus/Imou, Uniview, Axis, TP-Link, Hanwha, custom), ONVIF auto-detect, paste `rtsp://` URL, real connection test with plain-language error codes
- ✅ SSRF guard on every direct-camera probe and gateway pull, connecting to the validated IP (DNS-rebinding safe)
- ✅ Own RTSP client (OPTIONS/DESCRIBE, Basic + Digest), SDP + H.264 SPS parsing, ONVIF client (WS-Security + HTTP digest), H.265 flagged as limited
- ✅ MediaMTX gateway with HTTP auth hook: deny by default, signed path-bound playback tokens, DB re-check on every read, 30 min session cap, Edge devices publish only to their own cameras
- ✅ Live grid 1/4/9/16 (remembered), branch/favourites/online filters, paging, tile and wall full screen, sub-stream in grid / main in full screen, automatic reconnection; camera page with HD toggle
- ✅ Health worker (BullMQ): ~1 min checks, online/unstable/offline/login failed/error rules, silent Edge detection, gateway reconciliation, 30-day pruning; health dashboard with uptime 24 h/7 d and recent-check strips
- ✅ Lensmon Edge agent v1: one-time enrolment codes, hashed device tokens, outbound-only, local ONVIF/RTSP probing, ffmpeg copy relays (main stream on demand), revocation; Dockerfile
- ✅ Viewer camera grants UI; viewers see only granted cameras, enforced by API, RLS and the gateway hook
- ✅ Billing tables write-locked for tenants (migration 0008)
- ✅ Tests: 116 API tests (incl. lab probing against a simulated camera) + 11-step camera browser test with **real WebRTC playback** of the lab test pattern; Phase 2 smoke test still passing (demo-request step rate-limited after repeated runs, as designed)
- 🟡 Docker: compose now includes worker, mediamtx and an optional edge service; edge Dockerfile written. **Images not built in this session** (no Docker daemon)
- 🟡 Production video networking: RTSPS ingest, HTTPS for WebRTC and TURN are documented in `docs/operations/deployment.md` but **not set up or tested**
- ⛔ Field test with real cameras/NVRs (each vendor template, ONVIF on real firmware, H.265 cameras, NAT traversal) needs the owner's hardware

### Known limitations of Phase 3
- In v1, camera passwords are delivered to the owning Edge device (over HTTPS) so it can log in; a "passwords stay on site" option is future work.
- No recording or playback of past footage yet; live view only.
- Direct cameras need a public address; most installations should use an Edge device.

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
2. `pnpm migrate && pnpm test` should show 111 passing tests (116 with `MEDIAMTX_BIN` pointing to a MediaMTX binary).
3. Continue with the first unchecked item of the current phase above.
