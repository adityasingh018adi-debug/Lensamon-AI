-- 0031 "Cameras stopped" alerts, closer AI for chosen cameras, and clothing checks learned from a company's own photos.
-- Only adds. Nothing existing is changed or removed.

-- ---------------------------------------------------------------- cameras stopped
CREATE TABLE camera_outages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id   uuid NOT NULL,
  -- video: the camera sends nothing. ai: the camera works, but AI stopped checking it.
  kind        text NOT NULL CHECK (kind IN ('video', 'ai')),
  started_at  timestamptz NOT NULL,
  told_at     timestamptz,
  reminded_at timestamptz,
  -- Working again since. The outage ends only after it stayed up for a few minutes, so a shaky line is one outage.
  back_at     timestamptz,
  ended_at    timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX camera_outages_open_uniq ON camera_outages (tenant_id, camera_id) WHERE ended_at IS NULL;
CREATE INDEX camera_outages_list_idx ON camera_outages (tenant_id, started_at DESC);

CREATE TABLE outage_settings (
  tenant_id  uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  is_active  boolean NOT NULL DEFAULT true,
  after_min  integer NOT NULL DEFAULT 5 CHECK (after_min IN (3, 5, 10, 30)),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- closer AI on chosen cameras
ALTER TABLE cameras ADD COLUMN ai_quality text NOT NULL DEFAULT 'standard' CHECK (ai_quality IN ('standard', 'high'));

-- ---------------------------------------------------------------- clothing checks
-- What the AI model sees in a marked photo, as numbers. Deleted with the photo.
ALTER TABLE training_samples ADD COLUMN features bytea, ADD COLUMN features_model text CHECK (length(features_model) <= 80);
ALTER TABLE training_settings
  ADD COLUMN test_requested_at timestamptz,
  ADD COLUMN tested_at  timestamptz,
  ADD COLUMN test_error text CHECK (length(test_error) <= 300);

CREATE TABLE clothing_models (
  tenant_id        uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  item             text NOT NULL CHECK (item IN ('head', 'uniform', 'shoes', 'mask', 'gloves')),
  version          uuid NOT NULL DEFAULT gen_random_uuid(),
  photos_with      integer NOT NULL CHECK (photos_with >= 0),
  photos_without   integer NOT NULL CHECK (photos_without >= 0),
  -- Measured on photos the model had not seen: share of missing items found, and of worn items wrongly reported.
  caught_pct       numeric(4, 1) NOT NULL CHECK (caught_pct BETWEEN 0 AND 100),
  false_alarm_pct  numeric(4, 1) NOT NULL CHECK (false_alarm_pct BETWEEN 0 AND 100),
  passed           boolean NOT NULL,
  features_model   text NOT NULL,
  weights          jsonb NOT NULL,
  trained_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, item)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['camera_outages', 'outage_settings', 'clothing_models'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())
      WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()))', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO lensmon_app', t);
  END LOOP;
END $$;
