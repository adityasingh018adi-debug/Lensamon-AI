# Lensmon AI — Security Checklist

✅ implemented and covered by automated tests · 🟡 implemented, not yet tested · ⬜ planned (phase)

**Status after Phase 8:** every item engineering can do is done and tested in the lab. The remaining ⬜ items are future options or owner actions (legal review, external penetration test, launch checks on the real server — see `operations/launch-checklist.md`).

## Authentication & sessions
- ✅ Argon2id password hashing (OWASP parameters); timing-equalised login for unknown emails
- ✅ Password policy (length, character classes, no email name, common prefixes)
- ✅ Opaque random session tokens, stored only as SHA-256 hashes; server-side revocation
- ✅ Idle timeout and absolute session lifetime (configurable)
- ✅ `HttpOnly`, `SameSite=Lax`, `Secure` + `__Host-` prefix in production
- ✅ Login rate limit per IP (Redis-backed when configured) + per-account lockout
- ✅ Generic login errors; forgot-password does not reveal whether an account exists
- ✅ One-time, expiring, hashed reset/invite tokens; reset revokes all sessions
- ✅ Suspending a client or disabling a user revokes their sessions immediately
- ✅ No default or hard-coded admin account; Super Admin created by CLI
- ✅ TOTP two-factor sign-in: encrypted secret, codes single-use (replay-protected), hashed one-time recovery codes, 5-minute / 5-attempt login challenge, wrong codes count towards lockout (Phase 7)
- ✅ 2FA required for Super Admins by default, and per company when the Client Admin turns it on; sessions without it are restricted server-side to set-up routes (tested)
- ✅ 2FA reset by Client Admin (not self) / Super Admin / server CLI; signs the user out, audited, user emailed

## Authorisation & tenant isolation
- ✅ PostgreSQL row-level security, `FORCE`d, on every tenant table; closed by default
- ✅ Runtime DB role without `BYPASSRLS` and without DDL rights; migrator role separate
- ✅ Tenant taken only from the server-side session; IDs in URLs/bodies cannot cross tenants
- ✅ Composite foreign keys prevent cross-tenant references even by platform code
- ✅ Role and permission checks on every route (Super Admin / Client Admin / Viewer)
- ✅ Tenants cannot change their own lifecycle fields (DB trigger)
- ✅ `security_invoker` views so views obey RLS
- ✅ Last-admin protection, no self-demotion

## Web security
- ✅ CSRF: SameSite cookies + Origin check + per-session HMAC token header
- ✅ Security headers (Helmet on the API; frame-deny, nosniff, referrer policy on the web)
- ✅ React output escaping; no `dangerouslySetInnerHTML`
- ✅ Parameterised SQL only; dynamic column lists built from allow-lists
- ✅ Input validation (zod) on every endpoint; body size limit
- ✅ Safe post-login redirects (relative, same-area paths only)
- ✅ Strict Content-Security-Policy with a per-request nonce and `'strict-dynamic'`; no inline scripts; `object-src 'none'`, `frame-ancestors 'none'` (e2e checked)
- ✅ HSTS, Permissions-Policy, Cross-Origin-Opener-Policy, no `X-Powered-By` (Phase 7)
- 🟡 `style-src` still allows `'unsafe-inline'` (React style attributes); scripts are nonce-only

## Secrets & data
- ✅ Camera credentials: AES-256-GCM, row-bound AAD, versioned keys for rotation (unit tested)
- ✅ Secrets only via environment; `.env` git-ignored; `.env.example` has placeholders
- ✅ Production config refuses demo mode, console email, insecure cookies
- ✅ Log redaction of cookies, auth and CSRF headers
- ✅ Append-only audit log (runtime role has no UPDATE/DELETE)
- ✅ Every secret can be read from a file (`<NAME>_FILE`, Docker secrets); production compose uses files, not inline values (tested)
- ✅ Encryption key rotation: add a key version, run `rotate-encryption-key` (`operations/deployment.md` §9); re-seals camera credentials and 2FA secrets, audited (tested)
- ✅ Evidence snapshots in a private S3-compatible bucket under a per-tenant prefix, never public, served only after an access check; https required in production; optional SSE (tested)
- ✅ Backups encrypted with age before upload; the server holds only the public key; backup role is read-only
- ⬜ Keys in a cloud KMS / secret manager instead of files (future; files are acceptable for launch)

## Camera & network
- ✅ SSRF guard: blocks private, loopback, link-local, CGNAT, metadata and reserved ranges, all resolved addresses checked, port allow-list; applied to the test, create, update, health check and gateway pull of every direct camera
- ✅ Probes and gateway pulls use the *validated* IP (no re-resolution), defeating DNS rebinding
- ✅ Signed, short-lived playback tokens (HMAC, path-bound, 120 s to start, 30 min cap); the gateway hook re-checks camera, tenant, user and grant in the database before every read
- ✅ Gateway denies all publish/read/API actions by default; Edge devices may publish only to their own cameras' paths
- ✅ Camera credentials never returned by any API (tested); AES-256-GCM bound to tenant + camera; only sent to the owning Edge device and to the internal gateway API
- ✅ Edge enrolment codes single-use, 24 h, stored hashed; device tokens hashed; revocation immediate
- ✅ `/api/internal/*` not proxied by the web app
- ✅ Camera limit enforced in the database transaction with a per-tenant lock (no race to exceed the plan)
- 🟡 Encrypted Edge video: run `deploy/secure-video.sh` once on the server (public port 8554 then accepts only encrypted video). RTSPS for Edge → gateway ingest and HTTPS/TURN for WebRTC in production (config and runbook in `operations/deployment.md`; verify on the real server)
- ⬜ Option for Edge devices to keep camera passwords on site only (future)

## AI analysis & evidence (Phase 4)
- ✅ AI service authenticated to the API with a shared Bearer token (≥24 chars, constant-time comparison); `/api/internal/ai/*` refuses requests without it (tested) and is never proxied by the web app
- ✅ The AI service reads video through the gateway as user `ai`, and the hook allows it only for cameras with AI turned on in active tenants (tested). Camera passwords are never sent to the AI service
- ✅ Stream URLs with credentials are redacted from AI service logs and status messages (unit tested)
- ✅ The AI service cannot choose a tenant. The API finds the camera's tenant and works in that tenant's RLS context, and events for disabled rules, rule types outside the plan or suspended tenants are refused (tested)
- ✅ Idempotent event ingestion (unique client event id) and grouping under an advisory lock, so retries cannot duplicate alerts or notifications (tested)
- ✅ Evidence snapshots are stored in `media_objects` under forced RLS. They are served only to users who can see that camera, only before expiry, with `cache-control: private` and `nosniff`. Other tenants get 404 at the API and zero rows at the DB level (tested)
- ✅ Snapshots are checked to be JPEG (magic bytes) and ≤1.5 MB; request body ≤3 MB
- ✅ Viewers see alerts only for cameras granted to them. Acting on alerts needs `alerts.manage`, and changing AI set-up needs `cameras.manage` (tested)
- ✅ Retention: snapshots expire (`evidence.default_snapshot_retention_days`) and raw AI events are pruned (`ai.event_retention_days`) by the worker (tested)
- ✅ Only models with an allow-listed licence are registered or loaded. Model files are verified against pinned SHA-256 checksums when downloaded
- ✅ No facial recognition or biometric identification anywhere in the product
- ✅ AI service container runs as a non-root user and is not published to the host in `docker-compose.yml`
- 🟡 The AI service's `/health` and `/metrics` are unauthenticated (they show camera ids and counts only); keep the service on the private network
- ⬜ Move evidence to object storage with per-tenant prefixes and signed URLs when volume requires it (later phase)

## Billing data
- ✅ Tenants can read but never write subscriptions, invoices and payments (RLS write policies are platform-only, migration 0008)

## Payments (Phase 5)
- ✅ Razorpay orders are created on the server, for amounts priced on the server; the browser never sends a price
- ✅ Checkout signature (HMAC-SHA256 of `order_id|payment_id`, constant-time compare), then the payment is re-read from Razorpay before activation
- ✅ Webhooks are verified on the raw body (`X-Razorpay-Signature`). Invalid ones are rejected and not stored. Each `X-Razorpay-Event-Id` is processed once
- ✅ Activation is idempotent (order row lock); the amount must equal the order total; a second payment for a paid order is flagged for refund, never applied twice
- ✅ Reconciliation job finds payments whose callback and webhook were both lost
- ✅ Key secret and webhook secret are only in server env (API + worker); `RAZORPAY_API_URL` cannot be overridden in production
- ✅ No card / VPA / bank / contact data stored from payments; Lensmon AI never handles card details (Razorpay Checkout)
- ✅ New billing tables: tenants read only their own orders; profile, invoice counter, coupons, redemptions and reminders are platform-only (RLS, migration 0010)
- 🟡 Tested against a local Razorpay stand-in only; repeat the checks with real test keys (`docs/billing.md` §7)

## Reports and support (Phase 6)
- [x] Reports take the tenant from the session; RLS scopes every query; viewers limited to granted cameras in figures, charts, tables and exports
- [x] Out-of-scope or foreign branch/camera ids answer 404 (tested), never an empty report
- [x] Company-wide usage hidden from users without `billing.manage`
- [x] CSV cells that would run as spreadsheet formulas are prefixed with `'` (tested)
- [x] Exports: `no-store`, rate limited (20/min per IP), audited with dataset, format, period, filters and row count
- [x] Rollup tables are read-only to clients (RLS); only the platform-context worker writes them
- [x] Support: internal notes hidden from clients by RLS; client contexts cannot add staff/internal messages, assign tickets or change priority (trigger); clients never delete tickets or messages
- [x] Staff names are not shown to clients; ticket creation rate limited; 50 open tickets per company
- [ ] Attachments are not built. If added, scan uploads and serve them with `Content-Disposition: attachment`

## Privacy (Phase 7)
- ✅ Company data export (ZIP, `company.manage`, 3/hour) and personal data download for every user (5/hour); secret columns never exported (tested); audited; `no-store`
- ✅ Company deletion request needs the exact company name and goes to staff as an urgent ticket
- ✅ Purge of deleted companies after `purge_after`, keeping tax/audit records; deleted users anonymised after a configurable period (tested)
- ✅ Retention for notifications, login attempts, sessions, tokens, 2FA challenges and audit log, with database-enforced minimums (audit ≥ 365 days, login attempts ≥ 30) (tested)
- ✅ Draft privacy policy, terms, DPA and CCTV surveillance policy template (`docs/legal/`), marked as drafts on the site
- ⬜ Lawyer's review of the drafts against the DPDP Act 2023 and Rules — **owner action**

## Testing & supply chain (Phase 7)
- ✅ Penetration-style suite driven by the API's own route table: anonymous, cross-role, CSRF/Origin, cross-tenant ids on every route, viewer limits, injection input (`apps/api/test/pentest.test.ts`)
- ✅ CI on every push, pull request and weekly: typecheck, API tests, web build, `pnpm audit --prod`, AI tests, `pip-audit`
- ✅ Audits clean at the end of Phase 7 (FastAPI/Starlette upgraded to fix pip-audit findings)
- ⬜ External penetration test before launch — **recommended; owner to commission**

## Operations
- ✅ HTTPS via Caddy (automatic certificates, HTTP→HTTPS, HSTS); `/api/internal/*` blocked at the proxy; untrusted `X-Forwarded-For` overwritten
- 🟡 Production compose: app images run as a non-root user; web, API, worker and AI have read-only root file systems; services drop all capabilities with `no-new-privileges`; database and Redis ports not published (config checked, not yet run on a real server)
- ✅ Nightly encrypted backups with version guard; restore drill recorded (`operations/restore-drills/2026-12-06.md`), including an RLS check on the restored copy
- ✅ Metrics on a private port, never through Caddy; Grafana reachable only over SSH; Sentry events scrubbed of cookies, auth headers and request bodies
- ✅ Row-level security in an index-friendly form (`tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi()`), so isolation does not force sequential scans; plans and visibility tested (`rls-plans.test.ts`)
- ✅ Load-tested to 200 mixed users with 0 errors (`operations/load-test-2026-12.md`)
- ⬜ Restore drill and load test repeated on the production server — **launch checklist**
