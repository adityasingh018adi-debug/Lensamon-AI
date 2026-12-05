-- 0004 Row-level security, runtime grants, and narrowly-scoped auth functions.
--
-- Model: the API connects as lensmon_app (no BYPASSRLS, not the table owner). Each request
-- transaction sets app.tenant_id / app.is_platform_admin / app.user_id from the server-side
-- session. FORCE ROW LEVEL SECURITY makes the policies apply even to the table owner.
-- With no context set, every tenant-scoped query returns zero rows (closed by default).

-- ---------------------------------------------------------------------------
-- Standard tenant isolation policy for every table with a tenant_id column
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenant_users', 'user_sessions', 'password_reset_tokens', 'branches', 'subscriptions',
    'audit_logs', 'cameras', 'camera_credentials', 'camera_streams', 'camera_health',
    'user_camera_grants', 'user_camera_favourites', 'detection_zones', 'ai_rules', 'alerts',
    'alert_actions', 'ai_events', 'recordings_metadata', 'invoices', 'payments',
    'notification_rules', 'notifications', 'support_tickets', 'usage_records']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING      (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()))
      WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()))$p$, t);
  END LOOP;
END $$;

-- Internal support notes are hidden from clients.
ALTER TABLE support_ticket_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_ticket_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON support_ticket_messages
  USING      (app_is_platform_admin() OR (tenant_id = app_current_tenant() AND NOT is_internal))
  WITH CHECK (app_is_platform_admin() OR (tenant_id = app_current_tenant() AND NOT is_internal));

-- tenants: a client sees and edits only its own row; only the platform creates/deletes.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenants_select ON tenants FOR SELECT
  USING (app_is_platform_admin() OR id = app_current_tenant());
CREATE POLICY tenants_update ON tenants FOR UPDATE
  USING (app_is_platform_admin() OR id = app_current_tenant())
  WITH CHECK (app_is_platform_admin() OR id = app_current_tenant());
CREATE POLICY tenants_insert ON tenants FOR INSERT WITH CHECK (app_is_platform_admin());
CREATE POLICY tenants_delete ON tenants FOR DELETE USING (app_is_platform_admin());

-- Platform catalogues: readable by every authenticated context, writable by platform only.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscription_plans', 'ai_models', 'system_settings', 'user_roles']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY catalogue_read ON %I FOR SELECT USING (true)', t);
    EXECUTE format('CREATE POLICY catalogue_write ON %I FOR ALL USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin())', t);
  END LOOP;
END $$;

-- Platform-only tables.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['webhook_events', 'coupons']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY platform_only ON %I USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin())', t);
  END LOOP;
END $$;

-- login_attempts: anyone may record an attempt; only the platform may read them.
ALTER TABLE login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY login_attempts_insert ON login_attempts FOR INSERT WITH CHECK (true);
CREATE POLICY login_attempts_read ON login_attempts FOR SELECT USING (app_is_platform_admin());

-- ---------------------------------------------------------------------------
-- Auth functions (SECURITY DEFINER). Login happens before a tenant is known, so these
-- read across tenants and return only the minimum fields login/session checks need.
-- ---------------------------------------------------------------------------
-- Each function raises the platform flag only for its own query and restores the previous
-- value before returning, so the elevated context never leaks into the caller's transaction.
CREATE OR REPLACE FUNCTION auth_find_user_for_login(p_email citext)
RETURNS TABLE (
  id uuid, tenant_id uuid, role text, full_name text, password_hash text, status text,
  failed_login_count integer, locked_until timestamptz,
  tenant_status text, tenant_deleted boolean)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE prev text := coalesce(current_setting('app.is_platform_admin', true), '');
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  RETURN QUERY
    SELECT u.id, u.tenant_id, u.role, u.full_name, u.password_hash, u.status,
           u.failed_login_count, u.locked_until,
           t.status, (t.deleted_at IS NOT NULL)
    FROM tenant_users u
    LEFT JOIN tenants t ON t.id = u.tenant_id
    WHERE u.email = p_email AND u.deleted_at IS NULL
    LIMIT 1;
  PERFORM set_config('app.is_platform_admin', prev, true);
END $$;

CREATE OR REPLACE FUNCTION auth_lookup_session(p_token_hash bytea)
RETURNS TABLE (
  session_id uuid, user_id uuid, tenant_id uuid, role text, email citext, full_name text,
  user_status text, extra_permissions jsonb, last_seen_at timestamptz, expires_at timestamptz,
  tenant_status text, tenant_deleted boolean)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE prev text := coalesce(current_setting('app.is_platform_admin', true), '');
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  RETURN QUERY
    SELECT s.id, u.id, u.tenant_id, u.role, u.email, u.full_name, u.status, u.extra_permissions,
           s.last_seen_at, s.expires_at, t.status, (t.deleted_at IS NOT NULL)
    FROM user_sessions s
    JOIN tenant_users u ON u.id = s.user_id AND u.deleted_at IS NULL
    LEFT JOIN tenants t ON t.id = u.tenant_id
    WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.expires_at > now();
  PERFORM set_config('app.is_platform_admin', prev, true);
END $$;

CREATE OR REPLACE FUNCTION auth_find_reset_token(p_token_hash bytea)
RETURNS TABLE (token_id uuid, user_id uuid, tenant_id uuid, purpose text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE prev text := coalesce(current_setting('app.is_platform_admin', true), '');
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  RETURN QUERY
    SELECT r.id, r.user_id, r.tenant_id, r.purpose
    FROM password_reset_tokens r
    JOIN tenant_users u ON u.id = r.user_id AND u.deleted_at IS NULL
    WHERE r.token_hash = p_token_hash AND r.used_at IS NULL AND r.expires_at > now();
  PERFORM set_config('app.is_platform_admin', prev, true);
END $$;

REVOKE ALL ON FUNCTION auth_find_user_for_login(citext), auth_lookup_session(bytea),
                       auth_find_reset_token(bytea) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Runtime grants (least privilege)
-- ---------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO lensmon_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO lensmon_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO lensmon_app;
-- Append-only / read-only exceptions
REVOKE UPDATE, DELETE ON audit_logs FROM lensmon_app;
REVOKE UPDATE, DELETE ON login_attempts FROM lensmon_app;
REVOKE INSERT, UPDATE, DELETE ON user_roles FROM lensmon_app;
REVOKE ALL ON schema_migrations FROM lensmon_app;
GRANT EXECUTE ON FUNCTION auth_find_user_for_login(citext), auth_lookup_session(bytea),
                          auth_find_reset_token(bytea) TO lensmon_app;
