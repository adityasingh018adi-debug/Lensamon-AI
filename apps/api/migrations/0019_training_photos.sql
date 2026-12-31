-- 0019 Training photos for the PPE module (stage P2 of docs/05-ppe-and-hygiene-plan.md).
--
-- A company may let Lensmon collect cut-out photos of people from chosen cameras, and its own people mark
-- them (hairnet, mask, gloves). Off until a Client Admin confirms staff were told. Nothing here detects PPE.

ALTER TABLE media_objects DROP CONSTRAINT media_objects_kind_check;
ALTER TABLE media_objects ADD CONSTRAINT media_objects_kind_check CHECK (kind IN ('snapshot', 'staff_photo', 'training'));

CREATE TABLE training_settings (
  tenant_id    uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  is_active    boolean NOT NULL DEFAULT false,
  start_time   time NOT NULL DEFAULT '09:00',
  end_time     time NOT NULL DEFAULT '23:00',
  every_min    integer NOT NULL DEFAULT 10 CHECK (every_min IN (5, 10, 20, 30, 60)),
  consent_by   uuid,
  consent_at   timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT is_active OR consent_at IS NOT NULL),
  CHECK (start_time < end_time)
);

CREATE TABLE training_cameras (
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id    uuid NOT NULL,
  next_try_at  timestamptz NOT NULL DEFAULT now(),
  last_try_at  timestamptz,
  last_result  text CHECK (last_result IN ('saved', 'nobody', 'too_small', 'no_video', 'no_ai')),
  PRIMARY KEY (tenant_id, camera_id),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX training_cameras_due_idx ON training_cameras (next_try_at);

CREATE TABLE training_samples (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id   uuid NOT NULL,
  -- The photo is the sample: when it expires or is deleted, the marks go too.
  media_key   text NOT NULL UNIQUE REFERENCES media_objects (key) ON DELETE CASCADE,
  taken_at    timestamptz NOT NULL,
  person_px   integer NOT NULL CHECK (person_px > 0),
  hairnet     text CHECK (hairnet IN ('yes', 'no', 'not_visible')),
  mask        text CHECK (mask IN ('yes', 'no', 'not_visible')),
  gloves      text CHECK (gloves IN ('yes', 'no', 'not_visible')),
  labelled_by uuid,
  labelled_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE,
  CHECK (num_nulls(hairnet, mask, gloves, labelled_at) IN (0, 4))
);
CREATE INDEX training_samples_todo_idx ON training_samples (tenant_id, taken_at) WHERE labelled_at IS NULL;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['training_settings', 'training_cameras', 'training_samples'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())
      WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()))', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO lensmon_app', t);
  END LOOP;
END $$;
