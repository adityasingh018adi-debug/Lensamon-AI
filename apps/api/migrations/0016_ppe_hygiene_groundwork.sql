-- 0016 Groundwork for the PPE and hand-hygiene modules (docs/05-ppe-and-hygiene-plan.md).
--
-- Nothing here detects anything. The modules start as 'planned'. Customers cannot create their rules
-- until a Super Admin releases the module, and a release needs a registered, licensed model plus the
-- evaluation report that justified it (CHECK below). Until then the only usable parts are the site
-- survey (camera_placements) and the camera suitability check in the API.

-- ---------------------------------------------------------------------------
-- Platform catalogue of add-on AI modules
-- ---------------------------------------------------------------------------
CREATE TABLE ai_modules (
  code              text PRIMARY KEY CHECK (code IN ('ppe', 'hand_hygiene')),
  name              text NOT NULL,
  status            text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'released')),
  model_id          uuid REFERENCES ai_models (id),
  evaluation_report text CHECK (evaluation_report IS NULL OR length(evaluation_report) BETWEEN 3 AND 500),
  released_at       timestamptz,
  released_by       uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- A module cannot be released without a model and the evaluation that justified it.
  CHECK (status = 'planned' OR (model_id IS NOT NULL AND evaluation_report IS NOT NULL AND released_at IS NOT NULL))
);
CREATE TRIGGER ai_modules_updated_at BEFORE UPDATE ON ai_modules
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
INSERT INTO ai_modules (code, name) VALUES
  ('ppe', 'PPE compliance (mask, hairnet, gloves, uniform)'),
  ('hand_hygiene', 'Hand hygiene (handwashing action recognition)');

ALTER TABLE ai_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_modules FORCE ROW LEVEL SECURITY;
CREATE POLICY catalogue_read ON ai_modules FOR SELECT USING (true);
CREATE POLICY catalogue_write ON ai_modules FOR ALL USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin());
GRANT SELECT, INSERT, UPDATE ON ai_modules TO lensmon_app;

-- New model tasks for the modules' models (still licence-checked by ai_models' own CHECK).
ALTER TABLE ai_models DROP CONSTRAINT ai_models_task_check;
ALTER TABLE ai_models ADD CONSTRAINT ai_models_task_check
  CHECK (task IN ('detection', 'classification', 'classical_cv', 'keypoints', 'action_recognition'));

-- New rule types. The API refuses them while the module is 'planned'.
ALTER TABLE ai_rules DROP CONSTRAINT ai_rules_detection_type_check;
ALTER TABLE ai_rules ADD CONSTRAINT ai_rules_detection_type_check CHECK (detection_type IN
  ('person', 'vehicle', 'intrusion', 'loitering', 'tamper', 'obstruction', 'smoke', 'fire', 'object', 'custom', 'ppe', 'hand_hygiene'));

-- ---------------------------------------------------------------------------
-- Site survey: what each camera looks at (stage P1 of the plan)
-- ---------------------------------------------------------------------------
CREATE TABLE camera_placements (
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id  uuid NOT NULL,
  role       text NOT NULL CHECK (role IN ('entry', 'sink', 'work_table', 'overview')),
  notes      text CHECK (notes IS NULL OR length(notes) <= 500),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, camera_id),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE camera_placements ENABLE ROW LEVEL SECURITY;
ALTER TABLE camera_placements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON camera_placements
  USING      (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())
  WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()));
GRANT SELECT, INSERT, UPDATE, DELETE ON camera_placements TO lensmon_app;

-- ---------------------------------------------------------------------------
-- Hand-hygiene events (written by the AI service once the module is released)
-- No identity: track_ref is an opaque per-camera tracker id, meaningless outside that camera.
-- ---------------------------------------------------------------------------
CREATE TABLE hygiene_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id    uuid NOT NULL,
  rule_id      uuid,
  zone_id      uuid,
  started_at   timestamptz NOT NULL,
  ended_at     timestamptz NOT NULL CHECK (ended_at >= started_at),
  duration_sec numeric(6, 1) NOT NULL CHECK (duration_sec >= 0),
  result       text NOT NULL CHECK (result IN ('complete', 'incomplete')),
  track_ref    text CHECK (track_ref IS NULL OR length(track_ref) <= 64),
  confidence   numeric(5, 4) CHECK (confidence BETWEEN 0 AND 1),
  model_id     uuid REFERENCES ai_models (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, rule_id) REFERENCES ai_rules (tenant_id, id) ON DELETE SET NULL (rule_id),
  FOREIGN KEY (tenant_id, zone_id) REFERENCES detection_zones (tenant_id, id) ON DELETE SET NULL (zone_id)
);
CREATE INDEX hygiene_events_cam_time_idx ON hygiene_events (tenant_id, camera_id, started_at DESC);
CREATE INDEX hygiene_events_created_idx ON hygiene_events (created_at);
ALTER TABLE hygiene_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE hygiene_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON hygiene_events
  USING      (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())
  WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()));
GRANT SELECT, INSERT, DELETE ON hygiene_events TO lensmon_app;
