-- 0030 One platform owner: the only account that may create client companies. Only adds.
-- The primary key allows a single row, so a second owner cannot exist.
CREATE TABLE platform_owner (
  only_one boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  user_id  uuid NOT NULL REFERENCES tenant_users (id),
  set_at   timestamptz NOT NULL DEFAULT now()
);

-- The Super Admin in use becomes the owner (the one who signed in last).
SELECT set_config('app.is_platform_admin', 'true', true);
INSERT INTO platform_owner (user_id)
SELECT id FROM tenant_users WHERE role = 'super_admin' AND status = 'active' AND deleted_at IS NULL
ORDER BY last_login_at DESC NULLS LAST, created_at, id LIMIT 1;
SELECT set_config('app.is_platform_admin', '', true);

ALTER TABLE platform_owner ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_owner FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_only ON platform_owner USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin());
-- No route changes the owner; only the create-super-admin command on the server does.
GRANT SELECT, INSERT, UPDATE ON platform_owner TO lensmon_app;
REVOKE DELETE ON platform_owner FROM lensmon_app;

-- The security page reads sign-in attempts by time.
CREATE INDEX login_attempts_created_idx ON login_attempts (created_at DESC);
