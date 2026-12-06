# Lensmon AI — Database Design (PostgreSQL 16)

The source of truth is the SQL in `apps/api/migrations/`. This document explains it.

## Conventions

* Primary keys are `uuid` (`gen_random_uuid()`), so no guessable sequential IDs appear in URLs.
* All timestamps are `timestamptz`. Money is stored as `bigint` **paise** with a `currency`
  column, never as floats.
* Every tenant-owned table has `tenant_id uuid NOT NULL` with an FK to `tenants`, an index
  leading with `tenant_id`, and RLS enabled and forced.
* Deletes of tenants are **soft** (`deleted_at`) with a restore window. Hard deletion is a
  scheduled job after the retention period.
* Two DB roles: `lensmon_migrator` (owner, runs migrations) and `lensmon_app` (runtime: CRUD
  only, no DDL, no `BYPASSRLS`).

## Entity overview

| # | Table | Tenant-scoped | Purpose | Built |
|---|---|---|---|---|
| 1 | `tenants` | (is the tenant) | Client companies: legal name, GSTIN, status, contact | ✅ Phase 2 |
| 2 | `tenant_users` | ✅ (NULL for platform staff) | Users, Argon2id hash, role, status, 2FA secret (encrypted) | ✅ Phase 2 |
| 3 | `user_roles` | — | Role catalogue: `super_admin`, `client_admin`, `client_viewer` + permission JSON | ✅ Phase 2 |
| 3a | `user_sessions` | ✅ | Hashed session tokens, expiry, IP, user agent | ✅ Phase 2 |
| 3b | `password_reset_tokens` | ✅ | Hashed one-time tokens, 30 min expiry | ✅ Phase 2 |
| 3c | `login_attempts` | — | Rate limiting and lockout evidence | ✅ Phase 2 |
| 3d | `user_camera_grants` | ✅ | Which cameras a viewer may see | ✅ schema, Phase 3 UI |
| 4 | `branches` | ✅ | Sites and locations of a tenant | ✅ Phase 2 |
| 5 | `cameras` | ✅ | Camera metadata, protocol, status, AI flag | ✅ schema, Phase 3 logic |
| 6 | `camera_credentials` | ✅ | AES-256-GCM ciphertext, nonce, key version. **Never selected by list endpoints** | ✅ schema |
| 7 | `camera_streams` | ✅ | Main/sub stream paths, gateway node, codec, resolution, fps | ✅ schema |
| 8 | `camera_health` | ✅ | Time series of health checks (status, latency, error code) | ✅ schema |
| 9 | `ai_models` | — (platform) | Model name, version, licence, task, file checksum | ✅ Phase 4 (registered by the AI service) |
| 10 | `ai_rules` | ✅ | Per-camera rule: type, threshold, schedule, min duration, cooldown, priority, channels; soft delete | ✅ Phase 4 |
| 11 | `detection_zones` | ✅ | Polygons (normalised 0–1 coords) per camera; include / ignore | ✅ Phase 4 |
| 12 | `ai_events` | ✅ | Raw detections: confidence, bbox, model, snapshot key, unique client event id (idempotency) | ✅ Phase 4 |
| 13 | `alerts` | ✅ | Grouped episodes (dedup key camera:rule): priority, status workflow, verification | ✅ Phase 4 |
| 13a | `alert_actions` | ✅ | Acknowledgement, verification, comments, notifications sent | ✅ Phase 4 |
| 13b | `media_objects` | ✅ | Evidence snapshots (bytea), expiry; served only for visible cameras | ✅ Phase 4 (migration 0009) |
| 14 | `recordings_metadata` | ✅ | Snapshot and clip objects, size, retention expiry | ✅ schema |
| 15 | `subscriptions` | ✅ | Plan, billing cycle, status, period dates, grace end, camera limit, scheduled change | ✅ Phase 2 (manual), Phase 5 (online, lifecycle) |
| 16 | `subscription_plans` | — (platform) | Editable plans and prices (seeded from the brief) | ✅ Phase 2 |
| 17 | `payments` | ✅ | Razorpay and manual payments (incl. failed attempts), refunds, order link, reference | ✅ Phase 5 |
| 18 | `invoices` | ✅ | Invoice number, GST breakdown, credit/discount, seller and buyer copies, order link | ✅ Phase 5 |
| 18a | `webhook_events` | — | Idempotency store for Razorpay webhooks (verified events only) | ✅ Phase 5 |
| 18b | `billing_orders` | ✅ (read) | Checkout orders: kind, plan, cycle, cameras, priced amounts, GST, idempotency key, Razorpay order id, status, expiry | ✅ Phase 5 (migration 0010) |
| 18c | `invoice_series` | — (platform) | Gap-free counter per financial year | ✅ Phase 5 |
| 18d | `billing_profile` | — (platform) | Seller legal name, GSTIN, address, state, SAC, prefix, GST rate (one row) | ✅ Phase 5 |
| 18e | `coupons` · `coupon_redemptions` | — (platform) | Coupons; one redemption row per paid order | ✅ Phase 5 |
| 18f | `billing_reminders` | — (platform) | One row per reminder email kind and period | ✅ Phase 5 |
| 19 | `notifications` | ✅ | In-app and email; delivery status, attempts, next retry | ✅ Phase 4 |
| 20 | `audit_logs` | ✅ (NULL for platform actions) | Actor, action, target, IP, metadata. Append-only (no UPDATE/DELETE grant) | ✅ Phase 2 |
| 21 | `support_tickets` · `support_ticket_messages` | ✅ | Tickets (number, category, priority, status, assignee, first-response and resolution times) and messages (client, staff or internal note). Internal notes hidden from clients by RLS; a trigger stops client contexts changing staff-only fields | ✅ Phase 6 (migration 0011) |
| 22 | `system_settings` | — (platform) | Key/value platform config (trial days, grace days, retention) | ✅ Phase 2 |
| 23 | `usage_records` | ✅ (read) | Daily per-company usage: cameras connected, AI frames, AI events, notifications sent, evidence storage. Written by the rollup job (platform context); clients may only add `ai_frames` (AI ingest). `stream_minutes` not measured | ✅ Phase 6 |
| 23a | `camera_daily_stats` | ✅ (read) | Daily per-camera read model for reports: health checks by result, outages, AI events. Keeps history after raw checks and events are pruned | ✅ Phase 6 (migration 0011) |
| 24 | `mfa_recovery_codes` | ✅ | SHA-256 hashes of one-time 2FA recovery codes, used time | ✅ Phase 7 (migration 0012) |
| 24a | `mfa_challenges` | — (platform only) | Hashed sign-in challenge between password and code: 5 min, attempt counter | ✅ Phase 7 (migration 0012) |

### Migration 0012 (security and privacy, Phase 7)
* `tenant_users`:
  * `totp_secret_enc` holds the sealed secret, and `totp_pending_enc` holds it during set-up.
  * `totp_last_step` provides replay protection.
  * `totp_enabled_at` and `anonymised_at` are new.
  * A CHECK stops 2FA from being on without a secret.
* `tenants`:
  * `require_2fa` is the company-wide policy.
  * `purged_at` records when the purge ran. It is protected by the lifecycle guard trigger, so
    tenants cannot change it.
* The login and session lookup functions now also return the 2FA state.
* `prune_audit_logs(days)` and `prune_login_attempts(days)` are `SECURITY DEFINER` functions with
  hard minimums (365 and 30 days). The runtime role still cannot delete audit rows directly.
* New settings: `security.require_2fa_super_admin`, `privacy.notification_retention_days`,
  `privacy.login_attempt_retention_days`, `privacy.deleted_user_anonymise_days` and
  `audit.retention_days`.

"✅ schema" means the table, constraints, indexes and RLS policy exist and are tested for
isolation, but the feature logic arrives in the phase named.

## Key relationships

```
tenants 1─* branches 1─* cameras 1─1 camera_credentials
   │                       │ 1─* camera_streams, camera_health, detection_zones, ai_rules
   │                       └ 1─* ai_events *─1 alerts 1─* alert_actions
   ├─* tenant_users 1─* user_sessions, user_camera_grants *─1 cameras
   ├─* subscriptions *─1 subscription_plans
   │        └ 1─* payments, invoices
   └─* audit_logs, notifications, support_tickets, usage_records, recordings_metadata
```

## RLS policy pattern

```sql
ALTER TABLE branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE branches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON branches
  USING      (app_is_platform_admin() OR tenant_id = app_current_tenant())
  WITH CHECK (app_is_platform_admin() OR tenant_id = app_current_tenant());
```

`app_current_tenant()` reads `current_setting('app.tenant_id', true)` and returns NULL when it
is unset. In that case **no rows** match, so the default is closed.

## Backup strategy (summary; detail in `docs/operations/backup-recovery.md`)

* Managed Postgres with point-in-time recovery (7–35 days WAL), plus a nightly `pg_dump`
  to a separate object storage bucket and account, encrypted, kept for 30 days.
* A monthly restore drill into a scratch database, with the result recorded.
* Object storage: versioning on the evidence bucket, and lifecycle rules matching retention settings.
