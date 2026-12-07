-- LOAD TEST ONLY. Fills a SCRATCH database with synthetic clients so the load test reads realistic
-- table sizes: 300 companies, 2 branches and 8 cameras each (2,400 cameras), a year of daily camera
-- statistics (876k rows), 72k alerts with AI events, two days of 15-minute health checks, and one
-- signed-in session per client admin and viewer (tokens go to loadtest.sessions, a separate schema the
-- app role cannot read and that tenant RLS checks ignore; cleanup.sql drops it).
--
-- Every company is named "[LOADTEST] …" with slug "loadtest-…" and users @loadtest.invalid; the
-- users have no usable password. Never run this against a database that holds real customers:
--
--   psql "$ADMIN_URL" -v confirm=<database name> -f deploy/loadtest/seed.sql
\set ON_ERROR_STOP on
SELECT current_database() = :'confirm' AS ok \gset
\if :ok
\else
  \echo 'Refusing: pass -v confirm=<this database name> to confirm this is a scratch database.'
  \quit
\endif

BEGIN;
SELECT set_config('app.is_platform_admin', 'true', true);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM tenants WHERE slug LIKE 'loadtest-%') THEN RAISE EXCEPTION 'load test data already present; run cleanup.sql first'; END IF;
  IF EXISTS (SELECT 1 FROM payments) THEN RAISE EXCEPTION 'this database has payments: refusing (load test data belongs in a scratch database)'; END IF;
END $$;

CREATE TEMP TABLE lt_t AS
  SELECT g AS n, gen_random_uuid() AS id FROM generate_series(1, 300) g;
INSERT INTO tenants (id, name, slug, city, state)
  SELECT id, format('[LOADTEST] Company %s', n), format('loadtest-%s', n), 'Pune', 'Maharashtra' FROM lt_t;

INSERT INTO subscriptions (tenant_id, plan_id, status, billing_cycle, camera_limit, price_paise, current_period_start, current_period_end)
  SELECT id, (SELECT id FROM subscription_plans WHERE code = 'professional'), 'active', 'monthly', 10, 499900, now() - interval '10 days', now() + interval '20 days' FROM lt_t;

INSERT INTO tenant_users (tenant_id, role, email, full_name, password_hash, status)
  SELECT t.id, r.role, format('%s.%s@loadtest.invalid', r.role, t.n), format('Load %s %s', r.role, t.n), '!disabled-load-test-user', 'active'
  FROM lt_t t CROSS JOIN (VALUES ('client_admin'), ('client_viewer')) r(role);

CREATE TEMP TABLE lt_b AS
  SELECT t.id AS tenant_id, gen_random_uuid() AS id, b AS n FROM lt_t t, generate_series(1, 2) b;
INSERT INTO branches (id, tenant_id, name) SELECT id, tenant_id, format('Branch %s', n) FROM lt_b;

CREATE TEMP TABLE lt_c AS
  SELECT b.tenant_id, b.id AS branch_id, gen_random_uuid() AS id, (b.n - 1) * 4 + k AS n FROM lt_b b, generate_series(1, 4) k;
INSERT INTO cameras (id, tenant_id, branch_id, name, protocol, host, status, ai_enabled, last_connected_at, last_health_check_at, location)
  SELECT id, tenant_id, branch_id, format('Camera %s', n), 'rtsp', format('192.0.2.%s', n),  -- TEST-NET-1: never routable
         (ARRAY['online','online','online','online','online','unstable','offline','online'])[n], n <= 4, now(), now(), 'Load test'
  FROM lt_c;
INSERT INTO ai_rules (tenant_id, camera_id, name, detection_type, priority, notify_channels)
  SELECT tenant_id, id, 'Person in area', 'person', 'medium', '{in_app}' FROM lt_c WHERE n <= 4;

-- Viewers see the first branch's cameras.
INSERT INTO user_camera_grants (tenant_id, user_id, camera_id)
  SELECT c.tenant_id, u.id, c.id FROM lt_c c JOIN tenant_users u ON u.tenant_id = c.tenant_id AND u.role = 'client_viewer' WHERE c.n <= 4;

-- A year of daily stats (India days).
INSERT INTO camera_daily_stats (tenant_id, camera_id, day, health_checks, online_checks, unstable_checks, offline_checks, outages, ai_events)
  SELECT c.tenant_id, c.id, d::date, 1440, 1440 - u - o, u, o, (o > 0)::int + (o > 60)::int, CASE WHEN c.n <= 4 THEN (random() * 12)::int ELSE 0 END
  FROM lt_c c, generate_series((now() AT TIME ZONE 'Asia/Kolkata')::date - 365, (now() AT TIME ZONE 'Asia/Kolkata')::date - 1, interval '1 day') d,
       LATERAL (SELECT (random() * 20)::int AS u, CASE WHEN random() < 0.08 THEN (random() * 200)::int ELSE 0 END AS o) x;

-- Alerts: ~60 a year per AI camera, the last 20 still open or notified, with one AI event each.
CREATE TEMP TABLE lt_a AS
  SELECT gen_random_uuid() AS id, c.tenant_id, c.id AS camera_id, c.branch_id, r.id AS rule_id,
         now() - (random() * interval '365 days') AS ts, random() AS p
  FROM lt_c c JOIN ai_rules r ON r.camera_id = c.id, generate_series(1, 60) k WHERE c.n <= 4;
INSERT INTO alerts (id, tenant_id, camera_id, branch_id, rule_id, detection_type, priority, status, verification, title,
                    first_seen_at, last_seen_at, event_count, max_confidence, dedup_key, acknowledged_at, resolved_at)
  SELECT id, tenant_id, camera_id, branch_id, rule_id, 'person',
         CASE WHEN p < 0.1 THEN 'critical' WHEN p < 0.3 THEN 'high' WHEN p < 0.7 THEN 'medium' ELSE 'low' END,
         CASE WHEN ts > now() - interval '2 days' THEN 'dismissed' ELSE 'resolved' END,
         CASE WHEN p < 0.2 THEN 'false_positive' ELSE 'confirmed' END,
         'Person detected', ts, ts + interval '3 minutes', 1 + (p * 5)::int, 0.6 + p * 0.39, id::text,
         ts + interval '5 minutes', ts + interval '10 minutes'
  FROM lt_a;
INSERT INTO ai_events (tenant_id, camera_id, alert_id, detection_type, label, confidence, frame_ts, message)
  SELECT tenant_id, camera_id, id, 'person', 'person', 0.6 + p * 0.39, ts, 'Load test event' FROM lt_a;

-- Two days of 15-minute health checks.
INSERT INTO camera_health (tenant_id, camera_id, checked_at, status)
  SELECT c.tenant_id, c.id, g, CASE WHEN random() < 0.03 THEN 'unstable' ELSE 'online' END
  FROM lt_c c, generate_series(now() - interval '2 days', now(), interval '15 minutes') g;

-- Sessions for the load tool (12-hour expiry). Tokens live only in this scratch schema.
CREATE SCHEMA loadtest;
REVOKE ALL ON SCHEMA loadtest FROM PUBLIC;
CREATE TABLE loadtest.sessions (token text PRIMARY KEY, role text NOT NULL, tenant_id uuid NOT NULL);
WITH s AS (
  SELECT u.id AS user_id, u.tenant_id, u.role, encode(gen_random_bytes(32), 'hex') AS token
  FROM tenant_users u JOIN lt_t t ON t.id = u.tenant_id WHERE u.role IN ('client_admin', 'client_viewer')
), ins AS (
  INSERT INTO user_sessions (token_hash, user_id, tenant_id, expires_at, user_agent)
  SELECT sha256(convert_to(token, 'UTF8')), user_id, tenant_id, now() + interval '12 hours', 'lensmon-loadtest' FROM s
)
INSERT INTO loadtest.sessions SELECT token, role, tenant_id FROM s;
COMMIT;

ANALYZE;
SELECT (SELECT count(*) FROM tenants WHERE slug LIKE 'loadtest-%') AS tenants,
       (SELECT count(*) FROM cameras) AS cameras,
       (SELECT count(*) FROM camera_daily_stats) AS daily_stats,
       (SELECT count(*) FROM alerts) AS alerts,
       (SELECT count(*) FROM camera_health) AS health_rows,
       pg_size_pretty(pg_database_size(current_database())) AS db_size;
