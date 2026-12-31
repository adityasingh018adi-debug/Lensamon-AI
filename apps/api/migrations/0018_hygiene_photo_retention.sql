-- 0018 How long a company keeps its Kitchen hygiene photos (default 24 hours). Results are kept; only pictures go.
-- AI alert snapshots are separate and keep their own retention.
CREATE TABLE hygiene_settings (
  tenant_id  uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  photo_days integer NOT NULL DEFAULT 1 CHECK (photo_days BETWEEN 1 AND 90),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE hygiene_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE hygiene_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON hygiene_settings
  USING      (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())
  WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()));
GRANT SELECT, INSERT, UPDATE, DELETE ON hygiene_settings TO lensmon_app;

-- Changing the setting also applies to photos already stored.
GRANT UPDATE (expires_at) ON media_objects TO lensmon_app;
SELECT set_config('app.is_platform_admin', 'true', true);
UPDATE media_objects m SET expires_at = m.created_at + interval '1 day'
WHERE EXISTS (SELECT 1 FROM hygiene_photos p WHERE p.media_key = m.key)
   OR EXISTS (SELECT 1 FROM hygiene_checklist_entries e WHERE e.media_key = m.key);
SELECT set_config('app.is_platform_admin', '', true);
