-- 0012 Phase 7: two-factor sign-in (TOTP), retention settings and privacy controls.

SELECT set_config('app.is_platform_admin', 'true', true);

-- ---------------------------------------------------------------------------
-- TOTP (RFC 6238). Secrets are sealed with the credential vault (AES-256-GCM), packed as
-- key version (1 byte) | iv (12) | auth tag (16) | ciphertext, with the user id as AAD.
-- ---------------------------------------------------------------------------
ALTER TABLE tenant_users
  ADD COLUMN totp_pending_enc bytea,          -- set during enrolment, until the first code is confirmed
  ADD COLUMN totp_last_step   bigint,         -- last accepted 30-second step: a code is never accepted twice
  ADD COLUMN totp_enabled_at  timestamptz,
  ADD COLUMN anonymised_at    timestamptz;
ALTER TABLE tenant_users ADD CONSTRAINT totp_enabled_has_secret CHECK (NOT totp_enabled OR totp_secret_enc IS NOT NULL);

-- One-time recovery codes, stored as SHA-256 hashes only.
CREATE TABLE mfa_recovery_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES tenant_users (id) ON DELETE CASCADE,
  tenant_id  uuid REFERENCES tenants (id) ON DELETE CASCADE,
  code_hash  bytea NOT NULL UNIQUE,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mfa_recovery_codes_user_idx ON mfa_recovery_codes (user_id);
ALTER TABLE mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfa_recovery_codes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON mfa_recovery_codes FOR ALL
  USING (app_is_platform_admin() OR tenant_id = app_current_tenant())
  WITH CHECK (app_is_platform_admin() OR tenant_id = app_current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON mfa_recovery_codes TO lensmon_app;

-- Short-lived "password accepted, waiting for the second factor" tickets. Only the API's
-- platform context touches them; no client context can read or create one.
CREATE TABLE mfa_challenges (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash bytea NOT NULL UNIQUE,
  user_id    uuid NOT NULL REFERENCES tenant_users (id) ON DELETE CASCADE,
  attempts   integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  ip         inet,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mfa_challenges_expiry_idx ON mfa_challenges (expires_at);
ALTER TABLE mfa_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfa_challenges FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_only ON mfa_challenges FOR ALL
  USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin());
GRANT SELECT, INSERT, UPDATE, DELETE ON mfa_challenges TO lensmon_app;

-- Company policy: every user of the company must use two-factor sign-in.
ALTER TABLE tenants
  ADD COLUMN require_2fa boolean NOT NULL DEFAULT false,
  ADD COLUMN purged_at   timestamptz;

CREATE OR REPLACE FUNCTION tenants_guard_lifecycle() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT app_is_platform_admin() AND (
       NEW.status IS DISTINCT FROM OLD.status
    OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
    OR NEW.purge_after IS DISTINCT FROM OLD.purge_after
    OR NEW.purged_at IS DISTINCT FROM OLD.purged_at
    OR NEW.slug IS DISTINCT FROM OLD.slug
    OR NEW.notes IS DISTINCT FROM OLD.notes
    OR NEW.suspended_reason IS DISTINCT FROM OLD.suspended_reason) THEN
    RAISE EXCEPTION 'only the platform administrator may change tenant lifecycle fields'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Login / session lookups now also return the two-factor state.
-- ---------------------------------------------------------------------------
DROP FUNCTION auth_find_user_for_login(citext);
CREATE FUNCTION auth_find_user_for_login(p_email citext)
RETURNS TABLE (
  id uuid, tenant_id uuid, role text, full_name text, password_hash text, status text,
  failed_login_count integer, locked_until timestamptz,
  tenant_status text, tenant_deleted boolean, totp_enabled boolean)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE prev text := coalesce(current_setting('app.is_platform_admin', true), '');
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  RETURN QUERY
    SELECT u.id, u.tenant_id, u.role, u.full_name, u.password_hash, u.status,
           u.failed_login_count, u.locked_until,
           t.status, (t.deleted_at IS NOT NULL), u.totp_enabled
    FROM tenant_users u
    LEFT JOIN tenants t ON t.id = u.tenant_id
    WHERE u.email = p_email AND u.deleted_at IS NULL
    LIMIT 1;
  PERFORM set_config('app.is_platform_admin', prev, true);
END $$;

DROP FUNCTION auth_lookup_session(bytea);
CREATE FUNCTION auth_lookup_session(p_token_hash bytea)
RETURNS TABLE (
  session_id uuid, user_id uuid, tenant_id uuid, role text, email citext, full_name text,
  user_status text, extra_permissions jsonb, last_seen_at timestamptz, expires_at timestamptz,
  tenant_status text, tenant_deleted boolean, totp_enabled boolean, tenant_require_2fa boolean)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE prev text := coalesce(current_setting('app.is_platform_admin', true), '');
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  RETURN QUERY
    SELECT s.id, u.id, u.tenant_id, u.role, u.email, u.full_name, u.status, u.extra_permissions,
           s.last_seen_at, s.expires_at, t.status, (t.deleted_at IS NOT NULL), u.totp_enabled,
           coalesce(t.require_2fa, false)
    FROM user_sessions s
    JOIN tenant_users u ON u.id = s.user_id AND u.deleted_at IS NULL
    LEFT JOIN tenants t ON t.id = u.tenant_id
    WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.expires_at > now();
  PERFORM set_config('app.is_platform_admin', prev, true);
END $$;

REVOKE ALL ON FUNCTION auth_find_user_for_login(citext), auth_lookup_session(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_user_for_login(citext), auth_lookup_session(bytea) TO lensmon_app;

-- ---------------------------------------------------------------------------
-- Retention. The runtime role cannot delete audit logs or login attempts directly; these
-- functions delete only rows older than a floor that cannot be lowered from the API.
-- ---------------------------------------------------------------------------
CREATE FUNCTION prune_audit_logs(p_days integer) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE n bigint; prev text := coalesce(current_setting('app.is_platform_admin', true), '');
BEGIN
  IF p_days IS NULL OR p_days < 365 THEN
    RAISE EXCEPTION 'audit logs are kept for at least 365 days' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.is_platform_admin', 'true', true);
  DELETE FROM audit_logs WHERE created_at < now() - make_interval(days => p_days);
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.is_platform_admin', prev, true);
  RETURN n;
END $$;

CREATE FUNCTION prune_login_attempts(p_days integer) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE n bigint; prev text := coalesce(current_setting('app.is_platform_admin', true), '');
BEGIN
  IF p_days IS NULL OR p_days < 30 THEN
    RAISE EXCEPTION 'login attempts are kept for at least 30 days' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.is_platform_admin', 'true', true);
  DELETE FROM login_attempts WHERE created_at < now() - make_interval(days => p_days);
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.is_platform_admin', prev, true);
  RETURN n;
END $$;

-- FORCE RLS applies to the function owner too: allow deletes in platform context only. The runtime
-- role still has no DELETE privilege on login_attempts, so only prune_login_attempts can use this.
CREATE POLICY login_attempts_prune ON login_attempts FOR DELETE USING (app_is_platform_admin());

REVOKE ALL ON FUNCTION prune_audit_logs(integer), prune_login_attempts(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_audit_logs(integer), prune_login_attempts(integer) TO lensmon_app;

INSERT INTO system_settings (key, value, description) VALUES
  ('security.require_2fa_super_admin', '1', '1 = Super Admins must use two-factor sign-in (recommended); 0 = optional.'),
  ('privacy.notification_retention_days', '180', 'Days sent or failed notifications (emails, in-app messages) are kept.'),
  ('privacy.login_attempt_retention_days', '90', 'Days login attempt records (email, IP, result) are kept. Minimum 30.'),
  ('privacy.deleted_user_anonymise_days', '30', 'Days after a user is removed before their name, email and phone are anonymised.'),
  ('audit.retention_days', '730', 'Days audit log entries are kept. Minimum 365.')
ON CONFLICT (key) DO NOTHING;
