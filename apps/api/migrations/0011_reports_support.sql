-- 0011 Phase 6: reporting read models and support tickets.
--
-- camera_daily_stats keeps one row per camera per India day, written by the worker's rollup
-- job from camera_health and ai_events. Raw health checks are pruned after 30 days and AI events
-- after ai.event_retention_days, so the rollup is what lets reports cover longer periods.

CREATE TABLE camera_daily_stats (
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id       uuid NOT NULL,
  day             date NOT NULL,                  -- Asia/Kolkata calendar day
  health_checks   integer NOT NULL DEFAULT 0 CHECK (health_checks >= 0),
  online_checks   integer NOT NULL DEFAULT 0 CHECK (online_checks >= 0),
  unstable_checks integer NOT NULL DEFAULT 0 CHECK (unstable_checks >= 0),
  offline_checks  integer NOT NULL DEFAULT 0 CHECK (offline_checks >= 0),  -- offline, auth_failed, error
  outages         integer NOT NULL DEFAULT 0 CHECK (outages >= 0),         -- online/unstable -> offline, auth_failed or error
  ai_events       integer NOT NULL DEFAULT 0 CHECK (ai_events >= 0),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, camera_id, day),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX camera_daily_stats_day_idx ON camera_daily_stats (tenant_id, day);

ALTER TABLE camera_daily_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE camera_daily_stats FORCE ROW LEVEL SECURITY;
-- Clients may read their own rows; only the platform context (the rollup job) writes.
CREATE POLICY tenant_read ON camera_daily_stats FOR SELECT
  USING (app_is_platform_admin() OR tenant_id = app_current_tenant());
CREATE POLICY platform_write ON camera_daily_stats FOR ALL
  USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin());
GRANT SELECT, INSERT, UPDATE, DELETE ON camera_daily_stats TO lensmon_app;

-- usage_records: the rollup writes these in platform context. Clients keep read access; the
-- AI ingest (tenant context) still adds ai_frames, so tenant writes stay limited to that metric.
ALTER TABLE usage_records ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
DROP POLICY tenant_isolation ON usage_records;
CREATE POLICY tenant_read ON usage_records FOR SELECT
  USING (app_is_platform_admin() OR tenant_id = app_current_tenant());
CREATE POLICY write_ai_frames ON usage_records FOR INSERT
  WITH CHECK (app_is_platform_admin() OR (tenant_id = app_current_tenant() AND metric = 'ai_frames'));
CREATE POLICY update_ai_frames ON usage_records FOR UPDATE
  USING (app_is_platform_admin() OR (tenant_id = app_current_tenant() AND metric = 'ai_frames'))
  WITH CHECK (app_is_platform_admin() OR (tenant_id = app_current_tenant() AND metric = 'ai_frames'));
CREATE POLICY platform_delete ON usage_records FOR DELETE USING (app_is_platform_admin());

-- ---------------------------------------------------------------------------
-- Support tickets
-- ---------------------------------------------------------------------------
CREATE SEQUENCE support_ticket_no_seq START 1001;
GRANT USAGE, SELECT ON SEQUENCE support_ticket_no_seq TO lensmon_app;

ALTER TABLE support_tickets
  ADD COLUMN ticket_no         bigint NOT NULL DEFAULT nextval('support_ticket_no_seq') UNIQUE,
  ADD COLUMN last_message_at   timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN last_message_by   text NOT NULL DEFAULT 'client' CHECK (last_message_by IN ('client', 'staff')),
  ADD COLUMN first_response_at timestamptz,
  ADD COLUMN resolved_at       timestamptz,
  ADD COLUMN closed_at         timestamptz;
ALTER SEQUENCE support_ticket_no_seq OWNED BY support_tickets.ticket_no;
CREATE INDEX support_tickets_queue_idx ON support_tickets (status, last_message_at DESC);

-- assigned_to points at a Super Admin (tenant_users row with no tenant). The composite tenant FK
-- in 0003 would reject that, so only the plain FK to tenant_users (id) is used for it.
ALTER TABLE support_ticket_messages
  ADD CONSTRAINT support_ticket_messages_body_len CHECK (char_length(body) BETWEEN 1 AND 10000),
  ADD COLUMN author_kind text NOT NULL DEFAULT 'client' CHECK (author_kind IN ('client', 'staff'));

-- Defence in depth: whatever the API does, a client context cannot assign tickets, change the
-- staff-only fields, or move a ticket to another tenant.
CREATE FUNCTION support_ticket_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF app_is_platform_admin() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.assigned_to IS NOT NULL OR NEW.first_response_at IS NOT NULL OR NEW.last_message_by <> 'client' THEN
      RAISE EXCEPTION 'support ticket field is managed by Lensmon AI staff' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
     OR NEW.first_response_at IS DISTINCT FROM OLD.first_response_at
     OR NEW.ticket_no IS DISTINCT FROM OLD.ticket_no
     OR NEW.priority IS DISTINCT FROM OLD.priority
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'support ticket field is managed by Lensmon AI staff' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER support_tickets_guard BEFORE INSERT OR UPDATE ON support_tickets
  FOR EACH ROW EXECUTE FUNCTION support_ticket_guard();

-- Clients never delete tickets or messages; messages are never edited.
DROP POLICY tenant_isolation ON support_ticket_messages;
CREATE POLICY read_messages ON support_ticket_messages FOR SELECT
  USING (app_is_platform_admin() OR (tenant_id = app_current_tenant() AND NOT is_internal));
CREATE POLICY add_messages ON support_ticket_messages FOR INSERT
  WITH CHECK (app_is_platform_admin() OR (tenant_id = app_current_tenant() AND NOT is_internal AND author_kind = 'client'));
CREATE POLICY platform_change_messages ON support_ticket_messages FOR UPDATE
  USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin());
CREATE POLICY platform_delete_messages ON support_ticket_messages FOR DELETE USING (app_is_platform_admin());

DROP POLICY tenant_isolation ON support_tickets;
CREATE POLICY read_tickets ON support_tickets FOR SELECT
  USING (app_is_platform_admin() OR tenant_id = app_current_tenant());
CREATE POLICY add_tickets ON support_tickets FOR INSERT
  WITH CHECK (app_is_platform_admin() OR tenant_id = app_current_tenant());
CREATE POLICY change_tickets ON support_tickets FOR UPDATE
  USING (app_is_platform_admin() OR tenant_id = app_current_tenant())
  WITH CHECK (app_is_platform_admin() OR tenant_id = app_current_tenant());
CREATE POLICY platform_delete_tickets ON support_tickets FOR DELETE USING (app_is_platform_admin());
