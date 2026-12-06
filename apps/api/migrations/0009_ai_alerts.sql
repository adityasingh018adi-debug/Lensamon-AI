-- 0009 Phase 4: AI rules lifecycle, idempotent AI events, evidence snapshots, notification
-- preferences and AI status per camera.

-- Rules are soft-deleted: alerts and events keep pointing at the rule that raised them.
ALTER TABLE ai_rules ADD COLUMN deleted_at timestamptz;
ALTER TABLE ai_rules ADD CONSTRAINT ai_rules_notify_channels_valid CHECK (notify_channels <@ ARRAY['in_app', 'email']::text[]);
ALTER TABLE detection_zones ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

-- Events: the AI service sends a client-generated id so retries never create duplicates.
ALTER TABLE ai_events
  ADD COLUMN client_event_id uuid,
  ADD COLUMN track_id integer,
  ADD COLUMN object_count integer NOT NULL DEFAULT 1 CHECK (object_count >= 0),
  ADD COLUMN message text CHECK (char_length(message) <= 500);
CREATE UNIQUE INDEX ai_events_client_id_uniq ON ai_events (tenant_id, client_event_id) WHERE client_event_id IS NOT NULL;
CREATE INDEX ai_events_alert_idx ON ai_events (tenant_id, alert_id, frame_ts DESC);
CREATE INDEX ai_events_created_idx ON ai_events (created_at);

-- Alerts: when the episode last produced a notification-worthy change.
CREATE INDEX alerts_camera_idx ON alerts (tenant_id, camera_id, first_seen_at DESC);

-- Evidence objects (snapshots). Kept in PostgreSQL so tenant isolation (RLS), backups and
-- retention work like every other table; a later phase can move bytes to object storage.
CREATE TABLE media_objects (
  key          text PRIMARY KEY CHECK (key ~ '^[a-z]+/[0-9a-f-]{36}\.(jpg|png)$'),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id    uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('snapshot')),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png')),
  data         bytea NOT NULL,
  bytes        integer NOT NULL CHECK (bytes > 0 AND bytes <= 2097152),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX media_objects_expiry_idx ON media_objects (expires_at);
CREATE INDEX media_objects_tenant_idx ON media_objects (tenant_id, created_at DESC);
ALTER TABLE media_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE media_objects FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON media_objects
  USING      (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()))
  WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()));
GRANT SELECT, INSERT, DELETE ON media_objects TO lensmon_app;

-- Per-user alert email preference: lowest priority that is emailed ('none' = never).
ALTER TABLE tenant_users ADD COLUMN alert_email_min_priority text NOT NULL DEFAULT 'high'
  CHECK (alert_email_min_priority IN ('critical', 'high', 'medium', 'low', 'none'));

-- AI analysis status reported by the inference service.
ALTER TABLE cameras
  ADD COLUMN ai_status_message text CHECK (char_length(ai_status_message) <= 300),
  ADD COLUMN ai_last_seen_at timestamptz,
  ADD COLUMN ai_fps numeric(5, 2);

-- system_settings has FORCE RLS: writes need platform context (transaction-local).
SELECT set_config('app.is_platform_admin', 'true', true);
INSERT INTO system_settings (key, value, description) VALUES
  ('alerts.grouping_window_minutes', '30', 'New detections for the same camera and rule join the open alert unless it has been quiet this long (minutes).'),
  ('ai.event_retention_days', '90', 'Days raw AI detection events are kept. Alerts are kept.')
ON CONFLICT (key) DO NOTHING;
