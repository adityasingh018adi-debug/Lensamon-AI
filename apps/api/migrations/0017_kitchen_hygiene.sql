-- 0017 Kitchen hygiene: photo checks, daily checklists, temperature log.
--
-- People make every judgement here. Photos are taken from the cameras at set times and a person marks
-- each one; nothing in these tables comes from AI detection.
--
-- History stays true: editing a checklist item or temperature point retires the old row (deleted_at)
-- and adds a new one, so a past day's report always shows what was expected on that day.

-- Photos uploaded by staff have no camera.
ALTER TABLE media_objects ALTER COLUMN camera_id DROP NOT NULL;
ALTER TABLE media_objects DROP CONSTRAINT media_objects_kind_check;
ALTER TABLE media_objects ADD CONSTRAINT media_objects_kind_check CHECK (kind IN ('snapshot', 'staff_photo'));
ALTER TABLE media_objects ADD CONSTRAINT media_objects_kind_camera CHECK (kind = 'staff_photo' OR camera_id IS NOT NULL);

-- ---------------------------------------------------------------- photo checks
CREATE TABLE hygiene_photo_schedules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id   uuid NOT NULL,
  times       time[] NOT NULL CHECK (cardinality(times) BETWEEN 1 AND 12),
  days        smallint[] NOT NULL CHECK (cardinality(days) BETWEEN 1 AND 7 AND days <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
  is_active   boolean NOT NULL DEFAULT true,
  -- Times before this moment are not owed (the schedule did not exist or was different).
  active_from timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, camera_id),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
CREATE TRIGGER hygiene_photo_schedules_updated_at BEFORE UPDATE ON hygiene_photo_schedules
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE hygiene_photos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id    uuid NOT NULL,
  source       text NOT NULL CHECK (source IN ('scheduled', 'manual')),
  due_at       timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'captured', 'failed')),
  attempts     integer NOT NULL DEFAULT 0,
  next_try_at  timestamptz NOT NULL DEFAULT now(),
  error        text CHECK (error IS NULL OR length(error) <= 300),
  captured_at  timestamptz,
  stream       text CHECK (stream IN ('main', 'sub')),
  media_key    text,
  requested_by uuid,
  review       text CHECK (review IN ('ok', 'problem')),
  problems     text[] NOT NULL DEFAULT '{}'
    CHECK (problems <@ ARRAY['no_hairnet', 'no_mask', 'no_gloves', 'no_apron', 'dirty_area', 'other']),
  note         text CHECK (note IS NULL OR length(note) <= 500),
  reviewed_by  uuid,
  reviewed_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE,
  CHECK (status <> 'captured' OR (captured_at IS NOT NULL AND media_key IS NOT NULL)),
  CHECK (review IS NULL OR (status = 'captured' AND reviewed_at IS NOT NULL)),
  CHECK (review IS DISTINCT FROM 'problem' OR cardinality(problems) > 0)
);
CREATE UNIQUE INDEX hygiene_photos_slot_uniq ON hygiene_photos (tenant_id, camera_id, due_at) WHERE source = 'scheduled';
CREATE INDEX hygiene_photos_day_idx ON hygiene_photos (tenant_id, due_at DESC);
CREATE INDEX hygiene_photos_pending_idx ON hygiene_photos (next_try_at) WHERE status = 'pending';

-- ---------------------------------------------------------------- daily checklist
CREATE TABLE hygiene_checklist_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  branch_id      uuid NOT NULL,
  category       text NOT NULL CHECK (category IN ('opening', 'cleaning', 'closing', 'pest_control', 'waste')),
  title          text NOT NULL CHECK (length(title) BETWEEN 2 AND 160),
  due_time       time NOT NULL,
  days           smallint[] NOT NULL CHECK (cardinality(days) BETWEEN 1 AND 7 AND days <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
  photo_required boolean NOT NULL DEFAULT false,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX hygiene_checklist_items_branch_idx ON hygiene_checklist_items (tenant_id, branch_id);

CREATE TABLE hygiene_checklist_entries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  item_id    uuid NOT NULL,
  day        date NOT NULL,
  result     text NOT NULL CHECK (result IN ('done', 'problem')),
  note       text CHECK (note IS NULL OR length(note) <= 500),
  media_key  text,
  done_by    uuid,
  done_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, item_id, day),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES hygiene_checklist_items (tenant_id, id) ON DELETE CASCADE,
  CHECK (result <> 'problem' OR note IS NOT NULL)
);
CREATE INDEX hygiene_checklist_entries_day_idx ON hygiene_checklist_entries (tenant_id, day);

-- ---------------------------------------------------------------- temperature log
CREATE TABLE hygiene_temperature_points (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  branch_id  uuid NOT NULL,
  name       text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  kind       text NOT NULL CHECK (kind IN ('fridge', 'freezer', 'cold_room', 'cooking', 'hot_holding', 'other')),
  min_c      numeric(5, 1) CHECK (min_c BETWEEN -80 AND 400),
  max_c      numeric(5, 1) CHECK (max_c BETWEEN -80 AND 400),
  times      time[] NOT NULL DEFAULT '{}' CHECK (cardinality(times) <= 12),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id) ON DELETE CASCADE,
  CHECK (min_c IS NOT NULL OR max_c IS NOT NULL),
  CHECK (min_c IS NULL OR max_c IS NULL OR min_c < max_c)
);
CREATE INDEX hygiene_temperature_points_branch_idx ON hygiene_temperature_points (tenant_id, branch_id);

-- Readings are never edited: a wrong entry is corrected by adding another reading with a note.
CREATE TABLE hygiene_temperature_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  point_id    uuid NOT NULL,
  day         date NOT NULL,
  slot        time,             -- the planned time this reading answers; null = extra reading
  value_c     numeric(5, 1) NOT NULL CHECK (value_c BETWEEN -100 AND 500),
  min_c       numeric(5, 1),    -- limits at the time of the reading
  max_c       numeric(5, 1),
  is_breach   boolean NOT NULL,
  note        text CHECK (note IS NULL OR length(note) <= 500),
  recorded_by uuid,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, point_id) REFERENCES hygiene_temperature_points (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX hygiene_temperature_logs_slot_uniq ON hygiene_temperature_logs (tenant_id, point_id, day, slot) WHERE slot IS NOT NULL;
CREATE INDEX hygiene_temperature_logs_day_idx ON hygiene_temperature_logs (tenant_id, day);

-- ---------------------------------------------------------------- isolation
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hygiene_photo_schedules', 'hygiene_photos', 'hygiene_checklist_items', 'hygiene_checklist_entries',
    'hygiene_temperature_points', 'hygiene_temperature_logs']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING      (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())
      WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()))', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON hygiene_photo_schedules, hygiene_photos, hygiene_checklist_items,
  hygiene_checklist_entries, hygiene_temperature_points TO lensmon_app;
GRANT SELECT, INSERT, DELETE ON hygiene_temperature_logs TO lensmon_app;   -- no UPDATE: readings are permanent

-- Role catalogue (the API's ROLE_PERMISSIONS is the source of truth; this mirrors it).
SELECT set_config('app.is_platform_admin', 'true', true);
UPDATE user_roles SET permissions = permissions || '["hygiene.manage","hygiene.record"]'::jsonb
  WHERE code = 'client_admin' AND NOT permissions ? 'hygiene.manage';
SELECT set_config('app.is_platform_admin', '', true);
