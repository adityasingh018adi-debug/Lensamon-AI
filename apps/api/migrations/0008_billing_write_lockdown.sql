-- 0008 Defence in depth: clients may READ their subscription, invoices and payments, but only
-- the platform (Super Admin / billing worker) may change them. Camera limits come from the
-- subscription row, so a client must never be able to write it, even through a bug in the API.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscriptions', 'invoices', 'payments']
  LOOP
    EXECUTE format('DROP POLICY tenant_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY tenant_read ON %I FOR SELECT
      USING (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()))$p$, t);
    EXECUTE format('CREATE POLICY platform_write ON %I FOR ALL USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin())', t);
  END LOOP;
END $$;
