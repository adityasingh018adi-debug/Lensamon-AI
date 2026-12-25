# Lensmon AI — Progress Checklist

Last updated: 2026-12-07 · Current phase: **8 complete in the lab → next: launch on the owner's server** (`docs/operations/launch-checklist.md`). Phase 5 still needs the owner's real Razorpay keys and GST details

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
- ✅ Docker images: the API and web images were built and started on 2026-12-06. The API passed health and migrations and ran as a non-root user; the web image proxies `/api` and refuses `/api/internal`. A root `.dockerignore` keeps `.env` and host build output out of images. The Edge image is not built (needs Debian mirrors, blocked in the build sandbox)

### Known limitations of Phase 2
- Self-service sign-up creates a *trial request*; the Super Admin creates the account (still true after Phase 5).
- ~~Grace period, suspension, reminders, client-side plan changes and online payment~~: built in Phase 5.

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

## Phase 4 — AI engine ✅ (lab-verified)
Details: `docs/ai-evaluation.md`, architecture §6.
- ✅ AI service (`services/ai`), Python FastAPI + ONNX Runtime:
  - YOLOX Nano/Tiny/S (Apache-2.0), SHA-256 pinned;
  - unregistered or non-allow-listed models refused;
  - frame sampler keeps only the newest frame (about 2 fps), so a slow model never builds a backlog;
  - IoU tracker; `/health` and `/metrics`.
- ✅ Rule engine:
  - person, vehicle (type filter), intrusion (zone), loitering (dwell per person), camera tampering
    and view blocked (classical CV, no learned model);
  - zones use the feet point; ignore zones;
  - minimum sightings, minimum duration with gap tolerance, cooldown, schedules (overnight, time zone).
- ✅ API:
  - zones and rules CRUD, gated by plan features (no hard-coded limits);
  - AI on/off per camera, with honest "not set up" and "not in plan" states;
  - internal AI endpoints with a service token;
  - the gateway lets the AI user read only cameras with AI on;
  - frames analysed are metered per tenant.
- ✅ Alerts:
  - idempotent events (duplicate suppression);
  - grouping per camera and rule within a configurable window;
  - evidence snapshots under RLS, with retention;
  - acknowledge, resolve, dismiss, confirm, false alarm, comment, reopen, with an activity log.
- ✅ Notifications:
  - in-app bell for everyone who can see the camera;
  - email queue with retries and a per-user priority preference.
- ✅ Web:
  - AI set-up overview;
  - per-camera zone drawing on the live picture and a rule editor (schedules, email, priority);
  - alerts centre (filters, counts, false-alarm rate) and alert detail with snapshot, detections and actions;
  - notification bell and the email preference in Settings;
  - Super Admin health shows the AI service.
- ✅ Tests:
  - 149 API tests (33 new for AI, alerts and settings ranges);
  - 20 AI service tests;
  - `e2e/ai-alerts.cjs` 12/12: a real alert from the AI service in the lab, grouped repeat detection,
    actions, viewer isolation;
  - Phase 3 browser test still 11/11.
- ✅ AI image: built and started (non-root, model checksum verified, registers with the API). Its
  `apt-get install ffmpeg` layer could not run in the build sandbox, because Debian mirrors are blocked.
- ✅ CPU: about 15% of one core per camera at 2 fps with YOLOX-Tiny (lab, one camera). Turning off
  ONNX Runtime thread spinning cut this from about 40%.
- 🟡 Alert email through a real provider: not tested (needs SMTP credentials).
- 🟡 Vehicle, loitering and tamper rules end to end: unit tested only, not run in the lab.
- ⛔ **Accuracy on real CCTV footage: not measured.** Needs 2–4 h of consented footage from the
  owner (day and night) to label; see `docs/ai-evaluation.md` §5. Until then, no accuracy figures
  may be published.
- Change from the original design: no Redis stream for frames. Each camera's newest frame is
  analysed in-process, and events go over HTTPS with ids and retries (architecture §6).

### Known limitations of Phase 4
- Small or distant people are often missed (coco128 sanity check, all sizes: 53% recall for Tiny at 0.5).
  Night/IR has not been evaluated.
- One AI host. Splitting cameras across several hosts is not built (`AI_MAX_CAMERAS` caps one host).
- Cameras sending H.264 with B-frames cannot be watched live in browsers. AI still works. The
  camera doc says how to fix it.
- The Edge image bundles Debian's GPL build of FFmpeg. Get a legal check before giving Edge devices
  to customers (`docs/04-dependencies-and-costs.md`).
- Smoke and fire detection are not offered (no licensed, evaluated model).

## Phase 5 — SaaS billing ✅ (tested against a local Razorpay stand-in)
Details: `docs/billing.md`.
- ✅ Razorpay Orders + Checkout:
  - orders are created on the server, for amounts priced on the server;
  - idempotent checkout key;
  - Checkout signature check, then the payment is re-read from Razorpay;
  - authorized payments are captured.
- ✅ Webhooks:
  - HMAC check on the raw body; forged events are not stored;
  - de-duplicated by event id, retried on failure;
  - handle payment captured/authorized/failed, order paid and refund processed.
- ✅ Fulfilment exactly once (order row lock, amount check). A duplicate payment is flagged for refund.
- ✅ Purchase, renewal (from the period end), upgrade with credit for unused days, extra cameras.
  Smaller plans are scheduled for the period end. A trial's unused days are kept. Plans cannot be
  smaller than the cameras in use.
- ✅ GST invoices:
  - CGST+SGST or IGST from the place of supply;
  - gap-free numbers per financial year (≤16 characters);
  - seller and buyer copies on each invoice;
  - printable / save as PDF.
- ✅ Coupons (percent or fixed, expiry, limit, once per client).
- ✅ Billing worker:
  - active → past due (grace; service continues) → suspended;
  - trial and cancelled plans expire;
  - scheduled changes applied;
  - reminder emails once per period;
  - reconciliation every 5 min; stale orders expire.
- ✅ Super Admin:
  - Billing page (status, seller details, orders, invoices, coupons, webhooks);
  - refunds from Payments;
  - **Record payment** for bank transfers, which also issues the invoice.
- ✅ Client: subscription page with plan picker, live GST quote, Checkout, scheduled changes,
  end at period end, billing details, invoices, payments. It honestly says when online payment is
  not set up.
- ✅ AI keeps running during the grace period (past due); live view already did.
- ✅ Tests:
  - 180 API tests, 36 of them new for billing;
  - `e2e/billing.cjs` 11/11 with the lab stand-in;
  - smoke test still 18/18.
- ⛔ **Real Razorpay not tested.** Needs the owner's test keys, then live keys (`docs/billing.md` §7).
- ⛔ The seller's GSTIN, legal name, address, SAC code and GST rate must come from the owner. An
  accountant should confirm the invoice format.
- 🟡 Reminder emails through a real provider: not tested (needs SMTP).

### Known limitations of Phase 5
- No auto-debit (Razorpay Subscriptions / UPI AutoPay). Plans are prepaid, with reminders.
- Refunds do not create GST credit notes. No e-invoicing (IRN). No server-side PDF files.
- A limited coupon can go one use over its limit if two clients pay at the same moment.
- Self-service sign-up with immediate payment is not built.

## Phase 6 — Reporting ✅ (lab-tested)
Details: `docs/reports.md`.
- ✅ Usage rollups (worker, every 10 min):
  - per-camera daily stats (health checks by result, outages, AI events);
  - per-company usage (cameras connected, AI events, notifications sent, evidence storage);
  - past days are filled once and never overwritten from partly-pruned raw data.
- ✅ Client reports:
  - period, branch and camera filters;
  - key figures, charts (alerts, uptime, AI events per day; alerts by type) with hover details and a table view;
  - branch and camera tables;
  - branch history and camera history (with status changes).
- ✅ Permissions: tenant from the session plus RLS. Viewers see only granted cameras, everywhere
  including exports. Out-of-scope ids answer 404. Usage is shown only with the billing permission.
- ✅ Exports:
  - summary, alert log and camera uptime as PDF (pdfkit), XLSX (own writer on fflate) and CSV;
  - CSV formula injection neutralised;
  - rate limited and audited.
- ✅ Platform report: money received net of refunds, clients, support response times and per-client
  usage, with exports.
- ✅ Support tickets:
  - client open, reply and close;
  - Super Admin queue, replies, internal notes, assignment, priority and status;
  - emails through the queue;
  - internal notes and staff-only fields enforced in the database.
- ✅ Tests:
  - 214 API tests, 34 of them new (21 reports, 13 support);
  - `e2e/reports.cjs` 11/11 in the browser.
- 🟡 Report screenshots use synthetic, clearly labelled demo history (`apps/api/test/lab-history.ts`);
  there is no real multi-week camera data in the lab.
- 🟡 Support and report emails through a real provider: not tested (needs SMTP).

### Known limitations of Phase 6
- PDF uses a Latin-only font: names in other scripts show as "?" in PDFs (CSV/XLSX keep them).
- No scheduled or emailed reports; no custom report builder.
- Support: no attachments, SLA timers, canned replies or reply-by-email.
- Stream minutes are not measured.
- Branch figures follow a camera's current branch.
- Uptime is sample-based: the share of health checks that found the camera online.

## Phase 7 — Security hardening ✅ (lab-tested; external review recommended)
- [x] TOTP two-factor sign-in:
  - encrypted secret, replay protection and 10 hashed recovery codes;
  - a login challenge step (5 minutes, 5 attempts, counts towards lockout);
  - set-up with a QR code drawn in the browser.
- [x] 2FA policy:
  - required for Super Admins by default (setting), and per company when the Client Admin turns it on;
  - sessions without 2FA are restricted server-side to set-up routes;
  - resets by the Client Admin, by a Super Admin, or with the server CLI (`reset-2fa`).
- [x] Strict Content-Security-Policy with a per-request nonce (`proxy.ts`), plus HSTS, Permissions-Policy and COOP.
- [x] Penetration-style suite built from the API's own route table (`pentest.test.ts`).
  - It found one issue: unfavouriting another company's camera answered 200. It now answers 404.
- [x] Privacy controls:
  - company data export and personal data download (no secrets);
  - deletion request;
  - tenant purge keeping tax and audit records;
  - user anonymisation;
  - retention of notifications, login attempts, sessions, challenges and the audit log, with database-enforced minimums;
  - Super Admin *Data retention* page and client *Privacy & security* page.
- [x] CI (`.github/workflows/ci.yml`): typecheck, API tests on Postgres 16, web build, `pnpm audit --prod`, AI tests and `pip-audit`; it also runs weekly.
  - Audits are clean. FastAPI was upgraded to 0.165.2 (Starlette 1.7.0) to fix pip-audit findings.
- [x] Drafts in `docs/legal/`: privacy policy, terms, data processing agreement, and a CCTV surveillance policy template with signage text.
  - The public `/privacy` and `/terms` pages were rewritten and say *draft, pending legal review*.
- [x] Tests:
  - API: 242 passing, 5 skipped (28 new).
  - Browser: `e2e/security.cjs` 13/13.
  - Regression: smoke 18/18, reports 11/11 with 2FA on.
- [x] Docs: `docs/security-and-privacy.md`, security checklist, API, database, testing and manuals.

### Known limitations of Phase 7
- **Legal review needed.** The privacy policy, terms, DPA and CCTV template are drafts. A lawyer
  must review them against the DPDP Act 2023 and Rules; `docs/legal/README.md` lists 12 questions.
- **No external penetration test yet.** It is recommended before launch.
- `style-src` still allows `'unsafe-inline'`, for React style attributes. Scripts are nonce-only.
- **Company deletion is staff-confirmed, not self-service.** The button opens an urgent ticket.
- 2FA is TOTP only: no WebAuthn/passkeys and no SMS.
- The billing e2e is state-dependent. Two steps need a fresh database (see `docs/testing.md`);
  on the lab database it gave 9/11.

## Phase 8 — Production deployment ✅ (lab-tested; not yet on a real server)
- [x] **Production stack** (`deploy/docker-compose.prod.yml`, `deploy/setup.sh`, `deploy/Caddyfile`):
  - Caddy with automatic HTTPS, HTTP→HTTPS, HSTS; `/api/internal/*` blocked; untrusted `X-Forwarded-For` overwritten;
  - non-root images, read-only root file systems for the app containers, all capabilities dropped, no public database/Redis ports;
  - secrets as files (`<NAME>_FILE`), generated by `setup.sh`; managed Postgres or the bundled one;
  - GPU option (`docker-compose.gpu.yml`); the AI service logs and reports which ONNX providers it really uses.
  - Screenshot: `docs/screenshots/phase8/02-production-stack-admin.png` (the stack running behind Caddy in the lab).
- [x] **Object storage for evidence** (migration 0013, `src/storage`): any S3-compatible bucket, per-tenant prefix,
  served only after an access check, database check on key prefixes, deletion queue so no path leaves footage behind.
  Tested against SeaweedFS. Runbook: `docs/operations/object-storage.md`.
- [x] **Monitoring** (`infra/monitoring`): Prometheus metrics on a private port (route patterns, never ids),
  Grafana dashboard (36 panels, `docs/screenshots/phase8/01-grafana-overview.png`), Alertmanager rules,
  Sentry-compatible error reports without personal data, real SMTP and bucket checks in `/api/health`.
  Runbooks: `docs/operations/monitoring.md`, `docs/operations/incident-response.md`.
- [x] **Super Admin → System status** (`/admin/system`, migration 0014): release, dependencies, migrations, database size,
  evidence, background queues needing attention.
- [x] **Backups**: nightly `pg_dump` encrypted with age, uploaded off-site, version guard (`deploy/backup`), read-only backup role.
- [x] **Restore drill recorded**: `docs/operations/restore-drills/2026-12-06.md` — passed on the third attempt
  (the first two found a pg_dump version mismatch and a table without RLS; both fixed). 443 MB restored in 8.5 s.
- [x] **Load test** (`deploy/loadtest`, report `docs/operations/load-test-2026-12.md`): 300 companies, 2,400 cameras,
  a year of history. 200 mixed users: 468 req/s, p95 529 ms, 0 errors. It found three performance problems, all fixed:
  - RLS policies forced sequential scans → index-friendly form (migration 0015; 462 ms → 1.7 ms);
  - camera health query → explicit tenant filter (9 ms → under 1 ms);
  - AI ingest owner lookup → split query (7.8 ms → 0.08 ms).
- [x] **Encryption key rotation**: `rotate-encryption-key` script (dry run, per tenant), audited; steps in `docs/operations/deployment.md` §9.
- [x] Runbooks: deployment (rewritten), launch checklist, backup and recovery, object storage, monitoring, incident response.
- [x] Tests: API 267 passing, 7 skipped (Phase 8 added storage, observability, RLS plans and key rotation); web typecheck clean.

### Known limitations of Phase 8
- **Not deployed to a real server.** Domain, TLS certificates, managed Postgres with PITR, the email provider and the cloud
  bucket all need the owner's accounts. PITR has not been exercised.
- **Load test on one shared 4-core box** with every service on it; repeat on the production server.
- **Restore drill** checked data, row counts and RLS, but did not start the app against the restored copy.
- **GPU node untested** (no GPU in the lab). CPU inference figures are from Phase 4.
- **Blackbox and node exporters and Alertmanager email** were not run in the lab (images could not be pulled).
- **Production backup, AI and Edge images** were not built from scratch here (package mirrors blocked in the build sandbox).
- One intermittent failure of `health-worker.test.ts` "reconciles the gateway…" in a full run; it passed alone and in two
  further full runs.
- WhatsApp notifications not built (BSP optional, not provided).

### Owner needs for launch
Domain; cloud account in an India region; managed PostgreSQL 16 with PITR; email provider (SPF/DKIM/DMARC);
Razorpay live keys and GST details; legal review of `docs/legal/`; an external penetration test; an outside uptime monitor.

## After launch readiness (2026-12-25)
- **NVR / DVR import:** Cameras → Import from NVR adds many channels of one Dahua (CP Plus, Imou), Hikvision or
  Uniview recorder at once, through an Edge device or directly. Includes a SmartPSS Lite guide in
  `docs/cameras-and-video.md`. Not yet tried on a real recorder.
- **PPE & hand hygiene, phase 9 (planned):** plan in `docs/05-ppe-and-hygiene-plan.md`. Built so far:
  - modules that stay "planned" until a Super Admin releases them with a model and an evaluation report;
  - the rule types and their settings, and the plan features;
  - the site survey and camera suitability check;
  - `hygiene_events` with RLS;
  - the labelling guide.

  **No detection exists yet.** The models need footage from a pilot site (stages P2–P5).

## How to resume
1. `pnpm install`, then start Postgres and Redis and create `.env` (see README).
2. `pnpm migrate && pnpm test` should show 294 passing, 7 skipped (more pass with `MEDIAMTX_BIN` and the `TEST_S3_*` variables).
   `services/ai`: `.venv/bin/python -m pytest` shows 21 passing.
3. The lab owner account has 2FA on. Keep its secret outside the repository and pass it to the
   e2e scripts as `E2E_OWNER_TOTP_SECRET` (reports, billing) or `E2E_OWNER_TOTP_FILE` (security).
   Use `E2E_ADMIN_TOTP_SECRET` for smoke. If it is lost, run
   `pnpm --filter @lensmon/api reset-2fa <email>`.
4. All phases are built. Next is the launch: work through `docs/operations/launch-checklist.md` on the real server.
