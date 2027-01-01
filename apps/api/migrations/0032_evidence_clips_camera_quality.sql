-- 0032 Ten-second evidence clips, camera picture quality, detection tests per camera, and camera controls.
-- Only adds tables and widens the checks on media_objects. No existing data is changed or removed.

-- ---------------------------------------------------------------- clips are stored like snapshots
ALTER TABLE media_objects DROP CONSTRAINT media_objects_kind_check;
ALTER TABLE media_objects ADD CONSTRAINT media_objects_kind_check CHECK (kind IN ('snapshot', 'staff_photo', 'training', 'clip'));
ALTER TABLE media_objects DROP CONSTRAINT media_objects_key_check;
ALTER TABLE media_objects ADD CONSTRAINT media_objects_key_check CHECK (key ~ '^[a-z]+/[0-9a-f-]{36}\.(jpg|png|mp4)$');
ALTER TABLE media_objects DROP CONSTRAINT media_objects_content_type_check;
ALTER TABLE media_objects ADD CONSTRAINT media_objects_content_type_check CHECK ((kind = 'clip') = (content_type = 'video/mp4') AND content_type IN ('image/jpeg', 'image/png', 'video/mp4'));
ALTER TABLE media_objects DROP CONSTRAINT media_objects_bytes_check;
ALTER TABLE media_objects ADD CONSTRAINT media_objects_bytes_check CHECK (bytes > 0 AND bytes <= CASE WHEN kind = 'clip' THEN 16777216 ELSE 2097152 END);
ALTER TABLE media_objects DROP CONSTRAINT media_objects_object_key_check;
ALTER TABLE media_objects ADD CONSTRAINT media_objects_object_key_check CHECK (object_key ~ '^tenants/[0-9a-f-]{36}/[a-z]+/[0-9a-f-]{36}\.(jpg|png|mp4)$');

CREATE TABLE evidence_settings (
  tenant_id  uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  clips_on   boolean NOT NULL DEFAULT true,
  clip_days  integer NOT NULL DEFAULT 1 CHECK (clip_days IN (1, 3, 7, 30)),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE event_clips (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id      uuid NOT NULL,
  branch_id      uuid,
  alert_id       uuid NOT NULL,
  event_id       uuid REFERENCES ai_events (id) ON DELETE SET NULL,
  detection_type text NOT NULL,
  label          text,
  confidence     numeric(5, 4),
  event_at       timestamptz NOT NULL,
  status         text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'ready', 'failed')),
  reason         text CHECK (length(reason) <= 200),
  media_key      text,
  started_at     timestamptz,
  seconds        numeric(5, 2) CHECK (seconds > 0),
  sha256         text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, alert_id),
  CHECK (status <> 'ready' OR (media_key IS NOT NULL AND started_at IS NOT NULL AND seconds IS NOT NULL)),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, alert_id) REFERENCES alerts (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX event_clips_camera_idx ON event_clips (tenant_id, camera_id, event_at DESC);
CREATE INDEX event_clips_event_idx ON event_clips (event_id);
CREATE INDEX event_clips_waiting_idx ON event_clips (created_at) WHERE status = 'waiting';

-- ---------------------------------------------------------------- picture quality, the newest measurement per camera
CREATE TABLE camera_quality (
  camera_id     uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  source        text NOT NULL DEFAULT 'photo' CHECK (source IN ('video', 'photo')),
  tried_at      timestamptz NOT NULL DEFAULT now(),
  measured_at   timestamptz,
  width         integer, height integer,
  brightness    real, dark_share real, bright_share real, sharpness real, contrast real, frame_share real,
  night_mode    boolean,
  person_px     integer,
  issues        text[] NOT NULL DEFAULT '{}' CHECK (issues <@ ARRAY['dark', 'overexposed', 'low_contrast', 'blurry', 'covered', 'obstructed', 'moved', 'unstable']),
  problem_since timestamptz,
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX camera_quality_tenant_idx ON camera_quality (tenant_id);

-- ---------------------------------------------------------------- a person's test of one detection on one camera
CREATE TABLE camera_detection_tests (
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id  uuid NOT NULL,
  detection  text NOT NULL CHECK (detection ~ '^[a-z_]{3,30}$'),
  correct    boolean NOT NULL,
  note       text CHECK (length(note) <= 300),
  tested_by  uuid,
  tested_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, camera_id, detection),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------- picture settings inside the camera (ONVIF)
CREATE TABLE camera_commands (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id      uuid NOT NULL,
  edge_device_id uuid REFERENCES edge_devices (id) ON DELETE CASCADE,
  change         jsonb,                          -- null: only read the settings
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'done', 'failed')),
  code           text CHECK (length(code) <= 40),
  message        text CHECK (length(message) <= 300),
  before         jsonb,
  after          jsonb,
  options        jsonb,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  done_at        timestamptz,
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX camera_commands_camera_idx ON camera_commands (tenant_id, camera_id, created_at DESC);
CREATE INDEX camera_commands_pending_idx ON camera_commands (edge_device_id, created_at) WHERE status = 'pending';

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['evidence_settings', 'event_clips', 'camera_quality', 'camera_detection_tests', 'camera_commands'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())
      WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()))', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO lensmon_app', t);
  END LOOP;
END $$;
