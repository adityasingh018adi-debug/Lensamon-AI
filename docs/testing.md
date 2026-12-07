# Lensmon AI — Testing

## Automated API tests (`apps/api/test`, Vitest)
These run against a **real PostgreSQL** database (`lensmon_test`), which is rebuilt from the
migrations on every run, so the suite also checks that migrations apply cleanly from empty.

```bash
pnpm test
```

| Suite | Covers |
|---|---|
| `auth.test.ts` | Login, cookie flags, generic errors, lockout, IP rate limit, logout revocation, idle expiry, disabled users, CSRF token, cross-origin rejection, password reset (one-time, revokes sessions, weak password), no account enumeration, change password, full invitation flow |
| `tenant-isolation.test.ts` | Client A vs B through the API (list, update, delete, re-invite by ID, body-smuggled tenant IDs, dashboard counts, Super Admin routes); viewer restrictions and explicit grants; **database-level RLS** as the runtime role across 20 tenant tables, closed-by-default with no context, cross-tenant inserts, lifecycle trigger, composite FKs, append-only audit, no context leak from the login function |
| `platform.test.ts` | Client creation (paid/trial pricing, missing prices, custom plans, duplicate email rollback), extend & limits, suspend/activate, delete with confirmation & restore, plan editing → public pricing, settings, overview MRR/ARR, audit trail, last-admin protection, viewer invitation, demo requests, health |
| `cameras.test.ts` | Camera CRUD, plan limit (incl. concurrent adds), inactive subscription, SSRF refusal, credentials never returned, AAD binding, viewer grants, playback tokens, gateway hook (read/publish/API/deny-by-default, revoked grant, suspended tenant), Edge enrolment/config/health/revoke, tenant isolation for cameras and Edge devices |
| `probe.test.ts` | Digest auth known answers, SDP + H.264 SPS parsing, vendor templates, RTSP URL parsing; probing the lab simulator (needs `MEDIAMTX_BIN`) |
| `health-worker.test.ts` | Status rules (unstable → offline, auth failed, error, flapping), silent Edge devices, gateway reconciliation, pruning |
| `ai.test.ts` | AI on/off rules (service installed, plan, subscription), zone and rule validation, plan-gated rule types and email, viewer restrictions, internal API token, model licence allow-list, assignments (AI on, active tenant, plan), status and frame metering, gateway read access for the AI user, alert creation and notifications, **duplicate suppression** (retried event ids), **grouping** within the window and a new alert after a quiet period, refused events (disabled rule, suspended tenant), alert emails (send, retry with backoff, per-user preference), alert visibility per camera grant, cross-tenant isolation of alerts and snapshots (API and RLS), alert workflow (acknowledge, resolve, false alarm, reopen), notifications read state, snapshot retention, rule deletion keeping alerts |
| `billing.test.ts` | GST split and place of supply, invoice numbers per financial year, honest "not set up" states, seller profile validation, server-side Razorpay orders (local HTTP stand-in, real HMAC signatures), checkout idempotency, forged Checkout signature, amount mismatch, capturing authorized payments, invoice contents, repeat confirmation, webhook-only activation, duplicate and forged webhooks, failed payments, tenant isolation, upgrade credit, scheduled downgrade, camera-count check, coupons, reconciliation, order expiry, past due → suspended, reminder emails once per period, scheduled change at period end, cancellation, manual payments, refunds, RLS write lock |
| `reports.test.ts` | Rollup maths (uptime checks, outages, AI events, usage), backfill never overwriting a finished day, RLS write lock on rollup tables, admin vs viewer scope, out-of-scope branch/camera 404s, cross-tenant isolation, branch and camera filters, status timeline, period validation, CSV (BOM, formula neutralising), XLSX (sheets, numeric cells), PDF (text extracted from the file), viewer exports, export audit, platform report and exports |
| `support.test.ts` | Ticket creation and Super Admin email (delivered by the worker), validation, viewer permission, cross-tenant 404s, role separation, internal notes hidden (API and database), staff reply → waiting on client and client email, client reply → reopened and assignee email, assignment limited to Super Admins, database guards on staff-only fields, resolve email, close, audit |
| `security.test.ts` | TOTP maths (RFC 6238 vectors, window, replay), 2FA set-up/enable/disable, login challenge (expiry, attempt limit, lockout), recovery codes single-use, required-2FA restricted sessions, admin and Super Admin resets, company 2FA policy, company and personal data exports without secrets, deletion request, tenant purge keeping billing/audit records, user anonymisation, retention minimums |
| `pentest.test.ts` | Penetration-style suite built from the API's own route table: anonymous access, cross-role, machine routes, CSRF and foreign Origin, company B using company A's ids on every client route, viewer limits, injection and junk input |
| `security-units.test.ts` | Credential vault (round trip, AAD binding, tamper detection, key rotation), SSRF guard (private/reserved ranges, DNS tricks, ports), Argon2id + policy, billing period maths |
| `storage.test.ts` | Secrets from `_FILE`, storage configuration (https in production), the S3 store against a real S3-compatible server (put/get/missing/delete/bucket check, wrong keys), evidence under the tenant prefix, cross-tenant refusal before the bucket is read, database check on key prefixes, expiry and deletion queue with retry on outage, company purge |
| `observability.test.ts` | Prometheus metrics by route pattern (never by id), metrics not on the public API, metrics server routes, platform and queue gauges without customer names, Sentry-compatible error reports (off without DSN, no personal data, only unexpected errors), System status page data, real SMTP check |
| `rls-plans.test.ts` | Every tenant policy uses the index-friendly range form; the planner uses the tenant index (`Index Cond`); visibility with no context, tenant and platform contexts |
| `key-rotation.test.ts` | Encryption key rotation: dry run, re-sealing camera credentials and 2FA secrets to the new key version, decrypt after rotation, idempotent second run, audit entry |

Latest result (2026-12-07): **267 passing, 7 skipped** without `MEDIAMTX_BIN` and the `TEST_S3_*` variables. Phase 5 added 36 billing tests; Phase 6 added 34 (21 reports, 13 support); Phase 7 added 28 (19 security and privacy, 9 penetration-style); Phase 8 added 28 (storage, observability, RLS plans, key rotation; 2 of them need the `TEST_S3_*` server).

The real-S3 tests run when `TEST_S3_ENDPOINT`, `TEST_S3_ACCESS_KEY_ID`, `TEST_S3_SECRET_ACCESS_KEY` and `TEST_S3_BUCKET` are set (they passed against SeaweedFS in the lab):

```bash
TEST_S3_ENDPOINT=http://127.0.0.1:8333 TEST_S3_ACCESS_KEY_ID=… TEST_S3_SECRET_ACCESS_KEY=… TEST_S3_BUCKET=lensmon-test pnpm test
```

**Known flake:** once in Phase 8, `health-worker.test.ts` "reconciles the gateway…" failed in a full run and passed alone and in the next two full runs. If it repeats, look at timing in the gateway stand-in.

The API test helpers enable 2FA for Super Admins by default (the platform requires it), and `Agent.login` answers the code step automatically.

**CI** (`.github/workflows/ci.yml`) runs typecheck, these tests against Postgres 16, the web build, `pnpm audit --prod`, the AI service tests and `pip-audit` on every push, pull request and weekly.

## AI service tests (`services/ai/tests`, pytest)
```bash
cd services/ai && python -m venv .venv && .venv/bin/pip install -r requirements.txt -r requirements-dev.txt
sh scripts/fetch_models.sh yolox_tiny     # downloads the model and checks its SHA-256
.venv/bin/python -m pytest -q
```
Covers:
- the detector against the official YOLOX demo image, and refusal of unregistered models;
- JPEG stream splitting and credential redaction;
- the worker turning a detection into an event with a snapshot;
- the manager following assignments and frame metering;
- the rule engine: sightings, cooldown, minimum duration with gap tolerance, thresholds, vehicle
  filters, zones using the feet point, ignore zones, loitering, schedules, tamper rules, rule updates;
- the tamper analyser: normal frames and lighting changes, covered, defocused, moved, obstructed, a real photo.

Latest result: **20 / 20 passing**.

Detector accuracy is measured separately with `services/ai/eval/evaluate.py`; see `docs/ai-evaluation.md`.

## Browser smoke test (`e2e/smoke.cjs`, Playwright)
Drives the real UI against a running stack: public site, pricing from the API, demo request,
login redirect, Super Admin creating a client and extending its subscription, invitation
acceptance, client admin adding branches and inviting a viewer with a permission, honest
empty dashboards, viewer restrictions, suspension signing users out, and mobile layout.

```bash
E2E_ADMIN_EMAIL=… E2E_ADMIN_PASSWORD=… E2E_DEMO_PASSWORD=… node e2e/smoke.cjs
```

Requires the `playwright` package with Chromium, plus `pnpm seed` in demo mode. Latest result:
**18 / 18 passing**.

## Camera browser test (`e2e/cameras.cjs`, Playwright)
Needs the camera lab running (gateway, worker, Edge agent, simulator; see
`operations/deployment.md`). It checks that the cameras list shows the lab camera online, that the sub-stream
**actually plays over WebRTC** in the grid (frames advancing), and that the full-quality stream starts on demand. It also covers the health page, the wizard
refusing a private address, Edge enrolment and revocation, a viewer blocked without a grant, the viewer able to watch
once granted, and access removed again.

```bash
E2E_DEMO_PASSWORD=… node e2e/cameras.cjs
```

Latest result: **11 / 11 passing**. Screenshots in `docs/screenshots/phase3` carry a "Lab test" label
because the video is a test pattern.

## AI browser test (`e2e/ai-alerts.cjs`, Playwright)
Needs the camera lab plus the AI service (`uvicorn lensmon_ai.app:app --port 8100` in `services/ai`, with
`AI_SERVICE_TOKEN` set for both the API and the service). The lab simulator must publish a clip with a person
in it; see `docs/ai-evaluation.md` §4. The test covers:
- AI set-up showing plan features and the registered model;
- drawing a zone on the live picture, adding an intrusion rule and turning AI on;
- the AI service reporting that it is analysing;
- a **real alert** from the AI service appearing in the alerts centre with its snapshot, and in the notification bell;
- a repeat detection grouped into the same alert;
- acknowledge, confirm, comment and resolve, with the activity log;
- the email preference;
- a viewer without a grant seeing none of it.

```bash
E2E_DEMO_PASSWORD=… node e2e/ai-alerts.cjs
```

Latest result: **12 / 12 passing**. Screenshots are in `docs/screenshots/phase4`; the picture is a
COCO photo, not a customer camera.

## Billing browser test (`e2e/billing.cjs`, Playwright)
This runs against the lab stack. The API and worker point at the Razorpay **test stand-in**
(`apps/api/test/lab-razorpay.ts`) instead of Razorpay. Only Checkout's script is replaced by a fake
that pays through the stand-in; everything after the payment is the real code path.

```bash
cd apps/api && RAZORPAY_STUB_KEY_ID=rzp_test_LensmonLab01 RAZORPAY_STUB_KEY_SECRET=<random> npx tsx test/lab-razorpay.ts &
# start the API and worker with RAZORPAY_KEY_ID/RAZORPAY_KEY_SECRET (same values), RAZORPAY_WEBHOOK_SECRET=<random>,
# RAZORPAY_API_URL=http://127.0.0.1:4999/v1; clear the seller details first so step 1 sees "not set up"
E2E_DEMO_PASSWORD=… E2E_OWNER_EMAIL=… E2E_OWNER_PASSWORD=… E2E_WEBHOOK_SECRET=<random> node e2e/billing.cjs
```
Result on 2026-12-06: **11/11 passed**. The run covers:
- the honest "not set up" message, then the seller details being filled in;
- a coupon, a GST quote and a paid checkout;
- the printable tax invoice;
- duplicate and forged webhooks;
- a partial refund;
- a manual bank-transfer payment;
- viewer blocked; phone layout.

Screenshots: `docs/screenshots/phase5/`.

## Reports and support browser test (`e2e/reports.cjs`, Playwright)
Runs against the lab stack (API, worker, web). The report screenshots use **synthetic demo history**
loaded by `apps/api/test/lab-history.ts` (DEMO_MODE only; every camera and alert it creates says
"demo history").

```bash
cd apps/api && DEMO_MODE=true npx tsx --env-file=../../.env test/lab-history.ts
E2E_DEMO_PASSWORD=… E2E_OWNER_EMAIL=… E2E_OWNER_PASSWORD=… node e2e/reports.cjs
```
Result on 2026-12-06: **11/11 passed**. The run covers:
- reports with key figures, charts, hover breakdown and table view;
- PDF, Excel and CSV downloads, checked for content;
- camera history (status changes) and branch history;
- a viewer limited to the camera granted to them, with another camera's history and export refused;
- a support ticket from the client, then the Super Admin's internal note, assignment, reply and resolution;
- the client seeing the reply but not the note;
- the platform report with an Excel export;
- the phone layout (no sideways scrolling).

Screenshots: `docs/screenshots/phase6/`.

## Security browser test (`e2e/security.cjs`, Playwright)
The lab owner account has 2FA on. Its secret is kept outside the repository, and the e2e scripts read it from `E2E_OWNER_TOTP_SECRET` or `E2E_OWNER_TOTP_FILE`. `smoke.cjs` uses `E2E_ADMIN_TOTP_SECRET`.

```bash
E2E_DEMO_PASSWORD=… E2E_OWNER_EMAIL=… E2E_OWNER_PASSWORD=… E2E_OWNER_TOTP_FILE=/path/to/secret node e2e/security.cjs
```
Result on 2026-12-06: **13/13 passed**. The run covers:
- the reset CLI;
- forced enrolment with the QR code;
- the code step, including a refused wrong code;
- recovery-code sign-in;
- the platform settings and data-retention pages;
- a client admin turning 2FA on;
- a company-wide requirement forcing a viewer to enrol;
- an admin reset (the viewer is signed out);
- the company export and personal download, checked for secrets;
- the deletion request;
- the CSP nonce check on every page;
- the phone layout.

Screenshots: `docs/screenshots/phase7/`. Regression runs on 2026-12-06 with 2FA on: smoke 18/18, reports 11/11.

**Billing e2e is state-dependent.** Two of its steps expect an empty database: "client sees 'not set up'" and "Super Admin fills seller details". On a lab database that already has seller details and invoices it gave 9/11. On a fresh database it passes 11/11.

## Manual test checklist (before each release)
- [ ] Sign in/out as each role; session expires after idle timeout
- [ ] Password reset email arrives (real provider) and link works once
- [ ] Client A admin cannot see Client B anywhere in the UI
- [ ] Suspend a client → its open browser tabs return to sign-in
- [ ] Plan price change appears on /pricing; existing subscriptions unchanged
- [ ] Mobile: navigation drawer, tables scroll horizontally
- [ ] Razorpay **test keys**: pay with a test card and a UPI test ID; the invoice, webhook (Billing → Webhooks) and a refund all appear; repeat with live keys for ₹1-level smoke payment and refund it
- [ ] Invoice format, SAC code and GST rate confirmed by an accountant
- [ ] Alert email arrives from the real provider, with a working link to the alert
- [ ] An AI rule on a real camera fires at night (IR) and on a busy day; false alarms marked in the app
- [ ] Open a PDF, XLSX and CSV export in Adobe Reader, Excel and Google Sheets; numbers and dates read correctly
- [ ] Support ticket emails arrive from the real provider (Super Admin and client)
- [ ] 2FA with Google Authenticator, Microsoft Authenticator and 1Password on real phones; the 2FA reset email arrives
- [ ] Response headers on the production domain checked with securityheaders.com / Mozilla Observatory
- [ ] Open a company export ZIP and check it with the customer's DPO

## Not yet tested
- Real cameras and NVRs from each vendor (blocked on owner hardware).
- WebRTC over the public internet with TURN.
- Alert email through a real provider.
- Payments against real Razorpay (test or live). Only the local stand-in has been used; needs the owner's keys.
- Billing reminder emails through a real provider.
- Support ticket emails through a real provider.
- Exports opened in desktop Excel / Adobe Reader (the files were checked by parsing them, and the
  XLSX with openpyxl).
- Reports over months of real data (performance of the 366-day range at scale).
- AI accuracy on real CCTV footage (blocked on owner footage; see `docs/ai-evaluation.md` §5).
- The vehicle, loitering and tamper rules end to end in the lab (unit tested only).
- The AI image's ffmpeg layer: Debian mirrors are blocked in the build sandbox. The rest of the AI
  image was built and started.
- The web, API and Edge images were not rebuilt this phase.
- Razorpay success, failure, duplicate webhook, expiry, renewal and cancellation.
- An external penetration test (recommended before launch).

- Load and restore on the production server (both done in the lab: `docs/operations/load-test-2026-12.md`, `docs/operations/restore-drills/2026-12-06.md`).
- PITR on a managed database (needs the owner's cloud account).
- The GPU inference node (no GPU in the lab).
- The blackbox and node exporters and Alertmanager email delivery (images could not be pulled in the lab).
- The production backup, AI and Edge images built from scratch (package mirrors blocked in the build sandbox).

These are listed with their phases in `docs/03-roadmap.md`. The launch checks are in `docs/operations/launch-checklist.md`.
