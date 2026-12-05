-- 0007 Phase 3: camera connection details, Lensmon Edge devices, gateway bookkeeping.

-- ---------------------------------------------------------------------------
-- Edge devices: a small on-site box (or PC) that reaches cameras on the customer's LAN and
-- pushes their streams OUT to the Lensmon gateway. The cloud never connects into the LAN.
-- ---------------------------------------------------------------------------
CREATE TABLE edge_devices (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  branch_id             uuid NOT NULL,
  name                  text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  status                text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'revoked')),
  -- One-time enrolment code (sha256), valid until enrollment_expires_at, cleared on use.
  enrollment_code_hash  bytea UNIQUE,
  enrollment_expires_at timestamptz,
  -- Long-lived device token (sha256). Set at enrolment, cleared on revoke.
  token_hash            bytea UNIQUE,
  agent_version         text,
  hostname              text,
  last_seen_at          timestamptz,
  last_ip               inet,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  revoked_at            timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  CHECK (status <> 'active' OR token_hash IS NOT NULL)
);
CREATE INDEX edge_devices_tenant_idx ON edge_devices (tenant_id, branch_id);
CREATE TRIGGER edge_devices_updated_at BEFORE UPDATE ON edge_devices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Camera connection details
-- ---------------------------------------------------------------------------
ALTER TABLE cameras
  ALTER COLUMN connection_mode SET DEFAULT 'direct',
  ADD COLUMN edge_device_id   uuid,
  ADD COLUMN onvif_port       integer CHECK (onvif_port IS NULL OR onvif_port BETWEEN 1 AND 65535),
  ADD COLUMN rtsp_sub_path    text,
  ADD COLUMN rtsp_transport   text NOT NULL DEFAULT 'tcp' CHECK (rtsp_transport IN ('tcp', 'udp')),
  ADD COLUMN vendor_template  text,
  ADD COLUMN video_codec      text,
  ADD COLUMN health_fail_streak integer NOT NULL DEFAULT 0,
  -- Edge cameras relay their full-quality stream only while someone asked for it recently.
  ADD COLUMN main_wanted_until timestamptz,
  ADD FOREIGN KEY (tenant_id, edge_device_id) REFERENCES edge_devices (tenant_id, id),
  -- Edge cameras must name their device; direct cameras must not.
  ADD CONSTRAINT cameras_edge_consistency CHECK ((connection_mode = 'edge') = (edge_device_id IS NOT NULL)),
  -- Paths are stored without credentials. Usernames/passwords live only in camera_credentials.
  ADD CONSTRAINT cameras_path_no_userinfo CHECK (
    (rtsp_path IS NULL OR rtsp_path !~ '@') AND (rtsp_sub_path IS NULL OR rtsp_sub_path !~ '@'));
CREATE INDEX cameras_edge_idx ON cameras (tenant_id, edge_device_id) WHERE deleted_at IS NULL;

-- Health history is pruned by the worker; this index keeps the prune cheap.
CREATE INDEX camera_health_checked_idx ON camera_health (checked_at);

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
ALTER TABLE edge_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE edge_devices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON edge_devices
  USING      (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()))
  WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()));
GRANT SELECT, INSERT, UPDATE, DELETE ON edge_devices TO lensmon_app;
GRANT USAGE ON SEQUENCE camera_health_id_seq TO lensmon_app;

-- Edge devices authenticate before any tenant is known (like a login), so these narrowly
-- scoped SECURITY DEFINER lookups return only the identifying fields, by hash.
CREATE OR REPLACE FUNCTION edge_find_by_token(p_token_hash bytea)
RETURNS TABLE (device_id uuid, tenant_id uuid, branch_id uuid, tenant_ok boolean)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE prev text := coalesce(current_setting('app.is_platform_admin', true), '');
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  RETURN QUERY
    SELECT d.id, d.tenant_id, d.branch_id, (t.status = 'active' AND t.deleted_at IS NULL)
    FROM edge_devices d JOIN tenants t ON t.id = d.tenant_id
    WHERE d.token_hash = p_token_hash AND d.status = 'active';
  PERFORM set_config('app.is_platform_admin', prev, true);
END $$;

CREATE OR REPLACE FUNCTION edge_find_enrollment(p_code_hash bytea)
RETURNS TABLE (device_id uuid, tenant_id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE prev text := coalesce(current_setting('app.is_platform_admin', true), '');
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  RETURN QUERY
    SELECT d.id, d.tenant_id
    FROM edge_devices d JOIN tenants t ON t.id = d.tenant_id
    WHERE d.enrollment_code_hash = p_code_hash AND d.enrollment_expires_at > now()
      AND d.status <> 'revoked' AND t.status = 'active' AND t.deleted_at IS NULL;
  PERFORM set_config('app.is_platform_admin', prev, true);
END $$;

REVOKE ALL ON FUNCTION edge_find_by_token(bytea), edge_find_enrollment(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION edge_find_by_token(bytea), edge_find_enrollment(bytea) TO lensmon_app;
