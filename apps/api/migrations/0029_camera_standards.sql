-- 0029 The company's own list of standard rules shown on its cameras. No row = the built-in list. Only adds.
CREATE TABLE camera_standards (
  tenant_id  uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  -- [{"text": "...", "cameraIds": null | ["..."]}]; null = every camera
  rules      jsonb NOT NULL CHECK (jsonb_typeof(rules) = 'array'),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES tenant_users (tenant_id, id) ON DELETE SET NULL (updated_by)
);
ALTER TABLE camera_standards ENABLE ROW LEVEL SECURITY;
ALTER TABLE camera_standards FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON camera_standards USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())
  WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()));
GRANT SELECT, INSERT, UPDATE, DELETE ON camera_standards TO lensmon_app;
