-- Phase 8 (load test finding): make row-level security index-friendly.
--
-- The policies read "app_is_platform_admin() OR tenant_id = app_current_tenant()". PostgreSQL cannot
-- use an index for an OR whose first arm does not mention the column, so every tenant query scanned
-- the whole table and filtered it: a 365-day report read 876,000 daily-stat rows to return 2,920.
--
-- The same rule is now written as one range over tenant_id whose bounds depend on the context:
--   tenant context     lo = hi = the tenant            -> exactly that tenant's rows (index range)
--   platform context   lo = 00000000-…, hi = ffffffff-… -> every row
--   no context         lo = ffffffff-…, hi = 00000000-… -> empty range, no rows
-- Who can see what does not change (the isolation and security tests prove it); only the plans do.
-- Rows with no tenant (Super Admin users, their sessions and platform audit entries) stay visible to the
-- platform context only.
-- Rule for new tables: write tenant policies with app_tenant_lo()/app_tenant_hi() (test/rls-plans.test.ts checks).

CREATE FUNCTION app_tenant_lo() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN app_is_platform_admin() THEN '00000000-0000-0000-0000-000000000000'::uuid
              ELSE coalesce(app_current_tenant(), 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid) END
$$;
CREATE FUNCTION app_tenant_hi() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN app_is_platform_admin() THEN 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid
              ELSE coalesce(app_current_tenant(), '00000000-0000-0000-0000-000000000000'::uuid) END
$$;

-- Tables whose tenant_id is never null.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_events', 'ai_rules', 'alert_actions', 'alerts', 'branches', 'camera_credentials', 'camera_health',
    'camera_streams', 'cameras', 'detection_zones', 'edge_devices', 'media_objects', 'notification_rules', 'notifications',
    'recordings_metadata', 'user_camera_favourites', 'user_camera_grants']
  LOOP
    EXECUTE format('ALTER POLICY tenant_isolation ON %I USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())', t);
  END LOOP;
  -- Tables where platform rows have no tenant.
  FOREACH t IN ARRAY ARRAY['tenant_users', 'user_sessions', 'password_reset_tokens', 'audit_logs', 'mfa_recovery_codes']
  LOOP
    EXECUTE format('ALTER POLICY tenant_isolation ON %I USING ((tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi()) OR (tenant_id IS NULL AND app_is_platform_admin()))', t);
  END LOOP;
  -- Read-only for clients, written by the platform: the platform's "FOR ALL" policy also applied to reads
  -- and brought the OR back, so it now covers writes only (reads go through tenant_read, which includes the platform).
  FOREACH t IN ARRAY ARRAY['camera_daily_stats', 'invoices', 'subscriptions', 'payments', 'billing_orders']
  LOOP
    EXECUTE format('ALTER POLICY tenant_read ON %I USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())', t);
    EXECUTE format('DROP POLICY platform_write ON %I', t);
    EXECUTE format('CREATE POLICY platform_insert ON %I FOR INSERT WITH CHECK (app_is_platform_admin())', t);
    EXECUTE format('CREATE POLICY platform_update ON %I FOR UPDATE USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin())', t);
    EXECUTE format('CREATE POLICY platform_delete ON %I FOR DELETE USING (app_is_platform_admin())', t);
  END LOOP;
END $$;

ALTER POLICY tenant_read ON usage_records USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi());
ALTER POLICY update_ai_frames ON usage_records
  USING ((tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi()) AND (app_is_platform_admin() OR metric = 'ai_frames'));

ALTER POLICY read_tickets ON support_tickets USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi());
ALTER POLICY change_tickets ON support_tickets USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi());
ALTER POLICY read_messages ON support_ticket_messages
  USING ((tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi()) AND (app_is_platform_admin() OR NOT is_internal));

ALTER POLICY tenants_select ON tenants USING (id BETWEEN app_tenant_lo() AND app_tenant_hi());
ALTER POLICY tenants_update ON tenants USING (id BETWEEN app_tenant_lo() AND app_tenant_hi());
