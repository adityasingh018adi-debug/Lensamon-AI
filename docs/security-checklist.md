# Lensmon AI — Security Checklist

✅ implemented and covered by automated tests · 🟡 implemented, not yet tested · ⬜ planned (phase)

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
- ⬜ TOTP two-factor authentication (Phase 7)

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
- ⬜ Strict Content-Security-Policy with nonces for the web app (Phase 7)

## Secrets & data
- ✅ Camera credentials: AES-256-GCM, row-bound AAD, versioned keys for rotation (unit tested)
- ✅ Secrets only via environment; `.env` git-ignored; `.env.example` has placeholders
- ✅ Production config refuses demo mode, console email, insecure cookies
- ✅ Log redaction of cookies, auth and CSRF headers
- ✅ Append-only audit log (runtime role has no UPDATE/DELETE)
- ⬜ Move encryption keys to a KMS / secret manager in production (Phase 8)

## Camera & network
- ✅ SSRF guard: blocks private, loopback, link-local, CGNAT, metadata and reserved ranges, all resolved addresses checked, port allow-list; applied to the test, create, update, health check and gateway pull of every direct camera
- ✅ Probes and gateway pulls use the *validated* IP (no re-resolution), defeating DNS rebinding
- ✅ Signed, short-lived playback tokens (HMAC, path-bound, 120 s to start, 30 min cap); the gateway hook re-checks camera, tenant, user and grant in the database before every read
- ✅ Gateway denies all publish/read/API actions by default; Edge devices may publish only to their own cameras' paths
- ✅ Camera credentials never returned by any API (tested); AES-256-GCM bound to tenant + camera; only sent to the owning Edge device and to the internal gateway API
- ✅ Edge enrolment codes single-use, 24 h, stored hashed; device tokens hashed; revocation immediate
- ✅ `/api/internal/*` not proxied by the web app
- ✅ Camera limit enforced in the database transaction with a per-tenant lock (no race to exceed the plan)
- ⬜ RTSPS for Edge → gateway ingest and HTTPS/TURN for WebRTC in production (Phase 8; config documented)
- ⬜ Option for Edge devices to keep camera passwords on site only (future)

## Billing data
- ✅ Tenants can read but never write subscriptions, invoices and payments (RLS write policies are platform-only, migration 0008)

## Payments (Phase 5)
- ⬜ Server-side Razorpay order creation; payment signature verification (HMAC-SHA256)
- ⬜ Webhook signature verification; idempotency via `webhook_events (provider, event_id)` unique key (schema ready)
- ⬜ Subscription activation only from verified webhooks; reconciliation job

## Operations
- ⬜ HTTPS everywhere with HSTS (reverse proxy / platform, Phase 8)
- ⬜ Automated backups + restore drill (see operations/backup-recovery.md)
- ⬜ Dependency vulnerability scanning in CI; external penetration test before launch
- ⬜ Legal review of privacy policy & terms (DPDP Act 2023)
