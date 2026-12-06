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
| `security-units.test.ts` | Credential vault (round trip, AAD binding, tamper detection, key rotation), SSRF guard (private/reserved ranges, DNS tricks, ports), Argon2id + policy, billing period maths |

Latest result: **180 passing, 5 skipped** without `MEDIAMTX_BIN` (185 with it). Phase 5 added 36 billing tests.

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

## Not yet tested
- Real cameras and NVRs from each vendor (blocked on owner hardware).
- WebRTC over the public internet with TURN.
- Alert email through a real provider.
- Payments against real Razorpay (test or live). Only the local stand-in has been used; needs the owner's keys.
- Billing reminder emails through a real provider.
- AI accuracy on real CCTV footage (blocked on owner footage; see `docs/ai-evaluation.md` §5).
- The vehicle, loitering and tamper rules end to end in the lab (unit tested only).
- The AI image's ffmpeg layer: Debian mirrors are blocked in the build sandbox. The rest of the AI
  image was built and started.
- The web, API and Edge images were not rebuilt this phase.
- Razorpay success, failure, duplicate webhook, expiry, renewal and cancellation.
- Load tests.

These are listed with their phases in `docs/03-roadmap.md`.
