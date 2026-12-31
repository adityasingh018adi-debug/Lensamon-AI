-- 0024 Organisation owner, and location-based roles (Location Manager, Supervisor).
--
-- Nobody loses access: Client Admins stay Client Admins and Viewers stay Viewers. One Client Admin per company
-- (the longest-standing active one) also becomes the owner, whom other admins cannot remove, demote or reset.

ALTER TABLE tenant_users
  ADD COLUMN is_owner boolean NOT NULL DEFAULT false,
  -- A named, fixed set of permissions for someone who works at given locations. NULL = plain Viewer or Client Admin.
  ADD COLUMN position text CHECK (position IN ('location_manager', 'supervisor')),
  ADD CONSTRAINT owner_is_active_admin CHECK (NOT is_owner OR (role = 'client_admin' AND deleted_at IS NULL AND status <> 'disabled')),
  ADD CONSTRAINT position_is_for_viewers CHECK (position IS NULL OR role = 'client_viewer');
CREATE UNIQUE INDEX tenant_users_owner_uniq ON tenant_users (tenant_id) WHERE is_owner;

SELECT set_config('app.is_platform_admin', 'true', true);
UPDATE tenant_users u SET is_owner = true
WHERE u.id IN (SELECT DISTINCT ON (tenant_id) id FROM tenant_users
  WHERE role = 'client_admin' AND status <> 'disabled' AND deleted_at IS NULL ORDER BY tenant_id, status <> 'active', created_at, id);
SELECT set_config('app.is_platform_admin', '', true);

-- Access to a whole location, including cameras added to it later.
CREATE TABLE user_branch_grants (
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL,
  branch_id  uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, branch_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES tenant_users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX user_branch_grants_tenant_idx ON user_branch_grants (tenant_id);
CREATE INDEX user_branch_grants_branch_idx ON user_branch_grants (branch_id);
ALTER TABLE user_branch_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_branch_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_branch_grants USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())
  WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()));
GRANT SELECT, INSERT, UPDATE, DELETE ON user_branch_grants TO lensmon_app;

-- What a Viewer may see: cameras given one by one, plus every camera of their locations.
-- security_invoker: the caller's row-level security applies to the tables below.
CREATE VIEW user_visible_cameras WITH (security_invoker = true) AS
  SELECT tenant_id, user_id, camera_id FROM user_camera_grants
  UNION
  SELECT g.tenant_id, g.user_id, c.id FROM user_branch_grants g JOIN cameras c ON c.tenant_id = g.tenant_id AND c.branch_id = g.branch_id;
CREATE VIEW user_visible_branches WITH (security_invoker = true) AS
  SELECT tenant_id, user_id, branch_id FROM user_branch_grants
  UNION
  SELECT g.tenant_id, g.user_id, c.branch_id FROM user_camera_grants g JOIN cameras c ON c.id = g.camera_id AND c.deleted_at IS NULL;
GRANT SELECT ON user_visible_cameras, user_visible_branches TO lensmon_app;
