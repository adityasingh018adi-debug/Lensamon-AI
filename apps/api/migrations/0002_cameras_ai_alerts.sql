-- 0002 Cameras, AI, alerts, evidence. Schema now; feature logic arrives in Phases 3–4.
-- Composite (tenant_id, x_id) foreign keys guarantee a child row can never point at a
-- parent that belongs to a different tenant.

-- 5. cameras
CREATE TABLE cameras (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  branch_id            uuid NOT NULL,
  name                 text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  location             text,
  manufacturer         text,
  model                text,
  connection_mode      text NOT NULL DEFAULT 'edge' CHECK (connection_mode IN ('edge', 'direct')),
  protocol             text NOT NULL CHECK (protocol IN ('rtsp', 'onvif', 'nvr_channel', 'gateway')),
  host                 text,              -- hostname / IP (validated by SSRF guard for direct mode)
  port                 integer CHECK (port IS NULL OR port BETWEEN 1 AND 65535),
  rtsp_path            text,              -- path only; never returned to browsers
  nvr_channel          integer CHECK (nvr_channel IS NULL OR nvr_channel > 0),
  status               text NOT NULL DEFAULT 'not_configured'
                       CHECK (status IN ('not_configured', 'online', 'offline', 'unstable', 'auth_failed', 'error')),
  stream_status        text NOT NULL DEFAULT 'unknown' CHECK (stream_status IN ('unknown', 'available', 'unavailable')),
  recording_status     text NOT NULL DEFAULT 'unknown' CHECK (recording_status IN ('unknown', 'recording', 'not_recording', 'not_supported')),
  resolution           text,
  fps                  numeric(5, 2),
  last_connected_at    timestamptz,
  last_health_check_at timestamptz,
  last_error_code      text,
  last_error_message   text,
  ai_enabled           boolean NOT NULL DEFAULT false,
  ai_status            text NOT NULL DEFAULT 'disabled' CHECK (ai_status IN ('disabled', 'pending', 'active', 'error')),
  monitoring_schedule  jsonb,             -- null = always
  tags                 text[] NOT NULL DEFAULT '{}',
  notes                text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  deleted_at           timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id)
);
CREATE INDEX cameras_tenant_idx ON cameras (tenant_id, branch_id) WHERE deleted_at IS NULL;
CREATE INDEX cameras_status_idx ON cameras (tenant_id, status) WHERE deleted_at IS NULL;
CREATE TRIGGER cameras_updated_at BEFORE UPDATE ON cameras
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 6. camera_credentials: AES-256-GCM ciphertext of {"username","password"}.
CREATE TABLE camera_credentials (
  camera_id   uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  ciphertext  bytea NOT NULL,
  iv          bytea NOT NULL,
  auth_tag    bytea NOT NULL,
  key_version integer NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);

-- 7. camera_streams
CREATE TABLE camera_streams (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  camera_id    uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('main', 'sub')),
  gateway_path text NOT NULL UNIQUE,      -- opaque MediaMTX path, e.g. t/<uuid>/c/<uuid>/sub
  gateway_node text,
  codec        text,
  width        integer,
  height       integer,
  fps          numeric(5, 2),
  bitrate_kbps integer,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (camera_id, kind),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX camera_streams_tenant_idx ON camera_streams (tenant_id);

-- 8. camera_health (time series)
CREATE TABLE camera_health (
  id            bigserial PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  camera_id     uuid NOT NULL,
  checked_at    timestamptz NOT NULL DEFAULT now(),
  status        text NOT NULL CHECK (status IN ('online', 'offline', 'unstable', 'auth_failed', 'error')),
  reachable     boolean,
  auth_ok       boolean,
  stream_ok     boolean,
  latency_ms    integer,
  frame_rate    numeric(5, 2),
  error_code    text,
  error_message text,
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX camera_health_cam_idx ON camera_health (tenant_id, camera_id, checked_at DESC);

-- Viewer camera grants and per-user favourites
CREATE TABLE user_camera_grants (
  tenant_id  uuid NOT NULL,
  user_id    uuid NOT NULL,
  camera_id  uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, camera_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES tenant_users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX user_camera_grants_tenant_idx ON user_camera_grants (tenant_id);

CREATE TABLE user_camera_favourites (
  tenant_id  uuid NOT NULL,
  user_id    uuid NOT NULL,
  camera_id  uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, camera_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES tenant_users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX user_camera_favourites_tenant_idx ON user_camera_favourites (tenant_id);

-- 9. ai_models (platform catalogue). Licence is mandatory: no unlicensed models.
CREATE TABLE ai_models (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  version    text NOT NULL,
  task       text NOT NULL CHECK (task IN ('detection', 'classification', 'classical_cv')),
  framework  text NOT NULL DEFAULT 'onnx',
  licence    text NOT NULL CHECK (licence IN ('Apache-2.0', 'MIT', 'BSD-3-Clause', 'Proprietary-Owned', 'Commercial-Licensed')),
  source_url text,
  sha256     text,
  labels     jsonb NOT NULL DEFAULT '[]',
  is_active  boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, version)
);

-- 11. detection_zones (normalised polygon coordinates 0..1)
CREATE TABLE detection_zones (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  camera_id  uuid NOT NULL,
  name       text NOT NULL,
  kind       text NOT NULL DEFAULT 'include' CHECK (kind IN ('include', 'exclude')),
  polygon    jsonb NOT NULL CHECK (jsonb_typeof(polygon) = 'array' AND jsonb_array_length(polygon) >= 3),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX detection_zones_cam_idx ON detection_zones (tenant_id, camera_id);

-- 10. ai_rules
CREATE TABLE ai_rules (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL,
  camera_id            uuid NOT NULL,
  zone_id              uuid,
  name                 text NOT NULL,
  detection_type       text NOT NULL CHECK (detection_type IN
                         ('person', 'vehicle', 'intrusion', 'loitering', 'tamper', 'obstruction', 'smoke', 'fire', 'object', 'custom')),
  object_classes       text[] NOT NULL DEFAULT '{}',
  confidence_threshold numeric(4, 3) NOT NULL DEFAULT 0.6 CHECK (confidence_threshold BETWEEN 0 AND 1),
  schedule             jsonb,               -- null = always active
  min_duration_sec     integer NOT NULL DEFAULT 0 CHECK (min_duration_sec >= 0),
  cooldown_sec         integer NOT NULL DEFAULT 300 CHECK (cooldown_sec >= 0),
  priority             text NOT NULL DEFAULT 'medium' CHECK (priority IN ('critical', 'high', 'medium', 'low')),
  notify_channels      text[] NOT NULL DEFAULT '{in_app}',
  params               jsonb NOT NULL DEFAULT '{}',
  is_enabled           boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, zone_id) REFERENCES detection_zones (tenant_id, id)
);
CREATE INDEX ai_rules_cam_idx ON ai_rules (tenant_id, camera_id);
CREATE TRIGGER ai_rules_updated_at BEFORE UPDATE ON ai_rules
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 13. alerts (grouped episodes)
CREATE TABLE alerts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL,
  camera_id           uuid NOT NULL,
  branch_id           uuid,
  rule_id             uuid,
  detection_type      text NOT NULL,
  priority            text NOT NULL CHECK (priority IN ('critical', 'high', 'medium', 'low')),
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'notified', 'acknowledged', 'resolved', 'dismissed')),
  verification        text NOT NULL DEFAULT 'unverified' CHECK (verification IN ('unverified', 'confirmed', 'false_positive')),
  title               text NOT NULL,
  description         text,
  first_seen_at       timestamptz NOT NULL,
  last_seen_at        timestamptz NOT NULL,
  event_count         integer NOT NULL DEFAULT 1,
  max_confidence      numeric(5, 4),
  snapshot_object_key text,
  dedup_key           text NOT NULL,      -- camera:rule; one open episode at a time
  acknowledged_by     uuid,
  acknowledged_at     timestamptz,
  resolved_by         uuid,
  resolved_at         timestamptz,
  resolution_note     text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, rule_id) REFERENCES ai_rules (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id)
);
CREATE UNIQUE INDEX alerts_open_episode_uniq ON alerts (tenant_id, dedup_key)
  WHERE status IN ('open', 'notified', 'acknowledged');
CREATE INDEX alerts_tenant_time_idx ON alerts (tenant_id, first_seen_at DESC);
CREATE INDEX alerts_tenant_status_idx ON alerts (tenant_id, status, priority);

CREATE TABLE alert_actions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  alert_id      uuid NOT NULL,
  actor_user_id uuid,
  action        text NOT NULL CHECK (action IN ('notified', 'acknowledged', 'resolved', 'dismissed', 'confirmed', 'false_positive', 'comment', 'reopened')),
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, alert_id) REFERENCES alerts (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX alert_actions_alert_idx ON alert_actions (tenant_id, alert_id, created_at);

-- 12. ai_events (raw detections)
CREATE TABLE ai_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL,
  camera_id           uuid NOT NULL,
  rule_id             uuid,
  alert_id            uuid,
  model_id            uuid REFERENCES ai_models (id),
  model_version       text,
  detection_type      text NOT NULL,
  label               text,
  confidence          numeric(5, 4) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  bbox                jsonb,
  frame_ts            timestamptz NOT NULL,
  inference_ms        integer,
  snapshot_object_key text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, rule_id) REFERENCES ai_rules (tenant_id, id),
  FOREIGN KEY (tenant_id, alert_id) REFERENCES alerts (tenant_id, id)
);
CREATE INDEX ai_events_cam_time_idx ON ai_events (tenant_id, camera_id, frame_ts DESC);
CREATE INDEX ai_events_tenant_time_idx ON ai_events (tenant_id, frame_ts DESC);

-- 14. recordings_metadata (snapshots, clips, recordings in object storage)
CREATE TABLE recordings_metadata (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL,
  camera_id            uuid NOT NULL,
  alert_id             uuid,
  kind                 text NOT NULL CHECK (kind IN ('snapshot', 'clip', 'recording')),
  object_key           text NOT NULL UNIQUE,
  bytes                bigint NOT NULL DEFAULT 0,
  content_type         text,
  started_at           timestamptz,
  ended_at             timestamptz,
  retention_expires_at timestamptz,
  deleted_at           timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, alert_id) REFERENCES alerts (tenant_id, id)
);
CREATE INDEX recordings_tenant_idx ON recordings_metadata (tenant_id, created_at DESC);
CREATE INDEX recordings_expiry_idx ON recordings_metadata (retention_expires_at) WHERE deleted_at IS NULL;
